from __future__ import annotations

import argparse
from contextlib import asynccontextmanager
from typing import AsyncIterator

from fastapi import FastAPI, Request
from fastapi.exceptions import RequestValidationError
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse
from starlette.exceptions import HTTPException as StarletteHTTPException

from app import __version__
from app.api.workdesk import router as desk_router
from app.services.workdesk import Workdesk
from app.api.routes import public_router, router as protected_router
from app.api.repairs import router as repair_router
from app.api.templates import router as template_router
from app.api.campaigns import router as campaign_router
from app.api.deliveries import router as delivery_router
from app.api.catalog import router as catalog_router
from app.api.pricing import router as pricing_router
from app.api.finals import router as finals_router
from app.api.launch import router as launch_router
from app.api.events import router as event_router
from app.api.series import router as series_router
from app.api.loft import router as loft_router
from app.api.loft_intent import router as loft_intent_router
from app.core.config import Settings
from app.core.errors import AppError
from app.core.logging import get_logger
from app.models.db import Database
from app.services.model_adapter import MockModelAdapter, UnavailableModelAdapter
from app.services.models import ModelRegistry
from app.services.scheduler import TaskScheduler
from app.services.tasks import recover_incomplete_tasks

logger = get_logger("app")


def _error_response(status_code: int, code: str, message: str) -> JSONResponse:
    return JSONResponse(status_code=status_code, content={"error": {"code": code, "message": message}})


def _validation_message(exc: RequestValidationError) -> str:
    try:
        first = exc.errors()[0]
        loc = ".".join(str(x) for x in first.get("loc", []))
        msg = str(first.get("msg", "参数不合法"))
        return f"{loc}: {msg}" if loc else msg
    except Exception:
        return "请求参数不合法"


def create_app(settings: Settings | None = None) -> FastAPI:
    settings = settings or Settings.from_env()
    settings.ensure_dirs()
    db = Database(settings)
    db.init_schema()
    recover_incomplete_tasks(db)
    model_registry = ModelRegistry(settings)
    if settings.model_mode == "local":
        snapshot = model_registry.status(verify_checksums=False)
        reason = "真实本地模型适配器尚未实现（阶段 2-2 待接入）；不会静默退回 mock"
        if not snapshot.real_models_ready and snapshot.blocked_reasons:
            reason = "本地模型未就绪：" + "；".join(snapshot.blocked_reasons[:3])
        adapter = UnavailableModelAdapter(reason)
    elif settings.model_mode == "api":
        snapshot = model_registry.status(verify_checksums=False)
        vlm_ready = (
            snapshot.api_provider == "openai_compatible"
            and snapshot.api_base_url_configured
            and snapshot.api_key_configured
            and bool(snapshot.api_models.get("vlm"))
        )
        if vlm_ready:
            from app.services.cloud_api_adapter import CloudApiModelAdapter

            try:
                adapter = CloudApiModelAdapter(settings)
            except Exception as exc:
                adapter = UnavailableModelAdapter(
                    f"云端模型 API 初始化失败：{type(exc).__name__}；不会静默退回 mock"
                )
        else:
            reason = "云端模型 API 未配置完整：" + "；".join(snapshot.blocked_reasons[:3])
            adapter = UnavailableModelAdapter(reason + "；不会静默退回 mock")
    else:
        adapter = MockModelAdapter(settings)
    scheduler = TaskScheduler(settings, db, adapter)

    @asynccontextmanager
    async def lifespan(_app: FastAPI) -> AsyncIterator[None]:
        if settings.scheduler_enabled:
            scheduler.start()
        try:
            yield
        finally:
            scheduler.stop()
            db.dispose()

    app = FastAPI(
        title="端侧 AI Studio 本地后端",
        description="端侧 AI Studio（V1 单人单机离线）本地后端 API；默认仅监听 127.0.0.1，需 Bearer 令牌。",
        version=__version__,
        lifespan=lifespan,
    )
    app.state.settings = settings
    app.state.db = db
    app.state.adapter = adapter
    app.state.scheduler = scheduler
    app.state.workdesk = Workdesk(settings)
    app.state.model_registry = model_registry

    app.add_middleware(
        CORSMiddleware,
        allow_origin_regex=r"^(https?://(localhost|127\.0\.0\.1)(:\d+)?|tauri://localhost|https://tauri\.localhost)$",
        allow_credentials=False,
        allow_methods=["*"],
        allow_headers=["*"],
    )

    @app.exception_handler(AppError)
    async def handle_app_error(_request: Request, exc: AppError) -> JSONResponse:
        return _error_response(exc.status_code, exc.code, exc.message)

    @app.exception_handler(RequestValidationError)
    async def handle_validation_error(
        _request: Request, exc: RequestValidationError
    ) -> JSONResponse:
        return _error_response(422, "VALIDATION_ERROR", _validation_message(exc))

    @app.exception_handler(StarletteHTTPException)
    async def handle_http_error(_request: Request, exc: StarletteHTTPException) -> JSONResponse:
        if exc.status_code == 404:
            return _error_response(404, "NOT_FOUND", "接口不存在")
        if exc.status_code == 405:
            return _error_response(405, "METHOD_NOT_ALLOWED", "请求方法不被允许")
        detail = exc.detail if isinstance(exc.detail, str) and len(exc.detail) <= 200 else "请求失败"
        return _error_response(exc.status_code, "HTTP_ERROR", detail)

    @app.exception_handler(Exception)
    async def handle_unexpected(_request: Request, exc: Exception) -> JSONResponse:
        logger.error("unhandled error: %s", type(exc).__name__)
        return _error_response(500, "INTERNAL_ERROR", "服务器内部错误")

    app.include_router(public_router)
    app.include_router(protected_router)
    app.include_router(desk_router)
    app.include_router(repair_router)
    app.include_router(template_router)
    app.include_router(campaign_router)
    app.include_router(delivery_router)
    app.include_router(catalog_router)
    app.include_router(pricing_router)
    app.include_router(finals_router)
    app.include_router(launch_router)
    app.include_router(series_router)
    app.include_router(event_router)
    app.include_router(loft_router)
    app.include_router(loft_intent_router)
    return app


def main() -> None:
    parser = argparse.ArgumentParser(description="端侧 AI Studio 本地后端")
    parser.add_argument("--host", default=None, help="监听地址（默认 127.0.0.1）")
    parser.add_argument("--port", type=int, default=None, help="监听端口（默认 8765）")
    parser.add_argument("--data-dir", default=None, help="数据目录（默认产品目录 data/）")
    args = parser.parse_args()
    settings = Settings.from_env(host=args.host, port=args.port, data_dir=args.data_dir)
    app = create_app(settings)
    import uvicorn

    uvicorn.run(
        app,
        host=settings.host,
        port=settings.port,
        log_level="info",
        access_log=True,
    )


if __name__ == "__main__":
    main()

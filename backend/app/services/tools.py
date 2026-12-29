from __future__ import annotations

import io
import time
from concurrent.futures import ThreadPoolExecutor
from concurrent.futures import TimeoutError as FuturesTimeoutError
from dataclasses import dataclass
from typing import Any, Callable

from PIL import Image
from pydantic import BaseModel, ValidationError
from sqlalchemy import select

from app.core.config import Settings
from app.core.errors import AppError
from app.core.timeutil import new_id, now_iso
from app.models.db import Database
from app.models.entities import Layer, TaskStep, Version
from app.schemas.models import (
    AnalysisResult,
    AnalyzePayload,
    ComplianceTaskPayload,
    ExportRequest,
    ExtractMaskPayload,
    GeneratePayload,
    PipelinePayload,
    RelightPayload,
    UpscalePayload,
)
from app.services.audit import log_audit, log_event
from app.services.compliance import run_compliance_check
from app.services.exports import export_image_service
from app.services.images import atomic_write_bytes
from app.services.model_adapter import (
    ModelAdapter,
    ModelNotReadyError,
    ModelOOMError,
    ModelTimeoutError,
)
from app.services.projects import (
    asset_file_path,
    create_version_row,
    get_asset_row,
    get_version_row,
    version_file_url,
)
from app.services.usage import check_budget, record_usage


@dataclass
class ToolContext:
    settings: Settings
    db: Database
    adapter: ModelAdapter
    degradation_level: int = 0


# s03 权限策略表：未知工具默认拒绝；export_image 为 ask（请求里 confirmed=true 才继续）
PERMISSION_POLICY: dict[str, str] = {
    "analyze_product_image": "allow",
    "extract_product_mask": "allow",
    "generate_product_image": "allow",
    "relight_image": "allow",
    "upscale_image": "allow",
    "check_compliance": "allow",
    "export_image": "ask",
}


def _format_validation_error(exc: ValidationError) -> str:
    try:
        first = exc.errors()[0]
        loc = ".".join(str(x) for x in first.get("loc", []))
        msg = first.get("msg", "参数不合法")
        return f"{loc}: {msg}" if loc else str(msg)
    except Exception:
        return "参数不合法"


def parse_payload(task_type: str, payload: dict[str, Any]) -> BaseModel:
    model_cls_map: dict[str, type[BaseModel]] = {
        "pipeline": PipelinePayload,
        "analyze_product_image": AnalyzePayload,
        "extract_product_mask": ExtractMaskPayload,
        "generate_product_image": GeneratePayload,
        "relight_image": RelightPayload,
        "upscale_image": UpscalePayload,
        "check_compliance": ComplianceTaskPayload,
    }
    model_cls = model_cls_map.get(task_type)
    if model_cls is None:
        raise AppError(422, "VALIDATION_ERROR", f"未知任务类型：{task_type}")
    try:
        return model_cls.model_validate(payload or {})
    except ValidationError as exc:
        raise AppError(422, "VALIDATION_ERROR", f"任务参数校验失败：{_format_validation_error(exc)}")


def _latest_succeeded_output(db: Database, task_id: str, tool_names: tuple[str, ...]) -> dict[str, Any] | None:
    with db.session() as s:
        row = s.scalars(
            select(TaskStep)
            .where(
                TaskStep.task_id == task_id,
                TaskStep.status == "succeeded",
                TaskStep.tool_name.in_(tool_names),
            )
            .order_by(TaskStep.step_index.desc())
            .limit(1)
        ).first()
        return dict(row.output) if row and row.output else None


def _previous_version_id(ctx: ToolContext, task_id: str) -> str | None:
    output = _latest_succeeded_output(
        ctx.db,
        task_id,
        ("generate_product_image", "relight_image", "upscale_image"),
    )
    if output and isinstance(output.get("version_id"), str):
        return output["version_id"]
    return None


def _invoke_model(
    ctx: ToolContext,
    *,
    project_id: str,
    task_id: str | None,
    tool_name: str,
    fn: Callable[[], Any],
) -> Any:
    """模型调用包装：超时、有限重试（1 次）、OOM 三级降级、审计；不把原始异常/密钥回给前端。"""
    ctx.degradation_level = 0
    try:
        ctx.adapter.configure_degradation(0)
    except Exception:
        pass
    generic_attempts = 0
    degradation_level = 0
    last_kind = "error"
    degradation_policies = (
        "Level 1：卸载闲置辅助模型 + 清理显存碎片后重试",
        "Level 2：启用 Tiled VAE + Attention Slicing + 部分层 CPU Offload 后重试",
        "Level 3：降低基图分辨率 + 分块超分补齐（已触发低显存兼容模式）",
    )
    while True:
        check_budget(
            ctx.db,
            ctx.settings,
            project_id=project_id,
            task_id=task_id,
            tool_name=tool_name,
        )
        try:
            ctx.adapter.reset_usage()
        except Exception:
            pass
        started = time.monotonic()
        executor = ThreadPoolExecutor(max_workers=1)
        try:
            future = executor.submit(fn)
            result = future.result(timeout=ctx.settings.model_timeout_seconds)
            duration_ms = int((time.monotonic() - started) * 1000)
            log_event(
                ctx.db,
                project_id=project_id,
                task_id=task_id,
                event_type="model_call",
                tool_name=tool_name,
                action="invoke",
                decision="allow",
                summary=f"模型调用成功：{tool_name}",
                meta={
                    "adapter": getattr(ctx.adapter, "name", "unknown"),
                    "duration_ms": duration_ms,
                    "attempts": generic_attempts + 1,
                    "degradation_level": degradation_level,
                },
            )
            ctx.degradation_level = degradation_level
            return result
        except ModelOOMError:
            last_kind = "oom"
            log_event(
                ctx.db,
                project_id=project_id,
                task_id=task_id,
                event_type="model_call",
                tool_name=tool_name,
                action="invoke",
                decision="failed",
                summary=f"模型显存不足：{tool_name}",
                meta={
                    "adapter": getattr(ctx.adapter, "name", "unknown"),
                    "duration_ms": int((time.monotonic() - started) * 1000),
                    "error_type": "ModelOOMError",
                    "degradation_level": degradation_level,
                },
            )
            if degradation_level >= 3:
                ctx.degradation_level = 3
                raise AppError(503, "MODEL_OOM", f"显存不足，三级降级后仍失败（{tool_name}）")
            degradation_level += 1
            ctx.degradation_level = degradation_level
            try:
                ctx.adapter.configure_degradation(degradation_level)
            except Exception:
                pass
            log_event(
                ctx.db,
                project_id=project_id,
                task_id=task_id,
                event_type="degradation",
                tool_name=tool_name,
                action="oom_degrade",
                decision="allow",
                summary=f"显存不足，触发 {degradation_level} 级降级：{degradation_policies[degradation_level - 1]}",
                meta={"level": degradation_level, "tool_name": tool_name},
            )
        except ModelNotReadyError as exc:
            last_kind = "not_ready"
            log_event(
                ctx.db,
                project_id=project_id,
                task_id=task_id,
                event_type="model_call",
                tool_name=tool_name,
                action="invoke",
                decision="failed",
                summary=f"本地模型未就绪：{tool_name}",
                meta={
                    "adapter": getattr(ctx.adapter, "name", "unknown"),
                    "duration_ms": int((time.monotonic() - started) * 1000),
                    "error_type": "ModelNotReadyError",
                },
            )
            raise AppError(503, "MODEL_NOT_READY", f"本地模型未就绪：{str(exc)[:240]}")
        except (FuturesTimeoutError, ModelTimeoutError):
            last_kind = "timeout"
            generic_attempts += 1
            log_event(
                ctx.db,
                project_id=project_id,
                task_id=task_id,
                event_type="model_call",
                tool_name=tool_name,
                action="invoke",
                decision="failed",
                summary=f"模型调用超时：{tool_name}",
                meta={
                    "adapter": getattr(ctx.adapter, "name", "unknown"),
                    "duration_ms": int((time.monotonic() - started) * 1000),
                    "attempt": generic_attempts,
                    "error_type": "timeout",
                },
            )
            if generic_attempts >= 2:
                raise AppError(504, "MODEL_TIMEOUT", f"模型调用超时（{tool_name}），已重试 1 次")
        except Exception as exc:
            last_kind = "error"
            generic_attempts += 1
            log_event(
                ctx.db,
                project_id=project_id,
                task_id=task_id,
                event_type="model_call",
                tool_name=tool_name,
                action="invoke",
                decision="failed",
                summary=f"模型调用失败：{tool_name}",
                meta={
                    "adapter": getattr(ctx.adapter, "name", "unknown"),
                    "duration_ms": int((time.monotonic() - started) * 1000),
                    "attempt": generic_attempts,
                    "error_type": type(exc).__name__,
                },
            )
            if generic_attempts >= 2:
                raise AppError(502, "MODEL_ERROR", f"模型调用失败（{tool_name}），已重试 1 次")
        finally:
            executor.shutdown(wait=False, cancel_futures=True)
            try:
                usage_events = ctx.adapter.consume_usage()
            except Exception:
                usage_events = []
            for event in usage_events:
                try:
                    record_usage(
                        ctx.db,
                        ctx.settings,
                        project_id=project_id,
                        task_id=task_id,
                        tool_name=tool_name,
                        provider=str(event.get("provider") or getattr(ctx.adapter, "name", "unknown")),
                        model=str(event.get("model") or ""),
                        kind=str(event.get("kind") or "unknown"),
                        image_units=int(event.get("image_units") or 0),
                        prompt_tokens=int(event.get("prompt_tokens") or 0),
                        completion_tokens=int(event.get("completion_tokens") or 0),
                    )
                except Exception:
                    pass


def _read_asset_bytes(ctx: ToolContext, project_id: str, asset_id: str) -> tuple[Any, bytes, str]:
    with ctx.db.session() as s:
        asset = get_asset_row(s, project_id, asset_id)
        path = asset_file_path(ctx.settings, project_id, asset)
        filename = asset.original_filename
        data = path.read_bytes()
    return asset, data, filename


def _latest_mask_bytes(ctx: ToolContext, project_id: str, asset_id: str) -> bytes | None:
    with ctx.db.session() as s:
        row = s.scalars(
            select(Layer)
            .where(
                Layer.project_id == project_id,
                Layer.layer_type == "product",
                Layer.asset_id == asset_id,
                Layer.mask_relpath.is_not(None),
            )
            .order_by(Layer.created_at.desc(), Layer.id.desc())
            .limit(1)
        ).first()
        if row is None:
            row = s.scalars(
                select(Layer)
                .where(
                    Layer.project_id == project_id,
                    Layer.layer_type == "product",
                    Layer.mask_relpath.is_not(None),
                )
                .order_by(Layer.created_at.desc(), Layer.id.desc())
                .limit(1)
            ).first()
        relpath = row.mask_relpath if row else None
    if not relpath:
        return None
    from app.services.projects import project_sandbox

    sandbox = project_sandbox(ctx.settings, project_id)
    path = sandbox.resolve_rel(relpath)
    if not path.exists():
        return None
    return path.read_bytes()


def _validate_png_size(data: bytes) -> tuple[int, int]:
    try:
        with Image.open(io.BytesIO(data)) as img:
            img.load()
            if img.format != "PNG":
                raise ValueError("not png")
            return img.width, img.height
    except Exception:
        raise AppError(502, "MODEL_OUTPUT_INVALID", "模型输出图片结构校验失败")


def _create_version_artifact(
    ctx: ToolContext,
    *,
    project_id: str,
    task_id: str,
    kind: str,
    parent_version_id: str | None,
    image_bytes: bytes,
    meta: dict[str, Any],
) -> dict[str, Any]:
    width, height = _validate_png_size(image_bytes)
    meta = dict(meta or {})
    if ctx.degradation_level > 0:
        meta["degradation_level"] = ctx.degradation_level
        meta["degraded"] = True
    else:
        meta.setdefault("degradation_level", 0)
    version_id = new_id()
    relpath = f"outputs/{version_id}.png"
    from app.services.projects import project_sandbox

    sandbox = project_sandbox(ctx.settings, project_id)
    sandbox.ensure_dir("outputs")
    target = sandbox.resolve_rel(relpath)
    atomic_write_bytes(target, image_bytes)
    with ctx.db.session() as s:
        version = create_version_row(
            s,
            project_id=project_id,
            parent_version_id=parent_version_id,
            kind=kind,
            relpath=relpath,
            width=width,
            height=height,
            meta=meta,
        )
        log_audit(
            s,
            project_id=project_id,
            task_id=task_id,
            event_type="version_created",
            tool_name=kind,
            action="create_version",
            decision="allow",
            summary=f"生成版本节点：{kind}",
            meta={
                "version_id": version.id,
                "kind": kind,
                "width": width,
                "height": height,
                "parent_version_id": parent_version_id,
                "adapter": meta.get("adapter") if isinstance(meta, dict) else None,
                "mock": bool(meta.get("mock")) if isinstance(meta, dict) else None,
            },
        )
        version_id = version.id
    return {
        "version_id": version_id,
        "kind": kind,
        "parent_version_id": parent_version_id,
        "width": width,
        "height": height,
        "meta": meta,
        "degradation_level": ctx.degradation_level,
        "file_url": version_file_url(project_id, version_id),
    }


# ---------- 7 个工具处理器 ----------
def handle_analyze(ctx: ToolContext, *, project_id: str, task_id: str, input_data: dict, task_payload: dict) -> dict:
    asset_id = input_data.get("asset_id") or task_payload.get("asset_id")
    if not asset_id:
        raise AppError(422, "VALIDATION_ERROR", "缺少 asset_id")
    _, data, filename = _read_asset_bytes(ctx, project_id, asset_id)  # type: ignore[misc]
    scene = input_data.get("scene_description") or task_payload.get("scene_description")

    def _call() -> AnalysisResult:
        result = ctx.adapter.analyze_product_image(
            image_bytes=data, filename=filename, scene_description=scene
        )
        return AnalysisResult.model_validate(result)

    analysis = _invoke_model(
        ctx,
        project_id=project_id,
        task_id=task_id,
        tool_name="analyze_product_image",
        fn=_call,
    )
    output = analysis.model_dump()
    output["degradation_level"] = ctx.degradation_level
    return output


def handle_extract_mask(ctx: ToolContext, *, project_id: str, task_id: str, input_data: dict, task_payload: dict) -> dict:
    asset_id = input_data.get("asset_id") or task_payload.get("asset_id")
    if not asset_id:
        raise AppError(422, "VALIDATION_ERROR", "缺少 asset_id")
    asset, data, _ = _read_asset_bytes(ctx, project_id, asset_id)  # type: ignore[misc]

    def _call() -> tuple[bytes, dict[str, Any]]:
        mask_bytes, meta = ctx.adapter.extract_product_mask(image_bytes=data)
        width, height = _validate_png_size(mask_bytes)
        if not isinstance(meta, dict):
            raise ValueError("mask meta invalid")
        coverage = float(meta.get("coverage", 1.0))
        if coverage < 0 or coverage > 1:
            raise ValueError("coverage invalid")
        meta = {**meta, "width": width, "height": height}
        return mask_bytes, meta

    mask_bytes, meta = _invoke_model(
        ctx,
        project_id=project_id,
        task_id=task_id,
        tool_name="extract_product_mask",
        fn=_call,
    )
    layer_id = new_id()
    relpath = f"masks/{layer_id}.png"
    from app.services.projects import project_sandbox

    sandbox = project_sandbox(ctx.settings, project_id)
    sandbox.ensure_dir("masks")
    atomic_write_bytes(sandbox.resolve_rel(relpath), mask_bytes)
    now = now_iso()
    with ctx.db.session() as s:
        layer = Layer(
            id=layer_id,
            project_id=project_id,
            asset_id=asset.id,
            layer_type="product",
            name=f"商品主体-{asset.original_filename[:80]}",
            z_index=10,
            visible=True,
            locked=True,
            text_content=None,
            mask_relpath=relpath,
            created_at=now,
            updated_at=now,
        )
        s.add(layer)
        s.flush()
        log_audit(
            s,
            project_id=project_id,
            task_id=task_id,
            event_type="layer_created",
            tool_name="extract_product_mask",
            action="create_protected_layer",
            decision="allow",
            summary="创建受保护商品图层（Protected Mask，默认锁定）",
            meta={"layer_id": layer_id, "asset_id": asset.id, "coverage": meta.get("coverage")},
        )
    return {
        "layer_id": layer_id,
        "asset_id": asset.id,
        "mask_url": f"/api/v1/projects/{project_id}/layers/{layer_id}/mask",
        "width": meta.get("width"),
        "height": meta.get("height"),
        "coverage": meta.get("coverage"),
        "bbox": meta.get("bbox"),
        "adapter": meta.get("adapter", "mock"),
        "mock": bool(meta.get("mock", True)),
        "degradation_level": ctx.degradation_level,
    }


def handle_generate(ctx: ToolContext, *, project_id: str, task_id: str, input_data: dict, task_payload: dict) -> dict:
    asset_id = input_data.get("asset_id") or task_payload.get("asset_id")
    if not asset_id:
        raise AppError(422, "VALIDATION_ERROR", "缺少 asset_id")
    _, data, _ = _read_asset_bytes(ctx, project_id, asset_id)  # type: ignore[misc]
    mask_bytes = _latest_mask_bytes(ctx, project_id, asset_id)
    previous_analyze = _latest_succeeded_output(ctx.db, task_id, ("analyze_product_image",))
    prompt = (
        input_data.get("prompt")
        or task_payload.get("prompt")
        or (previous_analyze or {}).get("prompt_zh")
        or "电商商品主图，干净背景，柔和商业布光"
    )
    mode = input_data.get("mode") or task_payload.get("mode") or "draft"
    seed = input_data.get("seed")
    if seed is None:
        seed = task_payload.get("seed")
    size = 1024 if mode == "refine" else 512

    def _call() -> tuple[bytes, dict[str, Any]]:
        image_bytes, meta = ctx.adapter.generate_product_image(
            image_bytes=data,
            mask_bytes=mask_bytes,
            prompt=str(prompt),
            mode=str(mode),
            seed=seed,
            width=size,
            height=size,
        )
        _validate_png_size(image_bytes)
        if not isinstance(meta, dict):
            raise ValueError("meta invalid")
        return image_bytes, meta

    image_bytes, meta = _invoke_model(
        ctx,
        project_id=project_id,
        task_id=task_id,
        tool_name="generate_product_image",
        fn=_call,
    )
    reference_asset_id = input_data.get("reference_asset_id") or task_payload.get("reference_asset_id")
    if reference_asset_id:
        meta = {**meta, "reference_asset_id": reference_asset_id}
    parent_version_id = _previous_version_id(ctx, task_id)
    return _create_version_artifact(
        ctx,
        project_id=project_id,
        task_id=task_id,
        kind="draft" if mode == "draft" else "refine",
        parent_version_id=parent_version_id,
        image_bytes=image_bytes,
        meta=meta,
    )


def _read_version_bytes(ctx: ToolContext, project_id: str, version_id: str) -> tuple[Version, bytes]:
    from app.services.projects import version_file_path

    with ctx.db.session() as s:
        version = get_version_row(s, project_id, version_id)
        path = version_file_path(ctx.settings, project_id, version)
        data = path.read_bytes()
    return version, data


def handle_relight(ctx: ToolContext, *, project_id: str, task_id: str, input_data: dict, task_payload: dict) -> dict:
    version_id = (
        input_data.get("version_id")
        or task_payload.get("version_id")
        or _previous_version_id(ctx, task_id)
    )
    if not version_id:
        raise AppError(422, "VALIDATION_ERROR", "缺少 version_id")
    version, data = _read_version_bytes(ctx, project_id, version_id)
    direction = str(input_data.get("light_direction") or task_payload.get("light_direction") or "top-left")
    intensity_raw = input_data.get("intensity")
    if intensity_raw is None:
        intensity_raw = task_payload.get("intensity", 0.5)
    intensity = max(0.0, min(1.0, float(intensity_raw)))

    def _call() -> tuple[bytes, dict[str, Any]]:
        image_bytes, meta = ctx.adapter.relight_image(
            image_bytes=data, light_direction=direction, intensity=intensity
        )
        _validate_png_size(image_bytes)
        if not isinstance(meta, dict):
            raise ValueError("meta invalid")
        return image_bytes, meta

    image_bytes, meta = _invoke_model(
        ctx,
        project_id=project_id,
        task_id=task_id,
        tool_name="relight_image",
        fn=_call,
    )
    return _create_version_artifact(
        ctx,
        project_id=project_id,
        task_id=task_id,
        kind="relight",
        parent_version_id=version.id,
        image_bytes=image_bytes,
        meta=meta,
    )


def handle_upscale(ctx: ToolContext, *, project_id: str, task_id: str, input_data: dict, task_payload: dict) -> dict:
    version_id = (
        input_data.get("version_id")
        or task_payload.get("version_id")
        or _previous_version_id(ctx, task_id)
    )
    if not version_id:
        raise AppError(422, "VALIDATION_ERROR", "缺少 version_id")
    version, data = _read_version_bytes(ctx, project_id, version_id)
    target = str(input_data.get("target") or task_payload.get("target") or "2K")
    if target not in {"2K", "4K"}:
        raise AppError(422, "VALIDATION_ERROR", "target 只能是 2K 或 4K")

    def _call() -> tuple[bytes, dict[str, Any]]:
        image_bytes, meta = ctx.adapter.upscale_image(
            image_bytes=data,
            target=target,
            max_edge_2k=ctx.settings.mock_upscale_2k_edge,
            max_edge_4k=ctx.settings.mock_upscale_4k_edge,
        )
        _validate_png_size(image_bytes)
        if not isinstance(meta, dict):
            raise ValueError("meta invalid")
        return image_bytes, meta

    image_bytes, meta = _invoke_model(
        ctx,
        project_id=project_id,
        task_id=task_id,
        tool_name="upscale_image",
        fn=_call,
    )
    return _create_version_artifact(
        ctx,
        project_id=project_id,
        task_id=task_id,
        kind="upscale",
        parent_version_id=version.id,
        image_bytes=image_bytes,
        meta=meta,
    )


def handle_check_compliance(ctx: ToolContext, *, project_id: str, task_id: str, input_data: dict, task_payload: dict) -> dict:
    version_id = (
        input_data.get("version_id")
        or task_payload.get("version_id")
        or _previous_version_id(ctx, task_id)
    )
    texts: list[str] = []
    for key in ("texts", "extra_texts"):
        raw = input_data.get(key)
        if isinstance(raw, list):
            texts.extend([str(x) for x in raw if str(x).strip()])
    raw_payload_texts = task_payload.get("texts")
    if isinstance(raw_payload_texts, list):
        texts.extend([str(x) for x in raw_payload_texts if str(x).strip()])
    with ctx.db.session() as s:
        result = run_compliance_check(
            s,
            project_id,
            texts=texts,
            version_id=version_id,
            purpose="canvas_check",
            task_id=task_id,
        )
    return result.model_dump()


def handle_export(ctx: ToolContext, *, project_id: str, task_id: str, input_data: dict, task_payload: dict) -> dict:
    version_id = (
        input_data.get("version_id")
        or task_payload.get("version_id")
        or _previous_version_id(ctx, task_id)
    )
    if not version_id:
        raise AppError(422, "VALIDATION_ERROR", "缺少 version_id")
    channel_key = input_data.get("channel_key")
    if not channel_key:
        raise AppError(422, "VALIDATION_ERROR", "缺少 channel_key")
    texts = [str(x) for x in (input_data.get("texts") or []) if str(x).strip()]
    if not texts and isinstance(input_data.get("extra_texts"), list):
        texts = [str(x) for x in input_data["extra_texts"] if str(x).strip()]
    try:
        req = ExportRequest(
            version_id=version_id,
            channel_key=str(channel_key),
            filename=input_data.get("filename"),
            confirmed=bool(input_data.get("confirmed", False)),
            confirm_overwrite=bool(input_data.get("confirm_overwrite", False)),
            texts=texts,
        )
    except ValidationError as exc:
        raise AppError(422, "VALIDATION_ERROR", f"导出参数校验失败：{_format_validation_error(exc)}")
    out = export_image_service(ctx.db, ctx.settings, project_id, req, task_id=task_id)
    return out.model_dump()


_HANDLERS: dict[str, Callable[..., dict]] = {
    "analyze_product_image": handle_analyze,
    "extract_product_mask": handle_extract_mask,
    "generate_product_image": handle_generate,
    "relight_image": handle_relight,
    "upscale_image": handle_upscale,
    "check_compliance": handle_check_compliance,
    "export_image": handle_export,
}


def execute_tool(
    ctx: ToolContext,
    *,
    task_id: str,
    step_id: str,
    project_id: str,
    tool_name: str,
    input_data: dict[str, Any],
    task_payload: dict[str, Any],
) -> dict[str, Any]:
    decision = PERMISSION_POLICY.get(tool_name)
    if decision is None:
        log_event(
            ctx.db,
            project_id=project_id,
            task_id=task_id,
            event_type="permission_decision",
            tool_name=tool_name,
            action="execute",
            decision="deny",
            summary=f"拒绝未知工具：{tool_name}",
            meta={"step_id": step_id},
        )
        raise AppError(403, "PERMISSION_DENIED", f"未知工具被拒绝：{tool_name}")
    if decision == "ask" and not bool(input_data.get("confirmed", False)):
        log_event(
            ctx.db,
            project_id=project_id,
            task_id=task_id,
            event_type="permission_decision",
            tool_name=tool_name,
            action="execute",
            decision="ask",
            summary="工具需要用户确认",
            meta={"step_id": step_id},
        )
        raise AppError(409, "CONFIRMATION_REQUIRED", "该操作需要用户确认")
    confirmed = bool(input_data.get("confirmed", False))
    effective_decision = "allow" if (decision == "ask" and confirmed) else decision
    log_event(
        ctx.db,
        project_id=project_id,
        task_id=task_id,
        event_type="tool_call",
        tool_name=tool_name,
        action="execute",
        decision=effective_decision,
        summary=f"调用工具：{tool_name}",
        meta={
            "step_id": step_id,
            "input_keys": sorted(str(k) for k in input_data.keys()),
            "policy": decision,
            "confirmed": confirmed,
        },
    )
    handler = _HANDLERS[tool_name]
    return handler(
        ctx,
        project_id=project_id,
        task_id=task_id,
        input_data=input_data,
        task_payload=task_payload,
    )

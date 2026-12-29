"""Add desktop-only canvas output to the existing authenticated FastAPI service."""
import io
from batch_bridge import install_batch_routes
from trial_bridge import install_trial_routes
import json

from fastapi import Depends, File, Form, UploadFile
from PIL import Image
from pydantic import ConfigDict, ValidationError

from app.api.deps import get_db, get_settings
from app.core.auth import require_auth
from app.core.config import Settings
from app.core.errors import AppError
from app.core.timeutil import new_id
from app.models.db import Database
from app.schemas.models import ExportOut, ExportRequest, ComplianceCheckRequest
from app.services.exports import execute_export_attempt
from app.services.images import atomic_write_bytes, png_bytes
from app.services.knowledge import get_channel, load_compliance_wordlist
from app.services.projects import (get_asset_row, get_version_row, get_project_row,
                                   project_sandbox, create_version_row)


class LayoutRequest(ExportRequest):
    model_config = ConfigDict(extra="forbid", strict=True)
    asset_id: str | None = None


def install_layout_route(app):
    install_batch_routes(app)
    install_trial_routes(app)

    @app.post("/api/v1/layout-check", dependencies=[Depends(require_auth)])
    def check_sample(body: ComplianceCheckRequest):
        terms = load_compliance_wordlist()["terms"]
        hits = [t for t in terms if any(t["term"].lower() in line.lower() for line in body.texts)]
        return {"passed": not hits, "hits": hits}

    @app.post("/api/v1/projects/{project_id}/layout-exports",
              dependencies=[Depends(require_auth)], response_model=ExportOut, status_code=201)
    def export_layout(project_id: str, spec: str = Form(...), file: UploadFile = File(...),
                      db: Database = Depends(get_db), settings: Settings = Depends(get_settings)):
        try:
            req = LayoutRequest.model_validate(json.loads(spec))
        except (ValidationError, ValueError, RecursionError):
            raise AppError(422, "VALIDATION_ERROR", "请核对画板规格和文字")
        if not req.confirmed:
            raise AppError(409, "CONFIRMATION_REQUIRED", "请确认导出")
        if not (bool(req.asset_id) ^ bool(req.version_id)):
            raise AppError(422, "SOURCE_REQUIRED", "请选择一个原图或版本")
        channel = get_channel(req.channel_key)
        if file.filename != "board.png" or file.content_type != "image/png":
            raise AppError(422, "INVALID_FORMAT", "仅接受画板 PNG")
        raw = file.file.read(settings.max_upload_bytes + 1)
        if len(raw) > settings.max_upload_bytes:
            raise AppError(413, "FILE_TOO_LARGE", "画板超出上传限制")
        try:
            with Image.open(io.BytesIO(raw), formats=["PNG"]) as image:
                if image.size != (channel.width, channel.height) or image.is_animated:
                    raise ValueError()
                image.load()
                clean = png_bytes(image.convert("RGB"))
        except (ValueError, OSError, SyntaxError, Image.DecompressionBombError):
            raise AppError(422, "INVALID_CANVAS", "PNG 文件无效或画板尺寸不匹配")
        target = None
        try:
            with db.session() as session:
                project = get_project_row(session, project_id)
                active = project.current_version_id
                if req.version_id:
                    get_version_row(session, project_id, req.version_id)
                else:
                    get_asset_row(session, project_id, req.asset_id)
                sandbox = project_sandbox(settings, project_id)
                sandbox.ensure_dir("outputs")
                relative = "outputs/" + new_id() + ".png"
                target = sandbox.resolve_rel(relative)
                atomic_write_bytes(target, clean)
                version = create_version_row(
                    session, project_id=project_id, parent_version_id=req.version_id,
                    kind="layout", relpath=relative, width=channel.width, height=channel.height,
                    meta={"channel_key": channel.key, "source_asset_id": req.asset_id})
                project.current_version_id = active
                request = req.model_copy(update={"version_id": version.id})
                attempt = execute_export_attempt(session, settings, project_id, request)
                if not attempt.export:
                    if attempt.status == "blocked":
                        raise AppError(422, "COMPLIANCE_BLOCKED", attempt.message or "文案未通过")
                    if attempt.status == "overwrite_required":
                        raise AppError(409, "OVERWRITE_CONFIRMATION_REQUIRED", "同名文件已存在")
                    raise AppError(500, "EXPORT_FAILED", "导出失败")
            return attempt.export
        except Exception:
            if target:
                target.unlink(missing_ok=True)
            raise

    return app

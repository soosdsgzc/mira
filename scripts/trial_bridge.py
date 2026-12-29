"""Local trial photography. These endpoints have no path to the model adapter."""
from __future__ import annotations

import base64
import io
import json
from typing import Literal

from fastapi import APIRouter, Depends, File, Form, UploadFile
from fastapi.responses import FileResponse
from PIL import Image
from pydantic import BaseModel, ConfigDict, Field, ValidationError

from app.api.deps import get_db, get_settings
from app.core.auth import require_auth
from app.core.config import Settings
from app.core.errors import AppError
from app.core.timeutil import new_id
from app.models.db import Database
from app.schemas.models import VersionOut
from app.services.audit import log_audit
from app.services.images import atomic_write_bytes, inspect_image_bytes, png_bytes
from app.services.knowledge import get_channel
from app.services.projects import (
    create_version_row, get_asset_row, get_project_row, project_sandbox, version_to_out,
)
from app.services.studio import SETS, Method, SetName, open_product, separate


class MatteOut(BaseModel):
    method: Method
    bounds: tuple[float, float, float, float]
    mask: str | None


class TrialSpec(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)
    asset_id: str = Field(min_length=1, max_length=64)
    channel_key: Literal["1:1", "3:4", "9:16", "16:9"]
    scene: SetName
    scale: float = Field(ge=0.5, le=1.25)
    x: float = Field(ge=0, le=1)
    y: float = Field(ge=0, le=1)
    shadow: bool
    keep: bool


def _read(file: UploadFile, settings: Settings) -> bytes:
    data = file.file.read(settings.max_upload_bytes + 1)
    if len(data) > settings.max_upload_bytes:
        raise AppError(413, "FILE_TOO_LARGE", "图片超过上传限制")
    return data


def install_trial_routes(app):
    router = APIRouter(prefix="/api/v1", dependencies=[Depends(require_auth)])

    @router.get("/studio-trial/sets", response_class=FileResponse)
    def sets():
        if not SETS.is_file():
            raise AppError(503, "SETS_MISSING", "本机试拍背景未安装，请使用完整安装包")
        return FileResponse(SETS, media_type="image/png")

    @router.post("/studio-trial/subject", response_model=MatteOut)
    def subject(file: UploadFile = File(...), settings: Settings = Depends(get_settings)):
        data = _read(file, settings)
        info = inspect_image_bytes(data)
        if file.content_type != info.media_type:
            raise AppError(415, "UNSUPPORTED_FILE_TYPE", "图片格式不一致，请换一张静态商品图")
        item = separate(open_product(data, limit=2048))
        w, h = item.mask.size
        l, t, r, b = item.bbox
        matte = None
        if item.method == "solid":
            image = Image.new("L", (w, h), 255)
            image.putalpha(item.mask)
            matte = base64.b64encode(png_bytes(image)).decode("ascii")
        return MatteOut(method=item.method, bounds=(l / w, t / h, r / w, b / h), mask=matte)

    @router.post("/projects/{project_id}/trial-versions", response_model=VersionOut, status_code=201)
    def save_trial(project_id: str, spec: str = Form(...), file: UploadFile = File(...),
                   db: Database = Depends(get_db), settings: Settings = Depends(get_settings)):
        try:
            req = TrialSpec.model_validate(json.loads(spec))
        except (ValidationError, ValueError, RecursionError):
            raise AppError(422, "VALIDATION_ERROR", "请核对试拍参数") from None
        channel = get_channel(req.channel_key)
        if file.filename != "trial.png" or file.content_type != "image/png":
            raise AppError(415, "INVALID_FORMAT", "试拍版本只接受 PNG")
        try:
            with Image.open(io.BytesIO(_read(file, settings)), formats=["PNG"]) as image:
                if image.size != (channel.width, channel.height) or image.is_animated:
                    raise ValueError()
                image.load()
                pixels = image.convert("RGB")
                pixels.info.clear()
                clean = png_bytes(pixels)
        except (ValueError, OSError, SyntaxError, Image.DecompressionBombError):
            raise AppError(422, "INVALID_CANVAS", "试拍图已损坏或尺寸与画板不符") from None
        target = None
        try:
            with db.session() as s:
                project = get_project_row(s, project_id)
                get_asset_row(s, project_id, req.asset_id)
                sandbox = project_sandbox(settings, project_id)
                sandbox.ensure_dir("outputs")
                relative = f"outputs/{new_id()}.png"
                target = sandbox.resolve_rel(relative)
                atomic_write_bytes(target, clean)
                version = create_version_row(
                    s, project_id=project_id, parent_version_id=None, kind="trial",
                    relpath=relative, width=channel.width, height=channel.height,
                    meta={"adapter": "local_studio", "source_asset_id": req.asset_id,
                          "trial": req.model_dump(exclude={"asset_id"})},
                )
                log_audit(s, project_id=project_id, event_type="version_created", action="trial",
                          summary="保存本机试拍版本", meta={"version_id": version.id, "scene": req.scene})
                result = version_to_out(version, project.current_version_id)
            return result
        except Exception:
            if target is not None:
                target.unlink(missing_ok=True)
            raise

    app.include_router(router)

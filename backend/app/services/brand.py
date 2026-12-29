from __future__ import annotations

import io
from pathlib import Path
from typing import Any

from PIL import Image

from app.core.config import Settings
from app.core.errors import AppError
from app.core.timeutil import now_iso
from app.models.db import Database
from app.models.entities import BrandKit
from app.schemas.models import BrandKitOut, BrandKitUpdate
from app.services.audit import log_audit
from app.services.images import atomic_write_bytes, inspect_image_bytes

BRAND_ID = "default"
LOGO_REL = "brand/logo.png"
_DEFAULTS: dict[str, Any] = {
    "brand_name": None,
    "slogan": None,
    "primary_color": "#a8cff4",
    "text_color": "#ffffff",
    "price_prefix": "",
    "font_family": "pingfang",
}


def _logo_url(row: BrandKit | None) -> str | None:
    return "/api/v1/brand-kit/logo" if row is not None and row.logo_relpath else None


def _out(row: BrandKit | None) -> BrandKitOut:
    if row is None:
        return BrandKitOut(**_DEFAULTS, logo_url=None, updated_at=None)
    return BrandKitOut(
        brand_name=row.brand_name,
        slogan=row.slogan,
        primary_color=row.primary_color,
        text_color=row.text_color,
        price_prefix=row.price_prefix,
        font_family=row.font_family if row.font_family in {"pingfang", "songti"} else "pingfang",
        logo_url=_logo_url(row),
        updated_at=row.updated_at,
    )


def logo_path(settings: Settings) -> Path:
    return (settings.data_dir / LOGO_REL).resolve()


def get_brand_kit(db: Database) -> BrandKitOut:
    with db.session() as s:
        return _out(s.get(BrandKit, BRAND_ID))


def get_brand_snapshot(db: Database) -> dict[str, Any]:
    """供批量任务创建时快照品牌配置（不随之后修改影响已提交任务）。"""
    with db.session() as s:
        row = s.get(BrandKit, BRAND_ID)
        data = dict(_DEFAULTS)
        logo_rel = None
        configured = row is not None and bool(
            row.brand_name
            or row.slogan
            or row.price_prefix
            or row.logo_relpath
            or row.font_family != "pingfang"
            or row.primary_color != "#a8cff4"
            or row.text_color != "#ffffff"
        )
        if row is not None:
            data.update(
                {
                    "brand_name": row.brand_name,
                    "slogan": row.slogan,
                    "primary_color": row.primary_color,
                    "text_color": row.text_color,
                    "price_prefix": row.price_prefix,
                    "font_family": row.font_family,
                }
            )
            logo_rel = row.logo_relpath
    data["logo_relpath"] = logo_rel
    data["configured"] = configured
    return data


def update_brand_kit(db: Database, payload: BrandKitUpdate) -> BrandKitOut:
    now = now_iso()
    with db.session() as s:
        row = s.get(BrandKit, BRAND_ID)
        if row is None:
            row = BrandKit(
                id=BRAND_ID,
                brand_name=None,
                slogan=None,
                primary_color=payload.primary_color,
                text_color=payload.text_color,
                price_prefix=payload.price_prefix,
                font_family=payload.font_family,
                logo_relpath=None,
                updated_at=now,
            )
            s.add(row)
        row.brand_name = payload.brand_name
        row.slogan = payload.slogan
        row.primary_color = payload.primary_color
        row.text_color = payload.text_color
        row.price_prefix = payload.price_prefix
        row.font_family = payload.font_family
        row.updated_at = now
        s.flush()
        log_audit(
            s,
            event_type="brand_kit_updated",
            tool_name="brand_kit",
            action="update",
            decision="allow",
            summary="更新本机品牌套件",
            meta={
                "has_brand_name": bool(row.brand_name),
                "has_logo": bool(row.logo_relpath),
                "font_family": row.font_family,
                "price_prefix_len": len(row.price_prefix or ""),
            },
        )
        return _out(row)


def save_brand_logo(db: Database, settings: Settings, data: bytes) -> BrandKitOut:
    if not data:
        raise AppError(415, "INVALID_IMAGE", "Logo 文件为空")
    if len(data) > 5 * 1024 * 1024:
        raise AppError(413, "FILE_TOO_LARGE", "品牌 Logo 不能超过 5MB")
    inspect_image_bytes(data)
    try:
        with Image.open(io.BytesIO(data)) as img:
            rgba = img.convert("RGBA")
            buf = io.BytesIO()
            rgba.thumbnail((1200, 1200))
            rgba.save(buf, format="PNG")
            png = buf.getvalue()
            width, height = rgba.size
    except Exception as exc:
        raise AppError(415, "INVALID_IMAGE", "品牌 Logo 图片无法解码") from exc
    target = logo_path(settings)
    atomic_write_bytes(target, png)
    now = now_iso()
    with db.session() as s:
        row = s.get(BrandKit, BRAND_ID)
        if row is None:
            row = BrandKit(id=BRAND_ID, updated_at=now, **_DEFAULTS)
            s.add(row)
        row.logo_relpath = LOGO_REL
        row.updated_at = now
        s.flush()
        log_audit(
            s,
            event_type="brand_logo_updated",
            tool_name="brand_kit",
            action="upload_logo",
            decision="allow",
            summary="更新品牌 Logo",
            meta={"width": width, "height": height, "size_bytes": len(png)},
        )
        return _out(row)


def delete_brand_logo(db: Database, settings: Settings) -> BrandKitOut:
    try:
        logo_path(settings).unlink(missing_ok=True)
    except OSError:
        pass
    now = now_iso()
    with db.session() as s:
        row = s.get(BrandKit, BRAND_ID)
        if row is None:
            row = BrandKit(id=BRAND_ID, updated_at=now, **_DEFAULTS)
            s.add(row)
        row.logo_relpath = None
        row.updated_at = now
        s.flush()
        return _out(row)


def get_logo_file(settings: Settings) -> Path:
    path = logo_path(settings)
    if not path.exists():
        raise AppError(404, "NOT_FOUND", "尚未上传品牌 Logo")
    return path

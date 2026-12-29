"""Store templates, cross-project asset picking and batch selection/export (0.4.4).

All data is stored in the local Workdesk SQLite store and immutable files under
`data/desk-v1/`. Rendering is deterministic Pillow code; no model is called.
"""
from __future__ import annotations

import base64
import hashlib
import io
import json
import os
import re
import threading
import unicodedata
from contextlib import contextmanager
from datetime import datetime, timezone
from pathlib import Path
from typing import Any
from zipfile import ZIP_STORED, ZipFile

from PIL import Image, ImageOps
from sqlalchemy import select

from app.core.config import BACKEND_ROOT, Settings
from app.core.errors import AppError
from app.core.paths import sanitize_upload_filename
from app.core.timeutil import new_id, now_iso
from app.models.db import Database
from app.models.entities import Asset, BatchItem, BatchJob, CanvasState, ExportRecord, Project, Version
from app.services import brand as brand_service
from app.services.compliance import text_hits
from app.services.exports import get_export_file
from app.services.images import atomic_write_bytes, inspect_image_bytes
from app.services.knowledge import get_channel_map, load_compliance_wordlist
from app.services.projects import (
    asset_file_path,
    get_asset_row,
    get_project_row,
    get_version_row,
    project_sandbox,
    version_file_path,
)
from app.services.template_models import (
    BoardParamsOut,
    ComplianceCheckOut,
    Decision,
    DecisionsUpdate,
    DraftCreate,
    DraftPreviewOut,
    DraftPreviewRequest,
    DraftProduct,
    DraftProductInput,
    DraftSave,
    TemplateDraftSummary,
    DraftTemplateRef,
    ExampleAsset,
    ExampleAssetsOut,
    ExportCheckItem,
    ExportCheckRequest,
    ExportCheckOut,
    ExportItemOut,
    ItemParamsOut,
    LibraryImport,
    LibraryImportOut,
    LibraryItem,
    LibraryList,
    ProductOrigin,
    RemovedOut,
    SelectionCandidateOut,
    SelectionDetail,
    SelectionEdit,
    SelectionEditPreviewOut,
    SelectionEditPreviewRequest,
    SelectionExportOut,
    SelectionExportRequest,
    SelectionFields,
    SelectionFromDraft,
    SelectionFromJob,
    SelectionSummary,
    TemplateBoard,
    TemplateBrand,
    TemplateCopy,
    TemplateCreate,
    TemplateDetail,
    TemplateDraft,
    TemplateEdit,
    TemplateItem,
    TemplatePreviewOut,
    TemplatePreviewRequest,
    TemplateSnapshot,
    TemplateSource,
    TemplateSummary,
)
from app.services.template_render import (
    channel_size,
    encode_png,
    hex_rgb,
    open_image,
    render_board,
    role_for_name,
    thumbnail_png,
)
from app.services.workdesk import Workdesk

ALL_CHANNELS = ["1:1", "3:4", "9:16", "16:9"]
MAX_PRODUCTS = 30
MAX_DRAFT_BYTES = 4_000_000
MAX_COVER_EDGE = 800
OC_NOTE = "仅检查可编辑文字（商品名、卖点、价格与可编辑文字层），未对图片像素做 OCR 识别"
_STATUSES = ["unselected", "approved", "needs_revision", "rejected"]
_EXPORT_LOCK = threading.Lock()
_SOURCE_LOCKS: dict[str, threading.Lock] = {}
_SOURCE_LOCKS_GUARD = threading.Lock()


@contextmanager
def _source_lock(kind: str, source_id: str):
    """Serialize only writes for the same draft/job, never the whole application."""
    key = f"{kind}:{source_id}"
    with _SOURCE_LOCKS_GUARD:
        lock = _SOURCE_LOCKS.setdefault(key, threading.Lock())
    with lock:
        yield


def _source_lock_id(kind: str, source_id: str) -> str:
    return hashlib.sha256(f"source:{kind}:{source_id}".encode("utf-8")).hexdigest()[:32]


def _locked_board() -> TemplateBoard:
    return TemplateBoard(x=0.5, y=0.5, zoom=1.0, fill="extend", paper="#ffffff", veil="none",
                         transparent=False, items=[])


# ---------- builtin templates ----------
def _item(
    ident: str,
    role: str,
    name: str,
    sample: str,
    x: float,
    y: float,
    w: float,
    h: float,
    size: float,
    color: str,
    font: str = "苹方",
    align: str = "left",
    **extra: Any,
) -> TemplateItem:
    return TemplateItem(
        id=ident,
        role=role,  # type: ignore[arg-type]
        name=name,
        sample_text=sample,
        x=x,
        y=y,
        w=w,
        h=h,
        size=size,
        color=color,
        font=font,  # type: ignore[arg-type]
        align=align,  # type: ignore[arg-type]
        **extra,
    )


def _builtin_snapshot(name: str) -> TemplateSnapshot:
    if name == "editorial":
        board = TemplateBoard(
            x=0.67, y=0.55, zoom=0.82, fill="solid", paper="#f5f4f0", veil="none",
            items=[
                _item("bi-ed-title", "title", "标题", "冰蓝香氛", 0.06, 0.075, 0.46, 0.16, 0.074,
                      "#1b2f45", "宋体"),
                _item("bi-ed-selling", "selling", "卖点", "清透留香 · 日常通勤", 0.06, 0.255, 0.42, 0.085,
                      0.034, "#49627a", "苹方"),
                _item("bi-ed-price", "price", "价格", "¥199", 0.06, 0.795, 0.34, 0.115, 0.068,
                      "#1b2f45", "Bodoni 72"),
            ],
        )
        b34 = TemplateBoard(
            x=0.67, y=0.55, zoom=0.82, fill="solid", paper="#f5f4f0", veil="none",
            items=[
                _item("bi-ed-title", "title", "标题", "冰蓝香氛", 0.06, 0.07, 0.46, 0.15, 0.072,
                      "#1b2f45", "宋体"),
                _item("bi-ed-selling", "selling", "卖点", "清透留香 · 日常通勤", 0.06, 0.235, 0.42, 0.08,
                      0.034, "#49627a", "苹方"),
                _item("bi-ed-price", "price", "价格", "¥199", 0.06, 0.815, 0.34, 0.105, 0.064,
                      "#1b2f45", "Bodoni 72"),
            ],
        )
        return TemplateSnapshot(channels=["1:1", "3:4"], boards={"1:1": board, "3:4": b34})
    if name == "glacier":
        boards: dict[str, TemplateBoard] = {}
        for ch, size in (("1:1", 0.074), ("3:4", 0.068), ("9:16", 0.062), ("16:9", 0.066)):
            boards[ch] = TemplateBoard(
                x=0.53, y=0.52, zoom=1.06, fill="cover", paper="#e6f1fb", veil="blue",
                items=[
                    _item("bi-gl-title", "title", "标题", "水影白瓶", 0.06, 0.075, 0.46, 0.14, size,
                          "#ffffff", "宋体", **{"shadow": True}),
                    _item("bi-gl-selling", "selling", "卖点", "水感清透 · 轻盈日常", 0.06, 0.245, 0.44, 0.08,
                          round(size * 0.43, 4), "#d8e9f7", "苹方", **{"shadow": True}),
                    _item("bi-gl-price", "price", "价格", "¥229", 0.06, 0.805, 0.34, 0.115,
                          round(size * 0.86, 4), "#eaf4ff", "Bodoni 72", **{"shadow": True}),
                ],
            )
        return TemplateSnapshot(channels=ALL_CHANNELS, boards=boards)
    boards = {}
    for ch, size in (("1:1", 0.074), ("3:4", 0.068), ("16:9", 0.068)):
        boards[ch] = TemplateBoard(
            x=0.54, y=0.53, zoom=1.08, fill="cover", paper="#fbf7f0", veil="cream",
            items=[
                _item("bi-li-title", "title", "标题", "暖光白瓶", 0.06, 0.075, 0.44, 0.15, size,
                      "#2f241b", "宋体"),
                _item("bi-li-selling", "selling", "卖点", "温润光泽 · 柔和肌理", 0.06, 0.25, 0.42, 0.08,
                      round(size * 0.44, 4), "#4f3e31", "苹方"),
                _item("bi-li-price", "price", "价格", "¥159", 0.06, 0.805, 0.32, 0.115,
                      round(size * 0.84, 4), "#5f3b20", "Bodoni 72"),
            ],
        )
    return TemplateSnapshot(channels=["1:1", "3:4", "16:9"], boards=boards)


BUILTIN_TEMPLATES: dict[str, dict[str, Any]] = {
    "builtin-editorial": {
        "name": "留白标题 · 活动主图",
        "snapshot": _builtin_snapshot("editorial"),
        "cover": "template-editorial.png",
        "cover_channel": "1:1",
    },
    "builtin-glacier": {
        "name": "冰蓝大促 · 多规格",
        "snapshot": _builtin_snapshot("glacier"),
        "cover": "template-glacier.png",
        "cover_channel": "1:1",
    },
    "builtin-linen": {
        "name": "暖阳石台 · 场景主图",
        "snapshot": _builtin_snapshot("linen"),
        "cover": "template-linen.png",
        "cover_channel": "1:1",
    },
}


# ---------- small helpers ----------
def _rel_path(desk: Workdesk, rel: str) -> Path:
    if rel.startswith("/") or ".." in Path(rel).parts:
        raise AppError(500, "BAD_INTERNAL_PATH", "内部文件路径无效")
    return desk.sandbox.resolve_rel("desk-v1/" + rel)


def _write_new_file_tracked(desk: Workdesk, rel: str, data: bytes) -> tuple[str, bool]:
    """Never overwrite an existing file. Returns (relative path, created_new)."""
    target = _rel_path(desk, rel)
    if target.exists():
        try:
            if target.is_file() and target.read_bytes() == data:
                return rel, False
        except OSError as exc:
            raise AppError(507, "STORAGE", "无法读取本机已有文件，请检查磁盘空间与权限") from exc
        p = Path(rel)
        for i in range(1, 1000):
            candidate = str(p.with_name(f"{p.stem}-{i}{p.suffix}"))
            other = _rel_path(desk, candidate)
            if not other.exists():
                rel, target = candidate, other
                break
            try:
                if other.is_file() and other.read_bytes() == data:
                    return candidate, False
            except OSError:
                break
        else:
            raise AppError(507, "STORAGE", "无法生成唯一的新文件")
    atomic_write_bytes(target, data)
    return rel, True


def _write_new_file(desk: Workdesk, rel: str, data: bytes) -> str:
    return _write_new_file_tracked(desk, rel, data)[0]


def _sha256_file(path: Path) -> tuple[str, int]:
    digest = hashlib.sha256()
    size = 0
    try:
        with open(path, "rb") as fh:
            while True:
                chunk = fh.read(1024 * 1024)
                if not chunk:
                    break
                digest.update(chunk)
                size += len(chunk)
    except OSError:
        raise AppError(404, "FILE_MISSING", "文件不存在或无法读取，请重新导入或导出") from None
    return digest.hexdigest(), size


def _json_digest(value: Any) -> str:
    raw = json.dumps(value, ensure_ascii=False, sort_keys=True, separators=(",", ":"), allow_nan=False)
    return hashlib.sha256(raw.encode("utf-8")).hexdigest()


def _record(row: dict) -> dict:
    return {"id": row["id"], "revision": row["revision"], "updated": row["updated"], "data": row["data"]}


def _brand_snapshot(db: Database) -> TemplateBrand | None:
    kit = brand_service.get_brand_snapshot(db)
    return TemplateBrand(
        brand_name=kit.get("brand_name"),
        slogan=kit.get("slogan"),
        primary_color=kit.get("primary_color") or "#a8cff4",
        text_color=kit.get("text_color") or "#ffffff",
        price_prefix=kit.get("price_prefix") or "",
        font_family=kit.get("font_family") if kit.get("font_family") in {"pingfang", "songti"} else "pingfang",
    )


def _params(snapshot: TemplateSnapshot) -> list[BoardParamsOut]:
    out: list[BoardParamsOut] = []
    for channel in snapshot.channels:
        board = snapshot.boards[channel]
        out.append(
            BoardParamsOut(
                channel=channel,
                x=board.x,
                y=board.y,
                zoom=board.zoom,
                fill=board.fill,
                paper=board.paper,
                veil=board.veil,
                transparent=board.transparent,
                item_count=len(board.items),
                items=[
                    ItemParamsOut(
                        role=i.role, name=i.name, color=i.color, x=i.x, y=i.y, w=i.w, h=i.h,
                        size=i.size, font=i.font, align=i.align,
                    )
                    for i in board.items
                ],
            )
        )
    return out


def _template_payload(snapshot: TemplateSnapshot) -> dict:
    return snapshot.model_dump(mode="json")


# ---------- cover rendering ----------
def _source_image_bytes(
    desk: Workdesk, db: Database, source: TemplateSource
) -> tuple[bytes, bool, str, tuple[int, int] | None]:
    """Return (raw image bytes, direct_cover, kind, forced size). Never trusts a path."""
    if source.candidate_id:
        assert source.selection_id is not None
        row = _get_selection(desk, source.selection_id)
        if not row:
            raise AppError(404, "SELECTION_NOT_FOUND", "选稿批次不存在，请重新打开")
        candidate = next((c for c in row["data"]["candidates"] if c["id"] == source.candidate_id), None)
        if not candidate:
            raise AppError(404, "CANDIDATE_NOT_FOUND", "选稿成片不存在")
        path = _rel_path(desk, candidate["relpath"])
        if not path.is_file():
            raise AppError(404, "FILE_MISSING", "成片文件不存在，请重新打开选稿")
        return path.read_bytes(), True, "candidate", None
    assert source.project_id is not None
    pid = source.project_id
    if source.export_id:
        with db.session() as s:
            get_project_row(s, pid)
            record = s.get(ExportRecord, source.export_id)
            if record is None or record.project_id != pid:
                raise AppError(404, "EXPORT_NOT_FOUND", "导出记录不存在")
        path, _filename = get_export_file(db, desk.settings, pid, source.export_id)
        return path.read_bytes(), True, "export", None
    if source.version_id:
        with db.session() as s:
            get_project_row(s, pid)
            version = get_version_row(s, pid, source.version_id)
            kind = version.kind
            path = version_file_path(desk.settings, pid, version)
        raw = path.read_bytes()
        return raw, kind in {"layout", "story"}, kind, None
    assert source.asset_id is not None
    with db.session() as s:
        get_project_row(s, pid)
        asset = get_asset_row(s, pid, source.asset_id)
        path = asset_file_path(desk.settings, pid, asset)
    return path.read_bytes(), False, "asset", None


def _cover_image(
    desk: Workdesk,
    db: Database,
    snapshot: TemplateSnapshot,
    source: TemplateSource,
    cover_channel: str,
    *,
    min_scale: float = 0.7,
) -> Image.Image:
    raw, direct, _kind, _ = _source_image_bytes(desk, db, source)
    image = open_image(raw, role="样板封面来源")
    if direct:
        return image
    board = snapshot.boards.get(cover_channel) or snapshot.boards[snapshot.channels[0]]
    return render_board(
        image, board, cover_channel, brand=snapshot.brand, min_scale=min_scale,
        use_sample=True, context=f"样板封面 · 规格 {cover_channel} · ",
    )


def _encoded_cover(image: Image.Image) -> tuple[bytes, int, int]:
    copy = image.copy()
    copy.thumbnail((MAX_COVER_EDGE, MAX_COVER_EDGE), Image.Resampling.LANCZOS)
    return encode_png(copy, compress_level=4), copy.width, copy.height


def _cover_url(template_id: str, builtin: bool) -> str:
    if builtin:
        return f"/api/v1/studio-batch/templates/builtin/{template_id}/cover"
    return f"/api/v1/studio-batch/templates/{template_id}/cover"


def _builtin_detail(template_id: str) -> TemplateDetail:
    spec = BUILTIN_TEMPLATES[template_id]
    snapshot: TemplateSnapshot = spec["snapshot"]
    return TemplateDetail(
        id=template_id,
        name=spec["name"],
        builtin=True,
        archived=False,
        editable=False,
        revision=0,
        created_at=None,
        updated_at=None,
        cover_url=_cover_url(template_id, True),
        cover_channel=spec["cover_channel"],
        cover_width=800,
        cover_height=800,
        sizes=list(snapshot.channels),
        brand_included=snapshot.brand is not None,
        params=_params(snapshot),
        snapshot=snapshot,
    )


def _custom_detail(row: dict) -> TemplateDetail:
    data = row["data"]
    snapshot = TemplateSnapshot.model_validate(data["snapshot"])
    return TemplateDetail(
        id=row["id"],
        name=data["name"],
        builtin=False,
        archived=bool(data.get("archived")),
        editable=True,
        revision=row["revision"],
        created_at=data.get("created_at"),
        updated_at=data.get("updated_at"),
        cover_url=_cover_url(row["id"], False),
        cover_channel=data.get("cover_channel") or snapshot.channels[0],
        cover_width=int(data.get("cover_width") or 0),
        cover_height=int(data.get("cover_height") or 0),
        sizes=list(snapshot.channels),
        brand_included=snapshot.brand is not None,
        params=_params(snapshot),
        snapshot=snapshot,
    )


def _load_template(desk: Workdesk, template_id: str) -> TemplateDetail:
    if template_id in BUILTIN_TEMPLATES:
        return _builtin_detail(template_id)
    row = desk.get("template", template_id)
    if not row:
        raise AppError(404, "TEMPLATE_NOT_FOUND", "样板不存在，可能已被移除")
    return _custom_detail(row)


def _load_template_snapshot_row(desk: Workdesk, template_id: str) -> tuple[TemplateSnapshot, str, bool]:
    if template_id in BUILTIN_TEMPLATES:
        spec = BUILTIN_TEMPLATES[template_id]
        return spec["snapshot"], spec["name"], False
    row = desk.get("template", template_id)
    if not row:
        raise AppError(404, "TEMPLATE_NOT_FOUND", "样板不存在，可能已被移除")
    if row["data"].get("archived"):
        raise AppError(409, "TEMPLATE_ARCHIVED", "这个样板已归档，请先恢复后再换商品")
    return TemplateSnapshot.model_validate(row["data"]["snapshot"]), row["data"]["name"], True


# ---------- template operations ----------
def list_templates(desk: Workdesk) -> list[dict]:
    builtins = [
        _builtin_detail(k).model_dump(mode="json", exclude={"snapshot"})
        for k in BUILTIN_TEMPLATES
    ]
    custom = [
        _custom_detail(row).model_dump(mode="json", exclude={"snapshot"})
        for row in desk.recent("template", -1)
    ]
    return builtins + custom


def get_template(desk: Workdesk, template_id: str) -> dict:
    return _load_template(desk, template_id).model_dump(mode="json")


def preview_template(desk: Workdesk, db: Database, req: TemplatePreviewRequest) -> TemplatePreviewOut:
    channel = req.cover_channel or req.snapshot.channels[0]
    if channel not in req.snapshot.channels:
        channel = req.snapshot.channels[0]
    image = _cover_image(desk, db, req.snapshot, req.source, channel, min_scale=req.min_scale)
    raw, pw, ph = thumbnail_png(image)
    return TemplatePreviewOut(
        image=base64.b64encode(raw).decode("ascii"),
        width=image.width,
        height=image.height,
        preview_width=pw,
        preview_height=ph,
        cover_channel=channel,  # type: ignore[arg-type]
    )


def create_template(desk: Workdesk, db: Database, req: TemplateCreate) -> dict:
    snapshot = req.snapshot.model_copy(deep=True)
    snapshot.brand = _brand_snapshot(db) if req.include_brand else None
    channel = req.cover_channel or snapshot.channels[0]
    if channel not in snapshot.channels:
        channel = snapshot.channels[0]
    image = _cover_image(desk, db, snapshot, req.source, channel)
    cover_raw, cw, chh = _encoded_cover(image)
    template_id = new_id()
    rel = f"templates/covers/{template_id}.png"
    written_rel = _write_new_file(desk, rel, cover_raw)
    now = now_iso()
    source_meta: dict[str, Any] = {"project_id": req.source.project_id}
    if req.source.asset_id:
        source_meta.update(kind="asset", id=req.source.asset_id)
    elif req.source.version_id:
        source_meta.update(kind="version", id=req.source.version_id)
    elif req.source.export_id:
        source_meta.update(kind="export", id=req.source.export_id)
    else:
        source_meta.update(kind="candidate", selection_id=req.source.selection_id, id=req.source.candidate_id)
    data = {
        "name": req.name,
        "archived": False,
        "snapshot": _template_payload(snapshot),
        "cover_relpath": written_rel,
        "cover_channel": channel,
        "cover_width": cw,
        "cover_height": chh,
        "created_at": now,
        "updated_at": now,
        "source": source_meta,
        "builtin": False,
    }
    try:
        row = desk.put("template", template_id, data, 0)
    except Exception:
        try:
            _rel_path(desk, written_rel).unlink(missing_ok=True)
        except OSError:
            pass
        raise
    return _custom_detail(row).model_dump(mode="json")


def update_template(desk: Workdesk, template_id: str, req: TemplateEdit) -> dict:
    if template_id in BUILTIN_TEMPLATES:
        raise AppError(409, "TEMPLATE_BUILTIN", "内置样板只读，可复制为我的样板后再修改")
    row = desk.get("template", template_id)
    if not row:
        raise AppError(404, "TEMPLATE_NOT_FOUND", "样板不存在")
    data = dict(row["data"])
    if req.name is not None:
        data["name"] = req.name
    if req.archived is not None:
        data["archived"] = req.archived
    data["updated_at"] = now_iso()
    saved = desk.put("template", template_id, data, req.revision)
    return _custom_detail(saved).model_dump(mode="json")


def copy_template(desk: Workdesk, template_id: str, req: TemplateCopy) -> dict:
    detail = _load_template(desk, template_id)
    if detail.builtin:
        cover_path = BACKEND_ROOT / "app" / "knowledge" / "studio" / BUILTIN_TEMPLATES[template_id]["cover"]
        if not cover_path.is_file():
            raise AppError(404, "TEMPLATE_COVER_MISSING", "内置样板封面缺失，请重新安装应用")
        cover_raw = cover_path.read_bytes()
    else:
        row = desk.get("template", template_id)
        assert row is not None
        cover_path = _rel_path(desk, row["data"]["cover_relpath"])
        if not cover_path.is_file():
            raise AppError(404, "TEMPLATE_COVER_MISSING", "样板封面文件缺失")
        cover_raw = cover_path.read_bytes()
    name = (req.name or f"{detail.name} · 副本")[:80]
    new_id_value = new_id()
    rel = f"templates/covers/{new_id_value}.png"
    written_rel = _write_new_file(desk, rel, cover_raw)
    now = now_iso()
    data = {
        "name": name,
        "archived": False,
        "snapshot": _template_payload(detail.snapshot),
        "cover_relpath": written_rel,
        "cover_channel": detail.cover_channel,
        "cover_width": detail.cover_width,
        "cover_height": detail.cover_height,
        "created_at": now,
        "updated_at": now,
        "source": {"kind": "copy", "from": template_id},
        "builtin": False,
    }
    try:
        row = desk.put("template", new_id_value, data, 0)
    except Exception:
        try:
            _rel_path(desk, written_rel).unlink(missing_ok=True)
        except OSError:
            pass
        raise
    return _custom_detail(row).model_dump(mode="json")


def template_cover_path(desk: Workdesk, template_id: str) -> Path:
    if template_id in BUILTIN_TEMPLATES:
        path = BACKEND_ROOT / "app" / "knowledge" / "studio" / BUILTIN_TEMPLATES[template_id]["cover"]
        if not path.is_file():
            raise AppError(404, "TEMPLATE_COVER_MISSING", "内置样板封面缺失")
        return path
    row = desk.get("template", template_id)
    if not row:
        raise AppError(404, "TEMPLATE_NOT_FOUND", "样板不存在")
    path = _rel_path(desk, row["data"]["cover_relpath"])
    if not path.is_file():
        raise AppError(404, "TEMPLATE_COVER_MISSING", "样板封面文件缺失")
    return path


# ---------- cross-project library ----------
_VERSION_KIND_LABELS = {
    "trial": "本机试拍",
    "repair": "原图修复",
    "layout": "画板排版",
    "story": "商品套图",
    "pipeline": "单图生成",
    "draft": "草图",
    "refine": "精修",
    "relight": "光影融合",
    "upscale": "超分放大",
    "mock": "模拟成片",
    "export": "导出成片",
}


def _version_label(kind: str) -> str:
    return _VERSION_KIND_LABELS.get(kind or "", "历史成片")


def _local_time_label(value: str) -> str:
    try:
        dt = datetime.fromisoformat(value.replace("Z", "+00:00"))
        if dt.tzinfo is None:
            dt = dt.replace(tzinfo=timezone.utc)
        return dt.astimezone().strftime("%m-%d %H:%M")
    except Exception:
        return ""


def _version_image_stem(version, asset_map: dict[str, object]) -> str:
    meta = version.meta if isinstance(version.meta, dict) else {}
    repair = meta.get("repair") if isinstance(meta.get("repair"), dict) else {}
    for key in ("target_asset_id", "source_asset_id"):
        aid = repair.get(key) or meta.get(key)
        asset = asset_map.get(aid) if aid else None
        if asset is not None:
            name = str(getattr(asset, "original_filename", "") or "").strip()
            if name:
                return name.rsplit(".", 1)[0].strip()[:80]
    return ""


def _version_display_title(version, ordinal: int, asset_map: dict[str, object]) -> tuple[str, str]:
    label = _version_label(version.kind)
    code = f"V{ordinal:02d}"
    stem = _version_image_stem(version, asset_map)
    title = f"{label} · {code}"
    if stem:
        title = f"{title} · {stem}"
    return title, code


def _version_display_name(project_name: str, kind: str, created_at: str, title: str = "") -> str:
    label = _version_label(kind)
    when = _local_time_label(created_at)
    if title:
        base = title
    else:
        base = f"{project_name} · {label}成片"
    return f"{base} · {when}" if when else base


def _thumbnail_url(project_id: str, source_type: str, source_id: str) -> str:
    return (f"/api/v1/studio-batch/templates/library/thumbnail/{source_type}/"
            f"{project_id}/{source_id}")


def list_library(desk: Workdesk, db: Database) -> LibraryList:
    items: list[LibraryItem] = []
    with db.session() as s:
        projects = list(s.scalars(select(Project).order_by(Project.updated_at.desc(), Project.id.desc())))
        project_map = {p.id: p for p in projects}
        if projects:
            assets = list(s.scalars(select(Asset).order_by(Asset.created_at.desc(), Asset.id.desc())))
            versions = list(s.scalars(select(Version).order_by(Version.created_at.desc(), Version.id.desc())))
        else:
            assets, versions = [], []
    asset_map = {a.id: a for a in assets}
    version_ordinals: dict[str, int] = {}
    by_project: dict[str, int] = {}
    for version in sorted(versions, key=lambda v: (v.created_at, v.id)):
        n = by_project.get(version.project_id, 0) + 1
        by_project[version.project_id] = n
        version_ordinals[version.id] = n
    for asset in assets:
        project = project_map.get(asset.project_id)
        if not project:
            continue
        when = _local_time_label(asset.created_at)
        title = asset.original_filename
        subtitle = f"{project.name} · {when}" if when else project.name
        items.append(
            LibraryItem(
                project_id=project.id,
                project_name=project.name,
                source_type="asset",
                source_id=asset.id,
                kind="asset",
                name=title,
                title=title,
                subtitle=subtitle,
                version_code="",
                width=asset.width,
                height=asset.height,
                created_at=asset.created_at,
                preview_url=f"/api/v1/projects/{project.id}/assets/{asset.id}/file",
                thumbnail_url=_thumbnail_url(project.id, "asset", asset.id),
            )
        )
    for version in versions:
        project = project_map.get(version.project_id)
        if not project:
            continue
        title, code = _version_display_title(version, version_ordinals[version.id], asset_map)
        when = _local_time_label(version.created_at)
        subtitle = f"{project.name} · {when}" if when else project.name
        items.append(
            LibraryItem(
                project_id=project.id,
                project_name=project.name,
                source_type="version",
                source_id=version.id,
                kind=version.kind,
                name=_version_display_name(project.name, version.kind, version.created_at, title),
                title=title,
                subtitle=subtitle,
                version_code=code,
                width=version.width,
                height=version.height,
                created_at=version.created_at,
                preview_url=f"/api/v1/projects/{project.id}/versions/{version.id}/file",
                thumbnail_url=_thumbnail_url(project.id, "version", version.id),
            )
        )
    items.sort(key=lambda x: (x.created_at, x.source_id), reverse=True)
    return LibraryList(items=items, total=len(items))


EXAMPLE_ASSETS = [
    {
        "file": "example-fragrance.png",
        "name": "示例-冰蓝香氛.png",
        "sku_id": "EX-01",
        "product_name": "冰蓝香氛",
        "selling_point": "清透留香 · 日常通勤",
        "price": "¥199",
        "origin_label": "内置商品示例图 · 透明蓝瓶香水",
    },
    {
        "file": "example-warm.png",
        "name": "示例-暖光白瓶.png",
        "sku_id": "EX-02",
        "product_name": "暖光白瓶",
        "selling_point": "温润光泽 · 柔和肌理",
        "price": "¥159",
        "origin_label": "内置商品示例图 · 暖光台面白瓶",
    },
    {
        "file": "example-water.png",
        "name": "示例-水影白瓶.png",
        "sku_id": "EX-03",
        "product_name": "水影白瓶",
        "selling_point": "水感清透 · 轻盈日常",
        "price": "¥229",
        "origin_label": "内置商品示例图 · 水面倒影白瓶",
    },
]


def example_assets(desk: Workdesk) -> ExampleAssetsOut:
    """Only called after the user explicitly clicks “用示例试一批”; normal import never uses these fields."""
    items: list[ExampleAsset] = []
    for spec in EXAMPLE_ASSETS:
        path = BACKEND_ROOT / "app" / "knowledge" / "studio" / spec["file"]
        if not path.is_file():
            raise AppError(500, "EXAMPLE_MISSING", "内置示例图片缺失，请重新安装应用")
        raw = path.read_bytes()
        media = desk.stage(raw, spec["name"], "image/png")
        items.append(
            ExampleAsset(
                key=media.key,
                name=spec["name"],
                width=media.width,
                height=media.height,
                size=media.size,
                mime=media.mime,  # type: ignore[arg-type]
                sku_id=spec["sku_id"],
                product_name=spec["product_name"],
                selling_point=spec["selling_point"],
                price=spec["price"],
                origin_label=spec["origin_label"],
            )
        )
    return ExampleAssetsOut(items=items)


def library_thumbnail(
    desk: Workdesk, db: Database, source_type: str, project_id: str, source_id: str
) -> bytes:
    """Small on-demand thumbnail for the cross-project picker; validates ownership by IDs only."""
    if source_type not in {"asset", "version"}:
        raise AppError(422, "VALIDATION_ERROR", "不支持的素材类型")
    with db.session() as s:
        get_project_row(s, project_id)
        if source_type == "asset":
            row = get_asset_row(s, project_id, source_id)
            path = asset_file_path(desk.settings, project_id, row)
        else:
            row = get_version_row(s, project_id, source_id)
            path = version_file_path(desk.settings, project_id, row)
    try:
        raw = path.read_bytes()
    except OSError:
        raise AppError(404, "FILE_MISSING", "素材文件不存在") from None
    image = open_image(raw, role="素材缩略图")
    if image.mode not in {"RGB", "RGBA"}:
        image = image.convert("RGBA")
    image.thumbnail((240, 240), Image.Resampling.LANCZOS)
    return encode_png(image, compress_level=4)


def import_library(desk: Workdesk, db: Database, req: LibraryImport) -> LibraryImportOut:
    with db.session() as s:
        project = get_project_row(s, req.project_id)
        project_name = project.name
        if req.source_type == "asset":
            asset = get_asset_row(s, req.project_id, req.source_id)
            path = asset_file_path(desk.settings, req.project_id, asset)
            display = sanitize_upload_filename(asset.original_filename, default="商品素材.png")
            raw = path.read_bytes()
            info = inspect_image_bytes(raw)
            suffix = info.ext
            safe_name = display if display.lower().endswith("." + suffix) or (
                suffix == "jpg" and display.lower().endswith(".jpeg")
            ) else f"{Path(display).stem or '商品素材'}.{suffix}"
            if not re.fullmatch(r"[^/\\\x00-\x1f\x7f]{1,255}", safe_name) or "." not in safe_name:
                safe_name = f"素材-{req.source_id[:8]}.{suffix}"
        else:
            version = get_version_row(s, req.project_id, req.source_id)
            path = version_file_path(desk.settings, req.project_id, version)
            raw = path.read_bytes()
            info = inspect_image_bytes(raw)
            suffix = info.ext
            label = _version_label(version.kind)
            when = datetime.now().strftime("%m%d-%H%M")
            safe_name = sanitize_upload_filename(
                f"{project_name}-{label}成片-{when}.{suffix}",
                default=f"成片-{req.source_id[:8]}.{suffix}",
            )
            if not safe_name.lower().endswith("." + suffix):
                safe_name = f"{Path(safe_name).stem}.{suffix}"
    media = desk.stage(raw, safe_name, info.media_type)
    return LibraryImportOut(
        key=media.key,
        name=safe_name,
        width=media.width,
        height=media.height,
        size=media.size,
        mime=media.mime,  # type: ignore[arg-type]
        project_id=req.project_id,
        project_name=project_name,
        source_type=req.source_type,
        source_id=req.source_id,
    )


# ---------- draft rendering/validation ----------
def _validate_media(desk: Workdesk, product: DraftProduct) -> DraftProduct:
    media = desk.media(product.media_key)
    return product.model_copy(update={"media_width": media.width, "media_height": media.height})


def _clean_board(board: TemplateBoard) -> TemplateBoard:
    copy = board.model_copy(deep=True)
    for item in copy.items:
        if item.role in {"title", "selling", "price"}:
            item.sample_text = ""
        elif item.role == "brand":
            item.sample_text = ""
        else:
            item.sample_text = ""
    return copy


def _initial_board(board: TemplateBoard, brand: TemplateBrand | None) -> TemplateBoard:
    copy = board.model_copy(deep=True)
    for item in copy.items:
        if item.role in {"title", "selling", "price"}:
            item.sample_text = ""
        elif item.role == "brand":
            item.sample_text = (brand.brand_name or "") if brand else ""
        else:
            item.sample_text = ""
    return copy


def _board_for_channel(snapshot: TemplateSnapshot, channel: str, brand: TemplateBrand | None) -> TemplateBoard:
    source = snapshot.boards.get(channel)
    if source is None:
        source = snapshot.boards[snapshot.channels[0]]
    return _initial_board(source, brand)


def _draft_product_from_input(
    desk: Workdesk,
    snapshot: TemplateSnapshot,
    channels: list[str],
    template_id: str,
    item: DraftProductInput,
) -> DraftProduct:
    media = desk.media(item.media_key)
    boards = {channel: _board_for_channel(snapshot, channel, snapshot.brand) for channel in channels}
    return DraftProduct(
        id=new_id(),
        sku_id=item.sku_id,
        product_name=item.product_name,
        selling_point=item.selling_point,
        price=item.price,
        media_key=item.media_key,
        media_name=item.media_name,
        media_width=media.width,
        media_height=media.height,
        origin=item.origin,
        template_id=template_id,
        boards=boards,
    )


def _draft_bytes(draft: TemplateDraft) -> int:
    return len(json.dumps(draft.model_dump(mode="json"), ensure_ascii=False, allow_nan=False).encode("utf-8"))


def _save_draft_row(desk: Workdesk, draft_id: str, draft: TemplateDraft, revision: int, con=None) -> dict:
    if _draft_bytes(draft) > MAX_DRAFT_BYTES:
        raise AppError(413, "DRAFT_TOO_LARGE", "样板草稿过大，请减少商品数量或文字层")
    return desk.put("template_draft", draft_id, draft.model_dump(mode="json"), revision, con)


def create_draft(desk: Workdesk, req: DraftCreate) -> dict:
    snapshot, template_name, _ = _load_template_snapshot_row(desk, req.template_id)
    channels = list(snapshot.channels if req.channels is None else req.channels)
    if len(set(channels)) != len(channels):
        raise AppError(422, "VALIDATION_ERROR", "样板尺寸不能重复")
    products = [
        _draft_product_from_input(desk, snapshot, channels, req.template_id, item)
        for item in req.products
    ]
    name = (req.name or f"{template_name[:64]} · 换商品")[:120]
    draft = TemplateDraft(
        name=name,
        channels=channels,  # type: ignore[arg-type]
        products=products,
        templates={
            req.template_id: DraftTemplateRef(
                template_id=req.template_id, name=template_name, snapshot=snapshot
            )
        },
    )
    draft_id = new_id()
    row = _save_draft_row(desk, draft_id, draft, 0)
    return _record(row)


def _get_draft_row(desk: Workdesk, draft_id: str, con=None) -> dict:
    row = desk.get("template_draft", draft_id, con)
    if not row:
        raise AppError(404, "DRAFT_NOT_FOUND", "样板草稿不存在，请从最近草稿重新打开")
    return row


def save_draft(desk: Workdesk, draft_id: str, req: DraftSave) -> dict:
    _get_draft_row(desk, draft_id)
    products = [_validate_media(desk, product) for product in req.draft.products]
    draft = req.draft.model_copy(update={"products": products})
    if _draft_bytes(draft) > MAX_DRAFT_BYTES:
        raise AppError(413, "DRAFT_TOO_LARGE", "样板草稿过大，请减少商品数量或文字层")
    row = desk.put("template_draft", draft_id, draft.model_dump(mode="json"), req.revision)
    return _record(row)


def get_draft(desk: Workdesk, draft_id: str) -> dict:
    row = _get_draft_row(desk, draft_id)
    data = TemplateDraft.model_validate(row["data"])
    # Ensure stored media still exists so reopening can explain a missing original.
    for product in data.products:
        desk.media(product.media_key)
    return _record(row)


def list_drafts(desk: Workdesk) -> list[dict]:
    items: list[dict] = []
    for row in desk.recent("template_draft", -1):
        try:
            draft = TemplateDraft.model_validate(row["data"])
        except Exception:
            continue
        first_template = draft.templates.get(draft.products[0].template_id) if draft.products else None
        if first_template is None:
            first_template = next(iter(draft.templates.values()))
        items.append(
            TemplateDraftSummary(
                id=row["id"],
                revision=row["revision"],
                updated=row["updated"],
                name=draft.name,
                template_id=first_template.template_id,
                template_name=first_template.name,
                channels=list(draft.channels),
                product_count=len(draft.products),
                output_count=len(draft.products) * len(draft.channels),
                preview_key=draft.products[0].media_key if draft.products else "",
            ).model_dump(mode="json")
        )
    return items


def _render_digest(
    channel: str,
    board: TemplateBoard,
    fields: dict[str, str],
    media_key: str,
    brand: TemplateBrand | None,
) -> str:
    return _json_digest(
        {
            "channel": channel,
            "board": board.model_dump(mode="json"),
            "fields": [fields.get("product_name", ""), fields.get("selling_point", ""), fields.get("price", "")],
            "media_key": media_key,
            "brand": brand.model_dump(mode="json") if brand else None,
        }
    )


def _media_image(desk: Workdesk, media_key: str) -> Image.Image:
    desk.media(media_key)
    path = desk.source_path(media_key)
    try:
        raw = path.read_bytes()
    except OSError:
        raise AppError(404, "SOURCE_MISSING", "找不到商品图片，请重新选择或导入") from None
    if hashlib.sha256(raw).hexdigest() != media_key:
        raise AppError(409, "CHANGED_SOURCE", "商品图片与本机记录不一致，请重新导入后再试")
    return open_image(raw, role="商品原图")


def _product_fields(product: DraftProduct | dict) -> dict[str, str]:
    if isinstance(product, DraftProduct):
        return {
            "sku_id": product.sku_id,
            "product_name": product.product_name,
            "selling_point": product.selling_point,
            "price": product.price,
        }
    return {
        "sku_id": product.get("sku_id", ""),
        "product_name": product.get("product_name", ""),
        "selling_point": product.get("selling_point", ""),
        "price": product.get("price", ""),
    }


def _render_product_bytes(
    desk: Workdesk,
    media_key: str,
    board: TemplateBoard,
    channel: str,
    fields: dict[str, str],
    brand: TemplateBrand | None,
    *,
    min_scale: float = 0.7,
    product_name: str = "",
) -> tuple[bytes, int, int, str]:
    base = _media_image(desk, media_key)
    context = f"商品「{product_name or '未填写名称'}」· 规格 {channel} · "
    image = render_board(
        base, board, channel, fields=fields, brand=brand, min_scale=min_scale, context=context
    )
    raw = encode_png(image)
    digest = _render_digest(channel, board, fields, media_key, brand)
    return raw, image.width, image.height, digest


def preview_draft(desk: Workdesk, draft_id: str, req: DraftPreviewRequest) -> DraftPreviewOut:
    _get_draft_row(desk, draft_id)
    board = req.product.boards.get(req.channel)
    if board is None:
        raise AppError(422, "VALIDATION_ERROR", "这个规格缺少画板，请重新选择尺寸")
    fields = _product_fields(req.product)
    raw, width, height, render_hash = _render_product_bytes(
        desk, req.product.media_key, board, req.channel, fields, req.brand,
        product_name=req.product.product_name,
    )
    image = Image.open(io.BytesIO(raw))
    thumb, pw, ph = thumbnail_png(image)
    return DraftPreviewOut(
        image=base64.b64encode(thumb).decode("ascii"),
        width=width,
        height=height,
        preview_width=pw,
        preview_height=ph,
        revision=req.revision,
        channel=req.channel,
        product_id=req.product.id,
        text_items=sum(
            1
            for item in board.items
            if not item.hidden
            and (
                {"title": fields.get("product_name", ""), "selling": fields.get("selling_point", ""),
                 "price": fields.get("price", "")}.get(item.role, item.sample_text)
            ) != ""
        ),
        render_hash=render_hash,
    )


# ---------- selection helpers ----------
def _empty_counts() -> dict[str, int]:
    return {key: 0 for key in _STATUSES}


def _counts(candidates: list[dict]) -> dict[str, int]:
    counts = _empty_counts()
    for candidate in candidates:
        if not candidate.get("available", True):
            continue
        status = candidate.get("status", "unselected")
        if status in counts:
            counts[status] += 1
    return counts


def _removed_count(candidates: list[dict]) -> int:
    return sum(1 for c in candidates if not c.get("available", True))


def _snapshot_for_candidate(candidate: dict) -> TemplateSnapshot:
    channel = candidate["channel_key"]
    if channel not in ALL_CHANNELS and candidate.get("source_kind") == "campaign":
        # A locked flat picture carries an empty board for older selection clients.
        # Its actual channel, uncropped pixels and dimensions belong to the candidate.
        aspect = candidate["width"] / candidate["height"]
        channel = min(ALL_CHANNELS, key=lambda ch: abs(aspect - channel_size(ch)[0] / channel_size(ch)[1]))
    board = TemplateBoard.model_validate(candidate["board"])
    brand = candidate.get("brand")
    brand_model = TemplateBrand.model_validate(brand) if isinstance(brand, dict) else None
    return TemplateSnapshot(version=1, channels=[channel], boards={channel: board}, brand=brand_model)


def _sanitize_candidate(selection_id: str, candidate: dict, index: int) -> SelectionCandidateOut:
    ch = candidate["channel_key"]
    return SelectionCandidateOut(
        id=candidate["id"],
        index=index,
        product_id=candidate.get("product_id", ""),
        sku_id=candidate.get("sku_id", ""),
        product_name=candidate.get("product_name", ""),
        selling_point=candidate.get("selling_point", ""),
        price=candidate.get("price", ""),
        shot=candidate.get("shot", "主图"),
        channel_key=ch,
        width=int(candidate["width"]),
        height=int(candidate["height"]),
        file_url=f"/api/v1/studio-batch/selections/{selection_id}/candidates/{candidate['id']}/file",
        thumbnail_url=f"/api/v1/studio-batch/selections/{selection_id}/candidates/{candidate['id']}/thumbnail",
        sha256=candidate["sha256"],
        render_hash=candidate.get("render_hash", ""),
        status=candidate.get("status", "unselected"),  # type: ignore[arg-type]
        note=candidate.get("note", ""),
        update_note=candidate.get("update_note", ""),
        available=bool(candidate.get("available", True)),
        editable=bool(candidate.get("editable", True)),
        locked_reason=candidate.get("locked_reason", ""),
        media_name=candidate.get("media_name", ""),
        board=TemplateBoard.model_validate(candidate["board"]),
        snapshot=_snapshot_for_candidate(candidate),
    )


def _selection_detail(row: dict) -> SelectionDetail:
    data = row["data"]
    candidates = data.get("candidates", [])
    sorted_candidates = sorted(enumerate(candidates), key=lambda pair: (pair[1].get("index", pair[0]), pair[0]))
    out_candidates = [
        _sanitize_candidate(row["id"], candidate, i)
        for i, (_, candidate) in enumerate(sorted_candidates, start=1)
    ]
    return SelectionDetail(
        id=row["id"],
        revision=row["revision"],
        updated=row["updated"],
        name=data.get("name", "选稿"),
        source_kind=data["source_kind"],
        source_id=data["source_id"],
        draft_id=data.get("draft_id"),
        job_id=data.get("job_id"),
        draft_revision=data.get("draft_revision"),
        template_name=data.get("template_name", ""),
        created_at=data.get("created_at", row["updated"]),
        total=sum(1 for c in candidates if c.get("available", True)),
        removed_count=_removed_count(candidates),
        counts=_counts(candidates),
        candidates=out_candidates,
    )


def _selection_summary(row: dict) -> SelectionSummary:
    data = row["data"]
    candidates = data.get("candidates", [])
    return SelectionSummary(
        id=row["id"],
        revision=row["revision"],
        updated=row["updated"],
        name=data.get("name", "选稿"),
        source_kind=data["source_kind"],
        source_id=data["source_id"],
        draft_id=data.get("draft_id"),
        job_id=data.get("job_id"),
        total=sum(1 for c in candidates if c.get("available", True)),
        removed_count=_removed_count(candidates),
        counts=_counts(candidates),
    )


# Older readers accept only template_draft and batch_job under "selection".
# Keeping new selections separate lets a previous app open its own library after rollback.
def _get_selection(desk: Workdesk, selection_id: str, con=None) -> dict | None:
    return desk.get("selection", selection_id, con) or desk.get("campaign_selection", selection_id, con)


def list_selections(desk: Workdesk) -> list[dict]:
    rows = desk.recent("selection", -1) + desk.recent("campaign_selection", -1)
    rows.sort(key=lambda row: row["updated"], reverse=True)
    return [_selection_summary(row).model_dump(mode="json") for row in rows]


def _delivery_selection(desk: Workdesk, selection_id: str, con=None) -> dict | None:
    # A product-center list is read-only. Never resolve it in mutation or legacy export routes.
    from app.services.catalog_refs import resolve_set
    return _get_selection(desk, selection_id, con) or resolve_set(desk, selection_id, con, "delivery")


def get_selection(desk: Workdesk, selection_id: str) -> dict:
    row = _delivery_selection(desk, selection_id)
    if not row:
        raise AppError(404, "SELECTION_NOT_FOUND", "选稿批次不存在，请从最近选稿重新打开")
    value = _selection_detail(row)
    if row["data"]["source_kind"] == "catalog":
        from app.services.catalog_refs import image_route
        value.final_positions = row["data"].get("final_positions") or None
        for image, candidate in zip(value.candidates, row["data"]["candidates"], strict=True):
            route = image_route(candidate["_ref"])
            image.thumbnail_url, image.file_url = route + "/thumbnail", route + "/file"
            image.editable = False
            image.locked_reason = "仅用于本次交付。请从商品中心进入原选稿或创建改图副本。"
    return value.model_dump(mode="json")


def _candidate_filename_base(index: int, sku: str, shot: str, channel: str) -> str:
    slug = channel.replace(":", "x")
    return f"{index:02d}-{sku or '商品'}-{shot or '主图'}-{slug}"


def _trim_utf8(text: str, limit: int) -> str:
    raw = text.encode("utf-8")
    if len(raw) <= limit:
        return text
    return raw[:limit].decode("utf-8", errors="ignore")


def _export_part(value: str, limit: int, *, preserve_runs: bool) -> str:
    """Sanitize one filename segment without altering legal SKU double separators."""
    cleaned = sanitize_upload_filename(value or "", default="")
    if not preserve_runs:
        cleaned = re.sub(r"_{2,}", "_", cleaned)
        cleaned = re.sub(r"-{2,}", "-", cleaned)
    cleaned = re.sub(r"\.{2,}", "_", cleaned)
    cleaned = cleaned[:limit].strip("._-")
    if not cleaned:
        return ""
    if not preserve_runs:
        cleaned = re.sub(r"_{2,}", "_", cleaned)
        cleaned = re.sub(r"-{2,}", "-", cleaned).strip("._-")
    return cleaned


def _fit_export_primary(primary: str, shot: str, budget: int) -> tuple[str, str]:
    """Shorten optional title/shot parts first; keep the primary/SKU while it still fits."""
    if len(primary.encode("utf-8")) > budget:
        trimmed = _trim_utf8(primary, budget).strip("._-")
        return (trimmed or "商品"), ""
    if shot:
        remaining = budget - len(primary.encode("utf-8")) - 1
        if remaining > 0:
            shot_trim = _trim_utf8(shot, remaining).strip("._-")
            if shot_trim:
                return primary, shot_trim
    return primary, ""


def _safe_export_filename(
    index: int, candidate: dict, width: int, height: int, used: set[str]
) -> str:
    # This path is only for new selection exports; generic upload/export naming is untouched.
    sku = _export_part(candidate.get("sku_id") or "", 32, preserve_runs=True)
    shot = _export_part(candidate.get("shot") or "", 24, preserve_runs=False)
    product = _export_part(candidate.get("product_name") or "", 24, preserve_runs=False)
    primary = sku or product or "商品"
    slug = re.sub(
        r"[^0-9a-zA-Z_-]", "", str(candidate.get("channel_key") or "1x1").replace(":", "x")
    ) or "1x1"
    resolution = f"{width}x{height}"
    prefix = f"{index:02d}-"
    tail = f"-{slug}-{resolution}"
    used_norm = {unicodedata.normalize("NFC", key.casefold()) for key in used}
    n = 1
    while True:
        dedup = "" if n == 1 else f"-{n}"
        # Reserve the whole structural suffix (spec + pixels + dedup) before trimming variable text.
        fixed_bytes = len(prefix.encode("utf-8")) + len(tail.encode("utf-8")) + len(dedup.encode("utf-8"))
        budget = 170 - fixed_bytes
        primary_trim, shot_trim = _fit_export_primary(primary, shot, max(1, budget))
        stem = prefix + primary_trim
        if shot_trim:
            stem += "-" + shot_trim
        stem += tail + dedup
        stem = re.sub(r"[\x00-\x1f\x7f/\\]+", "", stem)
        stem = re.sub(r"\.{2,}", "_", stem)
        stem = stem.strip("_ ")
        stem = _trim_utf8(stem, 170)
        stem = stem.rstrip(". -") or f"{index:02d}-商品"
        # Guard again: the trimmed stem must still keep its spec/pixel suffix.
        if not stem.endswith(tail + dedup):
            stem = (stem[: max(0, 170 - len((tail + dedup).encode("utf-8")))].rstrip(". -") or f"{index:02d}-商品") + tail + dedup
        filename = stem + ".png"
        key = unicodedata.normalize("NFC", filename.casefold())
        if key not in used_norm:
            used.add(key)
            return filename
        n += 1


def _candidate_texts(candidate: dict) -> list[str]:
    """One candidate's logically deduplicated editable texts (fields + bound/custom/brand layers)."""
    texts: list[str] = []
    seen: set[str] = set()

    def add(value: str | None) -> None:
        stripped = (value or "").strip()
        if stripped == "":
            return
        key = unicodedata.normalize("NFKC", stripped)
        if key in seen:
            return
        seen.add(key)
        texts.append(stripped)

    if candidate.get("source_kind") == "campaign":
        for text in candidate.get("campaign_texts", []):
            add(text)
        return texts
    fields = {key: candidate.get(key) or "" for key in ("product_name", "selling_point", "price")}
    for key in ("product_name", "selling_point", "price"):
        add(fields[key])
    board = TemplateBoard.model_validate(candidate.get("board") or {})
    brand = candidate.get("brand")
    brand_model = TemplateBrand.model_validate(brand) if isinstance(brand, dict) else None
    for item in board.items:
        if item.hidden:
            continue
        if item.role == "title":
            value = fields["product_name"]
        elif item.role == "selling":
            value = fields["selling_point"]
        elif item.role == "price":
            value = fields["price"]
        elif item.role == "brand":
            value = item.sample_text or ((brand_model.brand_name or "") if brand_model else "")
        else:
            value = item.sample_text
        add(value)
    return texts


def _compliance(texts: list[str], contexts: dict[int, list[dict]] | None = None) -> ComplianceCheckOut:
    normalized = [unicodedata.normalize("NFKC", value) for value in texts]
    wordlist = load_compliance_wordlist()
    raw_hits = text_hits(normalized, wordlist)
    hits: list[dict] = []
    seen: set[tuple] = set()
    for h in raw_hits:
        base = {
            "term": h["term"],
            "category": h["category"],
            "suggestion": h["suggestion"],
            "text_index": h["text_index"],
        }
        ctxs = (contexts or {}).get(int(h["text_index"]), [])
        if ctxs:
            for ctx in ctxs:
                hit = {**base, **ctx}
                dedupe_key = (str(h["term"]), str(ctx.get("candidate_id", "")))
                if dedupe_key in seen:
                    continue
                seen.add(dedupe_key)
                hits.append(hit)
        else:
            hit = base
            dedupe_key = ("__raw__", str(h["text_index"]), str(h["term"]))
            if dedupe_key in seen:
                continue
            seen.add(dedupe_key)
            hits.append(hit)
    return ComplianceCheckOut(
        passed=len(hits) == 0,
        hits=hits,
        checked_text_count=len(normalized),
        wordlist_version=str(wordlist.get("version", "unknown")),
        ocr_claimed=False,
        note=OC_NOTE,
    )


def _new_candidate_file(
    desk: Workdesk,
    selection_id: str,
    candidate_id: str,
    digest: str,
    raw: bytes,
) -> tuple[str, bool]:
    # Every write gets an exclusive filename so a losing concurrent request can never
    # clean up or overwrite a file already referenced by a committed winner.
    rel = f"selections/{selection_id}/candidates/{candidate_id}-{digest[:12]}-{new_id()[:10]}.png"
    return _write_new_file_tracked(desk, rel, raw)


def _render_candidate_record(
    desk: Workdesk,
    selection_id: str,
    candidate: dict,
    board: TemplateBoard,
    fields: dict[str, str],
    media_key: str,
    brand: TemplateBrand | None,
) -> dict:
    raw, width, height, digest = _render_product_bytes(
        desk, media_key, board, candidate["channel_key"], fields, brand,
        product_name=fields.get("product_name", ""),
    )
    rel, created = _new_candidate_file(desk, selection_id, candidate["id"], digest, raw)
    candidate.update(
        board=board.model_dump(mode="json"),
        relpath=rel,
        sha256=hashlib.sha256(raw).hexdigest(),
        render_hash=digest,
        width=width,
        height=height,
        media_key=media_key,
        brand=brand.model_dump(mode="json") if brand else None,
        available=True,
    )
    return candidate, (rel if created else "")


# ---------- selection from template draft ----------
def _row_from_sql(row: tuple | None) -> dict | None:
    if not row:
        return None
    return {"id": row[0], "revision": row[1], "updated": row[2], "data": json.loads(row[3])}


def _find_selection_by_source(
    desk: Workdesk, kind: str, source_id: str, con=None
) -> dict | None:
    """Reliable source lookup (SQLite index + all-history scan) instead of recent-N truncation."""
    lock_id = _source_lock_id(kind, source_id)
    row = desk.get("selection_source", lock_id, con)
    if row:
        sid = row["data"].get("selection_id")
        if isinstance(sid, str):
            selection = _get_selection(desk, sid, con)
            if (
                selection
                and selection["data"].get("source_kind") == kind
                and selection["data"].get("source_id") == source_id
            ):
                return selection
    sql = (
        "SELECT id,rev,updated,body FROM entries WHERE kind='selection' "
        "AND json_extract(body,'$.source_kind')=? AND json_extract(body,'$.source_id')=? "
        "ORDER BY updated DESC,rowid DESC LIMIT 1"
    )
    if con is not None:
        return _row_from_sql(con.execute(sql, (kind, source_id)).fetchone())
    with desk.session() as conn:
        return _row_from_sql(conn.execute(sql, (kind, source_id)).fetchone())


def _ensure_source_lock(desk: Workdesk, kind: str, source_id: str, selection_id: str, con) -> None:
    lock_id = _source_lock_id(kind, source_id)
    current = desk.get("selection_source", lock_id, con)
    if current and current["data"].get("selection_id") == selection_id:
        return
    if current:
        raise AppError(409, "SOURCE_CONFLICT", "该批次已有另一选稿记录，请重新载入")
    desk.put("selection_source", lock_id, {
        "source_kind": kind, "source_id": source_id, "selection_id": selection_id,
        "created_at": now_iso(),
    }, 0, con)


def _selection_for_draft(desk: Workdesk, draft_id: str) -> dict | None:
    return _find_selection_by_source(desk, "template_draft", draft_id)


def _file_digest_or_none(desk: Workdesk, rel: str) -> str | None:
    try:
        path = _rel_path(desk, rel)
        if not path.is_file():
            return None
        digest, size = _sha256_file(path)
        return digest if size > 0 else None
    except AppError:
        return None


def _sync_selection_with_draft(
    desk: Workdesk,
    selection_row: dict,
    draft_row: dict,
) -> dict:
    data = json.loads(json.dumps(selection_row["data"]))
    draft = TemplateDraft.model_validate(draft_row["data"])
    selection_id = selection_row["id"]
    candidates: list[dict] = [dict(c) for c in data.get("candidates", [])]
    by_key: dict[tuple[str, str], dict] = {}
    for c in candidates:
        by_key[(c.get("product_id", ""), c.get("channel_key", ""))] = c

    wanted_keys: set[tuple[str, str]] = set()
    new_files: list[str] = []
    mutated = False
    try:
        for product in draft.products:
            template_ref = draft.templates[product.template_id]
            brand = template_ref.snapshot.brand
            fields = _product_fields(product)
            for channel in draft.channels:
                key = (product.id, channel)
                wanted_keys.add(key)
                board = product.boards[channel]
                digest = _render_digest(channel, board, fields, product.media_key, brand)
                existing = by_key.get(key)
                if existing is None:
                    cid = new_id()
                    candidate: dict[str, Any] = {
                        "id": cid,
                        "product_id": product.id,
                        "product_group": product.id,
                        "template_id": product.template_id,
                        "sku_id": product.sku_id,
                        "product_name": product.product_name,
                        "selling_point": product.selling_point,
                        "price": product.price,
                        "shot": template_ref.name,
                        "channel_key": channel,
                        "width": 0,
                        "height": 0,
                        "file_url": "",
                        "sha256": "",
                        "render_hash": "",
                        "relpath": "",
                        "status": "unselected",
                        "note": "",
                        "update_note": "",
                        "available": True,
                        "editable": True,
                        "locked_reason": "",
                        "media_key": product.media_key,
                        "media_name": product.media_name,
                        "source_kind": "template_draft",
                        "index": len(candidates) + 1,
                        "updated_at": now_iso(),
                    }
                    _rendered, _created = _render_candidate_record(
                        desk, selection_id, candidate, board, fields, product.media_key, brand
                    )
                    if _created:
                        new_files.append(_created)
                    candidates.append(candidate)
                    mutated = True
                else:
                    changed = (
                        existing.get("render_hash") != digest
                        or not existing.get("available", True)
                        or existing.get("media_key") != product.media_key
                        or existing.get("width", 0) <= 0
                        or existing.get("height", 0) <= 0
                        or existing.get("editable") is False
                    )
                    file_ok = _file_digest_or_none(desk, str(existing.get("relpath") or "")) == existing.get("sha256")
                    metadata_changed = False
                    for field_name, value in (
                        ("template_id", product.template_id),
                        ("sku_id", product.sku_id),
                        ("product_name", product.product_name),
                        ("selling_point", product.selling_point),
                        ("price", product.price),
                        ("shot", template_ref.name),
                        ("media_name", product.media_name),
                    ):
                        if existing.get(field_name) != value:
                            existing[field_name] = value
                            metadata_changed = True
                    if existing.get("editable") is not True or existing.get("locked_reason"):
                        existing["editable"] = True
                        existing["locked_reason"] = ""
                        metadata_changed = True
                    brand_dump = brand.model_dump(mode="json") if brand else None
                    if existing.get("brand") != brand_dump:
                        existing["brand"] = brand_dump
                        metadata_changed = True
                    if not file_ok and not changed:
                        # File was lost/corrupted after a successful selection: regenerate from trusted source.
                        try:
                            _rendered, _created = _render_candidate_record(
                                desk, selection_id, existing, board, fields, product.media_key, brand
                            )
                            if _created:
                                new_files.append(_created)
                            existing["status"] = "unselected"
                            existing["update_note"] = "成片文件缺失或损坏，已从可用源重新生成，请重新核对"
                            existing["updated_at"] = now_iso()
                            mutated = True
                        except AppError as exc:
                            existing["status"] = "unselected"
                            existing["available"] = False
                            existing["update_note"] = f"成片文件缺失且无法从可用原图恢复：{exc.message}；请重新导入商品图或新建样板草稿"
                            existing["updated_at"] = now_iso()
                            mutated = True
                    elif changed:
                        # Invalid edited content (e.g. TEXT_OVERFLOW) must surface to the caller without mutating status.
                        _rendered, _created = _render_candidate_record(
                            desk, selection_id, existing, board, fields, product.media_key, brand
                        )
                        if _created:
                            new_files.append(_created)
                        existing["status"] = "unselected"
                        existing["update_note"] = "成片已更新，请重新核对"
                        existing["updated_at"] = now_iso()
                        mutated = True
                    elif metadata_changed:
                        mutated = True
        # Keep removed products/channels visible in the dedicated removed-items view, not in active counts.
        for c in candidates:
            key = (c.get("product_id", ""), c.get("channel_key", ""))
            if key not in wanted_keys:
                if c.get("available", True) or c.get("status") == "approved":
                    c["available"] = False
                    c["status"] = "unselected"
                    c["update_note"] = "原商品或规格已从草稿移除，可在已移除项查看或重新同步后再核对"
                    c["updated_at"] = now_iso()
                    mutated = True
        order = {p.id: i for i, p in enumerate(draft.products)}
        channel_order = {ch: i for i, ch in enumerate(draft.channels)}
        candidates.sort(
            key=lambda c: (
                0 if (c.get("product_id") in order and c.get("channel_key") in channel_order) else 1,
                order.get(c.get("product_id"), 999),
                channel_order.get(c.get("channel_key"), 999),
                c.get("id", ""),
            )
        )
        for i, c in enumerate(candidates, start=1):
            if c.get("index") != i:
                c["index"] = i
                mutated = True
        desired = dict(
            name=draft.name,
            source_kind="template_draft",
            source_id=draft_row["id"],
            draft_id=draft_row["id"],
            job_id=None,
            draft_revision=draft_row["revision"],
            template_name=next(iter(draft.templates.values())).name,
            candidates=candidates,
        )
        for field_name, value in desired.items():
            if data.get(field_name) != value:
                data[field_name] = value
                mutated = True
        if not mutated:
            return selection_row
        data["updated_at"] = now_iso()
        try:
            with desk.session(write=True) as con:
                _ensure_source_lock(desk, "template_draft", draft_row["id"], selection_id, con)
                saved = desk.put("selection", selection_id, data, selection_row["revision"], con)
        except Exception:
            raise
        return saved
    except Exception:
        for rel in new_files:
            try:
                _rel_path(desk, rel).unlink(missing_ok=True)
            except OSError:
                pass
        raise


def selection_from_draft(desk: Workdesk, req: SelectionFromDraft) -> dict:
    with _source_lock("template_draft", req.draft_id):
        draft_row = _get_draft_row(desk, req.draft_id)
        existing = _selection_for_draft(desk, req.draft_id)
        if existing is not None:
            existing = _sync_selection_with_draft(desk, existing, draft_row)
            return _selection_detail(existing).model_dump(mode="json")
        draft = TemplateDraft.model_validate(draft_row["data"])
        selection_id = new_id()
        candidates: list[dict] = []
        created_files: list[str] = []
        now = now_iso()
        first_template = next(iter(draft.templates.values()))
        try:
            for product in draft.products:
                template_ref = draft.templates[product.template_id]
                brand = template_ref.snapshot.brand
                fields = _product_fields(product)
                for channel in draft.channels:
                    board = product.boards[channel]
                    cid = new_id()
                    candidate = {
                        "id": cid,
                        "product_id": product.id,
                        "product_group": product.id,
                        "template_id": product.template_id,
                        "sku_id": product.sku_id,
                        "product_name": product.product_name,
                        "selling_point": product.selling_point,
                        "price": product.price,
                        "shot": template_ref.name,
                        "channel_key": channel,
                        "width": 0,
                        "height": 0,
                        "sha256": "",
                        "render_hash": "",
                        "relpath": "",
                        "status": "unselected",
                        "note": "",
                        "update_note": "",
                        "available": True,
                        "editable": True,
                        "locked_reason": "",
                        "media_key": product.media_key,
                        "media_name": product.media_name,
                        "source_kind": "template_draft",
                        "index": len(candidates) + 1,
                        "updated_at": now,
                    }
                    _rendered, _created = _render_candidate_record(
                        desk, selection_id, candidate, board, fields, product.media_key, brand
                    )
                    if _created:
                        created_files.append(_created)
                    candidates.append(candidate)
            data = {
                "name": draft.name,
                "source_kind": "template_draft",
                "source_id": draft_row["id"],
                "draft_id": draft_row["id"],
                "job_id": None,
                "draft_revision": draft_row["revision"],
                "template_name": first_template.name,
                "candidates": candidates,
                "created_at": now,
                "updated_at": now,
            }
            with desk.session(write=True) as con:
                # Atomic dedupe by (source_kind, source_id): if another thread/process won, reuse it.
                winner = _find_selection_by_source(desk, "template_draft", draft_row["id"], con)
                if winner is not None:
                    for rel in created_files:
                        try:
                            _rel_path(desk, rel).unlink(missing_ok=True)
                        except OSError:
                            pass
                    return _selection_detail(winner).model_dump(mode="json")
                row = desk.put("selection", selection_id, data, 0, con)
                _ensure_source_lock(desk, "template_draft", draft_row["id"], selection_id, con)
            return _selection_detail(row).model_dump(mode="json")
        except Exception:
            for rel in created_files:
                try:
                    _rel_path(desk, rel).unlink(missing_ok=True)
                except OSError:
                    pass
            raise


# ---------- selection from batch job ----------
LOCKED_JOB_REASON = (
    "这是原批量任务的锁定原片：保留原样与原像素，不会套用通用版式或叠加文字；"
    "可大图检查、选稿、记改稿意见、返回原批修改，或从项目素材库新建独立样板草稿。"
)


def _job_style_name(job: BatchJob, item: BatchItem) -> str:
    cfg = job.config or {}
    styles = cfg.get("styles")
    if isinstance(styles, list):
        for style in styles:
            if isinstance(style, dict) and style.get("key") == item.style_key:
                return str(style.get("name") or style.get("recipe_name") or item.style_name or "主图")[:80]
    return str(item.style_name or job.recipe_name or "主图")[:80]


def _job_details(db: Database, job: BatchJob) -> list[dict[str, Any]]:
    details: list[dict[str, Any]] = []
    with db.session() as s:
        items = list(
            s.scalars(
                select(BatchItem)
                .where(BatchItem.job_id == job.id)
                .order_by(BatchItem.position.asc(), BatchItem.id.asc())
            )
        )
        project_ids = {item.project_id for item in items}
        names = {
            pid: name
            for pid, name in (
                s.execute(select(Project.id, Project.name).where(Project.id.in_(project_ids))).all()
                if project_ids else []
            )
        }
        for item in items:
            if item.status != "succeeded":
                continue
            shot = _job_style_name(job, item)
            for exp in item.exports or []:
                if not isinstance(exp, dict) or not exp.get("id") or not exp.get("channel_key"):
                    continue
                if str(exp["channel_key"]) not in ALL_CHANNELS:
                    continue
                details.append({
                    "item_id": item.id,
                    "project_id": item.project_id,
                    "project_name": names.get(item.project_id, ""),
                    "version_id": item.version_id or None,
                    "sku_id": item.sku_id,
                    "product_name": item.product_name or "",
                    "selling_point": item.selling_point or "",
                    "price": item.price or "",
                    "style_key": item.style_key or "",
                    "shot": shot,
                    "export": exp,
                })
    return details


def _refresh_job_selection(
    desk: Workdesk, db: Database, selection_row: dict | None, job: BatchJob
) -> dict:
    details = _job_details(db, job)
    selection_id = selection_row["id"] if selection_row else new_id()
    candidates: list[dict] = [dict(c) for c in selection_row["data"]["candidates"]] if selection_row else []
    existing_exports = {c.get("source_export_id") for c in candidates if c.get("source_export_id")}
    new_files: list[str] = []
    modified = False
    now = now_iso()
    locked_board = _locked_board().model_dump(mode="json")
    try:
        # Existing job candidates are immutable originals: normalize locked metadata and repair missing files.
        for c in candidates:
            if c.get("source_kind") != "batch_job":
                continue
            if c.get("editable") is not False or c.get("locked_reason") != LOCKED_JOB_REASON:
                c["editable"] = False
                c["locked_reason"] = LOCKED_JOB_REASON
                modified = True
            if c.get("board") != locked_board or c.get("brand") is not None:
                c["board"] = json.loads(json.dumps(locked_board))
                c["brand"] = None
                modified = True
            if _file_digest_or_none(desk, str(c.get("relpath") or "")) != c.get("sha256"):
                try:
                    export_id = str(c.get("source_export_id") or "")
                    project_id = str(c.get("project_id") or "")
                    if not export_id or not project_id:
                        raise AppError(404, "EXPORT_NOT_FOUND", "缺少原导出记录")
                    path, _filename = get_export_file(db, desk.settings, project_id, export_id)
                    raw = path.read_bytes()
                    info = inspect_image_bytes(raw)
                    rel, created = _new_candidate_file(
                        desk, selection_id, c["id"], hashlib.sha256(raw).hexdigest(), raw
                    )
                    if created:
                        new_files.append(rel)
                    c.update(
                        relpath=rel, sha256=hashlib.sha256(raw).hexdigest(),
                        width=info.width, height=info.height,
                        status="unselected", available=True,
                        update_note="成片文件缺失或损坏，已从原导出恢复原图，请重新核对",
                        updated_at=now,
                    )
                except Exception:
                    c.update(
                        status="unselected", available=False,
                        update_note="成片文件缺失且无法从原导出恢复；请回原批次重新导出或从项目素材库新建样板草稿",
                        updated_at=now,
                    )
                modified = True
        for detail in details:
            export = detail["export"]
            export_id = str(export["id"])
            if export_id in existing_exports:
                continue
            path, filename = get_export_file(db, desk.settings, detail["project_id"], export_id)
            raw = path.read_bytes()
            info = inspect_image_bytes(raw)
            sha = hashlib.sha256(raw).hexdigest()
            cid = new_id()
            rel, created = _new_candidate_file(desk, selection_id, cid, sha, raw)
            if created:
                new_files.append(rel)
            channel = str(export["channel_key"])
            candidate = {
                "id": cid,
                "product_id": detail["item_id"],
                "product_group": f"{detail['item_id']}:{detail['style_key']}",
                "job_item_id": detail["item_id"],
                "source_export_id": export_id,
                "source_kind": "batch_job",
                "project_id": detail["project_id"],
                "version_id": detail["version_id"],
                "sku_id": detail["sku_id"],
                "product_name": detail["product_name"],
                "selling_point": detail["selling_point"],
                "price": detail["price"],
                "shot": detail["shot"],
                "channel_key": channel,
                "width": info.width,
                "height": info.height,
                "sha256": sha,
                "render_hash": "",
                "relpath": rel,
                "status": "unselected",
                "note": "",
                "update_note": "",
                "available": True,
                "editable": False,
                "locked_reason": LOCKED_JOB_REASON,
                "media_key": "",
                "media_name": filename,
                "source_filename": filename,
                "board": json.loads(json.dumps(locked_board)),
                "brand": None,
                "index": len(candidates) + 1,
                "updated_at": now,
                "origin": {
                    "project_id": detail["project_id"],
                    "project_name": detail["project_name"],
                    "source_type": "batch_job",
                    "source_id": export_id,
                },
            }
            candidates.append(candidate)
            existing_exports.add(export_id)
            modified = True
        if selection_row is not None and not modified:
            return selection_row
        # Reindex active/removed candidates only when the list changed or normalized.
        for i, c in enumerate(candidates, start=1):
            if c.get("index") != i:
                c["index"] = i
                modified = True
        if selection_row is None:
            data = {
                "name": (job.name[:100] + " · 选稿")[:120],
                "source_kind": "batch_job",
                "source_id": job.id,
                "draft_id": None,
                "job_id": job.id,
                "draft_revision": None,
                "template_name": "",
                "candidates": candidates,
                "created_at": now,
                "updated_at": now,
            }
            with desk.session(write=True) as con:
                winner = _find_selection_by_source(desk, "batch_job", job.id, con)
                if winner is not None:
                    for rel in new_files:
                        try:
                            _rel_path(desk, rel).unlink(missing_ok=True)
                        except OSError:
                            pass
                    return winner
                row = desk.put("selection", selection_id, data, 0, con)
                _ensure_source_lock(desk, "batch_job", job.id, selection_id, con)
            return row
        data = json.loads(json.dumps(selection_row["data"]))
        data.update(candidates=candidates, updated_at=now)
        with desk.session(write=True) as con:
            _ensure_source_lock(desk, "batch_job", job.id, selection_id, con)
            row = desk.put("selection", selection_id, data, selection_row["revision"], con)
        return row
    except Exception:
        for rel in new_files:
            try:
                _rel_path(desk, rel).unlink(missing_ok=True)
            except OSError:
                pass
        raise


def selection_from_job(desk: Workdesk, db: Database, req: SelectionFromJob) -> dict:
    with db.session() as s:
        job = s.get(BatchJob, req.job_id)
        if not job:
            raise AppError(404, "JOB_NOT_FOUND", "批量任务不存在，请刷新任务列表")
    with _source_lock("batch_job", req.job_id):
        existing = _find_selection_by_source(desk, "batch_job", req.job_id)
        row = _refresh_job_selection(desk, db, existing, job)
        return _selection_detail(row).model_dump(mode="json")


def sync_selection(desk: Workdesk, db: Database, selection_id: str) -> dict:
    row = _get_selection(desk, selection_id)
    if not row:
        raise AppError(404, "SELECTION_NOT_FOUND", "选稿批次不存在")
    data = row["data"]
    if data.get("source_kind") == "campaign":
        return _selection_detail(row).model_dump(mode="json")
    if data.get("source_kind") == "template_draft":
        draft_id = data.get("draft_id")
        assert isinstance(draft_id, str)
        with _source_lock("template_draft", draft_id):
            row = _get_selection(desk, selection_id) or row
            draft_row = _get_draft_row(desk, draft_id)
            row = _sync_selection_with_draft(desk, row, draft_row)
        return _selection_detail(row).model_dump(mode="json")
    job_id = str(data.get("job_id") or "")
    with db.session() as s:
        job = s.get(BatchJob, job_id)
        if not job:
            raise AppError(404, "JOB_NOT_FOUND", "原批量任务不存在")
    with _source_lock("batch_job", job_id):
        row = _get_selection(desk, selection_id) or row
        row = _refresh_job_selection(desk, db, row, job)
    return _selection_detail(row).model_dump(mode="json")


# ---------- decisions and editing ----------
def update_decisions(desk: Workdesk, selection_id: str, req: DecisionsUpdate) -> dict:
    row = _get_selection(desk, selection_id)
    if not row:
        raise AppError(404, "SELECTION_NOT_FOUND", "选稿批次不存在")
    data = json.loads(json.dumps(row["data"]))
    candidates = data.get("candidates", [])
    by_id = {c["id"]: c for c in candidates}
    for decision in req.decisions:
        candidate = by_id.get(decision.candidate_id)
        if candidate is None:
            raise AppError(422, "CANDIDATE_NOT_FOUND", "选稿成片不存在，请重新载入")
        if not candidate.get("available", True) and decision.status == "approved":
            raise AppError(422, "CANDIDATE_UNAVAILABLE", "这张成片对应的商品或规格已移除，不能标记通过")
        candidate["status"] = decision.status
        candidate["note"] = decision.note
        candidate["updated_at"] = now_iso()
        if decision.status != "needs_revision" and decision.note == "":
            candidate["note"] = ""
    data["updated_at"] = now_iso()
    kind = "campaign_selection" if data.get("source_kind") == "campaign" else "selection"
    saved = desk.put(kind, selection_id, data, req.revision)
    return _selection_detail(saved).model_dump(mode="json")


def _fields_patch(fields: SelectionFields | None, current: dict) -> dict[str, str]:
    if fields is None:
        return {}
    patch: dict[str, str] = {}
    for key in ("sku_id", "product_name", "selling_point", "price"):
        if key in fields.model_fields_set:
            value = getattr(fields, key)
            if value is not None and value != (current.get(key) or ""):
                patch[key] = value
    return patch


def edit_selection_candidate(
    desk: Workdesk, db: Database, selection_id: str, req: SelectionEdit
) -> dict:
    row = _get_selection(desk, selection_id)
    if not row:
        raise AppError(404, "SELECTION_NOT_FOUND", "选稿批次不存在")
    if row["revision"] != req.revision:
        raise AppError(409, "REVISION_CONFLICT", "选稿结论已在另一窗口更新，请重新载入后再编辑")
    data = json.loads(json.dumps(row["data"]))
    candidates: list[dict] = data.get("candidates", [])
    by_id = {c["id"]: c for c in candidates}
    target = by_id.get(req.candidate_id)
    if target is None:
        raise AppError(404, "CANDIDATE_NOT_FOUND", "选稿成片不存在")
    if not target.get("available", True):
        raise AppError(409, "CANDIDATE_UNAVAILABLE", "这张成片已不可用，请先同步选稿")
    fields_patch = _fields_patch(req.fields, target)
    current_board = TemplateBoard.model_validate(target.get("board") or {}).model_dump(mode="json")
    board_changed = req.board is not None and req.board.model_dump(mode="json") != current_board
    media_changed = (
        req.media_key is not None
        and req.media_key != target.get("media_key")
    )
    if req.media_key is not None and req.media_name is None:
        raise AppError(422, "VALIDATION_ERROR", "请提供替换图片名称")
    # Empty/no-op changes must return the exact original selection without redraw or status loss.
    if not fields_patch and not board_changed and not media_changed:
        return _selection_detail(row).model_dump(mode="json")
    if not target.get("editable", True) or data.get("source_kind") != "template_draft":
        reason = target.get("locked_reason") or "这张成片没有可还原的可编辑版式，已作为锁定原片保留"
        raise AppError(422, "NOT_EDITABLE", reason + "；可回原批次修改，或从项目素材库新建独立样板草稿")
    if req.board is not None and len(req.board.items) > 40:
        raise AppError(422, "VALIDATION_ERROR", "文字层超过上限")
    if req.media_key is not None:
        desk.media(req.media_key)
    group = target.get("product_group") or target.get("product_id")
    group_candidates = [
        c for c in candidates
        if (c.get("product_group") or c.get("product_id")) == group and c.get("available", True)
    ]
    draft_row = _get_draft_row(desk, data.get("draft_id"))
    if draft_row["revision"] != data.get("draft_revision"):
        raise AppError(409, "REVISION_CONFLICT", "模板草稿已在另一窗口更新，请先同步选稿后再编辑")
    draft = TemplateDraft.model_validate(draft_row["data"])
    draft_data = draft.model_dump(mode="json")
    product = next((p for p in draft_data["products"] if p["id"] == target["product_id"]), None)
    if product is None:
        raise AppError(409, "CANDIDATE_UNAVAILABLE", "原商品已从模板草稿移除，请同步选稿")
    affected_ids: set[str] = set()
    if fields_patch or media_changed:
        for c in group_candidates:
            affected_ids.add(c["id"])
    if board_changed:
        affected_ids.add(target["id"])
    if not affected_ids:
        return _selection_detail(row).model_dump(mode="json")
    new_files: list[str] = []
    try:
        for key, value in fields_patch.items():
            product[key] = value
        if media_changed:
            media = desk.media(req.media_key)  # type: ignore[arg-type]
            product["media_key"] = req.media_key
            product["media_name"] = req.media_name or product["media_name"]
            product["media_width"] = media.width
            product["media_height"] = media.height
        if board_changed:
            product["boards"][target["channel_key"]] = req.board.model_dump(mode="json")  # type: ignore[union-attr]
        updated_draft = TemplateDraft.model_validate(draft_data)
        if _draft_bytes(updated_draft) > MAX_DRAFT_BYTES:
            raise AppError(413, "DRAFT_TOO_LARGE", "样板草稿过大，请减少商品数量或文字层")
        template_ref = updated_draft.templates.get(product["template_id"])
        if template_ref is None:
            raise AppError(409, "CANDIDATE_UNAVAILABLE", "样板快照缺失，请重新打开")
        brand = template_ref.snapshot.brand
        fields = _product_fields(product)
        for c in candidates:
            if c["id"] not in affected_ids:
                continue
            board = TemplateBoard.model_validate(c["board"])
            if c["id"] == target["id"] and board_changed and req.board is not None:
                board = req.board
            if c["id"] == target["id"] and not board_changed and media_changed:
                board = TemplateBoard.model_validate(product["boards"][target["channel_key"]])
            _rendered, _created = _render_candidate_record(
                desk, selection_id, c, board, fields, product["media_key"], brand
            )
            if _created:
                new_files.append(_created)
            c["status"] = "unselected"
            c["update_note"] = "成片已更新，请重新核对"
            c["updated_at"] = now_iso()
        if fields_patch:
            for c in candidates:
                if (c.get("product_group") or c.get("product_id")) == group:
                    c["sku_id"] = product.get("sku_id", "")
                    c["product_name"] = product.get("product_name", "")
                    c["selling_point"] = product.get("selling_point", "")
                    c["price"] = product.get("price", "")
        data["draft_revision"] = draft_row["revision"] + 1
        data["updated_at"] = now_iso()
        with desk.session(write=True) as con:
            desk.put("template_draft", draft_row["id"], updated_draft.model_dump(mode="json"),
                     draft_row["revision"], con)
            saved = desk.put("selection", selection_id, data, req.revision, con)
        return _selection_detail(saved).model_dump(mode="json")
    except Exception:
        for rel in new_files:
            try:
                _rel_path(desk, rel).unlink(missing_ok=True)
            except OSError:
                pass
        raise


def preview_selection_edit(
    desk: Workdesk, selection_id: str, req
) -> "SelectionEditPreviewOut":
    row = _get_selection(desk, selection_id)
    if not row:
        raise AppError(404, "SELECTION_NOT_FOUND", "选稿批次不存在")
    data = row["data"]
    target = next((c for c in data.get("candidates", []) if c["id"] == req.candidate_id), None)
    if target is None:
        raise AppError(404, "CANDIDATE_NOT_FOUND", "选稿成片不存在")
    if not target.get("available", True):
        raise AppError(409, "CANDIDATE_UNAVAILABLE", "这张成片已不可用，请先同步选稿")
    if not target.get("editable", True) or data.get("source_kind") != "template_draft":
        reason = target.get("locked_reason") or "这张成片没有可还原的可编辑版式，已作为锁定原片保留"
        raise AppError(422, "NOT_EDITABLE", reason + "；可回原批次修改，或从项目素材库新建独立样板草稿")
    fields = {key: target.get(key, "") or "" for key in ("sku_id", "product_name", "selling_point", "price")}
    fields.update(_fields_patch(req.fields, target))
    board = req.board if req.board is not None else TemplateBoard.model_validate(target.get("board") or {})
    if len(board.items) > 40:
        raise AppError(422, "VALIDATION_ERROR", "文字层超过上限")
    media_key = target.get("media_key") or ""
    if req.media_key is not None:
        desk.media(req.media_key)
        media_key = req.media_key
    if not media_key:
        raise AppError(422, "NOT_EDITABLE", "缺少可用的商品原图，无法生成预览")
    brand_raw = target.get("brand")
    brand = TemplateBrand.model_validate(brand_raw) if isinstance(brand_raw, dict) else None
    raw, width, height, render_hash = _render_product_bytes(
        desk, media_key, board, target["channel_key"], fields, brand,
        product_name=fields.get("product_name", ""),
    )
    image = Image.open(io.BytesIO(raw))
    thumb, pw, ph = thumbnail_png(image)
    text_items = 0
    for item in board.items:
        if item.hidden:
            continue
        text = {"title": fields["product_name"], "selling": fields["selling_point"],
                "price": fields["price"]}.get(item.role, item.sample_text)
        if item.role == "brand" and not text:
            text = (brand.brand_name or "") if brand else ""
        if (text or "").strip() != "":
            text_items += 1
    return SelectionEditPreviewOut(
        image=base64.b64encode(thumb).decode("ascii"),
        width=width,
        height=height,
        preview_width=pw,
        preview_height=ph,
        channel=target["channel_key"],
        candidate_id=target["id"],
        text_items=text_items,
        render_hash=render_hash,
    )


def candidate_file(desk: Workdesk, selection_id: str, candidate_id: str) -> tuple[Path, str]:
    row = _get_selection(desk, selection_id)
    if not row:
        raise AppError(404, "SELECTION_NOT_FOUND", "选稿批次不存在")
    candidate = next((c for c in row["data"].get("candidates", []) if c["id"] == candidate_id), None)
    if not candidate:
        raise AppError(404, "CANDIDATE_NOT_FOUND", "选稿成片不存在")
    path = _rel_path(desk, candidate["relpath"])
    if not path.is_file():
        raise AppError(404, "FILE_MISSING", "成片文件不存在，请重新生成选稿")
    return path, candidate["sha256"]


def candidate_thumbnail(desk: Workdesk, selection_id: str, candidate_id: str) -> bytes:
    path, _sha = candidate_file(desk, selection_id, candidate_id)
    from app.services.template_render import encode_png, open_image

    try:
        image = open_image(path.read_bytes(), role="成片缩略图")
    except AppError:
        raise
    except Exception:
        raise AppError(415, "INVALID_IMAGE", "成片图片无法读取") from None
    if image.mode not in {"RGB", "RGBA"}:
        image = image.convert("RGBA")
    image.thumbnail((240, 240), Image.Resampling.LANCZOS)
    return encode_png(image, compress_level=4)


# ---------- export checks and immutable ZIP records ----------
def _validate_export(
    desk: Workdesk,
    selection_id: str,
    revision: int,
    candidate_ids: list[str],
    filter_key: str,
    con=None,
    *,
    allow_subset: bool = False,
) -> tuple[dict, ExportCheckOut]:
    row = (_delivery_selection if allow_subset else _get_selection)(desk, selection_id, con)
    if not row:
        raise AppError(404, "SELECTION_NOT_FOUND", "选稿批次不存在")
    if row["revision"] != revision:
        raise AppError(409, "REVISION_CONFLICT", "选稿结论已更新，请重新核对待导出清单")
    data = row["data"]
    if data.get("source_kind") == "template_draft":
        draft_row = desk.get("template_draft", data.get("draft_id"), con)
        if not draft_row or draft_row["revision"] != data.get("draft_revision"):
            raise AppError(409, "DRAFT_CHANGED", "样板草稿或成片已更新，请先同步选稿并重新核对后再导出")
    candidates: list[dict] = data.get("candidates", [])
    approved = [c for c in candidates if c.get("status") == "approved"]
    if not approved:
        raise AppError(409, "NO_APPROVED", "还没有标记为通过的成片，不能导出")
    if allow_subset and candidate_ids:
        chosen = set(candidate_ids)
        approved = [c for c in approved if c["id"] in chosen]
    unavailable = [c for c in approved if not c.get("available", True)]
    if unavailable:
        raise AppError(409, "STALE_APPROVAL", "有通过稿已不可用，请重新同步选稿并核对后再导出")
    approved_ids = {c["id"] for c in approved}
    if len(set(candidate_ids)) != len(candidate_ids) or set(candidate_ids) != approved_ids:
        raise AppError(409, "APPROVAL_CHANGED", "通过清单已变化，请重新核对后再导出")
    by_id = {c["id"]: c for c in candidates}
    ordered = [c for c in candidates if c["id"] in approved_ids]
    items: list[ExportCheckItem] = []
    used: set[str] = set()
    texts: list[str] = []
    contexts_by_text: dict[int, list[dict]] = {}
    for index, candidate in enumerate(ordered, start=1):
        path = _rel_path(desk, candidate["relpath"])
        if not path.is_file():
            raise AppError(409, "STALE_APPROVAL", "有通过稿文件缺失，请重新同步或重新生成后再导出")
        digest, size = _sha256_file(path)
        if digest != candidate["sha256"] or size <= 0:
            raise AppError(409, "STALE_APPROVAL", "有通过稿与当前记录不一致，请重新同步后再导出")
        filename = _safe_export_filename(index, candidate, int(candidate["width"]), int(candidate["height"]), used)
        items.append(
            ExportCheckItem(
                candidate_id=candidate["id"],
                index=index,
                sku_id=candidate.get("sku_id", ""),
                product_name=candidate.get("product_name", ""),
                shot=candidate.get("shot", ""),
                channel_key=candidate.get("channel_key", ""),
                width=int(candidate["width"]),
                height=int(candidate["height"]),
                filename=filename,
                sha256=digest,
            )
        )
        ctx = {
            "candidate_id": candidate["id"],
            "index": index,
            "product_name": candidate.get("product_name", ""),
            "sku_id": candidate.get("sku_id", ""),
            "channel_key": candidate.get("channel_key", ""),
            "shot": candidate.get("shot", ""),
        }
        for value in _candidate_texts(candidate):
            # Dedupe within one candidate image; multi-spec/multi-image hits stay locatable per card.
            idx = len(texts)
            texts.append(value)
            contexts_by_text[idx] = [ctx]
    compliance = _compliance(texts, contexts_by_text)
    filter_value = filter_key if filter_key in {"all", *_STATUSES} else "all"
    crosses_filter = bool(approved) and filter_value not in {"all", "approved"}
    check = ExportCheckOut(
        selection_id=selection_id,
        revision=revision,
        filter=filter_value,  # type: ignore[arg-type]
        crosses_filter=crosses_filter,
        approved_count=len(approved),
        file_count=len(items),
        items=items,
        compliance=compliance,
    )
    return row, check


def export_check(
    desk: Workdesk, selection_id: str, revision: int, candidate_ids: list[str], filter_key: str
) -> dict:
    _row, check = _validate_export(desk, selection_id, revision, candidate_ids, filter_key)
    return check.model_dump(mode="json")


def _export_out(row: dict) -> SelectionExportOut:
    data = row["data"]
    status = data.get("status", "failed")
    compliance_raw = data.get("compliance") or {}
    compliance = ComplianceCheckOut(
        passed=bool(compliance_raw.get("passed", False)),
        hits=list(compliance_raw.get("hits", [])),
        checked_text_count=int(compliance_raw.get("checked_text_count", 0)),
        wordlist_version=str(compliance_raw.get("wordlist_version", "unknown")),
        ocr_claimed=bool(compliance_raw.get("ocr_claimed", False)),
        note=str(compliance_raw.get("note", OC_NOTE)),
    )
    items = [
        ExportItemOut(
            candidate_id=it["candidate_id"],
            sku_id=it.get("sku_id", ""),
            product_name=it.get("product_name", ""),
            shot=it.get("shot", ""),
            channel_key=it.get("channel_key", ""),
            filename=it["filename"],
            width=int(it["width"]),
            height=int(it["height"]),
            size=int(it["size"]),
            sha256=it["sha256"],
        )
        for it in data.get("items", [])
    ]
    return SelectionExportOut(
        id=row["id"],
        selection_id=data["selection_id"],
        name=data.get("name", "选稿"),
        status=status,  # type: ignore[arg-type]
        revision=int(data.get("revision", 0)),
        filter=str(data.get("filter", "all")),
        crosses_filter=bool(data.get("crosses_filter", False)),
        file_count=int(data.get("file_count", len(items))),
        done=int(data.get("done", 0)),
        size=int(data.get("size", 0)),
        sha256=str(data.get("sha256", "")),
        error=str(data.get("error", "")),
        created_at=data.get("created_at", row["updated"]),
        updated_at=data.get("updated_at", row["updated"]),
        file_url=f"/api/v1/studio-batch/selection-exports/{row['id']}/file" if status == "succeeded" else None,
        download_name=_zip_download_name(data.get("name", "选稿"), row["id"]),
        compliance=compliance,
        items=items,
    )


def _zip_download_name(name: str, export_id: str) -> str:
    stem = sanitize_upload_filename(name or "选稿", default="选稿")
    stem = re.sub(r"_{2,}", "_", stem)
    stem = re.sub(r"-{2,}", "-", stem)
    stem = re.sub(r"\.{2,}", "_", stem)
    stem = stem[:60].strip("._-") or "选稿"
    return f"选稿-{stem}-{export_id[:8]}.zip"


def _run_selection_export(desk: Workdesk, export_id: str) -> None:
    record = desk.get("selection_export", export_id)
    if not record or record["data"].get("status") != "queued":
        return
    data = dict(record["data"])
    data["status"] = "running"
    data["updated_at"] = now_iso()
    record = desk.put("selection_export", export_id, data, record["revision"])
    data = dict(record["data"])
    tmp_path: Path | None = None
    final_path: Path | None = None
    done = 0
    try:
        entries = data.get("entries", [])
        zippath_rel = f"selection-exports/{export_id}.zip"
        target = _rel_path(desk, zippath_rel)
        if target.exists():
            # Never overwrite an existing package; pick a unique sibling.
            for i in range(1, 1000):
                cand = _rel_path(desk, f"selection-exports/{export_id}-{i}.zip")
                if not cand.exists():
                    zippath_rel, target = f"selection-exports/{export_id}-{i}.zip", cand
                    break
            else:
                raise AppError(507, "STORAGE", "无法生成唯一的导出包文件")
        target.parent.mkdir(parents=True, exist_ok=True)
        tmp_path = target.parent / f".{target.name}.{new_id()}.tmp"
        with ZipFile(tmp_path, "w", compression=ZIP_STORED) as archive:
            names: set[str] = set()
            for entry in entries:
                src = _rel_path(desk, entry["relpath"])
                if not src.is_file():
                    raise AppError(409, "STALE_APPROVAL", "有通过稿文件缺失，导出未完成")
                digest, size = _sha256_file(src)
                if digest != entry["sha256"] or size != int(entry["size"]):
                    raise AppError(409, "STALE_APPROVAL", "有通过稿在导出前发生变化，导出未完成")
                name = entry["filename"]
                if name in names or "/" in name or "\\" in name or ".." in name:
                    raise AppError(500, "BAD_EXPORT_NAME", "导出文件名不安全，请重新导出")
                names.add(name)
                archive.write(src, name)
                done += 1
        os.replace(tmp_path, target)
        tmp_path = None
        final_path = target
        digest, size = _sha256_file(final_path)
        data.update(
            status="succeeded",
            done=done,
            size=size,
            sha256=digest,
            zip_relpath=zippath_rel,
            error="",
            updated_at=now_iso(),
        )
        desk.put("selection_export", export_id, data, record["revision"])
    except Exception as exc:
        if tmp_path is not None:
            try:
                tmp_path.unlink(missing_ok=True)
            except OSError:
                pass
        if final_path is not None:
            # The zip was written but the record could not be committed; keep the file
            # but never mark the export successful and never overwrite it later.
            pass
        data.update(
            status="failed",
            done=done,
            size=0,
            sha256="",
            zip_relpath="",
            error=exc.message if isinstance(exc, AppError) else "导出未完成，已保留选稿结论和批准成片，请检查磁盘空间后重试",
            updated_at=now_iso(),
        )
        try:
            desk.put("selection_export", export_id, data, record["revision"])
        except Exception:
            pass
        if isinstance(exc, AppError):
            raise
        raise AppError(500, "EXPORT_FAILED", "导出未完成，请检查本机空间后重试") from None


def create_selection_export(desk: Workdesk, selection_id: str, req: SelectionExportRequest) -> dict:
    if not req.confirmed:
        raise AppError(409, "CONFIRMATION_REQUIRED", "请先核对清单并人工确认后再导出")
    export_id = req.request_id
    existing_result: dict | None = None
    with _EXPORT_LOCK:
        # Re-check selection revision, approved set, draft revision, file hashes and snapshot insert
        # inside one SQLite write transaction so a concurrent re-judge can never slip in between.
        with desk.session(write=True) as con:
            existing = desk.get("selection_export", req.request_id, con)
            if existing is not None:
                data = existing["data"]
                same = (
                    data.get("selection_id") == selection_id
                    and data.get("revision") == req.revision
                    and data.get("filter") == req.filter
                    and data.get("candidate_ids") == list(req.candidate_ids)
                )
                if not same:
                    raise AppError(
                        409, "ID_CONFLICT",
                        "该请求编号已绑定其他选稿、修订、筛选或清单，请重新核对后再导出",
                    )
                existing_result = _export_out(existing).model_dump(mode="json")
            else:
                row, check = _validate_export(
                    desk, selection_id, req.revision, req.candidate_ids, req.filter, con=con
                )
                if not check.compliance.passed:
                    terms: list[str] = []
                    for hit in check.compliance.hits:
                        term = str(hit.get("term", ""))
                        if term and term not in terms:
                            terms.append(term)
                    raise AppError(
                        422,
                        "COMPLIANCE_BLOCKED",
                        f"文案命中违禁词/广告法词库：{'、'.join(terms)}，不允许导出，请修改后再试",
                    )
                selection = row["data"]
                by_id = {c["id"]: c for c in selection["candidates"]}
                entries = []
                for item in check.items:
                    candidate = by_id[item.candidate_id]
                    path = _rel_path(desk, candidate["relpath"])
                    entries.append(
                        {
                            "candidate_id": item.candidate_id,
                            "filename": item.filename,
                            "relpath": candidate["relpath"],
                            "sha256": item.sha256,
                            "size": path.stat().st_size,
                            "width": item.width,
                            "height": item.height,
                            "sku_id": item.sku_id,
                            "product_name": item.product_name,
                            "shot": item.shot,
                            "channel_key": item.channel_key,
                        }
                    )
                now = now_iso()
                data = {
                    "selection_id": selection_id,
                    "request_id": req.request_id,
                    "name": selection.get("name", "选稿"),
                    "revision": req.revision,
                    "filter": req.filter,
                    "crosses_filter": check.crosses_filter,
                    "candidate_ids": list(req.candidate_ids),
                    "items": [
                        {k: v for k, v in e.items() if k != "relpath"} for e in entries
                    ],
                    "entries": entries,
                    "compliance": check.compliance.model_dump(mode="json"),
                    "status": "queued",
                    "done": 0,
                    "size": 0,
                    "sha256": "",
                    "zip_relpath": "",
                    "error": "",
                    "created_at": now,
                    "updated_at": now,
                }
                desk.put("selection_export", req.request_id, data, 0, con)
        if existing_result is not None:
            return existing_result
    _run_selection_export(desk, export_id)
    final = desk.get("selection_export", export_id)
    assert final is not None
    return _export_out(final).model_dump(mode="json")


def get_export(desk: Workdesk, export_id: str) -> dict:
    row = desk.get("selection_export", export_id)
    if not row:
        raise AppError(404, "EXPORT_NOT_FOUND", "导出记录不存在")
    return _export_out(row).model_dump(mode="json")


def list_exports(desk: Workdesk) -> list[dict]:
    return [_export_out(row).model_dump(mode="json") for row in desk.recent("selection_export", -1)]


def export_file(desk: Workdesk, export_id: str) -> tuple[Path, str]:
    row = desk.get("selection_export", export_id)
    if not row:
        raise AppError(404, "EXPORT_NOT_FOUND", "导出记录不存在")
    data = row["data"]
    if data.get("status") != "succeeded":
        raise AppError(409, "NOT_READY", "导出尚未成功，未完成的包不可下载，请重新导出")
    rel = data.get("zip_relpath") or ""
    if not rel:
        raise AppError(404, "EXPORT_FILE_NOT_FOUND", "导出包不存在，请重新导出")
    path = _rel_path(desk, rel)
    if not path.is_file():
        raise AppError(404, "EXPORT_FILE_NOT_FOUND", "导出包不存在，请重新导出")
    digest, size = _sha256_file(path)
    if size != int(data.get("size", -1)) or digest != data.get("sha256"):
        raise AppError(409, "EXPORT_FILE_INVALID", "导出包不完整或已损坏，请重新导出")
    return path, _zip_download_name(data.get("name", "选稿"), export_id)

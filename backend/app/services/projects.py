from __future__ import annotations

import json
from pathlib import Path

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.core.config import Settings
from app.core.errors import AppError
from app.core.paths import ProjectSandbox, sanitize_upload_filename
from app.core.timeutil import new_id, now_iso
from app.models.db import Database
from app.models.entities import Artboard, Asset, CanvasState, Layer, Project, Version
from app.schemas.models import (
    ArtboardOut,
    AssetListOut,
    AssetOut,
    CanvasStateOut,
    CanvasStateUpdate,
    LayerCreate,
    LayerListOut,
    LayerOut,
    LayerUpdate,
    ProjectCreate,
    ProjectDetailOut,
    ProjectListOut,
    ProjectOut,
    ProjectUpdate,
    VersionCompareOut,
    VersionListOut,
    VersionOut,
)
from app.services.audit import log_audit
from app.services.images import atomic_write_bytes, inspect_image_bytes, sha256_bytes
from app.services.knowledge import load_channels


# ---------- 查询辅助 ----------
def get_project_row(session: Session, project_id: str) -> Project:
    project = session.get(Project, project_id)
    if project is None:
        raise AppError(404, "PROJECT_NOT_FOUND", "项目不存在")
    return project


def get_asset_row(session: Session, project_id: str, asset_id: str) -> Asset:
    asset = session.get(Asset, asset_id)
    if asset is None or asset.project_id != project_id:
        raise AppError(404, "ASSET_NOT_FOUND", "素材不存在")
    return asset


def get_version_row(session: Session, project_id: str, version_id: str) -> Version:
    version = session.get(Version, version_id)
    if version is None or version.project_id != project_id:
        raise AppError(404, "VERSION_NOT_FOUND", "版本不存在")
    return version


def get_layer_row(session: Session, project_id: str, layer_id: str) -> Layer:
    layer = session.get(Layer, layer_id)
    if layer is None or layer.project_id != project_id:
        raise AppError(404, "LAYER_NOT_FOUND", "图层不存在")
    return layer


# ---------- 项目 ----------
def project_sandbox(settings: Settings, project_id: str) -> ProjectSandbox:
    root = settings.projects_dir / project_id
    return ProjectSandbox(root)


def ensure_project_dirs(settings: Settings, project_id: str) -> None:
    sandbox = project_sandbox(settings, project_id)
    for sub in ("originals", "masks", "outputs", "exports", "tmp"):
        sandbox.ensure_dir(sub)


def _project_out(project: Project) -> ProjectOut:
    return ProjectOut(
        id=project.id,
        name=project.name,
        sku_code=project.sku_code,
        current_version_id=project.current_version_id,
        created_at=project.created_at,
        updated_at=project.updated_at,
    )


def _artboard_out(artboard: Artboard) -> ArtboardOut:
    return ArtboardOut(
        id=artboard.id,
        project_id=artboard.project_id,
        channel_key=artboard.channel_key,
        name=artboard.name,
        width=artboard.width,
        height=artboard.height,
        created_at=artboard.created_at,
    )


def _project_detail(session: Session, project: Project) -> ProjectDetailOut:
    artboards = session.scalars(
        select(Artboard)
        .where(Artboard.project_id == project.id)
        .order_by(Artboard.created_at.asc(), Artboard.id.asc())
    ).all()
    return ProjectDetailOut(
        id=project.id,
        name=project.name,
        sku_code=project.sku_code,
        current_version_id=project.current_version_id,
        created_at=project.created_at,
        updated_at=project.updated_at,
        artboards=[_artboard_out(a) for a in artboards],
    )


def create_project(db: Database, settings: Settings, payload: ProjectCreate, *, session: Session | None = None) -> ProjectDetailOut:
    project_id = new_id()
    now = now_iso()
    with db.session(session) as s:
        project = Project(
            id=project_id,
            name=payload.name,
            sku_code=payload.sku_code,
            created_at=now,
            updated_at=now,
        )
        s.add(project)
        s.flush()
        for spec in load_channels():
            s.add(
                Artboard(
                    id=new_id(),
                    project_id=project_id,
                    channel_key=spec.key,
                    name=spec.label,
                    width=spec.width,
                    height=spec.height,
                    created_at=now,
                )
            )
        s.flush()
        log_audit(
            s,
            project_id=project_id,
            event_type="project_created",
            action="create_project",
            decision="allow",
            summary="创建项目",
            meta={"name": payload.name, "sku_code": payload.sku_code},
        )
        ensure_project_dirs(settings, project_id)
        return _project_detail(s, project)


def list_projects(db: Database) -> ProjectListOut:
    with db.session() as s:
        rows = s.scalars(select(Project).order_by(Project.created_at.desc(), Project.id.desc())).all()
        items = [_project_out(row) for row in rows]
    return ProjectListOut(items=items)


def get_project(db: Database, project_id: str) -> ProjectDetailOut:
    with db.session() as s:
        project = get_project_row(s, project_id)
        result = _project_detail(s, project)
    return result


def update_project(db: Database, project_id: str, payload: ProjectUpdate) -> ProjectDetailOut:
    with db.session() as s:
        project = get_project_row(s, project_id)
        fields_set = payload.model_fields_set
        if "name" in fields_set and payload.name is not None:
            project.name = payload.name
        if "sku_code" in fields_set:
            project.sku_code = payload.sku_code
        project.updated_at = now_iso()
        s.flush()
        log_audit(
            s,
            project_id=project_id,
            event_type="project_updated",
            action="update_project",
            decision="allow",
            summary="更新项目",
            meta={"fields": sorted(fields_set)},
        )
        return _project_detail(s, project)


def list_artboards(db: Database, project_id: str) -> list[ArtboardOut]:
    with db.session() as s:
        get_project_row(s, project_id)
        rows = s.scalars(
            select(Artboard)
            .where(Artboard.project_id == project_id)
            .order_by(Artboard.created_at.asc(), Artboard.id.asc())
        ).all()
        return [_artboard_out(row) for row in rows]


# ---------- 画布状态（前端 300ms 防抖自动落盘用） ----------
MAX_CANVAS_STATE_BYTES = 5 * 1024 * 1024


def _canvas_out(row: CanvasState | None, project_id: str) -> CanvasStateOut:
    if row is None:
        return CanvasStateOut(
            project_id=project_id,
            schema_version=1,
            revision=0,
            state={},
            updated_at=None,
        )
    return CanvasStateOut(
        project_id=row.project_id,
        schema_version=row.schema_version,
        revision=row.revision,
        state=row.state or {},
        updated_at=row.updated_at,
    )


def get_canvas_state(db: Database, project_id: str) -> CanvasStateOut:
    with db.session() as s:
        get_project_row(s, project_id)
        row = s.get(CanvasState, project_id)
        return _canvas_out(row, project_id)


def save_canvas_state(db: Database, project_id: str, payload: CanvasStateUpdate, *, session: Session | None = None) -> CanvasStateOut:
    state_bytes = len(json.dumps(payload.state, ensure_ascii=False, default=str).encode("utf-8"))
    if state_bytes > MAX_CANVAS_STATE_BYTES:
        raise AppError(413, "CANVAS_STATE_TOO_LARGE", "画布状态超过 5MB 上限，请把大文件放素材而不是画布 JSON")
    with db.session(session) as s:
        project = get_project_row(s, project_id)
        row = s.get(CanvasState, project_id)
        if row is None:
            row = CanvasState(
                project_id=project_id,
                schema_version=payload.schema_version,
                revision=0,
                state={},
                updated_at=now_iso(),
            )
            s.add(row)
            s.flush()
        if payload.base_revision is not None and row.revision != payload.base_revision:
            raise AppError(
                409,
                "REVISION_CONFLICT",
                f"画布版本冲突：期望 {payload.base_revision}，当前 {row.revision}，请重新读取画布状态",
            )
        row.schema_version = payload.schema_version
        row.revision = int(row.revision or 0) + 1
        row.state = payload.state
        now = now_iso()
        row.updated_at = now
        project.updated_at = now
        s.flush()
        log_audit(
            s,
            project_id=project_id,
            event_type="canvas_saved",
            action="save_canvas",
            decision="allow",
            summary="保存画布状态（自动落盘）",
            meta={
                "revision": row.revision,
                "schema_version": row.schema_version,
                "state_bytes": state_bytes,
                "top_keys": sorted(str(k) for k in payload.state.keys())[:30],
            },
        )
        return _canvas_out(row, project_id)


# ---------- 素材 ----------
def _asset_out(asset: Asset) -> AssetOut:
    return AssetOut(
        id=asset.id,
        project_id=asset.project_id,
        original_filename=asset.original_filename,
        media_type=asset.media_type,
        width=asset.width,
        height=asset.height,
        size_bytes=asset.size_bytes,
        sha256=asset.sha256,
        read_only=asset.read_only,
        created_at=asset.created_at,
        preview_url=f"/api/v1/projects/{asset.project_id}/assets/{asset.id}/file",
    )


def import_asset(
    db: Database,
    settings: Settings,
    project_id: str,
    data: bytes,
    filename: str | None,
    *, session: Session | None = None,
) -> AssetOut:
    with db.session(session) as s:
        get_project_row(s, project_id)
    if len(data) > settings.max_upload_bytes:
        raise AppError(
            413,
            "FILE_TOO_LARGE",
            f"文件超过上传上限（{settings.max_upload_bytes} 字节）",
        )
    info = inspect_image_bytes(data)
    safe_name = sanitize_upload_filename(filename, default="product.png")
    asset_id = new_id()
    relpath = f"originals/{asset_id}.{info.ext}"
    sandbox = project_sandbox(settings, project_id)
    ensure_project_dirs(settings, project_id)
    target = sandbox.resolve_rel(relpath)
    atomic_write_bytes(target, data, read_only=True)
    now = now_iso()
    digest = sha256_bytes(data)
    with db.session(session) as s:
        asset = Asset(
            id=asset_id,
            project_id=project_id,
            original_filename=safe_name,
            stored_relpath=relpath,
            media_type=info.media_type,
            width=info.width,
            height=info.height,
            size_bytes=len(data),
            sha256=digest,
            read_only=True,
            created_at=now,
        )
        s.add(asset)
        s.flush()
        log_audit(
            s,
            project_id=project_id,
            event_type="asset_imported",
            action="import_asset",
            decision="allow",
            summary="导入商品图（原图只读隔离）",
            meta={
                "asset_id": asset_id,
                "media_type": info.media_type,
                "width": info.width,
                "height": info.height,
                "size_bytes": len(data),
                "sha256": digest[:16],
            },
        )
        return _asset_out(asset)


def list_assets(db: Database, project_id: str) -> AssetListOut:
    with db.session() as s:
        get_project_row(s, project_id)
        rows = s.scalars(
            select(Asset)
            .where(Asset.project_id == project_id)
            .order_by(Asset.created_at.desc(), Asset.id.desc())
        ).all()
        items = [_asset_out(row) for row in rows]
    return AssetListOut(items=items)


def get_asset(db: Database, project_id: str, asset_id: str) -> AssetOut:
    with db.session() as s:
        return _asset_out(get_asset_row(s, project_id, asset_id))


def asset_file_path(settings: Settings, project_id: str, asset: Asset) -> Path:
    sandbox = project_sandbox(settings, project_id)
    path = sandbox.resolve_rel(asset.stored_relpath)
    if not path.exists():
        raise AppError(404, "ASSET_FILE_NOT_FOUND", "素材文件不存在")
    return path


def get_asset_file(db: Database, settings: Settings, project_id: str, asset_id: str) -> tuple[Path, str]:
    with db.session() as s:
        asset = get_asset_row(s, project_id, asset_id)
        media_type = asset.media_type
        path = asset_file_path(settings, project_id, asset)
    return path, media_type


# ---------- 图层 ----------
def _layer_out(layer: Layer) -> LayerOut:
    has_mask = bool(layer.mask_relpath)
    return LayerOut(
        id=layer.id,
        project_id=layer.project_id,
        asset_id=layer.asset_id,
        layer_type=layer.layer_type,
        name=layer.name,
        z_index=layer.z_index,
        visible=layer.visible,
        locked=layer.locked,
        text_content=layer.text_content,
        has_mask=has_mask,
        mask_url=f"/api/v1/projects/{layer.project_id}/layers/{layer.id}/mask" if has_mask else None,
        created_at=layer.created_at,
        updated_at=layer.updated_at,
    )


def list_layers(db: Database, project_id: str) -> LayerListOut:
    with db.session() as s:
        get_project_row(s, project_id)
        rows = s.scalars(
            select(Layer)
            .where(Layer.project_id == project_id)
            .order_by(Layer.z_index.desc(), Layer.created_at.asc(), Layer.id.asc())
        ).all()
        items = [_layer_out(row) for row in rows]
    return LayerListOut(items=items)


def create_layer(db: Database, project_id: str, payload: LayerCreate) -> LayerOut:
    with db.session() as s:
        get_project_row(s, project_id)
        now = now_iso()
        layer = Layer(
            id=new_id(),
            project_id=project_id,
            asset_id=None,
            layer_type=payload.layer_type,
            name=payload.name,
            z_index=payload.z_index,
            visible=payload.visible,
            locked=payload.locked,
            text_content=payload.text_content if payload.layer_type == "text" else None,
            mask_relpath=None,
            created_at=now,
            updated_at=now,
        )
        s.add(layer)
        s.flush()
        log_audit(
            s,
            project_id=project_id,
            event_type="layer_created",
            action="create_layer",
            decision="allow",
            summary="创建图层",
            meta={
                "layer_id": layer.id,
                "layer_type": layer.layer_type,
                "text_len": len(layer.text_content) if layer.text_content else 0,
            },
        )
        return _layer_out(layer)


def update_layer(db: Database, project_id: str, layer_id: str, payload: LayerUpdate) -> LayerOut:
    with db.session() as s:
        get_project_row(s, project_id)
        layer = get_layer_row(s, project_id, layer_id)
        fields_set = payload.model_fields_set
        if "name" in fields_set and payload.name is not None:
            layer.name = payload.name
        if "visible" in fields_set and payload.visible is not None:
            layer.visible = payload.visible
        if "locked" in fields_set and payload.locked is not None:
            if layer.layer_type == "product" and payload.locked is False:
                raise AppError(409, "PROTECTED_LAYER_LOCKED", "受保护商品图层不能解锁")
            layer.locked = payload.locked
        if "z_index" in fields_set and payload.z_index is not None:
            layer.z_index = payload.z_index
        if "text_content" in fields_set:
            if layer.layer_type != "text":
                if payload.text_content is not None:
                    raise AppError(422, "VALIDATION_ERROR", "只有 text 图层可以修改文案")
            else:
                if payload.text_content is None:
                    raise AppError(422, "VALIDATION_ERROR", "text 图层的文案不能为空")
                layer.text_content = payload.text_content
        layer.updated_at = now_iso()
        s.flush()
        log_audit(
            s,
            project_id=project_id,
            event_type="layer_updated",
            action="update_layer",
            decision="allow",
            summary="更新图层",
            meta={"layer_id": layer.id, "fields": sorted(fields_set)},
        )
        return _layer_out(layer)


def get_layer_mask_file(db: Database, settings: Settings, project_id: str, layer_id: str) -> Path:
    with db.session() as s:
        get_project_row(s, project_id)
        layer = get_layer_row(s, project_id, layer_id)
        relpath = layer.mask_relpath
    if not relpath:
        raise AppError(404, "MASK_NOT_FOUND", "该图层没有蒙版文件")
    sandbox = project_sandbox(settings, project_id)
    path = sandbox.resolve_rel(relpath)
    if not path.exists():
        raise AppError(404, "MASK_NOT_FOUND", "蒙版文件不存在")
    return path


# ---------- 版本 ----------
def version_file_url(project_id: str, version_id: str) -> str:
    return f"/api/v1/projects/{project_id}/versions/{version_id}/file"


def version_to_out(version: Version, current_version_id: str | None = None) -> VersionOut:
    return VersionOut(
        id=version.id,
        project_id=version.project_id,
        parent_version_id=version.parent_version_id,
        kind=version.kind,
        width=version.width,
        height=version.height,
        meta=version.meta,
        is_current=(version.id == current_version_id),
        created_at=version.created_at,
        file_url=version_file_url(version.project_id, version.id),
    )


def create_version_row(
    session: Session,
    *,
    project_id: str,
    parent_version_id: str | None,
    kind: str,
    relpath: str,
    width: int,
    height: int,
    meta: dict | None,
) -> Version:
    version = Version(
        id=new_id(),
        project_id=project_id,
        parent_version_id=parent_version_id,
        kind=kind,
        relpath=relpath,
        width=width,
        height=height,
        meta=meta,
        created_at=now_iso(),
    )
    session.add(version)
    session.flush()
    project = session.get(Project, project_id)
    if project is not None:
        project.current_version_id = version.id
        project.updated_at = now_iso()
    return version


def list_versions(db: Database, project_id: str) -> VersionListOut:
    with db.session() as s:
        project = get_project_row(s, project_id)
        rows = s.scalars(
            select(Version)
            .where(Version.project_id == project_id)
            .order_by(Version.created_at.desc(), Version.id.desc())
        ).all()
        items = [version_to_out(row, project.current_version_id) for row in rows]
    return VersionListOut(items=items)


def get_version(db: Database, project_id: str, version_id: str) -> VersionOut:
    with db.session() as s:
        project = get_project_row(s, project_id)
        version = get_version_row(s, project_id, version_id)
        return version_to_out(version, project.current_version_id)


def activate_version(db: Database, project_id: str, version_id: str) -> VersionOut:
    """把项目当前版本切换到指定历史版本（回滚/分支选择）。"""
    with db.session() as s:
        project = get_project_row(s, project_id)
        version = get_version_row(s, project_id, version_id)
        previous = project.current_version_id
        project.current_version_id = version.id
        project.updated_at = now_iso()
        s.flush()
        log_audit(
            s,
            project_id=project_id,
            event_type="version_activated",
            action="activate_version",
            decision="allow",
            summary="切换当前版本（回滚/选择历史版本）",
            meta={"version_id": version.id, "previous_version_id": previous, "kind": version.kind},
        )
        return version_to_out(version, project.current_version_id)


def compare_versions(
    db: Database, project_id: str, base_version_id: str, target_version_id: str
) -> VersionCompareOut:
    with db.session() as s:
        project = get_project_row(s, project_id)
        base = get_version_row(s, project_id, base_version_id)
        target = get_version_row(s, project_id, target_version_id)
        base_meta = base.meta or {}
        target_meta = target.meta or {}
        diff: dict[str, object] = {}
        for field in ("kind", "width", "height", "parent_version_id"):
            base_value = getattr(base, field)
            target_value = getattr(target, field)
            if base_value != target_value:
                diff[field] = {"base": base_value, "target": target_value}
        meta_diff: dict[str, object] = {}
        for key in sorted(set(base_meta.keys()) | set(target_meta.keys())):
            if base_meta.get(key) != target_meta.get(key):
                meta_diff[key] = {"base": base_meta.get(key), "target": target_meta.get(key)}
        if meta_diff:
            diff["meta"] = meta_diff
        return VersionCompareOut(
            base=version_to_out(base, project.current_version_id),
            target=version_to_out(target, project.current_version_id),
            metadata_diff=diff,
        )


def version_file_path(settings: Settings, project_id: str, version: Version) -> Path:
    sandbox = project_sandbox(settings, project_id)
    path = sandbox.resolve_rel(version.relpath)
    if not path.exists():
        raise AppError(404, "VERSION_FILE_NOT_FOUND", "版本成图文件不存在")
    return path


def get_version_file(db: Database, settings: Settings, project_id: str, version_id: str) -> Path:
    with db.session() as s:
        version = get_version_row(s, project_id, version_id)
        return version_file_path(settings, project_id, version)

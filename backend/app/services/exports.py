from __future__ import annotations

from dataclasses import dataclass
from pathlib import Path

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.core.config import Settings
from app.core.errors import AppError
from app.core.paths import sanitize_upload_filename, validate_export_filename
from app.core.timeutil import new_id, now_iso
from app.models.db import Database
from app.models.entities import ExportRecord
from app.schemas.models import ExportListOut, ExportOut, ExportRequest
from app.services.audit import log_audit, log_event
from app.services.compliance import compliance_message, run_compliance_check
from app.services.images import save_export_png
from app.services.knowledge import get_channel
from app.services.projects import (
    get_project_row,
    get_version_row,
    project_sandbox,
    version_file_path,
)


@dataclass
class ExportAttempt:
    status: str  # ok | blocked | overwrite_required
    export: ExportOut | None
    compliance: object | None
    message: str = ""


def _export_out(record: ExportRecord) -> ExportOut:
    return ExportOut(
        id=record.id,
        project_id=record.project_id,
        version_id=record.version_id,
        channel_key=record.channel_key,
        filename=record.filename,
        width=record.width,
        height=record.height,
        overwritten=record.overwritten,
        created_at=record.created_at,
        file_url=f"/api/v1/projects/{record.project_id}/exports/{record.id}/file",
    )


def execute_export_attempt(
    session: Session,
    settings: Settings,
    project_id: str,
    req: ExportRequest,
    *,
    task_id: str | None = None,
) -> ExportAttempt:
    project = get_project_row(session, project_id)
    resolved_version_id = req.version_id or project.current_version_id
    if not resolved_version_id:
        raise AppError(422, "VALIDATION_ERROR", "缺少 version_id，且项目还没有当前版本")
    version = get_version_row(session, project_id, resolved_version_id)
    channel = get_channel(req.channel_key)
    compliance = run_compliance_check(
        session,
        project_id,
        texts=req.texts,
        version_id=resolved_version_id,
        purpose="export_precheck",
        task_id=task_id,
    )
    if not compliance.passed:
        terms: list[str] = []
        for hit in compliance.hits:
            if hit.term not in terms:
                terms.append(hit.term)
        log_audit(
            session,
            project_id=project_id,
            task_id=task_id,
            event_type="export_blocked",
            tool_name="export_image",
            action="export",
            decision="deny",
            summary="导出被合规门禁强制拦截",
            meta={
                "hit_terms": terms,
                "wordlist_version": compliance.wordlist_version,
                "channel_key": req.channel_key,
                "version_id": resolved_version_id,
            },
        )
        return ExportAttempt(
            status="blocked",
            export=None,
            compliance=compliance,
            message=compliance_message(compliance),
        )
    sku = sanitize_upload_filename(project.sku_code or "SKU", default="SKU")
    default_slug = f"{sku}_{channel.slug}_{channel.width}x{channel.height}"
    filename = validate_export_filename(req.filename or default_slug, default_slug)
    sandbox = project_sandbox(settings, project_id)
    sandbox.ensure_dir("exports")
    relpath = f"exports/{filename}"
    dest = sandbox.resolve_rel(relpath)
    overwritten = dest.exists()
    if overwritten and not req.confirm_overwrite:
        log_audit(
            session,
            project_id=project_id,
            task_id=task_id,
            event_type="permission_decision",
            tool_name="export_image",
            action="overwrite",
            decision="ask",
            summary="导出目标文件已存在，覆盖需要用户确认",
            meta={"channel_key": req.channel_key, "filename_len": len(filename)},
        )
        return ExportAttempt(
            status="overwrite_required",
            export=None,
            compliance=compliance,
            message="目标文件已存在，覆盖前需要确认（confirm_overwrite=true）",
        )
    source = version_file_path(settings, project_id, version)
    save_export_png(source, dest, channel.width, channel.height)
    export_id = new_id()
    created_at = now_iso()
    record = ExportRecord(
        id=export_id,
        project_id=project_id,
        version_id=resolved_version_id,
        channel_key=req.channel_key,
        filename=filename,
        relpath=relpath,
        width=channel.width,
        height=channel.height,
        overwritten=overwritten,
        created_at=created_at,
    )
    session.add(record)
    session.flush()
    log_audit(
        session,
        project_id=project_id,
        task_id=task_id,
        event_type="export_completed",
        tool_name="export_image",
        action="export",
        decision="allow",
        summary=f"导出 PNG：{channel.key} {channel.width}×{channel.height}",
        meta={
            "export_id": export_id,
            "channel_key": channel.key,
            "width": channel.width,
            "height": channel.height,
            "overwritten": overwritten,
            "version_id": resolved_version_id,
        },
    )
    return ExportAttempt(status="ok", export=_export_out(record), compliance=compliance)


def export_image_service(
    db: Database,
    settings: Settings,
    project_id: str,
    req: ExportRequest,
    *,
    task_id: str | None = None,
) -> ExportOut:
    if not req.confirmed:
        log_event(
            db,
            project_id=project_id,
            task_id=task_id,
            event_type="permission_decision",
            tool_name="export_image",
            action="export",
            decision="ask",
            summary="导出需要用户确认",
            meta={"channel_key": req.channel_key},
        )
        raise AppError(409, "CONFIRMATION_REQUIRED", "导出前需要用户确认（confirmed=true）")
    with db.session() as s:
        attempt = execute_export_attempt(s, settings, project_id, req, task_id=task_id)
    if attempt.status == "blocked":
        raise AppError(422, "COMPLIANCE_BLOCKED", attempt.message or "文案命中违禁词/广告法词库，不允许导出")
    if attempt.status == "overwrite_required":
        raise AppError(409, "OVERWRITE_CONFIRMATION_REQUIRED", attempt.message or "覆盖前需要确认")
    if attempt.export is None:
        raise AppError(500, "EXPORT_FAILED", "导出失败")
    return attempt.export


def list_exports(db: Database, project_id: str) -> ExportListOut:
    with db.session() as s:
        get_project_row(s, project_id)
        rows = s.scalars(
            select(ExportRecord)
            .where(ExportRecord.project_id == project_id)
            .order_by(ExportRecord.created_at.desc(), ExportRecord.id.desc())
        ).all()
        items = [_export_out(row) for row in rows]
    return ExportListOut(items=items)


def get_export_file(
    db: Database, settings: Settings, project_id: str, export_id: str
) -> tuple[Path, str]:
    with db.session() as s:
        get_project_row(s, project_id)
        record = s.get(ExportRecord, export_id)
        if record is None or record.project_id != project_id:
            raise AppError(404, "EXPORT_NOT_FOUND", "导出记录不存在")
        relpath = record.relpath
        filename = record.filename
    sandbox = project_sandbox(settings, project_id)
    path = sandbox.resolve_rel(relpath)
    if not path.exists():
        raise AppError(404, "EXPORT_FILE_NOT_FOUND", "导出文件不存在")
    return path, filename

from __future__ import annotations

import hashlib
from typing import Any

from sqlalchemy.orm import Session

from app.core.timeutil import new_id, now_iso
from app.models.db import Database
from app.models.entities import AuditLog
from app.schemas.models import AuditListOut, AuditOut

_SENSITIVE_KEY_WORDS = ("token", "secret", "password", "passwd", "api_key", "apikey", "authorization")
_MAX_META_STR = 120


def sanitize_meta(meta: Any) -> Any:
    """审计 meta 脱敏：丢弃疑似密钥字段，长字符串改为长度+哈希摘要，避免落原始文案/图片。"""
    if meta is None:
        return None
    if isinstance(meta, dict):
        out: dict[str, Any] = {}
        for key, value in meta.items():
            key_str = str(key)
            if any(word in key_str.lower() for word in _SENSITIVE_KEY_WORDS):
                continue
            out[key_str] = sanitize_meta(value)
        return out
    if isinstance(meta, (list, tuple)):
        return [sanitize_meta(v) for v in meta]
    if isinstance(meta, (bytes, bytearray)):
        return {"bytes_len": len(meta), "sha256": hashlib.sha256(bytes(meta)).hexdigest()[:16]}
    if isinstance(meta, str):
        if len(meta) > _MAX_META_STR:
            return {"len": len(meta), "sha256": hashlib.sha256(meta.encode("utf-8")).hexdigest()[:16]}
        return meta
    if isinstance(meta, (int, float, bool)) or meta is None:
        return meta
    return str(meta)[:200]


def log_audit(
    session: Session,
    *,
    event_type: str,
    summary: str,
    project_id: str | None = None,
    task_id: str | None = None,
    tool_name: str | None = None,
    action: str | None = None,
    decision: str | None = None,
    meta: dict[str, Any] | None = None,
) -> AuditLog:
    entry = AuditLog(
        id=new_id(),
        project_id=project_id,
        task_id=task_id,
        event_type=event_type,
        tool_name=tool_name,
        action=action,
        decision=decision,
        summary=(summary or "")[:300],
        meta=sanitize_meta(meta),
        created_at=now_iso(),
    )
    session.add(entry)
    return entry


def log_event(db: Database, **kwargs: Any) -> None:
    """独立事务写一条审计（用于拒绝/ask 等后续会抛错、外层 session 会回滚的场景）。"""
    with db.session() as session:
        log_audit(session, **kwargs)


def list_audit(db: Database, project_id: str, limit: int = 100) -> AuditListOut:
    from sqlalchemy import select

    safe_limit = max(1, min(int(limit), 500))
    with db.session() as s:
        rows = s.scalars(
            select(AuditLog)
            .where(AuditLog.project_id == project_id)
            .order_by(AuditLog.created_at.desc(), AuditLog.id.desc())
            .limit(safe_limit)
        ).all()
        items = [
            AuditOut(
                id=row.id,
                project_id=row.project_id,
                task_id=row.task_id,
                event_type=row.event_type,
                tool_name=row.tool_name,
                action=row.action,
                decision=row.decision,
                summary=row.summary,
                meta=row.meta,
                created_at=row.created_at,
            )
            for row in rows
        ]
    return AuditListOut(items=items)

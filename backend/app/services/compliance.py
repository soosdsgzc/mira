from __future__ import annotations

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.core.errors import AppError
from app.core.timeutil import new_id, now_iso
from app.models.db import Database
from app.models.entities import ComplianceCheck, Layer, Version
from app.schemas.models import ComplianceHitOut, ComplianceListOut, ComplianceResultOut
from app.services.audit import log_audit
from app.services.knowledge import load_compliance_wordlist
from app.services.projects import get_project_row


def collect_project_texts(session: Session, project_id: str, extra_texts: list[str] | None = None) -> list[str]:
    rows = session.scalars(
        select(Layer)
        .where(Layer.project_id == project_id, Layer.layer_type == "text")
        .order_by(Layer.created_at.asc(), Layer.id.asc())
    ).all()
    texts: list[str] = []
    for row in rows:
        if row.text_content and row.text_content.strip():
            texts.append(row.text_content.strip())
    for text in extra_texts or []:
        cleaned = (text or "").strip()
        if cleaned:
            texts.append(cleaned)
    return texts


def text_hits(checked_texts: list[str], wordlist: dict) -> list[dict[str, object]]:
    """Read-only check shared by the pre-submission preview and persisted gates."""
    hits: list[dict[str, object]] = []
    for text_index, text in enumerate(checked_texts):
        lowered = text.lower()
        for entry in wordlist.get("terms", []):
            term = str(entry["term"])
            if term in text or term.lower() in lowered:
                hits.append(
                    {
                        "term": term,
                        "category": str(entry.get("category", "合规用语")),
                        "suggestion": str(entry.get("suggestion", "请修改该表述")),
                        "text_index": text_index,
                    }
                )
    return hits


def run_compliance_check(
    session: Session,
    project_id: str,
    *,
    texts: list[str] | None = None,
    version_id: str | None = None,
    purpose: str = "canvas_check",
    task_id: str | None = None,
) -> ComplianceResultOut:
    get_project_row(session, project_id)
    if version_id:
        version = session.get(Version, version_id)
        if version is None or version.project_id != project_id:
            raise AppError(404, "VERSION_NOT_FOUND", "版本不存在")
    checked_texts = collect_project_texts(session, project_id, texts)
    wordlist = load_compliance_wordlist()
    wordlist_version = str(wordlist.get("version", "unknown"))
    hits = text_hits(checked_texts, wordlist)
    passed = len(hits) == 0
    check_id = new_id()
    created_at = now_iso()
    record = ComplianceCheck(
        id=check_id,
        project_id=project_id,
        version_id=version_id,
        purpose=purpose,
        passed=passed,
        wordlist_version=wordlist_version,
        hits=hits,
        checked_text_count=len(checked_texts),
        created_at=created_at,
    )
    session.add(record)
    session.flush()
    log_audit(
        session,
        project_id=project_id,
        task_id=task_id,
        event_type="compliance_hit" if not passed else "compliance_check",
        tool_name="check_compliance",
        action="check",
        decision="allow" if passed else "blocked",
        summary="合规检查通过" if passed else f"合规检查命中 {len(hits)} 项，导出将被拦截",
        meta={
            "wordlist_version": wordlist_version,
            "hit_terms": [h["term"] for h in hits],
            "checked_text_count": len(checked_texts),
            "purpose": purpose,
            "version_id": version_id,
        },
    )
    return ComplianceResultOut(
        id=check_id,
        project_id=project_id,
        version_id=version_id,
        purpose=purpose,
        passed=passed,
        blocked=not passed,
        wordlist_version=wordlist_version,
        hits=[ComplianceHitOut(**hit) for hit in hits],
        checked_text_count=len(checked_texts),
        created_at=created_at,
    )


def compliance_message(result: ComplianceResultOut) -> str:
    terms: list[str] = []
    for hit in result.hits:
        if hit.term not in terms:
            terms.append(hit.term)
    return f"文案命中违禁词/广告法词库：{'、'.join(terms)}，不允许导出，请修改后再试"


def list_compliance_checks(db: Database, project_id: str) -> ComplianceListOut:
    with db.session() as s:
        get_project_row(s, project_id)
        rows = s.scalars(
            select(ComplianceCheck)
            .where(ComplianceCheck.project_id == project_id)
            .order_by(ComplianceCheck.created_at.desc(), ComplianceCheck.id.desc())
        ).all()
        items = [
            ComplianceResultOut(
                id=row.id,
                project_id=row.project_id,
                version_id=row.version_id,
                purpose=row.purpose,
                passed=row.passed,
                blocked=not row.passed,
                wordlist_version=row.wordlist_version,
                hits=[ComplianceHitOut(**hit) for hit in (row.hits or [])],
                checked_text_count=row.checked_text_count,
                created_at=row.created_at,
            )
            for row in rows
        ]
    return ComplianceListOut(items=items)

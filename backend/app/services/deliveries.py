"""Revision-bound, resumable delivery proofs and explicitly confirmed local archives."""
from __future__ import annotations

import errno
import io
import json
from collections import Counter
from pathlib import Path

from PIL import Image

from app.core.errors import AppError
from app.core.timeutil import now_iso
from app.services import delivery_layout as layout, delivery_packages as packs, templates
from app.services.delivery_types import (
    MAX_BYTES, DeliveryConfirm, DeliveryDetail, DeliveryItem, DeliveryList, DeliverySummary, NewDelivery,
)
from app.services import pricing_rules
from app.services.workdesk import Workdesk

ACTIVE = {"queued", "checking", "packing"}


def _job(desk: Workdesk, uid: str, con=None) -> dict:
    row = desk.get("delivery", uid, con)
    if not row:
        raise AppError(404, "DELIVERY_NOT_FOUND", "交付记录不存在，请回到交付列表")
    return row


def _write(desk: Workdesk, row: dict, con, **updates) -> dict:
    return desk.put("delivery", row["id"], {**row["data"], **updates}, row["revision"], con)


def _summary(row: dict) -> DeliverySummary:
    d = row["data"]
    req = d["request"]
    return DeliverySummary(
        id=row["id"], selection_id=req["selection_id"], revision=req["revision"], name=d["name"],
        price_reviews=d.get("price_reviews", 0), from_finals=d.get("from_finals", False),
        created=d["created"], updated=row["updated"], settings=req["settings"], from_catalog=d.get("from_catalog", False),
        **{k: d[k] for k in ("status", "done", "total", "products", "image_bytes",
                              "warnings", "blocked", "error", "error_code")},
    )


def shelf(desk: Workdesk, offset: int = 0, limit: int = 40) -> DeliveryList:
    with desk.session() as con:
        rows = con.execute(
            "SELECT id,updated,body FROM entries WHERE kind='delivery' "
            "ORDER BY updated DESC,rowid DESC LIMIT ? OFFSET ?", (limit + 1, offset),
        ).fetchall()
    return DeliveryList(items=[_summary(dict(id=x, updated=y, data=json.loads(z)))
                               for x, y, z in rows[:limit]], more=len(rows) > limit)


def _items(proof: dict) -> list[DeliveryItem]:
    # Persist price information per original, so old releases can still open and download
    # existing proofs without needing to understand new fields on each output file.
    checks = _price_state(proof.get("sources", []))
    positions = {s["candidate_id"]: s.get("final_position") for s in proof.get("sources", [])}
    result = []
    for item in proof.get("items", []):
        check = checks.get(item["candidate_id"])
        if checks and not check:
            # Keep the columns identical in the full manifest and every SKU package.
            check = {"state": "unset", "current": item["price"], "target": ""}
        result.append(DeliveryItem.model_validate({**item, "price_check": check,
                                                   "final_position": positions.get(item["candidate_id"])}))
    return result


def _price_state(entries: list[dict]) -> dict:
    return {s["candidate_id"]: s["price_check"] for s in entries if "price_check" in s}


def _review_count(entries: list[dict]) -> int:
    return sum(i["state"] != "matched" for i in _price_state(entries).values())


def _detail(desk: Workdesk, row: dict, con) -> DeliveryDetail:
    data = row["data"]
    record = desk.get("delivery_proof", row["id"], con) if data["proof"] else None
    proof = record["data"] if record else {}
    # Compare the affected SKUs only. A reopened proof must remain immutable,
    # and an already confirmed package always describes prices at packing time.
    changed = False
    if data["status"] == "ready" and proof:
        _, targets, _ = pricing_rules.book(desk, con)
        changed = any(
            targets.get(s["sku"], "") != s.get("price_check", {}).get("target", "")
            for s in proof["sources"]
        )
    finals_changed = False
    if data.get("from_finals") and data["status"] == "ready":
        try:
            _eligible(desk, NewDelivery.model_validate(data["request"]), con)
        except AppError as exc:
            if exc.code not in {"FINAL_STALE", "FINAL_ORDER", "SELECTION_NOT_FOUND"}:
                raise
            finals_changed = True
    return DeliveryDetail(
        prices_changed=changed, finals_changed=finals_changed,
        **_summary(row).model_dump(), candidate_ids=data["request"]["candidate_ids"],
        items=_items(proof), proof=data["proof"], compliance=proof.get("compliance"),
        files=data.get("files", []),
    )


def detail(desk: Workdesk, uid: str) -> DeliveryDetail:
    with desk.session() as con:
        return _detail(desk, _job(desk, uid, con), con)


def _eligible(desk: Workdesk, req: NewDelivery, con) -> dict:
    row = templates._delivery_selection(desk, req.selection_id, con)
    if not row:
        raise AppError(404, "SELECTION_NOT_FOUND", "没有找到选稿批次")
    if row["revision"] != req.revision:
        raise AppError(409, "REVISION_CONFLICT", "选稿已有更新，请重新载入并核对通过稿")
    data = row["data"]
    allowed = {c["id"] for c in data["candidates"] if c.get("available", True) and c["status"] == "approved"}
    if data.get("final_positions") and req.candidate_ids != [c["id"] for c in data["candidates"]]:
        raise AppError(409, "FINAL_ORDER", "请按已确认的主副图和顺序整套交付，调整请回商品定稿")
    if not set(req.candidate_ids).issubset(allowed):
        raise AppError(409, "APPROVAL_CHANGED", "只能使用当前批次中明确通过且仍有效的成片")
    if data["source_kind"] == "template_draft":
        draft = desk.get("template_draft", data["draft_id"], con)
        if not draft or draft["revision"] != data["draft_revision"]:
            raise AppError(409, "DRAFT_CHANGED", "样板已修改，请先回到选稿同步成片")
    return data


def enqueue(desk: Workdesk, req: NewDelivery) -> tuple[DeliveryDetail, bool]:
    body = req.model_dump(mode="json")
    with desk.session(write=True) as con:
        row = desk.get("delivery", req.request_id, con)
        if row:
            if row["data"]["request"] != body:
                raise AppError(409, "ID_CONFLICT", "请求已绑定其他交付参数，请重新检查")
            return _detail(desk, row, con), False
        data = _eligible(desk, req, con)
        initial = dict(
            request=body, name=data["name"], created=now_iso(), status="queued", done=0,
            from_catalog=data["source_kind"] == "catalog", from_finals=bool(data.get("final_positions")),
            total=len(req.candidate_ids) * len(req.settings.targets), image_bytes=0,
            products=0, warnings=0, blocked=0, proof="", files=[], error="", error_code="",
        )
        row = desk.put("delivery", req.request_id, initial, 0, con)
        return _detail(desk, row, con), True


def _checked_sources(desk: Workdesk, req: NewDelivery, con=None) -> tuple[list[dict], dict]:
    row, report = templates._validate_export(
        desk, req.selection_id, req.revision, req.candidate_ids, "all", con=con, allow_subset=True,
    )
    return (layout.sources(desk, row["data"], set(req.candidate_ids), con),
            report.compliance.model_dump(mode="json"))


def _proof(desk: Workdesk, row: dict, con) -> dict:
    stored = desk.get("delivery_proof", row["id"], con)
    if not stored or templates._json_digest(stored["data"]) != row["data"]["proof"]:
        raise AppError(409, "PROOF_CHANGED", "核对记录已变化，请重新检查")
    return stored["data"]


def confirm(desk: Workdesk, uid: str, body: DeliveryConfirm) -> tuple[DeliveryDetail, bool]:
    if not body.confirmed:
        raise AppError(409, "CONFIRMATION_REQUIRED", "请先确认交付清单")
    with desk.session(write=True) as con:
        row = _job(desk, uid, con)
        d = row["data"]
        if body.proof != d["proof"]:
            raise AppError(409, "PROOF_CHANGED", "核对记录不匹配，请重新载入")
        if d["status"] == "blocked":
            raise AppError(422, "DELIVERY_BLOCKED", "仍有未通过的检查项，请调整后再试")
        if d["warnings"] and not body.accept_warnings:
            raise AppError(409, "WARNINGS_UNCONFIRMED", "请先核对裁切、清晰度等提醒")
        if d["status"] in {"packing", "succeeded"}:
            return _detail(desk, row, con), False
        if d["status"] != "ready":
            raise AppError(409, "NOT_READY", "当前任务无法打包，请重新检查")
        req = NewDelivery.model_validate(d["request"])
        proof = _proof(desk, row, con)
        # Keep the selection, draft, individual approvals and immutable sources consistent
        # until the confirmation is committed. Subsequent user edits cannot alter this snapshot.
        entries, compliance = _checked_sources(desk, req, con)
        if not compliance["passed"] or not proof["compliance"]["passed"]:
            raise AppError(422, "COMPLIANCE_BLOCKED", "文案检查未通过，请先修改并重新选稿")
        if _price_state(entries) != _price_state(proof["sources"]):
            raise AppError(409, "PRICES_CHANGED", "目标价已更新，原检查结果已失效。")
        if _review_count(entries) and not body.accept_prices:
            raise AppError(409, "PRICES_UNCONFIRMED", "有价格差异或无法自动核对的图，请单独确认价格")
        if entries != proof["sources"] or proof["request"] != d["request"] or len(proof["items"]) != d["total"]:
            raise AppError(409, "PROOF_CHANGED", "原稿或设置已变化，请重新检查")
        result = _write(desk, row, con, status="packing", done=0, confirmed_at=now_iso(),
                        accept_warnings=body.accept_warnings, accept_prices=body.accept_prices)
        return _detail(desk, result, con), True


def cancel(desk: Workdesk, uid: str) -> DeliveryDetail:
    with desk.session(write=True) as con:
        row = _job(desk, uid, con)
        if row["data"]["status"] in ACTIVE | {"ready"}:
            row = _write(desk, row, con, status="cancelled")
        return _detail(desk, row, con)


class _Stopped(Exception):
    pass


def _progress(desk: Workdesk, uid: str, status: str, done: int) -> None:
    with desk.session(write=True) as con:
        row = _job(desk, uid, con)
        if row["data"]["status"] != status:
            raise _Stopped
        if done != row["data"]["done"]:
            _write(desk, row, con, done=done)


def _scan(desk: Workdesk, uid: str, req: NewDelivery) -> None:
    entries, compliance = _checked_sources(desk, req)
    specs = req.settings
    items: list[DeliveryItem] = []
    sizes = 0
    for entry in entries:
        with layout.read_source(desk, entry) as image:
            for k in range(len(specs.targets)):
                _progress(desk, uid, "checking", len(items))
                item = layout.proof_item(entry, len(items) + 1, k, specs, image)
                items.append(item)
                sizes += item.size
                if sizes > MAX_BYTES:
                    raise AppError(413, "DELIVERY_LIMIT", "图片总量超过 512 MB，请减少规格或分批检查")
    packs.validate_names(items)
    duplicates = Counter((i.product, i.sha256) for i in items)
    for item in items:
        if duplicates[item.product, item.sha256] > 1:
            item.warnings.append("duplicate")
    blocked_ids = {h.get("candidate_id") for h in compliance["hits"]}
    blocked = sum(bool(i.error) or i.candidate_id in blocked_ids for i in items)
    problem = ("可编辑文案命中限制词。请修改后重新选稿。" if not compliance["passed"]
               else "部分图片超过单张限制，请调整后再检查。" if blocked else "")
    snapshot = dict(sources=entries, items=[i.model_dump(exclude={"price_check", "final_position"}) for i in items],
                    compliance=compliance, request=req.model_dump(mode="json"))
    with desk.session(write=True) as con:
        row = _job(desk, uid, con)
        if row["data"]["status"] != "checking":
            raise _Stopped
        _eligible(desk, req, con)
        desk.put("delivery_proof", uid, snapshot, 0, con)
        _write(desk, row, con, status="blocked" if problem else "ready", error=problem,
               error_code="DELIVERY_BLOCKED" if problem else "", proof=templates._json_digest(snapshot),
               done=len(items), image_bytes=sizes, products=len({i.product for i in items}),
               blocked=blocked, price_reviews=_review_count(entries), warnings=sum(bool(i.warnings) for i in items))


def _pack(desk: Workdesk, uid: str, row: dict, req: NewDelivery, owned: list[Path]) -> None:
    proof = _proof(desk, row, None)
    items = _items(proof)
    files = packs.build(desk, uid, row["data"]["name"], req.settings, proof["sources"], items,
                        owned, lambda done: _progress(desk, uid, "packing", done))
    with desk.session(write=True) as con:
        fresh = _job(desk, uid, con)
        if fresh["data"]["status"] != "packing":
            raise _Stopped
        for meta in files:
            desk.put("delivery_file", meta.id, meta.model_dump(), 0, con)
        _write(desk, fresh, con, status="succeeded", files=[m.model_dump() for m in files], done=len(items))
    # Drop final names from rollback only after the DB transaction succeeds.
    owned[:] = [path for path in owned if path.suffix == ".part"]


def execute(desk: Workdesk, uid: str, *, packing: bool = False) -> None:
    """Only newly created/confirmed records are scheduled. Never replay external model work."""
    owned: list[Path] = []
    expected = "packing" if packing else "checking"
    try:
        with desk.render_lock:
            with desk.session(write=True) as con:
                row = _job(desk, uid, con)
                if row["data"]["status"] != ("packing" if packing else "queued"):
                    return
                if not packing:
                    row = _write(desk, row, con, status=expected)
            req = NewDelivery.model_validate(row["data"]["request"])
            if packing:
                _pack(desk, uid, row, req, owned)
            else:
                _scan(desk, uid, req)
        return
    except _Stopped:
        return
    except Exception as exc:
        if isinstance(exc, AppError):
            code, message = exc.code, exc.message
        elif isinstance(exc, OSError) and exc.errno == errno.ENOSPC:
            code, message = "STORAGE_LOW", "本机磁盘空间不足，请分批交付"
        else:
            code, message = "DELIVERY_FAILED", "本机处理没有完成，请检查原图与磁盘空间后重新检查"
        with desk.session(write=True) as con:
            row = _job(desk, uid, con)
            if row["data"]["status"] in {"queued", expected}:
                _write(desk, row, con, status="failed", error=message, error_code=code)
    finally:
        for path in reversed(owned):
            try:
                path.unlink(missing_ok=True)
            except OSError:
                pass


def preview(desk: Workdesk, uid: str, number: int) -> bytes:
    # Rapid page turns must not decode multiple large originals at once.
    with desk.delivery_preview_lock:
        return _preview(desk, uid, number)


def _preview(desk: Workdesk, uid: str, number: int) -> bytes:
    row = _job(desk, uid)
    data = row["data"]
    if data["status"] not in {"ready", "blocked", "packing", "succeeded"}:
        raise AppError(409, "NOT_READY", "检查尚未完成或已失效")
    proof = _proof(desk, row, None)
    if not 1 <= number <= len(proof["items"]):
        raise AppError(404, "IMAGE_NOT_FOUND", "没有这张交付图")
    item = DeliveryItem.model_validate(proof["items"][number - 1])
    if data["status"] == "succeeded":
        raw = packs.photo(desk, data["files"][0]["id"], item)
    else:
        req = NewDelivery.model_validate(data["request"])
        src = next(e for e in proof["sources"] if e["candidate_id"] == item.candidate_id)
        with layout.read_source(desk, src) as source:
            raw = layout.encoded_match(source, item, req.settings)
    with Image.open(io.BytesIO(raw)) as image:
        image.thumbnail((1280, 1280), Image.Resampling.LANCZOS)
        buf = io.BytesIO()
        image.save(buf, "PNG")
        return buf.getvalue()

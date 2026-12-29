"""Ordered main and alternate photos. Only an explicit save changes a lineup."""

from __future__ import annotations

import json

from app.core.errors import AppError
from app.services import catalog_index, catalog_refs, pricing_rules
from app.services.catalog_types import CatalogShot
from app.services.final_types import (
    FinalChoice,
    FinalDetail,
    FinalLine,
    FinalPage,
    FinalQuery,
    FinalSummary,
    FinalWrite,
)
from app.services.workdesk import Workdesk

PLAN = "final_plan"


def _not_found():
    return AppError(404, "FINAL_MISSING", "未找到对应货号的通过稿或定稿，请刷新商品列表")


def _key(shot: CatalogShot):
    return shot.ref.selection_id, shot.ref.candidate_id


def _choice(desk, part, shot, target):
    k = _key(shot)
    return FinalChoice(
        shot=shot,
        check=pricing_rules.compare(shot.sku, shot.price, target, part.price_issues[k]),
        available=catalog_refs.intact(desk, part.assets[k]),
    )


def _inspect(desk, uid, part, row, targets, offset=0, limit=0) -> FinalDetail | None:
    data = row["data"] if row else {}
    saved = [CatalogShot.model_validate(s) for s in data.get("shots", [])]
    live = part.shots if part else []
    if not live and not saved:
        return None
    first = saved[0] if saved else live[0]
    if not first.sku:
        return None
    sku = first.sku
    target = targets.get(sku, "")
    baseline = data.get("target", "") if saved else ""
    by_id = {_key(s): s for s in live} if saved else {}
    lines = []
    for shot in saved:
        now = by_id.get(_key(shot))
        current = _choice(desk, part, now, target) if now else None
        if not current:
            why = "withdrawn"
        elif not current.available:
            why = "missing"
        elif shot != now:
            why = "changed"
        else:
            why = ""
        lines.append(FinalLine(shot=shot, current=current, issue=why))
    issues = sum(bool(line.issue) for line in lines)
    state = "open" if not saved else ("review" if issues or target != baseline else "ready")
    cover = live[0] if not lines else (None if lines[0].issue else first)
    # For a list, defer unselected thumbnails until after pagination.
    if limit and cover and not saved and not catalog_refs.intact(desk, part.assets[_key(cover)]):
        cover = None
    summary = FinalSummary(
        id=uid,
        name=first.name or sku,
        sku=sku,
        count=len(saved),
        approved=len(live),
        revision=row["revision"] if row else 0,
        updated=row["updated"] if saved else first.updated,
        state=state,
        issues=issues,
        cover=cover,
        target=target,
        saved_target=baseline,
    )
    return FinalDetail(
        item=summary,
        lines=lines,
        offset=offset,
        choices=[_choice(desk, part, s, target) for s in live[offset : offset + limit]],
    )


def search(desk: Workdesk, req: FinalQuery) -> FinalPage:
    with desk.session() as con:
        con.execute("BEGIN")
        index = catalog_index._load(desk, con)
        _, targets, _ = pricing_rules.book(desk, con)
        rows = {
            uid: {"revision": rev, "updated": updated, "data": json.loads(body)}
            for uid, rev, updated, body in con.execute(
                "SELECT id,rev,updated,body FROM entries WHERE kind=?", (PLAN,)
            )
        }
    needle = catalog_index._normal(req.query)
    matches = []
    counts = dict.fromkeys(("all", "open", "ready", "review"), 0)
    for uid in index.units.keys() | rows.keys():
        part = index.units.get(uid)
        row = rows.get(uid)
        if needle:
            # Do not read files for other products while typing in the search box.
            saved = row["data"]["shots"] if row else []
            names = (s.name for s in (part.shots if part else []))
            sku = row["data"]["sku"] if row else (part.shots[0].sku if part and part.shots else "")
            if (
                needle not in catalog_index._normal(sku)
                and not any(needle in catalog_index._normal(s["name"]) for s in saved)
                and not any(needle in catalog_index._normal(name) for name in names)
            ):
                continue
        info = _inspect(desk, uid, part, row, targets)
        if not info:
            continue
        item = info.item
        counts["all"] += 1
        counts[item.state] += 1
        if req.filter in ("all", item.state):
            matches.append(item)
    matches.sort(key=lambda m: (m.updated, m.sku), reverse=True)
    matches.sort(key=lambda m: m.state != "review")
    offset = req.offset
    focus = None
    if req.focus:
        for i, item in enumerate(matches):
            if req.focus == item.id:
                focus = item.id
                offset = i // req.limit * req.limit
                break
    if offset >= len(matches):
        offset = max(0, len(matches) - 1) // req.limit * req.limit
    visible = matches[offset : offset + req.limit]
    for item in visible:
        if item.state == "open" and item.cover:
            asset = index.units[item.id].assets[_key(item.cover)]
            if not catalog_refs.intact(desk, asset):
                item.cover = None
    return FinalPage(
        items=visible,
        offset=offset,
        total=len(matches),
        counts=counts,
        focus=focus,
    )


def detail(desk: Workdesk, uid: str, offset=0, limit=40) -> FinalDetail:
    with desk.session() as con:
        con.execute("BEGIN")
        index = catalog_index._load(desk, con)
        row = desk.get(PLAN, uid, con)
        _, targets, _ = pricing_rules.book(desk, con)
    data = _inspect(desk, uid, index.units.get(uid), row, targets, offset, limit)
    if not data:
        # The last approval can disappear. Clearing the orphan still needs a receipt.
        if not row or row["data"]["shots"]:
            raise _not_found()
        sku = row["data"]["sku"]
        return FinalDetail(
            item=FinalSummary(
                id=uid,
                name=sku,
                sku=sku,
                approved=0,
                count=0,
                revision=row["revision"],
                updated=row["updated"],
                state="open",
                issues=0,
                cover=None,
                target=targets.get(sku, ""),
                saved_target="",
            ),
            lines=[],
            choices=[],
            offset=0,
        )
    return data


def _write_plan(desk, con, uid, req):
    row = desk.get(PLAN, uid, con)
    rev = row["revision"] if row else 0
    if req.clear:
        if not row:
            raise _not_found()
        planned = {"sku": row["data"]["sku"], "shots": [], "target": ""}
        files = []
    else:
        live = catalog_refs.resolve(desk, con, req.items)
        shots = [entry[0] for entry in live]
        files = [entry[1] for entry in live]
        sku = shots[0].sku
        if not sku or any(s.unit != uid or s.sku != sku for s in shots):
            raise AppError(422, "FINAL_SKU", "一套定稿只能使用同一 SKU 的通过稿")
        _, targets, _ = pricing_rules.book(desk, con)
        if req.target != targets.get(sku, ""):
            raise AppError(409, "PRICES_CHANGED", "目标价已更新，请刷新后核对当前价格")
        planned = {"sku": sku, "shots": [s.model_dump() for s in shots], "target": req.target}
    # PUT is idempotent after a lost reply. Never replace an intervening edit.
    equal = bool(row and row["data"] == planned)
    if req.revision != rev and not (equal and req.revision + 1 == rev):
        raise AppError(409, "FINAL_CHANGED", "另一窗口已更新定稿，请先载入最新顺序")
    return planned, files, equal


def save(desk: Workdesk, uid: str, req: FinalWrite) -> FinalDetail:
    if not req.confirmed:
        raise AppError(409, "CONFIRMATION_REQUIRED", "请先确认本次定稿修改")
    with desk.session() as con:
        con.execute("BEGIN")
        data, files, _ = _write_plan(desk, con, uid, req)
    # Hash files outside the SQLite writer lock, then revalidate the selection and price.
    if not all(catalog_refs.intact(desk, c, force=True) for c in files):
        raise AppError(409, "FINAL_FILE", "定稿包含缺失或改动过的图片，请重新选图")
    with desk.session(write=True) as con:
        current, originals, equal = _write_plan(desk, con, uid, req)
        if current != data or originals != files:
            raise catalog_refs.changed()
        if not equal:
            desk.put(PLAN, uid, data, req.revision, con)
    return detail(desk, uid)

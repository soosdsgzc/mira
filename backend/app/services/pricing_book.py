"""SKU targets. File previews are stateless. Commits compare the full scope in SQLite."""

from __future__ import annotations

from collections import Counter

from app.core.errors import AppError
from app.services import catalog_index
from app.services.campaign_ops import _parse_sheet
from app.services.catalog_refs import key
from app.services.pricing_rules import PriceCheck, book, compare, normalize, safe_sku
from app.services.pricing_types import (
    MAX_SHEET,
    PriceDraft,
    PriceImpact,
    PricePage,
    PricePreview,
    PriceQuery,
    PriceRow,
    PriceSave,
    PriceSaved,
)
from app.services.templates import _json_digest
from app.services.workdesk import Workdesk


def stale() -> AppError:
    return AppError(409, "PRICES_CHANGED", "目标价或涉及的商品有更新，请重新读取并核对")


def _review(part, shot, target):
    issue = part.price_issues[(shot.ref.selection_id, shot.ref.candidate_id)]
    return compare(shot.sku, shot.price, target, issue)


def query(desk: Workdesk, req: PriceQuery) -> PricePage:
    with desk.session() as con:
        con.execute("BEGIN")
        index = catalog_index._load(desk, con)
        revision, targets, updated = book(desk, con)
    # Grouped display names are never keys for pricing. Each shot retains its own exact SKU.
    needle = catalog_index._normal(req.query)
    counts = dict.fromkeys(("all", "change", "manual", "matched", "unset", "archived"), 0)
    results = []
    priority = {"change": 0, "manual": 1, "unset": 2, "matched": 3, "archived": 4}

    def add(sku, name, shot, check):
        counts["all"] += 1
        counts[check.state] += 1
        if req.filter == "all" or check.state == req.filter:
            results.append((sku, name, shot, check))

    for part in index.units.values():
        for shot in part.shots:
            if needle and not any(
                needle in catalog_index._normal(s) for s in (shot.sku, shot.name, shot.batch)
            ):
                continue
            add(shot.sku, shot.name, shot, _review(part, shot, targets.get(shot.sku, "")))
    # An approval may be withdrawn. Its saved target must remain visible and removable.
    for sku, target in targets.items():
        part = index.units.get(key("sku", sku))
        if part and part.shots:
            continue
        title = part.history[0][1]["title"] if part and part.history else ""
        if needle and not any(needle in catalog_index._normal(s) for s in (sku, title)):
            continue
        add(
            sku,
            title or sku,
            None,
            PriceCheck(current="", target=target, state="archived", reason="暂无有效通过稿"),
        )

    results.sort(key=lambda x: (priority[x[3].state], x[0].casefold(), x[0]))
    return PricePage(
        revision=revision,
        updated=updated,
        targets=len(targets),
        total=len(results),
        counts=counts,
        items=[
            PriceRow(sku=sku, name=name, shot=shot, check=check, editable_target=safe_sku(sku))
            for sku, name, shot, check in results[req.offset : req.offset + req.limit]
        ],
    )


def _entries(req: PriceDraft) -> dict[str, str]:
    if req.entry:
        sku = req.entry.sku.strip()
        if not safe_sku(req.entry.sku) or not safe_sku(sku):
            raise AppError(422, "BAD_SKU", "请使用一条有效货号")
        return {sku: "" if req.entry.price is None else normalize(req.entry.price)}
    sheet = req.sheet or ""
    if len(sheet.encode("utf-8")) > MAX_SHEET * 3:
        raise AppError(413, "BAD_SHEET", "价格表太大，请分批导入")
    parsed = _parse_sheet(sheet)
    output = {}
    for sku, value in parsed.items():
        if not safe_sku(sku):
            raise AppError(422, "BAD_SKU", "商品编码含不可见字符，请核对价格表")
        output[sku] = normalize(value)
    return output


def _preview(desk, con, revision: int, entries: dict[str, str]) -> tuple[PricePreview, dict]:
    current, targets, _ = book(desk, con)
    if current != revision:
        raise stale()
    index = catalog_index._load(desk, con)
    impacts = []
    refs = []
    unknown = []
    for sku, value in entries.items():
        unit = index.units.get(key("sku", sku))
        if unit is None and sku not in targets:
            unknown.append(sku)
            continue
        shots = unit.shots if unit else []
        names = list(dict.fromkeys(s.name for s in shots if s.name))
        name = " / ".join(names[:3]) or (unit.history[0][1]["title"] if unit and unit.history else sku)
        if len(names) > 3:
            name += f" 等 {len(names)} 个名称"
        flags = Counter(_review(unit, s, value).state for s in shots)
        refs.extend(s.ref.model_dump() for s in shots)
        impacts.append(
            PriceImpact(
                sku=sku,
                name=name,
                before=targets.get(sku, ""),
                after=value,
                approved=len(shots),
                changes=flags["change"],
                manual=flags["manual"],
            )
        )
    if unknown:
        label = "、".join(unknown[:3])
        raise AppError(
            422, "UNKNOWN_SKU", f"商品中心没有匹配的货号 {label}（共 {len(unknown)} 个），请检查大小写和前导零"
        )
    proof = _json_digest([revision, [i.model_dump() for i in impacts], refs])
    return PricePreview(
        revision=revision, proof=proof, changed=sum(i.before != i.after for i in impacts), items=impacts
    ), targets


def preview(desk: Workdesk, req: PriceDraft) -> PricePreview:
    values = _entries(req)
    with desk.session() as con:
        con.execute("BEGIN")
        return _preview(desk, con, req.revision, values)[0]


def save(desk: Workdesk, req: PriceSave) -> PriceSaved:
    if not req.confirmed:
        raise AppError(409, "CONFIRMATION_REQUIRED", "请先确认本次目标价变更")
    values = _entries(req)
    signature = _json_digest(req.model_dump())
    with desk.session(write=True) as con:
        prior = desk.get("price_receipt", req.request_id, con)
        if prior:
            if prior["data"]["signature"] != signature:
                raise AppError(409, "ID_CONFLICT", "操作编号已用于其他价格表，请重新预览")
            return PriceSaved.model_validate(prior["data"]["result"])
        result, targets = _preview(desk, con, req.revision, values)
        if result.proof != req.proof:
            raise stale()
        if not result.changed:
            raise AppError(422, "NO_CHANGE", "目标价没有变化")
        for sku, price in values.items():
            if price:
                targets[sku] = price
            else:
                targets.pop(sku, None)
        stored = desk.put("price_book", "local", {"targets": targets}, result.revision, con)
        saved = PriceSaved(revision=stored["revision"], changed=result.changed)
        desk.put(
            "price_receipt", req.request_id, {"signature": signature, "result": saved.model_dump()}, 0, con
        )
        return saved

"""A saved price-review list, intentionally independent of ordinary catalog deliveries."""

from __future__ import annotations

from app.core.errors import AppError
from app.services import campaigns, catalog_actions, catalog_refs, templates
from app.services.campaign_ops import Plan, plan_edit
from app.services.campaign_types import Frame, NewCampaign, Promotion
from app.services.catalog_types import CatalogReceipt
from app.services.pricing_book import stale
from app.services.pricing_rules import assess, book
from app.services.pricing_types import PickWrite, PriceCopy, PriceJob, PricePick, PricePicks
from app.services.workdesk import Workdesk


def _saved(desk: Workdesk, con):
    row = desk.get("price_picks", "active", con)
    if not row:
        return 0, []
    return row["revision"], [PricePick.model_validate(obj) for obj in row["data"]["lines"]]


def _read(desk: Workdesk, con):
    revision, stored = _saved(desk, con)
    price_revision, prices, _ = book(desk, con)
    live = catalog_refs.resolve(desk, con, [line.ref for line in stored], soft=True)
    for row, found in zip(stored, live, strict=True):
        row.valid = bool(found and found[0] == row.item and assess(found[1], found[2], prices) == row.check)
    return revision, price_revision, stored, live


def _summary(revision, price_revision, lines):
    proof = templates._json_digest([revision, price_revision, [line.model_dump() for line in lines]])
    return PricePicks(revision=revision, price_revision=price_revision, lines=lines, proof=proof)


def picks(desk: Workdesk) -> PricePicks:
    with desk.session() as con:
        con.execute("BEGIN")
        rev, version, lines, live = _read(desk, con)
        # Do not put job status into the authorization digest. A finished job stays
        # discoverable across app restarts, even when the list is subsequently cleared.
        last = con.execute(
            """SELECT s.id,json_extract(s.body,'$.name'),json_extract(s.body,'$.price_request.proof'),
                      j.updated,json_extract(j.body,'$.status')
                 FROM entries s JOIN entries j ON j.id=s.id AND j.kind='campaign_job'
                WHERE s.kind='catalog_set' AND json_type(s.body,'$.price_request')='object'
             ORDER BY s.rowid DESC LIMIT 1"""
        ).fetchone()
    for line, found in zip(lines, live, strict=True):
        if line.valid and not catalog_refs.intact(desk, found[1]):
            line.valid = False
    result = _summary(rev, version, lines)
    if last:
        result.latest = PriceJob(id=last[0], name=last[1], proof=last[2], updated=last[3], status=last[4])
    return result


def save_picks(desk: Workdesk, req: PickWrite) -> PricePicks:
    with desk.session(write=True) as con:
        rev, previous = _saved(desk, con)
        version, prices, _ = book(desk, con)
        if req.price_revision != version:
            raise stale()
        if req.revision != rev and [line.ref for line in previous] != req.items:
            raise AppError(409, "PICKS_CHANGED", "另一窗口已更新改价清单，请重新读取")
        old = {(p.ref.selection_id, p.ref.candidate_id): p for p in previous}
        live = catalog_refs.resolve(desk, con, req.items, soft=True)
        lines = []
        for ref, found in zip(req.items, live, strict=True):
            prior = old.get((ref.selection_id, ref.candidate_id))
            if prior and prior.ref == ref:
                # Never silently retarget an old pick when a second window changes the price.
                lines.append(prior)
                continue
            if not found:
                raise catalog_refs.changed()
            shot, candidate, frame = found
            review = assess(candidate, frame, prices)
            if review.state != "change":
                raise AppError(422, "PRICE_NOT_EDITABLE", "只能勾选有差价且价格层可编辑的通过稿")
            lines.append(PricePick(item=shot, check=review, ref=ref, valid=True))
        if lines != previous:
            desk.put("price_picks", "active", {"lines": [p.model_dump() for p in lines]}, rev, con)
    return picks(desk)


def _bound(desk, con, req: PriceCopy):
    rev, version, lines, live = _read(desk, con)
    if not lines:
        raise AppError(422, "EMPTY_PICKS", "请先选择要改价的通过稿")
    if not all(i.valid and i.check.state == "change" for i in lines):
        raise AppError(409, "PRICE_PICK_STALE", "目标价或原稿已变，请移除失效项并重新勾选")
    if _summary(rev, version, lines).proof != req.proof:
        raise AppError(409, "PICKS_CHANGED", "改价清单已变化，请再次核对原价和目标价")
    return lines, [x[1] for x in live]


def _existing(desk, con, uid, req: PriceCopy):
    row = desk.get("catalog_set", uid, con)
    if row and row["data"].get("price_request") != req.model_dump():
        raise AppError(409, "ID_CONFLICT", "操作编号已用于其他选择，请重新核对")
    return row


def _freeze(desk, req: PriceCopy):
    if not req.confirmed:
        raise AppError(409, "CONFIRMATION_REQUIRED", "请确认本次改价清单")
    uid = catalog_refs.key("catalog-set", req.request_id)
    with desk.session() as con:
        con.execute("BEGIN")
        if prior := _existing(desk, con, uid, req):
            return prior
        lines, files = _bound(desk, con, req)
    if not all(catalog_refs.intact(desk, c, force=True) for c in files):
        raise catalog_refs.changed()
    with desk.session(write=True) as con:
        if prior := _existing(desk, con, uid, req):
            return prior
        if templates._get_selection(desk, uid, con) or desk.get("campaign_job", uid, con):
            raise AppError(409, "ID_CONFLICT", "编号已占用，请重新核对")
        selected, current = _bound(desk, con, req)
        if lines != selected or files != current:
            raise catalog_refs.changed()
        prices = {p.item.sku: p.check.target for p in selected}
        first = selected[0].item
        name = (first.name.strip() or first.sku)[:48]
        if len(prices) > 1:
            name += f" 等 {len(prices)} 件"
        return desk.put(
            "catalog_set",
            uid,
            {
                "name": name + " · 改价副本",
                "request": {"request_id": req.request_id, "action": "campaign"},
                "price_request": req.model_dump(),
                "refs": [p.ref.model_dump() for p in selected],
                "units": [p.item.unit for p in selected],
                "targets": prices,
            },
            0,
            con,
        )


def handoff(desk: Workdesk, req: PriceCopy) -> tuple[CatalogReceipt, NewCampaign | None]:
    row = _freeze(desk, req)
    action = NewCampaign(
        request_id=row["id"],
        name=row["data"]["name"],
        source="catalog",
        source_id=row["id"],
        source_revision=row["revision"],
    )
    _, created = campaigns.enqueue(desk, action)
    return catalog_actions.receipt(desk, req.request_id), action if created else None


def verify_targets(desk: Workdesk, con, expected: dict[str, str], candidates: list[dict]) -> None:
    _, prices, _ = book(desk, con)
    for item in candidates:
        check = assess(item, item.get("_frame"), prices)
        sku = str(item.get("sku_id") or "").strip()
        if check.state != "change" or expected.get(sku) != check.target:
            raise stale()


def price_plan(frames: list[Frame], targets: dict[str, str]) -> Plan:
    changed = []
    for frame in frames:
        price = targets.get(frame.sku.strip())
        if not price:
            raise stale()
        change = Promotion(kind="batch", ids=[frame.id], price_mode="set", value=price)
        plan = plan_edit([frame], change)
        if plan.skipped or len(plan.pairs) != 1:
            raise stale()
        changed.append(plan.frames[0])
    return Plan(
        changed, [(f.id, f) for f in changed], [], [], "商品核价", price_sources={f.id: f for f in frames}
    )


def _same_pixels(a, b):
    if a.size != b.size:
        return False
    for y in range(0, a.height, 192):
        rect = (0, y, a.width, min(a.height, y + 192))
        if a.crop(rect).tobytes() != b.crop(rect).tobytes():
            return False
    return True


def render_price(desk: Workdesk, source: Frame, frame: Frame) -> bytes:
    from app.services.campaign_render import render_image, verified_file
    from app.services.template_render import encode_png, open_image

    if frame.sha256:
        path = verified_file(desk, frame)
    else:
        path = templates._rel_path(desk, frame.source_file)
        if not path.is_file() or templates._sha256_file(path)[0] != frame.source_hash:
            raise catalog_refs.changed()
    original = open_image(path.read_bytes()).convert("RGBA")
    # Never let a font substitution or a modified asset pass as a price-only edit.
    before, _ = render_image(desk, source)
    if not _same_pixels(original, before):
        raise AppError(409, "RENDER_CHANGED", "原稿无法按原样还原，请核对素材和字体后手动改价")
    before.close()
    image, _ = render_image(desk, frame)
    if image.size != original.size:
        raise catalog_refs.changed()
    if _same_pixels(original, image):
        raise AppError(422, "PRICE_HIDDEN", "修改后图像没有变化，价格层可能被遮住，请手动核对")
    return encode_png(image)

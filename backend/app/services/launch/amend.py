"""Build and apply a reviewable diff. Plain digits are never treated as prices."""

from __future__ import annotations

import re
from typing import Literal

from pydantic import Field, ValidationError

from app.core.errors import AppError
from app.services import campaign_ops, pricing_rules
from app.services.workdesk import RecordKey, SourceKey, Strict

from . import art, board
from .types import Approve, Role, Scope, StoreEdition


class Change(Scope):
    field: Role
    value: str = Field(min_length=1, max_length=300, pattern=r"\S")
    exclude: list[SourceKey] = Field(default_factory=list, max_length=1200)


class Commit(Change, Approve):
    proof: SourceKey


class ChangeLine(Strict):
    id: SourceKey
    unit: RecordKey
    sku: str
    label: str
    section: Literal["art", "page", "copy", "manual"]
    key: str
    before: str
    after: str
    selected: bool
    issue: str = ""


class Proposed(Strict):
    unit: RecordKey
    sku: str
    before: str
    after: str
    original: StoreEdition
    edition: StoreEdition


class Diff(Strict):
    proof: SourceKey
    lines: list[ChangeLine]
    proposals: list[Proposed]


class Saved(Strict):
    units: list[RecordKey]


def new_value(req):
    val = req.value.strip()
    if req.field == "price":
        return pricing_rules.normalize(val)
    if req.field == "title" and len(val) > 120:
        raise AppError(422, "TITLE_LIMIT", "商品标题最多 120 字")
    return val


PRICE = re.compile(
    r"(?<![0-9.,])(?:[¥￥$＄€£₩][ \t]*[0-9０-９]{1,9}(?:[.．][0-9０-９]{1,2})?[ \t]*元?|[0-9０-９]{1,9}(?:[.．][0-9０-９]{1,2})?[ \t]*元)(?![\d.．,，](?=\d)|[\d])"
)


def replace(text, field, old, new):
    if not old or old == new:
        return text
    if field != "price":
        if text == old:
            return new
        if old.isnumeric():
            return text
        return re.sub(r"(?<![a-zA-Z0-9])" + re.escape(old) + r"(?![a-zA-Z0-9])", lambda _: new, text)
    expected = pricing_rules.money(old)

    def edit(m):
        raw = m[0].strip()
        pure = raw.removesuffix("元").strip()
        if pricing_rules.money(pure) != expected:
            return m[0]
        digits = raw[0].isdigit()
        value = (new.removeprefix("¥") if digits else new) + ("元" if raw.endswith("元") else "")
        return value + m[0][len(raw) :]

    return PRICE.sub(edit, text)


def changes(view, item, request, lines):
    edition = item.edition.model_copy(deep=True)
    field = request.field
    old = getattr(edition, field)
    new = new_value(request)
    sku = item.row.sku
    if field == "price" and old and pricing_rules.money(old)[0] != pricing_rules.money(new)[0]:
        raise AppError(422, "CURRENCY_MISMATCH", f"{sku} 原币种不同，请单独核价，不自动换算")
    setattr(edition, field, new)

    def line(section, k, label, before, after, issue=""):
        if not issue and before == after:
            return False
        uid = board.digest([item.row.unit, section, k, before, after])
        selected = not issue and uid not in request.exclude
        lines.append(
            ChangeLine(
                id=uid,
                sku=sku,
                unit=item.row.unit,
                label=label,
                section=section,
                key=k,
                before=before,
                after=after,
                issue=issue,
                selected=selected,
            )
        )
        return selected

    def value(v, section, k, label):
        updated = replace(v, field, old, new)
        return updated if line(section, k, label, v, updated) else v

    for slot in view.plan.scheme.slots:
        pic = edition.images.get(slot.key)
        if not pic:
            continue
        found = art.resolve(view.desk, view.con, item.row.unit, pic)
        bindings = art.active(pic, found)
        mark = pic.mark if pic.mark and pic.mark.role == field else None
        layer = bindings.get(field)
        exact = layer and (
            pricing_rules.money(layer) == pricing_rules.money(old) if field == "price" else layer == old
        )
        if (
            layer
            and exact
            and line("art", slot.key, slot.label + " · " + campaign_ops.NAMES[field], layer, new)
        ):
            if art.available_roles(found)[field] == new:
                pic.edits.pop(field, None)
            else:
                pic.edits[field] = new
        match = mark and (
            pricing_rules.money(mark.text) == pricing_rules.money(old)
            if field == "price"
            else mark.text == old
        )
        if match and line("art", slot.key + "#mark", slot.label + " · 底部文字", mark.text, new):
            mark.text = new
        if (not match and not exact) or (mark and not match) or (layer and not exact):
            reason = "文字与原值不同，保留原样" if layer or mark else "没有可安全替换的文字层，请看图核对"
            line("manual", slot.key, slot.label, layer or (mark.text if mark else ""), "", reason)

    copy = edition.listing
    if copy and view.plan.scheme.copy_required:
        copy.title = value(copy.title, "copy", "title", "文案 · 标题")
        copy.description = value(copy.description, "copy", "description", "文案 · 描述")
        for group, caption in [("points", "卖点"), ("keywords", "关键词")]:
            arr = getattr(copy, group)
            for i, x in enumerate(arr):
                arr[i] = value(x, "copy", group + str(i), f"文案 · {caption} {i + 1}")
    page = edition.page
    if page and view.plan.scheme.sections:
        if field == "price" and any(b.price and b.layout != "photo" for b in page.visible()):
            if pricing_rules.money(page.price) == pricing_rules.money(old) and old:
                if line("page", "price", "详情 · 价格组件", page.price, new):
                    page.price = new
            elif page.price != new:
                line("manual", "@page", "详情 · 价格组件", page.price, "", "与原价不同，请人工核对")
        for i, b in enumerate(page.visible(), 1):
            if b.layout == "photo":
                line("manual", "photo" + b.id, f"详情 · 第 {i} 屏", "", "", "纯图片，请看图核对")
                continue
            for key, name in [("title", "标题"), ("tag", "标签"), ("body", "正文")]:
                setattr(b, key, value(getattr(b, key), "page", b.id + key, f"详情 · 第 {i} 屏{name}"))
    try:
        parsed = StoreEdition.model_validate(edition.model_dump())
    except ValidationError:
        raise AppError(422, "REVISION_TOO_LONG", f"{sku} 修改后的文字超过版面上限，请缩短内容") from None
    return Proposed(unit=item.row.unit, sku=sku, before=old, after=new, original=item.edition, edition=parsed)


def _plan(view, request, force):
    lines = []
    proposals = []
    items = []
    for pin in request.picks:
        item = view.checked(pin, force=force)
        proposed = changes(view, item, request, lines)
        board.validate(view, item, proposed.edition, force=force)
        items.append(item)
        proposals.append(proposed)
    if not set(request.exclude).issubset(line.id for line in lines if not line.issue):
        raise board.stale()
    proof = board.digest(
        [
            request.plan,
            [(p.unit, p.stamp) for p in request.picks],
            request.field,
            [p.model_dump() for p in proposals],
            [x.model_dump() for x in lines],
        ]
    )
    return Diff(proof=proof, lines=lines, proposals=proposals), items


def preview(desk, request):
    with desk.session() as con:
        con.execute("BEGIN")
        return _plan(board.View(desk, con, request.plan), request, True)[0]


def commit(desk, body):
    board.require(body.confirmed)
    signature = board.digest(["revise", body.model_dump()])
    units = Saved(units=[pin.unit for pin in body.picks])
    with desk.session() as con:
        if board.remember(desk, body.request_id, signature, con):
            return units
    if preview(desk, body).proof != body.proof:
        raise board.stale()
    with desk.session(write=True) as con:
        if board.remember(desk, body.request_id, signature, con):
            return units
        view = board.View(desk, con, body.plan)
        diff, items = _plan(view, body, False)
        if diff.proof != body.proof:
            raise board.stale()
        for item, proposal in zip(items, diff.proposals, strict=True):
            board.save_inside(
                view, item, proposal.edition, confirm_price=body.field == "price" and not body.exclude
            )
        desk.put(board.RECEIPT, body.request_id, {"request": signature}, 0, con)
    return units

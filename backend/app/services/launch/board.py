"""A consistent read of one workspace. Drafts never alter a catalog approval or another shop."""

from __future__ import annotations

import hashlib
import json
from dataclasses import dataclass

from app.core.errors import AppError
from app.core.timeutil import new_id
from app.services import catalog_index, catalog_refs, detail_pages, listings, pricing_rules
from app.services.catalog_refs import key
from app.services.finals import PLAN as FINAL

from . import art
from .types import (
    Art,
    Attachment,
    Board,
    Card,
    CardRead,
    Choice,
    LaunchProduct,
    Pin,
    PlanRead,
    Row,
    Scheme,
    Snapshot,
    Status,
    StoreEdition,
)

DEFAULT = key("launch", "daily")
PLAN = "launch_scheme"
PROFILE = "launch_profile"
EDITION = "launch_edition"
BACKUP = "launch_version"
HEAD = "launch_latest"
RECEIPT = "launch_write"


def digest(value):
    return hashlib.sha256(
        json.dumps(value, sort_keys=True, ensure_ascii=False, allow_nan=False, separators=(",", ":")).encode()
    ).hexdigest()


def stale():
    return AppError(409, "LAUNCH_STALE", "资料、店铺方案或有效稿件已变化，请刷新后再核对")


def missing():
    return AppError(404, "LAUNCH_NOT_FOUND", "未找到对应商品、方案或本机记录，请刷新后重试")


def require(value):
    if not value:
        raise AppError(409, "CONFIRMATION_REQUIRED", "请核对后明确确认这一步")


def check_request(prior, request):
    if prior and prior["data"]["request"] != request:
        raise AppError(409, "ID_CONFLICT", "这个请求编号已用于其他操作，请刷新查看原记录")


def scheme(desk, uid, con=None):
    r = desk.get(PLAN, uid, con)
    if not r:
        if uid != DEFAULT:
            raise missing()
        return PlanRead(id=DEFAULT, revision=0, scheme=Scheme(name="日常上新"))
    return PlanRead(id=uid, revision=r["revision"], scheme=r["data"])


def schemes(desk):
    rows = desk.recent(PLAN, -1)
    return [scheme(desk, DEFAULT)] + [
        PlanRead(id=r["id"], revision=r["revision"], scheme=r["data"]) for r in rows if r["id"] != DEFAULT
    ]


def update_scheme(desk, uid, body):
    require(body.confirmed)
    s = body.scheme
    with desk.session(write=True) as con:
        r = desk.get(PLAN, uid, con)
        if not r or r["data"] != s.model_dump():
            other = con.execute(
                "SELECT id,json_extract(body,'$.name') FROM entries WHERE kind=?", (PLAN,)
            ).fetchall()
            if not any(k == DEFAULT for k, _ in other):
                other.append((DEFAULT, "日常上新"))
            if any(k != uid and n.strip().casefold() == s.name.strip().casefold() for k, n in other):
                raise AppError(409, "NAME_CONFLICT", "店铺方案已存在，请换一个名字")
            desk.put(PLAN, uid, s.model_dump(), body.revision, con)
        return scheme(desk, uid, con)


def save_card(desk, body):
    require(body.confirmed)
    card = body.card
    uid = key("sku", card.sku)
    for photo in card.photos:
        if not art.medium(desk, photo.key, True):
            raise art.unavailable()
    with desk.session(write=True) as con:
        r = desk.get(PROFILE, uid, con)
        if not r or r["data"] != card.model_dump():
            r = desk.put(PROFILE, uid, card.model_dump(), body.revision, con)
        return CardRead(id=uid, revision=r["revision"], card=r["data"])


def record_id(plan, unit):
    return key("launch", plan, unit)


def _rows(con, kind, plan=None):
    sql = "SELECT id,rev,updated,body FROM entries WHERE kind=?"
    args = (kind,)
    if plan:
        sql += " AND json_extract(body,'$.plan')=?"
        args = (kind, plan)
    return {
        uid: {"id": uid, "revision": rev, "updated": stamp, "data": json.loads(raw)}
        for uid, rev, stamp, raw in con.execute(sql, args)
    }


@dataclass
class Made:
    row: Row
    profile: CardRead
    edition: StoreEdition
    baseline: list
    shots: list
    storage_id: str


def _slot_default(plan, saved):
    # Only explicit matching labels use a specialised slot. A remaining generic
    # gallery slot can take a secondary image without guessing what it depicts.
    slots = plan.scheme.slots
    images = {}
    seen = set()
    for i, shot in enumerate(saved):
        ref = shot["ref"]
        if ref["sha256"] in seen:
            continue
        label = shot.get("shot", "")
        choices = [slot for slot in slots[1:] if slot.key not in images]
        pick = slots[0] if i == 0 else next((s for s in choices if s.label == label), None)
        if not pick:
            pick = next((s for s in choices if s.kind == "custom"), None)
        if pick:
            images[pick.key] = Art(ref=ref)
            seen.add(ref["sha256"])
    return images


def _price(raw):
    p = pricing_rules.money(raw)
    return pricing_rules.display(*p) if p else ""


TARGET_NOTICE = "目标价有变化，请确认本方案价格"


class View:
    def __init__(self, desk, con, plan):
        self.desk = desk
        self.con = con
        self.plan = scheme(desk, plan, con)
        self.index = catalog_index._load(desk, con)
        self.profiles = _rows(con, PROFILE)
        self.finals = _rows(con, FINAL)
        self.saved = _rows(con, EDITION, plan)
        self.heads = _rows(con, HEAD, plan)
        self.targets = pricing_rules.book(desk, con)[1]

    def units(self):
        return (
            set(self.profiles)
            | set(self.index.units)
            | set(self.finals)
            | {r["data"]["unit"] for r in self.saved.values()}
        )

    def build(self, unit, needle="", force=False):
        bucket = self.index.units.get(unit)
        live = bucket.shots if bucket else []
        final = self.finals.get(unit)
        pin = final["data"]["shots"] if final else []
        profile = self.profiles.get(unit)
        storage = record_id(self.plan.id, unit)
        saved = self.saved.get(storage)
        raw = saved["data"] if saved else {}
        history = bucket.history if bucket else []
        sku = (
            profile["data"]["sku"]
            if profile
            else raw.get("sku")
            or (pin[0]["sku"] if pin else live[0].sku if live else history[0][1]["sku"] if history else "")
        )
        if not pricing_rules.safe_sku(sku):
            return None
        label = (
            pin[0]["name"] if pin else live[0].name if live else history[0][1]["title"] if history else ""
        ) or sku
        card = CardRead(
            id=unit,
            revision=profile["revision"] if profile else 0,
            card=profile["data"] if profile else Card(sku=sku, name=label[:120]),
        )
        if needle and not any(
            needle in catalog_index._normal(v)
            for v in [sku, card.card.name, raw.get("edition", {}).get("title", ""), *(s.name for s in live)]
        ):
            return None
        target = self.targets.get(sku, "")
        price = _price(pin[0]["price"] if pin else live[0].price if live else "")
        edition = (
            StoreEdition.model_validate(raw["edition"])
            if saved
            else StoreEdition(
                title=card.card.name,
                selling=card.card.selling,
                price=target or price,
                images=_slot_default(self.plan, pin),
            )
        )
        revision = saved["revision"] if saved else 0
        notices = list(raw.get("pending", []))
        if saved and raw["scheme_rev"] != self.plan.revision:
            notices.append("店铺要求已更新，请核对图位和规格")
        if saved and raw["profile_rev"] != card.revision:
            notices.append("商品档案已更新，当前店铺内容保留原版")
        if saved and raw["target"] != target:
            notices.append(TARGET_NOTICE)
        if not saved and pin and final["data"].get("target", "") != target:
            notices.append("定稿后目标价有变化，请核对")
        schema = self.plan.scheme
        slots = {s.key for s in schema.slots}
        if extras := set(edition.images) - slots:
            notices.append("部分图位已移除，重新保存前请检查本方案")
            for k in extras:
                edition.images.pop(k)
        cells = []
        for slot in schema.slots:
            picture = edition.images.get(slot.key)
            issue = ""
            if picture:
                try:
                    art.resolve(self.desk, self.con, unit, picture, force=force)
                except AppError as exc:
                    issue = exc.message
            cells.append(
                Status(
                    key=slot.key,
                    label=slot.label,
                    picture=picture if not issue else None,
                    state="review" if issue else "ready" if picture else "missing",
                    issue=issue,
                )
            )
        if schema.sections:
            page = edition.page
            absent = [
                detail_pages.NAMES[k]
                for k in schema.sections
                if not page or k not in {b.kind for b in page.visible()}
            ]
            issue = ""
            if page and not absent:
                try:
                    check_page(self.desk, page, sku, schema, force)
                except AppError as exc:
                    issue = exc.message
            cells.append(
                Status(
                    key="@page",
                    label="详情页",
                    state="review" if issue else "missing" if absent else "ready",
                    issue=issue or ("缺少" + "、".join(absent) if absent else ""),
                )
            )
        if schema.copy_required:
            cells.append(Status(key="@copy", label="文案", state="ready" if edition.listing else "missing"))
        if not saved and any(c.state == "ready" for c in cells):
            notices.append("沿用商品定稿，确认后保存为本方案")
        state = (
            "review"
            if any(c.state == "review" for c in cells)
            else "missing"
            if any(c.state == "missing" for c in cells)
            else "review"
            if notices
            else "ready"
        )
        latest = self.heads.get(storage)
        stamp = digest(
            [
                unit,
                self.plan.id,
                self.plan.revision,
                revision,
                card.revision,
                target,
                None if saved else final["revision"] if final else 0,
                None if saved else edition.model_dump(),
                [(c.key, c.state, c.issue) for c in cells],
            ]
        )
        cover = edition.images.get("main") if not cells[0].issue else None
        updated = max(
            saved["updated"] if saved else "",
            profile["updated"] if profile else "",
            final["updated"] if final else "",
            live[0].updated if live else "",
        )
        row = Row(
            unit=unit,
            sku=sku,
            stamp=stamp,
            name=card.card.name,
            target=target,
            price=edition.price,
            saved=bool(saved),
            revision=revision,
            approved=len(live),
            cover=cover,
            source_photo=card.card.photos[0].key if card.card.photos else None,
            notices=list(dict.fromkeys(notices)),
            cells=cells,
            state=state,
            updated=updated,
            previous=latest["data"]["pack"] if latest else None,
        )
        return Made(row, card, edition, [s["ref"] for s in pin], live, storage)

    def one(self, unit):
        if not (item := self.build(unit)):
            raise missing()
        return item

    def checked(self, pin: Pin, force=False):
        if not (item := self.build(pin.unit, force=force)) or item.row.stamp != pin.stamp:
            raise stale()
        return item


def search(desk, body):
    with desk.session() as con:
        con.execute("BEGIN")
        view = View(desk, con, body.plan)
        needle = catalog_index._normal(body.query)
        counts = dict.fromkeys(["all", "missing", "ready", "review"], 0)
        items = []
        for uid in view.units():
            a = view.build(uid, needle)
            if not a:
                continue
            row = a.row
            if body.gap and not any(c.key == body.gap and c.state == "missing" for c in row.cells):
                continue
            counts["all"] += 1
            counts[row.state] += 1
            if body.filter in ("all", row.state):
                items.append(row)
        items.sort(key=lambda r: (r.updated, r.sku), reverse=True)
        focus = next((i for i, x in enumerate(items) if x.unit == body.focus), None)
        offset = (
            focus // body.limit * body.limit
            if focus is not None
            else body.offset
            if body.offset < len(items)
            else max(0, len(items) - 1) // body.limit * body.limit
        )
        # Refresh selected products even after resolving a gap has removed
        # their row from the current filter or moved it to another page.
        selected = [entry.row for unit in dict.fromkeys(body.selected) if (entry := view.build(unit))]
        return Board(
            plan=view.plan,
            selected=selected,
            rows=items[offset : offset + body.limit],
            total=len(items),
            counts=counts,
            focus=body.focus if focus is not None else None,
            offset=offset,
        )


def check_page(desk, page, sku, schema, force=False):
    if page.sku.strip() != sku:
        raise AppError(422, "WRONG_SKU", "这份详情与当前货号不一致")
    opts = detail_pages.Options(revision=1, format="png", mode=schema.mode)
    detail_pages.check(page, opts)
    for b in page.visible():
        if b.layout != "type" and not art.medium(desk, b.photo, force):
            raise art.unavailable()


def _attachment(row, name, sku=""):
    return Attachment(id=row["id"], name=name, updated=row["updated"], revision=row["revision"], sku=sku)


def sources(desk, con, item):
    pages = []
    copies = []
    versions = []
    pending = []
    sku = item.row.sku
    names = {
        catalog_index._normal(n)
        for n in [item.profile.card.name, item.edition.title, *(s.name for s in item.shots)]
    }
    for uid, rev, stamp, kind, raw in con.execute(
        """
        SELECT id,rev,updated,kind,body FROM entries WHERE
        (kind='detail' AND trim(json_extract(body,'$.sku')) IN (?,''))
        OR kind='copy' OR (kind='launch_version' AND json_extract(body,'$.storage')=?)
        OR (kind='launch_candidate' AND json_extract(body,'$.storage')=?)
        ORDER BY updated DESC,rowid DESC""",
        (sku, item.storage_id, item.storage_id),
    ):
        value = json.loads(raw)
        header = {"id": uid, "revision": rev, "updated": stamp}
        if kind == "detail":
            pages.append(_attachment(header, value["name"], value["sku"]))
        elif kind == "copy":
            if catalog_index._normal(value["brief"]["name"]) in names:
                copies.append(_attachment(header, value["listing"]["title"]))
        elif kind == BACKUP:
            versions.append(_attachment(header, value["name"], sku))
        elif kind == "launch_candidate" and not value.get("reviewed"):
            pending.append(Attachment(**header, name=value["label"], sku=sku, run=value.get("run")))
    return pages, copies, versions, pending


def product(desk, plan, unit):
    with desk.session() as con:
        con.execute("BEGIN")
        view = View(desk, con, plan)
        info = view.one(unit)
        pages, copies, versions, pending = sources(desk, con, info)
        shots = catalog_refs.resolve(desk, con, [s.ref for s in info.shots], soft=True)
        choices = [
            Choice(shot=v[0], available=catalog_refs.intact(desk, v[1]), layers=art.available_roles(v))
            for v in shots
            if v
        ]
        return LaunchProduct(
            plan=view.plan,
            row=info.row,
            profile=info.profile,
            edition=info.edition,
            choices=choices,
            pages=pages,
            copies=copies,
            versions=versions,
            baseline=info.baseline,
            pending=pending,
        )


def snapshot(desk, plan, unit, kind, uid, revision):
    with desk.session() as con:
        con.execute("BEGIN")
        item = View(desk, con, plan).one(unit)
        pages, copies, versions, _ = sources(desk, con, item)
        name, valid = {"page": ("detail", pages), "copy": ("copy", copies), "version": (BACKUP, versions)}[
            kind
        ]
        if not any(a.id == uid and a.revision == revision for a in valid):
            raise stale()
        data = desk.get(name, uid, con)["data"]
        if kind == "page":
            return Snapshot(page={**data, "sku": item.row.sku})
        if kind == "copy":
            return Snapshot(listing=data["listing"])
        return Snapshot(edition=data["edition"])


def validate(view, item, draft: StoreEdition, *, force=False):
    allowed = {s.key for s in view.plan.scheme.slots}
    if not set(draft.images).issubset(allowed):
        raise AppError(422, "INVALID_SLOT", "当前方案里没有这个图位，请刷新")
    desk = view.desk
    listings.allowed_words([draft.title, draft.selling, draft.price])
    if draft.listing:
        listings.allowed_words(listings.fields(draft.listing))
    if draft.page:
        check_page(desk, draft.page, item.row.sku, view.plan.scheme, force)
    permitted = {p.key for p in item.profile.card.photos}
    permitted.update(a.media for a in item.edition.images.values() if a.media)
    for a in draft.images.values():
        if a.media and a.media not in permitted:
            allowed_media = view.con.execute(
                """SELECT 1 FROM entries WHERE kind='launch_candidate'
              AND json_extract(body,'$.storage')=? AND json_extract(body,'$.key')=?
              AND json_extract(body,'$.reviewed')='accepted'""",
                (item.storage_id, a.media),
            ).fetchone()
            if not allowed_media:
                raise AppError(422, "SOURCE_MISMATCH", "请先将照片加入当前商品档案，试稿需要先通过")
        found = art.resolve(desk, view.con, item.row.unit, a, force=force)
        art.check_text(a, found)
        if force and (a.edits or a.mark):
            with desk.render_lock:
                art.render(desk, a, found).close()


def save_inside(view, item, draft, *, confirm_scope=False, confirm_price=False):
    now = item.row
    body = {
        "unit": now.unit,
        "sku": now.sku,
        "plan": view.plan.id,
        "target": now.target,
        "scheme_rev": view.plan.revision,
        "profile_rev": item.profile.revision,
        "edition": draft.model_dump(),
    }
    # An accepted candidate or a price edit does not confirm a changed plan,
    # a new target, or an updated profile. Only reviewing this SKU does that.
    pending = list(now.notices)
    if confirm_price and now.target and draft.price == now.target and TARGET_NOTICE in pending:
        pending.remove(TARGET_NOTICE)
    if not confirm_scope and pending:
        body["pending"] = pending
    prev = view.saved.get(item.storage_id)
    if prev and prev["data"] == body:
        return
    if prev:
        ed = prev["data"]["edition"]
        view.desk.put(
            BACKUP,
            new_id(),
            {
                "storage": item.storage_id,
                "edition": ed,
                "name": f"v{now.revision} · {ed['title']} {ed['price']}",
            },
            0,
            view.con,
        )
    view.desk.put(EDITION, item.storage_id, body, now.revision, view.con)


def remember(desk, uid, cmd, con):
    rec = desk.get(RECEIPT, uid, con)
    check_request(rec, cmd)
    return bool(rec)


def save(desk, plan, unit, body):
    require(body.confirmed)
    command = digest([plan, unit, body.model_dump()])
    pin = Pin(unit=unit, stamp=body.stamp)
    with desk.session() as con:
        con.execute("BEGIN")
        if not remember(desk, body.request_id, command, con):
            view = View(desk, con, plan)
            item = view.checked(pin)
            validate(view, item, body.edition, force=True)
    with desk.session(write=True) as con:
        if not remember(desk, body.request_id, command, con):
            view = View(desk, con, plan)
            item = view.checked(pin)
            validate(view, item, body.edition)
            save_inside(view, item, body.edition, confirm_scope=True)
            desk.put(RECEIPT, body.request_id, {"request": command}, 0, con)
    return product(desk, plan, unit)


def stage_art(desk, req):
    """Make a checked copy for a detail block or a launch reference. No filenames accepted."""
    require(req.confirmed)
    with desk.session() as con:
        con.execute("BEGIN")
        View(desk, con, req.plan).checked(Pin(unit=req.unit, stamp=req.stamp))
        found = art.resolve(desk, con, req.unit, req.art)
        raw = art.read(desk, req.art, found)
    from app.services.images import inspect_image_bytes

    info = inspect_image_bytes(raw)
    return desk.stage(raw, "商品参考." + info.ext, info.media_type)

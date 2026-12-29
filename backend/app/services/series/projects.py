"""Durable series batches. All review decisions bind to a version and to the live store stamp."""

from __future__ import annotations

import json

from pydantic import ValidationError

from app.core.errors import AppError
from app.core.timeutil import now_iso
from app.services.launch import art, board
from app.services.launch.types import Pin, PlanRead

from . import inspection, production, retouch
from .schema import (
    Design,
    Line,
    Note,
    Preset,
    Project,
    Region,
    StoredPreset,
    Style,
    Summary,
    Take,
)

PROJECT = "series_project"
TAKE = "series_take"
PRESET = "series_preset"


def conflict(text):
    return AppError(409, "SERIES_CONFLICT", text)


def save_preset(desk, req):
    board.require(req.confirmed)
    data = req.model_dump(include=set(Preset.model_fields))
    with desk.session(write=True) as con:
        existing = desk.get(PRESET, req.request_id, con)
        if existing and existing["data"] != data:
            raise board.stale()
        record = existing or desk.put(PRESET, req.request_id, data, 0, con)
        return StoredPreset(id=record["id"], updated=record["updated"], **data)


def library(desk):
    return [StoredPreset(id=r["id"], updated=r["updated"], **r["data"]) for r in desk.recent(PRESET, -1)]


def preflight(desk, design):
    with desk.session() as con:
        con.execute("BEGIN")
        return production.outline(board.View(desk, con, design.plan), design)


def _record(desk, uid, con):
    r = desk.get(PROJECT, uid, con)
    if not r:
        raise board.missing()
    return r


def _line(data, unit):
    found = next((l for l in data["lines"] if l["unit"] == unit), None)
    if not found:
        raise board.missing()
    return found


def snapshot_id(uid, unit, version):
    return board.key("series-take", uid, unit, str(version))


def take(desk, uid, unit, version, con=None):
    snap = desk.get(TAKE, snapshot_id(uid, unit, version), con)
    if not snap:
        raise board.missing()
    return Take.model_validate(snap["data"])


def _summary(record):
    d = record["data"]
    lines = d["lines"]
    return Summary(
        id=record["id"],
        revision=record["revision"],
        updated=record["updated"],
        name=d["name"],
        plan=d["plan"],
        status=d["status"],
        total=len(lines),
        error=d.get("error", ""),
        made=sum(bool(l["version"]) for l in lines),
        notes=sum(not n["resolved"] for l in lines for n in l["notes"]),
        approved=sum(l["status"] == "approved" for l in lines),
    )


def history(desk, plan):
    with desk.session() as con:
        rows = con.execute(
            """SELECT id,rev,updated,body FROM entries WHERE kind=?
              AND json_extract(body,'$.plan')=? ORDER BY updated DESC,rowid DESC LIMIT 100""",
            (PROJECT, plan),
        )
        return [
            _summary({"id": uid, "revision": rev, "updated": ts, "data": json.loads(body)})
            for uid, rev, ts, body in rows
        ]


def detail(desk, uid):
    with desk.session() as con:
        con.execute("BEGIN")
        r = _record(desk, uid, con)
        data = r["data"]
        lines = [Line.model_validate(line) for line in data["lines"]]
        view = board.View(desk, con, data["plan"])
        for line in lines:
            now = view.build(line.unit)
            line.stale = not now or now.row.stamp != line.stamp
            if line.status == "ready" and line.approved_version and line.version > line.approved_version:
                approved = take(desk, uid, line.unit, line.approved_version, con)
                old = {(f.key, f.format): f.digest for f in approved.frames}
                for f in line.frames:
                    f.revised = old.get((f.key, f.format)) != f.digest
        inspection.mark_shared(lines)
        return Project(
            **_summary(r).model_dump(),
            lines=lines,
            ticket=data.get("ticket") if data["status"] == "running" else None,
            config=data["config"],
            style=data["design"]["style"],
        )


def create(desk, req):
    board.require(req.confirmed)
    uid = req.request_id
    token = board.digest(req.model_dump())
    design = Design.model_validate(req.model_dump(include=set(Design.model_fields)))
    with desk.session(write=True) as con:
        r = desk.get(PROJECT, uid, con)
        if r:
            if r["data"]["request"] != token:
                raise board.stale()
        else:
            view = board.View(desk, con, design.plan)
            review = production.outline(view, design)
            if req.proof != review.proof:
                raise board.stale()
            lines = [Line(**l.model_dump()) for l in review.lines]
            data = {
                "plan": req.plan,
                "config": view.plan.model_dump(),
                "design": design.model_dump(),
                "request": token,
                "status": "open",
                "name": req.name,
                "lines": [l.model_dump() for l in lines],
            }
            desk.put(PROJECT, uid, data, 0, con)
    return detail(desk, uid)


def _pin(line):
    return Pin(unit=line["unit"], stamp=line["stamp"])


def _receipt(desk, con, req, token):
    desk.put(board.RECEIPT, req.request_id, {"request": token}, 0, con)


def _token(method, uid, req):
    board.require(req.confirmed)
    return board.digest(["series", method, uid, req.model_dump()])


def _check(desk, con, uid, req, token, *, stop=False):
    if board.remember(desk, req.request_id, token, con):
        return None
    r = _record(desk, uid, con)
    if stop:
        if r["data"]["status"] != "running":
            raise conflict("当前制作已结束")
    else:
        if r["revision"] != req.revision:
            raise board.stale()
        if r["data"]["status"] == "running":
            raise conflict("请等待制作完成或先暂停")
    return r


def _write(desk, con, r, req, token):
    desk.put(PROJECT, r["id"], r["data"], r["revision"], con)
    _receipt(desk, con, req, token)


def _picked(d, units):
    if len(set(units)) != len(units):
        raise conflict("不能重复选择同一件商品")
    return [_line(d, k) for k in units]


def start(desk, uid, req):
    token = _token("start", uid, req)
    with desk.session(write=True) as con:
        r = _check(desk, con, uid, req, token)
        if not r:
            return False
        d = r["data"]
        todo = _picked(d, req.units)
        if len(todo) > 1 and not any(l["version"] for l in d["lines"]):
            raise conflict("请先试做一件，核对后再制作其余商品")
        view = board.View(desk, con, d["plan"])
        for l in todo:
            if l["status"] not in ("waiting", "failed"):
                raise conflict("这份试稿已制作，请勿重复提交")
            view.checked(_pin(l))
        d.update(status="running", ticket=req.request_id, queue=req.units.copy(), error="")
        _write(desk, con, r, req, token)
    return True


def stop(desk, uid, req):
    token = _token("stop", uid, req)
    with desk.session(write=True) as con:
        # Only stop the active ticket seen by the client, even as individual items finish.
        if board.remember(desk, req.request_id, token, con):
            return
        r = _record(desk, uid, con)
        if r["data"]["status"] != "running" or req.ticket != r["data"]["ticket"]:
            raise conflict("本次制作已结束，请刷新查看")
        r["data"].update(status="stopped", queue=[], ticket=None)
        _write(desk, con, r, req, token)


def _snap(desk, plan, item, edition, assets, changed, reason, before=None):
    frames = inspection.frames(desk, plan, item, edition, assets)
    if not frames:
        raise AppError(422, "SERIES_EMPTY", "没有可制作或检查的内容，请补充照片和商品资料")
    affected = []
    if before:
        prior = {(f.key, f.format): f.digest for f in before.frames}
        for f in frames:
            if prior.get((f.key, f.format)) != f.digest:
                affected.append(f"{f.label} {f.width}×{f.height}" if f.width else f.label)
                if f.key not in changed:
                    raise conflict("此操作会影响未选择的稿件，请在方案中核对")
        if not affected:
            raise retouch.invalid()
    return Take(
        version=before.version + 1 if before else 1,
        edition=edition,
        assets=assets,
        frames=frames,
        changed=changed,
        reason=reason,
        created=now_iso(),
        affected=affected,
    )


def _persist(desk, con, r, line, t):
    uid = snapshot_id(r["id"], line["unit"], t.version)
    desk.put(TAKE, uid, t.model_dump(), 0, con)
    affected = t.affected
    if baseline := line.get("approved_version"):
        approved = take(desk, r["id"], line["unit"], baseline, con)
        known = {(f.key, f.format): f.digest for f in approved.frames}
        affected = [
            (f"{f.label} {f.width}×{f.height}" if f.width else f.label)
            for f in t.frames
            if known.get((f.key, f.format)) != f.digest
        ]
    # Preserve manual OCR findings for files whose pixels did not change.
    old = {(f["key"], f["format"], f["digest"]): f for f in line.get("frames", [])}
    frames = []
    for f in t.frames:
        body = f.model_dump()
        if prior := old.get((f.key, f.format, f.digest)):
            for warning in prior.get("flags", []):
                if warning["level"] == "manual" and warning not in body["flags"]:
                    body["flags"].append(warning)
        frames.append(body)
    line.update(
        status="ready",
        version=t.version,
        frames=frames,
        error="",
        reason=t.reason,
        affected=affected,
    )
    r["data"]["status"] = "open"


def _fail(exc):
    if isinstance(exc, AppError):
        return exc.message
    if isinstance(exc, ValidationError):
        return "检查商品资料、文字长度与重复图片，修正后再试"
    return "本机制作未完成，请检查图片与可用空间后重试"


def produce(desk, uid, ticket):
    """Only one SKU is staged at a time. CAS at both sides of rendering; never replay on startup."""
    while True:
        result = None
        try:
            with desk.session() as con:
                con.execute("BEGIN")
                d = _record(desk, uid, con)["data"]
                if d["status"] != "running" or d["ticket"] != ticket:
                    return
                unit = d["queue"][0]
                l = _line(d, unit)
                view = board.View(desk, con, d["plan"])
                item = view.checked(_pin(l), force=True)
            with desk.render_lock:
                args = production.initial(
                    desk, view.plan, item, Line.model_validate(l), Design.model_validate(d["design"])
                )
                result = _snap(desk, view.plan, item, *args, "首次制作" if args[-1] else "沿用原稿")
        except Exception as exc:
            error = _fail(exc)
        with desk.session(write=True) as con:
            r = _record(desk, uid, con)
            d = r["data"]
            if d["status"] != "running" or d["ticket"] != ticket:
                return
            unit = d["queue"].pop(0)
            line = _line(d, unit)
            if result:
                try:
                    board.View(desk, con, d["plan"]).checked(_pin(line))
                    _persist(desk, con, r, line, result)
                except AppError as exc:
                    error = _fail(exc)
                    result = None
            if not result:
                line.update(status="failed", error=error)
            d["status"] = "running" if d["queue"] else "open"
            if not d["queue"]:
                d["ticket"] = None
            desk.put(PROJECT, uid, d, r["revision"], con)
            if not d["queue"]:
                return


def find_frame(line, req):
    if req.version != line["version"]:
        raise board.stale()
    for f in line["frames"]:
        if req.key == f["key"] and req.format == f["format"]:
            return f
    raise board.missing()


def rendered_bytes(desk, uid, unit, version, digest):
    """Resolve the exact output by take, not an arbitrary media key or file path."""
    with desk.session() as con:
        con.execute("BEGIN")
        plan = PlanRead.model_validate(_record(desk, uid, con)["data"]["config"])
        old = take(desk, uid, unit, version, con)
        frame = next((f for f in old.frames if f.digest == digest and f.width), None)
        if not frame:
            raise board.missing()
    with desk.render_lock:
        raw = inspection.output(desk, plan, unit, old.edition, frame.key, frame.format)
        if inspection.checksum(raw) != digest:
            raise board.stale()
        for magic, mime in (
            (b"\x89PNG", "image/png"),
            (b"\xff\xd8\xff", "image/jpeg"),
            (b"RIFF", "image/webp"),
        ):
            if raw.startswith(magic):
                return raw, mime
    raise board.missing()


def view_frame(desk, uid, req):
    with desk.session() as con:
        con.execute("BEGIN")
        data = _record(desk, uid, con)["data"]
        old = take(desk, uid, req.unit, req.version, con)
        plan = PlanRead.model_validate(data["config"])
        target = next((f for f in old.frames if f.key == req.key and f.format == req.format), None)
        if not target:
            raise board.missing()
    with desk.render_lock:
        return inspection.preview(desk, plan, req.unit, old, target)


def inspect_words(desk, uid, req):
    token = _token("ocr", uid, req)
    with desk.session() as con:
        con.execute("BEGIN")
        r = _check(desk, con, uid, req, token)
        if not r:
            return
        line = _line(r["data"], req.unit)
        find_frame(line, req)
        plan = PlanRead.model_validate(r["data"]["config"])
        board.View(desk, con, plan.id).checked(_pin(line))
        t = take(desk, uid, req.unit, req.version, con)
        f = next(x for x in t.frames if x.key == req.key and x.format == req.format)
    if f.key == "@copy":
        raise conflict("上架文案可直接核对")
    with desk.render_lock:
        result = inspection.preview(desk, plan, req.unit, t, f, ocr=True)
    with desk.session(write=True) as con:
        r = _check(desk, con, uid, req, token)
        if not r:
            return
        line = _line(r["data"], req.unit)
        board.View(desk, con, plan.id).checked(_pin(line))
        flags = [flag.model_dump() for flag in result.flags]
        if f.flags == result.flags:
            flags.append(
                {"level": "manual", "message": "已本机识字，请对照实物复核小字和标签", "box": None}
            )
        find_frame(line, req)["flags"] = flags
        _write(desk, con, r, req, token)


def note_for(line, uid):
    n = next((n for n in line["notes"] if n["id"] == uid), None)
    if not n or n["resolved"]:
        raise conflict("这条批注已处理或不存在")
    return n


def annotate(desk, uid, req, resolve=False):
    token = _token("resolve" if resolve else "comment", uid, req)
    with desk.session(write=True) as con:
        r = _check(desk, con, uid, req, token)
        if not r:
            return
        line = _line(r["data"], req.unit)
        board.View(desk, con, r["data"]["plan"]).checked(_pin(line))
        if resolve:
            note_for(line, req.note)["resolved"] = True
        else:
            find_frame(line, req)
            if len(line["notes"]) >= 100:
                raise conflict("这款商品已有 100 条批注，请另建一次审稿")
            saved = Note(
                **req.model_dump(include=set(Region.model_fields)), id=req.request_id, created=now_iso()
            )
            line["notes"].append(saved.model_dump())
            if line["status"] == "approved":
                line["status"] = "ready"
            r["data"]["status"] = "open"
        _write(desk, con, r, req, token)


def change(desk, uid, req):
    token = _token("change", uid, req)
    with desk.session() as con:
        con.execute("BEGIN")
        r = _check(desk, con, uid, req, token)
        if not r:
            return
        data = r["data"]
        line = _line(data, req.unit)
        if line["version"] != req.version:
            raise board.stale()
        if req.note:
            n = note_for(line, req.note)
            if (
                n["version"] != req.version
                or n["key"] != req.key
                or (req.note_format and req.note_format != n["format"])
                or (not req.note_format and sum(f["key"] == req.key for f in line["frames"]) > 1)
            ):
                raise conflict("这是其他稿件或旧版本上的批注，请先对照当前成片")
        view = board.View(desk, con, data["plan"])
        item = view.checked(_pin(line), force=True)
        t = take(desk, uid, req.unit, req.version, con)
        prior = take(desk, uid, req.unit, req.restore, con) if req.restore else None
        if prior and prior.version >= t.version:
            raise board.stale()
    try:
        with desk.render_lock:
            args = retouch.apply(
                desk, view.plan, item, t, req, Style.model_validate(data["design"]["style"]), prior
            )
            reason = f"恢复第 {req.restore} 版的选中项" if prior else req.instruction.strip() or "手动调整"
            candidate = _snap(desk, view.plan, item, *args, reason, t)
    except ValidationError:
        raise retouch.invalid("请检查文字长度、照片重复与详情模块") from None
    with desk.session(write=True) as con:
        r = _check(desk, con, uid, req, token)
        if not r:
            return
        line = _line(r["data"], req.unit)
        board.View(desk, con, view.plan.id).checked(_pin(line))
        _persist(desk, con, r, line, candidate)
        # No automatic note resolution. The user must check the actual revision.
        _write(desk, con, r, req, token)


def _allow(desk, con, uid, item, t):
    for k, asset in t.assets.items():
        if k.startswith("@"):
            media = (
                next((b.photo for b in t.edition.page.visible() if "@" + b.kind == k), None)
                if t.edition.page
                else None
            )
        else:
            media = t.edition.images[k].media
        if not media:
            continue
        key = board.key("series", item.storage_id, k, media)
        if not desk.get("series_asset", key, con):
            desk.put("series_asset", key, asset.model_dump(), 0, con)
        if not k.startswith("@") and not desk.get("launch_candidate", key, con):
            desk.put(
                "launch_candidate",
                key,
                {
                    "key": media,
                    "storage": item.storage_id,
                    "reviewed": "accepted",
                    "label": "系列制作",
                    "series": uid,
                },
                0,
                con,
            )


def approve(desk, uid, req):
    token = _token("approve", uid, req)
    with desk.session(write=True) as con:
        r = _check(desk, con, uid, req, token)
        if not r:
            return
        data = r["data"]
        view = board.View(desk, con, data["plan"])
        reviewed = _picked(data, req.units)
        for line in reviewed:
            if line["status"] != "ready":
                raise conflict("只能确认已制作且待复审的稿件")
            if any(not n["resolved"] for n in line["notes"]):
                raise conflict("还有未处理的批注，请先核对")
            item = view.checked(_pin(line), force=True)
            t = take(desk, uid, line["unit"], line["version"], con)
            if any(w.level == "error" for f in t.frames for w in f.flags):
                raise conflict("请先修正成片中的确定错误，再通过复审")
            _allow(desk, con, uid, item, t)
            board.validate(view, item, t.edition)
            if t.edition.page:
                board.check_page(desk, t.edition.page, line["sku"], view.plan.scheme, True)
            for picture in t.edition.images.values():
                art.resolve(desk, con, line["unit"], picture, force=True)
            board.save_inside(view, item, t.edition)
        refreshed = board.View(desk, con, data["plan"])
        for line in reviewed:
            row = refreshed.one(line["unit"]).row
            line.update(stamp=row.stamp, status="approved", approved_version=line["version"])
        data["status"] = "complete" if all(l["status"] == "approved" for l in data["lines"]) else "open"
        _write(desk, con, r, req, token)

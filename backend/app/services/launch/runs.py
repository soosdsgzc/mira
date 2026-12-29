"""Plan only vacant image slots. Explicit quotes feed the existing durable batch queue."""

from __future__ import annotations

from typing import Literal

from pydantic import Field, model_validator
from sqlalchemy import select

from app.core.errors import AppError
from app.core.timeutil import new_id
from app.models.entities import BatchItem, BatchJob, Version
from app.services import batch, catalog_refs, detail_pages, stories
from app.services.images import inspect_image_bytes
from app.services.workdesk import Draft, DraftRow, RecordKey, Shot, SourceKey, Strict

from . import art, board, intent, scope_text
from .types import Approve, Art, Key, PhotoKind, Pin, Scope, StoreEdition

RUN = "launch_run"
CANDIDATE = "launch_candidate"
CLAIM = "launch_claim"
PREVIOUS_STYLE = "launch_style"
DESCRIPTIONS = {
    "pearl": "珍珠柔光",
    "stone": "暖阳石台",
    "ice": "冰川水面",
    "rouge": "暖调酒红",
    "white": "纯净白底",
    "original": "保留原景",
}
ACTIVE = {"queued", "running"}
RUNNABLE = {"planned", "failed", "rejected"}
SCENES = {
    "white": "纯净白底，自然接触阴影",
    "scene": "自然光的摄影棚场景，干净背景",
    "detail": "商品细节近景，柔和光线",
    "hero": "电商主图，正面居中，简洁布景",
    "selling": "突出主体，为卖点留出空间",
    "spec": "正面棚拍，留出规格区",
    "custom": "商品展示，层次清晰的自然光",
}
Action = Literal["local", "ai"]
Flow = Literal[
    "planned", "blocked", "queued", "running", "review", "accepted", "failed", "rejected", "cancelled"
]


class Inquiry(Scope):
    text: str = Field(default="", max_length=400)
    slots: list[Key] = Field(default_factory=list, max_length=12)
    background: intent.Backdrop | None = None
    intent_id: RecordKey | None = None
    method: Action = "local"


class Create(Inquiry):
    request_id: RecordKey


class Outline(Strict):
    units: dict[RecordKey, list[Key]]
    background: intent.Backdrop
    limit: int | None = None
    per_unit: bool = False
    origin: str
    protected: list[Key]
    suggested: list[Key]


class RunLine(Strict):
    id: RecordKey
    unit: RecordKey
    sku: str
    name: str
    slot: Key
    label: str
    kind: PhotoKind
    scene: str
    status: Flow
    source: SourceKey | None = None
    reuse: Art | None = None
    job: RecordKey | None = None
    candidate: SourceKey | None = None
    error: str = ""
    cost: float = 0
    trial: bool = False


class RunSummary(Strict):
    id: RecordKey
    plan: RecordKey
    revision: int
    updated: str
    name: str
    method: Action
    mode: str
    total: int
    waiting: int
    running: int
    passed: int
    failed: int
    cancelled: bool


class Work(RunSummary):
    text: str
    note: str
    background: intent.Backdrop
    lines: list[RunLine]
    stale: bool


class Select(Strict):
    revision: int = Field(ge=1)
    ids: list[RecordKey] = Field(min_length=1, max_length=30)
    trial: bool
    note: str = Field(default="", max_length=180)

    @model_validator(mode="after")
    def distinct(self):
        if self.trial and len(self.ids) != 1:
            raise ValueError("一次只试一张")
        if len(self.ids) != len(set(self.ids)):
            raise ValueError("请选择不同任务")
        return self


class RunQuote(Strict):
    digest: SourceKey
    mode: str
    estimate: float
    model: str
    count: int
    trial: bool
    prompts: list[str]


class Start(Select, Approve):
    digest: SourceKey
    allow_cloud: bool = False


class RunDecision(Approve):
    revision: int = Field(ge=1)
    line: RecordKey
    accept: bool


def _record(desk, uid, con=None):
    r = desk.get(RUN, uid, con)
    if not r:
        raise board.missing()
    return r


def summary(r):
    d = r["data"]
    states = [x["status"] for x in d["lines"]]
    return RunSummary(
        id=r["id"],
        plan=d["plan"],
        revision=r["revision"],
        updated=r["updated"],
        name=d["name"],
        method=d["method"],
        mode=d["mode"],
        total=len(states),
        waiting=states.count("review"),
        running=sum(s in ACTIVE for s in states),
        passed=states.count("accepted"),
        failed=sum(s in {"failed", "blocked", "rejected"} for s in states),
        cancelled=d.get("cancelled", False),
    )


def history(desk, plan):
    return [summary(r) for r in desk.recent(RUN, -1) if r["data"]["plan"] == plan][:80]


def _fresh(view, data):
    if view.plan.revision != data["scheme_rev"]:
        raise board.stale()
    if data.get("cancelled"):
        raise board.stale()
    for uid, stamp in data["pins"].items():
        if any(
            line["unit"] == uid and line["status"] not in ("accepted", "blocked", "cancelled")
            for line in data["lines"]
        ):
            view.checked(Pin(unit=uid, stamp=stamp))


def detail(desk, uid):
    with desk.session() as con:
        con.execute("BEGIN")
        r = _record(desk, uid, con)
        d = r["data"]
        stale = False
        if not d.get("cancelled"):
            try:
                _fresh(board.View(desk, con, d["plan"]), d)
            except AppError:
                stale = True
        return Work(
            **summary(r).model_dump(),
            text=d["text"],
            note=d.get("note", ""),
            background=d["background"],
            lines=d["lines"],
            stale=stale,
        )


def _matches(shot, slot):
    label = shot.shot.strip().lower()
    return label == slot.label.strip().lower() or (
        slot.kind != "custom" and any(text in label for text in intent.ROLES[slot.kind].split("|"))
    )


def _selection(desk, req, plan):
    if req.intent_id:
        parsed = intent.result(desk, req.intent_id)
        if parsed.status != "succeeded" or parsed.text != req.text:
            raise board.stale()
        advice = parsed.suggestion
    else:
        advice = intent.local(req.text)
    if not set(req.slots).issubset(s.key for s in plan.slots):
        raise board.stale()
    if len(set(req.slots)) != len(req.slots):
        raise board.stale()
    protected = intent.protected(req.text)
    if req.slots:
        chosen = {s.key for s in plan.slots if s.key in req.slots and s.kind not in protected}
    else:
        # A model cannot add the main picture when the user's text did not request it.
        manual = intent.local(req.text)
        chosen = {
            s.key
            for s in plan.slots
            if s.kind not in protected
            and (
                not advice.kinds
                or s.kind in advice.kinds
                or (advice.kinds == ["custom"] and "副图" in req.text and s.kind != "hero")
            )
            and (s.kind != "hero" or "hero" in manual.kinds)
        }
    if req.background:
        return chosen, req.background, "手动选择"
    if explicit := intent.backdrop(req.text):
        return chosen, explicit, "本次指令"
    if intent.like_last(req.text):
        if style := desk.get(PREVIOUS_STYLE, req.plan):
            return chosen, style["data"]["background"], "本方案上次通过稿"
        if req.intent_id:
            return chosen, advice.background, "暂无通过记录，按模型建议"
        return chosen, intent.local(plan.style).background, "暂无通过记录，按方案"
    if req.intent_id:
        return chosen, advice.background, "模型建议"
    default = intent.backdrop(plan.style)
    return chosen, default or "pearl", "店铺方案" if default else "默认底色"


def _reference(desk, con, item):
    for photo in item.profile.card.photos:
        if art.medium(desk, photo.key, True):
            return photo.key
    picture = item.edition.images.get("main")
    if not picture:
        return None
    found = art.resolve(desk, con, item.row.unit, picture, force=True)
    if not found:
        return picture.media
    # Use the actual approved frame, never a full contact sheet behind a crop.
    raw = art.read(desk, picture, found)
    info = inspect_image_bytes(raw)
    return desk.stage(raw, "通过稿参考." + info.ext, info.media_type).key


def _outline(desk, view, req):
    slots, background, origin = _selection(desk, req, view.plan.scheme)
    rows = [view.checked(pin).row for pin in req.picks]
    included, limit, per_unit = scope_text.within(req.text, rows)
    protected = intent.protected(req.text)
    units = {}
    left = limit
    for row in rows:
        if row.unit not in included:
            continue
        keys = [v.key for v in row.cells if v.key in slots and v.state == "missing"]
        if left is not None:
            keys = keys[:left]
            if not per_unit:
                left -= len(keys)
        if keys:
            units[row.unit] = keys
    return Outline(
        units=units,
        background=background,
        limit=limit,
        per_unit=per_unit,
        origin=origin,
        protected=[s.key for s in view.plan.scheme.slots if s.kind in protected],
        suggested=[s.key for s in view.plan.scheme.slots if s.key in slots],
    )


def outline(desk, req):
    with desk.session() as con:
        con.execute("BEGIN")
        return _outline(desk, board.View(desk, con, req.plan), req)


def create(desk, req):
    fingerprint = board.digest(req.model_dump())
    if r := desk.get(RUN, req.request_id):
        board.check_request(r, fingerprint)
        return detail(desk, r["id"])
    lines = []
    with desk.session() as con:
        con.execute("BEGIN")
        view = board.View(desk, con, req.plan)
        schema = view.plan.scheme
        summary = _outline(desk, view, req)
        for pin in req.picks:
            if pin.unit not in summary.units:
                continue
            item = view.checked(pin)
            used = {a.digest() for a in item.edition.images.values()}
            source = None
            for slot in schema.slots:
                if slot.key not in summary.units[pin.unit]:
                    continue
                chosen = next(
                    (
                        s
                        for s in item.shots
                        if s.ref.sha256 not in used
                        and _matches(s, slot)
                        and catalog_refs.intact(
                            desk, view.index.units[s.unit].assets[(s.ref.selection_id, s.ref.candidate_id)]
                        )
                    ),
                    None,
                )
                if chosen:
                    used.add(chosen.ref.sha256)
                if not source:
                    source = _reference(desk, con, item)
                status = "review" if chosen else "planned" if source else "blocked"
                line = RunLine(
                    id=new_id(),
                    unit=pin.unit,
                    sku=item.row.sku,
                    name=item.row.name,
                    slot=slot.key,
                    kind=slot.kind,
                    label=slot.label,
                    source=source,
                    reuse=Art(ref=chosen.ref) if chosen else None,
                    scene=slot.scene.strip() or SCENES[slot.kind],
                    status=status,
                    cost=batch._estimated_cost(desk.settings, 1)
                    if req.method == "ai" and status == "planned"
                    else 0,
                    error="请先在商品档案加入参考图，或保存一张有效主图" if status == "blocked" else "",
                )
                lines.append(line.model_dump())
    if not lines:
        raise AppError(422, "NO_VACANCIES", "所选商品没有匹配的缺图。已定稿、已占用或需复核的位置不会自动替换")
    if len(lines) > 90:
        raise AppError(422, "LAUNCH_LIMIT", "本次超过 90 个图位，请按类型或商品分批")
    mode = desk.settings.model_mode if req.method == "ai" else "local"
    body = {
        "request": fingerprint,
        "plan": req.plan,
        "pins": {p.unit: p.stamp for p in req.picks},
        "name": schema.name + " · " + lines[0]["sku"] + (" 等" if len(lines) > 1 else ""),
        "scheme_rev": view.plan.revision,
        "method": req.method,
        "mode": mode,
        "text": req.text,
        "background": summary.background,
        "lines": lines,
    }
    with desk.session(write=True) as con:
        r = desk.get(RUN, req.request_id, con)
        board.check_request(r, fingerprint)
        if not r:
            _fresh(board.View(desk, con, req.plan), body)
            desk.put(RUN, req.request_id, body, 0, con)
    return detail(desk, req.request_id)


def _build(desk, db, view, data, line, note):
    item = view.one(line.unit)
    if line.slot in item.edition.images or not line.source or not art.medium(desk, line.source, True):
        raise board.stale()
    spec = view.plan.scheme.sizes.targets[0]
    ratio = min(
        ("1:1", "3:4", "9:16", "16:9"),
        key=lambda r: abs(int(r.split(":")[0]) / int(r.split(":")[1]) - spec.width / spec.height),
    )
    source = desk.media(line.source)
    ext = {"image/png": "png", "image/jpeg": "jpg", "image/webp": "webp"}[source.mime]
    if len(line.sku) > 64:
        raise AppError(422, "BAD_SKU", "请使用最多 64 字的 SKU 制作套图")
    row = DraftRow(
        key=source.key,
        name="参考." + ext,
        sku_id=line.sku,
        product_name=item.edition.title,
        selling_point="",
        price="",
    )
    background = "white" if line.kind == "white" else data["background"]
    scene = line.scene
    if data["method"] == "ai":
        scene += "。场景底色采用" + DESCRIPTIONS[background]
    shot = Shot(
        key=line.slot,
        name=line.label,
        kind=line.kind,
        role="front",
        method=data["method"],
        background=background,
        caption="none",
        scene=scene,
        channels=[ratio],
    )
    brief = note.strip() or view.plan.scheme.style.strip()
    draft = Draft(
        name=("上新 · " + line.sku + " · " + line.label)[:120],
        rows=[row],
        recipe={},
        styles=[],
        suite="",
        inherit_ink=False,
        brief=brief,
        story_active=True,
        story=[shot],
    )
    action = stories.Selection(revision=1, intent="trial", shot=line.slot, reuse=False)
    return stories.compose(
        desk, db, line.id, action, draft, frame_fallback=line.kind == "scene" and shot.method == "local"
    ), stories._selection(action)


def _claim_id(data, line):
    return catalog_refs.key("launch_work", data["plan"], line["unit"], line["slot"])


def _estimate(desk, db, uid, r, body, con):
    d = r["data"]
    if r["revision"] != body.revision or d.get("cancelled"):
        raise board.stale()
    if any(a["status"] in ACTIVE for a in d["lines"]):
        raise AppError(409, "RUN_ACTIVE", "上一轮仍有任务在处理，请先查看进度")
    if not body.trial and not any(v["trial"] and v["status"] == "accepted" for v in d["lines"]):
        raise AppError(409, "TRIAL_FIRST", "请先试做一张并确认通过，再制作其他缺图")
    view = board.View(desk, con, d["plan"])
    _fresh(view, d)
    chosen = [line for line in d["lines"] if line["id"] in body.ids]
    if len(chosen) != len(body.ids) or any(v["status"] not in RUNNABLE for v in chosen):
        raise board.stale()
    mode = desk.settings.model_mode if d["method"] == "ai" else "local"
    if mode != d["mode"]:
        raise board.stale()
    if mode == "api" and not (
        desk.settings.api_image_model and desk.settings.api_image_key and desk.settings.cost_per_image_cny > 0
    ):
        raise AppError(503, "MODEL_UNAVAILABLE", "未配置可用的生图服务或费率，请选本机制作")
    signatures = []
    prompts = []
    prepared_jobs = {}
    for line in chosen:
        claim = desk.get(CLAIM, _claim_id(d, line), con)
        if claim and claim["data"].get("active"):
            raise AppError(409, "SLOT_RESERVED", "该图位已经在另一份任务中制作，请先核对任务记录")
        prepared, action = _build(desk, db, view, d, RunLine.model_validate(line), body.note)
        prepared_jobs[line["id"]] = (prepared, action)
        signatures.append(prepared.quote.digest)
        prompts.append(prepared.quote.lines[0].scene or line["scene"])
    n = len(chosen)
    cost = batch._check_batch_budget(db, desk.settings, n) if d["method"] == "ai" else 0
    if mode == "api" and cost <= 0:
        raise AppError(409, "QUOTE_CHANGED", "费用信息已变化，请重新核对")
    model = desk.settings.api_image_model if mode == "api" else ""
    digest = board.digest([uid, r["revision"], body.ids, body.trial, body.note, mode, model, cost, signatures])
    return RunQuote(
        digest=digest, mode=mode, model=model, estimate=cost, count=n, trial=body.trial, prompts=prompts
    ), prepared_jobs


def estimate(desk, db, uid, body):
    with desk.session() as con:
        con.execute("BEGIN")
        return _estimate(desk, db, uid, _record(desk, uid, con), body, con)[0]


def _claim(desk, con, d, line, active):
    ident = _claim_id(d, line)
    current = desk.get(CLAIM, ident, con)
    if not active and (not current or current["data"]["job"] != line.get("job")):
        return
    desk.put(CLAIM, ident, {"job": line["job"], "active": active}, current["revision"] if current else 0, con)


def _receipt(desk, con, body, cmd):
    desk.put(board.RECEIPT, body.request_id, {"request": cmd}, 0, con)


def start(desk, db, uid, body):
    """Reserve every output before queueing. A retry reads the same receipts.

    A crash between the two local databases leaves an identifiable missing job.
    Only a fresh, explicitly approved quote can ever submit its replacement.
    """
    board.require(body.confirmed)
    cmd = board.digest(["start", uid, body.model_dump()])
    todo = []
    with desk.jobs:
        with desk.session(write=True) as con:
            if not board.remember(desk, body.request_id, cmd, con):
                r = _record(desk, uid, con)
                d = r["data"]
                offer, plans = _estimate(desk, db, uid, r, body, con)
                if offer.digest != body.digest:
                    raise board.stale()
                if offer.mode == "api":
                    board.require(body.allow_cloud)
                d["note"] = body.note
                d.setdefault("orders", []).append(
                    {
                        "id": body.request_id,
                        "digest": body.digest,
                        "estimate": offer.estimate,
                        "trial": body.trial,
                        "model": offer.model,
                        "ids": body.ids,
                    }
                )
                for line in d["lines"]:
                    if line["id"] not in plans:
                        continue
                    proposal, action = plans[line["id"]]
                    jid = new_id()
                    line.update(
                        job=jid,
                        trial=body.trial,
                        reuse=None,
                        status="queued",
                        error="",
                        candidate=None,
                        cost=proposal.quote.estimate,
                    )
                    _claim(desk, con, d, line, True)
                    todo.append((line["id"], jid, action, proposal))
                desk.put(RUN, uid, d, r["revision"], con)
                _receipt(desk, con, body, cmd)
        for lid, jid, action, proposal in todo:
            try:
                stories._create(desk, db, lid, jid, action, proposal)
            except (AppError, OSError, ValueError):
                # sync handles a missing row without replaying any generation.
                continue
        return sync(desk, db, uid)


def _render_notice(db, jid):
    with db.session() as sess:
        meta = sess.scalar(
            select(Version.meta)
            .join(BatchItem, BatchItem.version_id == Version.id)
            .where(BatchItem.job_id == jid)
        )
    if (meta or {}).get("photo_inset"):
        return "参考图背景复杂，本机没有替换背景。已将完整照片排入场景，请对照原图确认是否采用。"
    if (meta or {}).get("kept_original"):
        return "参考图背景复杂，本机没有替换背景。请对照原图检查，必要时换一张参考图再做。"
    return ""


def _poll(desk, db, line):
    jid = line["job"]
    with db.session() as sess:
        row = sess.get(BatchJob, jid)
        if not row or (row.config or {}).get("story", {}).get("draft_id") != line["id"]:
            return {"status": "failed", "error": "上一次提交中断，请查看队列后手动重试"}
    if not desk.settings.scheduler_enabled:
        batch.advance_batch_jobs(db, desk.settings, jid)
    job = batch.get_job(db, jid)
    if job.status == "succeeded":
        try:
            result = detail_pages.product(desk, db, detail_pages.ChooseProduct(job=jid, sku=line["sku"]))
            return {"status": "review", "candidate": result.photos[0].key, "error": _render_notice(db, jid)}
        except (AppError, ValueError, OSError, IndexError):
            return {"status": "failed", "error": "成片读取失败，请先到批次检查文件"}
    if job.status in ("failed", "canceled", "partially_succeeded"):
        return {"status": "failed", "error": "该张已停止或制作失败，请核对用量后再试"}
    return {"status": "running", "error": "批次已暂停，请到队列继续" if job.status == "paused" else ""}


def sync(desk, db, uid):
    with desk.jobs:
        original = _record(desk, uid)
        # Collect rendered media outside the workdesk write transaction.
        updates = {x["job"]: _poll(desk, db, x) for x in original["data"]["lines"] if x["status"] in ACTIVE}
        if updates:
            with desk.session(write=True) as con:
                r = _record(desk, uid, con)
                d = r["data"]
                changed = False
                for line in d["lines"]:
                    delta = updates.get(line["job"])
                    if not delta or line["status"] not in ACTIVE:
                        continue
                    if all(line[k] == v for k, v in delta.items()):
                        continue
                    line.update(delta)
                    changed = True
                    if line["status"] == "review":
                        desk.put(
                            CANDIDATE,
                            line["job"],
                            {
                                "storage": board.record_id(d["plan"], line["unit"]),
                                "run": uid,
                                "key": line["candidate"],
                                "label": line["label"],
                                "reviewed": "",
                            },
                            0,
                            con,
                        )
                    elif line["status"] == "failed":
                        _claim(desk, con, d, line, False)
                if changed:
                    desk.put(RUN, uid, d, r["revision"], con)
    return detail(desk, uid)


def _mark(desk, con, line, status):
    if line["job"] and line["candidate"]:
        current = desk.get(CANDIDATE, line["job"], con)
        if not current or current["data"]["key"] != line["candidate"] or current["data"]["reviewed"]:
            raise board.stale()
        desk.put(CANDIDATE, line["job"], {**current["data"], "reviewed": status}, current["revision"], con)


def _accept(desk, con, d, line):
    view = board.View(desk, con, d["plan"])
    _fresh(view, d)
    item = view.one(line["unit"])
    if line["slot"] in item.edition.images:
        raise board.stale()
    picture = Art.model_validate(line["reuse"]) if line["reuse"] else Art(media=line["candidate"])
    if any(v.digest() == picture.digest() for v in item.edition.images.values()):
        raise AppError(409, "DUPLICATE_PICTURE", "这张图已经占用了其他图位，请更换背景或选择其他图片")
    draft = item.edition.model_dump()
    draft["images"][line["slot"]] = picture.model_dump()
    edition = StoreEdition.model_validate(draft)
    art.resolve(desk, con, item.row.unit, picture, force=True)
    board.validate(view, item, edition)
    board.save_inside(view, item, edition)
    if not line["reuse"] and line["kind"] != "white":
        prior = desk.get(PREVIOUS_STYLE, d["plan"], con)
        desk.put(
            PREVIOUS_STYLE, d["plan"], {"background": d["background"]}, prior["revision"] if prior else 0, con
        )
    d["pins"][line["unit"]] = board.View(desk, con, d["plan"]).one(line["unit"]).row.stamp


def decide(desk, uid, body):
    board.require(body.confirmed)
    cmd = board.digest(["decide", uid, body.model_dump()])
    with desk.session(write=True) as con:
        if not board.remember(desk, body.request_id, cmd, con):
            r = _record(desk, uid, con)
            d = r["data"]
            line = next((x for x in d["lines"] if x["id"] == body.line), None)
            if not line or r["revision"] != body.revision or line["status"] != "review" or d.get("cancelled"):
                raise board.stale()
            status = "accepted" if body.accept else "rejected"
            _mark(desk, con, line, status)
            if body.accept:
                _accept(desk, con, d, line)
            _claim(desk, con, d, line, False)
            line.update(status=status, error="" if body.accept else "未采用，可更换方案后重新制作")
            if not body.accept and not line["source"]:
                line.update(status="blocked", error="请在商品档案添加参考图后另建任务")
            desk.put(RUN, uid, d, r["revision"], con)
            _receipt(desk, con, body, cmd)
    return detail(desk, uid)


class Stop(Approve):
    revision: int = Field(ge=1)


def cancel(desk, db, uid, body):
    board.require(body.confirmed)
    cmd = board.digest(["cancel", uid, body.model_dump()])
    with desk.jobs, desk.session(write=True) as con:
        if not board.remember(desk, body.request_id, cmd, con):
            r = _record(desk, uid, con)
            d = r["data"]
            if r["revision"] != body.revision:
                raise board.stale()
            for line in d["lines"]:
                if line["status"] in {"accepted", "cancelled"}:
                    continue
                if line["status"] in ACTIVE:
                    try:
                        batch.cancel_job(db, desk.settings, line["job"])
                    except AppError as exc:
                        if exc.status_code != 404:
                            raise
                if line["status"] == "review":
                    _mark(desk, con, line, "cancelled")
                _claim(desk, con, d, line, False)
                line.update(status="cancelled", error="")
            d["cancelled"] = True
            desk.put(RUN, uid, d, r["revision"], con)
            _receipt(desk, con, body, cmd)
    return detail(desk, uid)

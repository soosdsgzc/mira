"""Atomic, non-destructive marketing edits over the existing local workdesk."""
from __future__ import annotations

import base64
import hashlib
import math
from pathlib import Path

from PIL import Image

from app.core.errors import AppError
from app.core.timeutil import new_id, now_iso
from app.services import campaign_ocr, templates as tpl
from app.services.campaign_ops import Plan, plan_edit, summary, visible
from app.services.campaign_render import render_image, verified_file
from app.services.campaign_types import (
    LOCALES, MAX_FRAMES, ApplyEdition, CampaignDetail, CampaignJob, CampaignSummary, Change,
    Comparison, Edition, Frame, Impact, NewCampaign, Preview, ProofItem, ProofRequest, ProofSheet, Restore, Variant,
)
from app.services.images import atomic_write_bytes
from app.services.template_models import TemplateBoard, TemplateBrand, TemplateDraft
from app.services.template_render import channel_size, encode_png, open_image, thumbnail_png
from app.services.workdesk import Workdesk


def _must(desk: Workdesk, kind: str, uid: str, con=None) -> dict:
    row = tpl._get_selection(desk, uid, con) if kind == "selection" else desk.get(kind, uid, con)
    if not row:
        raise AppError(404, "CAMPAIGN_MISSING", "找不到这份本机改图记录，请返回列表重新选择")
    return row


def _revision(row: dict, revision: int) -> None:
    if row["revision"] != revision:
        raise AppError(409, "REVISION_CONFLICT", "另一窗口已更新，旧版本不能覆盖新稿。请载入最新版后重新核对")


def _frames(row: dict) -> list[Frame]:
    return [Frame.model_validate(f) for f in row["data"]["frames"]]


def _head(row: dict) -> dict:
    data = row["data"]
    return dict(id=row["id"], name=data["name"], revision=row["revision"], updated=row["updated"],
                count=len(data["frames"]), cover=data["frames"][0]["id"], cover_sha256=data["frames"][0]["sha256"])


def shelf(desk: Workdesk) -> list[CampaignSummary]:
    with desk.session() as con:
        items = con.execute("""SELECT id,rev,updated,json_extract(body,'$.name'),
                                   json_array_length(body,'$.frames'),json_extract(body,'$.frames[0].id'),
                                   json_extract(body,'$.frames[0].sha256')
                               FROM entries WHERE kind='campaign' ORDER BY updated DESC""")
        return [CampaignSummary(id=i, revision=r, updated=u, name=n, count=c, cover=k, cover_sha256=h)
                for i, r, u, n, c, k, h in items]


def detail(desk: Workdesk, uid: str) -> CampaignDetail:
    row = _must(desk, "campaign", uid)
    return CampaignDetail(**_head(row), frames=[summary(f) for f in _frames(row)],
                          selection_id=row["data"]["selection_id"], history=row["data"]["history"])


def _current(desk: Workdesk, uid: str, frame_id: str, digest: str) -> Frame:
    row = _must(desk, "campaign", uid)
    item = next((f for f in row["data"]["frames"] if f["id"] == frame_id), None)
    if not item or digest != item["sha256"]:
        raise AppError(409, "FRAME_CHANGED", "此图已经更新，请重新载入当前版本")
    return Frame.model_validate(item)


def image_path(desk: Workdesk, uid: str, frame_id: str, digest: str) -> Path:
    return verified_file(desk, _current(desk, uid, frame_id, digest))


def recognize(desk: Workdesk, uid: str, frame_id: str, digest: str, locale: str):
    file = image_path(desk, uid, frame_id, digest)
    with Image.open(file, formats=["PNG"]) as image:
        result = campaign_ocr.recognize(image, locale)
    _current(desk, uid, frame_id, digest)
    return result


def _aspect(w: int, h: int) -> str:
    size = math.gcd(w, h)
    return f"{w//size}:{h//size}"


def _demo(desk: Workdesk, poster: bool) -> list[Frame]:
    assets = tpl.example_assets(desk).items
    frames = []
    for i, key in enumerate(["editorial", "linen", "glacier"]):
        asset = assets[i]
        board = tpl._builtin_snapshot(key).boards["1:1"]
        fields = {k: getattr(asset, k) for k in ("product_name", "price", "selling_point", "sku_id")}
        label = ("留白主图", "暖光主图", "水影主图")[i]
        f = Frame(id=new_id(), source_id=new_id(), media_key=asset.key, name=asset.product_name, sku=asset.sku_id,
                  channel="1:1", label=label, width=800, height=800, board=board, fields=fields)
        if poster:
            f.fields.update(product_name="清润一夏", selling_point="SUMMER SALE")
            f.board.items[1].size = .046
            f.board.items[1].w = .5
            image, _ = render_image(desk, f)
            media = desk.stage(encode_png(image), "活动海报.png", "image/png")
            f.media_key = media.key
            f.board = None
            f.fields = {}
            f.name, f.label = "夏日香氛", "平面海报"
            return [f]
        frames.append(f)
    return frames


def _origin(desk: Workdesk, req: NewCampaign, con=None) -> dict | None:
    if not req.source_id:
        return None
    if req.source == "catalog":
        from app.services.catalog_refs import resolve_set
        row = resolve_set(desk, req.source_id, con, "campaign")
        if not row or req.request_id != req.source_id or req.name != row["data"]["name"]:
            raise AppError(409, "CATALOG_STALE", "请从商品中心重新选择通过稿")
        _revision(row, req.source_revision)
        return row
    row = _must(desk, "template_draft" if req.source == "draft" else "selection", req.source_id, con)
    _revision(row, req.source_revision)
    data = row["data"]
    if req.source == "selection" and data.get("draft_id"):
        draft = _must(desk, "template_draft", data["draft_id"], con)
        _revision(draft, data["draft_revision"])
    return row


def _initial(desk: Workdesk, req: NewCampaign) -> Plan:
    origin = _origin(desk, req)
    frames: list[Frame] = []
    if req.source in ("example", "poster"):
        frames = _demo(desk, req.source == "poster")
    elif req.source == "uploads":
        for file in req.files:
            media = desk.media(file.key)
            name = Path(file.name).stem.strip() or "上传图片"
            frames.append(Frame(id=new_id(), source_id=new_id(), media_key=media.key, name=name, sku="",
                                channel=_aspect(media.width, media.height), label="平面原图",
                                width=media.width, height=media.height))
    elif req.source == "draft":
        draft = TemplateDraft.model_validate(origin["data"])
        for p in draft.products:
            ref = draft.templates[p.template_id]
            for ch in draft.channels:
                w, h = channel_size(ch)
                frames.append(Frame(id=new_id(), source_id=p.id, media_key=p.media_key, channel=ch,
                                    width=w, height=h, name=p.product_name or Path(p.media_name).stem,
                                    sku=p.sku_id, label=ref.name, board=p.boards[ch],
                                    brand=ref.snapshot.brand, fields=tpl._product_fields(p)))
    else:
        wanted = set(req.candidates)
        for c in origin["data"]["candidates"]:
            if not c.get("available", True) or (wanted and c["id"] not in wanted):
                continue
            if req.source == "catalog" and c.get("_frame"):
                # Clone the editable stack and its underlying photo. Flattening an existing
                # campaign would lose bound text or bake in stamps, tints and translations twice.
                original = Frame.model_validate(c["_frame"])
                frames.append(original.model_copy(update={"id": new_id(), "source_id": c["product_id"]}))
                continue
            editable = bool(c.get("editable") and c.get("media_key"))
            name = c.get("product_name") or c.get("sku_id") or "成片"
            frames.append(Frame(
                id=new_id(), source_id=c.get("product_id") or c["id"], channel=c["channel_key"],
                width=c["width"], height=c["height"], name=name, sku=c.get("sku_id", ""),
                label=c["shot"], media_key=c["media_key"] if editable else "",
                source_file=c["relpath"], source_hash=c["sha256"],
                fields={**(tpl._product_fields(c) if editable else {}),
                        **({"_catalog_price": c.get("price") or ""} if req.source == "catalog" else {})},
                board=TemplateBoard.model_validate(c["board"]) if editable else None,
                brand=TemplateBrand.model_validate(c["brand"]) if editable and c.get("brand") else None))
        if wanted and len(wanted) != len(frames):
            raise AppError(409, "FRAME_CHANGED", "所选成片已移除或变化，请重新选择")
    if not 1 <= len(frames) <= MAX_FRAMES:
        raise AppError(422, "BATCH_SIZE", f"请选择 1 至 {MAX_FRAMES} 张有效成片")
    if any(f.width * f.height > 36_000_000 for f in frames):
        raise AppError(413, "IMAGE_TOO_LARGE", "单张图片不能超过 3600 万像素，请先用工具箱缩小")
    if origin and origin["data"].get("price_targets"):
        from app.services.pricing_picks import price_plan
        return price_plan(frames, origin["data"]["price_targets"])
    return Plan(frames, [(f.id, f) for f in frames], [], [], "原始副本")


def _plan(desk: Workdesk, row: dict, change: Change) -> Plan:
    restore = None
    if isinstance(change, Restore):
        if not any(v["id"] == change.version for v in row["data"]["history"]):
            raise AppError(404, "VERSION_MISSING", "所选版本不属于当前批次")
        old = _must(desk, "campaign_version", change.version)
        if old["data"]["campaign_id"] != row["id"]:
            raise AppError(404, "VERSION_MISSING", "所选版本不存在")
        restore = _frames(old)
    return plan_edit(_frames(row), change, restore)


def preview(desk: Workdesk, uid: str, req: Preview) -> Comparison:
    row = _must(desk, "campaign", uid)
    _revision(row, req.revision)
    plan = _plan(desk, row, req.change)
    if isinstance(req.change, Restore):
        selected = next((f for f in plan.frames if f.id == req.focus), plan.frames[0])
        target = selected.id
        image = open_image(verified_file(desk, selected).read_bytes())
        count = None
    else:
        if isinstance(req.change, Variant):
            if req.variant >= len(plan.pairs):
                raise AppError(422, "INVALID_SWATCH", "预览色款不存在")
            target, selected = plan.pairs[req.variant]
        else:
            target, selected = next((p for p in plan.pairs if p[0] == req.focus), plan.pairs[0])
        image, count = render_image(desk, selected)
    png, _, _ = thumbnail_png(image, max_width=1400, max_height=1500)
    return Comparison(image=base64.b64encode(png).decode(), target=target, width=image.width, height=image.height,
                      impact=plan.impact, skipped=plan.skipped, total=len(plan.frames), match_pixels=count)


def proofs(desk: Workdesk, uid: str, req: ProofRequest) -> ProofSheet:
    """Small pages bound both peak memory and time spent blocking local writes."""
    row = _must(desk, "campaign", uid)
    _revision(row, req.revision)
    plan = _plan(desk, row, req.change)
    by_id = {i.id: i for i in plan.impact}
    page = [(by_id[source], frame) for source, frame in plan.pairs]
    if isinstance(req.change, Restore):
        changed = {i for i, _ in plan.pairs}
        page.extend((impact, None) for impact in plan.impact if impact.id not in changed)
    items = []
    for impact, frame in page[req.offset:req.offset + 4]:
        changes = impact.changes
        picture, error = None, ""
        if frame is not None:
            if isinstance(req.change, Variant):
                changes = [frame.tints[-1].target.name]
            try:
                with desk.render_lock:
                    if isinstance(req.change, Restore):
                        image = open_image(verified_file(desk, frame).read_bytes())
                    else:
                        image, _ = render_image(desk, frame)
                    png, _, _ = thumbnail_png(image, max_width=220, max_height=220)
                    picture = base64.b64encode(png).decode()
                    del image
            except AppError as exc:
                error = exc.message
        items.append(ProofItem(source=impact.id, name=impact.name, changes=changes, image=picture, error=error))
    _revision(_must(desk, "campaign", uid), req.revision)
    return ProofSheet(items=items, total=len(page), offset=req.offset)


def _job(row: dict) -> CampaignJob:
    return CampaignJob(id=row["id"], updated=row["updated"],
                       **{k: v for k, v in row["data"].items() if k != "signature"})


def jobs(desk: Workdesk) -> list[CampaignJob]:
    # Include active work even when there are many finished tasks.
    with desk.session() as con:
        ids = con.execute("""SELECT id FROM entries WHERE kind='campaign_job' AND (
                            json_extract(body,'$.status') IN ('queued','running') OR
                            id IN (SELECT id FROM entries WHERE kind='campaign_job' ORDER BY updated DESC LIMIT 20))
                            ORDER BY updated DESC""").fetchall()
        return [_job(_must(desk, "campaign_job", i, con)) for i, in ids]


def get_job(desk: Workdesk, uid: str) -> CampaignJob:
    return _job(_must(desk, "campaign_job", uid))


def enqueue(desk: Workdesk, req: NewCampaign | ApplyEdition, uid: str | None = None) -> tuple[CampaignJob, bool]:
    if isinstance(req, ApplyEdition) and not req.confirmed:
        raise AppError(409, "CONFIRMATION_REQUIRED", "请先核对修改前后与影响范围")
    signature = tpl._json_digest([uid, req.model_dump()])
    with desk.session(write=True) as con:
        prior = desk.get("campaign_job", req.request_id, con)
        if prior:
            if prior["data"]["signature"] != signature:
                raise AppError(409, "ID_CONFLICT", "该编号已对应另一项修改，请重新预览")
            return _job(prior), False
        if isinstance(req, ApplyEdition):
            row = _must(desk, "campaign", uid, con)
            _revision(row, req.revision)
            active = con.execute("""SELECT id FROM entries WHERE kind='campaign_job'
                  AND json_extract(body,'$.campaign_id')=? AND json_extract(body,'$.status') IN ('running','queued')""",
                                 (uid,)).fetchone()
            if active:
                raise AppError(409, "CAMPAIGN_BUSY", "本批次正在应用修改，完成后可继续")
            title = "更新成片"
        else:
            _origin(desk, req, con)
            uid = new_id()
            title = "创建改图副本"
        active_count = con.execute("""SELECT count(*) FROM entries WHERE kind='campaign_job'
                    AND json_extract(body,'$.status') IN ('running','queued')""").fetchone()[0]
        if active_count >= 3:
            raise AppError(409, "CAMPAIGN_BUSY", "本机有多批任务正在处理，请稍后再试")
        job = desk.put("campaign_job", req.request_id, dict(status="queued", campaign_id=uid, signature=signature,
                                                           title=title, total=0, done=0, error=""), 0, con)
    return _job(job), True


def _selection_frame(frame: Frame, old: dict | None, index: int) -> dict:
    unchanged = old is not None and old["sha256"] == frame.sha256
    bindings = summary(frame).fields
    label = " · ".join(x for x in (frame.tints[-1].target.name if frame.tints else "",
                                    LOCALES.get(frame.locale, ""), frame.label) if x)
    # The selection is a read-only view of a specific campaign render. Its real dimensions
    # are retained even when it is a flat upload outside the four preset aspect ratios.
    return {
        "id": frame.id, "index": index, "product_id": frame.source_id, "sku_id": frame.sku,
        "product_name": bindings.get("title") or frame.name, "selling_point": bindings.get("selling", ""),
        # A source may carry a listing price without an editable price layer.
        # Keep its metadata; only visible bindings make a field editable in the UI.
        "price": bindings.get("price", frame.fields.get("_catalog_price", "")), "shot": label, "channel_key": frame.channel,
        "width": frame.width, "height": frame.height, "relpath": frame.relpath,
        "sha256": frame.sha256, "render_hash": frame.sha256,
        "board": tpl._locked_board().model_dump(), "source_kind": "campaign",
        "campaign_texts": visible(frame),
        "status": old["status"] if unchanged else "unselected",
        "note": old.get("note", "") if unchanged else "", "available": True, "editable": False,
        "locked_reason": "活动成片已按当前版本排版。返回批量改图可调整贴纸、价格、语言和配色。",
        "update_note": old.get("update_note", "") if unchanged else ("成片已更新，请重新核对" if old else ""),
    }


def _commit(desk: Workdesk, job: dict, req: NewCampaign | ApplyEdition, plan: Plan) -> None:
    uid = job["data"]["campaign_id"]
    with desk.session(write=True) as con:
        if isinstance(req, NewCampaign):
            _origin(desk, req, con)
            name, previous, history, selection_id = req.name.strip(), 0, [], new_id()
        else:
            current = _must(desk, "campaign", uid, con)
            _revision(current, req.revision)
            previous = current["revision"]
            data = current["data"]
            name, history, selection_id = data["name"], data["history"], data["selection_id"]
        selection = desk.get("campaign_selection", selection_id, con)
        existing = selection["data"] if selection else {}
        old = {c["id"]: c for c in existing.get("candidates", [])}
        now = now_iso()
        version_id = new_id()
        frames = [f.model_dump(mode="json") for f in plan.frames]
        history.insert(0, Edition(id=version_id, revision=previous+1, updated=now,
                                  count=len(frames), title=plan.title).model_dump())
        desk.put("campaign_version", version_id, dict(campaign_id=uid, frames=frames), 0, con)
        desk.put("campaign", uid, dict(name=name, selection_id=selection_id, frames=frames, history=history), previous, con)
        candidates = [_selection_frame(f, old.get(f.id), i) for i, f in enumerate(plan.frames, 1)]
        desk.put("campaign_selection", selection_id, dict(
            name=name, source_kind="campaign", source_id=uid, template_name="批量改图",
            candidates=candidates, created_at=existing.get("created_at", now), updated_at=now,
        ), selection["revision"] if selection else 0, con)
        job["data"].update(status="succeeded", revision=previous+1, done=job["data"]["total"])
        desk.put("campaign_job", job["id"], job["data"], job["revision"], con)


def _save_image(desk: Workdesk, uid: str, jobid: str, frame: Frame, *, preserve: bool = False,
                price_source: Frame | None = None) -> Path:
    importing = not frame.sha256 and bool(frame.source_file)
    if price_source is not None:
        # Rebuild a verified copy from the editable layers.
        from app.services.pricing_picks import render_price
        raw = render_price(desk, price_source, frame)
    elif preserve and frame.sha256:
        raw = verified_file(desk, frame).read_bytes()
        if hashlib.sha256(raw).hexdigest() != frame.sha256:
            raise AppError(409, "SOURCE_CHANGED", "通过稿已变化，请重新核对")
    elif importing:
        # Keep original signed-off pixels, independent of later changes to the source selection.
        src = tpl._rel_path(desk, frame.source_file)
        if not src.is_file() or hashlib.sha256(raw := src.read_bytes()).hexdigest() != frame.source_hash:
            raise AppError(409, "SOURCE_CHANGED", "原成片已变化，请先重新核对")
        if not raw.startswith(b"\x89PNG\r\n\x1a\n"):
            raw = encode_png(open_image(raw))
    else:
        image, _ = render_image(desk, frame)
        raw = encode_png(image)
    frame.sha256 = hashlib.sha256(raw).hexdigest()
    frame.relpath = f"campaigns/{uid}/{jobid}/{frame.id}.png"
    path = tpl._rel_path(desk, frame.relpath)
    atomic_write_bytes(path, raw, read_only=True)
    if importing and not frame.media_key and price_source is None:
        frame.source_file, frame.source_hash = frame.relpath, frame.sha256
    return path


def execute(desk: Workdesk, req: NewCampaign | ApplyEdition) -> None:
    with desk.session(write=True) as con:
        job = _must(desk, "campaign_job", req.request_id, con)
        if job["data"]["status"] != "queued":
            return
        job["data"]["status"] = "running"
        job = desk.put("campaign_job", job["id"], job["data"], job["revision"], con)
    files: list[Path] = []
    uid = job["data"]["campaign_id"]
    try:
        if isinstance(req, NewCampaign):
            plan = _initial(desk, req)
        else:
            current = _must(desk, "campaign", uid)
            _revision(current, req.revision)
            plan = _plan(desk, current, req.change)
        restoring = isinstance(req, ApplyEdition) and isinstance(req.change, Restore)
        outputs = plan.frames if restoring else [f for _, f in plan.pairs]
        job["data"].update(title=plan.title, total=len(outputs))
        job = desk.put("campaign_job", job["id"], job["data"], job["revision"])
        for i, frame in enumerate(outputs, 1):
            if restoring:
                verified_file(desk, frame)
            else:
                with desk.render_lock:
                    if plan.price_sources is not None:
                        files.append(_save_image(desk, uid, req.request_id, frame,
                                                 price_source=plan.price_sources[frame.id]))
                    elif isinstance(req, NewCampaign) and req.source == "catalog":
                        files.append(_save_image(desk, uid, req.request_id, frame, preserve=True))
                    else:
                        files.append(_save_image(desk, uid, req.request_id, frame))
            if i % 3 == 0 or i == len(outputs):
                job["data"]["done"] = i
                job = desk.put("campaign_job", job["id"], job["data"], job["revision"])
        _commit(desk, job, req, plan)
    except Exception as exc:
        for path in files:
            try:
                path.unlink(missing_ok=True)
            except OSError:
                pass
        message = exc.message if isinstance(exc, AppError) else "本机排版未完成，请核对图片、文字和剩余磁盘空间"
        latest = _must(desk, "campaign_job", req.request_id)
        if latest["data"]["status"] == "running":
            latest["data"].update(status="failed", error=message)
            desk.put("campaign_job", req.request_id, latest["data"], latest["revision"])

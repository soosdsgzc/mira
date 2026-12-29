"""One saved storyboard -> proof or complete batch. Never trust a client-side price or reuse ID."""
from __future__ import annotations

import base64
import hashlib
import json
from contextlib import ExitStack
from dataclasses import dataclass
from typing import Literal

from pydantic import Field
from sqlalchemy import select

from app.core.errors import AppError
from app.core.timeutil import new_id, now_iso
from app.models.db import Database
from app.models.entities import BatchItem, BatchJob
from app.schemas.models import BatchJobOut, CanvasStateUpdate, ProjectCreate, TaskCreate
from app.services import batch, projects, tasks, listings, story_render
from app.services.audit import log_audit
from app.services.brand import get_brand_snapshot
from app.services.exports import get_export_file
from app.services.images import atomic_write_bytes
from app.services.knowledge import get_channel
from app.services.workdesk import Draft, DraftRow, Ratio, RecordKey, Shot, SourceKey, Strict, Workdesk


class Selection(Strict):
    revision: int = Field(ge=1)
    intent: Literal["trial", "all"]
    product: int = Field(default=0, ge=0, le=29)
    shot: str = Field(default="", max_length=32)
    reuse: bool = True


class Publish(Selection):
    confirmed: bool
    request_id: RecordKey
    digest: SourceKey


class Line(Strict):
    sku: str
    shot: str
    name: str
    role: str
    fallback: bool
    channels: list[Ratio]
    method: Literal["local", "ai"]
    filename: str
    text: str
    scene: str
    proof: str


class Quote(Strict):
    digest: SourceKey
    outputs: int
    ai: int
    estimate: float
    mode: str
    lines: list[Line]


class Preview(Strict):
    row: DraftRow
    shot: Shot
    ratio: Ratio


class Proof(Strict):
    preview: str
    fallback: bool
    intact: bool
    text: str


def brand_files(desk: Workdesk, db: Database) -> tuple[dict, bytes | None]:
    brand = get_brand_snapshot(db)
    relpath = brand.get("logo_relpath")
    logo = desk.sandbox.resolve_rel(relpath) if relpath else None
    if logo and not logo.is_file():
        raise AppError(409, "LOGO_MISSING", "品牌标识文件已丢失，请先在品牌套件中更新")
    content = logo.read_bytes() if logo else None
    if content:
        brand["logo_digest"] = hashlib.sha256(content).hexdigest()
    return brand, content


def preview(desk: Workdesk, db: Database, req: Preview) -> dict:
    source, fallback = story_render.picture(req.row, req.shot)
    desk.media(source.key)
    channel = get_channel(req.ratio)
    scale = 720 / max(channel.width, channel.height)
    size = (round(channel.width * scale), round(channel.height * scale))
    brand, _ = brand_files(desk, db)
    logo = desk.sandbox.resolve_rel(brand["logo_relpath"]) if brand.get("logo_relpath") else None
    value = story_render.caption(req.row, req.shot, brand)
    with desk.render_lock:
        raw, whole = story_render.render(desk.source_path(source.key).read_bytes(), req.shot,
                                         value, size, brand, logo, preview=True)
    return {"preview": base64.b64encode(raw).decode("ascii"), "fallback": fallback,
            "intact": whole, "text": value}


def _digest(data) -> str:
    return hashlib.sha256(json.dumps(data, sort_keys=True, ensure_ascii=False).encode()).hexdigest()


def _selection(req: Selection) -> dict:
    fields = req.model_dump(include=set(Selection.model_fields))
    if req.intent == "all":
        fields.update(product=0, shot="")
    return fields


@dataclass
class Plan:
    draft: Draft
    quote: Quote
    brand: dict
    logo: bytes | None
    signatures: list[str]
    shots: list[Shot]
    products: list[DraftRow]
    proofs: dict[str, dict]
    frame_fallback: bool = False


def _proofs(db: Database, desk: Workdesk, uid: str) -> dict[str, dict]:
    found = {}
    with db.session() as s:
        query = (select(BatchJob, BatchItem).join(BatchItem)
                 .where(BatchJob.config["story"]["draft_id"].as_string() == uid,
                        BatchJob.config["story"]["trial"].as_boolean().is_(True))
                 .order_by(BatchJob.created_at.desc()))
        for job, item in s.execute(query):
            frame = job.config["frames"][0]
            key = frame["signature"]
            if key in found or item.status in {"failed", "canceled"}:
                continue
            info = dict(job=job.id, active=item.status != "succeeded", project=item.project_id,
                        version=item.version_id, exports=item.exports, asset=frame["asset_id"])
            if not info["active"]:
                if not item.exports or not item.version_id:
                    continue
                try:
                    export = item.exports[0]
                    path, _ = get_export_file(db, desk.settings, item.project_id, export["id"])
                    master = projects.get_version_file(db, desk.settings, item.project_id, item.version_id)
                    if story_render.proof_digest(path, master) != export.get("proof_digest"):
                        continue
                except (OSError, AppError):
                    continue
            found[key] = info
    return found


def plan(desk: Workdesk, db: Database, uid: str, req: Selection, con=None) -> Plan:
    saved = desk.get("draft", uid, con)
    if not saved or saved["revision"] != req.revision:
        raise AppError(409, "REVISION_CONFLICT", "草稿已更新或已提交，请重新打开核对")
    return compose(desk, db, uid, req, Draft.model_validate(saved["data"]))


def compose(desk: Workdesk, db: Database, uid: str, req: Selection, draft: Draft, *,
            frame_fallback: bool = False) -> Plan:
    """Use identical cost, content and media checks for storyboards and launch trials."""
    if draft.story_active is False or not draft.story or not draft.rows or not draft.name.strip() or len(draft.name.strip()) > 120:
        raise AppError(422, "INCOMPLETE_STORY", "请填写套图名（最多 120 字），并添加商品和镜头")
    trial = req.intent == "trial"
    shots, rows = draft.story, draft.rows
    if trial:
        chosen = next((v for v in shots if v.key == req.shot), None)
        if not chosen or req.product >= len(rows):
            raise AppError(422, "MISSING_SHOT", "请重新选择要试拍的商品和镜头")
        shots = [chosen.model_copy(update={"channels": chosen.channels[:1]})]
        rows = [rows[req.product]]
    if len(shots) * len(rows) > 90:
        raise AppError(422, "BATCH_TOO_LARGE", "一批最多制作 90 个镜头，请减少商品或镜头数量")
    cfg = desk.settings
    brand, logo = brand_files(desk, db)
    proofs = _proofs(db, desk, uid) if req.reuse else {}
    lines, signatures = [], []
    sku_ids = set()
    ai = 0
    visited = set()
    for row in rows:
        sku = row.sku_id.strip()
        if not sku or len(sku) > 64 or sku.casefold() in sku_ids:
            raise AppError(422, "BAD_SKU", "商品编号需填写且各不相同，最多 64 字")
        sku_ids.add(sku.casefold())
        if (not row.product_name.strip() or len(row.product_name) > 120 or len(row.selling_point) > 160
                or len(row.price) > 40):
            raise AppError(422, "BAD_PRODUCT", f"{sku} 请核对商品名、卖点和价格，最多分别为 120、160 和 40 字")
        if row.listing:
            listings.review_content([row.product_name, row.selling_point, row.facts or "", row.price], row.listing)
        for shot in shots:
            source, fallback = story_render.picture(row, shot)
            if source.key not in visited:
                desk.media(source.key)
                visited.add(source.key)
            text = story_render.caption(row, shot, brand)
            if shot.caption != "none" and not text:
                raise AppError(422, "EMPTY_CAPTION", f"{sku} 的「{shot.name}」缺少选中的文字，请补充资料或选择不叠字")
            if len(text) > 80:
                raise AppError(422, "CAPTION_TOO_LONG", f"{sku} 的「{shot.name}」叠字请精简到 80 字以内")
            if shot.method == "ai" and len(shot.scene.strip())+len(draft.brief.strip()) + 1 > 500:
                raise AppError(422, "LONG_SCENE", f"请将「{shot.name}」和整套描述合计精简到 499 字以内")
            if shot.method == "ai" and not shot.scene.strip():
                raise AppError(422, "EMPTY_SCENE", f"请描述「{shot.name}」的 AI 场景")
            listings.allowed_words([text, brand.get("slogan") or "", brand.get("brand_name") or "",
                                    row.product_name, shot.scene, draft.brief])
            mode = (cfg.model_mode, cfg.api_vlm_model, cfg.api_image_model) if shot.method == "ai" else "local"
            signature = _digest([sku, row.product_name, source.key, fallback, text, brand, mode,
                                 shot.model_dump(exclude={"channels"}), shot.channels[0],
                                 draft.brief if shot.method == "ai" else ""])
            if frame_fallback:
                signature = _digest([signature, "product-inset"])
            signatures.append(signature)
            prior = proofs.get(signature)
            if prior and prior["active"] and not trial:
                raise AppError(409, "PROOF_RUNNING", "匹配的试稿还在制作中，请等试稿完成后再核对整套")
            if not prior and shot.method == "ai":
                ai += 1
            scene = "。".join(v.strip() for v in (shot.scene, draft.brief) if v.strip()) if shot.method == "ai" else ""
            lines.append(Line(sku=sku, shot=shot.key, name=shot.name, role=shot.role, fallback=fallback,
                              channels=shot.channels, method=shot.method, filename=source.name, scene=scene,
                              text=text, proof=prior["job"] if prior else ""))
    estimate = batch._check_batch_budget(db, cfg, ai)
    digest = _digest([uid, _selection(req), signatures, [v.model_dump() for v in lines], estimate, cfg.model_mode])
    quote = Quote(digest=digest, outputs=sum(len(v.channels) for v in lines),
                  ai=ai, estimate=estimate, mode=cfg.model_mode, lines=lines)
    return Plan(draft, quote, brand, logo, signatures, shots, rows, proofs, frame_fallback)



def _create(desk: Workdesk, db: Database, uid: str, jid: str, action: dict, p: Plan):
    trial = action["intent"] == "trial"
    name = (("试稿 · " if trial else "") + p.draft.name.strip())[:120]
    cfg = desk.settings
    now = now_iso()
    brand = dict(p.brand)
    workflow = {"id": "storyboard", "name": "单张试稿" if trial else "自选套图"}
    styles = [{"key": shot.key, "name": shot.name, "recipe_id": "storyboard",
               "config": {"channels": shot.channels, "shot": shot.model_dump(),
                          "boards": {c: {"fill": "extend"} for c in shot.channels},
                          "overlay": {"enabled": shot.caption != "none", "ink": "#ffffff",
                                      "veil": .18, "headline_size": 5, "top": .07}}} for shot in p.shots]
    channels = list(dict.fromkeys(c for shot in p.shots for c in shot.channels))
    frames = []
    with ExitStack() as cleanup:
        if p.logo:
            rel = f"brand/jobs/{jid}.png"
            target = desk.sandbox.resolve_rel(rel)
            atomic_write_bytes(target, p.logo)
            cleanup.callback(target.unlink, missing_ok=True)
            brand["logo_relpath"] = rel
        with db.session() as s:
            job = BatchJob(id=jid, name=name, recipe_id="storyboard", recipe_name=workflow["name"],
                           channels=channels, config={}, status="queued", confirmed=True,
                           estimated_cost_cny=p.quote.estimate, total_items=len(p.quote.lines),
                           created_at=now, updated_at=now)
            s.add(job)
            s.flush()
            for index, line in enumerate(p.quote.lines):
                row = p.products[index // len(p.shots)]
                shot = p.shots[index % len(p.shots)]
                sig = p.signatures[index]
                prior = p.proofs.get(sig)
                task_id = None
                if prior:
                    project_id, asset_id = prior["project"], prior["asset"]
                else:
                    subject, _ = story_render.picture(row, shot)
                    data = desk.source_path(subject.key).read_bytes()
                    if hashlib.sha256(data).hexdigest() != subject.key:
                        raise AppError(409, "CHANGED_SOURCE", "原图已变更，请重新导入")
                    title = f"{name} · {line.sku} · {line.name}"[:200]
                    project = projects.create_project(
                        db, cfg, ProjectCreate(name=title, sku_code=line.sku), session=s)
                    project_id = project.id
                    cleanup.callback(batch._remove_uncommitted_project, cfg, project_id)
                    asset_id = projects.import_asset(db, cfg, project_id, data, line.filename, session=s).id
                    scene = line.scene or shot.scene.strip()
                    projects.save_canvas_state(db, project_id, CanvasStateUpdate(schema_version=1, state={
                        "studio": {"asset": asset_id, "ratio": shot.channels[0], "selected": "a",
                                   "mode": "draft", "prompt": scene},
                    }), session=s)
                    if shot.method == "ai":
                        payload = {"asset_id": asset_id, "mode": "draft", "relight_direction": "top-left",
                                   "relight_intensity": .5, "upscale_target": "2K",
                                   "scene_description": scene, "extra_texts": [line.text] if line.text else []}
                        task_id = tasks.create_task(db, project_id, TaskCreate(
                            type="pipeline", priority="P2", payload=payload), settings=cfg, session=s).id
                frames.append({"asset_id": asset_id, "signature": sig, "text": line.text,
                               "channels": line.channels, "method": line.method, "role": line.role,
                               "fallback": line.fallback, "reused": bool(prior), "proof": line.proof,
                               "export": prior["exports"][0] if prior else None})
                if p.frame_fallback:
                    frames[-1]["frame_fallback"] = True
                s.add(BatchItem(
                    id=new_id(), job_id=jid, position=index, sku_id=line.sku, product_name=row.product_name,
                    selling_point=row.selling_point, price=row.price, original_filename=line.filename,
                    project_id=project_id, task_id=task_id, status="queued" if task_id else "export_pending",
                    version_id=prior["version"] if prior else None, style_key=shot.key, style_name=shot.name,
                    exports=[], created_at=now, updated_at=now,
                ))
            job.config = {"workflow": workflow, "brand": brand, "styles": styles, "frames": frames,
                          "story": {"draft_id": uid, "trial": trial}, "action": action, "quote": p.quote.digest,
                          "facts": {r.sku_id.strip(): r.facts for r in p.products if r.facts},
                          "copy": {r.sku_id.strip(): r.listing.model_dump() for r in p.products if r.listing}}
            log_audit(s, event_type="batch_created", tool_name="batch_job", action="create", decision="allow",
                      summary=f"{workflow['name']} · {len(frames)} 个镜头，{p.quote.outputs} 份文件",
                      meta={"job_id": jid, "ai_count": p.quote.ai, "estimate": p.quote.estimate})
        cleanup.pop_all()


def publish(desk: Workdesk, db: Database, uid: str, req: Publish) -> BatchJobOut:
    if not req.confirmed:
        raise AppError(409, "CONFIRMATION_REQUIRED", "请先核对套图内容及费用")
    action = _selection(req)
    trial = req.intent == "trial"
    jid = req.request_id if trial else uid
    if trial and jid == uid:
        raise AppError(409, "ID_CONFLICT", "试稿需要独立的任务编号")
    # Hold the workspace write lock until the complete batch is visible. A crash
    # between the two SQLite commits is repaired by the existing job check.
    with desk.session(write=True) as con:
        with db.session() as s:
            existing = s.get(BatchJob, jid)
            if existing and (existing.config.get("quote") != req.digest
                             or existing.config.get("action") != action
                             or existing.config.get("story", {}).get("draft_id") != uid):
                raise AppError(409, "ID_CONFLICT", "已存在另一份任务，请到任务记录核对")
        if not existing:
            p = plan(desk, db, uid, req, con)
            if p.quote.digest != req.digest:
                raise AppError(409, "QUOTE_CHANGED", "费用、品牌或可用试稿已变化，请重新核对")
            if trial and p.quote.lines[0].proof:
                return batch.get_job(db, p.quote.lines[0].proof)
            _create(desk, db, uid, jid, action, p)
        if not trial:
            con.execute("DELETE FROM entries WHERE kind='draft' AND id=?", (uid,))
            desk.put("submitted", uid, {"job": jid}, 0, con)
    return batch.get_job(db, jid)

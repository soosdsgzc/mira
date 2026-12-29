"""Authenticated local workspace operations shared by the web and desktop UI."""
from __future__ import annotations

import base64
from tempfile import SpooledTemporaryFile
from zipfile import ZipFile

from fastapi import APIRouter, BackgroundTasks, Depends, File, Request, UploadFile
from fastapi.responses import FileResponse, Response, StreamingResponse
from pydantic import Field

from app.api.deps import get_db
from app.api import workdesk_schema as schema
from app.core.auth import require_auth
from app.core.errors import AppError
from app.models.db import Database
from app.models.entities import BatchJob
from app.services import detail_pages as pages
from app.services import listings, product_card, stories, toolbox
from app.schemas.models import BatchJobOut
from app.services.workdesk import EditDraft, Media, RecordKey, Revision, SourceKey, Strict, Workdesk

router = APIRouter(prefix="/api/v1/studio-batch", dependencies=[Depends(require_auth)],
                   responses={code: {"model": schema.ProblemResponse} for code in (400, 401, 402, 403, 404, 409, 413, 415, 422, 500, 503, 507)})


def local(request: Request) -> Workdesk:
    return request.app.state.workdesk


def require_record(desk: Workdesk, kind: str, ident: str) -> dict:
    record = desk.get(kind, ident)
    if not record:
        raise AppError(404, "NOT_FOUND", "本机未找到这条记录")
    return record


@router.post("/sources", response_model=Media)
def stage(file: UploadFile = File(...), desk: Workdesk = Depends(local)):
    return desk.stage(file.file.read(desk.settings.max_upload_bytes + 1),
                      file.filename or "", file.content_type or "")


@router.get("/sources/{key}", response_class=FileResponse)
def source(key: SourceKey, desk: Workdesk = Depends(local)):
    info = desk.media(key)
    return FileResponse(desk.source_path(key), media_type=info.mime, headers={"Cache-Control": "no-store"})


@router.get("/drafts", response_model=schema.Items[schema.DraftSummary])
def drafts(desk: Workdesk = Depends(local)) -> dict:
    return {"items": [
        {"id": d["id"], "revision": d["revision"], "updated": d["updated"],
         "name": d["data"]["name"], "count": len(d["data"]["rows"]),
         "suite": ("storyboard" if d["data"].get("story") and d["data"].get("story_active", True)
                   else d["data"]["suite"])}
        for d in desk.recent("draft", -1)
    ]}


@router.get("/drafts/{uid}", response_model=schema.DraftResult, response_model_exclude_unset=True)
def load_draft(uid: RecordKey, desk: Workdesk = Depends(local)) -> dict:
    return require_record(desk, "draft", uid)


@router.put("/drafts/{uid}", response_model=schema.DraftResult, response_model_exclude_unset=True)
def save_draft(uid: RecordKey, body: EditDraft, desk: Workdesk = Depends(local)) -> dict:
    return desk.save_draft(uid, body)


class ConfirmRevision(Revision):
    confirmed: bool


@router.post("/drafts/{uid}/discard", response_model=schema.Removed)
def discard(uid: RecordKey, body: ConfirmRevision, desk: Workdesk = Depends(local)) -> dict:
    if not body.confirmed:
        raise AppError(409, "CONFIRMATION_REQUIRED", "请确认移除这份草稿")
    desk.retire(uid, body.revision)
    return {"removed": True}


@router.get("/cards/{key}", response_model=schema.CardDetail, response_model_exclude_unset=True)
def card(key: SourceKey, desk: Workdesk = Depends(local)) -> dict:
    return product_card.card_detail(desk, key)


@router.put("/cards/{key}", response_model=schema.CardSaved)
def update_card(key: SourceKey, body: product_card.SaveCard, desk: Workdesk = Depends(local)) -> dict:
    if not body.approved:
        raise AppError(409, "CONFIRMATION_REQUIRED", "请核对资料后再应用")
    desk.media(key)
    return desk.put("card", key, body.profile.model_dump(), body.revision)


@router.post("/cards/{key}/analyze", status_code=202, response_model=schema.AnalysisResult, response_model_exclude_unset=True)
def analyze_card(key: SourceKey, body: product_card.Analyze, background: BackgroundTasks,
                 desk: Workdesk = Depends(local), db: Database = Depends(get_db)) -> dict:
    row, new = product_card.queue_analysis(desk, db, key, body)
    if new:
        background.add_task(product_card.analyze, desk, db, row["id"])
    return row


@router.get("/analyses/{uid}", response_model=schema.AnalysisResult, response_model_exclude_unset=True)
def analysis(uid: RecordKey, desk: Workdesk = Depends(local)) -> dict:
    return require_record(desk, "analysis", uid)


class Preview(Strict):
    plan: toolbox.Toolset
    index: int = Field(default=0, ge=0, le=149)


@router.post("/toolbox/preview", response_model=schema.PreviewResult, response_model_exclude_unset=True)
def preview(body: Preview, desk: Workdesk = Depends(local)) -> dict:
    shots = toolbox.layout(body.plan, desk)
    selected = shots[min(body.index, len(shots) - 1)]
    raw = toolbox.preview_bytes(desk, body.plan, selected)
    return {"files": shots, "preview": base64.b64encode(raw).decode("ascii"), "index": selected["index"]}


class Execute(Strict):
    plan: toolbox.Toolset
    confirmed: bool
    request_id: RecordKey


@router.post("/toolbox", status_code=202, response_model=schema.JobResult, response_model_exclude_unset=True)
def execute(body: Execute, background: BackgroundTasks, desk: Workdesk = Depends(local)) -> dict:
    if not body.confirmed:
        raise AppError(409, "CONFIRMATION_REQUIRED", "请核对文件和规格后确认处理")
    uid = body.request_id
    shots = toolbox.layout(body.plan, desk)
    plan = body.plan.model_dump()
    with desk.session(write=True) as con:
        row = desk.get("tools", uid, con)
        if row:
            if row["data"]["plan"] != plan:
                raise AppError(409, "ID_CONFLICT", "已修改设置，请再次核对")
            return row
        pending = con.execute("""SELECT COUNT(*) FROM entries WHERE kind='tools'
                AND json_extract(body,'$.status') IN ('queued','running')""").fetchone()[0]
        if pending >= 3:
            raise AppError(409, "TOOL_QUEUE_FULL", "本机已有三个批次在处理，请稍后再试")
        row = desk.put("tools", uid, {"status": "queued", "plan": plan, "files": shots,
                      "done": 0, "error": ""}, 0, con)
    background.add_task(toolbox.process, desk, uid)
    return row


@router.get("/toolbox", response_model=schema.Items[schema.RecentResult])
def recent_files(desk: Workdesk = Depends(local)) -> dict:
    return {"items": [
        {"id": row["id"], "updated": row["updated"], "status": row["data"]["status"],
         "name": row["data"]["plan"]["sources"][0]["name"], "done": row["data"]["done"],
         "tool": row["data"]["plan"]["tool"], "count": len(row["data"]["files"])}
        for row in desk.recent("tools")
    ]}


@router.get("/toolbox/{uid}", response_model=schema.JobResult, response_model_exclude_unset=True)
def work(uid: RecordKey, desk: Workdesk = Depends(local)) -> dict:
    return require_record(desk, "tools", uid)


@router.post("/toolbox/{uid}/stop", response_model=schema.Stopping)
def stop_work(uid: RecordKey, desk: Workdesk = Depends(local)) -> dict:
    row = require_record(desk, "tools", uid)
    if row["data"]["status"] in ("queued", "running"):
        desk.put("cancel", uid, {"requested": True}, 0)
    return {"stopping": True}


@router.post("/toolbox/{uid}/resume", status_code=202, response_model=schema.JobResult, response_model_exclude_unset=True)
def resume_work(uid: RecordKey, body: ConfirmRevision, background: BackgroundTasks,
                desk: Workdesk = Depends(local)) -> dict:
    if not body.confirmed:
        raise AppError(409, "CONFIRMATION_REQUIRED", "请确认继续处理剩余文件")
    with desk.session(write=True) as con:
        row = desk.get("tools", uid, con)
        if not row:
            raise AppError(404, "NOT_FOUND", "未找到本机处理记录")
        data = row["data"]
        if data["status"] not in ("cancelled", "interrupted", "partial", "failed"):
            raise AppError(409, "NOT_STOPPED", "只能继续未完成的任务")
        con.execute("DELETE FROM entries WHERE kind='cancel' AND id=?", (uid,))
        data.update(status="queued", error="")
        row = desk.put("tools", uid, data, body.revision, con)
    background.add_task(toolbox.process, desk, uid)
    return row


@router.get("/toolbox/{uid}/files/{index}", response_class=FileResponse)
def file(uid: RecordKey, index: int, desk: Workdesk = Depends(local)):
    outputs = require_record(desk, "tools", uid)["data"]["files"]
    if not 0 <= index < len(outputs) or not outputs[index].get("size"):
        raise AppError(404, "NOT_READY", "文件尚未生成")
    shot = outputs[index]
    path = toolbox.output_path(desk, uid, shot)
    if not path.is_file():
        raise AppError(404, "FILE_MISSING", "文件已移动，可从原图重新处理")
    return FileResponse(path, media_type=toolbox.MIMES[shot["ext"]], filename=shot["name"])


@router.get("/toolbox/{uid}/archive")
def archive(uid: RecordKey, desk: Workdesk = Depends(local)) -> StreamingResponse:
    outputs = require_record(desk, "tools", uid)["data"]["files"]
    ready = [shot for shot in outputs if shot.get("size")]
    if not ready:
        raise AppError(409, "NO_EXPORT", "还没有可下载的图片")
    if sum(f["size"] for f in ready) > 250 * 1024 * 1024:
        raise AppError(413, "ZIP_TOO_LARGE", "压缩包过大，请逐张下载或分组处理")
    buf = SpooledTemporaryFile(max_size=8 * 1024 * 1024)
    try:
        with ZipFile(buf, "w") as bundle:
            for shot in ready:
                path = toolbox.output_path(desk, uid, shot)
                if not path.is_file():
                    raise AppError(404, "FILE_MISSING", "部分文件已移动，请分别下载")
                bundle.write(path, shot["name"])
        buf.seek(0)
    except BaseException:
        buf.close()
        raise

    def pieces():
        with buf:
            while chunk := buf.read(1024 * 1024):
                yield chunk

    return StreamingResponse(pieces(), media_type="application/zip")



@router.get("/listings/quote", response_model=schema.VisualQuote)
def listing_quote(desk: Workdesk = Depends(local)):
    return listings.quote(desk)


@router.post("/listings/check", response_model=listings.Checked)
def listing_check(body: listings.Check):
    listings.review(body.brief, body.listing)
    return {"valid": True}


@router.post("/listings", status_code=202, response_model=schema.Record[listings.ListingTask],
             response_model_exclude_unset=True)
def create_listing(body: listings.Generate, background: BackgroundTasks,
                   desk: Workdesk = Depends(local), db: Database = Depends(get_db)):
    row, new = listings.enqueue(desk, db, body)
    if new:
        background.add_task(listings.generate, desk, db, row["id"])
    return row


@router.get("/listings", response_model=schema.Items[schema.Record[listings.ListingTask]],
            response_model_exclude_unset=True)
def recent_listings(desk: Workdesk = Depends(local)):
    return {"items": desk.recent("listing", 40)}


@router.get("/listings/{uid}", response_model=schema.Record[listings.ListingTask], response_model_exclude_unset=True)
def fetch_listing(uid: RecordKey, desk: Workdesk = Depends(local)):
    return require_record(desk, "listing", uid)


@router.post("/copies", response_model=schema.Record[listings.Check])
def save_listing(body: listings.Accept, desk: Workdesk = Depends(local)):
    return listings.accept(desk, body)


@router.get("/copies", response_model=schema.Items[schema.Record[listings.Check]])
def approved_listings(desk: Workdesk = Depends(local)):
    return {"items": desk.recent("copy")}



@router.post("/story/preview", response_model=stories.Proof)
def proof(body: stories.Preview, desk: Workdesk = Depends(local), db: Database = Depends(get_db)):
    return stories.preview(desk, db, body)


@router.post("/drafts/{uid}/quote", response_model=stories.Quote)
def story_quote(uid: RecordKey, body: stories.Selection, desk: Workdesk = Depends(local),
                db: Database = Depends(get_db)):
    return stories.plan(desk, db, uid, body).quote


@router.post("/drafts/{uid}/publish", response_model=BatchJobOut)
def story_publish(uid: RecordKey, body: stories.Publish, desk: Workdesk = Depends(local),
                  db: Database = Depends(get_db)):
    return stories.publish(desk, db, uid, body)



class StoryCopy(Strict):
    sku: str
    listing: listings.Listing


@router.get("/story/{job_id}/copies", response_model=schema.Items[StoryCopy])
def story_copies(job_id: RecordKey, db: Database = Depends(get_db)):
    with db.session() as session:
        job = session.get(BatchJob, job_id)
        if not job or not (job.config or {}).get("story"):
            raise AppError(404, "JOB_NOT_FOUND", "未找到对应的套图任务")
        return {"items": [{"sku": sku, "listing": value}
                          for sku, value in job.config.get("copy", {}).items()]}



@router.get("/pages", response_model=schema.Items[pages.Summary])
def page_index(desk: Workdesk = Depends(local)):
    return {"items": pages.index(desk)}


@router.post("/pages/preview", response_model=pages.Thumbnail)
def preview_block(body: pages.Preview, desk: Workdesk = Depends(local)):
    return pages.preview(desk, body)


@router.get("/pages/photos/{key}", response_class=Response, responses={
    200: {"content": {"image/png": {"schema": {"type": "string", "format": "binary"}}}}
})
def page_photo(key: SourceKey, desk: Workdesk = Depends(local)):
    return Response(pages.thumb(desk, key), media_type="image/png", headers={"Cache-Control": "no-store"})


@router.post("/pages/from-job", response_model=pages.Product)
def page_from_job(body: pages.ChooseProduct, db: Database = Depends(get_db), desk: Workdesk = Depends(local)):
    return pages.product(desk, db, body)


@router.get("/pages/{uid}", response_model=schema.Record[pages.Page])
def read_page(uid: RecordKey, desk: Workdesk = Depends(local)):
    return require_record(desk, "detail", uid)


@router.put("/pages/{uid}", response_model=schema.Record[pages.Page])
def save_page(uid: RecordKey, body: pages.SavePage, desk: Workdesk = Depends(local)):
    return pages.save(desk, uid, body)


@router.post("/pages/{uid}/check", response_model=pages.Estimate)
def check_page(uid: RecordKey, body: pages.Options, desk: Workdesk = Depends(local)):
    return pages.plan(desk, uid, body)


@router.post("/pages/{uid}/exports", response_model=schema.Record[pages.Export], status_code=202)
def publish_page(uid: RecordKey, body: pages.Publish, background: BackgroundTasks, desk: Workdesk = Depends(local)):
    row, created = pages.enqueue(desk, uid, body)
    if created:
        background.add_task(pages.run, desk, row["id"])
    return row


@router.get("/page-exports", response_model=schema.Items[schema.Record[pages.Export]])
def page_history(desk: Workdesk = Depends(local)):
    return {"items": desk.recent("detail_export", 100)}


@router.get("/page-exports/{uid}", response_model=schema.Record[pages.Export])
def page_progress(uid: RecordKey, desk: Workdesk = Depends(local)):
    return require_record(desk, "detail_export", uid)


@router.get("/page-exports/{uid}/snapshot", response_model=pages.Page)
def recover_version(uid: RecordKey, desk: Workdesk = Depends(local)):
    return require_record(desk, "detail_snapshot", uid)["data"]


@router.get("/page-exports/{uid}/file", response_class=FileResponse, responses={
    200: {"content": {mime: {"schema": {"type": "string", "format": "binary"}}
                      for mime in pages.MIME.values()}}
})
def page_download(uid: RecordKey, desk: Workdesk = Depends(local)):
    path, mime = pages.download(desk, uid)
    return FileResponse(path, media_type=mime, headers={"Cache-Control": "no-store"})

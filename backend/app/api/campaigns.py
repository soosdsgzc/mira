"""Authenticated campaign edits and explicitly authorized text-only translations."""
from __future__ import annotations

from fastapi import APIRouter, BackgroundTasks, Depends
from fastapi.responses import FileResponse, Response
from PIL import Image

from app.api.deps import get_db
from app.api.workdesk import local
from app.api.workdesk_schema import ProblemResponse
from app.core.auth import require_auth
from app.core.errors import AppError
from app.models.db import Database
from app.services import campaigns as service, campaign_translate as translate
from app.services.campaign_types import (
    ApplyEdition, CampaignDetail, CampaignJob, CampaignJobs, CampaignShelf, Comparison,
    Locale, NewCampaign, Preview, ProofRequest, ProofSheet, Recognized, TextBrief, TextOrder, TextQuote, TextResult,
)
from app.services.template_render import thumbnail_png
from app.services.workdesk import RecordKey, SourceKey, Workdesk

router = APIRouter(
    prefix="/api/v1/studio-batch",
    dependencies=[Depends(require_auth)],
    responses={code: {"model": ProblemResponse}
               for code in (400, 401, 402, 403, 404, 409, 413, 415, 422, 500, 503, 507)},
)
_NO_CACHE = {"Cache-Control": "private, no-store"}
_FRAME = "/campaigns/{uid}/frames/{frame_id}/{digest}"
_PNG = {200: {"content": {"image/png": {}}}}


@router.get("/campaigns", response_model=CampaignShelf)
def shelf(desk: Workdesk = Depends(local)):
    return CampaignShelf(items=service.shelf(desk))


@router.post("/campaigns", response_model=CampaignJob, status_code=202)
def create(body: NewCampaign, background: BackgroundTasks, desk: Workdesk = Depends(local)):
    job, spawn = service.enqueue(desk, body)
    if spawn:
        background.add_task(service.execute, desk, body)
    return job


@router.get("/campaign-jobs", response_model=CampaignJobs)
def list_jobs(desk: Workdesk = Depends(local)):
    return CampaignJobs(items=service.jobs(desk))


@router.get("/campaign-jobs/{uid}", response_model=CampaignJob)
def progress(uid: RecordKey, desk: Workdesk = Depends(local)):
    return service.get_job(desk, uid)


@router.get("/campaigns/{uid}", response_model=CampaignDetail)
def detail(uid: RecordKey, desk: Workdesk = Depends(local)):
    return service.detail(desk, uid)


@router.post("/campaigns/{uid}/preview", response_model=Comparison)
def preview(uid: RecordKey, body: Preview, desk: Workdesk = Depends(local)):
    # Bound the peak memory consumed by concurrent full-resolution renders.
    with desk.render_lock:
        return service.preview(desk, uid, body)


@router.post("/campaigns/{uid}/proofs", response_model=ProofSheet)
def proofs(uid: RecordKey, body: ProofRequest, desk: Workdesk = Depends(local)):
    return service.proofs(desk, uid, body)


@router.post("/campaigns/{uid}/apply", response_model=CampaignJob, status_code=202)
def apply(uid: RecordKey, body: ApplyEdition, background: BackgroundTasks, desk: Workdesk = Depends(local)):
    job, spawn = service.enqueue(desk, body, uid)
    if spawn:
        background.add_task(service.execute, desk, body)
    return job


@router.get(_FRAME + "/image", response_class=FileResponse, responses=_PNG)
def picture(uid: RecordKey, frame_id: RecordKey, digest: SourceKey, desk: Workdesk = Depends(local)):
    path = service.image_path(desk, uid, frame_id, digest)
    return FileResponse(path, media_type="image/png", headers=_NO_CACHE)


@router.get(_FRAME + "/thumbnail", response_class=Response, responses=_PNG)
def thumbnail(uid: RecordKey, frame_id: RecordKey, digest: SourceKey, desk: Workdesk = Depends(local)):
    path = service.image_path(desk, uid, frame_id, digest)
    with Image.open(path, formats=["PNG"]) as image:
        png, _, _ = thumbnail_png(image, max_width=256, max_height=256)
    return Response(png, media_type="image/png", headers=_NO_CACHE)


@router.post(_FRAME + "/ocr/{locale}", response_model=Recognized)
def read_text(uid: RecordKey, frame_id: RecordKey, digest: SourceKey, locale: Locale,
              desk: Workdesk = Depends(local)):
    return service.recognize(desk, uid, frame_id, digest, locale)


@router.post("/campaign-translations/quote", response_model=TextQuote)
def quote(body: TextBrief, desk: Workdesk = Depends(local)):
    return translate.quote(desk, body)


@router.post("/campaign-translations", response_model=TextResult, status_code=202)
def translate_once(body: TextOrder, background: BackgroundTasks, desk: Workdesk = Depends(local),
                   db: Database = Depends(get_db)):
    job, spawn = translate.enqueue(desk, db, body)
    if spawn:
        background.add_task(translate.execute, desk, db, job.id)
    return job


@router.get("/campaign-translations/{uid}", response_model=TextResult)
def translation(uid: RecordKey, desk: Workdesk = Depends(local)):
    row = desk.get("translation", uid)
    if not row:
        raise AppError(404, "TRANSLATION_NOT_FOUND", "找不到这条翻译记录，请检查本机任务")
    return translate.result(row)

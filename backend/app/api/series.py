"""Versioned series proofs within the authenticated, local workdesk."""

from __future__ import annotations

from fastapi import APIRouter, BackgroundTasks, Depends, File, Response, UploadFile

from app.api.deps import get_db
from app.api.workdesk import local
from app.api.workdesk_schema import ProblemResponse
from app.core.auth import require_auth
from app.models.db import Database
from app.services.launch import intent
from app.services.series import instructions, intake, projects, schema, sheets, studio
from app.services.workdesk import RecordKey, SourceKey, Workdesk

_local = Depends(local)
router = APIRouter(
    prefix="/api/v1/studio-batch/series",
    dependencies=[Depends(require_auth)],
    responses={
        n: {"model": ProblemResponse}
        for n in (400, 401, 402, 403, 404, 409, 413, 415, 422, 429, 500, 502, 503, 507)
    },
)


@router.post("/sheet", response_model=sheets.Sheet)
def read_sheet(file: UploadFile = File(...)):
    return sheets.parse(file.filename, file.file.read(sheets.MAX_FILE + 1))


@router.post("/import/preview", response_model=intake.Preview)
def show_import(body: intake.Batch, desk: Workdesk = _local):
    return intake.preview(desk, body)


@router.post("/import/apply", response_model=intake.Imported)
def save_import(body: intake.Import, desk: Workdesk = _local):
    return intake.commit(desk, body)


@router.post("/proof", response_model=schema.Trial)
def show_proof(body: schema.Probe, desk: Workdesk = _local):
    return studio.prove(desk, body)


@router.get("/presets", response_model=list[schema.StoredPreset])
def series_presets(desk: Workdesk = _local):
    return projects.library(desk)


@router.post("/presets", response_model=schema.StoredPreset)
def store_series_preset(body: schema.SavePreset, desk: Workdesk = _local):
    return projects.save_preset(desk, body)


@router.post("/outline", response_model=schema.Outline)
def series_outline(body: schema.Design, desk: Workdesk = _local):
    return projects.preflight(desk, body)


@router.get("/projects", response_model=list[schema.Summary])
def recent_series(plan: RecordKey, desk: Workdesk = _local):
    return projects.history(desk, plan)


@router.post("/projects", response_model=schema.Project)
def new_series(body: schema.Create, desk: Workdesk = _local):
    return projects.create(desk, body)


@router.get("/projects/{uid}", response_model=schema.Project)
def series_project(uid: RecordKey, desk: Workdesk = _local):
    return projects.detail(desk, uid)


@router.get("/projects/{uid}/takes/{unit}/{version}", response_model=schema.Take)
def series_version(uid: RecordKey, unit: RecordKey, version: int, desk: Workdesk = _local):
    return projects.take(desk, uid, unit, version)


@router.get(
    "/projects/{uid}/takes/{unit}/{version}/images/{digest}",
    response_class=Response,
    responses={
        200: {
            "content": {
                t: {"schema": {"type": "string", "format": "binary"}}
                for t in ("image/png", "image/jpeg", "image/webp")
            }
        }
    },
)
def series_full_image(
    uid: RecordKey, unit: RecordKey, version: int, digest: SourceKey, desk: Workdesk = _local
):
    raw, media = projects.rendered_bytes(desk, uid, unit, version, digest)
    return Response(
        content=raw,
        media_type=media,
        headers={"Cache-Control": "no-store", "X-Content-Type-Options": "nosniff"},
    )


@router.post("/projects/{uid}/start", response_model=schema.Project, status_code=202)
def series_start(uid: RecordKey, body: schema.Produce, tasks: BackgroundTasks, desk: Workdesk = _local):
    if projects.start(desk, uid, body):
        tasks.add_task(projects.produce, desk, uid, body.request_id)
    return projects.detail(desk, uid)


@router.post("/projects/{uid}/frame", response_model=schema.Rendered)
def series_frame(uid: RecordKey, body: schema.Inspect, desk: Workdesk = _local):
    return projects.view_frame(desk, uid, body)


@router.post("/projects/{uid}/stop", response_model=schema.Project)
def series_stop(uid: RecordKey, body: schema.Stop, desk: Workdesk = _local):
    projects.stop(desk, uid, body)
    return projects.detail(desk, uid)


@router.post("/projects/{uid}/ocr", response_model=schema.Project)
def series_ocr(uid: RecordKey, body: schema.InspectText, desk: Workdesk = _local):
    projects.inspect_words(desk, uid, body)
    return projects.detail(desk, uid)


@router.post("/projects/{uid}/notes", response_model=schema.Project)
def series_notes(uid: RecordKey, body: schema.Comment, desk: Workdesk = _local):
    projects.annotate(desk, uid, body)
    return projects.detail(desk, uid)


@router.post("/projects/{uid}/resolve", response_model=schema.Project)
def series_resolve(uid: RecordKey, body: schema.Resolve, desk: Workdesk = _local):
    projects.annotate(desk, uid, body, resolve=True)
    return projects.detail(desk, uid)


@router.post("/projects/{uid}/change", response_model=schema.Project)
def series_change(uid: RecordKey, body: schema.Tweak, desk: Workdesk = _local):
    projects.change(desk, uid, body)
    return projects.detail(desk, uid)


@router.post("/projects/{uid}/approve", response_model=schema.Project)
def series_approve(uid: RecordKey, body: schema.Produce, desk: Workdesk = _local):
    projects.approve(desk, uid, body)
    return projects.detail(desk, uid)


@router.post("/intent/quote", response_model=instructions.Quote)
def series_quote(body: intent.Command, desk: Workdesk = _local):
    return intent.quote(desk, body, instructions.SPEC)


@router.post("/intent", response_model=instructions.Result)
def series_advice(
    body: intent.Order, tasks: BackgroundTasks, desk: Workdesk = _local, db: Database = Depends(get_db)
):
    out, fresh = intent.enqueue(desk, db, body, instructions.SPEC)
    if fresh:
        tasks.add_task(intent.run, desk, db, out.id, instructions.SPEC)
    return out


@router.get("/intent/{uid}", response_model=instructions.Result)
def series_advice_record(uid: RecordKey, desk: Workdesk = _local):
    return intent.result(desk, uid, spec=instructions.SPEC)

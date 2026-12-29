"""Local loft studio: protected projects, review, packs and reusable scene sets."""

from __future__ import annotations

from fastapi import APIRouter, Depends, Response

from app.api.workdesk import local
from app.api.workdesk_schema import ProblemResponse
from app.core.auth import require_auth
from app.services.loft import model, store
from app.services.workdesk import RecordKey, Workdesk

router = APIRouter(
    prefix="/api/v1/studio-batch/loft",
    dependencies=[Depends(require_auth)],
    responses={
        status: {"model": ProblemResponse}
        for status in (400, 401, 403, 404, 409, 413, 415, 422, 500, 503, 507)
    },
)


@router.get("/projects", response_model=list[model.Summary])
def projects(desk: Workdesk = Depends(local)) -> list[model.Summary]:
    return store.summaries(desk)


@router.put("/projects/{uid}", response_model=model.State)
def save_project(uid: RecordKey, body: model.Save, desk: Workdesk = Depends(local)) -> model.State:
    return store.save(desk, uid, body)


@router.get("/projects/{uid}", response_model=model.State)
def project(uid: RecordKey, desk: Workdesk = Depends(local)) -> model.State:
    return store.state(store.project_row(desk, uid))


@router.get("/projects/{uid}/versions/{revision}", response_model=model.State)
def project_version(uid: RecordKey, revision: int, desk: Workdesk = Depends(local)) -> model.State:
    return store.version(desk, uid, revision)


@router.post("/projects/{uid}/review", response_model=model.State)
def review_project(uid: RecordKey, body: model.Review, desk: Workdesk = Depends(local)) -> model.State:
    return store.review(desk, uid, body)


@router.post("/projects/{uid}/packs", response_model=model.State)
def publish_pack(uid: RecordKey, body: model.PackOrder, desk: Workdesk = Depends(local)) -> model.State:
    return store.commit(desk, uid, body)


@router.get("/projects/{uid}/packs", response_model=list[model.Pack])
def pack_history(uid: RecordKey, desk: Workdesk = Depends(local)) -> list[model.Pack]:
    return store.packages(desk, uid)


@router.get(
    "/projects/{uid}/packs/{pid}",
    response_class=Response,
    responses={
        200: {"content": {"application/zip": {"schema": {"type": "string", "format": "binary"}}}}
    },
)
def download_pack(uid: RecordKey, pid: RecordKey, desk: Workdesk = Depends(local)) -> Response:
    return Response(
        store.archive(desk, uid, pid),
        media_type="application/zip",
        headers={"Cache-Control": "no-store"},
    )


@router.get("/sets", response_model=list[model.Kit])
def scene_sets(desk: Workdesk = Depends(local)) -> list[model.Kit]:
    return store.kits(desk)


@router.put("/sets/{uid}", response_model=model.Kit)
def save_scene_set(uid: RecordKey, body: model.SetSave, desk: Workdesk = Depends(local)) -> model.Kit:
    return store.save_kit(desk, uid, body)


@router.get("/sets/{uid}/versions/{revision}", response_model=model.Kit)
def scene_set_version(uid: RecordKey, revision: int, desk: Workdesk = Depends(local)) -> model.Kit:
    return store.kit_version(desk, uid, revision)

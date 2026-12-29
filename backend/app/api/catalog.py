"""Authenticated catalog. Query text stays in the body, never in request targets."""

from __future__ import annotations

from typing import Literal

from fastapi import APIRouter, BackgroundTasks, Depends, Path, Query, Response

from app.api.workdesk import local
from app.api.workdesk_schema import ProblemResponse
from app.core.auth import require_auth
from app.services import campaigns, catalog_actions, catalog_index, catalog_refs
from app.services.catalog_types import (
    CatalogCart,
    CatalogCartWrite,
    CatalogDetail,
    CatalogGroupChange,
    CatalogGrouping,
    CatalogPage,
    CatalogReceipt,
    CatalogReference,
    CatalogSearch,
    CatalogStart,
)
from app.services.workdesk import RecordKey, SourceKey, Workdesk

_local_desk = Depends(local)
router = APIRouter(
    prefix="/api/v1/studio-batch/catalog",
    dependencies=[Depends(require_auth)],
    responses={
        code: {"model": ProblemResponse} for code in (400, 401, 403, 404, 409, 413, 415, 422, 500, 503, 507)
    },
)


@router.post("/search", response_model=CatalogPage)
def catalog_search(body: CatalogSearch, desk: Workdesk = _local_desk):
    return catalog_index.search(desk, body)


@router.get("/products/{uid}", response_model=CatalogDetail)
def catalog_product(
    uid: RecordKey,
    shots: int = Query(0, ge=0),
    deliveries: int = Query(0, ge=0),
    matches: int = Query(0, ge=0),
    limit: int = Query(36, ge=1, le=100),
    include_profiles: bool = Query(False),
    desk: Workdesk = _local_desk,
):
    return catalog_index.detail(desk, uid, shots, deliveries, matches, limit, include_profiles=include_profiles)


@router.get(
    "/images/{selection_id}/{revision}/{candidate_id}/{digest}/{kind}",
    response_class=Response,
    responses={200: {"content": {"image/png": {"schema": {"type": "string", "format": "binary"}}}}},
)
def catalog_image(
    selection_id: RecordKey,
    candidate_id: RecordKey,
    digest: SourceKey,
    kind: Literal["thumbnail", "file"],
    revision: int = Path(ge=1),
    desk: Workdesk = _local_desk,
):
    ref = CatalogReference(
        selection_id=selection_id, revision=revision, candidate_id=candidate_id, sha256=digest
    )
    raw = catalog_refs.approved_image(desk, ref, kind == "thumbnail")
    return Response(raw, media_type="image/png", headers={"Cache-Control": "private, no-store"})


@router.post("/groups", response_model=CatalogGrouping)
def catalog_group(body: CatalogGroupChange, desk: Workdesk = _local_desk):
    return catalog_index.group(desk, body)


@router.get("/cart", response_model=CatalogCart)
def catalog_cart(desk: Workdesk = _local_desk):
    return catalog_actions.cart(desk)


@router.put("/cart", response_model=CatalogCart)
def catalog_update(body: CatalogCartWrite, desk: Workdesk = _local_desk):
    return catalog_actions.save_cart(desk, body)


@router.post("/actions", response_model=CatalogReceipt, status_code=202)
def catalog_action(body: CatalogStart, background: BackgroundTasks, desk: Workdesk = _local_desk):
    result, work = catalog_actions.handoff(desk, body)
    if work:
        background.add_task(campaigns.execute, desk, work)
    return result


@router.get("/actions/{request_id}", response_model=CatalogReceipt)
def catalog_receipt(request_id: RecordKey, desk: Workdesk = _local_desk):
    return catalog_actions.receipt(desk, request_id)

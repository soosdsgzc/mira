"""Local product lineups, without SKU or user names in URLs."""

from fastapi import APIRouter, Depends, Query

from app.api.workdesk import local
from app.api.workdesk_schema import ProblemResponse
from app.core.auth import require_auth
from app.services import final_delivery, finals
from app.services.catalog_types import CatalogReceipt
from app.services.final_types import FinalDetail, FinalPage, FinalQuery, FinalStart, FinalWrite
from app.services.workdesk import RecordKey, Workdesk

_local = Depends(local)
router = APIRouter(
    prefix="/api/v1/studio-batch/catalog/finals",
    dependencies=[Depends(require_auth)],
    responses={
        code: {"model": ProblemResponse} for code in (400, 401, 403, 404, 409, 413, 422, 500, 503, 507)
    },
)


@router.post("/search", response_model=FinalPage)
def final_search(body: FinalQuery, desk: Workdesk = _local):
    return finals.search(desk, body)


@router.post("/handoff", response_model=CatalogReceipt)
def start_final_delivery(body: FinalStart, desk: Workdesk = _local):
    return final_delivery.start(desk, body)


@router.get("/{unit}", response_model=FinalDetail)
def final_detail(
    unit: RecordKey,
    offset: int = Query(0, ge=0),
    limit: int = Query(40, ge=1, le=100),
    desk: Workdesk = _local,
):
    return finals.detail(desk, unit, offset, limit)


@router.put("/{unit}", response_model=FinalDetail)
def update_final(unit: RecordKey, body: FinalWrite, desk: Workdesk = _local):
    return finals.save(desk, unit, body)

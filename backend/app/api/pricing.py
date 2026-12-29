"""Price review shares the catalog's authenticated local workspace."""

from fastapi import APIRouter, BackgroundTasks, Depends

from app.api.workdesk import local
from app.api.workdesk_schema import ProblemResponse
from app.core.auth import require_auth
from app.services import campaigns, pricing_book, pricing_picks
from app.services.catalog_types import CatalogReceipt
from app.services.pricing_types import (
    PickWrite,
    PriceCopy,
    PriceDraft,
    PricePage,
    PricePicks,
    PricePreview,
    PriceQuery,
    PriceSave,
    PriceSaved,
)
from app.services.workdesk import Workdesk

_desk = Depends(local)
router = APIRouter(
    prefix="/api/v1/studio-batch/catalog/pricing",
    dependencies=[Depends(require_auth)],
    responses={
        code: {"model": ProblemResponse} for code in (400, 401, 403, 404, 409, 413, 415, 422, 500, 503, 507)
    },
)


@router.post("/search", response_model=PricePage)
def pricing_search(body: PriceQuery, desk: Workdesk = _desk):
    return pricing_book.query(desk, body)


@router.post("/preview", response_model=PricePreview)
def pricing_preview(body: PriceDraft, desk: Workdesk = _desk):
    return pricing_book.preview(desk, body)


@router.put("/targets", response_model=PriceSaved)
def pricing_save(body: PriceSave, desk: Workdesk = _desk):
    return pricing_book.save(desk, body)


@router.get("/picks", response_model=PricePicks)
def pricing_picks_get(desk: Workdesk = _desk):
    return pricing_picks.picks(desk)


@router.put("/picks", response_model=PricePicks)
def pricing_picks_save(body: PickWrite, desk: Workdesk = _desk):
    return pricing_picks.save_picks(desk, body)


@router.post("/copies", response_model=CatalogReceipt, status_code=202)
def pricing_copy(body: PriceCopy, background: BackgroundTasks, desk: Workdesk = _desk):
    result, work = pricing_picks.handoff(desk, body)
    if work:
        background.add_task(campaigns.execute, desk, work)
    return result

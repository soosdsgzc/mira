"""Authenticated local delivery workflow. No upload, publishing or model routes."""
from __future__ import annotations

from fastapi import APIRouter, BackgroundTasks, Depends, Path, Query
from fastapi.responses import FileResponse, Response

from app.api.workdesk import local
from app.api.workdesk_schema import ProblemResponse
from app.core.auth import require_auth
from app.services import deliveries as service, delivery_packages
from app.services.delivery_types import (
    DeliveryConfirm, DeliveryDetail, DeliveryFile, DeliveryList, NewDelivery,
)
from app.services.workdesk import RecordKey, Workdesk

router = APIRouter(
    prefix="/api/v1/studio-batch",
    dependencies=[Depends(require_auth)],
    responses={code: {"model": ProblemResponse}
               for code in (400, 401, 403, 404, 409, 413, 415, 422, 500, 503, 507)},
)
_NO_STORE = {"Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff"}


@router.get("/deliveries", response_model=DeliveryList)
def list_deliveries(offset: int = Query(0, ge=0), limit: int = Query(40, ge=1, le=100),
                    desk: Workdesk = Depends(local)):
    return service.shelf(desk, offset, limit)


@router.post("/deliveries", response_model=DeliveryDetail, status_code=202)
def check_delivery(body: NewDelivery, background: BackgroundTasks, desk: Workdesk = Depends(local)):
    job, start = service.enqueue(desk, body)
    if start:
        background.add_task(service.execute, desk, job.id)
    return job


@router.get("/deliveries/{uid}", response_model=DeliveryDetail)
def get_delivery(uid: RecordKey, desk: Workdesk = Depends(local)):
    return service.detail(desk, uid)


@router.get("/deliveries/{uid}/images/{number}", response_class=Response,
            responses={200: {"content": {"image/png": {}}}})
def delivery_preview(uid: RecordKey, number: int = Path(ge=1, le=1200), desk: Workdesk = Depends(local)):
    return Response(service.preview(desk, uid, number), media_type="image/png", headers=_NO_STORE)


@router.post("/deliveries/{uid}/confirm", response_model=DeliveryDetail, status_code=202)
def confirm_delivery(uid: RecordKey, body: DeliveryConfirm, background: BackgroundTasks, desk: Workdesk = Depends(local)):
    job, start = service.confirm(desk, uid, body)
    if start:
        background.add_task(service.execute, desk, uid, packing=True)
    return job


@router.post("/deliveries/{uid}/cancel", response_model=DeliveryDetail)
def cancel_delivery(uid: RecordKey, desk: Workdesk = Depends(local)):
    return service.cancel(desk, uid)


@router.get("/delivery-files/{uid}", response_model=DeliveryFile)
def delivery_file_meta(uid: RecordKey, desk: Workdesk = Depends(local)):
    return delivery_packages.download(desk, uid)[0]


@router.get("/delivery-files/{uid}/file", response_class=FileResponse,
            responses={200: {"content": {"application/zip": {}}}})
def delivery_download(uid: RecordKey, desk: Workdesk = Depends(local)):
    meta, path = delivery_packages.download(desk, uid)
    return FileResponse(path, filename=meta.download_name, media_type="application/zip", headers=_NO_STORE)

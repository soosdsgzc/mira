"""Optional text-only parsing for loft instructions.

Only structured layout hints are produced; no photo, product record, price or
job is sent or created. A paid call always needs a quote, explicit values and
confirmation, is recorded once and is never replayed automatically.
"""

from __future__ import annotations

from fastapi import APIRouter, BackgroundTasks, Depends

from app.api.deps import get_db
from app.api.workdesk import local
from app.api.workdesk_schema import ProblemResponse
from app.core.auth import require_auth
from app.models.db import Database
from app.services.launch import intent
from app.services.loft import instructions
from app.services.workdesk import RecordKey, Workdesk

router = APIRouter(
    prefix="/api/v1/studio-batch/loft/intent",
    dependencies=[Depends(require_auth)],
    responses={
        n: {"model": ProblemResponse}
        for n in (400, 401, 402, 403, 404, 409, 413, 415, 422, 429, 500, 502, 503, 507)
    },
)


@router.post("/quote", response_model=instructions.Quote)
def loft_quote(body: intent.Command, desk: Workdesk = Depends(local)):
    return intent.quote(desk, body, instructions.SPEC)


@router.post("", response_model=instructions.Result)
def loft_advice(
    body: intent.Order,
    tasks: BackgroundTasks,
    desk: Workdesk = Depends(local),
    db: Database = Depends(get_db),
):
    out, fresh = intent.enqueue(desk, db, body, instructions.SPEC)
    if fresh:
        tasks.add_task(intent.run, desk, db, out.id, instructions.SPEC)
    return out


@router.get("/{uid}", response_model=instructions.Result)
def loft_advice_record(uid: RecordKey, desk: Workdesk = Depends(local)):
    return intent.result(desk, uid, spec=instructions.SPEC)

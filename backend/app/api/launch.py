"""Local launch planning and reviewed storefront deliveries."""

from __future__ import annotations

from typing import Literal

from fastapi import APIRouter, BackgroundTasks, Depends, Query

from app.api.deps import get_db
from app.api.workdesk import local
from app.api.workdesk_schema import ProblemResponse
from app.core.auth import require_auth
from app.models.db import Database
from app.services.launch import amend, art, board, intent, packages, runs, types
from app.services.workdesk import Media, RecordKey, Workdesk

_local = Depends(local)
_db = Depends(get_db)
router = APIRouter(
    prefix="/api/v1/studio-batch/launch",
    dependencies=[Depends(require_auth)],
    responses={
        n: {"model": ProblemResponse}
        for n in (400, 401, 402, 403, 404, 409, 413, 415, 422, 429, 500, 502, 503, 507)
    },
)


@router.get("/schemes", response_model=list[types.PlanRead])
def list_plans(desk: Workdesk = _local):
    return board.schemes(desk)


@router.put("/schemes/{plan}", response_model=types.PlanRead)
def write_plan(plan: RecordKey, body: types.PlanWrite, desk: Workdesk = _local):
    return board.update_scheme(desk, plan, body)


@router.post("/cards", response_model=types.CardRead)
def update_card(body: types.CardWrite, desk: Workdesk = _local):
    return board.save_card(desk, body)


@router.post("/board", response_model=types.Board)
def lookup(body: types.BoardQuery, desk: Workdesk = _local):
    return board.search(desk, body)


@router.get("/schemes/{plan}/products/{unit}", response_model=types.LaunchProduct)
def product(plan: RecordKey, unit: RecordKey, desk: Workdesk = _local):
    return board.product(desk, plan, unit)


@router.put("/schemes/{plan}/products/{unit}", response_model=types.LaunchProduct)
def write_product(plan: RecordKey, unit: RecordKey, body: types.EditionWrite, desk: Workdesk = _local):
    return board.save(desk, plan, unit, body)


@router.get("/schemes/{plan}/products/{unit}/{kind}/{uid}", response_model=types.Snapshot)
def read_part(
    plan: RecordKey,
    unit: RecordKey,
    kind: Literal["page", "copy", "version"],
    uid: RecordKey,
    revision: int = Query(ge=1),
    desk: Workdesk = _local,
):
    return board.snapshot(desk, plan, unit, kind, uid, revision)


@router.post("/art", response_model=types.Preview)
def show_art(body: types.Inspect, desk: Workdesk = _local):
    board.scheme(desk, body.plan)
    return art.inspect(desk, body)


@router.post("/reference", response_model=Media)
def use_art(body: types.StageArt, desk: Workdesk = _local):
    return board.stage_art(desk, body)


@router.post("/revisions/preview", response_model=amend.Diff)
def preview_change(body: amend.Change, desk: Workdesk = _local):
    return amend.preview(desk, body)


@router.post("/revisions/apply", response_model=amend.Saved)
def save_change(body: amend.Commit, desk: Workdesk = _local):
    return amend.commit(desk, body)


@router.get("/packages", response_model=list[packages.PackBrief])
def history(plan: RecordKey | None = None, desk: Workdesk = _local):
    return packages.history(desk, plan)


@router.post("/packages", response_model=packages.PackBrief)
def prepare_pack(body: packages.Prepare, background: BackgroundTasks, desk: Workdesk = _local):
    job, created = packages.prepare(desk, body)
    if created:
        background.add_task(packages.run, desk, job.id)
    return job


@router.get("/packages/{uid}", response_model=packages.Job)
def get_pack(uid: RecordKey, desk: Workdesk = _local):
    return packages.detail(desk, uid)


@router.get("/packages/{uid}/sample", response_model=packages.Sample)
def pack_preview(uid: RecordKey, index: int = Query(ge=0), desk: Workdesk = _local):
    return packages.sample(desk, uid, index)


@router.post("/packages/{uid}/confirm", response_model=packages.PackBrief)
def publish_pack(uid: RecordKey, body: packages.Confirm, background: BackgroundTasks, desk: Workdesk = _local):
    job, created = packages.confirm(desk, uid, body)
    if created:
        background.add_task(packages.run, desk, uid)
    return job


@router.post("/packages/{uid}/cancel", response_model=packages.PackBrief)
def cancel_pack(uid: RecordKey, desk: Workdesk = _local):
    return packages.stop(desk, uid)


@router.post("/intent/quote", response_model=intent.IntentQuote)
def quote_text(body: intent.Command, desk: Workdesk = _local):
    return intent.quote(desk, body)


@router.post("/intent", response_model=intent.Result)
def propose_text(body: intent.Order, background: BackgroundTasks, desk: Workdesk = _local, db: Database = _db):
    result, created = intent.enqueue(desk, db, body)
    if created:
        background.add_task(intent.run, desk, db, result.id)
    return result


@router.get("/intent/{uid}", response_model=intent.Result)
def read_text(uid: RecordKey, desk: Workdesk = _local):
    return intent.result(desk, uid)


@router.get("/runs", response_model=list[runs.RunSummary])
def list_runs(plan: RecordKey, desk: Workdesk = _local):
    return runs.history(desk, plan)


@router.post("/runs/outline", response_model=runs.Outline)
def review_scope(body: runs.Inquiry, desk: Workdesk = _local):
    return runs.outline(desk, body)


@router.post("/runs", response_model=runs.Work)
def plan_run(body: runs.Create, desk: Workdesk = _local):
    return runs.create(desk, body)


@router.get("/runs/{uid}", response_model=runs.Work)
def get_run(uid: RecordKey, desk: Workdesk = _local):
    return runs.detail(desk, uid)


@router.post("/runs/{uid}/estimate", response_model=runs.RunQuote)
def price_run(uid: RecordKey, body: runs.Select, desk: Workdesk = _local, db: Database = _db):
    return runs.estimate(desk, db, uid, body)


@router.post("/runs/{uid}/start", response_model=runs.Work)
def start_run(uid: RecordKey, body: runs.Start, desk: Workdesk = _local, db: Database = _db):
    return runs.start(desk, db, uid, body)


@router.post("/runs/{uid}/sync", response_model=runs.Work)
def sync_run(uid: RecordKey, desk: Workdesk = _local, db: Database = _db):
    return runs.sync(desk, db, uid)


@router.post("/runs/{uid}/decide", response_model=runs.Work)
def review_run(uid: RecordKey, body: runs.RunDecision, desk: Workdesk = _local):
    return runs.decide(desk, uid, body)


@router.post("/runs/{uid}/cancel", response_model=runs.Work)
def stop_run(uid: RecordKey, body: runs.Stop, desk: Workdesk = _local, db: Database = _db):
    return runs.cancel(desk, db, uid, body)

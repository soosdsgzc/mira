"""Local event studio. All edits and approvals use an optimistic revision."""

from fastapi import APIRouter, BackgroundTasks, Depends, Response

from app.api.deps import get_db
from app.api.workdesk import local
from app.api.workdesk_schema import ProblemResponse
from app.core.auth import require_auth
from app.models.db import Database
from app.services.events import instructions, model, store
from app.services.images import inspect_image_bytes
from app.services.launch import art, board, intent
from app.services.series import schema, studio
from app.services.workdesk import RecordKey, SourceKey, Strict, Workdesk

_local = Depends(local)
router = APIRouter(
    prefix="/api/v1/studio-batch/events",
    dependencies=[Depends(require_auth)],
    responses={
        n: {"model": ProblemResponse}
        for n in (400, 401, 402, 403, 404, 409, 413, 415, 422, 429, 500, 502, 503, 507)
    },
)


class Option(Strict):
    unit: RecordKey
    sku: str
    name: str
    stamp: str
    photos: list[SourceKey]
    shots: int


class Photo(Strict):
    stamp: SourceKey
    index: int
    confirmed: bool


class Subject(Strict):
    image: SourceKey
    method: str


class Kit(Strict):
    id: RecordKey
    revision: int
    updated: str
    data: model.Brand


@router.get("/options", response_model=list[Option])
def choices(desk: Workdesk = _local):
    with desk.session() as con:
        con.execute("BEGIN")
        v = board.View(desk, con, board.DEFAULT)
        items = []
        for unit in sorted(v.units()):
            item = v.build(unit)
            if item:
                card = item.profile.card
                items.append(
                    Option(
                        unit=unit,
                        sku=card.sku,
                        name=card.name,
                        stamp=item.row.stamp,
                        photos=[p.key for p in card.photos],
                        shots=len(item.shots),
                    )
                )
        return sorted(items, key=lambda o: o.sku)


@router.post("/options/{unit}", response_model=Subject)
def stage_approved(unit: RecordKey, body: Photo, desk: Workdesk = _local):
    board.require(body.confirmed)
    with desk.session() as con:
        item = board.View(desk, con, board.DEFAULT).checked(
            board.Pin(unit=unit, stamp=body.stamp)
        )
        if not 0 <= body.index < len(item.shots):
            raise board.stale()
        pic = board.Art(ref=item.shots[body.index].ref)
        raw = art.read(desk, pic, art.resolve(desk, con, unit, pic, force=True))
    info = inspect_image_bytes(raw)
    return Subject(
        image=desk.stage(raw, "活动参考." + info.ext, info.media_type).key,
        method="approved",
    )


@router.post("/cut", response_model=Subject)
def cut_subject(body: schema.Cut, desk: Workdesk = _local):
    if not body.source:
        raise board.missing()
    image = studio.original(desk, body.source)
    tile, method, _ = studio.foreground(
        image, body, studio.protected_layer(desk, image, body)
    )
    return Subject(image=studio.save_image(desk, tile), method=method)


@router.get("/brands", response_model=list[Kit])
def brands(desk: Workdesk = _local):
    return desk.recent(store.BRAND, 500)


@router.put("/brands/{uid}", response_model=Kit)
def brand(uid: RecordKey, body: model.BrandSave, desk: Workdesk = _local):
    store.verify_brand(desk, body.brand)
    return desk.put(store.BRAND, uid, body.brand.model_dump(), body.revision)


@router.get("/projects", response_model=list[model.Summary])
def recent(desk: Workdesk = _local):
    return store.summaries(desk)


@router.put("/projects/{uid}", response_model=model.State)
def save(uid: RecordKey, body: model.Save, desk: Workdesk = _local):
    return store.save(desk, uid, body)


@router.get("/projects/{uid}", response_model=model.State)
def detail(uid: RecordKey, desk: Workdesk = _local):
    return store.state(store.read(desk, uid))


@router.get("/projects/{uid}/versions/{version}", response_model=model.State)
def history(uid: RecordKey, version: int, desk: Workdesk = _local):
    return store.version(desk, uid, version)


@router.post("/projects/{uid}/review", response_model=model.State)
def review(uid: RecordKey, body: model.Review, desk: Workdesk = _local):
    return store.review(desk, uid, body)


@router.post("/projects/{uid}/packs", response_model=model.State)
def publish(uid: RecordKey, body: model.Pack, desk: Workdesk = _local):
    return store.commit(desk, uid, body)


@router.get("/projects/{uid}/packs", response_model=list[model.Receipt])
def receipts(uid: RecordKey, desk: Workdesk = _local):
    return store.packages(desk, uid)


@router.get(
    "/projects/{uid}/packs/{pid}",
    response_class=Response,
    responses={
        200: {
            "content": {
                "application/zip": {"schema": {"type": "string", "format": "binary"}}
            }
        }
    },
)
def retrieve(uid: RecordKey, pid: RecordKey, desk: Workdesk = _local):
    return Response(
        store.archive(desk, uid, pid),
        media_type="application/zip",
        headers={"Cache-Control": "no-store"},
    )


@router.post("/intent/quote", response_model=instructions.Quote)
def event_quote(body: intent.Command, desk: Workdesk = _local):
    return intent.quote(desk, body, instructions.SPEC)


@router.post("/intent", response_model=instructions.Result)
def event_advice(
    body: intent.Order,
    tasks: BackgroundTasks,
    desk: Workdesk = _local,
    db: Database = Depends(get_db),
):
    out, fresh = intent.enqueue(desk, db, body, instructions.SPEC)
    if fresh:
        tasks.add_task(intent.run, desk, db, out.id, instructions.SPEC)
    return out


@router.get("/intent/{uid}", response_model=instructions.Result)
def event_advice_record(uid: RecordKey, desk: Workdesk = _local):
    return intent.result(desk, uid, spec=instructions.SPEC)

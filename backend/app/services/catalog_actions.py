"""Optimistic cart edits and idempotent hand-off into the established workspaces."""

from __future__ import annotations

from app.core.errors import AppError
from app.services import campaigns, templates
from app.services.campaign_types import NewCampaign
from app.services.catalog_refs import changed, intact, key, resolve
from app.services.catalog_types import (
    CatalogCart,
    CatalogCartWrite,
    CatalogLine,
    CatalogReceipt,
    CatalogShot,
    CatalogStart,
)
from app.services.workdesk import Workdesk


def _cart(desk: Workdesk, con) -> tuple[int, list[CatalogShot]]:
    row = desk.get("catalog_cart", "active", con)
    if not row:
        return 0, []
    return row["revision"], [CatalogShot.model_validate(v) for v in row["data"]["items"]]


def cart(desk: Workdesk) -> CatalogCart:
    with desk.session() as con:
        con.execute("BEGIN")
        revision, items = _cart(desk, con)
        live = resolve(desk, con, [i.ref for i in items], soft=True)
    return _lines(desk, revision, items, live)


def _lines(desk: Workdesk, revision: int, items: list[CatalogShot], live: list) -> CatalogCart:
    return CatalogCart(
        revision=revision,
        lines=[
            CatalogLine(
                ref=item.ref,
                item=item,
                valid=(result is not None and item == result[0] and intact(desk, result[1])),
            )
            for item, result in zip(items, live, strict=True)
        ],
    )


def save_cart(desk: Workdesk, req: CatalogCartWrite) -> CatalogCart:
    with desk.session(write=True) as con:
        revision, previous = _cart(desk, con)
        if req.items != [i.ref for i in previous] and revision != req.revision:
            raise AppError(409, "CART_CHANGED", "另一窗口更新了已选清单，请刷新后继续")
        old = {(i.ref.selection_id, i.ref.candidate_id): i for i in previous}
        selected = []
        # Obsolete entries may only be kept or removed. They can never be submitted.
        live = resolve(desk, con, req.items, soft=True)
        for ref, result in zip(req.items, live, strict=True):
            item = result[0] if result else old.get((ref.selection_id, ref.candidate_id))
            if not item or item.ref != ref:
                raise changed()
            selected.append(item)
        if selected != previous:
            saved = desk.put(
                "catalog_cart", "active", {"items": [i.model_dump() for i in selected]}, revision, con
            )
            revision = saved["revision"]
    return _lines(desk, revision, selected, live)


def _existing(desk: Workdesk, con, req: CatalogStart, uid: str) -> dict | None:
    existing = desk.get("catalog_set", uid, con)
    if existing and existing["data"]["request"] != req.model_dump():
        raise AppError(409, "ID_CONFLICT", "本次编号已用于另一份清单，请重新核对")
    return existing


def _ready(desk: Workdesk, con, req: CatalogStart) -> tuple[list[CatalogShot], list[dict]]:
    revision, selected = _cart(desk, con)
    if revision != req.revision:
        raise AppError(409, "CART_CHANGED", "已选范围已变化，请先刷新并核对")
    if not selected:
        raise AppError(422, "EMPTY_CART", "请先勾选有效通过稿")
    live = resolve(desk, con, [i.ref for i in selected])
    if selected != [result[0] for result in live]:
        raise changed()
    return selected, [result[1] for result in live]


def _freeze(desk: Workdesk, req: CatalogStart) -> dict:
    uid = key("catalog-set", req.request_id)
    with desk.session() as con:
        con.execute("BEGIN")
        if existing := _existing(desk, con, req, uid):
            return existing
        snapshot, files = _ready(desk, con, req)
    # Streaming a large batch must not hold the SQLite write lock. Recheck the
    # exact ordered cart, approval revisions and owner after the file checks.
    if not all(intact(desk, c, force=True) for c in files):
        raise changed()
    with desk.session(write=True) as con:
        if existing := _existing(desk, con, req, uid):
            return existing
        if templates._get_selection(desk, uid, con) or desk.get("campaign_job", uid, con):
            raise AppError(409, "ID_CONFLICT", "请求编号已被占用，请重新操作")
        selected, current = _ready(desk, con, req)
        if selected != snapshot or current != files:
            raise changed()
        n = len({i.unit for i in selected})
        lead = selected[0].name.strip() or selected[0].sku or "商品"
        label = lead[:48] + (f" 等 {n} 件" if n > 1 else "")
        return desk.put(
            "catalog_set",
            uid,
            {
                "name": label + (" · 改图副本" if req.action == "campaign" else " · 商品交付"),
                "request": req.model_dump(),
                "refs": [i.ref.model_dump() for i in selected],
                "units": [i.unit for i in selected],
            },
            0,
            con,
        )


def receipt(desk: Workdesk, request_id: str) -> CatalogReceipt:
    uid = key("catalog-set", request_id)
    row = desk.get("catalog_set", uid)
    if not row:
        raise AppError(404, "ACTION_MISSING", "尚未找到这次操作，请核对已选清单")
    body = row["data"]
    campaign_id = None
    if body["request"]["action"] == "campaign":
        job = desk.get("campaign_job", uid)
        if not job:
            raise AppError(409, "ACTION_PENDING", "改图副本尚未提交，可继续本次操作")
        campaign_id = job["data"]["campaign_id"]
    return CatalogReceipt(
        id=uid,
        action=body["request"]["action"],
        count=len(body["refs"]),
        name=body["name"],
        campaign_id=campaign_id,
    )


def handoff(desk: Workdesk, req: CatalogStart) -> tuple[CatalogReceipt, NewCampaign | None]:
    row = _freeze(desk, req)
    work = None
    if req.action == "campaign":
        action = NewCampaign(
            request_id=row["id"],
            name=row["data"]["name"],
            source="catalog",
            source_id=row["id"],
            source_revision=row["revision"],
        )
        _, created = campaigns.enqueue(desk, action)
        if created:
            work = action
    return receipt(desk, req.request_id), work

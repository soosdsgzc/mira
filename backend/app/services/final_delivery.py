"""Freeze whole SKU lineups. Revalidate on every proof before confirmation."""

from __future__ import annotations

from app.core.errors import AppError
from app.services import catalog_actions, catalog_refs, pricing_rules, templates
from app.services.catalog_types import MAX_PICKS, CatalogReceipt, CatalogShot
from app.services.final_types import FinalStart
from app.services.finals import PLAN
from app.services.workdesk import Workdesk


def changed():
    return AppError(409, "FINAL_STALE", "定稿、通过状态、图片或目标价有更新，请回商品定稿复核")


def _ordered(desk, con, plans):
    expected = []
    positions = []
    _, targets, _ = pricing_rules.book(desk, con)
    for plan in plans:
        row = desk.get(PLAN, plan["id"], con)
        if not row or row["revision"] != plan["revision"] or not row["data"]["shots"]:
            raise changed()
        data = row["data"]
        if targets.get(data["sku"], "") != data["target"]:
            raise changed()
        if len(expected) + len(data["shots"]) > MAX_PICKS:
            raise AppError(422, "FINAL_LIMIT", f"本次定稿超过 {MAX_PICKS} 张，请分批交付")
        for n, raw in enumerate(data["shots"], 1):
            item = CatalogShot.model_validate(raw)
            if item.unit != plan["id"] or item.sku != data["sku"]:
                raise changed()
            expected.append(item)
            positions.append(n)
    return expected, positions


def resolved(desk, con, body):
    selected, positions = _ordered(desk, con, body["finals"])
    refs = [s.ref for s in selected]
    if "refs" in body and [r.model_dump() for r in refs] != body["refs"]:
        raise changed()
    live = catalog_refs.resolve(desk, con, refs, soft=True)
    if any(
        not e or e[0] != s or not catalog_refs.intact(desk, e[1]) for e, s in zip(live, selected, strict=True)
    ):
        raise changed()
    return live, positions


def _repeat(desk, con, uid, req):
    prior = desk.get("catalog_set", uid, con)
    if prior and prior["data"]["request"] != req:
        raise AppError(409, "ID_CONFLICT", "这个编号已用于另一份清单，请重新操作")
    return prior


def start(desk: Workdesk, body: FinalStart) -> CatalogReceipt:
    uid = catalog_refs.key("catalog-set", body.request_id)
    request = {"action": "delivery", **body.model_dump()}
    seed = {"finals": request["plans"]}
    with desk.session() as con:
        con.execute("BEGIN")
        if _repeat(desk, con, uid, request):
            return catalog_actions.receipt(desk, body.request_id)
        initial, _ = resolved(desk, con, seed)
    if not all(catalog_refs.intact(desk, e[1], force=True) for e in initial):
        raise changed()
    with desk.session(write=True) as con:
        if not _repeat(desk, con, uid, request):
            if templates._get_selection(desk, uid, con) or desk.get("campaign_job", uid, con):
                raise AppError(409, "ID_CONFLICT", "编号已被占用，请重新操作")
            current, _ = resolved(desk, con, seed)
            if initial != current:
                raise changed()
            items = [entry[0] for entry in current]
            count = len(body.plans)
            name = (items[0].name.strip() or items[0].sku)[:48]
            desk.put(
                "catalog_set",
                uid,
                {
                    **seed,
                    "request": request,
                    "name": name + (f" 等 {count} 件" if count > 1 else "") + " · 商品定稿",
                    "refs": [s.ref.model_dump() for s in items],
                    "units": [s.unit for s in items],
                },
                0,
                con,
            )
    return catalog_actions.receipt(desk, body.request_id)

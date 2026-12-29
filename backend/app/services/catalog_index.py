"""An on-demand catalog over existing immutable approvals and completed deliveries.

No migration, library truncation or re-import. Only the small projection is cached,
never image bytes. A revision signature is checked inside a read transaction.
"""

from __future__ import annotations

import json
import unicodedata
from collections import defaultdict
from dataclasses import dataclass, field

from app.core.errors import AppError
from app.services.catalog_refs import available, describe, eligible, frames_for, key, product_id
from app.services.catalog_types import (
    CatalogDelivery,
    CatalogDeliveryFocus,
    CatalogDetail,
    CatalogGroupChange,
    CatalogGrouping,
    CatalogPage,
    CatalogProduct,
    CatalogSearch,
    CatalogShot,
)
from app.services.delivery_layout import _amount
from app.services.pricing_rules import layer_issue
from app.services.workdesk import Workdesk


def _normal(value: str) -> str:
    return " ".join(unicodedata.normalize("NFKC", value).casefold().split())


def _values(values, compare=str) -> list[str]:
    result = {}
    for value in values:
        if value and value.strip():
            result.setdefault(compare(value.strip()), value.strip())
    return list(result.values())


@dataclass
class _Bucket:
    # The profile projection contains no prices, notes, or approved assets.
    profiles: list[tuple[str, str, str, str | None]] = field(default_factory=list)
    shots: list[CatalogShot] = field(default_factory=list)
    price_issues: dict[tuple[str, str], str] = field(default_factory=dict)
    assets: dict[tuple[str, str], dict[str, str]] = field(default_factory=dict)
    # Delivery metadata is shared across its products. Store one source, not one per size.
    history: list[tuple[dict, dict, int]] = field(default_factory=list)

    def add(self, part: _Bucket) -> None:
        self.profiles.extend(part.profiles)
        self.shots.extend(part.shots)
        self.history.extend(part.history)

    def summarize(self, uid: str, members: int) -> tuple[CatalogProduct, list[CatalogDelivery]]:
        self.shots.sort(key=lambda s: s.updated, reverse=True)
        self.history.sort(key=lambda h: h[0]["updated"], reverse=True)
        groups = defaultdict(list)
        for record, source, number in self.history:
            groups[record["id"]].append((record, source, number))
        history = []
        for entries in groups.values():
            record, head, first = entries[0]
            products = {s["product"] for _, s, _ in entries}
            files = record["files"] if head.get("launch") else [
                m
                for m in record["files"]
                if m["product"] in products or not m["product"] and record["products"] == 1
            ]
            history.append(
                CatalogDelivery(
                    id=record["id"],
                    updated=record["updated"],
                    name=record["name"],
                    number=first,
                    count=sum(s.get("count", len(record["targets"])) for _, s, _ in entries),
                    launch=head.get("launch"),
                    format=record["format"],
                    targets=record["targets"],
                    skus=_values(s["sku"] for _, s, _ in entries),
                    prices=_values([s["price"] for _, s, _ in entries], _amount),
                    files=files,
                )
            )
        names = _values(
            [p[1] for p in self.profiles] + [s.name for s in self.shots]
            + [s["title"] for _, s, _ in self.history], _normal,
        )
        skus = _values(
            [p[0] for p in self.profiles] + [s.sku for s in self.shots] + [s["sku"] for _, s, _ in self.history]
        )
        prices = _values((s.price for s in self.shots), _amount)
        latest = history[0] if history else None
        cover = self.shots[0] if self.shots else None
        return CatalogProduct(
            id=uid,
            name=next(iter(names), skus[0] if skus else "未命名商品"),
            skus=skus,
            names=names,
            prices=prices,
            updated=max(cover.updated if cover else "", latest.updated if latest else "",
                        max((p[2] for p in self.profiles), default="")),
            has_profile=bool(self.profiles),
            reference=self.profiles[0][3] if members == 1 and self.profiles else None,
            approved=len(self.shots),
            batches=len({s.ref.selection_id for s in self.shots}),
            delivered=len(groups),
            aliases=members,
            similar=0,
            cover=cover,
            latest=latest,
        ), history


def _units(desk: Workdesk, con, include_profiles=False) -> dict[str, _Bucket]:
    result = defaultdict(_Bucket)
    origins = {}
    for sid, rev, stamp, raw in con.execute(
        "SELECT id,rev,updated,body FROM entries WHERE kind IN ('selection','campaign_selection') "
        "ORDER BY updated DESC, rowid DESC"
    ):
        data = json.loads(raw)
        current = eligible(desk, data, con)
        frames = frames_for(desk, data, con) if current else {}
        row = {"id": sid, "revision": rev, "updated": stamp, "data": data}
        for c in data["candidates"]:
            if not (c.get("sku_id") or "").strip():
                origins[sid, c["id"]] = product_id(sid, c)
            frame = frames.get(c["id"], {})
            if current and available(c, data, frame):
                shot = describe(row, c, frame)
                result[shot.unit].shots.append(shot)
                result[shot.unit].assets[(sid, c["id"])] = {"relpath": c["relpath"], "sha256": c["sha256"]}
                result[shot.unit].price_issues[(sid, c['id'])] = layer_issue(c, frame)

    for uid, updated, raw, sources in con.execute(
        """SELECT d.id,d.updated,d.body,json_extract(p.body,'$.sources')
               FROM entries d JOIN entries p ON p.kind='delivery_proof' AND p.id=d.id
               WHERE d.kind='delivery' AND json_extract(d.body,'$.status')='succeeded'
               ORDER BY d.updated DESC,d.rowid DESC"""
    ):
        data = json.loads(raw)
        sid = data["request"]["selection_id"]
        settings = data["request"]["settings"]
        record = {
            "id": uid,
            "updated": updated,
            "name": data["name"],
            "products": data["products"],
            "files": data["files"],
            "format": settings["format"],
            "targets": settings["targets"],
        }
        for i, src in enumerate(json.loads(sources)):
            if src["sku"]:
                unit = key("sku", src["sku"].strip())
            else:
                unit = (
                    src.get("catalog_unit")
                    or origins.get((sid, src["candidate_id"]))
                    or key("old-product", uid, str(src["product"]))
                )
            result[unit].history.append((record, src, 1 + i * len(settings["targets"])))
    # The immutable launch ledger contains only SKUs actually delivered in
    # this pack. A delta must not move the last delivery date of other SKUs.
    for uid, updated, raw in con.execute(
        "SELECT id,updated,body FROM entries WHERE kind='launch_history' ORDER BY updated DESC,rowid DESC"
    ):
        data = json.loads(raw)
        rows = data.pop("rows")
        record = {**data,"id":uid,"updated":updated,"products":len(rows)}
        for src in rows:
            result[key("sku",src["sku"])].history.append((record,src,src["number"]))
    if include_profiles:
        for uid, updated, sku, title, cover in con.execute(
            """SELECT id, updated, json_extract(body,'$.sku'), json_extract(body,'$.name'),
                      json_extract(body,'$.photos[0].key') FROM entries
               WHERE kind='launch_profile' ORDER BY updated DESC, rowid DESC"""
        ):
            if uid == key("sku", sku):
                result[uid].profiles.append((sku, title, updated, cover))
    return result


class _Index:
    def __init__(self, desk: Workdesk, con, include_profiles=False):
        self.units = _units(desk, con, include_profiles)
        # The chosen cover belongs to a SKU, independently of display-only grouping.
        covers = {
            uid: json.loads(raw) for uid, raw in con.execute(
                "SELECT id,json_extract(body,'$.shots[0].ref') FROM entries WHERE kind='final_plan'"
            ) if raw
        }
        self.pins = {
            uid: shot for uid, ref in covers.items() if uid in self.units
            for shot in self.units[uid].shots if shot.ref.model_dump() == ref
        }
        saved = desk.get("catalog_groups", "local", con)
        self.revision = saved["revision"] if saved else 0
        self.groups = saved["data"]["groups"] if saved else []
        owners = {part: group[0] for group in self.groups for part in group}
        members = {group[0]: len(group) for group in self.groups}
        self.parts = defaultdict(list)
        for unit in self.units:
            self.parts[owners.get(unit, unit)].append(unit)
        self.products: dict[str, CatalogProduct] = {}
        self.buckets = {}
        self.history = {}
        self.by_name = defaultdict(set)
        self.terms = {}
        for uid, parts in self.parts.items():
            bucket = _Bucket()
            for part in parts:
                bucket.add(self.units[part])
            # Retracting the last live approval in one member must not hide the split action.
            product, history = bucket.summarize(uid, members.get(uid, len(parts)))
            if len(parts) == 1 and parts[0] in self.pins:
                product.cover, product.pinned = self.pins[parts[0]], True
            self.products[uid] = product
            self.buckets[uid] = bucket
            self.history[uid] = history
            self.terms[uid] = [_normal(s) for s in [*product.names, *product.skus]]
            for title in product.names:
                self.by_name[_normal(title)].add(uid)
        for item in self.products.values():
            # Only calculate a union when a product has several aliases.
            item.similar = (
                len(self.by_name[_normal(item.names[0])]) - 1
                if len(item.names) == 1
                else len(self.matches(item))
            )

    def matches(self, item: CatalogProduct) -> set[str]:
        ids = set()
        for name in item.names:
            ids.update(self.by_name[_normal(name)])
        ids.discard(item.id)
        return ids

    def get(self, uid: str) -> CatalogProduct:
        if uid not in self.products:
            raise AppError(404, "CATALOG_MISSING", "这件商品的选稿或归组已变化，请刷新列表")
        return self.products[uid]


def _load(desk: Workdesk, con, include_profiles=False) -> _Index:
    # Both old installed versions and other processes can write the same workspace.
    # Include all input kinds, even when a transaction only retracts an approval.
    version = tuple(
        con.execute(
            """SELECT kind,id,rev,updated FROM entries WHERE kind IN
           ('catalog_groups','selection','campaign_selection','campaign','template_draft','delivery_proof','final_plan','launch_history')
           OR (? AND kind='launch_profile')
           OR (kind='delivery' AND json_extract(body,'$.status')='succeeded') ORDER BY kind,id""",
            (include_profiles,),
        )
    )
    with desk.catalog_lock:
        cache = desk.catalog_profile_cache if include_profiles else desk.catalog_cache
        if not cache or cache[0] != version:
            cache = (version, _Index(desk, con, include_profiles))
            if include_profiles:
                desk.catalog_profile_cache = cache
            else:
                desk.catalog_cache = cache
        return cache[1]


def _snapshot(desk: Workdesk, include_profiles=False) -> _Index:
    with desk.session() as con:
        con.execute("BEGIN")
        return _load(desk, con, include_profiles)


def search(desk: Workdesk, req: CatalogSearch) -> CatalogPage:
    include_profiles = req.include_profiles or req.filter == "drafts"
    index = _snapshot(desk, include_profiles)
    needle = _normal(req.query)
    matches = []
    counts = {"all": 0, "approved": 0, "delivered": 0, "prices": 0, "names": 0, "grouped": 0, "archived": 0}
    if include_profiles:
        counts["drafts"] = 0
    for uid, item in index.products.items():
        if needle and not any(needle in token for token in index.terms[uid]):
            continue
        flags = {
            "all": True,
            "approved": item.approved > 0,
            "delivered": item.delivered > 0,
            "prices": len(item.prices) > 1,
            "names": item.similar > 0,
            "grouped": item.aliases > 1,
            "archived": bool(item.delivered and not item.approved),
        }
        if include_profiles:
            flags["drafts"] = item.has_profile and not (item.approved or item.delivered)
        for k, yes in flags.items():
            counts[k] += int(yes)
        if flags[req.filter]:
            matches.append(item)
    matches.sort(key=lambda p: (p.updated, p.id), reverse=True)
    if req.sort == "name":
        matches.sort(key=lambda p: _normal(p.name))
    elif req.sort == "count":
        matches.sort(key=lambda p: p.approved, reverse=True)
    offset = req.offset
    focus = None
    focus_index = 0
    if req.focus:
        for i, item in enumerate(matches):
            if isinstance(req.focus, str):
                located = item.id == req.focus or req.focus in index.parts[item.id]
            elif isinstance(req.focus, CatalogDeliveryFocus):
                match = next(
                    (
                        j
                        for j, h in enumerate(index.history[item.id])
                        if h.id == req.focus.delivery_id
                        and any(
                            file.product == req.focus.product or (file.product == 0 and req.focus.product == 1)
                            for file in h.files
                        )
                    ),
                    None,
                )
                located = match is not None
                focus_index = match or 0
            else:
                match = next(
                    (
                        j
                        for j, s in enumerate(index.buckets[item.id].shots)
                        if s.ref.selection_id == req.focus.selection_id
                        and s.ref.candidate_id == req.focus.candidate_id
                    ),
                    None,
                )
                located = match is not None
                focus_index = match or 0
            if located:
                offset = i // req.limit * req.limit
                focus = item.id
                break
    return CatalogPage(
        items=matches[offset : offset + req.limit],
        total=len(matches),
        focus=focus,
        focus_index=focus_index,
        offset=offset,
        counts=counts,
        revision=index.revision,
    )


def detail(
    desk: Workdesk, uid: str, shots: int = 0, deliveries: int = 0, matches: int = 0, limit: int = 36,
    *, include_profiles: bool = False,
) -> CatalogDetail:
    index = _snapshot(desk, include_profiles)
    item = index.get(uid)
    similar = sorted(index.matches(item), key=lambda k: (index.products[k].updated, k), reverse=True)
    members = []
    if item.aliases > 1:
        for unit in index.parts[uid]:
            bucket = _Bucket()
            bucket.add(index.units[unit])
            member = bucket.summarize(unit, 1)[0]
            if unit in index.pins:
                member.cover, member.pinned = index.pins[unit], True
            members.append(member)
    return CatalogDetail(
        item=item,
        revision=index.revision,
        shots=index.buckets[uid].shots[shots : shots + limit],
        deliveries=index.history[uid][deliveries : deliveries + limit],
        matches=[index.products[k] for k in similar[matches : matches + limit]],
        members=members,
    )


def group(desk: Workdesk, req: CatalogGroupChange) -> CatalogGrouping:
    if not req.confirmed:
        raise AppError(409, "CONFIRMATION_REQUIRED", "请先核对要整理的商品")
    with desk.session(write=True) as con:
        prior = desk.get("catalog_group_action", req.request_id, con)
        if prior:
            if prior["data"]["request"] != req.model_dump():
                raise AppError(409, "ID_CONFLICT", "操作编号已被占用")
            return CatalogGrouping.model_validate(prior["data"]["result"])
        index = _load(desk, con, include_profiles=True)
        item = index.get(req.id)
        if req.revision != index.revision:
            raise AppError(409, "GROUP_CHANGED", "归组已变化，请重新读取商品并核对")
        kept = [g for g in index.groups if g[0] not in (req.id, req.other)]
        owners = {g[0]: g for g in index.groups}
        if req.other:
            if req.other not in index.matches(item):
                raise AppError(409, "NOT_SAME_NAME", "只可归组同名商品，请重新核对名称")
            joined = owners.get(req.id, [req.id]) + owners.get(req.other, [req.other])
            if len(joined) > 60:
                raise AppError(422, "GROUP_LIMIT", "一组最多保留 60 个商品档案")
            kept.append(joined)
        elif req.id not in owners:
            raise AppError(409, "NOT_GROUPED", "商品尚未归组")
        saved = desk.put("catalog_groups", "local", {"groups": kept}, req.revision, con)
        result = CatalogGrouping(
            id=req.id if req.other else index.parts[req.id][0], revision=saved["revision"]
        )
        desk.put(
            "catalog_group_action",
            req.request_id,
            {"request": req.model_dump(), "result": result.model_dump()},
            0,
            con,
        )
        return result

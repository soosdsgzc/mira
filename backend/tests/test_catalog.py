"""Real loopback routes and persisted catalog scenarios. Only synthetic/local files."""

from __future__ import annotations

from concurrent.futures import ThreadPoolExecutor

import pytest
from app.core.timeutil import new_id
from app.services import catalog_actions, catalog_index, templates
from app.services.catalog_types import CatalogCartWrite, CatalogSearch
from app.services.workdesk import Workdesk
from PIL import Image

from tests.test_campaign_edits import approved, create, raw, save, upload
from tests.test_deliveries import BASE, JOBS, A, check, decide, example, pack, request, sign, verify_zip

CAT = BASE + "catalog/"
CART = CAT + "cart"
ACT = CAT + "actions"
SEL = BASE + "selections/"


@pytest.fixture
def ui(client, auth):
    client.headers.update(auth)
    return client


def ok(res):
    assert res.status_code in (200, 201, 202), res.text[:240]
    return res.json()


def page(c, q="", **params):
    return ok(c.post(CAT + "search", json={"query": q, **params}))


def product(c, item, **values):
    return ok(c.get(CAT + "products/" + item["id"], params=values))


def picked(c, shots, revision=0):
    return ok(c.put(CART, json={"items": [s["ref"] for s in shots], "revision": revision}))


def start(c, cart, action):
    post = {"action": action, "request_id": new_id(), "revision": cart["revision"]}
    record = ok(c.post(ACT, json=post))
    assert record == ok(c.get(ACT + "/" + post["request_id"])) == ok(c.post(ACT, json=post))
    assert record["action"] == action and record["count"] == len(cart["lines"])
    return record


def view(c, cart):
    rec = start(c, cart, "delivery")
    return ok(c.get(SEL + rec["id"]))


def test_catalog_cross_batch_delivery_and_history(ui):
    a, b = example(ui, 2), example(ui, 1)
    first = page(ui, "Ｅｘ-０1")
    assert first["total"] == 1
    p = first["items"][0]
    assert p["batches"] == p["approved"] == 2 and not p["delivered"]
    assert page(ui, "冰蓝") == first and not page(ui, "未存在")["items"]
    assert page(ui, filter="prices")["total"] == 0
    assert p["id"] != page(ui, "EX-02")["items"][0]["id"]
    shots = product(ui, p)["shots"] + [page(ui, "ex-02")["items"][0]["cover"]]
    assert {s["ref"]["selection_id"] for s in shots} == {a["id"], b["id"]}
    assert not any("relpath" in str(s) or "media_key" in str(s) for s in shots)
    cart = picked(ui, shots)
    assert len(cart["lines"]) == 3 and cart == ok(ui.get(CART))
    sel = view(ui, cart)
    assert sel["counts"]["approved"] == 3 and sel["source_kind"] == "catalog"
    assert all(ui.get(i["thumbnail_url"]).status_code == 200 and not i["editable"] for i in sel["candidates"])
    rec = check(ui, request(sel))
    assert rec["from_catalog"] and rec["products"] == 2 and rec["total"] == 6
    assert not page(ui, filter="delivered")["total"]
    done = pack(ui, rec)
    for file in done["files"]:
        verify_zip(ui, file, [i for i in done["items"] if file["product"] in (0, i["product"])])
    results = page(ui, filter="delivered")
    assert results["total"] == 2
    detail = product(ui, p)
    assert detail["item"]["delivered"] == 1
    old = detail["deliveries"][0]
    assert old["id"] == done["id"] and old["count"] == 4
    assert old["files"] == [done["files"][1]] and old["skus"] == ["EX-01"]
    assert ok(ui.get(SEL + a["id"])) == a and ok(ui.get(SEL + b["id"])) == b


def test_catalog_editable_frames_refused_stale_decision(ui):
    initial = create(ui)
    first = initial["frames"][0]
    updated = save(
        ui,
        initial,
        {
            "kind": "batch",
            "ids": [first["id"]],
            "price_mode": "set",
            "value": "159",
            "stamp": {"style": "ticket", "caption": "今日活动"},
        },
    )
    decision = approved(ui, updated, [0])
    cart = picked(ui, [page(ui)["items"][0]["cover"]])
    action = start(ui, cart, "campaign")
    job = ok(ui.get(BASE + "campaign-jobs/" + action["id"]))
    assert job["status"] == "succeeded", job["error"]
    clone = ok(ui.get(BASE + "campaigns/" + job["campaign_id"]))
    assert clone["id"] == action["campaign_id"] != initial["id"]
    frame = clone["frames"][0]
    assert frame["editable"] and frame["stamp"] and frame["stamp"] == updated["frames"][0]["stamp"]
    assert frame["id"] != first["id"] and raw(ui, clone) == raw(ui, updated)
    assert ok(ui.get(SEL + clone["selection_id"]))["counts"]["approved"] == 0
    sale = save(ui, clone, {"kind": "batch", "ids": [frame["id"]], "price_mode": "set", "value": "99"})
    assert raw(ui, sale) != raw(ui, updated) and ok(ui.get(SEL + decision["id"])) == decision
    approved(ui, sale, [0])
    p = page(ui, filter="prices")["items"][0]
    assert p["approved"] == p["batches"] == 2 and len(p["prices"]) == 2
    sel = view(ui, picked(ui, product(ui, p)["shots"], revision=cart["revision"]))
    rec = check(ui, request(sel))
    assert all("price" in entry["warnings"] for entry in rec["items"])
    decide(ui, decision, [first["id"]], "needs_revision")
    stale = ui.post(JOBS + "/" + rec["id"] + "/confirm", json=sign(rec))
    assert stale.status_code == 409 and stale.json()["error"]["code"] == "CATALOG_STALE"
    assert not page(ui, filter="prices")["total"]


def test_names_do_not_merge_and_manual_group_survives_restart(ui, settings):
    a, b = [
        upload(ui, Image.new("RGBA", (110, 184), rgb), name)
        for rgb, name in [("red", "Ｍira.png"), ("blue", "mira.png")]
    ]
    event = create(ui, source="uploads", files=[a, b])
    approved(ui, event, [0, 1])
    first = page(ui, filter="names")
    assert first["total"] == 2 and all(r["skus"] == [] for r in first["items"])
    x, y = first["items"]
    assert product(ui, x)["matches"][0]["id"] == y["id"]
    action = {
        "revision": first["revision"],
        "id": x["id"],
        "other": y["id"],
        "confirmed": True,
        "request_id": new_id(),
    }
    assert ui.post(CAT + "groups", json={**action, "confirmed": False}).status_code == 409
    joined = ok(ui.post(CAT + "groups", json=action))
    assert ok(ui.post(CAT + "groups", json=action)) == joined
    assert ui.post(CAT + "groups", json={**action, "other": None}).status_code == 409
    group = page(ui, filter="grouped")["items"][0]
    assert group["id"] == x["id"] and group["approved"] == group["aliases"] == 2 and group["similar"] == 0
    detail = product(ui, group)
    assert len(detail["members"]) == 2
    cart = picked(ui, detail["shots"])
    sel = view(ui, cart)
    done = pack(ui, check(ui, request(sel)))
    assert done["products"] == 2
    assert product(ui, group)["deliveries"][0]["count"] == 4
    reopened = Workdesk(settings)
    assert catalog_index.search(reopened, CatalogSearch()).items[0].model_dump() == page(ui)["items"][0]
    assert catalog_actions.cart(reopened).model_dump() == cart
    assert ui.post(CAT + "groups", json={**action, "request_id": new_id(), "other": None}).status_code == 409
    ok(
        ui.post(
            CAT + "groups",
            json={**action, "revision": joined["revision"], "request_id": new_id(), "other": None},
        )
    )
    assert page(ui, filter="names")["total"] == 2
    assert all(p["delivered"] == 1 and len(p["latest"]["files"]) == 1 for p in page(ui)["items"])


def test_precise_when_retracted_and_history_preserved(ui, settings):
    sel = example(ui, 1)
    shot = page(ui)["items"][0]["cover"]
    cart = picked(ui, [shot])
    first = pack(ui, check(ui, request(sel)))
    old = verify_zip(ui, first["files"][0], first["items"])
    bundle = view(ui, cart)
    again = pack(ui, check(ui, request(bundle)))
    assert len(page(ui)["items"]) == 1
    decide(ui, sel, [shot["ref"]["candidate_id"]], "rejected")
    p = page(ui, filter="archived")["items"][0]
    assert p["approved"] == 0 and p["prices"] == [] and p["cover"] is None
    h = product(ui, p, limit=1)["deliveries"]
    assert p["delivered"] == 2 and p["latest"] == h[0] and h[0]["id"] == again["id"]
    assert h[0]["prices"] == [shot["price"]]
    earlier = product(ui, p, deliveries=1, limit=1)["deliveries"][0]
    assert earlier["files"] == first["files"] and earlier["id"] == first["id"]
    assert ui.get(earlier["files"][0]["file_url"]).content == old
    assert len(catalog_index.search(Workdesk(settings), CatalogSearch()).items) == 1
    assert not ok(ui.get(CART))["lines"][0]["valid"]
    assert ui.get(SEL + bundle["id"]).status_code == 409
    assert ui.post(JOBS, json=request(bundle)).status_code == 409
    for kind in ("delivery", "campaign"):
        res = ui.post(ACT, json={"revision": cart["revision"], "action": kind, "request_id": new_id()})
        assert res.status_code == 409 and res.json()["error"]["code"] == "CATALOG_STALE"
    empty = picked(ui, [], revision=cart["revision"])
    assert not empty["lines"]


def test_cart_race_duplicate_approval_and_conflicts(ui):
    sel = example(ui)
    shots = [p["cover"] for p in page(ui)["items"]]
    first = picked(ui, shots[:1])
    assert picked(ui, shots[:1]) == first
    assert ui.put(CART, json={"revision": 0, "items": []}).status_code == 409
    assert ui.put(CART, json={"revision": 1, "items": [shots[0]["ref"]] * 2}).status_code == 422
    refreshed = picked(ui, shots, first["revision"])
    assert ui.post(ACT, json={"action": "campaign", "request_id": new_id(), "revision": 1}).status_code == 409
    changed = decide(ui, sel, [shots[0]["ref"]["candidate_id"]], "rejected")
    assert all(not line["valid"] for line in ok(ui.get(CART))["lines"])
    new = page(ui)["items"][0]["cover"]
    assert new["ref"]["revision"] == changed["revision"]
    updated = picked(ui, [shots[0], new], revision=refreshed["revision"])
    assert [x["valid"] for x in updated["lines"]] == [False, True]
    picked(ui, [new], revision=updated["revision"])
    with ThreadPoolExecutor(max_workers=2) as pool:
        responses = list(
            pool.map(
                lambda s: ui.put(CART, json={"revision": updated["revision"] + 1, "items": s}),
                ([], [page(ui)["items"][1]["cover"]["ref"]]),
            )
        )
    assert sorted(res.status_code for res in responses) == [200, 409]


def test_wrong_origin_or_request_cannot_replace_any_image(ui):
    sel = example(ui, 1)
    shot = page(ui)["items"][0]["cover"]
    ref = shot["ref"]
    for change in (
        {"sha256": "0" * 64},
        {"candidate_id": sel["candidates"][1]["id"]},
        {"candidate_id": new_id()},
        {"selection_id": new_id()},
        {"revision": 8},
    ):
        res = ui.put(CART, json={"revision": 0, "items": [dict(ref, **change)]})
        assert res.status_code == 409
    for change in ({"candidate_id": "../x"}, {"price": "0"}, {"status": "approved"}, {"relpath": "file.png"}):
        assert ui.put(CART, json={"revision": 0, "items": [dict(ref, **change)]}).status_code == 422
    cart = picked(ui, [shot])
    req = {"action": "delivery", "request_id": new_id(), "revision": cart["revision"]}
    r = ok(ui.post(ACT, json=req))
    assert ui.post(ACT, json=dict(req, action="campaign")).status_code == 409
    anon = ok(ui.get(SEL + r["id"]))
    assert anon["source_kind"] == "catalog"
    cid = anon["candidates"][0]["id"]
    assert (
        ui.put(
            SEL + r["id"] + "/decisions",
            json={"revision": 1, "decisions": [{"candidate_id": cid, "status": "rejected"}]},
        ).status_code
        == 404
    )
    assert (
        ui.post(
            SEL + r["id"] + "/exports",
            json={
                "revision": 1,
                "candidate_ids": [cid],
                "request_id": new_id(),
                "confirmed": True,
                "filter": "all",
            },
        ).status_code
        == 404
    )
    assert (
        ui.post(
            BASE + "campaigns",
            json={
                "source": "catalog",
                "name": r["name"],
                "request_id": r["id"],
                "source_id": r["id"],
                "source_revision": 1,
            },
        ).status_code
        == 409
    )
    assert ok(ui.get(SEL + sel["id"])) == sel


def test_all_catalog_routes_require_auth_and_no_client_paths(client):
    for method, path in [
        ("post", "search"),
        ("get", "products/" + new_id()),
        ("get", "cart"),
        ("put", "cart"),
        ("post", "groups"),
        ("post", "actions"),
        ("get", "actions/" + new_id()),
    ]:
        r = client.request(method, CAT + path, json={})
        assert r.status_code == 401 and "code" in r.json()["error"]


@pytest.mark.parametrize(
    "params",
    [
        {"filter": "weird"},
        {"offset": -1},
        {"sort": "bad"},
        {"limit": 101},
        {"query": "字" * 301},
        {"relpath": "/not/allowed"},
    ],
)
def test_closed_search_contract(ui, params):
    assert ui.post(CAT + "search", json=params).status_code == 422
    assert ui.get(CAT + "products/bad").status_code == 422
    assert ui.get(CAT + "actions/" + new_id()).status_code == 404
    assert ui.get(CAT + "products/" + new_id()).status_code == 404


def test_catalog_respects_copy_check_and_draft_revision(ui, auth):
    from tests.test_templates_selection import make_selection, save_draft

    sel, draft, *_ = make_selection(
        ui,
        auth,
        None,
        fields=[{"sku_id": "BX", "product_name": "春日", "price": "15", "selling_point": "全网最低 限时抢"}],
    )
    decide(ui, sel, [sel["candidates"][0]["id"]])
    shot = page(ui)["items"][0]["cover"]
    assert shot["source"] == "template_draft" and shot["editable"]
    cart = picked(ui, [shot])
    virtual = view(ui, cart)
    rec = check(ui, request(virtual, targets=[A]), "blocked")
    assert rec["blocked"] == 1 and not rec["compliance"]["passed"]
    assert ui.post(JOBS + "/" + rec["id"] + "/confirm", json=sign(rec)).status_code == 422
    save_draft(ui, auth, draft, lambda d: d["products"][0].update(price="39"))
    assert page(ui)["total"] == 0
    assert not ok(ui.get(CART))["lines"][0]["valid"]
    assert ui.get(SEL + virtual["id"]).status_code == 409


def test_catalog_mixed_types_copy_and_subset(ui, auth, app):
    from tests.test_templates_selection import make_selection, png

    rid = ok(
        ui.post(
            "/api/v1/batch-recipes", json={"name": "拍摄", "channels": ["1:1"], "overlay": {"enabled": False}}
        )
    )["id"]
    batch = ok(
        ui.post(
            "/api/v1/batch-jobs",
            data={"name": "历史批次", "recipe_id": rid, "confirmed": "true"},
            files={"files": ("B001.png", png(), "image/png")},
        )
    )
    app.state.scheduler.drain()
    old = ok(ui.post(SEL + "from-job", json={"job_id": batch["id"]}))
    decide(ui, old, [old["candidates"][0]["id"]])
    draft, *_ = make_selection(
        ui,
        auth,
        None,
        fields=[{"sku_id": "BLUE-J", "product_name": "靛蓝", "price": "45", "selling_point": "夏季"}],
    )
    decide(ui, draft, [draft["candidates"][0]["id"]])
    example(ui, 1)
    picks = [p["cover"] for p in page(ui)["items"]]
    assert {x["source"] for x in picks} == {"campaign", "batch_job", "template_draft"}
    cart = picked(ui, picks)
    copy = start(ui, cart, "campaign")
    event = ok(ui.get(BASE + "campaigns/" + copy["campaign_id"]))
    assert [f["sha256"] for f in event["frames"]] == [i["ref"]["sha256"] for i in picks]
    assert sum(f["editable"] for f in event["frames"]) == 2
    sel = view(ui, cart)
    data = request(sel)
    data["candidate_ids"] = data["candidate_ids"][1:]
    done = pack(ui, check(ui, data))
    assert done["products"] == 2 and done["total"] == 4
    assert page(ui, filter="delivered")["total"] == 2
    assert "relpath" not in str(page(ui))


def test_preview_binds_approval_bytes_and_revision(ui, app):
    import hashlib
    import io

    from app.services.catalog_refs import image_route
    from app.services.catalog_types import CatalogReference

    sel = example(ui, 1)
    shot = page(ui)["items"][0]["cover"]
    ref = CatalogReference.model_validate(shot["ref"])
    cart = picked(ui, [shot])
    prefix = image_route(ref)
    virtual = view(ui, cart)["candidates"][0]
    assert virtual["file_url"] == prefix + "/file"
    image = ui.get(virtual["file_url"])
    assert image.headers["cache-control"] == "private, no-store"
    assert hashlib.sha256(image.content).hexdigest() == ref.sha256
    with Image.open(io.BytesIO(ui.get(virtual["thumbnail_url"]).content)) as thumb:
        assert max(thumb.size) <= 480
    assert ui.get(prefix + "/unsafe").status_code == 422
    assert ui.get(prefix.replace(ref.sha256, "a" * 64) + "/file").status_code == 409
    assert (
        ui.get(image_route(ref.model_copy(update={"revision": ref.revision + 1})) + "/file").status_code == 409
    )
    decide(ui, sel, [ref.candidate_id], "rejected")
    assert ui.get(prefix + "/file").status_code == ui.get(prefix + "/thumbnail").status_code == 409


@pytest.mark.parametrize("restore", [True, False])
def test_catalog_keeps_damaged_file_visible_as_invalid(ui, app, restore):
    sel = example(ui, 1)
    shot = page(ui)["items"][0]["cover"]
    cart = picked(ui, [shot])
    src = view(ui, cart)["candidates"][0]
    path, digest = templates.candidate_file(app.state.workdesk, sel["id"], shot["ref"]["candidate_id"])
    assert digest == shot["ref"]["sha256"]
    raw = path.read_bytes()
    path.unlink()
    if restore:
        path.write_bytes(b"X" * len(raw))
    assert ui.get(src["thumbnail_url"]).status_code == ui.get(src["file_url"]).status_code == 409
    invalid = ok(ui.get(CART))
    assert not invalid["lines"][0]["valid"] and invalid["revision"] == cart["revision"]
    for action in ["campaign", "delivery"]:
        r = ui.post(ACT, json={"request_id": new_id(), "action": action, "revision": cart["revision"]})
        assert r.status_code == 409 and r.json()["error"]["code"] == "CATALOG_STALE"
    if restore:
        path.write_bytes(raw)
        assert ok(ui.get(CART)) == cart
    assert not picked(ui, [], cart["revision"])["lines"]


def test_catalog_does_not_hold_write_lock_or_trust_a_stale_read(ui, app, monkeypatch):
    example(ui, 1)
    cart = picked(ui, [page(ui)["items"][0]["cover"]])
    desk = app.state.workdesk
    verify = catalog_actions.intact

    def on_verify(d, candidate, *, force=False):
        if force:
            catalog_actions.save_cart(desk, CatalogCartWrite(revision=cart["revision"], items=[]))
        return verify(d, candidate, force=force)

    monkeypatch.setattr(catalog_actions, "intact", on_verify)
    req = {"request_id": new_id(), "action": "campaign", "revision": cart["revision"]}
    result = ui.post(ACT, json=req)
    assert result.status_code == 409 and result.json()["error"]["code"] == "CART_CHANGED"
    assert ui.get(ACT + "/" + req["request_id"]).status_code == 404
    assert not ok(ui.get(CART))["lines"]


def test_focus_by_delivered_product_survives_grouping_and_split(ui, auth):
    from tests.test_templates_selection import make_selection, png

    rendered, *_ = make_selection(
        ui,
        auth,
        None,
        raws=[png(), png((140, 170, 198))],
        fields=[
            {"sku_id": sku, "product_name": "香氛", "price": price, "selling_point": "日常"}
            for sku, price in [("A-1", "0"), ("a-1", "29")]
        ],
    )
    decide(ui, rendered, [c["id"] for c in rendered["candidates"]])
    data = page(ui, "Ａ－１")
    assert data["total"] == data["counts"]["names"] == 2
    a, b = data["items"]
    assert a["skus"] != b["skus"]
    source = view(ui, picked(ui, [a["cover"], b["cover"]]))
    job = pack(ui, check(ui, request(source)))
    assert job["products"] == 2

    def opened(n):
        return page(ui, limit=1, focus={"delivery_id": job["id"], "product": n})

    assert opened(1)["focus"] == a["id"] and opened(2)["focus"] == b["id"]
    assert opened(3)["focus"] is None
    assert opened(1)["offset"] != opened(2)["offset"]
    joined = ok(
        ui.post(
            CAT + "groups",
            json={"request_id": new_id(), "revision": 0, "id": a["id"], "other": b["id"], "confirmed": True},
        )
    )
    assert opened(1)["focus"] == opened(2)["focus"] == a["id"]
    p = page(ui, focus=b["id"])["items"][0]
    assert len(p["skus"]) == len(p["prices"]) == 2 and p["delivered"] == 1
    assert p["latest"]["files"] == job["files"][1:]
    ok(
        ui.post(
            CAT + "groups",
            json={"request_id": new_id(), "revision": joined["revision"], "id": a["id"], "confirmed": True},
        )
    )
    assert opened(1)["focus"] != opened(2)["focus"]


def test_full_index_not_limited_to_recent_rows_and_focus_to_exact_page(ui, app):
    from copy import deepcopy

    from app.services.catalog_refs import product_id

    original = example(ui, 1)
    desk = app.state.workdesk
    first = desk.get("campaign_selection", original["id"])["data"]
    with desk.session(write=True) as con:
        for n in range(166):
            row = deepcopy(first)
            row["candidates"] = [row["candidates"][0]]
            sel = row["candidates"][0]
            sel["sku_id"] = f"Z-{n:04d}" if n < 115 else "Z-0200"
            sel["price"] = ("¥0.00", "0", "￥0")[n % 3]
            sel["product_name"] = "试用商品 " + str(n)
            sid = new_id()
            desk.put("campaign_selection", sid, row, 0, con)
            if n == 115:
                uid = product_id(sid, sel)
                focus = {"selection_id": sid, "candidate_id": sel["id"]}
    assert page(ui)["total"] == 117
    old = page(ui, "EX-01", limit=1)
    assert old["items"][0]["cover"]["ref"]["selection_id"] == original["id"]
    late = page(ui, "z-", focus=focus, limit=24, sort="name")
    assert late["focus"] == uid and late["focus_index"] == 50
    selected = next(p for p in late["items"] if p["id"] == uid)
    assert len(selected["prices"]) == 1 and selected["approved"] == 51 and selected["batches"] == 51
    assert not page(ui, "Z-0200", filter="prices")["items"]
    assert page(ui, "Z-0200", focus=uid)["focus"] == uid
    detail = product(ui, selected, shots=36)
    assert len(detail["shots"]) == 15 and detail["shots"][14]["ref"]["selection_id"] == focus["selection_id"]
    assert len(product(ui, selected)["shots"]) == 36
    assert page(ui, "Z-0200", sort="count")["items"][0]["id"] == uid
    assert page(ui, "EX", focus=focus)["focus"] is None
    assert ui.post(CAT + "search", json={"focus": {**focus, "product": 1}}).status_code == 422
    assert ui.post(CAT + "search", json={"focus": {"delivery_id": new_id(), "product": 0}}).status_code == 422
    all_ids = [p["id"] for start in range(0, 117, 24) for p in page(ui, limit=24, offset=start)["items"]]
    assert len(set(all_ids)) == len(all_ids) == 117


def test_catalog_portable_images_also_need_auth(client):
    path = f"images/{new_id()}/1/{new_id()}/{'0' * 64}/thumbnail"
    assert client.get(CAT + path).status_code == 401


def test_split_still_available_with_one_retracted_member(ui):
    files = [
        upload(ui, Image.new("RGB", (111, 128), color), name)
        for color, name in [("skyblue", "洗发水.png"), ("navy", "洗发水.png")]
    ]
    batch = create(ui, source="uploads", files=files)
    selection = approved(ui, batch, [0, 1])
    left, right = page(ui)["items"]
    joined = ok(
        ui.post(
            CAT + "groups",
            json={
                "request_id": new_id(),
                "id": left["id"],
                "other": right["id"],
                "confirmed": True,
                "revision": 0,
            },
        )
    )
    decide(ui, selection, [left["cover"]["ref"]["candidate_id"]], "rejected")
    only = page(ui, filter="grouped")["items"][0]
    assert only["aliases"] == 2 and len(product(ui, only)["members"]) == 1
    undone = ok(
        ui.post(
            CAT + "groups",
            json={"request_id": new_id(), "id": left["id"], "confirmed": True, "revision": joined["revision"]},
        )
    )
    assert undone["id"] == right["id"] == page(ui)["items"][0]["id"]
    assert not page(ui, filter="grouped")["items"]

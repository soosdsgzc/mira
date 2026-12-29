"""SKU lineup tests use the actual local workspace, renderer and archives."""

from __future__ import annotations

import io
from zipfile import ZipFile

import pytest
from app.core.timeutil import new_id
from app.services import catalog_refs, finals, templates
from app.services.workdesk import Workdesk

from tests.test_campaign_edits import approved, create, save
from tests.test_catalog import ACT, CART, CAT, SEL, ok, page, picked
from tests.test_deliveries import JOBS, check, decide, endpoint, example, pack, read, request, sign, verify_zip
from tests.test_pricing import fault, manifest, set_price

ROOT = CAT + "finals/"
SEARCH = ROOT + "search"
START = ROOT + "handoff"


@pytest.fixture
def ui(client, auth):
    client.headers.update(auth)
    return client


def search(c, **args):
    return ok(c.post(SEARCH, json=args))


def info(c, sku="EX-01", **args):
    return ok(c.get(ROOT + catalog_refs.key("sku", sku), params=args))


def shape(d, order=None, **opts):
    choice = d["choices"]
    if order is None:
        order = range(len(choice))
    return {
        "items": [choice[i]["shot"]["ref"] for i in order],
        "confirmed": True,
        "target": d["item"]["target"],
        "revision": d["item"]["revision"],
        **opts,
    }


def put(c, d, order=None, **opts):
    return ok(c.put(ROOT + d["item"]["id"], json=shape(d, order, **opts)))


def begin(*items):
    return {"request_id": new_id(), "plans": [{k: d["item"][k] for k in ("id", "revision")} for d in items]}


def frozen(c, *items):
    payload = begin(*items)
    receipt = ok(c.post(START, json=payload))
    assert receipt == ok(c.post(START, json=payload)) == ok(c.get(ACT + "/" + payload["request_id"]))
    assert receipt["action"] == "delivery"
    return ok(c.get(SEL + receipt["id"]))


def test_saved_cover_order_and_versioned_packages(ui, app):
    original = example(ui, 2)
    new = create(ui)
    new = save(
        ui,
        new,
        {"kind": "batch", "ids": [new["frames"][0]["id"]], "stamp": {"style": "ticket", "caption": "限定"}},
    )
    second = approved(ui, new, [0])
    third = example(ui, 1)
    initial = info(ui)
    assert len(initial["choices"]) == 3 and not initial["lines"]
    by_batch = [o["shot"]["ref"]["selection_id"] for o in initial["choices"]]
    order = [by_batch.index(s["id"]) for s in (original, third, second)]
    cart = picked(ui, [initial["choices"][order[1]]["shot"]])
    chosen = put(ui, initial, order)
    assert chosen == put(ui, initial, order) == info(ui)
    assert chosen["item"]["state"] == "ready" and chosen["item"]["revision"] == 1
    assert [x["shot"] for x in chosen["lines"]] == [initial["choices"][i]["shot"] for i in order]
    example(ui, 1)
    assert info(ui)["lines"] == chosen["lines"]
    p = page(ui, "EX-01")["items"][0]
    assert p["pinned"] and p["cover"] == chosen["lines"][0]["shot"]
    again = finals.detail(Workdesk(app.state.settings), p["id"])
    assert again.item.revision == 1 and len(again.lines) == 3
    extra = put(ui, info(ui, "EX-02"))
    v = frozen(ui, extra, chosen)
    assert v["final_positions"] == [1, 1, 2, 3] and v["source_kind"] == "catalog"
    assert ok(ui.get(CART)) == cart
    rec = check(ui, request(v))
    assert rec["from_finals"] and rec["from_catalog"] and not rec["finals_changed"]
    assert [i["final_position"] for i in rec["items"]] == [1, 1, 1, 1, 2, 2, 3, 3]
    result = pack(ui, rec)
    raw = [verify_zip(ui, meta, result["items"]) for meta in result["files"]]
    rows = manifest(raw[0])
    assert rows == manifest(raw[1]) + manifest(raw[2])
    assert [r["SKU"] for r in rows] == ["EX-02"] * 2 + ["EX-01"] * 6
    assert [r["定稿顺序"] for r in rows] == list("11112233")
    assert [r["图片角色"] for r in rows] == ["主图"] * 4 + ["副图"] * 4
    for data in raw:
        with ZipFile(io.BytesIO(data)) as z:
            assert [name for name in z.namelist() if name.endswith(".jpg")] == [
                r["文件路径"] for r in manifest(data)
            ]
    for r in rows:
        ordinal = int(r["定稿顺序"])
        assert r["文件路径"].split("/")[-1].startswith(f"{ordinal:03d}_")
        assert r["图片角色"] in r["文件路径"]
    assert [r["原稿SHA256"] for r in rows[2::2]] == [x["shot"]["ref"]["sha256"] for x in chosen["lines"]]
    put(ui, info(ui), [], clear=True)
    assert not page(ui, "EX-01")["items"][0]["pinned"]
    assert not info(ui)["lines"]
    assert ok(ui.get(SEL + original["id"])) == original
    assert read(ui, result) == result
    assert raw[0] == verify_zip(ui, result["files"][0], result["items"])


@pytest.mark.parametrize(
    "path,method", [(SEARCH, "post"), (START, "post"), (ROOT + new_id(), "get"), (ROOT + new_id(), "put")]
)
def test_auth(client, path, method):
    assert getattr(client, method)(path).status_code == 401


@pytest.mark.parametrize(
    "opts",
    [
        {"filter": "wrong"},
        {"offset": -1},
        {"limit": 101},
        {"query": "a" * 301},
        {"query": 17},
        {"focus": "EX-01"},
        {"sku": "A"},
    ],
)
def test_search_strict(ui, opts):
    assert ui.post(SEARCH, json=opts).status_code == 422


def test_empty_invalid_refs_and_authorship(ui):
    assert not search(ui)["items"]
    assert ui.get(ROOT + new_id()).status_code == 404
    example(ui, 2)
    d = info(ui)
    url = ROOT + d["item"]["id"]
    body = shape(d)
    ref = body["items"][0]
    for delta in [
        {"target": 1},
        {"confirmed": 1},
        {"items": []},
        {"clear": True},
        {"revision": -1},
        {"items": [ref, ref]},
        {"items": [dict(ref, sha256="no")]},
        {"file": "/etc/index"},
        {"items": [ref] * 361},
    ]:
        assert ui.put(url, json={**body, **delta}).status_code == 422
    fault(ui.put(url, json={**body, "confirmed": False}), 409, "CONFIRMATION_REQUIRED")
    fault(ui.put(url, json={**body, "target": "¥123"}), 409, "PRICES_CHANGED")
    fault(ui.put(url, json={**body, "items": [dict(ref, sha256="0" * 64)]}), 409, "CATALOG_STALE")
    fault(ui.put(url, json=shape(info(ui, "EX-02"))), 422, "FINAL_SKU")
    assert info(ui) == d
    assert "relpath" not in str(d) and "media_key" not in str(d)
    assert ui.post(START, json={"request_id": new_id(), "plans": []}).status_code == 422


def test_retraction_orphan_and_clear(ui):
    a = example(ui, 1)
    saved = put(ui, info(ui))
    src = frozen(ui, saved)
    ready = check(ui, request(src))
    decide(ui, a, [a["candidates"][0]["id"]], "rejected")
    bad = info(ui)
    assert bad["item"]["state"] == "review" and bad["item"]["cover"] is None
    assert bad["lines"][0]["issue"] == "withdrawn" and not bad["choices"]
    assert search(ui, query="冰蓝", filter="review")["total"] == 1
    fault(ui.post(START, json=begin(saved)), 409, "FINAL_STALE")
    assert read(ui, ready)["finals_changed"]
    fault(ui.post(endpoint(ready) + "/confirm", json=sign(ready)), 409, "FINAL_STALE")
    assert put(ui, bad, [], clear=True)["item"]["state"] == "open"
    assert not search(ui)["total"]


def test_target_changes_reconfirm_before_packing(ui):
    example(ui, 2)
    base = put(ui, info(ui))
    set_price(ui, "12", "EX-02")
    assert info(ui) == base
    old = frozen(ui, base)
    stale = check(ui, request(old))
    set_price(ui, "0")
    needs = info(ui)
    assert needs["item"]["target"] == "¥0" and not needs["item"]["saved_target"]
    assert needs["item"]["state"] == "review" and not needs["item"]["issues"]
    assert read(ui, stale)["finals_changed"]
    fault(
        ui.post(endpoint(stale) + "/confirm", json=dict(sign(stale), accept_prices=True)), 409, "FINAL_STALE"
    )
    fault(ui.post(JOBS, json=request(old)), 409, "FINAL_STALE")
    fault(ui.put(ROOT + base["item"]["id"], json=shape(base)), 409, "PRICES_CHANGED")
    reviewed = put(ui, needs)
    assert reviewed["item"]["state"] == "ready" and reviewed["item"]["saved_target"] == "¥0"
    assert reviewed["item"]["revision"] == 2
    ready = check(ui, request(frozen(ui, reviewed)))
    assert ready["price_reviews"] == 1
    end = endpoint(ready) + "/confirm"
    fault(ui.post(end, json=sign(ready)), 409, "PRICES_UNCONFIRMED")
    ok(ui.post(end, json=dict(sign(ready), accept_prices=True)))
    done = read(ui, ready)
    set_price(ui, "9")
    assert read(ui, ready) == done
    assert manifest(verify_zip(ui, done["files"][0], done["items"]))[0]["目标价"] == "¥0"


@pytest.mark.parametrize("remove", [True, False])
def test_missing_or_replaced_file_blocks_saved_order(ui, app, remove):
    example(ui, 1)
    example(ui, 1)
    data = put(ui, info(ui))
    src = frozen(ui, data)
    proof = check(ui, request(src))
    ref = data["lines"][1]["shot"]["ref"]
    path, _ = templates.candidate_file(app.state.workdesk, ref["selection_id"], ref["candidate_id"])
    raw = path.read_bytes()
    path.unlink()
    if not remove:
        path.write_bytes(raw[:-1] + bytes([raw[-1] ^ 1]))
    bad = info(ui)
    assert bad["item"]["state"] == "review" and bad["item"]["issues"] == 1
    assert not bad["choices"][1]["available"] and bad["lines"][1]["issue"] == "missing"
    assert read(ui, proof)["finals_changed"]
    fault(ui.put(ROOT + data["item"]["id"], json=shape(bad)), 409, "FINAL_FILE")
    fault(ui.post(START, json=begin(data)), 409, "FINAL_STALE")
    fault(ui.get(SEL + src["id"]), 409, "FINAL_STALE")
    fault(ui.post(endpoint(proof) + "/confirm", json=sign(proof)), 409, "FINAL_STALE")
    path.write_bytes(raw)
    assert info(ui) == data
    assert pack(ui, proof)["status"] == "succeeded"


def test_change_order_after_proof_rejected_and_conflicts(ui):
    example(ui, 1)
    example(ui, 1)
    initial = info(ui)
    uid = initial["item"]["id"]
    first = put(ui, initial)
    src = frozen(ui, first)
    req = request(src)
    for ids in [req["candidate_ids"][1:], req["candidate_ids"][::-1]]:
        fault(ui.post(JOBS, json=dict(req, candidate_ids=ids)), 409, "FINAL_ORDER")
    proof = check(ui, req)
    second = put(ui, first, [1, 0])
    assert second == put(ui, first, [1, 0])
    assert second["item"]["revision"] == 2
    for bad in [shape(initial, [1, 0]), shape(first, [0]), shape(first, [], clear=True)]:
        fault(ui.put(ROOT + uid, json=bad), 409, "FINAL_CHANGED")
    fault(ui.post(START, json=begin(first)), 409, "FINAL_STALE")
    fault(ui.post(endpoint(proof) + "/confirm", json=sign(proof)), 409, "FINAL_STALE")
    assert info(ui) == second and read(ui, proof)["finals_changed"]
    body = begin(second)
    r = ok(ui.post(START, json=body))
    fault(ui.post(START, json=dict(begin(first), request_id=body["request_id"])), 409, "ID_CONFLICT")
    assert ok(ui.post(START, json=body)) == r
    assert ui.post(START, json=begin(second, second)).status_code == 422
    assert put(ui, second, [], clear=True) == put(ui, second, [], clear=True)
    assert info(ui)["item"]["revision"] == 3
    fault(ui.put(ROOT + uid, json=shape(initial)), 409, "FINAL_CHANGED")


def test_changed_approval_needs_review_not_replaced(ui):
    selection = example(ui, 2)
    saved = put(ui, info(ui))
    second = selection["candidates"][1]["id"]
    decide(ui, selection, [second], "rejected")
    stale = info(ui)
    assert stale["lines"][0]["issue"] == "changed" and stale["lines"][0]["current"]["available"]
    assert stale["item"]["state"] == "review" and not stale["item"]["cover"]
    fault(ui.post(START, json=begin(saved)), 409, "FINAL_STALE")
    assert not page(ui, "EX-01")["items"][0]["pinned"]
    assert put(ui, stale)["item"]["state"] == "ready"


def test_same_name_and_group_do_not_merge_skus(ui, auth):
    from tests.test_templates_selection import make_selection, png

    a, *_ = make_selection(
        ui,
        auth,
        None,
        raws=[png(), png((140, 170, 120))],
        fields=[
            {"sku_id": sku, "product_name": "新香", "price": "160", "selling_point": "日常"}
            for sku in ("A-01", "a-01")
        ],
    )
    decide(ui, a, [c["id"] for c in a["candidates"]])
    x, y = page(ui)["items"]
    saved = [put(ui, info(ui, k)) for k in ("A-01", "a-01")]
    ok(
        ui.post(
            CAT + "groups",
            json={"request_id": new_id(), "revision": 0, "id": x["id"], "other": y["id"], "confirmed": True},
        )
    )
    assert page(ui)["total"] == 1
    assert search(ui, query="ａ-01")["counts"] == {"all": 2, "open": 0, "ready": 2, "review": 0}
    one = search(ui, limit=1, offset=2, query="新香")
    assert one["total"] == 2 and one["offset"] == 1
    focus = one["items"][0]["id"]
    assert search(ui, limit=1, focus=focus)["offset"] == 1
    assert not search(ui, filter="open")["total"]
    src = frozen(ui, *saved)
    job = pack(ui, check(ui, request(src)))
    assert job["products"] == 2
    assert [d["item"]["count"] for d in saved] == [2, 2]
    assert src["final_positions"] == [1, 2, 1, 2]
    assert [row["SKU"] for row in manifest(verify_zip(ui, job["files"][0], job["items"]))] == ["A-01"] * 4 + [
        "a-01"
    ] * 4


def test_multiple_pages_and_limit(ui, app):
    from copy import deepcopy

    desk = app.state.workdesk
    first = example(ui, 1)
    row = desk.get("campaign_selection", first["id"])["data"]
    with desk.session(write=True) as con:
        for n in range(48):
            clone = deepcopy(row)
            if n < 3:
                clone["candidates"][0]["sku_id"] = ""
            desk.put("campaign_selection", new_id(), clone, 0, con)
    assert search(ui)["total"] == 1 and page(ui)["total"] == 4
    d = info(ui)
    assert d["item"]["approved"] == 46
    tail = info(ui, offset=40)
    assert len(tail["choices"]) == 6
    refs = [tail["choices"][5]["shot"]["ref"], d["choices"][0]["shot"]["ref"]]
    full = put(ui, d, items=refs)
    assert [x["shot"]["ref"] for x in full["lines"]] == refs
    assert info(ui, offset=40)["lines"] == full["lines"]
    assert ui.get(ROOT + d["item"]["id"] + "?limit=500").status_code == 422


def test_search_reads_only_needed_files_and_checks_hidden_stale_items(ui, monkeypatch):
    example(ui, 3)
    hits = []
    intact = catalog_refs.intact

    def count(desk, asset, **opts):
        hits.append(asset["sha256"])
        return intact(desk, asset, **opts)

    monkeypatch.setattr(catalog_refs, "intact", count)
    assert search(ui, limit=1)["total"] == 3
    assert len(hits) == 1
    saved = put(ui, info(ui))
    hits.clear()
    assert search(ui, query="EX-02")["total"] == 1
    assert len(hits) == 1
    hits.clear()
    assert search(ui, query="不存在")["total"] == 0 and not hits
    assert search(ui, filter="ready")["items"] == [saved["item"]]
    assert hits == [saved["item"]["cover"]["ref"]["sha256"]]


def test_competing_saves_only_commit_once(ui, app, monkeypatch):
    from concurrent.futures import ThreadPoolExecutor
    from threading import Barrier

    from app.core.errors import AppError
    from app.services.final_types import FinalWrite

    example(ui, 1)
    example(ui, 1)
    data = info(ui)
    source = app.state.workdesk
    barrier = Barrier(2, timeout=6)
    intact = catalog_refs.intact

    def coordinate(desk, asset, **options):
        if options.get("force"):
            barrier.wait()
        return intact(desk, asset, **options)

    monkeypatch.setattr(catalog_refs, "intact", coordinate)

    def write(pos):
        try:
            body = FinalWrite.model_validate(shape(data, [pos]))
            result = finals.save(source, data["item"]["id"], body)
            return result.item.revision
        except AppError as error:
            return error.code

    with ThreadPoolExecutor(max_workers=2) as pool:
        assert set(pool.map(write, [0, 1])) == {1, "FINAL_CHANGED"}
    assert len(info(ui)["lines"]) == 1


def test_changed_price_during_file_check_does_not_commit(ui, monkeypatch):
    example(ui, 1)
    d = info(ui)
    intact = catalog_refs.intact

    def switch_price(desk, asset, **opts):
        if opts.get("force"):
            set_price(ui, "9.90")
        return intact(desk, asset, **opts)

    monkeypatch.setattr(catalog_refs, "intact", switch_price)
    fault(ui.put(ROOT + d["item"]["id"], json=shape(d)), 409, "PRICES_CHANGED")
    assert info(ui)["item"]["state"] == "open"

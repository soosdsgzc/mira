"""Price book, price-only copies and the delivery boundary against real local data."""

from __future__ import annotations

import csv
import io
from zipfile import ZipFile

import pytest
from app.core.timeutil import new_id
from app.services import pricing_rules

from tests.test_campaign_edits import approved, create, raw, save
from tests.test_catalog import ok, page, picked, view
from tests.test_deliveries import BASE, JOBS, check, decide, example, pack, request, sign, verify_zip

PRICE = BASE + "catalog/pricing/"
PICKS = PRICE + "picks"
COPY = PRICE + "copies"
TARGET = PRICE + "targets"


@pytest.fixture
def ui(client, auth):
    client.headers.update(auth)
    return client


def search(c, **opts):
    return ok(c.post(PRICE + "search", json=opts))


def plan(c, **values):
    body = {"revision": search(c)["revision"], **values}
    answer = ok(c.post(PRICE + "preview", json=body))
    return answer, dict(**body, confirmed=True, proof=answer["proof"], request_id=new_id())


def set_price(c, price, sku="EX-01"):
    _, submit = plan(c, entry={"sku": sku, "price": price})
    return ok(c.put(TARGET, json=submit))


def choose(c, rows):
    latest = ok(c.get(PICKS))
    return ok(
        c.put(
            PICKS,
            json={
                "revision": latest["revision"],
                "price_revision": latest["price_revision"],
                "items": [i["shot"]["ref"] for i in rows],
            },
        )
    )


def submit(c, selected):
    req = {"request_id": new_id(), "proof": selected["proof"], "confirmed": True}
    receipt = ok(c.post(COPY, json=req))
    assert receipt == ok(c.post(COPY, json=req))
    assert receipt == ok(c.get(BASE + "catalog/actions/" + req["request_id"]))
    job = ok(c.get(BASE + "campaign-jobs/" + receipt["id"]))
    assert job["status"] == "succeeded", job["error"]
    return ok(c.get(BASE + "campaigns/" + receipt["campaign_id"]))


def manifest(raw):
    with ZipFile(io.BytesIO(raw)) as z:
        return list(csv.DictReader(io.StringIO(z.read("交付清单.csv").decode("utf-8-sig"))))


def test_selection_reprice_and_reapprove(ui):
    event = create(ui)
    original = approved(ui, event, [0, 1])
    first = raw(ui, event)
    another = create(ui)
    sale = save(
        ui,
        another,
        {
            "kind": "batch",
            "ids": [another["frames"][0]["id"]],
            "price_mode": "set",
            "value": "159",
            "stamp": {"caption": "限时礼遇"},
        },
    )
    approved(ui, sale, [0])
    assert search(ui)["counts"]["unset"] == 3
    ordinary = picked(ui, [page(ui, "EX-02")["items"][0]["cover"]])
    preview, req = plan(ui, sheet="\ufeffSKU,目标价\r\nEX-01,  159.00\r\nEX-02,0\r\n")
    assert search(ui)["targets"] == 0 and preview["changed"] == 2 and preview["items"][0]["approved"] == 2
    assert preview["items"][0]["changes"] == 1
    saved = ok(ui.put(TARGET, json=req))
    assert ok(ui.put(TARGET, json=req)) == saved == {"revision": 1, "changed": 2}
    p = search(ui, query="ｅｘ-01")
    assert p["total"] == 2 and p["counts"]["matched"] == 1
    changed = search(ui, filter="change")["items"]
    assert len(changed) == 2
    assert changed[0]["check"]["difference"] == "−¥40"
    assert changed[1]["check"]["target"] == "¥0"
    cart = choose(ui, changed)
    assert len(cart["lines"]) == 2 and ok(ui.get(PICKS)) == cart
    clone = submit(ui, cart)
    assert clone["name"].endswith("改价副本")
    assert [f["fields"]["price"] for f in clone["frames"]] == ["¥159", "¥0"]
    assert event["id"] != clone["id"] and first == raw(ui, event) and first != raw(ui, clone)
    assert ok(ui.get(BASE + "selections/" + original["id"])) == original
    assert ok(ui.get(BASE + "catalog/cart")) == ordinary
    output = ok(ui.get(BASE + "selections/" + clone["selection_id"]))
    assert output["counts"]["approved"] == 0 and search(ui)["total"] == 3
    approved_copy = approved(ui, clone, [0, 1])
    assert search(ui, filter="matched")["total"] == 3
    ready = check(ui, request(approved_copy))
    assert ready["price_reviews"] == 0 and all(i["price_check"]["state"] == "matched" for i in ready["items"])
    done = pack(ui, ready)
    rows = manifest(verify_zip(ui, done["files"][0], done["items"]))
    assert len(rows) == 4 and all(i["目标价"] == i["价格"] and i["价格核对"] == "一致" for i in rows)


def fault(res, status, code):
    assert res.status_code == status and res.json()["error"]["code"] == code, res.text[:200]
    assert set(res.json()["error"]) == {"code", "message"}


@pytest.mark.parametrize(
    "bad",
    [
        "",
        "10%",
        "-0",
        "1,000",
        "100元",
        "3.015",
        "1e3",
        "1-3",
        "NaN",
        "2²",
        "\t1",
        "1\u200b",
        "¥",
        "1234567890",
    ],
)
def test_strict_money(bad):
    assert pricing_rules.money(bad) is None
    assert pricing_rules.compare("SKU", bad, "¥0", "").state == "manual"


def test_exact_money_and_currency():
    assert pricing_rules.normalize(" ￥ ００１０．０１ ") == "¥10.01"
    assert pricing_rules.normalize("０") == "¥0"
    for symbol in ("¥", "$", "£", "€", "₩"):
        check = pricing_rules.compare("001", symbol + "0.09", symbol + "0.10", "")
        assert check.difference == "+" + symbol + "0.01"
        assert pricing_rules.compare("001", symbol + "1", symbol + "1.00", "").state == "matched"
    assert pricing_rules.compare("01", "$20", "20", "").state == "manual"
    assert pricing_rules.compare("01", "20", "¥20", "").state == "matched"


def test_invisible_ambiguous_unlinked_prices():
    price = {"role": "price", "x": 0.55, "y": 0, "w": 0.45, "h": 0.5}

    def compare(layers, bound="12", patches=None):
        return pricing_rules.assess(
            {"sku_id": "SKU", "price": "12"},
            {"board": {"items": layers}, "fields": {"price": bound}, "patches": patches or []},
            {"SKU": "¥0"},
        ).state

    assert compare([price]) == "change" and compare([dict(price, hidden=True)]) == "manual"
    assert compare([price], bound="10") == "manual" and compare([price, price]) == "manual"
    assert compare([dict(price, x=0.56)]) == "manual" and compare([dict(price, y=-0.1)]) == "manual"
    assert compare([], patches=[{"role": "price", "text": "12"}]) == "change"
    assert compare([price], patches=[{"role": "price", "text": "12"}]) == "manual"


@pytest.mark.parametrize(
    "sheet,code",
    [
        ("sku,cost\n1,30", "BAD_SHEET"),
        ("sku,价格\n", "BAD_SHEET"),
        ("sku,价格\n \t,10", "BAD_SKU"),
        ("sku,目标价\n=1+1,10", "BAD_SKU"),
        ("sku,价格\n＠bad,2", "BAD_SKU"),
        ("sku,价格\nEX-01,=1+1", "PRICE_FORMAT"),
        ("sku,价格\nEX-01,1\nEX-01 ,3", "DUPLICATE_SKU"),
        ("sku,价格\nEX-01,1,3", "BAD_SHEET"),
        ("sku,价格\nEX-01,1\nMore,", "PRICE_FORMAT"),
        ('sku,价格\n"X,5', "BAD_SHEET"),
        ("sku,price\nEX-01,\x00", "BAD_SHEET"),
        ("sku,price\nA\u200b1,4", "BAD_SKU"),
        ("sku,price\n" + "\n".join(f"{n},2" for n in range(361)), "BAD_SHEET"),
    ],
)
def test_reject_csv(ui, sheet, code):
    fault(ui.post(PRICE + "preview", json={"sheet": sheet, "revision": 0}), 422, code)
    assert search(ui)["revision"] == 0


def test_no_partial_save_and_preview_rechecks_scope(ui, app):
    example(ui, 1)
    bad = {"revision": 0, "sheet": "SKU,价格\nEX-01,128\nex-01,88"}
    fault(ui.post(PRICE + "preview", json=bad), 422, "UNKNOWN_SKU")
    _, first = plan(ui, sheet="SKU,价格\nEX-01,128")
    fault(ui.put(TARGET, json=dict(first, confirmed=False)), 409, "CONFIRMATION_REQUIRED")
    fault(ui.put(TARGET, json=dict(first, sheet="SKU,价格\nEX-01,110")), 409, "PRICES_CHANGED")
    assert search(ui)["targets"] == 0
    example(ui, 1)
    fault(ui.put(TARGET, json=first), 409, "PRICES_CHANGED")
    saved = set_price(ui, "128.00")
    assert saved["revision"] == 1 and search(ui, filter="change")["total"] == 2
    fault(ui.put(TARGET, json=first), 409, "PRICES_CHANGED")
    pv, no_op = plan(ui, sheet="目标价,商品编号\n128,EX-01")
    assert pv["changed"] == 0 and pv["items"][0]["changes"] == 2
    fault(ui.put(TARGET, json=no_op), 422, "NO_CHANGE")
    _, updated = plan(ui, sheet="SKU,价格\nEX-01,99.5")
    ok(ui.put(TARGET, json=updated))
    fault(ui.put(TARGET, json=dict(updated, sheet=first["sheet"])), 409, "ID_CONFLICT")
    set_price(ui, None)
    assert search(ui)["targets"] == 0 and search(ui)["counts"]["unset"] == 2
    with app.state.workdesk.session() as con:
        assert not any("SKU,价格" in body for (body,) in con.execute("SELECT body FROM entries"))


def test_posters_no_price_and_wrong_currency(ui):
    piece = create(ui, "poster")
    poster = approved(ui, piece, [0])
    example(ui, 1)
    set_price(ui, "$199.00")
    data = search(ui)
    assert data["counts"]["manual"] == 2
    assert any("币种" in i["check"]["reason"] for i in data["items"])
    assert any("价格层" in i["check"]["reason"] for i in data["items"])
    for row in data["items"]:
        fault(
            ui.put(PICKS, json={"revision": 0, "price_revision": 1, "items": [row["shot"]["ref"]]}),
            422,
            "PRICE_NOT_EDITABLE",
        )
    rec = check(ui, request(poster))
    assert rec["price_reviews"] == 1 and rec["items"][0]["price_check"]["state"] == "manual"
    fault(ui.post(JOBS + "/" + rec["id"] + "/confirm", json=sign(rec)), 409, "PRICES_UNCONFIRMED")
    set_price(ui, "199")
    assert search(ui)["counts"]["manual"] == 1 and search(ui)["counts"]["matched"] == 1


def test_merged_skus_stay_distinct_on_template_copy(ui, auth):
    from tests.test_templates_selection import make_selection, png

    sel, *_ = make_selection(
        ui,
        auth,
        None,
        raws=[png(), png((100, 130, 200))],
        fields=[
            {"sku_id": sku, "product_name": "香氛", "price": price, "selling_point": "日常"}
            for sku, price in [("A-1", "0"), ("a-1", "29")]
        ],
    )
    decide(ui, sel, [c["id"] for c in sel["candidates"]])
    original = page(ui)
    a, b = original["items"]
    ok(
        ui.post(
            BASE + "catalog/groups",
            json={
                "revision": original["revision"],
                "id": a["id"],
                "other": b["id"],
                "confirmed": True,
                "request_id": new_id(),
            },
        )
    )
    assert page(ui)["total"] == 1
    set_price(ui, "¥39.00", "A-1")
    data = search(ui, query="香氛")
    assert data["total"] == len(sel["candidates"]) == 4 and {
        r["sku"] for r in search(ui, filter="unset")["items"]
    } == {"a-1"}
    changes = search(ui, filter="change")["items"]
    assert len(changes) == 2 and {r["sku"] for r in changes} == {"A-1"}, data["items"][0]["check"]
    result = submit(ui, choose(ui, changes))
    assert [i["fields"]["price"] for i in result["frames"]] == ["¥39", "¥39"]
    assert result["frames"][0]["fields"]["title"] == "香氛"


def test_local_auth_and_strict_inputs(client, auth):
    for verb, path in (
        ("post", "search"),
        ("post", "preview"),
        ("put", "targets"),
        ("get", "picks"),
        ("put", "picks"),
        ("post", "copies"),
    ):
        assert client.request(verb, PRICE + path, json={}).status_code == 401
    for args in (
        {},
        {"sheet": "x" * 64001},
        {"sheet": "a", "entry": {"sku": "A", "price": None}},
        {"entry": {"sku": "X", "price": 0}},
        {"entry": {"sku": "X", "price": "9", "relpath": "x"}},
    ):
        assert client.post(PRICE + "preview", json=dict(revision=0, **args), headers=auth).status_code == 422
    for args in ({"filter": "future"}, {"query": "q" * 301}, {"offset": -1}, {"limit": 101}, {"path": ".."}):
        assert client.post(PRICE + "search", json=args, headers=auth).status_code == 422


def copy_body(selected):
    return {"request_id": new_id(), "proof": selected["proof"], "confirmed": True}


def test_multiple_windows_and_retracted_targets(ui):
    from concurrent.futures import ThreadPoolExecutor

    selection = example(ui, 2)
    updates = [plan(ui, entry={"sku": "EX-01", "price": p})[1] for p in ("15", "19")]
    with ThreadPoolExecutor(max_workers=2) as pool:
        assert sorted(pool.map(lambda d: ui.put(TARGET, json=d).status_code, updates)) == [200, 409]
    assert search(ui)["revision"] == 1
    changes = search(ui, filter="change")["items"]
    ref = changes[0]["shot"]["ref"]
    write = {"revision": 0, "price_revision": 1, "items": [ref]}
    assert ui.put(PICKS, json={**write, "items": [ref, ref]}).status_code == 422
    fault(ui.put(PICKS, json={**write, "items": [dict(ref, revision=100)]}), 409, "CATALOG_STALE")
    pending = ok(ui.put(PICKS, json=write))
    assert pending == ok(ui.put(PICKS, json=write))
    fault(ui.put(PICKS, json=dict(write, items=[])), 409, "PICKS_CHANGED")
    claim = copy_body(pending)
    fault(ui.post(COPY, json=dict(claim, confirmed=False)), 409, "CONFIRMATION_REQUIRED")
    fault(ui.post(COPY, json=dict(claim, proof="b" * 64)), 409, "PICKS_CHANGED")
    set_price(ui, "12.00", "EX-02")
    assert ok(ui.get(PICKS))["lines"][0]["valid"]
    fault(ui.put(PICKS, json=write), 409, "PRICES_CHANGED")
    fault(ui.post(COPY, json=claim), 409, "PICKS_CHANGED")
    set_price(ui, "10")
    updated = ok(ui.get(PICKS))
    assert not updated["lines"][0]["valid"] and updated["lines"][0]["check"]["target"] in ("¥15", "¥19")
    fault(ui.post(COPY, json=claim), 409, "PRICE_PICK_STALE")
    both = choose(ui, search(ui, filter="change")["items"])
    assert [row["valid"] for row in both["lines"]] == [False, True]
    choose(ui, [])
    pending = choose(ui, search(ui, filter="change")["items"])
    assert all(line["valid"] for line in pending["lines"])
    decide(ui, selection, [ref["candidate_id"]], "rejected")
    assert not any(i["valid"] for i in ok(ui.get(PICKS))["lines"])
    fault(ui.post(COPY, json=copy_body(pending)), 409, "PRICE_PICK_STALE")
    closed = search(ui, filter="archived")
    assert closed["total"] == 1 and not closed["items"][0]["shot"]
    assert closed["items"][0]["check"]["target"] == "¥10"
    set_price(ui, None)
    assert search(ui, filter="archived")["total"] == 0
    choose(ui, [])
    fault(ui.post(COPY, json=claim), 422, "EMPTY_PICKS")


def test_reopen_flags_only_the_affected_proof_and_keeps_its_snapshot(ui):
    from tests.test_deliveries import read

    source = example(ui, 2)
    req = request(source)
    req["candidate_ids"] = req["candidate_ids"][:1]
    proof = check(ui, req)
    assert not proof["prices_changed"]
    set_price(ui, "35", "EX-02")
    assert read(ui, proof) == proof
    set_price(ui, "150")
    assert read(ui, proof) == {**proof, "prices_changed": True}
    second = check(ui, {**req, "request_id": new_id()})
    assert not second["prices_changed"]
    set_price(ui, "150.01")
    assert read(ui, second) == {**second, "prices_changed": True}
    set_price(ui, None)
    assert read(ui, second)["prices_changed"]
    assert read(ui, proof) == proof


def test_single_mismatch_and_mixed_product_receipts_frozen(ui):
    from tests.test_deliveries import endpoint, read

    source = example(ui, 2)
    old = pack(ui, check(ui, request(source)))
    old_bytes = verify_zip(ui, old["files"][0], old["items"])
    assert "价格核对" not in manifest(old_bytes)[0]
    virtual = view(ui, picked(ui, [p["cover"] for p in page(ui)["items"]]))
    before = check(ui, request(virtual))
    set_price(ui, "131.31")
    fault(
        ui.post(endpoint(before) + "/confirm", json=dict(sign(before), accept_prices=True)),
        409,
        "PRICES_CHANGED",
    )
    single = request(source)
    single["candidate_ids"] = single["candidate_ids"][:1]
    stale = check(ui, single)
    assert stale["price_reviews"] == 1 and len(stale["items"]) == 2
    assert {i["price_check"]["target"] for i in stale["items"]} == {"¥131.31"}
    set_price(ui, "118")
    fault(
        ui.post(endpoint(stale) + "/confirm", json=dict(sign(stale), accept_prices=True)),
        409,
        "PRICES_CHANGED",
    )
    ready = check(ui, request(virtual))
    assert ready["price_reviews"] == 1 and ready["from_catalog"]
    assert {i["price_check"]["state"] for i in ready["items"]} == {"change", "unset"}
    fault(ui.post(endpoint(ready) + "/confirm", json=sign(ready)), 409, "PRICES_UNCONFIRMED")
    affirm = dict(sign(ready), accept_prices=True)
    if ready["warnings"]:
        fault(
            ui.post(endpoint(ready) + "/confirm", json=dict(affirm, accept_warnings=False)),
            409,
            "WARNINGS_UNCONFIRMED",
        )
    assert ok(ui.post(endpoint(ready) + "/confirm", json=affirm))["status"] == "packing"
    finished = read(ui, ready)
    assert finished["status"] == "succeeded", finished["error"]
    assert len(finished["files"]) == 3
    whole, *parts = [manifest(verify_zip(ui, f, finished["items"])) for f in finished["files"]]
    assert whole == [row for part in parts for row in part]
    assert {i["价格核对"] for i in whole} == {"与目标价不同，已人工确认", "未设目标价"}
    assert all(i["目标价"] == ("¥118" if i["SKU"] == "EX-01" else "") for i in whole)
    set_price(ui, None)
    assert finished == read(ui, ready) == ok(ui.post(endpoint(ready) + "/confirm", json=affirm))
    assert old == read(ui, old) and old_bytes == verify_zip(ui, old["files"][0], old["items"])
    assert not check(ui, request(source))["price_reviews"]


def test_missing_file_and_receipt_cannot_overwrite(ui, app):
    from app.services import templates

    event = example(ui, 1)
    set_price(ui, "120")
    pending = choose(ui, search(ui)["items"])
    path, _ = templates.candidate_file(
        app.state.workdesk, event["id"], pending["lines"][0]["ref"]["candidate_id"]
    )
    before = path.read_bytes()
    path.unlink()
    assert not ok(ui.get(PICKS))["lines"][0]["valid"]
    claim = copy_body(pending)
    fault(ui.post(COPY, json=claim), 409, "CATALOG_STALE")
    path.write_bytes(before)
    assert ok(ui.get(PICKS))["lines"][0]["valid"]
    result = ok(ui.post(COPY, json=claim))
    set_price(ui, "133")
    assert ok(ui.post(COPY, json=claim)) == result
    fault(ui.post(COPY, json=dict(claim, proof="0" * 64)), 409, "ID_CONFLICT")
    fault(
        ui.post(
            BASE + "catalog/actions",
            json={"action": "campaign", "request_id": claim["request_id"], "revision": 1},
        ),
        409,
        "ID_CONFLICT",
    )


@pytest.mark.parametrize("when", ["queued", "rendered", "obscured", "changed_asset"])
def test_never_commit_stale_or_invisible_render(ui, app, monkeypatch, when):
    from app.services import campaign_render, campaigns, pricing_picks
    from app.services.pricing_types import PriceCopy

    event = create(ui)
    approved(ui, event, [0])
    original = raw(ui, event)
    set_price(ui, "130")
    pending = choose(ui, search(ui)["items"])
    desk = app.state.workdesk
    receipt, work = pricing_picks.handoff(desk, PriceCopy.model_validate(copy_body(pending)))
    if when == "queued":
        set_price(ui, "129")
    elif when == "rendered":
        save_image = campaigns._save_image

        def interrupt(*args, **kwargs):
            path = save_image(*args, **kwargs)
            set_price(ui, "129")
            return path

        monkeypatch.setattr(campaigns, "_save_image", interrupt)
    else:
        renderer = campaign_render.render_image

        def alter(desk, frame):
            cloned = frame.model_copy(deep=True)
            cloned.fields["price"] = "¥199" if when == "obscured" else "¥47"
            return renderer(desk, cloned)

        monkeypatch.setattr(campaign_render, "render_image", alter)
    campaigns.execute(desk, work)
    failed = ok(ui.get(BASE + "campaign-jobs/" + receipt.id))
    assert failed["status"] == "failed"
    reason = {"obscured": "遮住", "changed_asset": "还原"}.get(when, "目标价")
    assert reason in failed["error"], failed["error"]
    assert not desk.get("campaign", receipt.campaign_id) and original == raw(ui, event)
    assert not list(desk.sandbox.resolve_rel("campaigns/" + receipt.campaign_id).rglob("*.png"))


def test_last_copy_stays_accessible_without_mutating_the_proof(ui):
    example(ui, 1)
    set_price(ui, "150")
    before = choose(ui, search(ui)["items"])
    assert before["latest"] is None
    item = submit(ui, before)
    after = ok(ui.get(PICKS))
    assert after["latest"]["status"] == "succeeded"
    assert after["latest"]["proof"] == before["proof"] == after["proof"]
    assert ok(ui.get(BASE + "campaign-jobs/" + after["latest"]["id"]))["campaign_id"] == item["id"]
    cleared = choose(ui, [])
    assert cleared["latest"] == after["latest"] and cleared["proof"] != before["proof"]

"""One local orchestration board across products, approvals and editable versions."""

from __future__ import annotations

import pytest
from app.core.timeutil import new_id
from app.services.catalog_refs import key

from tests.test_catalog import CAT, ok
from tests.test_deliveries import example
from tests.test_finals import info, put
from tests.test_pricing import manifest, set_price

BASE = CAT.replace("/catalog/", "/launch/")
PLANS = BASE + "schemes"


@pytest.fixture
def ui(client, auth):
    client.headers.update(auth)
    return client


def daily(ui):
    return ok(ui.get(PLANS))[0]


def save_plan(ui, prior=None, name="活动版", **kwargs):
    default = daily(ui)
    rid = (prior or {}).get("id", new_id())
    p = {**(prior or default)["scheme"], "name": name, **kwargs}
    return ok(
        ui.put(
            PLANS + "/" + rid,
            json={"revision": (prior or {}).get("revision", 0), "scheme": p, "confirmed": True},
        )
    )


def new_card(ui, sku, name="新商品", rev=0, **kw):
    return ok(
        ui.post(
            BASE + "cards", json={"revision": rev, "confirmed": True, "card": {"sku": sku, "name": name, **kw}}
        )
    )


def query(ui, plan, **params):
    return ok(ui.post(BASE + "board", json={"plan": plan["id"], **params}))


def route(plan, unit):
    return PLANS + "/" + plan["id"] + "/products/" + unit


def get(ui, plan, sku="EX-01"):
    return ok(ui.get(route(plan, key("sku", sku))))


def edit_req(item, **changes):
    return {
        "request_id": new_id(),
        "confirmed": True,
        "stamp": item["row"]["stamp"],
        "edition": {**item["edition"], **changes},
    }


def save(ui, item, **changes):
    return ok(ui.put(route(item["plan"], item["row"]["unit"]), json=edit_req(item, **changes)))


def picks(*items):
    return {
        "plan": items[0]["plan"]["id"],
        "picks": [{k: item["row"][k] for k in ("unit", "stamp")} for item in items],
    }


def test_empty_and_manual_starter(ui):
    d = daily(ui)
    assert query(ui, d)["total"] == 0
    for sku in ("0a", "0A", "00a"):
        new_card(ui, sku)
    assert query(ui, d, query="0A")["total"] == 3
    a = get(ui, d, "0a")
    assert a["row"]["state"] == "missing" and len(a["row"]["cells"]) == 4
    assert len(query(ui, d, limit=1, focus=a["row"]["unit"])["rows"]) == 1
    a = save(ui, a, title="仅日常店铺")
    assert get(ui, d, "0A")["edition"]["title"] != "仅日常店铺"
    assert get(ui, d, "0a")["edition"]["title"] == "仅日常店铺"
    other = save_plan(ui)
    assert get(ui, other, "0a")["edition"]["title"] != "仅日常店铺"


def test_inherit_independent_and_stale(ui):
    example(ui, 2)
    put(ui, info(ui))
    d = daily(ui)
    b = save_plan(ui, slots=d["scheme"]["slots"][:1], sections=[], copy_required=False)
    item = get(ui, b)
    assert item["row"]["state"] == "review"
    assert item["edition"]["images"]["main"]["ref"] == info(ui)["lines"][0]["shot"]["ref"]
    path = route(b, item["row"]["unit"])
    req = edit_req(item)
    after = ok(ui.put(path, json=req))
    assert after == ok(ui.put(path, json=req)) and after["row"]["state"] == "ready"
    assert ui.put(path, json=edit_req(item, title="并发")).status_code == 409
    wrong = get(ui, b, "EX-02")
    assert (
        ui.put(
            route(b, wrong["row"]["unit"]), json=edit_req(wrong, images=after["edition"]["images"])
        ).status_code
        == 409
    )
    assert not get(ui, d)["row"]["saved"]
    assert get(ui, b) == after
    save_plan(ui, b, language="英语")
    assert get(ui, b)["row"]["state"] == "review"
    assert ui.put(path, json=edit_req(after)).status_code == 409
    updated = save(ui, get(ui, b), title="新名称")
    old = updated["versions"][0]
    assert (
        ok(ui.get(path + "/version/" + old["id"], params={"revision": old["revision"]}))["edition"]
        == item["edition"]
    )


def test_launch_needs_auth(client):
    assert client.get(PLANS).status_code in (401, 403)


def copy_of(price="¥199"):
    return {
        "title": "夏日香氛",
        "description": f"定价 {price}，容量 199ml",
        "points": ["轻盈"],
        "keywords": ["香氛", "轻盈"],
    }


def page_of(price="¥199", sku="EX-01"):
    return {
        "name": "夏日香氛",
        "sku": sku,
        "photos": [],
        "width": 750,
        "theme": "glacier",
        "font": "modern",
        "price": price,
        "blocks": [
            {
                "id": new_id(),
                "title": "夏日香氛",
                "body": "容量 199ml",
                "kind": "hero",
                "layout": "type",
                "height": 85,
                "price": True,
            }
        ],
    }


def complete(ui):
    example(ui, 2)
    put(ui, info(ui))
    plan = save_plan(ui, slots=daily(ui)["scheme"]["slots"][:1])
    a = get(ui, plan)
    assert a["edition"]["price"] == "¥199"
    return save(ui, a, page=page_of(), listing=copy_of())


def propose(ui, product, **opts):
    body = {**picks(product), "field": "price", "value": "149", **opts}
    result = ok(ui.post(BASE + "revisions/preview", json=body))
    return result, {**body, "request_id": new_id(), "proof": result["proof"], "confirmed": True}


def commit(ui, body):
    payload = ok(ui.post(BASE + "revisions/apply", json=body))
    assert ok(ui.post(BASE + "revisions/apply", json=body)) == payload
    return payload


def test_price_copy_scope_and_history(ui):
    a = complete(ui)
    assert a["row"]["state"] == "ready"
    r, cmd = propose(ui, a)
    assert {l["section"] for l in r["lines"]} == {"art", "copy", "page"}
    assert "199ml" in r["proposals"][0]["edition"]["listing"]["description"]
    skip = next(l["id"] for l in r["lines"] if l["section"] == "copy")
    trial, partial = propose(ui, a, exclude=[skip])
    assert trial["proposals"][0]["edition"]["listing"] == a["edition"]["listing"]
    assert ui.post(BASE + "revisions/apply", json={**partial, "proof": cmd["proof"]}).status_code == 409
    commit(ui, cmd)
    b = get(ui, a["plan"])
    assert b["edition"]["page"]["price"] == "¥149"
    assert "¥149" in b["edition"]["listing"]["description"]
    assert b["edition"]["images"]["main"]["edits"] == {"price": "¥149"}
    assert get(ui, daily(ui))["edition"]["price"] == "¥199"
    image = ok(
        ui.post(
            BASE + "art",
            json={"unit": b["row"]["unit"], "plan": a["plan"]["id"], "art": b["edition"]["images"]["main"]},
        )
    )
    assert image["layers"]["price"] == "¥149"
    assert ui.post(BASE + "revisions/apply", json={**cmd, "request_id": new_id()}).status_code == 409
    assert ui.post(BASE + "revisions/apply", json={**cmd, "confirmed": False}).status_code == 409
    assert len(get(ui, a["plan"])["versions"]) == 1


def test_missing_source_and_retraction(ui, app):
    from app.services import templates

    from tests.test_deliveries import decide

    a = complete(ui)
    main = a["edition"]["images"]["main"]["ref"]
    desk = app.state.workdesk
    sel = desk.get("campaign_selection", main["selection_id"])
    source = templates._rel_path(desk, sel["data"]["candidates"][0]["relpath"])
    raw = source.read_bytes()
    source.unlink()
    assert get(ui, a["plan"])["row"]["state"] == "review"
    source.write_bytes(raw)
    assert get(ui, a["plan"])["row"]["state"] == "ready"
    decide(ui, sel, [main["candidate_id"]], "rejected")
    assert get(ui, a["plan"])["row"]["state"] == "review"


def test_price_change_and_zero(ui):
    a = complete(ui)
    _r, cmd = propose(ui, a)
    set_price(ui, "0")
    assert ui.post(BASE + "revisions/apply", json=cmd).status_code == 409
    b = get(ui, a["plan"])
    assert b["row"]["target"] == "¥0" and b["row"]["state"] == "review"
    _, cmd = propose(ui, b, value="0")
    commit(ui, cmd)
    assert get(ui, a["plan"])["row"]["state"] == "ready"


PACK = BASE + "packages"


def check(ui, *items):
    req = {**picks(*items), "request_id": new_id()}
    first = ok(ui.post(PACK, json=req))
    assert ok(ui.post(PACK, json=req))["id"] == first["id"]
    job = ok(ui.get(PACK + "/" + first["id"]))
    assert job["status"] == "ready", job["error"]
    return job


def send(ui, job, mode="full"):
    url = PACK + "/" + job["id"]
    req = {"proof": job["proof"], "confirmed": True, "accept_warnings": True, "mode": mode}
    assert ok(ui.post(url + "/confirm", json=req))["status"] == "packing"
    assert ok(ui.post(url + "/confirm", json=req))["status"] == "succeeded"
    d = ok(ui.get(url))
    assert d["status"] == "succeeded", d["error"]
    return d, ui.get(d["file"]["file_url"]).raise_for_status().content


def test_original_pack_and_changed_only(ui):
    a = complete(ui)
    first = check(ui, a)
    assert first["total"] == 3 and first["changed"] == 3
    url = PACK + "/" + first["id"]
    assert ok(ui.get(url + "/sample", params={"index": 0}))["image"]["width"] == 800
    assert "199ml" in ok(ui.get(url + "/sample", params={"index": 2}))["text"]
    initial, raw = send(ui, first)
    assert len(manifest(raw)) == 3
    second = check(ui, a)
    assert second["changed"] == 0
    assert (
        ui.post(
            PACK + "/" + second["id"] + "/confirm",
            json={"proof": second["proof"], "mode": "delta", "confirmed": True},
        ).status_code
        == 409
    )
    _, cmd = propose(ui, a)
    commit(ui, cmd)
    assert ok(ui.get(PACK + "/" + second["id"]))["stale"]
    b = get(ui, a["plan"])
    delta = check(ui, b)
    assert [f["change"] for f in delta["items"]] == ["replace"] * 3
    updated, raw2 = send(ui, delta, "delta")
    assert updated["included"] == 3
    assert all(r["操作"] == "替换" and r["上次交付"] == first["id"] for r in manifest(raw2))
    assert ui.get(initial["file"]["file_url"]).content == raw
    assert "199ml" in ok(ui.get(url + "/sample", params={"index": 2}))["text"]
    assert "¥149" in ok(ui.get(PACK + "/" + delta["id"] + "/sample", params={"index": 2}))["text"]
    assert check(ui, b)["changed"] == 0


def test_reorder_only_no_duplicate_payload_and_remove(ui):
    import io
    from zipfile import ZipFile

    from tests.test_campaign_edits import approved, create

    example(ui, 1)
    c = create(ui, "poster")
    approved(ui, c, [0])
    p = save_plan(ui, sections=[], copy_required=False)
    a = get(ui, p)
    pic = [{"ref": q["shot"]["ref"]} for q in a["choices"]]
    assert len(pic) == 2
    b = save(ui, a, images={"main": pic[0], "scene": pic[1]})
    initial, _ = send(ui, check(ui, b))
    thumbnail = ok(ui.get(PACK + "/" + initial["id"] + "/sample", params={"index": 1}))["image"]
    rev = save(ui, b, images={"main": pic[1], "scene": pic[0]})
    after = check(ui, rev)
    assert [d["change"] for d in after["items"]] == ["move", "move"]
    done, raw = send(ui, after, "delta")
    assert done["included"] == 0
    from tests.test_catalog import page

    def sample(j):
        return ok(ui.get(PACK + "/" + j["id"] + "/sample", params={"index": 0}))["image"]

    assert sample(done) == thumbnail
    source = page(ui, "EX-01")["items"][0]["latest"]["launch"]
    assert source["cover"] == initial["id"] and source["index"] == 1
    assert ZipFile(io.BytesIO(raw)).namelist() == ["交付清单.csv", "替换说明.txt"]
    save_plan(ui, p, slots=p["scheme"]["slots"][:1])
    last = check(ui, save(ui, get(ui, p)))
    assert [d["change"] for d in last["items"]] == ["same", "remove"]
    final, _ = send(ui, last, "delta")
    assert final["included"] == 0 and sample(final) == thumbnail
    source = page(ui, "EX-01")["items"][0]["latest"]["launch"]
    assert source["cover"] == initial["id"] and source["index"] == 1
    assert ui.get(PACK + "/" + final["id"] + "/sample", params={"index": 1}).status_code == 404


def test_pack_blocks_change_and_wrong_proof(ui):
    a = complete(ui)
    first = check(ui, a)
    early = check(ui, a)
    url = PACK + "/" + early["id"]
    good = {"proof": early["proof"], "mode": "full", "confirmed": True, "accept_warnings": True}
    assert ui.post(url + "/confirm", json={**good, "proof": "0" * 64}).status_code == 409
    assert ui.post(url + "/confirm", json={**good, "confirmed": False}).status_code == 409
    send(ui, first)
    assert ui.post(url + "/confirm", json=good).status_code == 409
    assert ok(ui.post(url + "/cancel"))["status"] == "cancelled"
    assert len(ok(ui.get(PACK))) == 2


RUNS = BASE + "runs"
ORDER = "主图别动，按上次的风格，只补两张缺的场景图"


def pair(ui):
    example(ui, 2)
    plan = save_plan(ui, sections=[], copy_required=False)
    items = []
    for sku in ("EX-01", "EX-02"):
        put(ui, info(ui, sku))
        items.append(save(ui, get(ui, plan, sku)))
    return items


def order(ui, *items, **extra):
    body = {**picks(*items), "text": ORDER, "request_id": new_id(), **extra}
    run = ok(ui.post(RUNS, json=body))
    assert run == ok(ui.post(RUNS, json=body))
    return run


def at(run, cmd):
    return RUNS + "/" + run["id"] + "/" + cmd


def choose(work, *idx, trial=True):
    return {"revision": work["revision"], "trial": trial, "ids": [work["lines"][i]["id"] for i in idx]}


def quote(ui, work, *idx, trial=True):
    body = choose(work, *idx, trial=trial)
    offer = ok(ui.post(at(work, "estimate"), json=body))
    return dict(**body, request_id=new_id(), confirmed=True, digest=offer["digest"])


def begin(ui, work, *idx, trial=True):
    body = quote(ui, work, *idx, trial=trial)
    reply = ok(ui.post(at(work, "start"), json=body))
    assert reply == ok(ui.post(at(work, "start"), json=body))
    return reply


def review(ui, work, i, accept=True):
    body = {
        "revision": work["revision"],
        "line": work["lines"][i]["id"],
        "accept": accept,
        "confirmed": True,
        "request_id": new_id(),
    }
    val = ok(ui.post(at(work, "decide"), json=body))
    assert val == ok(ui.post(at(work, "decide"), json=body))
    return val


def test_trial_required_recovery_and_selective_retry(ui):
    a, b = pair(ui)
    work = order(ui, a, b)
    assert work["mode"] == "local" and [l["slot"] for l in work["lines"]] == ["scene", "scene"]
    assert ui.post(at(work, "estimate"), json=choose(work, 0, 1, trial=False)).status_code == 409
    offer = quote(ui, work, 0)
    assert ui.post(at(work, "start"), json={**offer, "confirmed": False}).status_code == 409
    assert ui.post(at(work, "start"), json={**offer, "digest": "0" * 64}).status_code == 409
    run = begin(ui, work, 0)
    assert run["waiting"] == 1 and run["lines"][0]["candidate"]
    assert run == ok(ui.post(at(run, "sync")))
    assert get(ui, a["plan"])["row"]["state"] == "missing"
    other = order(ui, a)
    assert ui.post(at(other, "estimate"), json=choose(other, 0)).status_code == 409
    trial = review(ui, run, 0)
    assert trial["passed"] == 1 and not trial["stale"]
    saved = get(ui, a["plan"])
    assert saved["row"]["state"] == "ready"
    assert saved["edition"]["images"]["main"] == a["edition"]["images"]["main"]
    assert ok(ui.get(RUNS + "/" + other["id"]))["stale"]
    rejected = review(ui, begin(ui, trial, 1, trial=False), 1, False)
    assert rejected["failed"] == 1
    assert ui.post(at(rejected, "estimate"), json=choose(rejected, 0, trial=False)).status_code == 409
    final = review(ui, begin(ui, rejected, 1, trial=False), 1)
    assert final["passed"] == 2 and final["lines"][0]["job"] == trial["lines"][0]["job"]
    assert final["lines"][1]["job"] != rejected["lines"][1]["job"]
    assert get(ui, a["plan"]) == saved
    assert get(ui, b["plan"], "EX-02")["row"]["state"] == "ready"
    assert len(ok(ui.get(RUNS, params={"plan": b["plan"]["id"]}))) == 2


def test_cancelled_or_stale_work_never_replaces_manual_art(ui):
    a, b = pair(ui)
    run = begin(ui, order(ui, a, b), 1)
    path = route(b["plan"], b["row"]["unit"])
    assert (
        ui.put(
            path,
            json=edit_req(
                b, images={**b["edition"]["images"], "scene": {"media": run["lines"][1]["candidate"]}}
            ),
        ).status_code
        == 422
    )
    new = save(ui, b, title="已人工处理")
    cmd = {
        "revision": run["revision"],
        "line": run["lines"][1]["id"],
        "accept": True,
        "confirmed": True,
        "request_id": new_id(),
    }
    assert ui.post(at(run, "decide"), json=cmd).status_code == 409
    stop = {"revision": run["revision"], "confirmed": True, "request_id": new_id()}
    cancelled = ok(ui.post(at(run, "cancel"), json=stop))
    assert cancelled["cancelled"] and cancelled["waiting"] == 0
    assert ui.post(at(cancelled, "estimate"), json=choose(cancelled, 1)).status_code == 409
    assert get(ui, b["plan"], "EX-02")["edition"] == new["edition"]


def test_empty_and_blocked_product(ui):
    new_card(ui, "A09")
    a = get(ui, daily(ui), "A09")
    run = order(ui, a)
    assert run["lines"][0]["status"] == "blocked" and len(run["lines"]) == 1
    assert ui.post(at(run, "estimate"), json=choose(run, 0)).status_code == 409


def test_only_vacant_and_selected_cells(ui):
    a, b = pair(ui)
    plan = a["plan"]
    assert query(ui, plan, gap="main")["total"] == 0
    assert query(ui, plan, gap="scene")["total"] == 2
    assert query(ui, plan, gap="scene")["rows"][0]["cells"][0]["picture"]
    body = {**picks(a), "request_id": new_id(), "slots": ["scene"], "text": "场景图不动，保留主图"}
    assert ui.post(RUNS, json=body).status_code == 422
    body.update(text=ORDER)
    result = ok(ui.post(RUNS, json=body))
    assert result["total"] == 1 and result["lines"][0]["sku"] == "EX-01"
    assert ui.post(RUNS, json={**body, **picks(b)}).status_code == 409


def test_local_works_when_optional_cloud_is_off(ui):
    q = ok(ui.post(BASE + "intent/quote", json={"text": ORDER}))
    assert not q["available"] and q["local"] == {"kinds": ["scene"], "background": "pearl"}
    assert not q["estimate"]
    req = {
        "text": ORDER,
        "model": q["model"],
        "digest": q["digest"],
        "estimate": 0.01,
        "request_id": new_id(),
        "confirmed": True,
    }
    assert ui.post(BASE + "intent", json=req).status_code == 503
    q = ok(ui.post(BASE + "intent/quote", json={"text": "保留主图，别改白底，只补冰川场景和细节特写"}))
    assert q["local"] == {"kinds": ["scene", "detail"], "background": "ice"}


@pytest.mark.parametrize("case", ["ok", "unknown", "scope", "repeat", "unmetered", "timeout", "init"])
def test_text_structured_only_and_never_replayed(ui, app, monkeypatch, case):
    from dataclasses import replace

    from app.services.launch import intent

    a, b = pair(ui)
    desk = app.state.workdesk
    desk.settings = replace(
        desk.settings,
        model_mode="api",
        api_vlm_model="unit-local",
        api_key="test",
        api_base_url="https://api.deepseek.com",
    )
    calls = []
    created = []

    class Stub:
        def __init__(self, cfg):
            created.append(True)
            if case == "init":
                raise ValueError()
            self.api_key = "test"
            self.provider = "unit"
            self.base_url = cfg.api_base_url

        def _request_json(self, method, **kw):
            calls.append(kw["json_body"])
            if case == "timeout":
                raise TimeoutError()
            message = {
                "scope": '{"kinds":["scene"],"background":"ice","sku":"EX-02"}',
                "unknown": '{"kinds":["bad"],"background":"ice"}',
                "repeat": '{"kinds":["scene","scene"],"background":"ice"}',
            }.get(case, '{"kinds":["scene","hero"],"background":"ice"}')
            return {
                "usage": {} if case == "unmetered" else {"prompt_tokens": 100, "completion_tokens": 10},
                "choices": [{"message": {"content": message}}],
            }

    monkeypatch.setattr(intent, "CloudApiModelAdapter", Stub)
    q = ok(ui.post(BASE + "intent/quote", json={"text": ORDER}))
    assert q["available"] and 0 < q["estimate"] < 0.10
    req = {
        "text": ORDER,
        "model": q["model"],
        "digest": q["digest"],
        "estimate": q["estimate"],
        "request_id": new_id(),
        "confirmed": True,
    }
    assert ui.post(BASE + "intent", json={**req, "confirmed": False}).status_code == 409
    assert ui.post(BASE + "intent", json={**req, "estimate": 0.001}).status_code == 409
    assert not created
    assert ok(ui.post(BASE + "intent", json=req))["status"] == "queued"
    result = ok(ui.get(BASE + "intent/" + req["request_id"]))
    assert result == ok(ui.post(BASE + "intent", json=req))
    assert calls == ([] if case == "init" else [intent.payload(q["model"], ORDER)])
    assert len(created) == 1
    if case == "ok":
        assert result["status"] == "succeeded" and result["cost"] > 0
        work = order(ui, a, intent_id=req["request_id"])
        assert work["background"] == "ice" and work["total"] == 1
        assert work["lines"][0]["sku"] == "EX-01" and not work["lines"][0]["job"]
        assert (
            ui.post(
                RUNS,
                json={**picks(b), "intent_id": req["request_id"], "request_id": new_id(), "text": "不一致"},
            ).status_code
            == 409
        )
    else:
        assert result["status"] == "failed" and result["error"] and result["suggestion"] is None


def test_claim_crash_needs_explicit_retry(ui, monkeypatch):
    from app.services import stories

    a, b = pair(ui)
    proposal = order(ui, a, b)
    original = stories._create

    def fail(*args):
        raise OSError("simulation")

    monkeypatch.setattr(stories, "_create", fail)
    bad = begin(ui, proposal, 0)
    assert bad["failed"] == 1 and not bad["running"]
    monkeypatch.setattr(stories, "_create", original)
    assert ok(ui.post(at(bad, "sync"))) == bad
    good = begin(ui, bad, 0)
    assert good["waiting"] == 1 and good["lines"][0]["job"] != bad["lines"][0]["job"]


def test_approved_art_is_free_until_accepted(ui):
    example(ui, 1)
    d = daily(ui)
    a = get(ui, d)
    slot = a["choices"][0]["shot"]["shot"]
    plan = save_plan(ui, slots=[d["scheme"]["slots"][0], {"key": "new", "kind": "custom", "label": slot}])
    work = order(ui, get(ui, plan), slots=["new"], text="只补副图")
    assert work["waiting"] == 1 and work["lines"][0]["reuse"] and not work["lines"][0]["job"]
    assert work["lines"][0]["cost"] == 0
    assert not get(ui, plan)["edition"]["images"]
    done = review(ui, work, 0)
    assert (
        done["passed"] == 1
        and get(ui, plan)["edition"]["images"]["new"]["ref"] == a["choices"][0]["shot"]["ref"]
    )


@pytest.mark.parametrize(
    ("text", "expect"),
    [
        ("主图不动，只给 EX-02 补场景图", ["EX-02"]),
        ("只给暖光白瓶补场景图", ["EX-02"]),
        ("跳过 EX-01，做其余商品的场景图", ["EX-02"]),
        ("只补一张场景图", ["EX-01"]),
        ("主图不要动，只补缺的场景图", ["EX-01", "EX-02"]),
        ("EX-02 别动，给 EX-01 补齐场景图", ["EX-01"]),
        ("保留主图和场景图", []),
        ("场景图别动，补主图", []),
    ],
)
def test_instruction_scope_preview_and_create_match(ui, text, expect):
    a, b = pair(ui)
    body = dict(**picks(a, b), text=text)
    preview = ok(ui.post(RUNS + "/outline", json=body))
    assert [x["row"]["sku"] for x in (a, b) if x["row"]["unit"] in preview["units"]] == expect
    req = {**body, "request_id": new_id()}
    response = ui.post(RUNS, json=req)
    if not expect:
        assert response.status_code == 422
    else:
        assert [l["sku"] for l in ok(response)["lines"]] == expect


def test_unchecked_sku_never_creates_work(ui):
    a, _ = pair(ui)
    for requested in ("EX-02", "ex-01", "EX-010"):
        body = {**picks(a), "text": "只给 " + requested + " 做一张场景图"}
        assert ui.post(RUNS + "/outline", json=body).status_code == 422
        assert ui.post(RUNS, json={**body, "request_id": new_id()}).status_code == 422


@pytest.mark.parametrize(
    ("text", "per_unit", "count"),
    [
        ("每件商品各补一张场景图", True, 2),
        ("每个 SKU 补两张场景图", True, 4),
        ("各补1张场景图", True, 2),
        ("补三张场景图", False, 3),
        ("总共只补1张场景图", False, 1),
        ("只给 EX-02 补 2 张场景图", False, 2),
        ("补0张场景图", False, 0),
    ],
)
def test_quantity_per_product_and_total(ui, text, per_unit, count):
    slots = daily(ui)["scheme"]["slots"] + [{"key": "other", "kind": "scene", "label": "第二张场景"}]
    plan = save_plan(ui, slots=slots)
    for sku in ("EX-01", "EX-02"):
        new_card(ui, sku)
    p = picks(get(ui, plan), get(ui, plan, "EX-02"))
    body = dict(**p, text=text)
    o = ok(ui.post(RUNS + "/outline", json=body))
    assert o["per_unit"] == per_unit
    assert sum(map(len, o["units"].values())) == count
    work = ui.post(RUNS, json=dict(**body, request_id=new_id()))
    if not count:
        assert work.status_code == 422
    else:
        assert len(ok(work)["lines"]) == count


def test_numerical_sku_and_ambiguous_quantity(ui):
    plan = daily(ui)
    for sku in ("1", "2"):
        new_card(ui, sku)
    body = picks(get(ui, plan, "1"), get(ui, plan, "2"))
    assert len(ok(ui.post(RUNS + "/outline", json=dict(**body, text="各补1张场景图")))["units"]) == 2
    for text in ("做两张场景，一张细节", "给新商品做场景图"):
        assert ui.post(RUNS + "/outline", json=dict(**body, text=text)).status_code == 422


def test_profile_or_plan_needs_explicit_check_even_after_changes(ui):
    a = complete(ui)
    plan = save_plan(ui, a["plan"], language="英文")
    b = get(ui, plan)
    assert b["row"]["notices"]
    _, change = propose(ui, b)
    commit(ui, change)
    updated = get(ui, plan)
    assert updated["row"]["state"] == "review"
    assert updated["edition"]["price"] == "¥149"
    assert save(ui, updated)["row"]["state"] == "ready"


@pytest.mark.parametrize(
    ("field", "old", "new"), [("title", "夏日香氛", "晴日香氛"), ("selling", "轻盈", "清新")]
)
def test_title_and_point_revision_preserves_unrelated_fields(ui, field, old, new):
    a = complete(ui)
    page = page_of()
    page["blocks"][0]["body"] = "轻盈 · 199ml"
    listing = copy_of()
    listing["description"] = "夏日香氛 轻盈 ¥199"
    a = save(ui, a, title="夏日香氛", selling="轻盈", page=page, listing=listing)
    diff, cmd = propose(ui, a, field=field, value=new)
    touched = [l for l in diff["lines"] if l["selected"]]
    assert {l["section"] for l in touched} >= {"copy", "page"}
    assert all(old in l["before"] and new in l["after"] for l in touched)
    commit(ui, cmd)
    current = get(ui, a["plan"])["edition"]
    assert current[field] == new and new in current["listing"]["description"]
    assert current["price"] == current["page"]["price"] == "¥199"
    assert "199ml" in current["page"]["blocks"][0]["body"]
    assert new not in str(a["edition"])


def test_local_render_requires_inspection_on_fallback(ui, monkeypatch):
    from types import SimpleNamespace

    from app.services import story_render

    a, _ = pair(ui)
    monkeypatch.setattr(story_render, "separate", lambda *_: SimpleNamespace(method="whole"))
    work = begin(ui, order(ui, a), 0)
    assert work["waiting"] and "没有替换背景" in work["lines"][0]["error"]
    assert get(ui, a["plan"])["edition"] == a["edition"]


def test_paid_shot_rejects_missing_confirmation_before_queue(ui, app, monkeypatch):
    from dataclasses import replace

    from app.services import stories

    a, _ = pair(ui)
    desk = app.state.workdesk
    desk.settings = replace(
        desk.settings, model_mode="api", api_image_model="unit", api_image_key="test", cost_per_image_cny=1.23
    )
    monkeypatch.setattr(stories, "_create", lambda *_: pytest.fail("unapproved start"))
    work = order(ui, a, method="ai")
    offer = ok(ui.post(at(work, "estimate"), json=choose(work, 0)))
    assert offer["mode"] == "api" and offer["estimate"] >= 1.23
    body = dict(**choose(work, 0), request_id=new_id(), digest=offer["digest"], confirmed=True)
    assert ui.post(at(work, "start"), json=body).status_code == 409
    assert ui.post(at(work, "start"), json=dict(**body, allow_cloud=True, note="不同场景")).status_code == 409
    assert ok(ui.get(RUNS + "/" + work["id"]))["running"] == 0


def test_excluded_price_still_requires_warning_before_delivery(ui):
    a = complete(ui)
    diff, _ = propose(ui, a)
    skip = [l["id"] for l in diff["lines"] if l["section"] == "copy"]
    _, body = propose(ui, a, exclude=skip)
    commit(ui, body)
    b = get(ui, a["plan"])
    job = check(ui, b)
    assert "其他标价" in next(f["flags"][0] for f in job["items"] if f["kind"] == "copy")
    assert (
        ui.post(
            PACK + "/" + job["id"] + "/confirm",
            json={"proof": job["proof"], "mode": "full", "confirmed": True},
        ).status_code
        == 409
    )


def test_detail_long_and_sections_multiple_sizes_rename(ui):
    a = complete(ui)
    settings = a["plan"]["scheme"]["sizes"]
    settings["targets"].append({"width": 900, "height": 1200, "name": "竖图"})
    p = save_plan(ui, a["plan"], sizes=settings, mode="both")
    b = save(ui, get(ui, p))
    first = check(ui, b)
    assert first["total"] == 5 and [x["key"] for x in first["items"]][-2:] == ["@long", "@copy"]
    send(ui, first)
    p = save_plan(ui, p, slots=[{"key": "main", "kind": "hero", "label": "封面"}])
    nxt = check(ui, save(ui, get(ui, p)))
    assert [x["change"] for x in nxt["items"]] == ["move", "move", "same", "same", "same"]
    assert send(ui, nxt, "delta")[0]["included"] == 0


def test_previous_backdrop_comes_from_last_accepted_and_same_plan(ui):
    a, b = pair(ui)
    instruction = "主图别动，按上次的风格，补一张场景图"

    def style():
        return ok(ui.post(RUNS + "/outline", json=dict(**picks(b), text=instruction)))

    assert style()["background"] == "pearl"
    test = begin(ui, order(ui, a, background="stone"), 0)
    assert style()["background"] == "pearl"
    review(ui, test, 0)
    assert style()["background"] == "stone"
    assert "上次" in style()["origin"]
    another = save_plan(ui, name="第二家", style="珍珠柔光，暖色展台")
    req = dict(**picks(get(ui, another)), text=instruction)
    assert ok(ui.post(RUNS + "/outline", json=req))["background"] == "pearl"
    req["text"] = "保留主图，补冰川背景的场景图"
    assert ok(ui.post(RUNS + "/outline", json=req))["background"] == "ice"


def test_neutral_floor_between_supports_and_alpha_preservation():
    from app.services.launch.local_scene import isolated, separate_floor
    from app.services.studio import separate
    from PIL import Image, ImageDraw

    scene = Image.new("RGBA", (320, 320), (240, 225, 222))
    brush = ImageDraw.Draw(scene)
    for y in range(228, 261):
        d = 34 - round(abs(y - 244) * 2)
        brush.line((82, y, 319, y), fill=(240 - d, 225 - d, 222 - d))
    brush.rounded_rectangle((40, 52, 278, 209), 12, fill=(239, 80, 4))
    for x in (60, 260):
        brush.rectangle((x - 3, 192, x + 3, 253), fill=(33, 29, 37))
    raw = separate(scene)
    assert raw.method == "solid" and raw.mask.getpixel((190, 244)) > 240
    refined = separate_floor(scene, raw)
    assert refined.mask.getpixel((190, 244)) < 10 and refined.mask.getpixel((319, 244)) < 10
    assert refined.mask.getpixel((60, 236)) > 220 and refined.mask.getpixel((260, 236)) > 220
    result = isolated(scene, raw)
    assert result.getchannel("A").getbbox()
    transparent = scene.copy()
    transparent.putpixel((0, 0), (0, 0, 0, 0))
    subject = separate(transparent)
    assert subject.method == "alpha" and separate_floor(transparent, subject) is subject


def test_hidden_selection_refreshes_after_last_gap_is_filled(ui):
    a, b = pair(ui)
    plan = a["plan"]
    selected = [x["row"]["unit"] for x in (a, b)]
    assert query(ui, plan, gap="scene", selected=selected)["total"] == 2
    run = begin(ui, order(ui, a), 0)
    review(ui, run, 0)
    state = query(ui, plan, gap="scene", selected=selected)
    assert [r["sku"] for r in state["rows"]] == ["EX-02"]
    assert [(r["sku"], r["state"]) for r in state["selected"]] == [("EX-01", "ready"), ("EX-02", "missing")]
    assert state["selected"][0]["stamp"] != a["row"]["stamp"]
    assert query(ui, plan, selected=[new_id()])["selected"] == []


def test_catalog_counts_only_delivered_skus_and_keeps_thumbnail_for_text_updates(ui):
    from tests.test_catalog import page, product

    a = complete(ui)
    plan = a["plan"]
    put(ui, info(ui, "EX-02"))
    draft = get(ui, plan, "EX-02")
    price = draft["edition"]["price"]
    b = save(ui, draft, page=page_of(price, "EX-02"), listing=copy_of(price))
    assert page(ui)["counts"]["delivered"] == 0
    full, raw = send(ui, check(ui, a, b))
    assert page(ui)["counts"]["delivered"] == 2
    updated = save(ui, a, listing={**a["edition"]["listing"], "description": "这次只更新描述"})
    delta, extra = send(ui, check(ui, updated, b), "delta")
    for sku, count in [("EX-01", 2), ("EX-02", 1)]:
        p = page(ui, sku)["items"][0]
        assert p["delivered"] == count
        events = product(ui, p)["deliveries"]
        assert len(events) == count
        assert events[-1]["id"] == full["id"] and events[-1]["launch"]["plan"] == plan["id"]
        assert ui.get(events[-1]["files"][0]["file_url"]).content == raw
        source = events[0]["launch"]
        assert source["cover"] == full["id"]
        assert ok(ui.get(PACK + "/" + source["cover"] + "/sample", params={"index": source["index"]}))["image"]
        if count == 2:
            assert events[0]["count"] == 1 and events[0]["id"] == delta["id"]
            assert ui.get(events[0]["files"][0]["file_url"]).content == extra
            assert source["mode"] == "delta"


def test_pending_profiles_are_searchable_and_never_count_as_approvals(ui):
    from PIL import Image

    from tests.test_campaign_edits import upload
    from tests.test_catalog import page, product

    a = new_card(ui, "010", "晨光")
    new_card(ui, "10", "晨光")
    assert page(ui)["total"] == 0
    first = page(ui, "晨光", include_profiles=True)
    assert first["total"] == first["counts"]["drafts"] == 2
    assert first["counts"]["archived"] == first["counts"]["approved"] == 0
    left = next(p for p in first["items"] if p["id"] == a["id"])
    assert left["has_profile"] and not left["reference"] and left["similar"] == 1
    assert product(ui, left, include_profiles=True)["shots"] == []
    photo = upload(ui, Image.new("RGB", (110, 114), "red"))
    new_card(ui, "010", "晨光", rev=1, photos=[photo])
    after = page(ui, "010", filter="drafts")["items"][0]
    assert after["reference"] == photo["key"] and after["cover"] is None
    assert after["skus"] == ["010"] and not after["approved"]
    other = product(ui, after, include_profiles=True)["matches"][0]
    assert other["skus"] == ["10"] and not other["reference"]
    group = {
        "revision": first["revision"],
        "id": a["id"],
        "other": other["id"],
        "request_id": new_id(),
        "confirmed": True,
    }
    ok(ui.post(CAT + "groups", json=group))
    grouped = page(ui, filter="drafts")
    joined = grouped["items"][0]
    assert grouped["total"] == 1 and joined["aliases"] == 2 and not joined["reference"]
    assert len(product(ui, joined, include_profiles=True)["members"]) == 2
    assert query(ui, daily(ui))["total"] == 2
    assert page(ui)["total"] == 0
    ok(
        ui.post(
            CAT + "groups",
            json={**group, "other": None, "request_id": new_id(), "revision": grouped["revision"]},
        )
    )
    assert page(ui, filter="drafts")["total"] == 2


def test_catalog_profile_retained_after_withdrawal_and_legacy_response_unchanged(ui):
    from tests.test_catalog import page
    from tests.test_deliveries import decide

    sel = example(ui, 1)
    a = page(ui)["items"][0]
    new_card(ui, "EX-01", "商品新名称")
    assert page(ui)["items"] == [a]
    p = page(ui, a["name"], include_profiles=True)["items"][0]
    assert p["name"] == "商品新名称" and p["approved"] and p["id"] == a["id"]
    assert page(ui, filter="drafts")["total"] == 0
    decide(ui, sel, [a["cover"]["ref"]["candidate_id"]], "rejected")
    assert page(ui)["total"] == 0
    rows = page(ui, filter="drafts")["items"]
    assert len(rows) == 1 and rows[0]["id"] == a["id"] and rows[0]["approved"] == 0


@pytest.mark.parametrize(
    ("text", "kinds", "protected"),
    [
        ("保护主图，只补暖色场景图", ["scene"], {"hero"}),
        ("我只想做暖色场景图，锁定主图", ["scene"], {"hero"}),
        ("主图不动，只补场景图", ["scene"], {"hero"}),
        ("保留原主图，只补场景图", ["scene"], {"hero"}),
        ("主图锁定，只补场景图", ["scene"], {"hero"}),
        ("主图保护好，只补场景图", ["scene"], {"hero"}),
        ("保护好主图，只补场景图", ["scene"], {"hero"}),
        ("不要改原主图，只补场景图", ["scene"], {"hero"}),
        ("保护主图和场景图，只补细节图", ["detail"], {"hero", "scene"}),
        ("主图、白底图和场景图都锁定，补细节", ["detail"], {"hero", "white", "scene"}),
        ("保留原主图和已有的白底图/主图，只补场景图", ["scene"], {"hero", "white"}),
        ("原主图和场景图都要保护好", [], {"hero", "scene"}),
        ("保护主图商品标志", ["hero"], set()),
        ("主图保护商品不变，补一张主图", ["hero"], set()),
        ("主图和场景图都要补", ["hero", "scene"], set()),
    ],
)
def test_launch_slot_protection_wording_is_surgical(text, kinds, protected):
    from app.services.launch import intent

    suggestion = intent.local(text)
    assert suggestion.kinds == kinds
    assert intent.protected(text) == protected


def test_launch_protection_failure_examples_keep_warm_scene_and_backdrop():
    from app.services.launch import intent

    for text, kinds in (
        ("保护主图，只补暖色场景图", ["scene"]),
        ("我只想做暖色场景图，锁定主图", ["scene"]),
    ):
        suggestion = intent.local(text)
        assert suggestion.kinds == kinds
        assert suggestion.background == "rouge"
        assert intent.protected(text) == {"hero"}


@pytest.mark.parametrize(
    "text",
    [
        "保护主图，只补暖色场景图",
        "我只想做暖色场景图，锁定主图",
    ],
)
def test_launch_protected_main_cannot_be_overridden_by_preview_create_or_manual(ui, text):
    new_card(ui, "UX-01")
    a = get(ui, daily(ui), "UX-01")
    body = picks(a)
    slots = a["plan"]["scheme"]["slots"]
    hero = [s["key"] for s in slots if s["kind"] == "hero"]
    scene = [s["key"] for s in slots if s["kind"] == "scene"]
    assert hero and scene

    preview = ok(ui.post(RUNS + "/outline", json={**body, "text": text}))
    assert preview["protected"] == hero
    assert set(preview["suggested"]) == set(scene)
    assert set(preview["units"][a["row"]["unit"]]) == set(scene)
    assert preview["background"] == "rouge"

    run = ok(ui.post(RUNS, json={**body, "text": text, "request_id": new_id()}))
    assert {line["slot"] for line in run["lines"]} == set(scene)
    assert {line["kind"] for line in run["lines"]} == {"scene"}
    assert not any(line["slot"] in hero for line in run["lines"])

    # Even selecting protected main slots manually cannot bypass protection.
    manual_body = {**body, "text": text, "slots": hero + scene}
    manual = ok(ui.post(RUNS + "/outline", json=manual_body))
    assert manual["protected"] == hero
    assert set(manual["suggested"]) == set(scene)
    assert set(manual["units"][a["row"]["unit"]]) == set(scene)
    manual_run = ok(
        ui.post(RUNS, json={**manual_body, "request_id": new_id()})
    )
    assert {line["slot"] for line in manual_run["lines"]} == set(scene)
    assert not any(line["slot"] in hero for line in manual_run["lines"])


def test_launch_protected_main_cannot_be_overridden_by_model_suggestion(ui, app, monkeypatch):
    from dataclasses import replace

    from app.services.launch import intent

    new_card(ui, "UX-01")
    a = get(ui, daily(ui), "UX-01")
    body = picks(a)
    slots = a["plan"]["scheme"]["slots"]
    hero = [s["key"] for s in slots if s["kind"] == "hero"]
    scene = [s["key"] for s in slots if s["kind"] == "scene"]
    text = "保护主图，只补暖色场景图"
    desk = app.state.workdesk
    desk.settings = replace(
        desk.settings,
        model_mode="api",
        api_vlm_model="unit-local",
        api_key="test",
        api_base_url="https://api.deepseek.com",
    )

    class Stub:
        def __init__(self, cfg):
            self.settings = cfg
            self.api_key = "test"
            self.provider = "unit"
            self.base_url = cfg.api_base_url

        def _request_json(self, method, **kw):
            return {
                "usage": {"prompt_tokens": 100, "completion_tokens": 10},
                "choices": [
                    {"message": {"content": '{"kinds":["hero","scene"],"background":"ice"}'}}
                ],
            }

    monkeypatch.setattr(intent, "CloudApiModelAdapter", Stub)
    q = ok(ui.post(BASE + "intent/quote", json={"text": text}))
    req = {
        "text": text,
        "model": q["model"],
        "digest": q["digest"],
        "estimate": q["estimate"],
        "request_id": new_id(),
        "confirmed": True,
    }
    assert ok(ui.post(BASE + "intent", json=req))["status"] == "queued"
    result = ok(ui.get(BASE + "intent/" + req["request_id"]))
    assert result["status"] == "succeeded"
    assert "hero" in result["suggestion"]["kinds"] and "scene" in result["suggestion"]["kinds"]

    work_body = {**body, "text": text, "intent_id": req["request_id"]}
    preview = ok(ui.post(RUNS + "/outline", json=work_body))
    assert preview["protected"] == hero
    assert set(preview["suggested"]) == set(scene)
    assert set(preview["units"][a["row"]["unit"]]) == set(scene)

    run = ok(ui.post(RUNS, json={**work_body, "request_id": new_id()}))
    assert {line["slot"] for line in run["lines"]} == set(scene)
    assert {line["kind"] for line in run["lines"]} == {"scene"}
    assert not any(line["slot"] in hero for line in run["lines"])
    assert run["background"] == "rouge"

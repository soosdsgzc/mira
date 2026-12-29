"""The trial, review and store upload are intentionally distinct human decisions."""

import io
from zipfile import ZipFile

import pytest
from app.core.timeutil import new_id
from app.services.series import projects, schema
from app.services.workdesk import Workdesk

from tests.test_launch import (
    check,
    daily,
    get,
    new_card,
    ok,
    picks,
    save,
    save_plan,
    send,
)
from tests.test_series_import import SERIES, ui, upload

RUN = SERIES + "projects"


def prepared(ui, sku="A", color="#385476", plan=None, keep=True):
    plan = plan or daily(ui)
    photo = upload(ui, sku + ".png", color)
    new_card(ui, sku, "松林 · " + sku, photos=[photo], selling="山茶与雪松", facts="90ml")
    item = get(ui, plan, sku)
    return save(ui, item, images={"main": {"media": photo["key"]}} if keep else {}, price="99")


def design(*items, targets=None, style=None):
    return {
        **picks(*items),
        "targets": targets or ["main", "scene", "@hero", "@copy"],
        "style": style or {},
        "name": "初春",
    }


def build(ui, *items, **kwargs):
    d = design(*items, **kwargs)
    p = ok(ui.post(SERIES + "outline", json=d))
    cmd = {**d, "request_id": new_id(), "confirmed": True, "proof": p["proof"]}
    res = ok(ui.post(RUN, json=cmd))
    assert ok(ui.post(RUN, json=cmd)) == res
    return res


def units(run):
    return [l["unit"] for l in run["lines"]]


def path(run, action=""):
    return RUN + "/" + run["id"] + ("/" + action if action else "")


def command(run, **kw):
    return {"revision": run["revision"], "request_id": new_id(), "confirmed": True, **kw}


def action(ui, run, method, **kw):
    req = command(run, **kw)
    return ui.post(path(run, method), json=req)


def make(ui, run, ids=None):
    selected = ids or units(run)
    cmd = command(run, units=selected)
    assert ok(ui.post(path(run, "start"), json=cmd))["status"] == "running"
    fresh = ok(ui.get(path(run)))
    assert ok(ui.post(path(run, "start"), json=cmd)) == fresh
    for line in fresh["lines"]:
        if line["unit"] in selected:
            assert line["status"] == "ready", line["error"]
    return fresh


def approve(ui, r, *ids):
    return ok(action(ui, r, "approve", units=ids or units(r)))


def shot(run, key="scene", n=0):
    line = run["lines"][n]
    f = next(f for f in line["frames"] if f["key"] == key)
    return {"unit": line["unit"], "key": key, "version": line["version"], "format": f["format"]}


def snapshot(ui, run, n=0, v=None):
    line = run["lines"][n]
    return ok(ui.get(path(run, f"takes/{line['unit']}/{v or line['version']}")))


def note(ui, run, key="scene", n=0):
    return ok(
        action(
            ui,
            run,
            "notes",
            **shot(run, key, n),
            box={"x": 0.2, "y": 0.6, "w": 0.6, "h": 0.3},
            text="阴影轻一点",
        )
    )


def update(ui, r, key="scene", n=0, **kw):
    line = r["lines"][n]
    return ok(action(ui, r, "change", version=line["version"], unit=line["unit"], key=key, **kw))


def test_series_two_products_end_to_end(ui):
    a = prepared(ui)
    b = prepared(ui, "B", "olive")
    run = build(ui, a, b)
    assert [[c["status"] for c in l["changes"]] for l in run["lines"]] == [
        ["keep", "make", "make", "make"]
    ] * 2
    assert action(ui, run, "start", units=units(run)).status_code == 409
    sample = make(ui, run, units(run)[:1])
    assert sample["made"] == 1 and len(sample["lines"][0]["frames"]) == 4
    assert get(ui, a["plan"], "A")["edition"] == a["edition"]
    assert action(ui, sample, "start", units=units(run)).status_code == 409
    ready = make(ui, sample, units(run)[1:])
    assert ready["made"] == 2
    assert ui.get(RUN, params={"plan": a["plan"]["id"]}).json()[0]["made"] == 2
    for n, item in enumerate([a, b]):
        ed = snapshot(ui, ready, n)["edition"]
        assert ed["images"]["main"] == item["edition"]["images"]["main"]
        assert ed["page"]["sku"] == item["row"]["sku"]
        assert ed["listing"]["title"] == item["edition"]["title"]
        for k in ["main", "scene", "@hero", "@copy"]:
            f = ok(ui.post(path(run, "frame"), json=shot(ready, k, n)))
            assert f["words"] if k == "@copy" else f["preview"]["jpeg"]
    done = approve(ui, ready)
    assert done["approved"] == 2 and done["status"] == "complete"
    items = [get(ui, a["plan"], sku) for sku in ("A", "B")]
    assert all(i["row"]["state"] == "ready" for i in items)
    full = check(ui, *items)
    assert full["total"] == 8 and {f["sha256"] for f in full["items"]} == {
        f["digest"] for l in done["lines"] for f in l["frames"]
    }
    first, original = send(ui, full)
    annotated = note(ui, done)
    feedback = annotated["lines"][0]["notes"][0]
    assert annotated["notes"] == 1
    assert action(ui, annotated, "approve", units=units(run)[:1]).status_code == 409
    changed = update(ui, annotated, note=feedback["id"], instruction="阴影减淡一点")
    assert changed["lines"][1] == done["lines"][1]
    assert len(changed["lines"][0]["affected"]) == 1
    assert snapshot(ui, changed, v=1) == snapshot(ui, done)
    assert snapshot(ui, changed)["assets"]["scene"]["style"]["shadow"] < 0.35
    assert (
        action(
            ui,
            changed,
            "change",
            version=2,
            unit=feedback["unit"],
            key="scene",
            note=feedback["id"],
            instruction="阴影减淡一点",
        ).status_code
        == 409
    )
    reviewed = ok(action(ui, changed, "resolve", unit=feedback["unit"], note=feedback["id"]))
    final = approve(ui, reviewed, feedback["unit"])
    assert final["status"] == "complete" and not final["notes"]
    changed_items = [get(ui, a["plan"], sku) for sku in ("A", "B")]
    delta = check(ui, *changed_items)
    assert delta["changed"] == 1
    _, blob = send(ui, delta, "delta")
    assert len(ZipFile(io.BytesIO(blob)).namelist()) == 3
    assert check(ui, *changed_items)["changed"] == 0
    assert ui.get(first["file"]["file_url"]).content == original


def test_approval_requirements_and_recovery(ui, app):
    r = build(ui, prepared(ui), prepared(ui, "B", "Gold"))
    desk = app.state.workdesk
    req = schema.Produce(**command(r, units=units(r)[:1]))
    assert projects.start(desk, r["id"], req)
    live = ok(ui.get(path(r)))
    assert action(ui, live, "stop", ticket=new_id()).status_code == 409
    stopped = ok(action(ui, live, "stop", ticket=req.request_id))
    projects.produce(desk, r["id"], req.request_id)
    assert ok(ui.get(path(r))) == stopped
    first = make(ui, stopped, units(r)[:1])
    req = schema.Produce(**command(first, units=units(r)[1:]))
    assert projects.start(desk, r["id"], req)
    other = Workdesk(desk.settings)
    paused = projects.detail(other, r["id"])
    assert paused.status == "interrupted" and paused.made == 1
    projects.produce(other, r["id"], req.request_id)
    assert projects.detail(other, r["id"]) == paused
    finished = make(ui, paused.model_dump(), units(r)[1:])
    assert finished["made"] == 2
    assert action(ui, finished, "approve", units=units(r), confirmed=False).status_code == 409
    assert action(ui, finished, "approve", units=units(r) * 2).status_code == 409
    assert ui.post(path(r, "frame"), json={**shot(finished), "format": "fake"}).status_code == 404


def test_stale_approval_atomic(ui):
    a = prepared(ui)
    b = prepared(ui, "B", "olive")
    r = build(ui, a, b)
    r = make(ui, r, units(r)[:1])
    r = make(ui, r, units(r)[1:])
    save(ui, b, title="更新后的方案")
    assert ok(ui.get(path(r)))["lines"][1]["stale"]
    assert action(ui, r, "approve", units=units(r)).status_code == 409
    assert get(ui, a["plan"], "A")["edition"] == a["edition"]
    assert approve(ui, r, units(r)[0])["approved"] == 1


def test_blank_preset_does_not_store_content(ui):
    req = {
        "name": "浅蓝系列",
        "style": {"scale": 0.64},
        "targets": ["scene", "@copy"],
        "request_id": new_id(),
        "confirmed": True,
    }
    url = SERIES + "presets"
    assert ui.post(url, json={**req, "sku": "A"}).status_code == 422
    assert ui.post(url, json={**req, "confirmed": False}).status_code == 409
    result = ok(ui.post(url, json=req))
    assert set(result) == {"style", "name", "targets", "id", "updated"}
    assert ok(ui.get(url)) == [result]
    assert ui.post(url, json={**req, "name": "换名"}).status_code == 409


def test_wrong_proof_and_missing_info(ui):
    a = prepared(ui)
    d = design(a)
    p = ok(ui.post(SERIES + "outline", json=d))
    c = {**d, "proof": p["proof"], "confirmed": True, "request_id": new_id()}
    assert ui.post(RUN, json={**c, "style": {"scale": 0.5}}).status_code == 409
    assert ui.post(RUN, json={**c, "targets": ["none"]}).status_code == 409
    assert ui.post(RUN, json={**c, "confirmed": False}).status_code == 409
    new_card(ui, "B")
    b = get(ui, daily(ui), "B")
    run = build(ui, b)
    assert all(c["status"] == "missing" for c in run["lines"][0]["changes"])
    assert ok(action(ui, run, "start", units=units(run)))["status"] == "running"
    assert ok(ui.get(path(run)))["lines"][0]["status"] == "failed"


def test_clip_and_unfixed_errors_stop_approval(ui):
    r = make(ui, build(ui, prepared(ui), style={"x": 0.12, "scale": 1.1}))
    assert any(f["flags"] for f in r["lines"][0]["frames"])
    assert action(ui, r, "approve", units=units(r)).status_code == 409
    moved = update(ui, r, style={"x": 0.55, "scale": 0.64})
    done = approve(ui, moved)
    assert done["approved"] == 1
    assert (
        action(ui, moved, "change", version=2, key="scene", unit=units(r)[0], restore=1).status_code == 409
    )
    revert = update(ui, done, restore=1)
    assert (
        snapshot(ui, revert)["edition"]["images"]["scene"] == snapshot(ui, r)["edition"]["images"]["scene"]
    )


def test_page_and_copy_isolated(ui):
    item = prepared(ui)
    r = make(ui, build(ui, item))
    changed = update(ui, r, "@hero", heading="微风", subtitle="30ml，售价 ¥119")
    assert snapshot(ui, changed)["edition"]["images"] == snapshot(ui, r)["edition"]["images"]
    flags = [v["message"] for f in changed["lines"][0]["frames"] if f["key"] == "@hero" for v in f["flags"]]
    assert any("价格" in flag for flag in flags) and any("规格" in flag for flag in flags)
    final = update(ui, changed, "@copy", heading="微风的香气", subtitle="¥99", points=["山茶", "雪松"])
    assert snapshot(ui, final)["edition"]["listing"]["points"] == ["山茶", "雪松"]
    assert snapshot(ui, final)["edition"]["page"] == snapshot(ui, changed)["edition"]["page"]


def test_twenty_items_three_views_fix_two_only(ui):
    from tests.test_series_import import command as to_save
    from tests.test_series_import import commit, preview

    plan = daily(ui)
    rows = []
    files = []
    for i in range(20):
        sku = f"SC-{i + 1:02d}"
        rows.append(
            {
                "sku": sku,
                "name": f"山间香气 {i + 1:02d}",
                "price": str(129 + i),
                "selling": "木调香氛",
                "facts": "90ml",
            }
        )
        for n, role in enumerate(["正面", "侧面", "细节"]):
            label = "图片" if i == 18 and n == 0 else "主图" if i == 19 and n == 1 else role
            name = ("ZZ" if i == 18 and n == 0 else sku) + "_" + label + ".png"
            files.append(upload(ui, name, (50 + i * 9, 60 + n * 80, 230 - i * 4)))
    rows[18]["names"] = {"front": "SC-19_正面.png"}
    batch = {"plan": plan["id"], "rows": rows, "files": files}
    p = preview(ui, batch)
    assert [x["result"] for x in p["rows"]] == ["new"] * 18 + ["conflict"] * 2
    ok(commit(ui, to_save(batch, p, list(range(18)))))
    rows[18]["choices"] = {"front": 54}
    rows[19]["choices"] = {"front": 57, "side": 58}
    p = preview(ui, batch)
    assert [x["result"] for x in p["rows"]] == ["same"] * 18 + ["new"] * 2
    assert ok(commit(ui, to_save(batch, p, [18, 19])))["added"] == 2
    assert all(m["result"] == "same" for m in preview(ui, batch)["rows"])
    items = []
    for row in rows:
        doc = get(ui, plan, row["sku"])
        photos = doc["profile"]["card"]["photos"]
        assert len(photos) == 3
        items.append(save(ui, doc, images={"main": {"media": photos[0]["key"]}}))
    r = build(ui, *items)
    assert sum(c["status"] == "keep" for l in r["lines"] for c in l["changes"]) == 20
    r = make(ui, r, units(r)[:1])
    trial = snapshot(ui, r)
    r = make(ui, r, units(r)[1:])
    assert snapshot(ui, r) == trial
    assert r["made"] == 20
    finished = approve(ui, r)
    complete = [get(ui, plan, row["sku"]) for row in rows]
    assert all(
        a["edition"]["images"]["main"] == b["edition"]["images"]["main"]
        for a, b in zip(items, complete, strict=True)
    )
    full = check(ui, *complete)
    assert full["total"] == 80
    old, raw = send(ui, full)
    revised = finished
    for index in [2, 17]:
        with_note = note(ui, revised, n=index)
        msg = with_note["lines"][index]["notes"][0]
        edited = update(ui, with_note, n=index, note=msg["id"], instruction="减淡阴影")
        revised = ok(action(ui, edited, "resolve", unit=msg["unit"], note=msg["id"]))
    r = approve(ui, revised, units(r)[2], units(r)[17])
    assert [l["version"] for l in r["lines"]] == [2 if i in (2, 17) else 1 for i in range(20)]
    products = [get(ui, plan, row["sku"]) for row in rows]
    delta = check(ui, *products)
    assert delta["changed"] == 2
    assert {i["sku"] for i in delta["items"] if i["change"] == "replace"} == {"SC-03", "SC-18"}
    _, small = send(ui, delta, "delta")
    assert len(ZipFile(io.BytesIO(small)).namelist()) == 4
    assert check(ui, *products)["changed"] == 0
    assert ui.get(old["file"]["file_url"]).content == raw


def test_one_of_each_area_own_selling_and_caption(ui):
    plan = save_plan(ui, sections=["hero", "benefits", "specs"])
    a = prepared(ui, plan=plan, keep=False)
    r = make(
        ui,
        build(
            ui,
            a,
            targets=["main", "scene", "@hero", "@benefits", "@specs", "@copy"],
            style={"show_price": True},
        ),
    )
    assert len(r["lines"][0]["frames"]) == 6
    diff = update(ui, r, "scene", price="88")
    assert any(f["level"] == "error" for img in diff["lines"][0]["frames"] for f in img["flags"])
    assert action(ui, diff, "approve", units=units(r)).status_code == 409
    corrected = update(ui, diff, "scene", price="99")
    assert approve(ui, corrected)["approved"] == 1


def test_background_reused_previous_approval(ui):
    a = prepared(ui)
    first = make(ui, build(ui, a))
    approve(ui, first)
    second = make(ui, build(ui, get(ui, daily(ui), "A")))
    assert snapshot(ui, second)["assets"]["scene"] == snapshot(ui, first)["assets"]["scene"]
    assert not snapshot(ui, second)["changed"]
    assert update(ui, second, instruction="换暖白背景")["lines"][0]["version"] == 2


def test_mixed_sizes_affected(ui):
    plan = save_plan(
        ui,
        sizes={
            "targets": [
                {"width": 800, "height": 800, "name": "方图"},
                {"width": 600, "height": 900, "name": "竖图"},
            ]
        },
    )
    a = prepared(ui, plan=plan)
    r = make(ui, build(ui, a))
    modified = update(ui, r, instruction="标题往左移动")
    assert len(modified["lines"][0]["affected"]) == 2
    assert len(modified["lines"][0]["frames"]) == 6
    approved = approve(ui, modified)
    packed = check(ui, get(ui, plan, "A"))
    assert sorted(f["sha256"] for f in packed["items"]) == sorted(
        f["digest"] for f in approved["lines"][0]["frames"]
    )


def test_shared_source_detected(ui):
    a, b = prepared(ui), prepared(ui, "B")
    r = build(ui, a, b)
    r = make(ui, r, units(r)[:1])
    r = make(ui, r, units(r)[1:])
    assert all(any("串款" in w["message"] for f in l["frames"] for w in f["flags"]) for l in r["lines"])


def test_invalid_scope_and_cross_sku_protection(ui):
    a = prepared(ui)
    b = prepared(ui, "B", "silver")
    d = design(a)
    assert (
        ui.post(
            SERIES + "outline",
            json={**d, "cuts": {b["row"]["unit"]: {"source": b["profile"]["card"]["photos"][0]["key"]}}},
        ).status_code
        == 422
    )
    outline = ok(
        ui.post(
            SERIES + "outline",
            json={**d, "cuts": {a["row"]["unit"]: {"source": b["profile"]["card"]["photos"][0]["key"]}}},
        )
    )
    assert outline["lines"][0]["changes"][1]["status"] == "missing"
    r = make(ui, build(ui, a))
    assert (
        action(
            ui,
            r,
            "change",
            key="scene",
            version=1,
            unit=units(r)[0],
            cut={"source": b["profile"]["card"]["photos"][0]["key"]},
        ).status_code
        == 409
    )
    assert (
        action(ui, r, "notes", **shot(r), box={"x": 0.9, "y": 0, "w": 0.9, "h": 1}, text="重做").status_code
        == 422
    )
    assert (
        action(
            ui, r, "change", key="scene", version=1, unit=units(r)[0], instruction="全部删掉"
        ).status_code
        == 422
    )


def test_repeated_edits_diff_from_approved_and_undo_only_one(ui):
    first = approve(ui, make(ui, build(ui, prepared(ui))))
    assert first["lines"][0]["approved_version"] == 1
    scene = update(ui, first, instruction="换暖白背景")
    both = update(ui, scene, "@hero", heading="包装细节")
    assert len(both["lines"][0]["affected"]) == 2
    assert len(snapshot(ui, both)["affected"]) == 1
    revert = update(ui, both, restore=1)
    pending = revert["lines"][0]["affected"]
    assert len(pending) == 1 and "详情" in pending[0]
    assert snapshot(ui, revert)["edition"]["images"] == snapshot(ui, first)["edition"]["images"]
    assert approve(ui, revert)["lines"][0]["approved_version"] == 4


def test_native_rendered_image_matches_digest_only_in_correct_take(ui):
    from hashlib import sha256

    r = make(ui, build(ui, prepared(ui)))
    l = r["lines"][0]
    frame = next(f for f in l["frames"] if f["key"] == "scene")

    def load(v, sha):
        return ui.get(path(r, f"takes/{l['unit']}/{v}/images/{sha}"))

    original = load(1, frame["digest"])
    assert original.status_code == 200 and original.headers["content-type"].startswith("image/")
    assert sha256(original.content).hexdigest() == frame["digest"]
    assert load(1, "7" * 64).status_code == 404
    changed = update(ui, r, instruction="换石台背景")
    assert load(2, frame["digest"]).status_code == 404
    assert load(1, frame["digest"]).content == original.content
    second = next(f for f in changed["lines"][0]["frames"] if f["key"] == "scene")
    assert sha256(load(2, second["digest"]).content).hexdigest() == second["digest"]
    assert load(1, next(f for f in l["frames"] if f["key"] == "@copy")["digest"]).status_code == 404


def test_detail_transform_and_non_destructive_type_modes(ui):
    run = make(ui, build(ui, prepared(ui)))
    src = snapshot(ui, run)["assets"]["@hero"]
    moved = update(ui, run, "@hero", style={**src["style"], "scale": 0.52, "x": 0.39, "y": 0.48})
    img = snapshot(ui, moved)["assets"]["@hero"]
    assert (img["style"]["scale"], img["style"]["x"], img["style"]["y"]) == (0.52, 0.39, 0.48)
    assert src["source"] == img["source"]
    typed = update(ui, moved, "@hero", style={**img["style"], "arrangement": "type"})
    assert snapshot(ui, typed)["edition"]["page"]["blocks"][0]["layout"] == "type"
    assert snapshot(ui, typed)["assets"]["@hero"] == img
    restored = update(ui, typed, "@hero", restore=2)
    assert snapshot(ui, restored)["edition"] == snapshot(ui, moved)["edition"]
    approve(ui, restored)
    reopened = make(ui, build(ui, get(ui, daily(ui), "A")))
    assert snapshot(ui, reopened)["assets"]["@hero"] == img
    edits = update(ui, reopened, "@hero", instruction="阴影浅一点")
    assert snapshot(ui, edits)["assets"]["@hero"]["style"]["scale"] == 0.52


def test_separate_backdrops_and_source_layers(ui):
    start = prepared(ui, keep=False)
    run = make(ui, build(ui, start, style={"set": "stage", "scene_backdrop": "stone"}))
    assets = snapshot(ui, run)["assets"]
    assert assets["scene"]["style"]["set"] == "stone"
    assert assets["main"]["style"]["set"] == "stage"
    assert assets["scene"]["source"] == assets["main"]["source"]
    assert assets["@hero"]["style"]["set"] == "stage"
    assert assets["scene"]["style"]["scale"] < assets["main"]["style"]["scale"]
    assert get(ui, daily(ui), "A")["edition"] == start["edition"]


def test_inspection_retains_manual_findings_only_for_same_pixels(ui, monkeypatch):
    from app.services import campaign_ocr
    from app.services.campaign_types import Recognized

    monkeypatch.setattr(campaign_ocr, "recognize", lambda *a: Recognized(engine="offline", lines=[]))
    first = make(ui, build(ui, prepared(ui)))
    seen = ok(action(ui, first, "ocr", **shot(first)))

    def check(run):
        f = next(f for f in run["lines"][0]["frames"] if f["key"] == "scene")
        return any("未识别到" in flag["message"] for flag in f["flags"])

    assert check(seen)
    edited = update(ui, seen, "@copy", heading="柑橘木香")
    assert check(edited)
    assert not check(update(ui, edited, instruction="减淡阴影"))


def test_empty_price_does_not_silently_disappear_on_detail(ui):
    plan = daily(ui)
    new_card(ui, "T", "春光", photos=[upload(ui, "T.png", "blue")])
    item = get(ui, plan, "T")
    d = design(item, targets=["scene", "@hero"], style={"show_price": True})
    result = ok(ui.post(SERIES + "outline", json=d))
    missing = [c["key"] for c in result["lines"][0]["changes"] if c["status"] == "missing"]
    assert missing == ["scene", "@hero"]


def test_comment_location_does_not_move_subject_or_title():
    from app.core.errors import AppError
    from app.services.series.retouch import direction

    base = schema.Style(x=0.66, text_x=0.17, shadow=0.45)
    new = direction("左侧枝影有点抢眼。换成冰川蓝背景，保留瓶标和标题。", base)
    assert new.set == "ice" and new.x == base.x and new.text_x == base.text_x
    second = direction("换银白背景，阴影减淡一点。保留瓶身和原字。", base)
    assert second.set == "pearl" and second.shadow == 0.25 and second.scale == base.scale
    assert direction("标题往左移，商品往右移", base).x == pytest.approx(0.73)
    with pytest.raises(AppError):
        direction("左侧的瓶身，不要改标题", base)


def test_no_implicit_comment_for_different_size(ui):
    plan = save_plan(
        ui,
        sizes={
            "targets": [
                {"width": 800, "height": 800, "name": "方图"},
                {"width": 600, "height": 900, "name": "竖图"},
            ]
        },
    )
    r = note(ui, make(ui, build(ui, prepared(ui, plan=plan))))
    n = r["lines"][0]["notes"][0]
    args = {"key": "scene", "unit": n["unit"], "version": 1, "note": n["id"], "instruction": "减淡阴影"}
    assert action(ui, r, "change", **args).status_code == 409
    assert action(ui, r, "change", **args, note_format="wrong").status_code == 409
    assert ok(action(ui, r, "change", **args, note_format=n["format"]))["lines"][0]["version"] == 2


def test_price_alert_bound_to_caption_and_unchanged_plan(ui):
    initial = make(ui, build(ui, prepared(ui), targets=["scene"], style={"show_price": True}))
    wrong = update(ui, initial, price="179")
    d = snapshot(ui, wrong)
    assert d["edition"]["price"] == "¥99"
    frame = next(f for f in wrong["lines"][0]["frames"] if f["key"] == "scene")
    price = [f for f in frame["flags"] if "价" in f["message"]]
    assert len(price) == 1 and price[0]["level"] == "error" and price[0]["box"] is not None
    assert "¥179" in price[0]["message"] and "¥99" in price[0]["message"]
    assert action(ui, wrong, "approve", units=units(wrong)).status_code == 409
    fixed = update(ui, wrong, price="99")
    related = [
        (frame["key"], f["message"])
        for frame in fixed["lines"][0]["frames"]
        for f in frame["flags"]
        if "价" in f["message"]
    ]
    # A flat, unchanged main photo still needs a manual check. The layered scene is now clear.
    initial_conditions = [
        (frame["key"], f["message"])
        for frame in initial["lines"][0]["frames"]
        for f in frame["flags"]
        if "价" in f["message"]
    ]
    assert related == initial_conditions
    assert [k for k, _ in related] == ["main"]
    assert (
        next(f for f in fixed["lines"][0]["frames"] if f["key"] == "scene")["digest"]
        == next(f for f in initial["lines"][0]["frames"] if f["key"] == "scene")["digest"]
    )
    assert approve(ui, fixed)["approved"] == 1


def test_uncertain_ocr_is_localized_and_cannot_overwrite_fields(ui, monkeypatch):
    from app.services import campaign_ocr
    from app.services.campaign_types import Recognized

    lines = [
        dict(text=s, confidence=0.25, box=dict(x=0.15, y=y, w=0.57, h=0.11))
        for s, y in [("清茶", 0.2), ("春日香水小瓶装请对照玻璃瓶背面的标准名称和规格核对", 0.62)]
    ]
    monkeypatch.setattr(campaign_ocr, "recognize", lambda *a: Recognized(engine="offline", lines=lines))
    batch = make(ui, build(ui, prepared(ui)))
    before = snapshot(ui, batch)
    after = ok(action(ui, batch, "ocr", **shot(batch)))
    f = next(f for f in after["lines"][0]["frames"] if f["key"] == "scene")
    uncertain = [a for a in f["flags"] if "识别不确定" in a["message"]]
    assert len(uncertain) == 2 and uncertain[0]["level"] == "manual" and "清茶" in uncertain[0]["message"]
    assert [x["box"]["y"] for x in uncertain] == [0.2, 0.62] and lines[1]["text"] not in str(uncertain)
    assert snapshot(ui, after) == before

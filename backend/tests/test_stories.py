from __future__ import annotations

from secrets import token_hex

import io
import json
from uuid import uuid4

import pytest
from PIL import Image, ImageDraw

from app.main import create_app
from app.services import batch, listings
from app.services.cloud_api_adapter import CloudApiModelAdapter
from app.services.usage import current_usage
from app.services.workdesk import Workdesk

BASE = "/api/v1/studio-batch/"
BRIEF = dict(name="蓝色随行杯", features="圆形杯盖，弧线杯身", facts="容量 300 ml", tone="简洁", platform="商品页")
LISTING = dict(title="蓝色随行杯", points=["弧线杯身", "圆形杯盖"], description="蓝色杯身，容量 300 ml。",
               keywords=["随行杯", "蓝色", "圆盖"])


def store(client, auth, filename, color):
    image = Image.new("RGB", (320, 460), "white")
    ImageDraw.Draw(image).rounded_rectangle((60, 44, 260, 420), 12, color)
    data = io.BytesIO()
    image.save(data, "PNG")
    saved = client.post(BASE+"sources", headers=auth, files={"file": (filename, data.getvalue(), "image/png")})
    assert saved.status_code == 200, saved.text
    return dict(key=saved.json()["key"], name=filename, sku_id="A1", product_name=BRIEF["name"],
                selling_point=BRIEF["features"], facts=BRIEF["facts"], price="79")


@pytest.fixture
def story(client, auth):
    row = store(client, auth, "front.png", "red")
    row["views"] = [dict(store(client, auth, "side.png", "blue"), role="side")]
    row["listing"] = LISTING
    shot = dict(key="hero", kind="hero", name="封面", channels=["1:1", "3:4"], method="local",
                background="white", role="side", caption="none", scene="")
    detail = dict(shot, key="details", name="规格", kind="spec", channels=["16:9"], role="detail",
                  caption="facts", background="ice")
    draft = dict(name="杯子", rows=[row], story=[shot, detail], recipe={}, suite="", inherit_ink=True,
                 styles=[], csv="", ratio="1:1", brief="")
    return BASE+"drafts/"+uuid4().hex, draft


def put(client, auth, story, revision=0):
    path, data = story
    saved = client.put(path, headers=auth, json={"revision": revision, "draft": data})
    assert saved.status_code == 200, saved.text
    assert saved.json()["data"] == data
    return saved.json()


def quote(client, auth, story, mode="trial", revision=1, reuse=True):
    path, data = story
    req = dict(revision=revision, intent=mode, product=0, shot=data["story"][0]["key"], reuse=reuse)
    res = client.post(path+"/quote", headers=auth, json=req)
    assert res.status_code == 200, res.text
    return dict(req, confirmed=True, request_id=uuid4().hex, digest=res.json()["digest"]), res.json()


def publish(client, auth, story, body):
    res = client.post(story[0]+"/publish", headers=auth, json=body)
    assert res.status_code == 200, res.text
    return res.json()


def finish(client, auth, app, job):
    app.state.scheduler.drain()
    data = client.get("/api/v1/batch-jobs/"+job["id"], headers=auth).json()
    assert data["status"] == "succeeded", [(i["error_code"], i["error_message"]) for i in data["items"]]
    return data


def test_local_trial_multi_size_reuse_and_idempotency(client, auth, app, story):
    put(client, auth, story)
    path, data = story
    trial, estimate = quote(client, auth, story)
    assert estimate["outputs"] == 1 and estimate["ai"] == 0 and estimate["estimate"] == 0
    preview = client.post(BASE+"story/preview", headers=auth, json=dict(
        row=data["rows"][0], shot=data["story"][0], ratio="1:1")).json()
    assert preview["preview"] and not preview["fallback"] and not preview["intact"]
    assert client.post(path+"/publish", headers=auth, json=dict(trial, confirmed=False)).status_code == 409
    job = publish(client, auth, story, trial)
    assert job["story"]["trial"] and job["id"] != path.split("/")[-1]
    assert publish(client, auth, story, trial)["id"] == job["id"]
    assert client.post(path+"/quote", headers=auth, json=dict(revision=1, intent="all")).status_code == 409
    proof = finish(client, auth, app, job)
    first = proof["items"][0]
    assert first["original_filename"] == "side.png" and first["task_id"] is None
    original = client.get(first["exports"][0]["file_url"], headers=auth).content
    with Image.open(io.BytesIO(original)) as img:
        assert img.size[0] == img.size[1] and img.getpixel((img.width//2, img.height//2))[2] > 240
    assert publish(client, auth, story, quote(client, auth, story)[0])["id"] == proof["id"]
    submit, estimate = quote(client, auth, story, "all")
    assert estimate["outputs"] == 3 and estimate["lines"][0]["proof"] == job["id"]
    assert estimate["lines"][1]["fallback"] and estimate["lines"][1]["filename"] == "front.png"
    assert estimate["lines"][1]["text"] == BRIEF["facts"]
    job = publish(client, auth, story, submit)
    assert client.get(path, headers=auth).status_code == 404
    assert publish(client, auth, story, submit)["id"] == job["id"]
    full = finish(client, auth, app, job)
    assert full["story"]["frames"][0]["reused"]
    assert [len(v["exports"]) for v in full["items"]] == [2, 1]
    assert full["items"][0]["exports"][0] == first["exports"][0]
    for item in full["items"]:
        for out in item["exports"]:
            raw = client.get(out["file_url"], headers=auth).content
            assert Image.open(io.BytesIO(raw)).size == (out["width"], out["height"])
    assert client.get(first["exports"][0]["file_url"], headers=auth).content == original
    assert current_usage(app.state.db, app.state.settings).counts.image_units == 0


def test_ai_trial_does_not_schedule_remainder_or_bill_again(client, auth, app, story):
    story[1]["story"][0].update(method="ai", scene="米色石台")
    story[1]["brief"] = "柔和侧光"
    put(client, auth, story)
    req, q = quote(client, auth, story)
    assert q["lines"][0]["scene"] == "米色石台。柔和侧光"
    assert q["ai"] == 1 and q["mode"] == "mock"
    proof = finish(client, auth, app, publish(client, auth, story, req))
    assert len(proof["items"]) == 1 and proof["items"][0]["task_id"]
    req, q = quote(client, auth, story, "all")
    assert q["ai"] == 0 and q["outputs"] == 3
    assert quote(client, auth, story, "all", reuse=False)[1]["ai"] == 1
    full = finish(client, auth, app, publish(client, auth, story, req))
    assert all(i["task_id"] is None for i in full["items"])
    assert full["items"][0]["version_id"] == proof["items"][0]["version_id"]


def test_changed_photos_and_stale_quotes(client, app, auth, story):
    put(client, auth, story)
    req, _ = quote(client, auth, story)
    old, _ = quote(client, auth, story, "all")
    proof = finish(client, auth, app, publish(client, auth, story, req))
    path, data = story
    res = client.post(path+"/publish", headers=auth, json=old)
    assert res.json()["error"]["code"] == "QUOTE_CHANGED"
    req, _ = quote(client, auth, story, "all")
    data["story"][0]["channels"].append("9:16")
    put(client, auth, story, 1)
    assert client.post(path+"/publish", headers=auth, json=req).status_code == 409
    assert quote(client, auth, story, "all", 2)[1]["lines"][0]["proof"] == proof["id"]
    data["story"][0]["role"] = "front"
    put(client, auth, story, 2)
    assert not quote(client, auth, story, "all", 3)[1]["lines"][0]["proof"]


@pytest.mark.parametrize("invalid", ["roles", "ratios", "keys", "unsupported", "count"])
def test_invalid_layout_is_rejected(client, auth, story, invalid):
    path, draft = story
    if invalid == "roles":
        draft["rows"][0]["views"] *= 2
    if invalid == "ratios":
        draft["story"][0]["channels"] = ["1:1"]*2
    if invalid == "keys":
        draft["story"] *= 2
    if invalid == "unsupported":
        draft["story"][0]["channels"] = ["2:3"]
    if invalid == "count":
        draft["rows"] *= 16
    res = client.put(path, headers=auth, json=dict(draft=draft, revision=0))
    assert res.status_code == 422 and "error" in res.json()


def test_budget_compliance_and_no_unconfirmed_submission(client, app, auth, story):
    path, data = story
    data["story"][0].update(method="ai", scene="白底")
    put(client, auth, story)
    req, _ = quote(client, auth, story)
    cfg = app.state.settings
    cfg.model_mode, cfg.monthly_budget_cny, cfg.cost_per_image_cny = "api", .01, 1.5
    assert client.post(path+"/publish", headers=auth, json=req).status_code == 402
    data["story"][0].update(method="local", scene="")
    put(client, auth, story, 1)
    assert quote(client, auth, story, "all", 2)[1]["estimate"] == 0
    data["rows"][0].update(facts="最佳")
    put(client, auth, story, 2)
    res = client.post(path+"/quote", headers=auth, json=dict(revision=3, intent="all"))
    assert res.json()["error"]["code"] == "COMPLIANCE_BLOCKED"
    assert not batch.list_jobs(app.state.db).items


def test_pause_cancel_and_export_retry_never_create_model_tasks(client, app, auth, story, monkeypatch):
    put(client, auth, story)
    job = publish(client, auth, story, quote(client, auth, story)[0])
    path = "/api/v1/batch-jobs/"+job["id"]
    assert client.post(path+"/pause", headers=auth).json()["status"] == "paused"
    assert client.post(path+"/cancel", headers=auth).json()["status"] == "canceled"
    job = publish(client, auth, story, quote(client, auth, story)[0])
    with monkeypatch.context() as patch:
        def error(*args, **kwargs):
            raise OSError()
        patch.setattr(batch.story_render, "pin_master", error)
        app.state.scheduler.drain()
    assert batch.get_job(app.state.db, job["id"]).status == "failed"
    retried = batch.retry_failed_job(app.state.db, app.state.settings, job["id"])
    assert retried.status == "succeeded" and not retried.items[0].task_id



def configure(settings, client, auth):
    settings.model_mode = "api"
    settings.api_key = token_hex(24)
    settings.api_base_url, settings.api_vlm_model = "https://example.invalid", "text-test"
    settings.cost_per_1k_input_tokens_cny = .002
    settings.cost_per_1k_output_tokens_cny = .008
    quote = client.get(BASE+"listings/quote", headers=auth).json()
    return dict(brief=BRIEF, model=quote["model"], estimate=quote["estimate"], confirmed=True, request_id=uuid4().hex)


def test_text_request_guarded_once_and_review_separate(settings, client, auth, app, monkeypatch):
    body = configure(settings, client, auth)
    calls = []
    def fake(self, method, **kwargs):
        calls.append(kwargs["json_body"])
        return {"choices": [{"message": {"content": json.dumps(LISTING)}}],
                "usage": {"prompt_tokens": 120, "completion_tokens": 90}}
    monkeypatch.setattr(CloudApiModelAdapter, "_request_json", fake)
    path = BASE+"listings"
    assert client.post(path, json=body).status_code in (401, 403)
    for change, status in [({"confirmed": False}, 409), ({"estimate": 0}, 409),
                           ({"brief": dict(BRIEF, price="12")}, 422), ({"brief": {"name": "杯"}}, 422),
                           ({"brief": dict(BRIEF, name="最好")}, 422)]:
        assert client.post(path, headers=auth, json={**body, **change}).status_code == status
    settings.monthly_budget_cny = .01
    assert client.post(path, headers=auth, json=body).status_code == 402
    assert not calls
    settings.monthly_budget_cny = 10
    assert client.post(path, headers=auth, json=body).status_code == 202
    row = client.get(path+"/"+body["request_id"], headers=auth).json()
    assert row["data"]["status"] == "succeeded" and row["data"]["listing"] == LISTING
    assert client.post(path, headers=auth, json=body).json() == row
    assert client.post(path, headers=auth, json=dict(body, brief=dict(BRIEF, name="杯"))).status_code == 409
    assert len(calls) == 1
    assert [m["role"] for m in calls[0]["messages"]] == ["system", "user"]
    assert json.loads(calls[0]["messages"][1]["content"]) == BRIEF
    assert "image_url" not in json.dumps(calls[0])
    usage = current_usage(app.state.db, settings)
    assert usage.counts.vlm_calls == 1 and usage.counts.image_units == 0
    assert not client.get(BASE+"copies", headers=auth).json()["items"]
    payload = dict(request_id=uuid4().hex, listing=LISTING, brief=BRIEF, confirmed=False)
    assert client.post(BASE+"copies", headers=auth, json=payload).status_code == 409
    payload["confirmed"] = True
    assert client.post(BASE+"copies", headers=auth, json=payload).status_code == 200
    assert Workdesk(settings).recent("copy")[0]["data"]["listing"] == LISTING


@pytest.mark.parametrize("bad", ["not json", "timeout", "extra", "number", "unit", "claim", "blocked"])
def test_unsafe_failed_or_invalid_suggestions_not_applied(settings, client, auth, monkeypatch, bad):
    req = configure(settings, client, auth)
    attempts = []
    def fake(self, *args, **kwargs):
        attempts.append(True)
        if bad == "timeout":
            raise TimeoutError("sensitive content")
        data = {"extra": dict(LISTING, auto_post=True), "number": dict(LISTING, title="400ml"),
                "unit": dict(LISTING, title="300克"), "claim": dict(LISTING, title="防水"),
                "blocked": dict(LISTING, description="最好")}.get(bad)
        return {"choices": [{"message": {"content": json.dumps(data) if data else "sensitive content"}}]}
    monkeypatch.setattr(CloudApiModelAdapter, "_request_json", fake)
    path = BASE+"listings"
    client.post(path, headers=auth, json=req)
    row = client.post(path, headers=auth, json=req).json()["data"]
    assert row["status"] == "failed" and "sensitive content" not in row["error"] and len(attempts) == 1
    assert not row.get("listing")


def test_interrupted_text_job_never_replayed(client, app, settings, auth):
    req = listings.Generate(**configure(settings, client, auth))
    desk = app.state.workdesk
    first, new = listings.enqueue(desk, app.state.db, req)
    assert new
    second, new = listings.enqueue(desk, app.state.db, req.model_copy(update={"request_id": uuid4().hex}))
    assert not new and first == second
    reopened = Workdesk(settings)
    assert reopened.get("listing", first["id"])["data"]["status"] == "interrupted"
    listings.generate(reopened, app.state.db, first["id"])
    assert current_usage(app.state.db, settings).counts.vlm_calls == 0


@pytest.mark.parametrize("file", ["export", "version"])
def test_changed_proof_needs_fresh_confirmation(client, auth, app, story, file):
    from app.services import projects
    from app.services.exports import get_export_file

    story[1]["story"][0].update(method="ai", scene="木色桌面")
    put(client, auth, story)
    done = finish(client, auth, app, publish(client, auth, story, quote(client, auth, story)[0]))
    req, plan = quote(client, auth, story, "all")
    assert plan["ai"] == 0
    item = done["items"][0]
    args = (app.state.db, app.state.settings, item["project_id"])
    if file == "export":
        changed, _ = get_export_file(*args, item["exports"][0]["id"])
    else:
        changed = projects.get_version_file(*args, item["version_id"])
    original = changed.read_bytes()
    changed.write_bytes(original + b"edited")
    old = client.post(story[0]+"/publish", json=req, headers=auth)
    assert old.status_code == 409 and old.json()["error"]["code"] == "QUOTE_CHANGED"
    _, updated = quote(client, auth, story, "all")
    assert updated["ai"] == 1 and not updated["lines"][0]["proof"]
    changed.write_bytes(original)
    assert quote(client, auth, story, "all")[1]["lines"][0]["proof"] == done["id"]


def test_new_product_facts_cannot_ship_old_listing(client, auth, story):
    path, draft = story
    draft["rows"][0]["facts"] = "容量 200 ml"
    put(client, auth, story)
    res = client.post(path+"/quote", json=dict(revision=1, intent="all"), headers=auth)
    assert res.status_code == 422 and res.json()["error"]["code"] == "UNVERIFIED_VALUE"
    assert listings._measurements("重量 １２０ ｇ\n3\n5 ml") == {"120g", "3", "5ml"}


def test_multi_sku_trial_only_covers_selected_product(client, app, auth, story):
    path, draft = story
    product = store(client, auth, "front-2.png", "green")
    product["sku_id"] = "B2"
    draft["rows"].append(product)
    put(client, auth, story)
    req = dict(intent="trial", product=1, shot="hero", revision=1)
    response = client.post(path+"/quote", headers=auth, json=req).json()
    assert response["lines"][0]["fallback"] and response["lines"][0]["sku"] == "B2"
    body = dict(req, request_id=uuid4().hex, confirmed=True, digest=response["digest"])
    proof = finish(client, auth, app, publish(client, auth, story, body))
    submit, plan = quote(client, auth, story, "all")
    assert plan["outputs"] == 6 and [line["proof"] for line in plan["lines"]] == ["", "", proof["id"], ""]
    job = finish(client, auth, app, publish(client, auth, story, submit))
    assert len(job["items"]) == 4
    copies = client.get(BASE+"story/"+job["id"]+"/copies", headers=auth)
    assert copies.status_code == 200
    assert copies.json()["items"] == [{"sku": draft["rows"][0]["sku_id"], "listing": LISTING}]

"""MIRA 0.4.0. All provider calls are stubbed; no user files or workspaces."""
from __future__ import annotations

import base64
import io
import json
from zipfile import ZipFile

import pytest
from fastapi.testclient import TestClient
from PIL import Image

from app.core.timeutil import new_id
from app.main import create_app
from app.services.cloud_api_adapter import CloudApiModelAdapter
from app.services.workdesk import Workdesk

ROOT = "/api/v1/studio-batch"
SIZE = {"width": 128, "height": 96}


@pytest.fixture
def desk(client, auth):
    client.headers.update(auth)
    return client


def put(desk, data, name="原图 (1).png"):
    res = desk.post(ROOT + "/sources", files={"file": (name, data, "image/png")})
    assert res.status_code == 200, res.text
    return {"key": res.json()["key"], "name": name}


def draft_for(source):
    return {"name": "冬季·1", "rows": [{**source, "sku_id": "SKU.01", "product_name": "冰川",
                                    "price": "39", "selling_point": "玻璃瓶"}],
            "recipe": {"name": "保存零值", "seed": 0, "boards": {"3:4": {"x": 0}}},
            "suite": "basic_suite", "inherit_ink": False, "styles": [], "csv": "商品.csv",
            "brief": "透明蓝色水面", "ratio": "3:4"}


def job(desk, plan, ident=None):
    uid = ident or new_id()
    url = f"{ROOT}/toolbox/{uid}"
    res = desk.post(ROOT + "/toolbox", json={"plan": plan, "confirmed": True, "request_id": uid})
    assert res.status_code == 202, res.text
    return url, desk.get(url).json()["data"]


def test_auth_for_every_resource(client):
    for path in ("/drafts", "/sources/" + "0" * 64, "/toolbox", "/cards/" + "0" * 64):
        assert client.get(ROOT + path).status_code == 401


@pytest.mark.parametrize("name,mime,body", [
    ("bad.png", "image/webp", True), ("wrong.jpg", "image/png", True),
    ("../outside.png", "image/png", True), ("bad.png", "image/png", False)
])
def test_unsafe_sources(desk, png_bytes, name, mime, body):
    data = png_bytes() if body else b"not an image"
    r = desk.post(ROOT + "/sources", files={"file": (name, data, mime)})
    assert r.status_code in (415, 422)
    assert set(r.json()) == {"error"}


def test_draft_race_restart_and_discard(desk, settings, auth, png_bytes):
    raw = png_bytes()
    a = put(desk, raw)
    assert a["key"] == put(desk, raw, "同一张.png")["key"]
    uid = new_id()
    url = ROOT + "/drafts/" + uid
    doc = draft_for(a)
    first = {"draft": doc, "revision": 0}
    assert desk.put(url, json=first).json()["revision"] == 1
    assert desk.put(url, json=first).json()["revision"] == 1
    assert desk.put(url, json={**first, "draft": {**doc, "name": "另一个窗口"}}).status_code == 409
    with TestClient(create_app(settings), headers=auth) as other:
        assert other.get(url).json()["data"] == doc
        assert other.get(ROOT + "/sources/" + a["key"]).content == raw
        assert other.post(url + "/discard", json={"confirmed": False, "revision": 1}).status_code == 409
        assert other.post(url + "/discard", json={"confirmed": True, "revision": 1}).is_success
    assert desk.get(url).status_code == 404
    assert desk.put(url, json=first).status_code == 409
    assert desk.get(ROOT + "/sources/" + a["key"]).content == raw


def test_draft_to_suite_once(desk, png_bytes):
    raw = png_bytes()
    source = put(desk, raw)
    uid = new_id()
    url = ROOT + "/drafts/" + uid
    assert desk.put(url, json={"draft": draft_for(source), "revision": 0}).is_success
    params = {"name": "测试", "draft_id": uid, "draft_revision": "1", "confirmed": "true",
              "suite_id": "basic_suite", "suite_channels": ["3:4"], "suite_note": "透明蓝色水面"}
    files = {"files": (source["name"], raw, "image/png")}
    def submit(**change):
        return desk.post("/api/v1/batch-jobs", data={**params, **change}, files=files)
    assert submit(draft_revision=2).status_code == 409
    assert submit(suite_channels=["xx"]).status_code == 422
    result = submit()
    assert result.status_code == 201, result.text
    row = result.json()
    assert row["id"] == uid and row["channels"] == ["3:4"] and len(row["items"]) == 3
    assert submit().json()["id"] == uid
    assert len(desk.get("/api/v1/batch-jobs").json()["items"]) == 1
    assert desk.get(url).status_code == 404
    for item in row["items"]:
        task = desk.get("/api/v1/tasks/" + item["task_id"]).json()
        assert "透明蓝色水面" in task["payload"]["scene_description"]
        canvas = desk.get(f"/api/v1/projects/{item['project_id']}/canvas").json()["state"]["studio"]
        assert canvas["ratio"] == "3:4" and canvas["asset"] == task["payload"]["asset_id"]
        assert canvas["prompt"] == task["payload"]["scene_description"]


def test_origin_resize_zip_collisions_and_no_billing(desk, png_bytes, settings):
    raw = png_bytes((14, 76, 209), (120, 40))
    source = put(desk, raw)
    plan = {"tool": "size", "sources": [source, source], "sizes": [SIZE, {"width": 240, "height": 240}],
            "format": "png", "fit": "contain"}
    check = desk.post(ROOT + "/toolbox/preview", json={"plan": plan}).json()
    uid = new_id()
    rejected = desk.post(ROOT + "/toolbox", json={"plan": plan, "confirmed": False, "request_id": uid})
    assert rejected.status_code == 409
    settings.model_mode = "api"
    url, result = job(desk, plan, uid)
    assert result["status"] == "succeeded" and result["done"] == 4
    assert desk.get(url + "/files/0").content == base64.b64decode(check["preview"])
    with ZipFile(io.BytesIO(desk.get(url + "/archive").content)) as z:
        assert len(set(z.namelist())) == 4
        with Image.open(io.BytesIO(z.read(z.namelist()[0]))) as out:
            assert out.size == (128, 96)
            assert out.getpixel((2, 1))[-1] == 0
            assert out.getpixel((61, 45)) == (14, 76, 209, 255)
    job(desk, plan, uid)
    assert len(desk.get(ROOT + "/toolbox").json()["items"]) == 1
    assert desk.get(ROOT + "/sources/" + source["key"]).content == raw
    assert desk.get("/api/v1/usage").json()["spent_cny"] == 0
    assert desk.get("/api/v1/projects").json()["items"] == []


def test_crop_convert_mark_rename_and_collage(desk, png_bytes):
    a = put(desk, png_bytes(color=(255, 0, 0), size=(90, 60)))
    blue = png_bytes(color=(0, 0, 255))
    b = put(desk, blue)
    url, result = job(desk, {"tool": "collage", "sources": [a, b], "sizes": [SIZE],
                              "gap": 0, "fit": "cover", "format": "jpg", "quality": 98})
    assert result["status"] == "succeeded"
    out = Image.open(io.BytesIO(desk.get(url + "/files/0").content))
    assert out.format == "JPEG" and out.getpixel((6, 7))[0] >= 245 and out.getpixel((115, 8))[2] >= 245
    url, result = job(desk, {"tool": "mark", "sources": [a], "logo": b["key"],
                             "opacity": 1, "logo_scale": 0.4, "format": "webp"})
    out = Image.open(io.BytesIO(desk.get(url + "/files/0").content))
    assert out.format == "WEBP" and out.getpixel((68, 18))[2] > 240
    url, result = job(desk, {"tool": "rename", "sources": [b], "naming": "serial",
                             "prefix": "夏季", "start": 8})
    assert result["files"][0]["name"] == "夏季-008.png"
    assert desk.get(url + "/files/0").content == blue


def test_overflow_has_specific_action_and_keeps_successes(desk, png_bytes):
    img = Image.effect_noise((300, 300), 90)
    buf = io.BytesIO()
    img.save(buf, "PNG")
    a, b = put(desk, png_bytes()), put(desk, buf.getvalue())
    url, result = job(desk, {"tool": "compress", "sources": [a, b], "limit_kb": 1, "format": "jpg"})
    assert result["status"] == "partial" and result["done"] == 1
    assert "目标大小" in result["error"] and desk.get(url + "/files/1").status_code == 404
    assert desk.get(url + "/files/0").is_success


@pytest.mark.parametrize("fields", [
    {"sizes": [SIZE, SIZE]}, {"sizes": [{"width": 7000, "height": 7000}]},
    {"prefix": "../.."}, {"opacity": 2}, {"tool": "mark"}, {"format": "gif"},
])
def test_backend_validates_plans(desk, png_bytes, fields):
    source = put(desk, png_bytes())
    plan = {"tool": "size", "sources": [source], **fields}
    assert desk.post(ROOT + "/toolbox/preview", json={"plan": plan}).status_code == 422


def test_no_replay_after_restart(settings):
    local = Workdesk(settings)
    for kind in ("tools", "analysis"):
        local.put(kind, "x", {"status": "running"}, 0)
    reopened = Workdesk(settings)
    for kind in ("tools", "analysis"):
        assert reopened.get(kind, "x")["data"]["status"] == "interrupted"


def test_measured_card_and_approval(desk, png_bytes):
    source = put(desk, png_bytes(color=(12, 54, 99)))
    url = ROOT + "/cards/" + source["key"]
    card = desk.get(url).json()
    assert card["observed"]["palette"] == ["#0c3663"]
    assert not card["quote"]["available"] and card["analysis"] is None
    request = {"profile": {"name": "测试", "facts": "用户确认 30 ml"}, "approved": False, "revision": 0}
    assert desk.put(url, json=request).status_code == 409
    request["approved"] = True
    assert desk.put(url, json=request).json()["revision"] == 1
    assert desk.get(url).json()["profile"]["facts"] == "用户确认 30 ml"
    assert desk.put(url, json={**request, "profile": {"name": "旧版本"}}).status_code == 409


@pytest.mark.parametrize("valid", [True, False])
def test_paid_card_uses_guarded_image_only(desk, settings, png_bytes, monkeypatch, valid):
    settings.model_mode = "api"
    settings.api_vlm_model = "vision"
    settings.api_base_url = "https://example.invalid"
    settings.api_key = "test"
    calls = []

    def provider(self, method, **kw):
        data = kw["json_body"]
        assert "私密" not in json.dumps(data, ensure_ascii=False)
        calls.append(data["model"])
        profile = dict(name="瓶", category="容器", color="蓝", material="玻璃质感", features="圆肩",
                       audience="旅行", scene="浅色台面", style="简约", platform="京东")
        if not valid:
            profile["facts"] = "不应出现"
        return {"choices": [{"message": {"content": json.dumps(profile)}}],
                "usage": {"prompt_tokens": 100, "completion_tokens": 200}}
    monkeypatch.setattr(CloudApiModelAdapter, "_request_json", provider)
    source = put(desk, png_bytes(), "私密.png")
    url = ROOT + "/cards/" + source["key"]
    quote = desk.get(url).json()["quote"]
    request = {"confirmed": False, "model": quote["model"], "estimate": quote["estimate"],
               "request_id": new_id()}
    assert desk.post(url + "/analyze", json=request).status_code == 409
    assert not calls
    request["confirmed"] = True
    settings.monthly_budget_cny = 0.01
    assert desk.post(url + "/analyze", json=request).status_code == 402
    settings.monthly_budget_cny = 1
    assert desk.post(url + "/analyze", json=request).status_code == 202
    assert desk.post(url + "/analyze", json=request).status_code == 202
    record = desk.get(url).json()
    assert record["profile"] is None
    assert record["analysis"]["data"]["status"] == ("succeeded" if valid else "failed")
    assert calls == ["vision"]
    assert desk.get("/api/v1/usage").json()["counts"]["vlm_calls"] == 1

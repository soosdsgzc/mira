from __future__ import annotations

from . import SESSION_VALUE

import io
import json
import pathlib
import time

from fastapi.testclient import TestClient
from PIL import Image

from app.core.config import Settings
from app.main import create_app
from app.services.model_adapter import MockModelAdapter

TOKEN = SESSION_VALUE
AUTH = {"Authorization": f"Bearer {TOKEN}"}


def _png(color=(120, 180, 200), fmt="PNG") -> bytes:
    buf = io.BytesIO()
    Image.new("RGB", (64, 64), color).save(buf, format=fmt)
    return buf.getvalue()


def test_cross_project_isolation(client, auth, project, asset, submit_task):
    # 第二个项目不能引用第一个项目的资产/版本
    p2 = client.post("/api/v1/projects", headers=auth, json={"name": "另一个项目"}).json()
    pid2 = p2["id"]
    r = client.post(
        f"/api/v1/projects/{pid2}/tasks",
        headers=auth,
        json={"type": "analyze_product_image", "priority": "P1", "payload": {"asset_id": asset["id"]}},
    )
    assert r.status_code == 404
    assert r.json()["error"]["code"] == "ASSET_NOT_FOUND"

    task = submit_task(project["id"], "pipeline", {"asset_id": asset["id"]})
    assert task["status"] == "succeeded"
    vid = next(s["output"]["version_id"] for s in task["steps"] if s["tool_name"] == "upscale_image")

    r = client.post(
        f"/api/v1/projects/{pid2}/exports",
        headers=auth,
        json={"version_id": vid, "channel_key": "1:1", "confirmed": True},
    )
    assert r.status_code == 404
    assert r.json()["error"]["code"] == "VERSION_NOT_FOUND"
    r = client.get(f"/api/v1/projects/{pid2}/versions/{vid}", headers=auth)
    assert r.status_code == 404
    r = client.get(f"/api/v1/projects/{pid2}/assets/{asset['id']}", headers=auth)
    assert r.status_code == 404
    r = client.get(f"/api/v1/projects/{pid2}/assets/{asset['id']}/file", headers=auth)
    assert r.status_code == 404


def test_cors_preflight_for_tauri_and_rejects_external_origin(client):
    r = client.options(
        "/api/v1/projects",
        headers={
            "Origin": "tauri://localhost",
            "Access-Control-Request-Method": "POST",
            "Access-Control-Request-Headers": "authorization,content-type",
        },
    )
    assert r.status_code == 200
    assert r.headers.get("access-control-allow-origin") == "tauri://localhost"

    r = client.options(
        "/api/v1/projects",
        headers={
            "Origin": "https://evil.example",
            "Access-Control-Request-Method": "POST",
        },
    )
    assert r.headers.get("access-control-allow-origin") is None


def test_upload_jpeg_and_webp_accepted(client, auth, project):
    for filename, fmt, media in (
        ("p.jpg", "JPEG", "image/jpeg"),
        ("p.webp", "WEBP", "image/webp"),
    ):
        r = client.post(
            f"/api/v1/projects/{project['id']}/assets",
            headers=auth,
            files={"file": (filename, _png(fmt=fmt), media)},
        )
        assert r.status_code == 201, r.text
        assert r.json()["media_type"] == media


def test_model_timeout_retries_once_and_fails(tmp_path):
    settings = Settings(
        data_dir=tmp_path / "timeout-data",
        auth_token=TOKEN,
        scheduler_enabled=False,
        mock_upscale_2k_edge=1024,
        model_timeout_seconds=0.05,
    )
    app = create_app(settings)

    class SlowAdapter(MockModelAdapter):
        def relight_image(self, **kwargs):
            time.sleep(0.25)
            return super().relight_image(**kwargs)

    adapter = SlowAdapter(settings)
    app.state.scheduler.adapter = adapter
    app.state.scheduler.tool_ctx.adapter = adapter
    app.state.adapter = adapter
    with TestClient(app) as client:
        p = client.post("/api/v1/projects", headers=AUTH, json={"name": "超时测试"}).json()
        a = client.post(
            f"/api/v1/projects/{p['id']}/assets",
            headers=AUTH,
            files={"file": ("p.png", _png(), "image/png")},
        ).json()
        tid = client.post(
            f"/api/v1/projects/{p['id']}/tasks",
            headers=AUTH,
            json={"type": "pipeline", "priority": "P1", "payload": {"asset_id": a["id"]}},
        ).json()["id"]
        started = time.monotonic()
        app.state.scheduler.drain()
        elapsed = time.monotonic() - started
        assert elapsed < 1.5
        t = client.get(f"/api/v1/tasks/{tid}", headers=AUTH).json()
        assert t["status"] == "failed"
        assert t["error_code"] == "MODEL_TIMEOUT"
        assert t["steps"][3]["tool_name"] == "relight_image"
        assert t["steps"][3]["error_code"] == "MODEL_TIMEOUT"
        audit = client.get(f"/api/v1/projects/{p['id']}/audit", headers=AUTH).json()["items"]
        timeout_calls = [
            x
            for x in audit
            if x["event_type"] == "model_call"
            and x["tool_name"] == "relight_image"
            and x["meta"].get("error_type") == "timeout"
        ]
        assert len(timeout_calls) == 2


def test_generic_model_error_retry_once_then_success_and_failed_task_retry(client, app, auth, project, asset):
    class FlakyAdapter(MockModelAdapter):
        def __init__(self, settings, fail_times: int = 0):
            super().__init__(settings)
            self.analyze_calls = 0
            self.fail_times = fail_times

        def analyze_product_image(self, **kwargs):
            self.analyze_calls += 1
            if self.analyze_calls <= self.fail_times:
                raise RuntimeError("transient failure")
            return super().analyze_product_image(**kwargs)

    adapter = FlakyAdapter(app.state.settings, fail_times=1)
    app.state.scheduler.adapter = adapter
    app.state.scheduler.tool_ctx.adapter = adapter
    app.state.adapter = adapter
    r = client.post(
        f"/api/v1/projects/{project['id']}/tasks",
        headers=auth,
        json={"type": "analyze_product_image", "priority": "P1", "payload": {"asset_id": asset["id"]}},
    )
    tid = r.json()["id"]
    app.state.scheduler.drain()
    t = client.get(f"/api/v1/tasks/{tid}", headers=auth).json()
    assert t["status"] == "succeeded"
    assert adapter.analyze_calls == 2
    audit = client.get(f"/api/v1/projects/{project['id']}/audit", headers=auth).json()["items"]
    assert any(
        x["event_type"] == "model_call"
        and x["decision"] == "failed"
        and x["meta"].get("error_type") == "RuntimeError"
        for x in audit
    )

    # 连续两次失败 → 任务失败，修复后 retry 成功
    adapter2 = FlakyAdapter(app.state.settings, fail_times=2)
    app.state.scheduler.adapter = adapter2
    app.state.scheduler.tool_ctx.adapter = adapter2
    app.state.adapter = adapter2
    r = client.post(
        f"/api/v1/projects/{project['id']}/tasks",
        headers=auth,
        json={"type": "analyze_product_image", "priority": "P1", "payload": {"asset_id": asset["id"]}},
    )
    tid2 = r.json()["id"]
    app.state.scheduler.drain()
    t2 = client.get(f"/api/v1/tasks/{tid2}", headers=auth).json()
    assert t2["status"] == "failed"
    assert t2["error_code"] == "MODEL_ERROR"
    assert adapter2.analyze_calls == 2

    adapter2.fail_times = 0
    r = client.post(f"/api/v1/tasks/{tid2}/retry", headers=auth)
    assert r.status_code == 200
    assert r.json()["status"] == "queued"
    app.state.scheduler.drain()
    t3 = client.get(f"/api/v1/tasks/{tid2}", headers=auth).json()
    assert t3["status"] == "succeeded"
    assert t3["retry_count"] == 1
    assert adapter2.analyze_calls == 3


def test_docs_openapi_json_matches_app(app):
    docs_path = pathlib.Path(__file__).resolve().parents[2] / "docs" / "openapi.json"
    assert docs_path.is_file(), "docs/openapi.json 不存在"
    saved = json.loads(docs_path.read_text(encoding="utf-8"))
    assert saved == app.openapi(), "docs/openapi.json 与当前 FastAPI 生成结果不同步，请重新生成"

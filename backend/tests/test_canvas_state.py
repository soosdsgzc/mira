from __future__ import annotations

from . import SESSION_VALUE

import io
import pathlib

from fastapi.testclient import TestClient
from PIL import Image

from app.core.config import Settings
from app.main import create_app

TOKEN = SESSION_VALUE
AUTH = {"Authorization": f"Bearer {TOKEN}"}


def test_canvas_state_save_revision_conflict_and_audit(client, auth, project):
    r = client.get(f"/api/v1/projects/{project['id']}/canvas", headers=auth)
    assert r.status_code == 200
    body = r.json()
    assert body["revision"] == 0
    assert body["state"] == {}
    assert body["schema_version"] == 1

    marker = "CANVAS_PRIVATE_TEXT_不回显"
    state = {
        "viewport": {"x": 10, "y": 20, "zoom": 1.5},
        "artboards": [{"id": "a1", "x": 0, "y": 0, "w": 800, "h": 800}],
        "layers": [{"layer_id": "l1", "x": 100, "y": 50, "text": marker}],
    }
    r = client.put(
        f"/api/v1/projects/{project['id']}/canvas",
        headers=auth,
        json={"schema_version": 1, "state": state},
    )
    assert r.status_code == 200
    saved = r.json()
    assert saved["revision"] == 1
    assert saved["state"] == state
    assert saved["updated_at"]

    r = client.get(f"/api/v1/projects/{project['id']}/canvas", headers=auth)
    assert r.json()["state"] == state
    assert r.json()["revision"] == 1

    # 乐观锁：旧 revision 冲突
    r = client.put(
        f"/api/v1/projects/{project['id']}/canvas",
        headers=auth,
        json={"state": {"x": 1}, "base_revision": 0},
    )
    assert r.status_code == 409
    assert r.json()["error"]["code"] == "REVISION_CONFLICT"

    r = client.put(
        f"/api/v1/projects/{project['id']}/canvas",
        headers=auth,
        json={"state": {"x": 1}, "base_revision": 1},
    )
    assert r.status_code == 200
    assert r.json()["revision"] == 2

    # 审计不落原始画布内容
    audit_text = client.get(f"/api/v1/projects/{project['id']}/audit", headers=auth).text
    assert "canvas_saved" in audit_text
    assert marker not in audit_text


def test_canvas_state_too_large(client, auth, project):
    r = client.put(
        f"/api/v1/projects/{project['id']}/canvas",
        headers=auth,
        json={"state": {"huge": "x" * (5 * 1024 * 1024 + 100)}},
    )
    assert r.status_code == 413
    assert r.json()["error"]["code"] == "CANVAS_STATE_TOO_LARGE"


def test_canvas_state_survives_restart(tmp_path):
    data_dir = tmp_path / "canvas-data"
    settings1 = Settings(data_dir=data_dir, auth_token=TOKEN, scheduler_enabled=False)
    app1 = create_app(settings1)
    state = {"viewport": {"zoom": 2.0}, "layers": [{"id": "l1", "x": 3, "y": 4}]}
    with TestClient(app1) as c1:
        p = c1.post("/api/v1/projects", headers=AUTH, json={"name": "画布持久化"}).json()
        pid = p["id"]
        r = c1.put(
            f"/api/v1/projects/{pid}/canvas",
            headers=AUTH,
            json={"state": state},
        )
        assert r.status_code == 200
        assert r.json()["revision"] == 1

    app2 = create_app(Settings(data_dir=data_dir, auth_token=TOKEN, scheduler_enabled=False))
    with TestClient(app2) as c2:
        r = c2.get(f"/api/v1/projects/{pid}/canvas", headers=AUTH)
        assert r.status_code == 200
        assert r.json()["state"] == state
        assert r.json()["revision"] == 1


def test_pipeline_reference_relight_and_upscale_options(
    client, auth, project, png_bytes, submit_task
):
    r = client.post(
        f"/api/v1/projects/{project['id']}/assets",
        headers=auth,
        files={"file": ("style.png", png_bytes(color=(50, 100, 150)), "image/png")},
    )
    ref_asset = r.json()
    r = client.post(
        f"/api/v1/projects/{project['id']}/assets",
        headers=auth,
        files={"file": ("product.png", png_bytes(color=(200, 120, 80)), "image/png")},
    )
    product = r.json()
    task = submit_task(
        project["id"],
        "pipeline",
        {
            "asset_id": product["id"],
            "reference_asset_id": ref_asset["id"],
            "mode": "draft",
            "relight_intensity": 0.8,
            "relight_direction": "right",
            "upscale_target": "4K",
        },
    )
    assert task["status"] == "succeeded", task
    versions = client.get(f"/api/v1/projects/{project['id']}/versions", headers=auth).json()["items"]
    by_kind = {v["kind"]: v for v in versions}
    assert by_kind["draft"]["meta"]["reference_asset_id"] == ref_asset["id"]
    assert by_kind["relight"]["meta"]["intensity"] == 0.8
    assert by_kind["relight"]["meta"]["light_direction"] == "right"
    assert by_kind["upscale"]["meta"]["target"] == "4K"
    assert max(by_kind["upscale"]["width"], by_kind["upscale"]["height"]) == 2048

    r = client.post(
        f"/api/v1/projects/{project['id']}/tasks",
        headers=auth,
        json={
            "type": "pipeline",
            "priority": "P1",
            "payload": {"asset_id": product["id"], "reference_asset_id": "missing"},
        },
    )
    assert r.status_code == 404
    assert r.json()["error"]["code"] == "ASSET_NOT_FOUND"

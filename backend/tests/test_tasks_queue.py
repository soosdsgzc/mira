from __future__ import annotations

from . import SESSION_VALUE

import time

from fastapi.testclient import TestClient

from app.core.config import Settings
from app.main import create_app


def _submit(client, auth, project_id, asset_id, priority="P1", payload=None):
    body = {
        "type": "pipeline",
        "priority": priority,
        "payload": payload or {"asset_id": asset_id, "mode": "draft"},
    }
    r = client.post(f"/api/v1/projects/{project_id}/tasks", headers=auth, json=body)
    assert r.status_code == 202, r.text
    return r.json()["id"]


def test_priority_preemption_at_step_boundary(client, app, auth, project, asset):
    p2 = _submit(client, auth, project["id"], asset["id"], priority="P2")
    assert app.state.scheduler.run_once() is True
    t2 = client.get(f"/api/v1/tasks/{p2}", headers=auth).json()
    assert t2["status"] == "running"
    assert t2["steps"][0]["status"] == "succeeded"
    step0_started = t2["steps"][0]["started_at"]

    p0 = _submit(client, auth, project["id"], asset["id"], priority="P0")
    assert app.state.scheduler.run_once() is True
    t0 = client.get(f"/api/v1/tasks/{p0}", headers=auth).json()
    t2_after = client.get(f"/api/v1/tasks/{p2}", headers=auth).json()
    assert t0["status"] == "running"
    assert t0["steps"][0]["status"] == "succeeded"
    assert t2_after["status"] == "queued"
    assert t2_after["steps"][0]["status"] == "succeeded"
    assert t2_after["steps"][1]["status"] == "pending"

    app.state.scheduler.drain()
    t0_done = client.get(f"/api/v1/tasks/{p0}", headers=auth).json()
    t2_done = client.get(f"/api/v1/tasks/{p2}", headers=auth).json()
    assert t0_done["status"] == "succeeded"
    assert t2_done["status"] == "succeeded"
    assert t2_done["steps"][0]["started_at"] == step0_started

    audit = client.get(f"/api/v1/projects/{project['id']}/audit", headers=auth).json()["items"]
    assert any(x["action"] == "preempt" for x in audit)


def test_pause_resume_cancel_queued(client, app, auth, project, asset):
    tid = _submit(client, auth, project["id"], asset["id"])
    r = client.post(f"/api/v1/tasks/{tid}/pause", headers=auth)
    assert r.status_code == 200
    assert r.json()["status"] == "paused"
    r = client.post(f"/api/v1/tasks/{tid}/resume", headers=auth)
    assert r.status_code == 200
    assert r.json()["status"] == "queued"
    r = client.post(f"/api/v1/tasks/{tid}/cancel", headers=auth)
    assert r.status_code == 200
    assert r.json()["status"] == "canceled"
    assert all(s["status"] == "skipped" for s in r.json()["steps"])

    r = client.post(f"/api/v1/tasks/{tid}/resume", headers=auth)
    assert r.status_code == 409
    assert r.json()["error"]["code"] == "INVALID_STATE"
    r = client.post(f"/api/v1/tasks/{tid}/pause", headers=auth)
    assert r.status_code == 409
    r = client.post(f"/api/v1/tasks/{tid}/retry", headers=auth)
    assert r.status_code == 409


def test_pause_and_resume_running_task(client, app, auth, project, asset):
    tid = _submit(client, auth, project["id"], asset["id"])
    assert app.state.scheduler.run_once() is True
    r = client.post(f"/api/v1/tasks/{tid}/pause", headers=auth)
    assert r.status_code == 200
    assert r.json()["status"] == "running"
    assert r.json()["pause_requested"] is True
    assert app.state.scheduler.run_once() is True
    t = client.get(f"/api/v1/tasks/{tid}", headers=auth).json()
    assert t["status"] == "paused"
    assert t["pause_requested"] is False
    assert t["steps"][0]["status"] == "succeeded"
    assert t["steps"][1]["status"] == "pending"

    r = client.post(f"/api/v1/tasks/{tid}/resume", headers=auth)
    assert r.status_code == 200
    assert r.json()["status"] == "queued"
    assert app.state.scheduler.run_once() is True
    t = client.get(f"/api/v1/tasks/{tid}", headers=auth).json()
    assert t["status"] == "running"
    assert t["steps"][1]["status"] == "succeeded"
    app.state.scheduler.drain()
    t = client.get(f"/api/v1/tasks/{tid}", headers=auth).json()
    assert t["status"] == "succeeded"


def test_cancel_running_task_at_step_boundary(client, app, auth, project, asset):
    tid = _submit(client, auth, project["id"], asset["id"])
    assert app.state.scheduler.run_once() is True
    r = client.post(f"/api/v1/tasks/{tid}/cancel", headers=auth)
    assert r.status_code == 200
    assert r.json()["status"] == "canceling"
    assert app.state.scheduler.run_once() is True
    t = client.get(f"/api/v1/tasks/{tid}", headers=auth).json()
    assert t["status"] == "canceled"
    assert t["steps"][0]["status"] == "succeeded"
    assert all(s["status"] == "skipped" for s in t["steps"][1:])
    app.state.scheduler.drain()
    t = client.get(f"/api/v1/tasks/{tid}", headers=auth).json()
    assert t["status"] == "canceled"


def test_retry_after_compliance_block_fixed(client, app, auth, project, asset):
    layer = client.post(
        f"/api/v1/projects/{project['id']}/layers",
        headers=auth,
        json={"name": "角标", "layer_type": "text", "text_content": "全网最低"},
    ).json()
    tid = _submit(
        client,
        auth,
        project["id"],
        asset["id"],
        payload={
            "asset_id": asset["id"],
            "export": {"confirmed": True, "channels": ["1:1"]},
        },
    )
    app.state.scheduler.drain()
    t = client.get(f"/api/v1/tasks/{tid}", headers=auth).json()
    assert t["status"] == "failed"
    assert t["error_code"] == "COMPLIANCE_BLOCKED"
    assert client.get(f"/api/v1/projects/{project['id']}/exports", headers=auth).json()["items"] == []

    r = client.patch(
        f"/api/v1/projects/{project['id']}/layers/{layer['id']}",
        headers=auth,
        json={"text_content": "秋季保湿精华液"},
    )
    assert r.status_code == 200
    r = client.post(f"/api/v1/tasks/{tid}/retry", headers=auth)
    assert r.status_code == 200
    assert r.json()["status"] == "queued"
    assert r.json()["retry_count"] == 1
    app.state.scheduler.drain()
    t = client.get(f"/api/v1/tasks/{tid}", headers=auth).json()
    assert t["status"] == "succeeded"
    exports = client.get(f"/api/v1/projects/{project['id']}/exports", headers=auth).json()["items"]
    assert len(exports) == 1


def test_background_scheduler_runs_pipeline(tmp_path, auth):
    settings = Settings(
        data_dir=tmp_path / "data-bg",
        auth_token=SESSION_VALUE,
        scheduler_enabled=True,
        scheduler_poll_ms=10,
        mock_upscale_2k_edge=1024,
    )
    app = create_app(settings)
    with TestClient(app) as client:
        p = client.post("/api/v1/projects", headers=auth, json={"name": "后台调度"}).json()
        import io

        from PIL import Image

        buf = io.BytesIO()
        Image.new("RGB", (64, 64), (120, 180, 200)).save(buf, format="PNG")
        a = client.post(
            f"/api/v1/projects/{p['id']}/assets",
            headers=auth,
            files={"file": ("p.png", buf.getvalue(), "image/png")},
        ).json()
        tid = _submit(client, auth, p["id"], a["id"])
        deadline = time.time() + 10
        status = "queued"
        while time.time() < deadline:
            status = client.get(f"/api/v1/tasks/{tid}", headers=auth).json()["status"]
            if status in {"succeeded", "failed", "canceled"}:
                break
            time.sleep(0.05)
        assert status == "succeeded"

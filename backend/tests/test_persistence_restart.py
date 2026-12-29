from __future__ import annotations

from . import SESSION_VALUE

import io
import pathlib
import sqlite3

from fastapi.testclient import TestClient
from PIL import Image
from sqlalchemy import text

from app.core.config import Settings
from app.main import create_app

TOKEN = SESSION_VALUE
AUTH = {"Authorization": f"Bearer {TOKEN}"}


def _settings(data_dir: pathlib.Path) -> Settings:
    return Settings(
        data_dir=data_dir,
        auth_token=TOKEN,
        scheduler_enabled=False,
        mock_upscale_2k_edge=1024,
    )


def _png() -> bytes:
    buf = io.BytesIO()
    Image.new("RGB", (64, 64), (90, 140, 200)).save(buf, format="PNG")
    return buf.getvalue()


def test_tasks_and_data_survive_process_restart(tmp_path):
    data_dir = tmp_path / "data"
    app1 = create_app(_settings(data_dir))
    with TestClient(app1) as c1:
        p = c1.post("/api/v1/projects", headers=AUTH, json={"name": "重启恢复"}).json()
        a = c1.post(
            f"/api/v1/projects/{p['id']}/assets",
            headers=AUTH,
            files={"file": ("p.png", _png(), "image/png")},
        ).json()
        r = c1.post(
            f"/api/v1/projects/{p['id']}/tasks",
            headers=AUTH,
            json={"type": "pipeline", "priority": "P1", "payload": {"asset_id": a["id"]}},
        )
        assert r.status_code == 202
        tid = r.json()["id"]
        assert app1.state.scheduler.run_once() is True
        t1 = c1.get(f"/api/v1/tasks/{tid}", headers=AUTH).json()
        assert t1["status"] == "running"
        assert t1["steps"][0]["status"] == "succeeded"

    # 模拟进程重启：新建 app（同一数据目录），启动时回收未完成任务
    app2 = create_app(_settings(data_dir))
    with TestClient(app2) as c2:
        p2 = c2.get(f"/api/v1/projects/{p['id']}", headers=AUTH)
        assert p2.status_code == 200
        assert p2.json()["name"] == "重启恢复"
        a2 = c2.get(f"/api/v1/projects/{p['id']}/assets/{a['id']}", headers=AUTH)
        assert a2.status_code == 200
        t2 = c2.get(f"/api/v1/tasks/{tid}", headers=AUTH).json()
        assert t2["status"] == "queued"
        assert t2["steps"][0]["status"] == "succeeded"
        assert t2["steps"][1]["status"] == "pending"
        app2.state.scheduler.drain()
        t3 = c2.get(f"/api/v1/tasks/{tid}", headers=AUTH).json()
        assert t3["status"] == "succeeded"
        assert len(c2.get(f"/api/v1/projects/{p['id']}/versions", headers=AUTH).json()["items"]) == 3

        audit = c2.get(f"/api/v1/projects/{p['id']}/audit", headers=AUTH).json()["items"]
        assert any(x["action"] == "recover_requeue" for x in audit)


def test_canceling_task_recovers_as_canceled(tmp_path):
    data_dir = tmp_path / "data-cancel"
    app1 = create_app(_settings(data_dir))
    with TestClient(app1) as c1:
        p = c1.post("/api/v1/projects", headers=AUTH, json={"name": "取消恢复"}).json()
        a = c1.post(
            f"/api/v1/projects/{p['id']}/assets",
            headers=AUTH,
            files={"file": ("p.png", _png(), "image/png")},
        ).json()
        tid = c1.post(
            f"/api/v1/projects/{p['id']}/tasks",
            headers=AUTH,
            json={"type": "pipeline", "priority": "P1", "payload": {"asset_id": a["id"]}},
        ).json()["id"]
        assert app1.state.scheduler.run_once() is True
        r = c1.post(f"/api/v1/tasks/{tid}/cancel", headers=AUTH)
        assert r.json()["status"] == "canceling"

    app2 = create_app(_settings(data_dir))
    with TestClient(app2) as c2:
        t = c2.get(f"/api/v1/tasks/{tid}", headers=AUTH).json()
        assert t["status"] == "canceled"
        assert t["steps"][0]["status"] == "succeeded"
        assert all(s["status"] == "skipped" for s in t["steps"][1:])


def test_sqlite_wal_and_alembic_version(app, settings):
    with app.state.db.session() as s:
        mode = s.execute(text("PRAGMA journal_mode")).scalar()
        version = s.execute(text("SELECT version_num FROM alembic_version")).scalar()
    assert str(mode).lower() == "wal"
    assert version == "0008_repair"
    # 直接查 SQLite 文件确认数据落在磁盘（重启可读）
    conn = sqlite3.connect(settings.db_path)
    try:
        tables = {row[0] for row in conn.execute("SELECT name FROM sqlite_master WHERE type='table'")}
    finally:
        conn.close()
    assert {
        "projects",
        "assets",
        "artboards",
        "layers",
        "versions",
        "tasks",
        "task_steps",
        "compliance_checks",
        "exports",
        "audit_logs",
    } <= tables

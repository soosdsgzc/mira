from __future__ import annotations

from . import SESSION_VALUE

import errno
import pathlib

import pytest
from fastapi.testclient import TestClient

from app.core.config import Settings
from app.core.errors import AppError
from app.main import create_app
from app.services import images as images_service
from app.services.model_adapter import MockModelAdapter, ModelOOMError


def test_oom_three_level_degradation_recovers_and_records(
    client, app, auth, project, asset, submit_task
):
    adapter = MockModelAdapter(app.state.settings)
    adapter.levels = []  # type: ignore[attr-defined]
    adapter.relight_calls = 0  # type: ignore[attr-defined]
    original_configure = adapter.configure_degradation

    def configure(level: int) -> None:
        adapter.levels.append(level)  # type: ignore[attr-defined]
        original_configure(level)

    original_relight = adapter.relight_image

    def flaky_relight(**kwargs):
        adapter.relight_calls += 1  # type: ignore[attr-defined]
        if adapter.relight_calls <= 2:  # type: ignore[attr-defined]
            raise ModelOOMError("simulated OOM")
        return original_relight(**kwargs)

    adapter.configure_degradation = configure  # type: ignore[method-assign]
    adapter.relight_image = flaky_relight  # type: ignore[method-assign]
    app.state.scheduler.adapter = adapter
    app.state.scheduler.tool_ctx.adapter = adapter
    app.state.adapter = adapter

    task = submit_task(project["id"], "pipeline", {"asset_id": asset["id"], "mode": "draft"})
    assert task["status"] == "succeeded", task
    assert task["degradation_level"] == 2
    assert 1 in adapter.levels and 2 in adapter.levels  # type: ignore[attr-defined]

    versions = client.get(f"/api/v1/projects/{project['id']}/versions", headers=auth).json()["items"]
    relight = next(v for v in versions if v["kind"] == "relight")
    assert relight["meta"]["degradation_level"] == 2
    assert relight["meta"]["degraded"] is True

    audit = client.get(f"/api/v1/projects/{project['id']}/audit", headers=auth).json()["items"]
    degradations = [x for x in audit if x["event_type"] == "degradation"]
    assert [x["meta"]["level"] for x in degradations] == [2, 1]


def test_oom_exhausted_fails_with_model_oom_and_keeps_previous_steps(
    client, app, auth, project, asset, submit_task
):
    class AlwaysOOMAdapter(MockModelAdapter):
        def generate_product_image(self, **kwargs):  # type: ignore[override]
            raise ModelOOMError("always oom")

    adapter = AlwaysOOMAdapter(app.state.settings)
    app.state.scheduler.adapter = adapter
    app.state.scheduler.tool_ctx.adapter = adapter
    app.state.adapter = adapter

    task = submit_task(project["id"], "pipeline", {"asset_id": asset["id"], "mode": "draft"})
    assert task["status"] == "failed"
    assert task["error_code"] == "MODEL_OOM"
    assert task["degradation_level"] == 3
    steps = task["steps"]
    assert steps[0]["status"] == "succeeded"
    assert steps[1]["status"] == "succeeded"
    assert steps[2]["status"] == "failed"
    assert steps[2]["error_code"] == "MODEL_OOM"
    assert all(s["status"] == "skipped" for s in steps[3:])
    assert client.get(f"/api/v1/projects/{project['id']}/versions", headers=auth).json()["items"] == []

    audit = client.get(f"/api/v1/projects/{project['id']}/audit", headers=auth).json()["items"]
    assert len([x for x in audit if x["event_type"] == "degradation"]) == 3


def test_disk_full_maps_to_unified_error(tmp_path, monkeypatch):
    def raise_enospc(_fd):
        raise OSError(errno.ENOSPC, "No space left on device")

    monkeypatch.setattr(images_service.os, "fsync", raise_enospc)
    with pytest.raises(AppError) as exc:
        images_service.atomic_write_bytes(tmp_path / "out.png", b"data")
    assert exc.value.status_code == 507
    assert exc.value.code == "DISK_FULL"
    assert list(tmp_path.iterdir()) == []


def test_corrupt_sqlite_backed_up_and_rebuilt(tmp_path):
    data_dir = tmp_path / "corrupt-data"
    data_dir.mkdir(parents=True, exist_ok=True)
    corrupt_bytes = b"this is not a sqlite database" * 20
    (data_dir / "app.db").write_bytes(corrupt_bytes)
    settings = Settings(data_dir=data_dir, auth_token=SESSION_VALUE, scheduler_enabled=False)
    app = create_app(settings)
    backups = list(data_dir.glob("app.db.corrupt-*.bak"))
    assert len(backups) == 1
    assert backups[0].read_bytes() == corrupt_bytes
    with TestClient(app) as client:
        assert client.get("/api/v1/health").status_code == 200
        r = client.post(
            "/api/v1/projects",
            headers={"Authorization": f"Bearer {SESSION_VALUE}"},
            json={"name": "损坏后重建"},
        )
        assert r.status_code == 201

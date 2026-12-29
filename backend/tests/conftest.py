from __future__ import annotations

from . import SESSION_VALUE

import io
import pathlib

import pytest
from fastapi.testclient import TestClient
from PIL import Image

from app.core.config import Settings
from app.main import create_app

TEST_TOKEN = SESSION_VALUE
TEST_AUTH = {"Authorization": f"Bearer {TEST_TOKEN}"}


@pytest.fixture
def settings(tmp_path: pathlib.Path) -> Settings:
    return Settings(
        data_dir=tmp_path / "data",
        auth_token=TEST_TOKEN,
        scheduler_enabled=False,
        mock_upscale_2k_edge=1024,
        mock_upscale_4k_edge=2048,
    )


@pytest.fixture
def app(settings: Settings):
    return create_app(settings)


@pytest.fixture
def client(app):
    with TestClient(app) as c:
        yield c


@pytest.fixture
def auth() -> dict[str, str]:
    return dict(TEST_AUTH)


@pytest.fixture
def png_bytes():
    def _make(
        color: tuple[int, int, int] = (200, 120, 80),
        size: tuple[int, int] = (128, 128),
        fmt: str = "PNG",
    ) -> bytes:
        buf = io.BytesIO()
        Image.new("RGB", size, color).save(buf, format=fmt)
        return buf.getvalue()

    return _make


@pytest.fixture
def project(client, auth) -> dict:
    r = client.post("/api/v1/projects", headers=auth, json={"name": "测试项目", "sku_code": "SKU01"})
    assert r.status_code == 201, r.text
    return r.json()


@pytest.fixture
def asset(client, auth, project, png_bytes) -> dict:
    r = client.post(
        f"/api/v1/projects/{project['id']}/assets",
        headers=auth,
        files={"file": ("product.png", png_bytes(), "image/png")},
    )
    assert r.status_code == 201, r.text
    return r.json()


@pytest.fixture
def submit_task(client, app, auth):
    def _submit(project_id: str, task_type: str, payload: dict, priority: str = "P1") -> dict:
        r = client.post(
            f"/api/v1/projects/{project_id}/tasks",
            headers=auth,
            json={"type": task_type, "priority": priority, "payload": payload},
        )
        assert r.status_code == 202, r.text
        task_id = r.json()["id"]
        app.state.scheduler.drain()
        return client.get(f"/api/v1/tasks/{task_id}", headers=auth).json()

    return _submit

from __future__ import annotations

import io
import os
import stat

from fastapi.testclient import TestClient
from PIL import Image

from app.core.config import Settings
from app.main import create_app
from tests.conftest import TEST_AUTH, TEST_TOKEN


def test_project_crud_and_default_artboards(client, auth):
    r = client.post("/api/v1/projects", headers=auth, json={"name": "  精华液主图  ", "sku_code": " SKU01 "})
    assert r.status_code == 201
    p = r.json()
    assert p["name"] == "精华液主图"
    assert p["sku_code"] == "SKU01"
    boards = {b["channel_key"]: b for b in p["artboards"]}
    assert set(boards.keys()) == {"1:1", "3:4", "9:16", "16:9"}
    assert (boards["1:1"]["width"], boards["1:1"]["height"]) == (800, 800)
    assert (boards["3:4"]["width"], boards["3:4"]["height"]) == (1080, 1440)
    assert (boards["9:16"]["width"], boards["9:16"]["height"]) == (1080, 1920)
    assert (boards["16:9"]["width"], boards["16:9"]["height"]) == (1920, 1080)

    r = client.get(f"/api/v1/projects/{p['id']}", headers=auth)
    assert r.status_code == 200
    assert len(r.json()["artboards"]) == 4

    r = client.get(f"/api/v1/projects/{p['id']}/artboards", headers=auth)
    assert r.status_code == 200
    assert len(r.json()) == 4

    r = client.patch(
        f"/api/v1/projects/{p['id']}", headers=auth, json={"name": "新名称", "sku_code": None}
    )
    assert r.status_code == 200
    assert r.json()["name"] == "新名称"
    assert r.json()["sku_code"] is None

    r = client.get("/api/v1/projects", headers=auth)
    assert r.status_code == 200
    assert len(r.json()["items"]) == 1


def test_asset_upload_is_readonly_and_inside_project(client, app, auth, project, png_bytes):
    data = png_bytes(color=(10, 20, 30), size=(64, 48))
    r = client.post(
        f"/api/v1/projects/{project['id']}/assets",
        headers=auth,
        files={"file": ("../../evil/商品 图.png", data, "image/png")},
    )
    assert r.status_code == 201
    asset = r.json()
    assert asset["width"] == 64 and asset["height"] == 48
    assert asset["media_type"] == "image/png"
    assert asset["read_only"] is True
    assert "/" not in asset["original_filename"] and ".." not in asset["original_filename"]

    path = list((app.state.settings.projects_dir / project["id"] / "originals").glob("*"))[0]
    assert path.exists()
    mode = stat.S_IMODE(os.stat(path).st_mode)
    assert mode & 0o222 == 0  # 只读，无写权限

    r = client.get(f"/api/v1/projects/{project['id']}/assets/{asset['id']}/file", headers=auth)
    assert r.status_code == 200
    assert r.content == data

    r = client.get(f"/api/v1/projects/{project['id']}/assets", headers=auth)
    assert len(r.json()["items"]) == 1
    r = client.get(f"/api/v1/projects/{project['id']}/assets/{asset['id']}", headers=auth)
    assert r.status_code == 200
    assert r.json()["sha256"] == asset["sha256"]


def test_asset_rejects_fake_and_unsupported_and_too_large(tmp_path, auth, project):
    settings = Settings(
        data_dir=tmp_path / "data2",
        auth_token=TEST_TOKEN,
        scheduler_enabled=False,
        max_upload_bytes=100,
    )
    app = create_app(settings)
    with TestClient(app) as client:
        r = client.post(
            f"/api/v1/projects/{project['id']}/assets",
            headers=auth,
            files={"file": ("fake.png", b"not an image", "image/png")},
        )
        # project belongs to a different app/data dir -> 404 first
        assert r.status_code == 404
        p = client.post("/api/v1/projects", headers=auth, json={"name": "limit-test"}).json()
        pid = p["id"]

        r = client.post(
            f"/api/v1/projects/{pid}/assets",
            headers=auth,
            files={"file": ("fake.png", b"not an image", "image/png")},
        )
        assert r.status_code == 415
        assert r.json()["error"]["code"] in {"INVALID_IMAGE", "UNSUPPORTED_FILE_TYPE"}

        r = client.post(
            f"/api/v1/projects/{pid}/assets",
            headers=auth,
            files={"file": ("big.png", b"x" * 101, "image/png")},
        )
        assert r.status_code == 413
        assert r.json()["error"]["code"] == "FILE_TOO_LARGE"

        buf = io.BytesIO()
        Image.new("RGB", (16, 16)).save(buf, format="GIF")
        r = client.post(
            f"/api/v1/projects/{pid}/assets",
            headers=auth,
            files={"file": ("anim.gif", buf.getvalue(), "image/gif")},
        )
        assert r.status_code == 415
        assert r.json()["error"]["code"] == "UNSUPPORTED_FILE_TYPE"


def test_layers_text_and_validation(client, auth, project):
    r = client.post(
        f"/api/v1/projects/{project['id']}/layers",
        headers=auth,
        json={"name": "标题", "layer_type": "text", "text_content": "限时优惠"},
    )
    assert r.status_code == 201
    layer = r.json()
    assert layer["text_content"] == "限时优惠"
    assert layer["has_mask"] is False

    r = client.post(
        f"/api/v1/projects/{project['id']}/layers",
        headers=auth,
        json={"name": "空文案", "layer_type": "text"},
    )
    assert r.status_code == 422
    assert r.json()["error"]["code"] == "VALIDATION_ERROR"

    r = client.post(
        f"/api/v1/projects/{project['id']}/layers",
        headers=auth,
        json={"name": "非法", "layer_type": "product"},
    )
    assert r.status_code == 422

    r = client.patch(
        f"/api/v1/projects/{project['id']}/layers/{layer['id']}",
        headers=auth,
        json={"visible": False, "text_content": "新文案"},
    )
    assert r.status_code == 200
    assert r.json()["visible"] is False
    assert r.json()["text_content"] == "新文案"

    r = client.post(
        f"/api/v1/projects/{project['id']}/layers",
        headers=auth,
        json={"name": "背景", "layer_type": "background", "visible": True},
    )
    assert r.status_code == 201

    r = client.get(f"/api/v1/projects/{project['id']}/layers", headers=auth)
    assert r.status_code == 200
    assert len(r.json()["items"]) == 2

    r = client.get(
        f"/api/v1/projects/{project['id']}/layers/{layer['id']}/mask", headers=auth
    )
    assert r.status_code == 404
    assert r.json()["error"]["code"] == "MASK_NOT_FOUND"

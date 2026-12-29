from __future__ import annotations

from . import SESSION_VALUE

import hashlib
import io
import json
import pathlib

from fastapi.testclient import TestClient
from PIL import Image

from app.core.config import Settings
from app.main import create_app

TOKEN = SESSION_VALUE
AUTH = {"Authorization": f"Bearer {TOKEN}"}


def _sha(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


def _write_manifest(path: pathlib.Path, manifest: object) -> pathlib.Path:
    path.write_text(json.dumps(manifest, ensure_ascii=False), encoding="utf-8")
    return path


def _model_settings(
    tmp_path: pathlib.Path,
    manifest: object,
    *,
    model_files: dict[str, bytes] | None = None,
    model_mode: str = "local",
) -> Settings:
    model_dir = tmp_path / "models"
    model_dir.mkdir(parents=True, exist_ok=True)
    for rel, data in (model_files or {}).items():
        target = model_dir / rel
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_bytes(data)
    manifest_path = _write_manifest(tmp_path / "manifest.json", manifest)
    return Settings(
        data_dir=tmp_path / "data",
        auth_token=TOKEN,
        scheduler_enabled=False,
        mock_upscale_2k_edge=1024,
        model_mode=model_mode,
        model_dir=model_dir,
        model_manifest_path=manifest_path,
    )


def _manifest_with(files: list[dict], required: bool = True) -> dict:
    return {
        "schema_version": 1,
        "models": [
            {
                "id": "test_model",
                "display_name": "Test Model",
                "role": "generate_product_image",
                "required": required,
                "license": "TEST",
                "tier_quantization": {"standard": "FP16"},
                "files": files,
            }
        ],
    }


def test_default_models_endpoint_mock_mode(client, auth):
    r = client.get("/api/v1/models")
    assert r.status_code == 401
    r = client.get("/api/v1/models", headers=auth)
    assert r.status_code == 200
    body = r.json()
    assert body["mode"] == "mock"
    assert body["adapter"] == "mock"
    assert body["mock_mode"] is True
    assert body["ready"] is True
    assert body["real_models_ready"] is False
    assert len(body["models"]) == 6
    assert all(m["status"] == "not_configured" for m in body["models"])
    assert all(m["files_total"] == 0 for m in body["models"])
    assert "mock" in body["note"].lower()
    assert any("Qwen-Image" in m["display_name"] for m in body["models"])


def test_model_manifest_ready_missing_corrupt_and_invalid_path(tmp_path):
    good_a = b"weight-a" * 100
    good_b = b"weight-b" * 50
    files_spec = [
        {"relative_path": "qwen/a.bin", "size_bytes": len(good_a), "sha256": _sha(good_a)},
        {"relative_path": "qwen/b.bin", "size_bytes": len(good_b), "sha256": _sha(good_b)},
    ]
    manifest = _manifest_with(files_spec)
    settings = _model_settings(
        tmp_path / "ok", manifest, model_files={"qwen/a.bin": good_a, "qwen/b.bin": good_b}
    )
    app = create_app(settings)
    with TestClient(app) as client:
        r = client.get("/api/v1/models", headers=AUTH)
        assert r.status_code == 200
        body = r.json()
        assert body["mode"] == "local"
        assert body["adapter"] == "unavailable"
        assert body["ready"] is False  # 真实适配器尚未实现
        assert body["real_models_ready"] is True
        assert body["models"][0]["status"] == "ok"
        assert body["models"][0]["files_ok"] == 2
        assert body["models"][0]["checksums_verified"] is True
        assert any("适配器尚未实现" in x for x in body["blocked_reasons"])

        # 不校验 checksum 时，即使文件存在也不认为真实模型就绪
        r = client.get("/api/v1/models?verify_checksums=false", headers=AUTH)
        body2 = r.json()
        assert body2["models"][0]["status"] == "ok"
        assert body2["models"][0]["checksums_verified"] is False
        assert body2["real_models_ready"] is False

    # 缺失文件
    settings_missing = _model_settings(
        tmp_path / "missing", manifest, model_files={"qwen/a.bin": good_a}
    )
    with TestClient(create_app(settings_missing)) as client:
        body = client.get("/api/v1/models", headers=AUTH).json()
        assert body["models"][0]["status"] == "missing"
        assert body["models"][0]["files_ok"] == 1
        assert any("缺少文件" in p for p in body["models"][0]["problems"])
        assert body["real_models_ready"] is False

    # 校验和不符
    settings_corrupt = _model_settings(
        tmp_path / "corrupt",
        manifest,
        model_files={"qwen/a.bin": good_a, "qwen/b.bin": b"x" * len(good_b)},
    )
    with TestClient(create_app(settings_corrupt)) as client:
        body = client.get("/api/v1/models", headers=AUTH).json()
        assert body["models"][0]["status"] == "corrupt"
        assert any("校验和不符" in p for p in body["models"][0]["problems"])
        assert body["real_models_ready"] is False

    # 清单路径穿越被拒
    bad_manifest = _manifest_with([{"relative_path": "../outside.bin"}])
    settings_traversal = _model_settings(tmp_path / "traversal", bad_manifest, model_mode="mock")
    (tmp_path / "traversal").mkdir(parents=True, exist_ok=True)
    (tmp_path / "traversal" / "outside.bin").write_bytes(b"outside")
    with TestClient(create_app(settings_traversal)) as client:
        body = client.get("/api/v1/models", headers=AUTH).json()
        assert body["models"][0]["status"] == "corrupt"
        assert any("非法相对路径" in p for p in body["models"][0]["problems"])

    # 清单损坏
    broken_dir = tmp_path / "broken"
    broken_dir.mkdir(parents=True, exist_ok=True)
    bad_path = broken_dir / "manifest.json"
    bad_path.write_text("{not json", encoding="utf-8")
    settings_broken = Settings(
        data_dir=broken_dir / "data",
        auth_token=TOKEN,
        scheduler_enabled=False,
        model_mode="mock",
        model_manifest_path=bad_path,
    )
    with TestClient(create_app(settings_broken)) as client:
        body = client.get("/api/v1/models", headers=AUTH).json()
        assert body["models"] == []
        assert body["real_models_ready"] is False
        assert any("解析失败" in x for x in body["blocked_reasons"])


def test_local_mode_never_silently_falls_back_to_mock(tmp_path):
    manifest = _manifest_with([])
    settings = _model_settings(tmp_path, manifest, model_mode="local")
    app = create_app(settings)
    with TestClient(app) as client:
        p = client.post("/api/v1/projects", headers=AUTH, json={"name": "local模式"}).json()
        buf = io.BytesIO()
        Image.new("RGB", (64, 64), (120, 120, 120)).save(buf, format="PNG")
        a = client.post(
            f"/api/v1/projects/{p['id']}/assets",
            headers=AUTH,
            files={"file": ("p.png", buf.getvalue(), "image/png")},
        ).json()
        r = client.post(
            f"/api/v1/projects/{p['id']}/tasks",
            headers=AUTH,
            json={
                "type": "pipeline",
                "priority": "P1",
                "payload": {"asset_id": a["id"]},
            },
        )
        assert r.status_code == 202
        tid = r.json()["id"]
        app.state.scheduler.drain()
        t = client.get(f"/api/v1/tasks/{tid}", headers=AUTH).json()
        assert t["status"] == "failed"
        assert t["error_code"] == "MODEL_NOT_READY"
        assert t["steps"][0]["status"] == "failed"
        assert t["steps"][0]["error_code"] == "MODEL_NOT_READY"
        assert all(s["status"] == "skipped" for s in t["steps"][1:])
        assert client.get(
            f"/api/v1/projects/{p['id']}/versions", headers=AUTH
        ).json()["items"] == []
        audit = client.get(f"/api/v1/projects/{p['id']}/audit", headers=AUTH).json()["items"]
        assert any(
            x["event_type"] == "model_call"
            and x["decision"] == "failed"
            and x["meta"].get("error_type") == "ModelNotReadyError"
            for x in audit
        )

from __future__ import annotations

from . import ADAPTER_VALUE, INVALID_VALUE, SESSION_VALUE

import base64
import io
import json
import pathlib
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

import pytest
from fastapi.testclient import TestClient
from PIL import Image

from app.core.config import Settings
from app.main import create_app

TOKEN = SESSION_VALUE
AUTH = {"Authorization": f"Bearer {TOKEN}"}


def _png_b64(color=(30, 160, 90), size=(64, 64), mode="RGB") -> str:
    buf = io.BytesIO()
    Image.new(mode, size, color).save(buf, format="PNG")
    return base64.b64encode(buf.getvalue()).decode("ascii")


def _rgba_subject_b64(size=(64, 64)) -> str:
    img = Image.new("RGBA", size, (0, 0, 0, 0))
    for x in range(size[0] // 4, size[0] * 3 // 4):
        for y in range(size[1] // 4, size[1] * 3 // 4):
            img.putpixel((x, y), (200, 120, 80, 255))
    buf = io.BytesIO()
    img.save(buf, format="PNG")
    return base64.b64encode(buf.getvalue()).decode("ascii")


def _green_png() -> bytes:
    buf = io.BytesIO()
    Image.new("RGB", (64, 64), (30, 160, 90)).save(buf, format="PNG")
    return buf.getvalue()


class _FakeOpenAIHandler(BaseHTTPRequestHandler):
    server_version = "FakeOpenAI/1.0"

    def log_message(self, format, *args):  # noqa: A002
        return

    def _send_json(self, code: int, payload: dict) -> None:
        data = json.dumps(payload, ensure_ascii=False).encode("utf-8")
        self.send_response(code)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def do_GET(self):  # noqa: N802
        if self.path == "/images/result.png":
            data = _green_png()
            self.send_response(200)
            self.send_header("Content-Type", "image/png")
            self.send_header("Content-Length", str(len(data)))
            self.end_headers()
            self.wfile.write(data)
            return
        self._send_json(404, {"error": "not found"})

    def do_POST(self):  # noqa: N802
        expected_auth = f"Bearer {self.server.expected_key}"  # type: ignore[attr-defined]
        if self.headers.get("Authorization") != expected_auth:
            self.server.auth_failures += 1  # type: ignore[attr-defined]
            self._send_json(401, {"error": {"message": "unauthorized"}})
            return
        length = int(self.headers.get("Content-Length", "0"))
        body = self.rfile.read(length)
        self.server.requests_seen += 1  # type: ignore[attr-defined]
        if self.path == "/v1/chat/completions":
            try:
                payload = json.loads(body.decode("utf-8"))
            except Exception:
                self._send_json(400, {"error": "bad json"})
                return
            if payload.get("model") != "test-vlm":
                self._send_json(400, {"error": "bad model"})
                return
            analysis = {
                "category": "美妆个护",
                "material": "玻璃/液体",
                "angle": "正面",
                "colors": ["#c87850", "#a85f3a"],
                "confidence": 0.93,
                "prompt_zh": "电商商品主图，美妆个护，极简大理石台面，柔和窗光",
                "prompt_en": "E-commerce product hero image, soft window light",
                "attributes": ["白底图", "单主体"],
            }
            self._send_json(
                200,
                {"choices": [{"message": {"role": "assistant", "content": json.dumps(analysis, ensure_ascii=False)}}]},
            )
            return
        if self.path == "/v1/images/edits":
            text = body.decode("utf-8", errors="ignore")
            if "透明背景" in text or "抠出" in text:
                self._send_json(200, {"data": [{"b64_json": _rgba_subject_b64()}]})
                return
            if "电商商品主图" in text:
                port = self.server.server_address[1]
                self._send_json(200, {"data": [{"url": f"http://127.0.0.1:{port}/images/result.png"}]})
                return
            self._send_json(200, {"data": [{"b64_json": _png_b64(color=(80, 120, 200), size=(72, 72))}]})
            return
        self._send_json(404, {"error": "not found"})


@pytest.fixture
def fake_api_server():
    server = ThreadingHTTPServer(("127.0.0.1", 0), _FakeOpenAIHandler)
    server.expected_key = ADAPTER_VALUE  # type: ignore[attr-defined]
    server.requests_seen = 0  # type: ignore[attr-defined]
    server.auth_failures = 0  # type: ignore[attr-defined]
    thread = threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()
    try:
        yield server
    finally:
        server.shutdown()
        server.server_close()
        thread.join(timeout=2)


def _api_settings(
    tmp_path: pathlib.Path,
    port: int,
    *,
    api_key: str = ADAPTER_VALUE,
    with_image: bool = True,
    **overrides,
) -> Settings:
    return Settings(
        data_dir=tmp_path / "data",
        auth_token=TOKEN,
        scheduler_enabled=False,
        mock_upscale_2k_edge=1024,
        model_mode="api",
        api_base_url=f"http://127.0.0.1:{port}/v1",
        api_key=api_key,
        api_vlm_model="test-vlm",
        api_image_model="test-image" if with_image else "",
        api_timeout_seconds=5,
        model_timeout_seconds=10,
        **overrides,
    )


def test_api_mode_full_pipeline_with_fake_openai_server(tmp_path, fake_api_server):
    settings = _api_settings(tmp_path, fake_api_server.server_address[1])
    app = create_app(settings)
    with TestClient(app) as client:
        r = client.get("/api/v1/models", headers=AUTH)
        assert r.status_code == 200
        status = r.json()
        assert status["mode"] == "api"
        assert status["adapter"] == "cloud_api"
        assert status["ready"] is True
        assert status["api_key_configured"] is True
        assert status["api_models"]["vlm"] == "test-vlm"
        assert status["api_models"]["image"] == "test-image"
        assert ADAPTER_VALUE not in r.text

        p = client.post("/api/v1/projects", headers=AUTH, json={"name": "云端API测试"}).json()
        buf = io.BytesIO()
        Image.new("RGB", (64, 64), (200, 120, 80)).save(buf, format="PNG")
        a = client.post(
            f"/api/v1/projects/{p['id']}/assets",
            headers=AUTH,
            files={"file": ("p.png", buf.getvalue(), "image/png")},
        ).json()
        task_resp = client.post(
            f"/api/v1/projects/{p['id']}/tasks",
            headers=AUTH,
            json={
                "type": "pipeline",
                "priority": "P1",
                "payload": {
                    "asset_id": a["id"],
                    "mode": "draft",
                    "export": {"confirmed": True, "channels": ["1:1"]},
                },
            },
        )
        assert task_resp.status_code == 202
        tid = task_resp.json()["id"]
        app.state.scheduler.drain()
        task = client.get(f"/api/v1/tasks/{tid}", headers=AUTH).json()
        assert task["status"] == "succeeded", task
        versions = client.get(
            f"/api/v1/projects/{p['id']}/versions", headers=AUTH
        ).json()["items"]
        assert len(versions) == 3
        assert all(v["meta"]["adapter"] == "cloud_api" for v in versions)
        assert all(v["meta"]["mock"] is False for v in versions)
        layers = client.get(f"/api/v1/projects/{p['id']}/layers", headers=AUTH).json()["items"]
        product_layers = [x for x in layers if x["layer_type"] == "product"]
        assert len(product_layers) == 1
        assert product_layers[0]["locked"] is True
        exports = client.get(
            f"/api/v1/projects/{p['id']}/exports", headers=AUTH
        ).json()["items"]
        assert len(exports) == 1
        img_resp = client.get(exports[0]["file_url"], headers=AUTH)
        assert img_resp.status_code == 200
        assert Image.open(io.BytesIO(img_resp.content)).size == (800, 800)
        assert fake_api_server.requests_seen >= 5  # vlm + mask + generate + relight + upscale
        assert fake_api_server.auth_failures == 0
        audit_text = client.get(f"/api/v1/projects/{p['id']}/audit", headers=AUTH).text
        assert ADAPTER_VALUE not in audit_text
        assert "cloud_api" in audit_text


def test_api_mode_missing_image_provider_is_not_ready_and_never_falls_back_to_mock(
    tmp_path, fake_api_server
):
    settings = _api_settings(tmp_path, fake_api_server.server_address[1], with_image=False)
    app = create_app(settings)
    with TestClient(app) as client:
        status = client.get("/api/v1/models", headers=AUTH).json()
        assert status["mode"] == "api"
        assert status["ready"] is False
        assert status["real_models_ready"] is False
        assert status["adapter"] == "cloud_api"  # VLM 可用，但图像模型未配置 → ready=false
        assert any("APP_MODEL_API_IMAGE_MODEL" in x for x in status["blocked_reasons"])
        assert ADAPTER_VALUE not in json.dumps(status, ensure_ascii=False)

        p = client.post("/api/v1/projects", headers=AUTH, json={"name": "部分配置"}).json()
        buf = io.BytesIO()
        Image.new("RGB", (64, 64), (120, 140, 160)).save(buf, format="PNG")
        a = client.post(
            f"/api/v1/projects/{p['id']}/assets",
            headers=AUTH,
            files={"file": ("p.png", buf.getvalue(), "image/png")},
        ).json()
        tid = client.post(
            f"/api/v1/projects/{p['id']}/tasks",
            headers=AUTH,
            json={"type": "pipeline", "priority": "P1", "payload": {"asset_id": a["id"]}},
        ).json()["id"]
        app.state.scheduler.drain()
        task = client.get(f"/api/v1/tasks/{tid}", headers=AUTH).json()
        assert task["status"] == "failed"
        assert task["error_code"] == "MODEL_NOT_READY"
        assert task["steps"][0]["tool_name"] == "analyze_product_image"
        assert task["steps"][0]["status"] == "succeeded"  # VLM 真实调用成功
        assert task["steps"][1]["tool_name"] == "extract_product_mask"
        assert task["steps"][1]["status"] == "failed"
        assert task["steps"][1]["error_code"] == "MODEL_NOT_READY"
        assert client.get(
            f"/api/v1/projects/{p['id']}/versions", headers=AUTH
        ).json()["items"] == []


def test_api_mode_missing_key_blocks_without_mock(tmp_path, fake_api_server):
    settings = _api_settings(tmp_path, fake_api_server.server_address[1], api_key="")
    app = create_app(settings)
    with TestClient(app) as client:
        status = client.get("/api/v1/models", headers=AUTH).json()
        assert status["ready"] is False
        assert status["api_key_configured"] is False
        assert status["adapter"] == "unavailable"
        assert any("APP_MODEL_API_KEY" in x for x in status["blocked_reasons"])


def test_api_mode_http_error_retries_once_and_returns_model_error_without_leaking_key(
    tmp_path, fake_api_server
):
    settings = _api_settings(tmp_path, fake_api_server.server_address[1], api_key=INVALID_VALUE)
    app = create_app(settings)
    with TestClient(app) as client:
        p = client.post("/api/v1/projects", headers=AUTH, json={"name": "鉴权失败"}).json()
        buf = io.BytesIO()
        Image.new("RGB", (64, 64), (120, 140, 160)).save(buf, format="PNG")
        a = client.post(
            f"/api/v1/projects/{p['id']}/assets",
            headers=AUTH,
            files={"file": ("p.png", buf.getvalue(), "image/png")},
        ).json()
        tid = client.post(
            f"/api/v1/projects/{p['id']}/tasks",
            headers=AUTH,
            json={"type": "analyze_product_image", "priority": "P1", "payload": {"asset_id": a["id"]}},
        ).json()["id"]
        app.state.scheduler.drain()
        task = client.get(f"/api/v1/tasks/{tid}", headers=AUTH).json()
        assert task["status"] == "failed"
        assert task["error_code"] == "MODEL_ERROR"
        assert INVALID_VALUE not in json.dumps(task, ensure_ascii=False)
        audit = client.get(f"/api/v1/projects/{p['id']}/audit", headers=AUTH)
        assert INVALID_VALUE not in audit.text
        assert fake_api_server.auth_failures >= 2  # 重试 1 次（共 2 次调用）
        assert any(
            x["event_type"] == "model_call"
            and x["decision"] == "failed"
            and x["meta"].get("error_type") == "CloudApiError"
            for x in audit.json()["items"]
        )

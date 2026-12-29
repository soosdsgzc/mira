from __future__ import annotations

from . import ADAPTER_VALUE, SESSION_VALUE

import io
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

from fastapi.testclient import TestClient
from PIL import Image

from app.core.config import Settings
from app.main import create_app

TOKEN = SESSION_VALUE
AUTH = {"Authorization": f"Bearer {TOKEN}"}


def _png_b64(color=(200, 120, 80), size=(64, 64), mode="RGB") -> str:
    import base64

    buf = io.BytesIO()
    Image.new(mode, size, color).save(buf, format="PNG")
    return base64.b64encode(buf.getvalue()).decode("ascii")


def _rgba_subject_b64(size=(64, 64)) -> str:
    import base64

    img = Image.new("RGBA", size, (0, 0, 0, 0))
    for x in range(size[0] // 4, size[0] * 3 // 4):
        for y in range(size[1] // 4, size[1] * 3 // 4):
            img.putpixel((x, y), (200, 120, 80, 255))
    buf = io.BytesIO()
    img.save(buf, format="PNG")
    return base64.b64encode(buf.getvalue()).decode("ascii")


class _Handler(BaseHTTPRequestHandler):
    def log_message(self, format, *args):  # noqa: A002
        return

    def _json(self, code, payload):
        import json

        data = json.dumps(payload, ensure_ascii=False).encode("utf-8")
        self.send_response(code)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def do_POST(self):  # noqa: N802
        length = int(self.headers.get("Content-Length", "0"))
        body = self.rfile.read(length)
        if self.path == "/v1/chat/completions":
            analysis = {
                "category": "美妆个护",
                "material": "玻璃",
                "angle": "正面",
                "colors": ["#c87850"],
                "confidence": 0.9,
                "prompt_zh": "电商主图提示词",
                "prompt_en": "ecommerce prompt",
                "attributes": ["单主体"],
            }
            self._json(
                200,
                {
                    "choices": [{"message": {"content": __import__("json").dumps(analysis, ensure_ascii=False)}}],
                    "usage": {"prompt_tokens": 1000, "completion_tokens": 500},
                },
            )
            return
        if self.path == "/v1/images/edits":
            text = body.decode("utf-8", errors="ignore")
            if "透明背景" in text or "抠出" in text:
                self._json(200, {"data": [{"b64_json": _rgba_subject_b64()}]})
            else:
                self._json(200, {"data": [{"b64_json": _png_b64()}]})
            return
        self._json(404, {"error": "not found"})


def _app(tmp_path, **overrides):
    port = overrides.pop("port")
    settings = Settings(
        data_dir=tmp_path / "data",
        auth_token=TOKEN,
        scheduler_enabled=False,
        mock_upscale_2k_edge=1024,
        model_mode="api",
        api_base_url=f"http://127.0.0.1:{port}/v1",
        api_key=ADAPTER_VALUE,
        api_vlm_model="test-vlm",
        api_image_model="test-image",
        api_timeout_seconds=5,
        model_timeout_seconds=10,
        **overrides,
    )
    return create_app(settings)


def test_usage_in_mock_mode_defaults(client, auth):
    r = client.get("/api/v1/usage", headers=auth)
    assert r.status_code == 200
    body = r.json()
    assert body["model_mode"] == "mock"
    assert body["budget_cny"] == 200.0
    assert body["spent_cny"] == 0.0
    assert body["remaining_cny"] == 200.0
    assert body["budget_exceeded"] is False
    assert body["counts"] == {"image_units": 0, "vlm_calls": 0, "prompt_tokens": 0, "completion_tokens": 0}


def test_usage_records_real_calls_in_api_mode(tmp_path):
    server = ThreadingHTTPServer(("127.0.0.1", 0), _Handler)
    thread = threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()
    try:
        app = _app(tmp_path, port=server.server_address[1])
        with TestClient(app) as client:
            p = client.post("/api/v1/projects", headers=AUTH, json={"name": "用量统计"}).json()
            buf = io.BytesIO()
            Image.new("RGB", (64, 64), (180, 120, 80)).save(buf, format="PNG")
            a = client.post(
                f"/api/v1/projects/{p['id']}/assets",
                headers=AUTH,
                files={"file": ("p.png", buf.getvalue(), "image/png")},
            ).json()
            tid = client.post(
                f"/api/v1/projects/{p['id']}/tasks",
                headers=AUTH,
                json={
                    "type": "pipeline",
                    "priority": "P1",
                    "payload": {"asset_id": a["id"]},
                },
            ).json()["id"]
            app.state.scheduler.drain()
            task = client.get(f"/api/v1/tasks/{tid}", headers=AUTH).json()
            assert task["status"] == "succeeded"
            usage = client.get("/api/v1/usage", headers=AUTH).json()
            assert usage["model_mode"] == "api"
            assert usage["counts"]["image_units"] == 4  # mask + generate + relight + upscale
            assert usage["counts"]["vlm_calls"] == 1
            assert usage["counts"]["prompt_tokens"] == 1000
            assert usage["counts"]["completion_tokens"] == 500
            assert usage["spent_cny"] > 0
            assert usage["budget_exceeded"] is False
    finally:
        server.shutdown()
        server.server_close()
        thread.join(timeout=2)


def test_budget_guard_blocks_model_calls_and_new_tasks(tmp_path):
    server = ThreadingHTTPServer(("127.0.0.1", 0), _Handler)
    thread = threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()
    try:
        # 每张图估算 1 元；额度 0.5 元：analyze(0元) 后 mask 成功（1元），下一步 generate 被预算门禁拦截
        app = _app(
            tmp_path,
            port=server.server_address[1],
            monthly_budget_cny=0.5,
            cost_per_image_cny=1.0,
            cost_per_1k_input_tokens_cny=0.001,
            cost_per_1k_output_tokens_cny=0.001,
        )
        with TestClient(app) as client:
            p = client.post("/api/v1/projects", headers=AUTH, json={"name": "预算门禁"}).json()
            buf = io.BytesIO()
            Image.new("RGB", (64, 64), (180, 120, 80)).save(buf, format="PNG")
            a = client.post(
                f"/api/v1/projects/{p['id']}/assets",
                headers=AUTH,
                files={"file": ("p.png", buf.getvalue(), "image/png")},
            ).json()
            tid = client.post(
                f"/api/v1/projects/{p['id']}/tasks",
                headers=AUTH,
                json={
                    "type": "pipeline",
                    "priority": "P1",
                    "payload": {"asset_id": a["id"]},
                },
            ).json()["id"]
            app.state.scheduler.drain()
            task = client.get(f"/api/v1/tasks/{tid}", headers=AUTH).json()
            assert task["status"] == "failed"
            assert task["error_code"] == "BUDGET_EXCEEDED"
            states = {s["tool_name"]: s["status"] for s in task["steps"]}
            assert states["analyze_product_image"] == "succeeded"
            assert states["extract_product_mask"] == "succeeded"
            assert states["generate_product_image"] == "failed"
            usage = client.get("/api/v1/usage", headers=AUTH).json()
            assert usage["budget_exceeded"] is True
            assert usage["spent_cny"] >= 1.0
            assert usage["remaining_cny"] == 0.0
            # 已超预算：新任务在创建时被拒绝
            r = client.post(
                f"/api/v1/projects/{p['id']}/tasks",
                headers=AUTH,
                json={"type": "analyze_product_image", "priority": "P1", "payload": {"asset_id": a["id"]}},
            )
            assert r.status_code == 402
            assert r.json()["error"]["code"] == "BUDGET_EXCEEDED"
            audit = client.get(f"/api/v1/projects/{p['id']}/audit", headers=AUTH, params={"limit": 200}).json()["items"]
            assert any(x["event_type"] == "budget_blocked" and x["decision"] == "deny" for x in audit)
    finally:
        server.shutdown()
        server.server_close()
        thread.join(timeout=2)

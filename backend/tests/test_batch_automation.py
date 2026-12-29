from __future__ import annotations

from . import ADAPTER_VALUE, SESSION_VALUE

import io
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

from fastapi.testclient import TestClient
from PIL import Image, ImageDraw

from app.core.config import Settings
from app.main import create_app

TOKEN = SESSION_VALUE
AUTH = {"Authorization": f"Bearer {TOKEN}"}


def _png(color=(200, 120, 80), size=(128, 128)) -> bytes:
    img = Image.new("RGB", size, (245, 245, 245))
    draw = ImageDraw.Draw(img)
    w, h = size
    draw.rounded_rectangle((w // 4, h // 5, w * 3 // 4, h * 4 // 5), radius=10, fill=color)
    buf = io.BytesIO()
    img.save(buf, format="PNG")
    return buf.getvalue()


def _recipe(client, **overrides):
    payload = {
        "name": "批量配方测试",
        "scene_description": "极简浅色背景，柔和窗光",
        "mode": "draft",
        "relight_direction": "top-left",
        "relight_intensity": 0.6,
        "upscale_target": "2K",
        "channels": ["1:1", "3:4", "9:16", "16:9"],
        "texts": {
            "brand": "LUNE",
            "headline": "{product_name}",
            "selling_point": "{selling_point}",
            "price": "¥{price}",
        },
        "overlay": {"enabled": True, "ink": "#ffffff", "veil": 0.25},
        "state": {"studio": {"asset": "__ASSET__", "headline": "{product_name}"}},
    }
    payload.update(overrides)
    r = client.post("/api/v1/batch-recipes", headers=AUTH, json=payload)
    assert r.status_code == 201, r.text
    return r.json()


def _create_job(
    client,
    recipe_id: str,
    files: list[tuple[str, bytes]],
    *,
    recipe_ids: list[str] | None = None,
    csv_bytes: bytes | None = None,
    confirmed: bool = True,
    name: str = "批量批次",
):
    multipart = [("name", (None, name)), ("recipe_id", (None, recipe_id)), ("confirmed", (None, "true" if confirmed else "false"))]
    for rid in recipe_ids or []:
        multipart.append(("recipe_ids", (None, rid)))
    for filename, data in files:
        multipart.append(("files", (filename, data, "image/png")))
    if csv_bytes is not None:
        multipart.append(("csv_file", ("skus.csv", csv_bytes, "text/csv")))
    return client.post("/api/v1/batch-jobs", headers=AUTH, files=multipart)


def test_batch_recipe_crud_and_mock_job_success(client, app, auth):
    recipe = _recipe(client)
    assert recipe["channels"] == ["1:1", "3:4", "9:16", "16:9"]
    listed = client.get("/api/v1/batch-recipes", headers=AUTH).json()["items"]
    assert any(x["id"] == recipe["id"] for x in listed)
    assert client.get(f"/api/v1/batch-recipes/{recipe['id']}", headers=AUTH).json()["name"] == recipe["name"]

    csv_bytes = (
        "sku_id,filename,product_name,selling_point,price\n"
        "A1,a1.png,晨露精华,轻润水感,299\n"
        "B2,b2.png,夜间修护,深层滋养,399\n"
    ).encode("utf-8-sig")
    r = _create_job(
        client,
        recipe["id"],
        [("a1.png", _png((212, 168, 72))), ("b2.png", _png((120, 160, 200)))],
        csv_bytes=csv_bytes,
    )
    assert r.status_code == 201, r.text
    job = r.json()
    assert job["total_items"] == 2
    assert [i["sku_id"] for i in job["items"]] == ["A1", "B2"]
    assert job["confirmed"] is True
    app.state.scheduler.drain()
    job = client.get(f"/api/v1/batch-jobs/{job['id']}", headers=AUTH).json()
    assert job["status"] == "succeeded", job
    assert job["counts"]["succeeded"] == 2
    sizes = {"1:1": (800, 800), "3:4": (1080, 1440), "9:16": (1080, 1920), "16:9": (1920, 1080)}
    for item in job["items"]:
        assert item["status"] == "succeeded", item
        assert item["version_id"]
        assert item["auto_prompt"]
        assert len(item["exports"]) == 4
        assert item["exports"][0]["filename"].startswith(item["sku_id"] + "_")
        for exp in item["exports"]:
            assert (exp["width"], exp["height"]) == sizes[exp["channel"] if "channel" in exp else exp["channel_key"]]
            data = client.get(exp["file_url"], headers=AUTH).content
            with Image.open(io.BytesIO(data)) as img:
                assert img.size == sizes[exp["channel_key"]]
                assert img.mode == "RGB"
        # 配方画布模板已套用变量与 __ASSET__ 占位符
        canvas = client.get(f"/api/v1/projects/{item['project_id']}/canvas", headers=AUTH).json()
        studio = canvas["state"]["studio"]
        assert studio["headline"] == item["product_name"]
        assert studio["asset"] != "__ASSET__"
        project = client.get(f"/api/v1/projects/{item['project_id']}", headers=AUTH).json()
        assert project["name"].endswith(item["sku_id"])
    # CSV 变量出现在项目与导出文件名中；删除配方后 404
    assert client.delete(f"/api/v1/batch-recipes/{recipe['id']}", headers=AUTH).json() == {"deleted": True}
    assert client.get(f"/api/v1/batch-recipes/{recipe['id']}", headers=AUTH).status_code == 404


def test_batch_job_confirmation_and_csv_validation(client):
    recipe = _recipe(client)
    r = _create_job(client, recipe["id"], [("p1.png", _png())], confirmed=False)
    assert r.status_code == 409
    assert r.json()["error"]["code"] == "CONFIRMATION_REQUIRED"

    r = _create_job(
        client,
        recipe["id"],
        [("p1.png", _png())],
        csv_bytes="sku_id,filename,product_name\nX1,missing.png,商品\n".encode(),
    )
    assert r.status_code == 422
    assert r.json()["error"]["code"] == "CSV_IMAGE_MISMATCH"

    duplicate = "sku_id,filename,product_name\nA1,p1.png,商品\nA1,p2.png,商品2\n".encode()
    r = _create_job(
        client,
        recipe["id"],
        [("p1.png", _png()), ("p2.png", _png((10, 200, 100)))],
        csv_bytes=duplicate,
    )
    assert r.status_code == 422
    assert r.json()["error"]["code"] == "DUPLICATE_SKU"

    r = client.post(
        "/api/v1/batch-jobs",
        headers=AUTH,
        files=[
            ("name", (None, "坏图片")),
            ("recipe_id", (None, recipe["id"])),
            ("confirmed", (None, "true")),
            ("files", ("bad.png", b"not an image", "image/png")),
        ],
    )
    assert r.status_code == 415
    assert r.json()["error"]["code"] == "INVALID_IMAGE"
    assert client.get("/api/v1/batch-jobs/not-exists", headers=AUTH).status_code == 404


def test_batch_compliance_blocks_only_offending_item(client, app):
    recipe = _recipe(client)
    csv_bytes = (
        "sku_id,filename,product_name,selling_point,price\n"
        "OK1,a.png,晨露精华,轻润水感,299\n"
        "BAD1,b.png,夜间修护,最佳选择,399\n"
    ).encode()
    r = _create_job(
        client,
        recipe["id"],
        [("a.png", _png()), ("b.png", _png((30, 90, 180)))],
        csv_bytes=csv_bytes,
    )
    assert r.status_code == 201, r.text
    job_id = r.json()["id"]
    app.state.scheduler.drain()
    job = client.get(f"/api/v1/batch-jobs/{job_id}", headers=AUTH).json()
    assert job["status"] == "partially_succeeded", job
    by_sku = {item["sku_id"]: item for item in job["items"]}
    assert by_sku["OK1"]["status"] == "succeeded"
    assert len(by_sku["OK1"]["exports"]) == 4
    assert by_sku["BAD1"]["status"] == "failed"
    assert by_sku["BAD1"]["error_code"] == "COMPLIANCE_BLOCKED"
    assert by_sku["BAD1"]["exports"] == []


def test_batch_pause_resume_cancel(client, app):
    recipe = _recipe(client)
    r = _create_job(client, recipe["id"], [("a.png", _png()), ("b.png", _png((20, 200, 100)))])
    assert r.status_code == 201, r.text
    job_id = r.json()["id"]
    paused = client.post(f"/api/v1/batch-jobs/{job_id}/pause", headers=AUTH).json()
    assert paused["status"] == "paused"
    assert paused["counts"]["paused"] == 2
    resumed = client.post(f"/api/v1/batch-jobs/{job_id}/resume", headers=AUTH).json()
    assert resumed["status"] in {"queued", "running"}
    assert resumed["counts"]["queued"] == 2
    canceled = client.post(f"/api/v1/batch-jobs/{job_id}/cancel", headers=AUTH).json()
    assert canceled["status"] == "canceled"
    assert canceled["counts"]["canceled"] == 2
    # 取消后调度器不会执行
    app.state.scheduler.drain()
    final = client.get(f"/api/v1/batch-jobs/{job_id}", headers=AUTH).json()
    assert final["status"] == "canceled"


class _FakeHandler(BaseHTTPRequestHandler):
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
            import json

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
                    "choices": [{"message": {"content": json.dumps(analysis, ensure_ascii=False)}}],
                    "usage": {"prompt_tokens": 100, "completion_tokens": 50},
                },
            )
            return
        if self.path == "/v1/images/edits":
            import base64

            text = body.decode("utf-8", errors="ignore")
            buf = io.BytesIO()
            if "透明背景" in text or "抠出" in text:
                img = Image.new("RGBA", (64, 64), (0, 0, 0, 0))
                draw = ImageDraw.Draw(img)
                draw.rectangle((16, 16, 48, 48), fill=(200, 120, 80, 255))
                img.save(buf, format="PNG")
            else:
                Image.new("RGB", (64, 64), (200, 120, 80)).save(buf, format="PNG")
            self._json(200, {"data": [{"b64_json": base64.b64encode(buf.getvalue()).decode("ascii")}]})
            return
        self._json(404, {"error": "not found"})


def _api_app(tmp_path, port, **overrides):
    settings = Settings(
        data_dir=tmp_path / "data",
        auth_token=TOKEN,
        scheduler_enabled=False,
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


def test_batch_api_mode_usage_and_budget_guard(tmp_path):
    server = ThreadingHTTPServer(("127.0.0.1", 0), _FakeHandler)
    thread = threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()
    try:
        app = _api_app(tmp_path / "a", server.server_address[1])
        with TestClient(app) as client:
            recipe = _recipe(client)
            r = _create_job(client, recipe["id"], [("a.png", _png())])
            assert r.status_code == 201, r.text
            job_id = r.json()["id"]
            app.state.scheduler.drain()
            job = client.get(f"/api/v1/batch-jobs/{job_id}", headers=AUTH).json()
            assert job["status"] == "succeeded", job
            assert job["items"][0]["auto_prompt"] == "电商主图提示词"
            usage = client.get("/api/v1/usage", headers=AUTH).json()
            assert usage["counts"]["image_units"] == 4
            assert usage["counts"]["vlm_calls"] == 1
            assert usage["spent_cny"] > 0
            assert job["estimated_cost_cny"] > 0
        # 预算门禁：预估费用超过剩余预算时，批量任务在创建时被拒绝
        app2 = _api_app(
            tmp_path / "b",
            server.server_address[1],
            monthly_budget_cny=1.0,
            cost_per_image_cny=1.0,
        )
        with TestClient(app2) as client:
            recipe = _recipe(client)
            r = _create_job(client, recipe["id"], [("a.png", _png())])
            assert r.status_code == 402
            assert r.json()["error"]["code"] == "BUDGET_EXCEEDED"
            assert client.get("/api/v1/batch-jobs", headers=AUTH).json()["items"] == []
    finally:
        server.shutdown()
        server.server_close()
        thread.join(timeout=2)


def test_batch_boards_smart_resize_seed_and_consistency(client, app):
    recipe = _recipe(
        client,
        seed=20261224,
        overlay={"enabled": False},
        boards={
            "16:9": {"fill": "solid", "paper": "#112233", "zoom": 0.55},
            "9:16": {"fill": "extend", "zoom": 1.0},
        },
    )
    assert recipe["seed"] == 20261224
    assert recipe["boards"]["16:9"]["fill"] == "solid"
    r = _create_job(client, recipe["id"], [("a.png", _png()), ("b.png", _png((20, 90, 180)))])
    assert r.status_code == 201, r.text
    job_id = r.json()["id"]
    app.state.scheduler.drain()
    job = client.get(f"/api/v1/batch-jobs/{job_id}", headers=AUTH).json()
    assert job["status"] == "succeeded", job
    assert job["seed"] == 20261224
    assert len(job["styles"]) == 1
    # seed 已传入 pipeline payload
    tasks = client.get(f"/api/v1/projects/{job['items'][0]['project_id']}/tasks", headers=AUTH).json()["items"]
    assert tasks[0]["payload"]["seed"] == 20261224
    for item in job["items"]:
        by_channel = {e["channel_key"]: e for e in item["exports"]}
        wide = client.get(by_channel["16:9"]["file_url"], headers=AUTH).content
        with Image.open(io.BytesIO(wide)) as img:
            assert img.size == (1920, 1080)
            # 纯色补边：图像缩小后四角应为 paper 色
            corner = img.convert("RGB").getpixel((2, 2))
            assert all(abs(a - b) <= 3 for a, b in zip(corner, (17, 34, 51))), corner
        tall = client.get(by_channel["9:16"]["file_url"], headers=AUTH).content
        with Image.open(io.BytesIO(tall)) as img:
            assert img.size == (1080, 1920)
            assert img.mode == "RGB"
    report = client.get(f"/api/v1/batch-jobs/{job_id}/consistency", headers=AUTH).json()
    assert report["method"] == "rgb_histogram_similarity"
    assert report["sku_count"] == 2
    assert report["image_count"] == 2
    assert report["shared_seed"] == 20261224
    assert report["shared_layout"] is True
    assert report["score"] is not None and 0 <= report["score"] <= 1


def test_batch_multi_style_and_consistency(client, app):
    style1 = _recipe(client, name="晨光风格")
    style2 = _recipe(
        client,
        name="水影风格",
        scene_description="深蓝水面，银白波纹，清冷高级感",
        texts={"headline": "{product_name}", "selling_point": "{selling_point}", "price": "{price} *"},
        overlay={"enabled": True, "ink": "#ffffff", "veil": 0.35},
    )
    r = _create_job(
        client,
        style1["id"],
        [("a.png", _png()), ("b.png", _png((20, 90, 180)))],
        recipe_ids=[style2["id"]],
    )
    assert r.status_code == 201, r.text
    job = r.json()
    assert job["total_items"] == 4  # 2 SKU × 2 风格
    assert [s["key"] for s in job["styles"]] == ["style1", "style2"]
    assert [s["recipe_name"] for s in job["styles"]] == ["晨光风格", "水影风格"]
    assert job["estimated_cost_cny"] > 0 if job["estimated_cost_cny"] else True
    job_id = job["id"]
    app.state.scheduler.drain()
    job = client.get(f"/api/v1/batch-jobs/{job_id}", headers=AUTH).json()
    assert job["status"] == "succeeded", job
    assert job["counts"]["succeeded"] == 4
    style_keys = [it["style_key"] for it in job["items"]]
    assert style_keys == ["style1", "style1", "style2", "style2"] or set(style_keys) == {"style1", "style2"}
    for item in job["items"]:
        assert item["style_key"] in {"style1", "style2"}
        assert item["style_name"] in {"晨光风格", "水影风格"}
        assert len(item["exports"]) == 4
        assert all(f"_{item['style_key']}_" in e["filename"] for e in item["exports"])
    r1 = client.get(f"/api/v1/batch-jobs/{job_id}/consistency", headers=AUTH, params={"style_key": "style1"}).json()
    r2 = client.get(f"/api/v1/batch-jobs/{job_id}/consistency", headers=AUTH, params={"style_key": "style2"}).json()
    assert r1["sku_count"] == 2 and r1["image_count"] == 2 and r1["score"] is not None
    assert r2["sku_count"] == 2 and r2["image_count"] == 2 and r2["score"] is not None
    assert 0 <= r1["score"] <= 1 and 0 <= r2["score"] <= 1
    bad = _recipe(client, name="少渠道", channels=["1:1"])
    r = _create_job(
        client,
        style1["id"],
        [("a.png", _png())],
        recipe_ids=[bad["id"]],
    )
    assert r.status_code == 422
    assert r.json()["error"]["code"] == "RECIPE_CHANNELS_MISMATCH"

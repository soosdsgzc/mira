from __future__ import annotations

import io

from PIL import Image, ImageDraw


def _png(size=(128, 128), color=(200, 120, 80)) -> bytes:
    img = Image.new("RGB", size, (245, 245, 245))
    draw = ImageDraw.Draw(img)
    w, h = size
    draw.rounded_rectangle((w // 4, h // 5, w * 3 // 4, h * 4 // 5), radius=10, fill=color)
    buf = io.BytesIO()
    img.save(buf, format="PNG")
    return buf.getvalue()


def _solid_png(color: tuple[int, int, int], size=(80, 40)) -> bytes:
    buf = io.BytesIO()
    Image.new("RGBA", size, (*color, 255)).save(buf, format="PNG")
    return buf.getvalue()


def test_scene_and_suite_templates(client, auth):
    r = client.get("/api/v1/scene-templates", headers=auth)
    assert r.status_code == 200, r.text
    scenes = r.json()["items"]
    assert len(scenes) >= 8
    assert {"id", "name", "category", "description", "scene_description", "accent"} <= set(scenes[0])

    r = client.get("/api/v1/suite-templates", headers=auth)
    assert r.status_code == 200, r.text
    suites = r.json()["items"]
    assert [s["id"] for s in suites] == ["basic_suite", "white_suite", "promo_suite"]
    for suite in suites:
        assert suite["channels"] == ["1:1", "3:4", "9:16", "16:9"]
        assert len(suite["shots"]) == 3
        assert all({"key", "name", "scene_description"} <= set(shot) for shot in suite["shots"])

    r = client.get("/api/v1/suite-templates/basic_suite", headers=auth)
    assert r.status_code == 200 and r.json()["name"] == "商品基础套图"
    missing = client.get("/api/v1/suite-templates/not-exist", headers=auth)
    assert missing.status_code == 404
    assert missing.json()["error"]["code"] == "SUITE_TEMPLATE_NOT_FOUND"
    assert client.get("/api/v1/scene-templates").status_code == 401


def test_brand_kit_crud_and_logo(client, auth):
    r = client.get("/api/v1/brand-kit", headers=auth)
    assert r.status_code == 200, r.text
    assert r.json()["brand_name"] is None and r.json()["logo_url"] is None

    payload = {
        "brand_name": "LUNE",
        "slogan": "轻透水感",
        "primary_color": "#ff8800",
        "text_color": "#112233",
        "price_prefix": "¥",
        "font_family": "songti",
    }
    r = client.put("/api/v1/brand-kit", headers=auth, json=payload)
    assert r.status_code == 200, r.text
    assert r.json()["brand_name"] == "LUNE"
    assert r.json()["primary_color"] == "#ff8800"
    assert r.json()["font_family"] == "songti"

    bad = client.put("/api/v1/brand-kit", headers=auth, json={**payload, "primary_color": "orange"})
    assert bad.status_code == 422

    r = client.post(
        "/api/v1/brand-kit/logo",
        headers=auth,
        files={"file": ("logo.png", _png((256, 128)), "image/png")},
    )
    assert r.status_code == 200, r.text
    assert r.json()["logo_url"] == "/api/v1/brand-kit/logo"
    logo = client.get("/api/v1/brand-kit/logo", headers=auth)
    assert logo.status_code == 200 and logo.headers["content-type"].startswith("image/png")
    with Image.open(io.BytesIO(logo.content)) as img:
        assert img.size == (256, 128)

    # 更新文字字段不丢 Logo
    r = client.put("/api/v1/brand-kit", headers=auth, json={**payload, "slogan": "新口号"})
    assert r.status_code == 200 and r.json()["logo_url"] == "/api/v1/brand-kit/logo"

    r = client.delete("/api/v1/brand-kit/logo", headers=auth)
    assert r.status_code == 200 and r.json()["logo_url"] is None
    assert client.get("/api/v1/brand-kit/logo", headers=auth).status_code == 404
    assert client.post(
        "/api/v1/brand-kit/logo",
        headers=auth,
        files={"file": ("bad.png", b"not an image", "image/png")},
    ).status_code in {415, 422}


def test_suite_job_with_brand_logo_and_accent(client, app, auth):
    brand = {
        "brand_name": "LUNE",
        "slogan": "轻透水感",
        "primary_color": "#ff8800",
        "text_color": "#ffffff",
        "price_prefix": "¥",
        "font_family": "songti",
    }
    assert client.put("/api/v1/brand-kit", headers=auth, json=brand).status_code == 200
    assert client.post(
        "/api/v1/brand-kit/logo",
        headers=auth,
        files={"file": ("logo.png", _png((120, 60)), "image/png")},
    ).status_code == 200
    multipart = [
        ("name", (None, "基础套图测试")),
        ("suite_id", (None, "basic_suite")),
        ("confirmed", (None, "true")),
        ("files", ("A01.png", _png(), "image/png")),
    ]
    r = client.post("/api/v1/batch-jobs", headers=auth, files=multipart)
    assert r.status_code == 201, r.text
    job = r.json()
    assert job["workflow_id"] == "basic_suite"
    assert job["workflow_name"] == "商品基础套图"
    assert job["total_items"] == 3
    assert [(s["key"], s["recipe_name"]) for s in job["styles"]] == [
        ("hero", "主图"),
        ("scene", "场景图"),
        ("detail", "细节图"),
    ]
    job_id = job["id"]
    app.state.scheduler.drain()
    job = client.get(f"/api/v1/batch-jobs/{job_id}", headers=auth).json()
    assert job["status"] == "succeeded", job
    assert job["counts"]["succeeded"] == 3
    for item in job["items"]:
        assert item["style_key"] in {"hero", "scene", "detail"}
        assert item["style_name"] in {"主图", "场景图", "细节图"}
        assert len(item["exports"]) == 4
        assert all(f"_{item['style_key']}_" in e["filename"] for e in item["exports"])
    hero = next(i for i in job["items"] if i["style_key"] == "hero")
    square = next(e for e in hero["exports"] if e["channel_key"] == "1:1")
    image = client.get(square["file_url"], headers=auth)
    assert image.status_code == 200
    with Image.open(io.BytesIO(image.content)) as img:
        assert img.size == (800, 800)
        # 品牌主色强调条：x≈(0.075 + 0.115/2)*800，y≈0.09*800
        px = img.convert("RGB").getpixel((106, 73))
        assert all(abs(a - b) <= 8 for a, b in zip(px, (255, 136, 0))), px
    report = client.get(f"/api/v1/batch-jobs/{job_id}/consistency", headers=auth).json()
    assert report["image_count"] == 3 and report["shared_layout"] is True

    # 互斥与不存在
    conflict = client.post(
        "/api/v1/batch-jobs",
        headers=auth,
        files=[
            ("name", (None, "冲突")),
            ("suite_id", (None, "basic_suite")),
            ("recipe_ids", (None, "whatever")),
            ("confirmed", (None, "true")),
            ("files", ("A01.png", _png(), "image/png")),
        ],
    )
    assert conflict.status_code == 422
    assert conflict.json()["error"]["code"] == "VALIDATION_ERROR"
    missing = client.post(
        "/api/v1/batch-jobs",
        headers=auth,
        files=[
            ("name", (None, "不存在")),
            ("suite_id", (None, "nope")),
            ("confirmed", (None, "true")),
            ("files", ("A01.png", _png(), "image/png")),
        ],
    )
    assert missing.status_code == 404
    assert missing.json()["error"]["code"] == "SUITE_TEMPLATE_NOT_FOUND"


def test_brand_recipe_job_defaults_and_snapshot(client, app, auth):
    from app.services.batch import _apply_brand_to_style

    brand_snapshot = {"configured": True, "brand_name": "LUNE", "price_prefix": "¥"}
    cfg = _apply_brand_to_style(
        {"texts": {"brand": None, "price": "{price}"}}, brand_snapshot
    )
    assert cfg["texts"]["brand"] == "LUNE" and cfg["texts"]["price"] == "¥{price}"
    kept = _apply_brand_to_style(
        {"texts": {"brand": "MINE", "price": "¥{price}"}}, brand_snapshot
    )
    assert kept["texts"]["brand"] == "MINE" and kept["texts"]["price"] == "¥{price}"
    assert _apply_brand_to_style({"texts": None}, brand_snapshot)["texts"] is None

    brand = {
        "brand_name": "LUNE",
        "slogan": None,
        "primary_color": "#ff8800",
        "text_color": "#ffffff",
        "price_prefix": "¥",
        "font_family": "pingfang",
    }
    assert client.put("/api/v1/brand-kit", headers=auth, json=brand).status_code == 200
    assert client.post(
        "/api/v1/brand-kit/logo",
        headers=auth,
        files={"file": ("logo.png", _solid_png((255, 0, 0)), "image/png")},
    ).status_code == 200
    recipe = {
        "name": "品牌默认文字",
        "scene_description": "浅色背景",
        "mode": "draft",
        "relight_direction": "top-left",
        "relight_intensity": 0.5,
        "upscale_target": "2K",
        "channels": ["1:1"],
        "texts": {
            "brand": None,
            "headline": "{product_name}",
            "selling_point": "{selling_point}",
            "price": "{price}",
        },
        "overlay": {
            "enabled": True,
            "ink": "#ffffff",
            "veil": 0.15,
            "x": 0.075,
            "top": 0.09,
            "price_y": 0.8,
            "brand_size": 3.2,
            "headline_size": 6.4,
            "selling_point_size": 3.6,
            "price_size": 6.4,
        },
        "state": {},
    }
    created = client.post("/api/v1/batch-recipes", headers=auth, json=recipe)
    assert created.status_code == 201, created.text
    rid = created.json()["id"]
    r = client.post(
        "/api/v1/batch-jobs",
        headers=auth,
        files=[
            ("name", (None, "品牌快照")),
            ("recipe_id", (None, rid)),
            ("confirmed", (None, "true")),
            ("files", ("A01.png", _png(), "image/png")),
        ],
    )
    assert r.status_code == 201, r.text
    job_id = r.json()["id"]
    # 任务创建后改品牌并删除 Logo：已提交任务应保持提交时快照（Logo 与主色）
    assert client.put(
        "/api/v1/brand-kit",
        headers=auth,
        json={**brand, "brand_name": "OTHER", "primary_color": "#000000"},
    ).status_code == 200
    assert client.delete("/api/v1/brand-kit/logo", headers=auth).status_code == 200
    app.state.scheduler.drain()
    job = client.get(f"/api/v1/batch-jobs/{job_id}", headers=auth).json()
    assert job["status"] == "succeeded", job
    export = job["items"][0]["exports"][0]
    image = client.get(export["file_url"], headers=auth)
    assert image.status_code == 200
    with Image.open(io.BytesIO(image.content)) as img:
        rgb = img.convert("RGB")
        assert rgb.size == (800, 800)
        accent = rgb.getpixel((106, 73))
        assert all(abs(a - b) <= 8 for a, b in zip(accent, (255, 136, 0))), accent
        top_right = rgb.crop((640, 20, 800, 120))
        reds = [
            px
            for px in top_right.getdata()
            if px[0] > 200 and px[1] < 60 and px[2] < 60
        ]
        assert len(reds) > 100


def test_suite_consistency_per_shot(client, app, auth):
    r = client.post(
        "/api/v1/batch-jobs",
        headers=auth,
        files=[
            ("name", (None, "套图一致性")),
            ("suite_id", (None, "basic_suite")),
            ("confirmed", (None, "true")),
            ("files", ("A01.png", _png(), "image/png")),
            ("files", ("B02.png", _png(color=(30, 90, 180)), "image/png")),
        ],
    )
    assert r.status_code == 201, r.text
    job_id = r.json()["id"]
    app.state.scheduler.drain()
    job = client.get(f"/api/v1/batch-jobs/{job_id}", headers=auth).json()
    assert job["status"] == "succeeded", job
    assert job["total_items"] == 6
    for key in ("hero", "scene", "detail"):
        rep = client.get(
            f"/api/v1/batch-jobs/{job_id}/consistency",
            headers=auth,
            params={"style_key": key},
        ).json()
        assert rep["style_key"] == key
        assert rep["sku_count"] == 2 and rep["image_count"] == 2
        assert rep["score"] is not None and 0 <= rep["score"] <= 1
        assert rep["shared_layout"] is True
    overall = client.get(f"/api/v1/batch-jobs/{job_id}/consistency", headers=auth).json()
    assert overall["sku_count"] == 2 and overall["image_count"] == 6
    bad = client.get(
        f"/api/v1/batch-jobs/{job_id}/consistency",
        headers=auth,
        params={"style_key": "nope"},
    )
    assert bad.status_code == 422 and bad.json()["error"]["code"] == "VALIDATION_ERROR"


def test_brand_kit_persists_across_restart(settings, auth):
    from fastapi.testclient import TestClient
    from app.main import create_app

    app1 = create_app(settings)
    with TestClient(app1) as c:
        assert c.put(
            "/api/v1/brand-kit",
            headers=auth,
            json={
                "brand_name": "持久品牌",
                "slogan": "持久口号",
                "primary_color": "#123456",
                "text_color": "#eeeeee",
                "price_prefix": "￥",
                "font_family": "songti",
            },
        ).status_code == 200
        assert c.post(
            "/api/v1/brand-kit/logo",
            headers=auth,
            files={"file": ("logo.png", _png((80, 40)), "image/png")},
        ).status_code == 200
    app2 = create_app(settings)
    with TestClient(app2) as c:
        kit = c.get("/api/v1/brand-kit", headers=auth).json()
        assert kit["brand_name"] == "持久品牌"
        assert kit["slogan"] == "持久口号"
        assert kit["font_family"] == "songti"
        assert kit["logo_url"] == "/api/v1/brand-kit/logo"
        logo = c.get("/api/v1/brand-kit/logo", headers=auth)
        assert logo.status_code == 200 and logo.content.startswith(b"\x89PNG")

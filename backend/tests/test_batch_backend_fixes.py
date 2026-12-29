from __future__ import annotations

from . import SESSION_VALUE

import io
import sqlite3
from types import SimpleNamespace

from PIL import Image

from app.services import batch as batch_service
from app.services.batch import _job_counts, _overlay_texts, _prepare_items
from app.services.batch_render import render_batch_export


def _recipe(client, **overrides):
    payload = {
        "name": "后端修复配方",
        "scene_description": "极简浅色背景，柔和窗光",
        "mode": "draft",
        "relight_direction": "top-left",
        "relight_intensity": 0.5,
        "upscale_target": "2K",
        "channels": ["1:1"],
        "texts": {
            "brand": "LUNE",
            "headline": "{product_name}",
            "selling_point": "{selling_point}",
            "price": "¥{price}",
        },
        "overlay": {"enabled": True, "ink": "#ffffff", "veil": 0.2},
        "state": {},
    }
    payload.update(overrides)
    r = client.post("/api/v1/batch-recipes", headers={"Authorization": f"Bearer {SESSION_VALUE}"}, json=payload)
    assert r.status_code == 201, r.text
    return r.json()


def _job(client, recipe_id, files, csv_text=None):
    multipart = [
        ("name", (None, "后端修复测试")),
        ("recipe_id", (None, recipe_id)),
        ("confirmed", (None, "true")),
    ]
    for filename, data in files:
        multipart.append(("files", (filename, data, "image/png")))
    if csv_text is not None:
        multipart.append(("csv_file", ("products.csv", csv_text.encode("utf-8-sig"), "text/csv")))
    return client.post("/api/v1/batch-jobs", headers={"Authorization": f"Bearer {SESSION_VALUE}"}, files=multipart)


def test_sku_with_dot_exports_without_crash(client, app, png_bytes):
    recipe = _recipe(client)
    r = _job(
        client,
        recipe["id"],
        [("a.png", png_bytes()), ("b.png", png_bytes((20, 90, 180)))],
        csv_text=(
            "sku_id,filename,product_name,selling_point,price\n"
            "SKU.01,a.png,晨露精华,轻润,299\n"
            "V1.5,b.png,水影保湿,清透,359\n"
        ),
    )
    assert r.status_code == 201, r.text
    job_id = r.json()["id"]
    app.state.scheduler.drain()
    job = client.get(f"/api/v1/batch-jobs/{job_id}", headers={"Authorization": f"Bearer {SESSION_VALUE}"}).json()
    assert job["status"] == "succeeded", job
    names = sorted(e["filename"] for item in job["items"] for e in item["exports"])
    assert names == ["SKU_01_1x1_800x800.png", "V1_5_1x1_800x800.png"]
    for item in job["items"]:
        assert item["status"] == "succeeded"
        assert len(item["exports"]) == 1
        assert client.get(item["exports"][0]["file_url"], headers={"Authorization": f"Bearer {SESSION_VALUE}"}).status_code == 200


def test_export_exception_marks_failed_and_does_not_block_other_items(client, app, png_bytes, monkeypatch):
    recipe = _recipe(client)
    real = batch_service.render_batch_export
    calls = {"n": 0}

    def flaky(*args, **kwargs):
        calls["n"] += 1
        if calls["n"] == 1:
            raise RuntimeError("boom")
        return real(*args, **kwargs)

    monkeypatch.setattr(batch_service, "render_batch_export", flaky)
    r = _job(
        client,
        recipe["id"],
        [("a.png", png_bytes()), ("b.png", png_bytes((20, 90, 180)))],
        csv_text="sku_id,filename,product_name\nA1,a.png,晨露\nB2,b.png,水影\n",
    )
    assert r.status_code == 201, r.text
    job_id = r.json()["id"]
    app.state.scheduler.drain()
    job = client.get(f"/api/v1/batch-jobs/{job_id}", headers={"Authorization": f"Bearer {SESSION_VALUE}"}).json()
    assert job["status"] == "partially_succeeded", job
    by_sku = {item["sku_id"]: item for item in job["items"]}
    assert by_sku["A1"]["status"] == "failed"
    assert by_sku["A1"]["error_code"] == "EXPORT_FAILED"
    assert by_sku["A1"]["exports"] == []
    assert by_sku["B2"]["status"] == "succeeded"
    assert len(by_sku["B2"]["exports"]) == 1
    assert job["counts"]["failed"] == 1 and job["counts"]["succeeded"] == 1
    assert all(item["status"] != "export_pending" for item in job["items"])


def test_filename_with_spaces_and_brackets_matches_csv(client, app, png_bytes):
    recipe = _recipe(client)
    r = _job(
        client,
        recipe["id"],
        [("商品 (1).png", png_bytes())],
        csv_text="sku_id,filename,product_name\nA1,商品 (1).png,晨露精华\n",
    )
    assert r.status_code == 201, r.text
    job_id = r.json()["id"]
    app.state.scheduler.drain()
    job = client.get(f"/api/v1/batch-jobs/{job_id}", headers={"Authorization": f"Bearer {SESSION_VALUE}"}).json()
    assert job["status"] == "succeeded", job
    assert job["items"][0]["sku_id"] == "A1"
    assert len(job["items"][0]["exports"]) == 1


def test_brand_slogan_compliance_blocks_export(client, app, png_bytes, auth):
    kit = {
        "brand_name": "LUNE",
        "slogan": "全网最低",
        "primary_color": "#a8cff4",
        "text_color": "#ffffff",
        "price_prefix": "",
        "font_family": "pingfang",
    }
    assert client.put("/api/v1/brand-kit", headers=auth, json=kit).status_code == 200
    recipe = _recipe(client)
    r = _job(
        client,
        recipe["id"],
        [("a.png", png_bytes())],
        csv_text="sku_id,filename,product_name\nA1,a.png,晨露精华\n",
    )
    assert r.status_code == 201, r.text
    job_id = r.json()["id"]
    app.state.scheduler.drain()
    job = client.get(f"/api/v1/batch-jobs/{job_id}", headers=auth).json()
    item = job["items"][0]
    assert item["status"] == "failed"
    assert item["error_code"] == "COMPLIANCE_BLOCKED"
    assert item["exports"] == []


def test_consistency_falls_back_to_first_configured_channel(client, app, png_bytes, auth):
    recipe = _recipe(client, channels=["3:4"])
    r = _job(
        client,
        recipe["id"],
        [("a.png", png_bytes()), ("b.png", png_bytes((20, 90, 180)))],
        csv_text="sku_id,filename,product_name\nA1,a.png,晨露\nB2,b.png,水影\n",
    )
    assert r.status_code == 201, r.text
    job_id = r.json()["id"]
    app.state.scheduler.drain()
    report = client.get(f"/api/v1/batch-jobs/{job_id}/consistency", headers=auth).json()
    assert report["channel_key"] == "3:4"
    assert report["image_count"] == 2
    assert report["score"] is not None and 0 <= report["score"] <= 1
    assert "3:4" in report["note"]


def test_overlay_disabled_draws_no_logo_accent_or_slogan(tmp_path):
    src = tmp_path / "src.png"
    Image.new("RGB", (400, 400), (128, 128, 128)).save(src)
    logo = tmp_path / "logo.png"
    Image.new("RGBA", (80, 40), (255, 0, 0, 255)).save(logo)
    dest = tmp_path / "out.png"
    render_batch_export(
        src,
        dest,
        800,
        800,
        brand="LUNE",
        headline="晨露精华",
        selling_point="轻润",
        price="¥299",
        overlay={"enabled": False, "ink": "#ffffff", "veil": 0.2},
        logo=logo,
        accent="#ff8800",
        font_family="pingfang",
        slogan="轻透水感",
    )
    with Image.open(dest) as img:
        colors = img.convert("RGB").getcolors(maxcolors=1000000)
        assert colors is not None
        assert len(colors) == 1
        assert colors[0][1] == (128, 128, 128)
    # 开启叠加时 Logo/口号/主色条仍生效
    dest_on = tmp_path / "out_on.png"
    render_batch_export(
        src,
        dest_on,
        800,
        800,
        brand="LUNE",
        headline="晨露精华",
        selling_point="轻润",
        price="¥299",
        overlay={"enabled": True, "ink": "#ffffff", "veil": 0.0},
        logo=logo,
        accent="#ff8800",
        font_family="pingfang",
        slogan="轻透水感",
    )
    with Image.open(dest_on) as img:
        colors = img.convert("RGB").getcolors(maxcolors=1000000)
        assert colors is not None and len(colors) > 1


def test_export_pending_counts_as_running():
    items = [
        SimpleNamespace(status="export_pending"),
        SimpleNamespace(status="running"),
        SimpleNamespace(status="queued"),
        SimpleNamespace(status="succeeded"),
    ]
    counts = _job_counts(items)
    assert counts.total == 4
    assert counts.running == 2
    assert counts.queued == 1
    assert counts.succeeded == 1


def test_auto_filename_product_name_not_rendered(png_bytes):
    stem = "b77b7e45-2c10-4c0a-ba2d-751b718e0703"
    item = SimpleNamespace(
        sku_id=stem,
        product_name=stem,
        selling_point="",
        price="",
        original_filename=f"{stem}.png",
    )
    cfg = {"texts": {"headline": "{product_name}", "selling_point": "{selling_point}", "price": "{price}"}}
    assert "headline" not in _overlay_texts(cfg, item)
    # CSV 填写真实商品名后正常渲染
    item.product_name = "晨露精华液"
    assert _overlay_texts(cfg, item)["headline"] == "晨露精华液"
    # 显式 {sku_id} 仍允许用户主动把 SKU 编号写上图
    item.product_name = stem
    assert _overlay_texts({"texts": {"headline": "{sku_id}"}}, item)["headline"] == stem

    a = png_bytes()
    b = png_bytes((20, 90, 180))
    entries = _prepare_items([("主图.png", a), ("主图.png", b)], None)
    assert [row["sku_id"] for row, _name, _data in entries] == ["主图", "主图_2"]
    assert all(row["product_name"] == "主图" for row, _name, _data in entries)


def test_retry_failed_recovers_prepare_failure_after_task_succeeded(client, app, png_bytes, auth, settings):
    recipe = _recipe(client)
    r = _job(
        client,
        recipe["id"],
        [("a.png", png_bytes())],
        csv_text="sku_id,filename,product_name\nA1,a.png,晨露\n",
    )
    assert r.status_code == 201, r.text
    job_id = r.json()["id"]
    app.state.scheduler.drain()
    # 模拟历史竞态：任务实际成功，但批量项被误标为 BATCH_PREPARE_FAILED
    con = sqlite3.connect(settings.db_path)
    try:
        con.execute(
            "update batch_items set status='failed', error_code='BATCH_PREPARE_FAILED', "
            "error_message='批量项创建失败', exports='[]', version_id=NULL where job_id=?",
            (job_id,),
        )
        con.execute(
            "update batch_jobs set status='failed', finished_at='2026-12-24T02:32:50Z' where id=?",
            (job_id,),
        )
        con.commit()
    finally:
        con.close()
    retried = client.post(f"/api/v1/batch-jobs/{job_id}/retry-failed", headers=auth)
    assert retried.status_code == 200, retried.text
    job = client.get(f"/api/v1/batch-jobs/{job_id}", headers=auth).json()
    assert job["status"] == "succeeded", job
    assert job["items"][0]["status"] == "succeeded"
    assert len(job["items"][0]["exports"]) == 1

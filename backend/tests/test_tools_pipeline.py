from __future__ import annotations

import io

from PIL import Image


def test_full_pipeline_mock_with_four_exports(client, app, auth, project, asset, submit_task):
    task = submit_task(
        project["id"],
        "pipeline",
        {
            "asset_id": asset["id"],
            "mode": "draft",
            "export": {
                "confirmed": True,
                "channels": ["1:1", "3:4", "9:16", "16:9"],
                "overwrite": False,
            },
        },
        priority="P1",
    )
    assert task["status"] == "succeeded", task
    assert task["progress"] == 1.0
    assert len(task["steps"]) == 10
    assert all(step["status"] == "succeeded" for step in task["steps"])

    # 版本链：draft → relight → upscale，均标注 mock
    versions = client.get(f"/api/v1/projects/{project['id']}/versions", headers=auth).json()["items"]
    kinds = {v["kind"] for v in versions}
    assert kinds == {"draft", "relight", "upscale"}
    for version in versions:
        assert version["meta"]["adapter"] == "mock"
        assert version["meta"]["mock"] is True
        r = client.get(version["file_url"], headers=auth)
        assert r.status_code == 200
        img = Image.open(io.BytesIO(r.content))
        assert img.format == "PNG"

    # Protected Mask 商品图层锁定
    layers = client.get(f"/api/v1/projects/{project['id']}/layers", headers=auth).json()["items"]
    product_layers = [x for x in layers if x["layer_type"] == "product"]
    assert len(product_layers) == 1
    assert product_layers[0]["locked"] is True
    assert product_layers[0]["has_mask"] is True
    mask_resp = client.get(product_layers[0]["mask_url"], headers=auth)
    assert mask_resp.status_code == 200
    assert Image.open(io.BytesIO(mask_resp.content)).format == "PNG"

    # 四渠道导出，尺寸/命名/PNG/sRGB 校验
    exports = client.get(f"/api/v1/projects/{project['id']}/exports", headers=auth).json()["items"]
    assert len(exports) == 4
    by_channel = {e["channel_key"]: e for e in exports}
    expected = {
        "1:1": (800, 800, "SKU01_1x1_800x800.png"),
        "3:4": (1080, 1440, "SKU01_3x4_1080x1440.png"),
        "9:16": (1080, 1920, "SKU01_9x16_1080x1920.png"),
        "16:9": (1920, 1080, "SKU01_16x9_1920x1080.png"),
    }
    for key, (w, h, filename) in expected.items():
        item = by_channel[key]
        assert (item["width"], item["height"], item["filename"]) == (w, h, filename)
        r = client.get(item["file_url"], headers=auth)
        assert r.status_code == 200
        img = Image.open(io.BytesIO(r.content))
        assert img.format == "PNG"
        assert img.size == (w, h)
        assert img.mode == "RGB"
        assert img.info.get("icc_profile")

    audit = client.get(f"/api/v1/projects/{project['id']}/audit", headers=auth).json()["items"]
    event_types = {x["event_type"] for x in audit}
    assert {"project_created", "asset_imported", "task_created", "tool_call", "model_call", "version_created", "export_completed"} <= event_types
    assert any(x["tool_name"] == "export_image" and x["decision"] == "ask" for x in audit) is False


def test_pipeline_without_export_and_single_tool_chain(client, app, auth, project, asset, submit_task):
    task = submit_task(project["id"], "pipeline", {"asset_id": asset["id"], "mode": "draft"})
    assert task["status"] == "succeeded"
    assert len(task["steps"]) == 6

    # 单工具：analyze
    analyze = submit_task(project["id"], "analyze_product_image", {"asset_id": asset["id"]})
    assert analyze["status"] == "succeeded"
    out = analyze["steps"][0]["output"]
    assert out["adapter"] == "mock"
    assert 0 <= out["confidence"] <= 1
    assert out["prompt_zh"] and out["prompt_en"]
    assert out["category"]

    # 单工具：mask（独立任务再建一个受保护图层）
    mask = submit_task(project["id"], "extract_product_mask", {"asset_id": asset["id"]})
    assert mask["status"] == "succeeded"
    mask_out = mask["steps"][0]["output"]
    assert mask_out["layer_id"]
    assert 0 < mask_out["coverage"] <= 1

    # 单工具：generate → relight → upscale
    gen = submit_task(
        project["id"],
        "generate_product_image",
        {"asset_id": asset["id"], "prompt": "精简背景", "mode": "draft", "seed": 7},
    )
    assert gen["status"] == "succeeded"
    gen_out = gen["steps"][0]["output"]
    assert gen_out["kind"] == "draft"
    assert gen_out["width"] == 512
    assert gen_out["meta"]["seed"] == 7
    vid = gen_out["version_id"]

    relight = submit_task(
        project["id"],
        "relight_image",
        {"version_id": vid, "light_direction": "right", "intensity": 0.8},
    )
    assert relight["status"] == "succeeded"
    relight_out = relight["steps"][0]["output"]
    assert relight_out["kind"] == "relight"
    assert relight_out["parent_version_id"] == vid
    vid2 = relight_out["version_id"]

    upscale = submit_task(
        project["id"],
        "upscale_image",
        {"version_id": vid2, "target": "2K"},
    )
    assert upscale["status"] == "succeeded"
    up_out = upscale["steps"][0]["output"]
    assert up_out["kind"] == "upscale"
    assert up_out["width"] == 1024  # 测试配置把 2K 长边调成 1024
    assert up_out["parent_version_id"] == vid2


def test_point_cloud_analyze_scene_description_used(client, app, auth, project, asset, submit_task):
    task = submit_task(
        project["id"],
        "analyze_product_image",
        {"asset_id": asset["id"], "scene_description": "户外草地"},
    )
    assert task["status"] == "succeeded"
    out = task["steps"][0]["output"]
    assert "户外草地" in out["prompt_zh"]

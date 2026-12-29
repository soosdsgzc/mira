from __future__ import annotations

import io

from PIL import Image


def _version_from_pipeline(task: dict) -> str:
    for step in task["steps"]:
        if step["tool_name"] == "upscale_image" and step["status"] == "succeeded":
            return step["output"]["version_id"]
    raise AssertionError("pipeline 未产生 upscale 版本")


def test_compliance_check_endpoint_and_block_pipeline(
    client, app, auth, project, asset, submit_task
):
    r = client.post(
        f"/api/v1/projects/{project['id']}/compliance/check",
        headers=auth,
        json={"texts": ["全网最低 限时优惠"]},
    )
    assert r.status_code == 200
    body = r.json()
    assert body["passed"] is False
    assert body["blocked"] is True
    assert body["wordlist_version"].startswith("v")
    assert any(hit["term"] == "全网最低" for hit in body["hits"])
    assert all(hit["suggestion"] for hit in body["hits"])

    r = client.post(
        f"/api/v1/projects/{project['id']}/compliance/check",
        headers=auth,
        json={"texts": ["秋季保湿精华液，温和滋润"]},
    )
    assert r.status_code == 200
    assert r.json()["passed"] is True
    assert r.json()["hits"] == []

    # 画布文案图层命中 → pipeline 强制拦截导出
    layer = client.post(
        f"/api/v1/projects/{project['id']}/layers",
        headers=auth,
        json={"name": "促销角标", "layer_type": "text", "text_content": "全网最低价"},
    ).json()
    task = submit_task(
        project["id"],
        "pipeline",
        {
            "asset_id": asset["id"],
            "export": {"confirmed": True, "channels": ["1:1"], "overwrite": False},
        },
    )
    assert task["status"] == "failed"
    assert task["error_code"] == "COMPLIANCE_BLOCKED"
    check_step = next(s for s in task["steps"] if s["tool_name"] == "check_compliance")
    assert check_step["status"] == "succeeded"
    assert check_step["output"]["passed"] is False
    export_steps = [s for s in task["steps"] if s["tool_name"] == "export_image"]
    assert all(s["status"] == "skipped" for s in export_steps)
    assert client.get(f"/api/v1/projects/{project['id']}/exports", headers=auth).json()["items"] == []

    # 独立导出即使 confirmed=true 也被强制拦截
    version_id = _version_from_pipeline(task)
    r = client.post(
        f"/api/v1/projects/{project['id']}/exports",
        headers=auth,
        json={"version_id": version_id, "channel_key": "1:1", "confirmed": True},
    )
    assert r.status_code == 422
    assert r.json()["error"]["code"] == "COMPLIANCE_BLOCKED"
    assert "全网最低" in r.json()["error"]["message"]
    assert client.get(f"/api/v1/projects/{project['id']}/exports", headers=auth).json()["items"] == []

    checks = client.get(
        f"/api/v1/projects/{project['id']}/compliance/checks", headers=auth
    ).json()["items"]
    assert len(checks) >= 3
    assert all(c["wordlist_version"].startswith("v") for c in checks)

    audit = client.get(f"/api/v1/projects/{project['id']}/audit", headers=auth).json()["items"]
    assert any(x["event_type"] == "export_blocked" and x["decision"] == "deny" for x in audit)
    assert any(x["event_type"] == "compliance_hit" and x["decision"] == "blocked" for x in audit)
    assert layer["id"]


def test_export_requires_confirmation_and_handles_overwrite(
    client, app, auth, project, asset, submit_task
):
    task = submit_task(project["id"], "pipeline", {"asset_id": asset["id"]})
    assert task["status"] == "succeeded"
    version_id = _version_from_pipeline(task)

    # 未确认 → 409，不产生文件
    r = client.post(
        f"/api/v1/projects/{project['id']}/exports",
        headers=auth,
        json={"version_id": version_id, "channel_key": "1:1"},
    )
    assert r.status_code == 409
    assert r.json()["error"]["code"] == "CONFIRMATION_REQUIRED"
    assert client.get(f"/api/v1/projects/{project['id']}/exports", headers=auth).json()["items"] == []

    # 确认导出：默认命名 {SKU}_{渠道}_{尺寸}.png
    r = client.post(
        f"/api/v1/projects/{project['id']}/exports",
        headers=auth,
        json={"version_id": version_id, "channel_key": "1:1", "confirmed": True},
    )
    assert r.status_code == 201
    exp = r.json()
    assert exp["filename"] == "SKU01_1x1_800x800.png"
    assert (exp["width"], exp["height"]) == (800, 800)
    assert exp["overwritten"] is False
    file_r = client.get(exp["file_url"], headers=auth)
    assert file_r.status_code == 200
    img = Image.open(io.BytesIO(file_r.content))
    assert img.format == "PNG" and img.size == (800, 800) and img.mode == "RGB"
    assert img.info.get("icc_profile")

    # 覆盖不确认 → 409
    r = client.post(
        f"/api/v1/projects/{project['id']}/exports",
        headers=auth,
        json={"version_id": version_id, "channel_key": "1:1", "confirmed": True},
    )
    assert r.status_code == 409
    assert r.json()["error"]["code"] == "OVERWRITE_CONFIRMATION_REQUIRED"

    # 覆盖确认 → 成功且 overwritten=true
    r = client.post(
        f"/api/v1/projects/{project['id']}/exports",
        headers=auth,
        json={
            "version_id": version_id,
            "channel_key": "1:1",
            "filename": "custom_name.png",
            "confirmed": True,
            "confirm_overwrite": True,
        },
    )
    assert r.status_code == 201
    assert r.json()["filename"] == "custom_name.png"
    assert r.json()["overwritten"] is False  # 新文件名尚未存在

    r = client.post(
        f"/api/v1/projects/{project['id']}/exports",
        headers=auth,
        json={
            "version_id": version_id,
            "channel_key": "1:1",
            "filename": "custom_name.png",
            "confirmed": True,
            "confirm_overwrite": True,
        },
    )
    assert r.status_code == 201
    assert r.json()["overwritten"] is True

    # 非法文件名/渠道/版本
    r = client.post(
        f"/api/v1/projects/{project['id']}/exports",
        headers=auth,
        json={
            "version_id": version_id,
            "channel_key": "1:1",
            "filename": "../evil.png",
            "confirmed": True,
        },
    )
    assert r.status_code == 400
    assert r.json()["error"]["code"] == "PATH_NOT_ALLOWED"

    r = client.post(
        f"/api/v1/projects/{project['id']}/exports",
        headers=auth,
        json={
            "version_id": version_id,
            "channel_key": "1:1",
            "filename": "bad.jpg",
            "confirmed": True,
        },
    )
    assert r.status_code == 400
    assert r.json()["error"]["code"] == "INVALID_FILENAME"

    r = client.post(
        f"/api/v1/projects/{project['id']}/exports",
        headers=auth,
        json={"version_id": version_id, "channel_key": "2:1", "confirmed": True},
    )
    assert r.status_code == 422
    assert r.json()["error"]["code"] == "UNSUPPORTED_CHANNEL"

    r = client.post(
        f"/api/v1/projects/{project['id']}/exports",
        headers=auth,
        json={"version_id": "missing", "channel_key": "1:1", "confirmed": True},
    )
    assert r.status_code == 404
    assert r.json()["error"]["code"] == "VERSION_NOT_FOUND"

    audit = client.get(f"/api/v1/projects/{project['id']}/audit", headers=auth).json()["items"]
    assert any(
        x["event_type"] == "permission_decision"
        and x["tool_name"] == "export_image"
        and x["decision"] == "ask"
        for x in audit
    )
    assert any(x["event_type"] == "export_completed" for x in audit)


def test_pipeline_export_requires_confirmation(client, auth, project, asset):
    r = client.post(
        f"/api/v1/projects/{project['id']}/tasks",
        headers=auth,
        json={
            "type": "pipeline",
            "priority": "P1",
            "payload": {
                "asset_id": asset["id"],
                "export": {"confirmed": False, "channels": ["1:1"]},
            },
        },
    )
    assert r.status_code == 409
    assert r.json()["error"]["code"] == "CONFIRMATION_REQUIRED"

    r = client.post(
        f"/api/v1/projects/{project['id']}/tasks",
        headers=auth,
        json={
            "type": "pipeline",
            "priority": "P1",
            "payload": {
                "asset_id": asset["id"],
                "export": {"confirmed": True, "channels": ["9:99"]},
            },
        },
    )
    assert r.status_code == 422
    assert r.json()["error"]["code"] == "UNSUPPORTED_CHANNEL"

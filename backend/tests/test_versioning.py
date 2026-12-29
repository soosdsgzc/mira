from __future__ import annotations

import io

from PIL import Image


def _pipeline_versions(client, auth, project_id, asset_id, submit_task) -> list[dict]:
    task = submit_task(project_id, "pipeline", {"asset_id": asset_id, "mode": "draft"})
    assert task["status"] == "succeeded", task
    return client.get(f"/api/v1/projects/{project_id}/versions", headers=auth).json()["items"]


def test_current_version_updates_and_activate_rollback(
    client, auth, project, asset, submit_task
):
    versions = _pipeline_versions(client, auth, project["id"], asset["id"], submit_task)
    by_kind = {v["kind"]: v for v in versions}
    upscale = by_kind["upscale"]
    draft = by_kind["draft"]

    p = client.get(f"/api/v1/projects/{project['id']}", headers=auth).json()
    assert p["current_version_id"] == upscale["id"]
    current_flags = {v["id"]: v["is_current"] for v in versions}
    assert current_flags[upscale["id"]] is True
    assert all(v is False for vid, v in current_flags.items() if vid != upscale["id"])

    detail = client.get(
        f"/api/v1/projects/{project['id']}/versions/{draft['id']}", headers=auth
    )
    assert detail.status_code == 200
    assert detail.json()["is_current"] is False

    activated = client.post(
        f"/api/v1/projects/{project['id']}/versions/{draft['id']}/activate",
        headers=auth,
    )
    assert activated.status_code == 200
    assert activated.json()["id"] == draft["id"]
    assert activated.json()["is_current"] is True

    p2 = client.get(f"/api/v1/projects/{project['id']}", headers=auth).json()
    assert p2["current_version_id"] == draft["id"]
    versions2 = client.get(f"/api/v1/projects/{project['id']}/versions", headers=auth).json()["items"]
    assert next(v for v in versions2 if v["id"] == draft["id"])["is_current"] is True

    audit = client.get(f"/api/v1/projects/{project['id']}/audit", headers=auth).json()["items"]
    assert any(x["event_type"] == "version_activated" for x in audit)

    # 导出不传 version_id 时使用当前版本（已回滚到 draft）
    r = client.post(
        f"/api/v1/projects/{project['id']}/exports",
        headers=auth,
        json={"channel_key": "1:1", "confirmed": True},
    )
    assert r.status_code == 201
    assert r.json()["version_id"] == draft["id"]
    img = Image.open(io.BytesIO(client.get(r.json()["file_url"], headers=auth).content))
    assert img.size == (800, 800)


def test_compare_versions_returns_metadata_diff(client, auth, project, asset, submit_task):
    versions = _pipeline_versions(client, auth, project["id"], asset["id"], submit_task)
    by_kind = {v["kind"]: v for v in versions}
    r = client.get(
        f"/api/v1/projects/{project['id']}/versions/compare",
        headers=auth,
        params={"base_version_id": by_kind["draft"]["id"], "target_version_id": by_kind["upscale"]["id"]},
    )
    assert r.status_code == 200
    body = r.json()
    assert body["base"]["id"] == by_kind["draft"]["id"]
    assert body["target"]["id"] == by_kind["upscale"]["id"]
    diff = body["metadata_diff"]
    assert diff["kind"] == {"base": "draft", "target": "upscale"}
    assert diff["width"] == {"base": 512, "target": 1024}
    assert "meta" in diff

    # 不存在版本 / 跨项目校验
    r = client.get(
        f"/api/v1/projects/{project['id']}/versions/compare",
        headers=auth,
        params={"base_version_id": "nope", "target_version_id": by_kind["draft"]["id"]},
    )
    assert r.status_code == 404
    assert r.json()["error"]["code"] == "VERSION_NOT_FOUND"

    r = client.get(f"/api/v1/projects/{project['id']}/versions/nope", headers=auth)
    assert r.status_code == 404
    r = client.post(f"/api/v1/projects/{project['id']}/versions/nope/activate", headers=auth)
    assert r.status_code == 404


def test_export_without_version_when_project_has_no_version(client, auth, project):
    r = client.post(
        f"/api/v1/projects/{project['id']}/exports",
        headers=auth,
        json={"channel_key": "1:1", "confirmed": True},
    )
    assert r.status_code == 422
    assert r.json()["error"]["code"] == "VALIDATION_ERROR"

from __future__ import annotations

from . import HIDDEN_VALUE, REDACTION_VALUE, SESSION_VALUE

import json
import pathlib

import pytest

from app.core.errors import AppError
from app.core.paths import (
    ProjectSandbox,
    sanitize_upload_filename,
    validate_export_filename,
)
from app.services.audit import sanitize_meta
from app.services.tools import ToolContext, execute_tool


def test_path_sandbox_blocks_traversal_and_symlink_escape(tmp_path):
    root = tmp_path / "project"
    (root / "outputs").mkdir(parents=True)
    outside = tmp_path / "outside.txt"
    outside.write_text("secret", encoding="utf-8")
    link = root / "link.png"
    link.symlink_to(outside)
    sb = ProjectSandbox(root)
    assert sb.resolve_rel("outputs/a.png") == (root / "outputs" / "a.png").resolve()

    for bad in ("../outside.txt", "/etc/passwd", "outputs/../../outside.txt", "link.png"):
        with pytest.raises(AppError) as exc:
            sb.resolve_rel(bad)
        assert exc.value.code == "PATH_NOT_ALLOWED"


def test_filename_sanitizers():
    safe = sanitize_upload_filename("../../evil\x00name.png")
    assert "/" not in safe and "\\" not in safe and "\x00" not in safe and ".." not in safe
    assert sanitize_upload_filename("", default="image") == "image"

    assert validate_export_filename("", "SKU01_1x1_800x800") == "SKU01_1x1_800x800.png"
    assert validate_export_filename("a.png", "x") == "a.png"
    for bad in ("../a.png", "a/b.png", "a\\b.png", "x.jpg", "..png"):
        with pytest.raises(AppError):
            validate_export_filename(bad, "x")


def test_unknown_tool_and_ask_permission_are_denied_and_audited(client, app, auth, project):
    ctx = ToolContext(
        settings=app.state.settings, db=app.state.db, adapter=app.state.adapter
    )
    with pytest.raises(AppError) as exc:
        execute_tool(
            ctx,
            task_id="task-x",
            step_id="step-x",
            project_id=project["id"],
            tool_name="delete_everything",
            input_data={},
            task_payload={},
        )
    assert exc.value.code == "PERMISSION_DENIED"

    with pytest.raises(AppError) as exc:
        execute_tool(
            ctx,
            task_id="task-y",
            step_id="step-y",
            project_id=project["id"],
            tool_name="export_image",
            input_data={"version_id": "v", "channel_key": "1:1"},
            task_payload={},
        )
    assert exc.value.code == "CONFIRMATION_REQUIRED"

    audit = client.get(f"/api/v1/projects/{project['id']}/audit", headers=auth).json()["items"]
    decisions = {(x["event_type"], x["decision"], x["tool_name"]) for x in audit}
    assert ("permission_decision", "deny", "delete_everything") in decisions
    assert ("permission_decision", "ask", "export_image") in decisions


def test_audit_meta_redaction_and_no_raw_text(client, auth, project):
    meta = sanitize_meta(
        {
            "api_key": REDACTION_VALUE,
            "nested": {"password": HIDDEN_VALUE, "token": "x"},
            "long_text": "a" * 500,
            "count": 3,
        }
    )
    assert "api_key" not in meta
    assert "token" not in meta["nested"]
    assert "password" not in meta["nested"]
    assert isinstance(meta["long_text"], dict)
    assert meta["long_text"]["len"] == 500
    assert meta["count"] == 3

    marker = "SECRET_PHRASE_不写入审计"
    layer = client.post(
        f"/api/v1/projects/{project['id']}/layers",
        headers=auth,
        json={"name": "文案", "layer_type": "text", "text_content": marker},
    ).json()
    assert layer["text_content"] == marker
    r = client.post(
        f"/api/v1/projects/{project['id']}/compliance/check",
        headers=auth,
        json={"texts": []},
    )
    assert r.status_code == 200 and r.json()["passed"] is True
    audit_body = client.get(f"/api/v1/projects/{project['id']}/audit", headers=auth).text
    assert marker not in audit_body
    assert SESSION_VALUE not in audit_body
    assert REDACTION_VALUE not in audit_body
    assert "Traceback" not in audit_body

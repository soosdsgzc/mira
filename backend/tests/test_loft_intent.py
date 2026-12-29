"""Loft layout instructions: local parsing, guarded quote/order flow and no replay.

Every test is offline. Paid calls are simulated by a guarded adapter that
asserts the exact text-only request and never reaches the network.
"""

from __future__ import annotations

from . import ADAPTER_VALUE, SESSION_VALUE

import dataclasses
import hashlib
import json
import subprocess
import sys
from pathlib import Path

import pytest
from fastapi.testclient import TestClient
from pydantic import ValidationError

from app.core.config import Settings
from app.core.errors import AppError
from app.core.timeutil import new_id
from app.main import create_app
from app.services.events import instructions as event_instructions
from app.services.launch import intent
from app.services.loft import instructions
from app.services.series import instructions as series_instructions
from app.services.usage import current_usage
from app.services.workdesk import Workdesk

BASE = "/api/v1/studio-batch/loft/intent"
TEXT = "光从左上打来，方图居中，上方留白，商品按高瓶摆放。"
FIXED = "cbe2c80f75dfc9664f73c8fca11dc93de04852558e87581098dd981d6d2f25cd"
EXPECTED = dict(light="left", align="center", head=True, format="sq", shape="tall")
REPLY = '{"light":"left","align":"center","head":true,"format":"sq","shape":"tall"}'


@pytest.fixture(autouse=True)
def block_real_network(monkeypatch):
    """Never let a misconfigured test reach the provider over the network."""
    import app.services.cloud_api_adapter as adapter_module

    class Blocked:
        def __init__(self, *args, **kwargs):
            raise AssertionError("测试不允许真实网络调用")

    monkeypatch.setattr(adapter_module.httpx, "Client", Blocked)


@pytest.fixture
def api(settings, auth):
    with TestClient(create_app(settings)) as client:
        client.headers.update(auth)
        yield client


def ok(res):
    assert res.status_code == 200, res.text[:300]
    return res.json()


@pytest.fixture
def paid_settings(tmp_path):
    return Settings(
        data_dir=tmp_path / "paid-data",
        auth_token=SESSION_VALUE,
        scheduler_enabled=False,
        model_mode="api",
        api_provider="openai_compatible",
        api_base_url="https://api.deepseek.com",
        api_key=ADAPTER_VALUE,
        api_vlm_model="deepseek-flash",
        api_vlm_path="/chat/completions",
        monthly_budget_cny=0.10,
    )


@pytest.fixture
def paid(paid_settings):
    app = create_app(paid_settings)
    with TestClient(app) as client:
        client.headers.update({"Authorization": f"Bearer {SESSION_VALUE}"})
        yield client, app


def install_adapter(monkeypatch, *, reply=REPLY, fail=False):
    calls = []

    class GuardedAdapter(intent.CloudApiModelAdapter):
        def _request_json(
            self, method, *, base_url, path, api_key, json_body=None, files=None, data=None
        ):
            calls.append(
                dict(
                    method=method,
                    base_url=base_url,
                    path=path,
                    api_key=api_key,
                    json_body=json_body,
                    files=files,
                    data=data,
                )
            )
            if fail:
                return {"choices": [{"message": {"content": "{}"}}], "usage": {}}
            return {
                "choices": [{"message": {"content": reply}}],
                "usage": {"prompt_tokens": 183, "completion_tokens": 16},
            }

    monkeypatch.setattr(intent, "CloudApiModelAdapter", GuardedAdapter)
    return calls


@pytest.mark.parametrize(
    ("text", "expected"),
    [
        (
            "光从左上，方图居中",
            dict(light="left", align="center", head=False, format="sq", shape=None),
        ),
        (
            "竖版靠右，上方留白，礼盒",
            dict(light=None, align="right", head=True, format="pt", shape="box"),
        ),
        (
            "不要右光，光从左来，矮罐放中间",
            dict(light="left", align="center", head=False, format=None, shape="jar"),
        ),
        (
            "别用竖版，不加留白，光从右上方",
            dict(light="right", align=None, head=False, format=None, shape=None),
        ),
        (
            "高瓶放左边，不要方图",
            dict(light=None, align="left", head=False, format=None, shape="tall"),
        ),
        (
            "上方留白不要，礼盒居中",
            dict(light=None, align="center", head=False, format=None, shape="box"),
        ),
        (
            "高瓶、矮罐和礼盒都要",
            dict(light=None, align=None, head=False, format=None, shape=None),
        ),
        (
            "方图或竖版都行",
            dict(light=None, align=None, head=False, format=None, shape=None),
        ),
        (
            "不改光向，商品靠右，顶部留标题",
            dict(light=None, align="right", head=True, format=None, shape=None),
        ),
        (
            "居中打光，圆罐",
            dict(light="center", align=None, head=False, format=None, shape="jar"),
        ),
        (
            "并排陈列",
            dict(light=None, align=None, head=False, format=None, shape=None),
        ),
        (
            "完全保留原来的摆放",
            dict(light=None, align=None, head=False, format=None, shape=None),
        ),
    ],
)
def test_local_parser(text, expected):
    assert instructions.local(text).model_dump() == expected


def test_fixed_system_and_payload_digest():
    allowed = instructions.payload("deepseek-flash", TEXT)
    encoded = json.dumps(allowed, ensure_ascii=False, sort_keys=True).encode()
    assert hashlib.sha256(encoded).hexdigest() == FIXED
    assert len(encoded) < 2000 and allowed["max_tokens"] <= 1400
    assert [m["role"] for m in allowed["messages"]] == ["system", "user"]
    assert allowed["messages"][0]["content"] == instructions.SYSTEM
    assert allowed["messages"][1] == {"role": "user", "content": TEXT}
    assert "image" not in json.dumps(allowed, ensure_ascii=False)
    assert instructions.local(TEXT).model_dump() == EXPECTED
    with pytest.raises(ValidationError):
        instructions.Suggestion(**EXPECTED, price=25)
    with pytest.raises(ValidationError):
        instructions.Suggestion(light="up", align=None, head=False, format=None, shape=None)
    with pytest.raises(ValidationError):
        instructions.Suggestion(light=None, align=None, format=None, shape=None)


def test_constrain_honours_explicit_values_and_refusals():
    parsed = instructions.Suggestion(
        light="right", align="left", head=True, format="pt", shape="box"
    )
    out = instructions.constrain("光从左来，方图居中", parsed)
    assert out.model_dump() == dict(
        light="left", align="center", head=True, format="sq", shape="box"
    )
    assert instructions.constrain(
        "不要竖版",
        instructions.Suggestion(light=None, align=None, head=False, format="pt", shape=None),
    ).format is None
    assert instructions.constrain(
        "不要上方留白",
        instructions.Suggestion(light=None, align=None, head=True, format=None, shape=None),
    ).head is False
    assert instructions.constrain(
        "不要右光",
        instructions.Suggestion(light="right", align=None, head=False, format=None, shape=None),
    ).light is None
    assert instructions.constrain(
        "不要高瓶",
        instructions.Suggestion(light=None, align=None, head=False, format=None, shape="tall"),
    ).shape is None


@pytest.mark.parametrize(
    ("content", "valid"),
    [
        (REPLY, True),
        ('{"light":"right","align":"center","head":true,"format":"sq","shape":"tall"}', False),
        ('{"light":"left","align":"center","head":true,"format":"sq"}', False),
        ('{"light":"left","align":"center","head":true,"format":"sq","shape":"tall","price":1}', False),
        ('{"light":"up","align":"center","head":true,"format":"sq","shape":"tall"}', False),
        ('{"light":"left","align":"center","head":1,"format":"sq","shape":"tall"}', False),
        (
            '{"light":"right","align":"center","head":true,"format":"sq","shape":"tall","light":"left"}',
            False,
        ),
        ("```json\n" + REPLY + "\n```", False),
        ("", False),
    ],
)
def test_raw_reply_must_match_all_five_fields(content, valid):
    def accepted(text):
        try:
            return instructions.parse_reply(text).model_dump() == EXPECTED
        except Exception:
            return False

    assert accepted(content) is valid


def test_constrain_cannot_hide_wrong_raw_provider_fields():
    raw_wrong = instructions.Suggestion(
        light="right", align="center", head=True, format="sq", shape="tall"
    )
    # The stored hint can be corrected by the deterministic local parser...
    assert instructions.constrain(TEXT, raw_wrong).light == "left"
    # ...but the provider's original five fields stay wrong and are rejected by
    # the smoke raw check, so a wrong online answer cannot pass as correct.
    assert instructions.parse_reply(
        json.dumps(raw_wrong.model_dump(), ensure_ascii=False)
    ).model_dump() != EXPECTED


def test_quote_is_available_locally_without_key(api, settings):
    with TestClient(create_app(settings)) as anonymous:
        assert anonymous.post(BASE + "/quote", json={"text": TEXT}).status_code in (401, 403)
    res = ok(api.post(BASE + "/quote", json={"text": TEXT}))
    assert res["available"] is False and res["estimate"] == 0 and res["model"] == ""
    assert res["local"] == EXPECTED
    assert len(res["digest"]) == 64 and res["reason"].strip()
    assert api.post(BASE + "/quote", json={"text": TEXT, "price": 1}).status_code == 422
    assert api.post(BASE + "/quote", json={"text": "   "}).status_code == 422


def test_unavailable_model_never_submits_and_requires_confirmation(api):
    quote = ok(api.post(BASE + "/quote", json={"text": TEXT}))
    body = dict(
        request_id=new_id(),
        text=TEXT,
        model=quote["model"],
        estimate=1,
        digest=quote["digest"],
        confirmed=False,
    )
    assert api.post(BASE + "", json=body).status_code == 409
    body["confirmed"] = True
    res = api.post(BASE + "", json=body)
    assert res.status_code == 503
    assert res.json()["error"]["code"] == "MODEL_UNAVAILABLE"
    assert current_usage(api.app.state.db, api.app.state.settings).counts.vlm_calls == 0


def test_paid_order_once_no_images_no_retry(paid, paid_settings, monkeypatch):
    client, app = paid
    desk, db = app.state.workdesk, app.state.db
    quote = ok(client.post(BASE + "/quote", json={"text": TEXT}))
    assert quote["available"] is True and quote["model"] == "deepseek-flash"
    assert quote["local"] == EXPECTED and 0 < quote["estimate"] <= 0.10
    allowed = instructions.payload("deepseek-flash", TEXT)
    assert quote["digest"] == intent.board.digest(allowed)

    calls = install_adapter(monkeypatch)
    uid = new_id()
    body = dict(
        request_id=uid,
        text=TEXT,
        model=quote["model"],
        estimate=quote["estimate"],
        digest=quote["digest"],
        confirmed=True,
    )
    queued = ok(client.post(BASE + "", json=body))
    assert queued["id"] == uid and queued["status"] == "queued"
    saved = ok(client.get(BASE + "/" + uid))
    assert saved["id"] == uid and saved["status"] == "succeeded"
    assert saved["suggestion"] == EXPECTED and saved["error"] == ""
    assert len(calls) == 1
    call = calls[0]
    assert call["method"] == "POST" and call["path"] == "/chat/completions"
    assert call["base_url"] == "https://api.deepseek.com"
    assert call["api_key"] == ADAPTER_VALUE
    assert call["files"] is None and call["data"] is None
    assert call["json_body"] == allowed
    assert "image" not in json.dumps(call["json_body"], ensure_ascii=False)
    usage = current_usage(db, paid_settings)
    assert usage.counts.vlm_calls == 1 and usage.counts.image_units == 0
    assert 0 < usage.spent_cny <= 0.10

    # Same request id and body is idempotent and never sends a second request.
    again = ok(client.post(BASE + "", json=body))
    assert again == saved and len(calls) == 1
    # Changing the text under an existing request id is rejected without a call.
    conflict = dict(body, text="光从右来", digest="0" * 64)
    assert client.post(BASE + "", json=conflict).status_code == 409
    assert len(calls) == 1
    assert ok(client.get(BASE + "/" + uid))["suggestion"] == EXPECTED
    again_desk = Workdesk(desk.settings)
    parsed = intent.result(again_desk, uid, spec=instructions.SPEC)
    assert parsed.status == "succeeded" and parsed.suggestion.model_dump() == EXPECTED
    assert client.get(BASE + "/" + ("0" * 32)).status_code == 404


def test_failed_reply_is_recorded_once_and_never_retried(paid, paid_settings, monkeypatch):
    client, app = paid
    quote = ok(client.post(BASE + "/quote", json={"text": TEXT}))
    calls = install_adapter(monkeypatch, fail=True)
    uid = new_id()
    body = dict(
        request_id=uid,
        text=TEXT,
        model=quote["model"],
        estimate=quote["estimate"],
        digest=quote["digest"],
        confirmed=True,
    )
    queued = ok(client.post(BASE + "", json=body))
    assert queued["status"] == "queued"
    result = ok(client.get(BASE + "/" + uid))
    assert result["status"] == "failed" and result["suggestion"] is None
    assert "不自动重试" in result["error"] and len(calls) == 1
    replay = ok(client.post(BASE + "", json=body))
    assert replay == result and len(calls) == 1
    usage = current_usage(app.state.db, paid_settings)
    assert usage.counts.vlm_calls == 1 and usage.counts.image_units == 0


@pytest.mark.parametrize(
    ("name", "reply"),
    [
        (
            "duplicate-key",
            '{"light":"right","light":"left","align":"center","head":true,"format":"sq","shape":"tall"}',
        ),
        (
            "extra-field",
            '{"light":"left","align":"center","head":true,"format":"sq","shape":"tall","price":1}',
        ),
        (
            "missing-field",
            '{"light":"left","align":"center","head":true,"format":"sq"}',
        ),
        (
            "nonbool-int",
            '{"light":"left","align":"center","head":1,"format":"sq","shape":"tall"}',
        ),
        (
            "nonbool-string",
            '{"light":"left","align":"center","head":"true","format":"sq","shape":"tall"}',
        ),
        (
            "unknown-enum",
            '{"light":"up","align":"center","head":true,"format":"sq","shape":"tall"}',
        ),
    ],
)
def test_route_rejects_strict_reply_invalid_once_without_retry(
    name, reply, paid, paid_settings, monkeypatch
):
    client, app = paid
    quote = ok(client.post(BASE + "/quote", json={"text": TEXT}))
    calls = install_adapter(monkeypatch, reply=reply)
    uid = new_id()
    body = dict(
        request_id=uid,
        text=TEXT,
        model=quote["model"],
        estimate=quote["estimate"],
        digest=quote["digest"],
        confirmed=True,
    )
    queued = ok(client.post(BASE + "", json=body))
    assert queued["id"] == uid and queued["status"] == "queued"
    result = ok(client.get(BASE + "/" + uid))
    assert result["status"] == "failed" and result["suggestion"] is None
    assert "不自动重试" in result["error"]
    # Invalid upstream payload: exactly one billed request, no retry.
    assert len(calls) == 1
    usage = current_usage(app.state.db, paid_settings)
    assert usage.counts.vlm_calls == 1 and usage.counts.image_units == 0
    replay = ok(client.post(BASE + "", json=body))
    assert replay == result and len(calls) == 1
    fresh = intent.result(Workdesk(app.state.workdesk.settings), uid, spec=instructions.SPEC)
    assert fresh.status == "failed" and fresh.suggestion is None


def test_old_businesses_keep_default_parser_and_loft_uses_parse_reply(paid, monkeypatch):
    client, app = paid
    desk, db = app.state.workdesk, app.state.db
    assert intent.DEFAULT.parse is None
    assert event_instructions.SPEC.parse is None
    assert series_instructions.SPEC.parse is None
    assert instructions.SPEC.parse is instructions.parse_reply
    quote = intent.quote(
        desk, intent.Command(text="做预热，并排陈列"), event_instructions.SPEC
    )
    assert quote.available
    calls = install_adapter(
        monkeypatch, reply='{"layout":1,"scene":0,"teaser":true,"sale":true}'
    )
    uid = new_id()
    order = intent.Order(
        request_id=uid,
        text="做预热，并排陈列",
        model=quote.model,
        estimate=quote.estimate,
        digest=quote.digest,
        confirmed=True,
    )
    queued, fresh = intent.enqueue(desk, db, order, event_instructions.SPEC)
    assert fresh and queued.status == "queued"
    intent.run(desk, db, uid, event_instructions.SPEC)
    got = intent.result(desk, uid, spec=event_instructions.SPEC)
    assert got.status == "succeeded"
    assert got.suggestion.model_dump() == dict(
        layout=1, scene=0, teaser=True, sale=True
    )
    assert len(calls) == 1


def test_busy_and_restart_interruption(paid, paid_settings):
    client, app = paid
    desk, db = app.state.workdesk, app.state.db
    quote = ok(client.post(BASE + "/quote", json={"text": TEXT}))
    order = dict(
        request_id=new_id(),
        text=TEXT,
        model=quote["model"],
        estimate=quote["estimate"],
        digest=quote["digest"],
        confirmed=True,
    )
    # Another pending interpretation blocks a new paid request before the call.
    pending = desk.put("event_intent", new_id(), dict(status="queued"), 0)
    busy = client.post(BASE + "", json=order)
    assert busy.status_code == 409 and busy.json()["error"]["code"] == "INTENT_BUSY"
    desk.put("event_intent", pending["id"], dict(status="failed"), pending["revision"])

    queued, fresh = intent.enqueue(desk, db, intent.Order(**order), instructions.SPEC)
    assert fresh and queued.status == "queued"
    # While the current process is alive GET must not fabricate an interruption.
    assert ok(client.get(BASE + "/" + queued.id))["status"] == "queued"

    # Startup recovery of a new Workdesk marks every interrupted intent kind.
    restarted = Workdesk(paid_settings)
    recovered = intent.result(restarted, queued.id, spec=instructions.SPEC)
    assert recovered.status == "interrupted"
    assert "不会自动重试" in recovered.error
    assert current_usage(db, paid_settings).counts.vlm_calls == 0
    assert ok(client.get(BASE + "/" + queued.id))["status"] == "interrupted"


@pytest.mark.parametrize(
    "kind", ["launch_intent", "series_intent", "event_intent", "loft_intent"]
)
def test_all_four_intents_share_one_pending_guard(kind, paid):
    client, app = paid
    desk, db = app.state.workdesk, app.state.db
    quote = ok(client.post(BASE + "/quote", json={"text": TEXT}))
    body = dict(
        request_id=new_id(),
        text=TEXT,
        model=quote["model"],
        estimate=quote["estimate"],
        digest=quote["digest"],
        confirmed=True,
    )
    if kind == "loft_intent":
        pending_body = dict(
            status="queued", model=quote["model"], digest="f" * 64, text="另一条虚构指令"
        )
    else:
        pending_body = dict(status="queued")
    pending = desk.put(kind, new_id(), pending_body, 0)
    with pytest.raises(AppError) as caught:
        intent.enqueue(desk, db, intent.Order(**body), instructions.SPEC)
    assert caught.value.status_code == 409 and caught.value.code == "INTENT_BUSY"
    assert pending["id"] == desk.get(kind, pending["id"])["id"]


def test_old_activity_is_blocked_while_loft_intent_is_pending(paid):
    client, app = paid
    desk, db = app.state.workdesk, app.state.db
    quote = ok(client.post(BASE + "/quote", json={"text": TEXT}))
    queued, fresh = intent.enqueue(
        desk,
        db,
        intent.Order(
            request_id=new_id(),
            text=TEXT,
            model=quote["model"],
            estimate=quote["estimate"],
            digest=quote["digest"],
            confirmed=True,
        ),
        instructions.SPEC,
    )
    assert fresh and queued.status == "queued"
    event_quote = intent.quote(desk, intent.Command(text="做预热，并排陈列"), event_instructions.SPEC)
    assert event_quote.available
    event_order = intent.Order(
        request_id=new_id(),
        text="做预热，并排陈列",
        model=event_quote.model,
        estimate=event_quote.estimate,
        digest=event_quote.digest,
        confirmed=True,
    )
    with pytest.raises(AppError) as caught:
        intent.enqueue(desk, db, event_order, event_instructions.SPEC)
    assert caught.value.status_code == 409 and caught.value.code == "INTENT_BUSY"


def test_all_four_intent_kinds_recovered_as_interrupted_on_startup(paid_settings, tmp_path):
    cfg = dataclasses.replace(paid_settings, data_dir=tmp_path / "recovery-data")
    app = create_app(cfg)
    desk = app.state.workdesk
    ids = {}
    for kind in ("launch_intent", "series_intent", "event_intent", "loft_intent"):
        uid = new_id()
        ids[kind] = uid
        desk.put(kind, uid, dict(status="queued"), 0)
    restarted = Workdesk(cfg)
    for kind, uid in ids.items():
        row = restarted.get(kind, uid)
        assert row["data"]["status"] == "interrupted"
        assert "不会自动重试" in row["data"]["error"]


def test_loft_smoke_offline_rehearsal_passes():
    root = Path(__file__).resolve().parents[2]
    result = subprocess.run(
        [sys.executable, "-B", str(root / "scripts" / "loft_smoke.py")],
        cwd=root,
        capture_output=True,
        text=True,
        timeout=90,
    )
    assert result.returncode == 0, result.stdout + result.stderr
    assert "离线演练" in result.stdout and "通过" in result.stdout
    assert "一次在线解析" not in result.stdout


def test_budget_below_quote_is_refused_before_call(paid_settings, tmp_path):
    cheap = dataclasses.replace(
        paid_settings, data_dir=tmp_path / "cheap-data", monthly_budget_cny=0.01
    )
    app = create_app(cheap)
    with TestClient(app) as client:
        client.headers.update({"Authorization": f"Bearer {SESSION_VALUE}"})
        quote = ok(client.post(BASE + "/quote", json={"text": TEXT}))
        res = client.post(
            BASE + "",
            json=dict(
                request_id=new_id(),
                text=TEXT,
                model=quote["model"],
                estimate=quote["estimate"],
                digest=quote["digest"],
                confirmed=True,
            ),
        )
        assert res.status_code == 402
        assert res.json()["error"]["code"] == "BUDGET_EXCEEDED"
        assert current_usage(app.state.db, cheap).counts.vlm_calls == 0


def test_release_version_and_router_registered(settings):
    app = create_app(settings)
    assert app.version == "0.7.0"
    paths = app.openapi()["paths"]
    # A registers both loft routers in main.py.
    assert BASE + "/quote" in paths and BASE in paths
    assert "/api/v1/studio-batch/loft/sets" in paths
    with TestClient(app) as client:
        health = ok(client.get("/api/v1/health"))
        assert health["version"] == "0.7.0"
        unauthorized = client.post(BASE + "/quote", json={"text": TEXT})
        assert unauthorized.status_code in (401, 403)


# ---------------------------------------------------------------------------
# Loft smoke independent recheck authorization (all fixtures live in tmp_path;
# no real data, evidence, markers, .env or network are touched).
# ---------------------------------------------------------------------------

LOFT_FIRST_RECORD_SHA = (
    "df33bc969ca33faaa6df9f508cf35fcbc089ad98b3ae67ae7bc84c5316b0d362"
)


def _loft_smoke_module():
    root = Path(__file__).resolve().parents[2]
    scripts = str(root / "scripts")
    if scripts not in sys.path:
        sys.path.insert(0, scripts)
    import loft_smoke

    return loft_smoke


def _first_record_bytes() -> bytes:
    return (
        "# 冒烟记录（冒烟脚本自动写入，不得手填）\n"
        "- 产品：端侧 AI Studio\n"
        "- 阶段：阶段3-23\n"
        "- 模型：DeepSeek deepseek-flash\n"
        "- 写入时间：2026-12-29 00:00:00\n"
        "\n"
        "| 时间 | 链路 | 请求 ID | 输入 token | 输出 token | 首字耗时 | 总耗时 | 结构校验 | 重试次数 | 结果 |\n"
        "| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |\n"
        "| 2026-12-29 00:00:00 | 虚构摄影棚指令→一次在线解析 | first-request | 183 | 16 | - | 1.00s | 供应商原始五个摆放字段与预期一致 | 0 | 通过 |\n"
    ).encode("utf-8")


def _recheck_fixture(tmp_path, monkeypatch, *, patch_hash=True):
    loft_smoke = _loft_smoke_module()
    import smoke

    root = tmp_path / "product"
    report = root / "docs" / "evidence" / "阶段3-23" / "冒烟记录.md"
    marker = root / "data" / "frontend-3-23-loft-once"
    recheck = root / "data" / "frontend-3-23-loft-recheck-once"
    ux = root / "data" / "frontend-3-23-loft-ux-once"
    focus = root / "data" / "frontend-3-23-loft-focus-once"
    raw = _first_record_bytes()
    report.parent.mkdir(parents=True, exist_ok=True)
    report.write_bytes(raw)
    marker.parent.mkdir(parents=True, exist_ok=True)
    marker.write_bytes(b"")
    monkeypatch.setattr(smoke, "PRODUCT_ROOT", root)
    monkeypatch.setattr(loft_smoke, "REPORT", report)
    monkeypatch.setattr(loft_smoke, "MARKER", marker)
    monkeypatch.setattr(loft_smoke, "RECHECK_MARKER", recheck)
    monkeypatch.setattr(loft_smoke, "UX_MARKER", ux)
    monkeypatch.setattr(loft_smoke, "FOCUS_MARKER", focus)
    if patch_hash:
        monkeypatch.setattr(
            loft_smoke, "FIRST_RECORD_SHA", hashlib.sha256(raw).hexdigest()
        )
    return loft_smoke, root, report, marker, recheck, raw


def _install_fake_loft_settings(loft_smoke, monkeypatch, *, on_call=None):
    from campaign_smoke import settings as offline_settings

    calls = []

    def fake_settings(path, real, *, report=None, marker=None):
        calls.append(
            dict(
                path=Path(path),
                real=real,
                report=Path(report) if report is not None else None,
                marker=Path(marker) if marker is not None else None,
                report_existed=bool(
                    Path(report).exists() or Path(report).is_symlink()
                ),
                marker_existed=bool(
                    Path(marker).exists() or Path(marker).is_symlink()
                ),
            )
        )
        if on_call is not None:
            on_call()
        return offline_settings(
            Path(path),
            False,
            report=Path(path) / "offline-report-sentinel",
            marker=Path(path) / "offline-marker-sentinel",
        )

    monkeypatch.setattr(loft_smoke, "settings", fake_settings)
    return calls


def _install_fake_loft_adapter(
    monkeypatch, *, reply=REPLY, on_request=None, fail_exception=None
):
    calls = []

    class FakeAdapter:
        def __init__(self, cfg):
            self.settings = cfg
            self.base_url = cfg.api_base_url
            self.provider = cfg.api_provider

        @property
        def api_key(self):
            return self.settings.api_key

        def _request_json(
            self,
            method,
            *,
            base_url,
            path,
            api_key,
            json_body=None,
            files=None,
            data=None,
        ):
            calls.append(
                dict(
                    method=method,
                    base_url=base_url,
                    path=path,
                    api_key=api_key,
                    json_body=json_body,
                    files=files,
                    data=data,
                )
            )
            if on_request is not None:
                on_request()
            if fail_exception is not None:
                raise fail_exception
            return {
                "choices": [{"message": {"content": reply}}],
                "usage": {"prompt_tokens": 183, "completion_tokens": 16},
            }

    monkeypatch.setattr(intent, "CloudApiModelAdapter", FakeAdapter)
    return calls


def test_loft_recheck_guard_constants_and_paths_are_pinned():
    loft_smoke = _loft_smoke_module()
    assert loft_smoke.FIRST_RECORD_SHA == LOFT_FIRST_RECORD_SHA
    assert loft_smoke.RECHECK_LABEL == "修复后单独授权复核"
    assert loft_smoke.MARKER == (
        loft_smoke.PRODUCT_ROOT / "data" / "frontend-3-23-loft-once"
    )
    assert loft_smoke.RECHECK_MARKER == (
        loft_smoke.PRODUCT_ROOT / "data" / "frontend-3-23-loft-recheck-once"
    )
    assert loft_smoke.REPORT == (
        loft_smoke.PRODUCT_ROOT / "docs" / "evidence" / "阶段3-23" / "冒烟记录.md"
    )
    assert loft_smoke.UX_MARKER == (
        loft_smoke.PRODUCT_ROOT / "data" / "frontend-3-23-loft-ux-once"
    )
    assert loft_smoke.UX_LABEL == "全站交互复检单独授权"
    assert loft_smoke.UX_RECORD_SHA == (
        "fe3976fd3f57e9019b26a157625a2836cc166887fb75ef3ae4140911551dfee3"
    )


def test_loft_smoke_cli_permissions_are_mutually_exclusive(capsys):
    loft_smoke = _loft_smoke_module()
    parser = loft_smoke.build_parser()
    with pytest.raises(SystemExit) as raised:
        parser.parse_args(["--authorized-once", "--authorized-recheck-once"])
    assert raised.value.code == 2
    capt = capsys.readouterr()
    assert "not allowed with argument" in capt.err
    default = parser.parse_args([])
    assert default.authorized_once is False
    assert default.authorized_recheck_once is False
    assert parser.parse_args(["--authorized-recheck-once"]).authorized_recheck_once is True
    assert parser.parse_args(["--authorized-once"]).authorized_once is True


def test_loft_smoke_default_remains_offline_and_touches_no_flags(
    tmp_path, monkeypatch, capsys
):
    loft_smoke = _loft_smoke_module()
    import smoke

    root = tmp_path / "product"
    report = root / "docs" / "evidence" / "阶段3-23" / "冒烟记录.md"
    marker = root / "data" / "frontend-3-23-loft-once"
    recheck = root / "data" / "frontend-3-23-loft-recheck-once"
    ux = root / "data" / "frontend-3-23-loft-ux-once"
    focus = root / "data" / "frontend-3-23-loft-focus-once"
    monkeypatch.setattr(smoke, "PRODUCT_ROOT", root)
    monkeypatch.setattr(loft_smoke, "REPORT", report)
    monkeypatch.setattr(loft_smoke, "MARKER", marker)
    monkeypatch.setattr(loft_smoke, "RECHECK_MARKER", recheck)
    monkeypatch.setattr(loft_smoke, "UX_MARKER", ux)
    monkeypatch.setattr(loft_smoke, "FOCUS_MARKER", focus)
    adapter_calls = _install_fake_loft_adapter(monkeypatch)
    assert loft_smoke.run(False) == 0
    out = capsys.readouterr().out
    assert "离线演练" in out and "通过" in out and "修复后单独授权复核" not in out
    assert adapter_calls == []
    assert not report.exists() and not report.is_symlink()
    assert not marker.exists() and not marker.is_symlink()
    assert not recheck.exists() and not recheck.is_symlink()
    assert not ux.exists() and not ux.is_symlink()
    assert not focus.exists() and not focus.is_symlink()


@pytest.mark.parametrize(
    "case",
    [
        "missing_report",
        "wrong_hash",
        "symlink_report",
        "missing_marker",
        "nonempty_marker",
        "symlink_marker",
        "directory_marker",
        "recheck_flag_already_exists",
        "recheck_flag_symlink",
    ],
)
def test_loft_recheck_rejects_invalid_original_or_existing_flag_before_call(
    case, tmp_path, monkeypatch
):
    loft_smoke, root, report, marker, recheck, raw = _recheck_fixture(
        tmp_path, monkeypatch
    )
    if case == "missing_report":
        report.unlink()
    elif case == "wrong_hash":
        monkeypatch.setattr(loft_smoke, "FIRST_RECORD_SHA", "0" * 64)
    elif case == "symlink_report":
        target = tmp_path / "real-record.md"
        target.write_bytes(raw)
        report.unlink()
        report.symlink_to(target)
    elif case == "missing_marker":
        marker.unlink()
    elif case == "nonempty_marker":
        marker.write_bytes(b"used")
    elif case == "symlink_marker":
        target = tmp_path / "real-marker"
        target.write_bytes(b"")
        marker.unlink()
        marker.symlink_to(target)
    elif case == "directory_marker":
        marker.unlink()
        marker.mkdir()
    elif case == "recheck_flag_already_exists":
        recheck.write_bytes(b"")
    elif case == "recheck_flag_symlink":
        target = tmp_path / "real-recheck-flag"
        target.write_bytes(b"")
        recheck.symlink_to(target)
    settings_calls = _install_fake_loft_settings(loft_smoke, monkeypatch)
    adapter_calls = _install_fake_loft_adapter(monkeypatch)
    with pytest.raises(RuntimeError):
        loft_smoke.run(True, recheck=True)
    assert settings_calls == []
    assert adapter_calls == []
    if case != "recheck_flag_already_exists":
        assert not recheck.exists() or recheck.is_symlink()
    if case == "recheck_flag_symlink":
        assert recheck.is_symlink()
    if case != "missing_report":
        assert report.read_bytes() == raw


def test_loft_recheck_uses_pinned_first_record_sha_without_monkeypatch(
    tmp_path, monkeypatch
):
    loft_smoke, root, report, marker, recheck, raw = _recheck_fixture(
        tmp_path, monkeypatch, patch_hash=False
    )
    assert loft_smoke.FIRST_RECORD_SHA == LOFT_FIRST_RECORD_SHA
    settings_calls = _install_fake_loft_settings(loft_smoke, monkeypatch)
    adapter_calls = _install_fake_loft_adapter(monkeypatch)
    with pytest.raises(RuntimeError):
        loft_smoke.run(True, recheck=True)
    assert settings_calls == [] and adapter_calls == []
    assert not recheck.exists() and not recheck.is_symlink()
    assert report.read_bytes() == raw


def test_loft_recheck_rechecks_flag_after_shared_settings_before_call(
    tmp_path, monkeypatch
):
    loft_smoke, root, report, marker, recheck, raw = _recheck_fixture(
        tmp_path, monkeypatch
    )
    target = tmp_path / "raced-recheck-flag"
    target.write_bytes(b"")

    def race():
        recheck.symlink_to(target)

    settings_calls = _install_fake_loft_settings(
        loft_smoke, monkeypatch, on_call=race
    )
    adapter_calls = _install_fake_loft_adapter(monkeypatch)
    assert loft_smoke.run(True, recheck=True) == 1
    assert len(settings_calls) == 1
    assert adapter_calls == []
    assert recheck.is_symlink()
    assert target.read_bytes() == b""
    assert report.read_bytes() == raw


def test_loft_authorized_once_still_created_and_not_reusable(tmp_path, monkeypatch):
    loft_smoke = _loft_smoke_module()
    import smoke

    root = tmp_path / "product"
    report = root / "docs" / "evidence" / "阶段3-23" / "冒烟记录.md"
    marker = root / "data" / "frontend-3-23-loft-once"
    recheck = root / "data" / "frontend-3-23-loft-recheck-once"
    ux = root / "data" / "frontend-3-23-loft-ux-once"
    focus = root / "data" / "frontend-3-23-loft-focus-once"
    monkeypatch.setattr(smoke, "PRODUCT_ROOT", root)
    monkeypatch.setattr(loft_smoke, "REPORT", report)
    monkeypatch.setattr(loft_smoke, "MARKER", marker)
    monkeypatch.setattr(loft_smoke, "RECHECK_MARKER", recheck)
    monkeypatch.setattr(loft_smoke, "UX_MARKER", ux)
    monkeypatch.setattr(loft_smoke, "FOCUS_MARKER", focus)
    settings_calls = _install_fake_loft_settings(loft_smoke, monkeypatch)
    adapter_calls = _install_fake_loft_adapter(monkeypatch)
    assert loft_smoke.run(True) == 0
    assert len(adapter_calls) == 1
    assert len(settings_calls) == 1
    assert settings_calls[0]["real"] is True
    assert settings_calls[0]["marker"] == marker
    assert settings_calls[0]["report"] == report
    assert marker.is_file() and not marker.is_symlink() and marker.stat().st_size == 0
    assert report.is_file() and not report.is_symlink()
    assert not recheck.exists() and not recheck.is_symlink()
    first_content = report.read_bytes()
    assert "修复后单独授权复核" not in first_content.decode("utf-8")
    assert "全站交互复检单独授权" not in first_content.decode("utf-8")
    assert not ux.exists() and not ux.is_symlink()
    assert not focus.exists() and not focus.is_symlink()
    with pytest.raises(RuntimeError):
        loft_smoke.run(True)
    assert len(adapter_calls) == 1
    assert len(settings_calls) == 1
    assert report.read_bytes() == first_content
    assert not recheck.exists() and not recheck.is_symlink()


def test_loft_recheck_success_appends_once_preserves_first_line(
    tmp_path, monkeypatch, capsys
):
    loft_smoke, root, report, marker, recheck, raw = _recheck_fixture(
        tmp_path, monkeypatch
    )
    before_lines = raw.decode("utf-8").splitlines()
    settings_calls = _install_fake_loft_settings(loft_smoke, monkeypatch)
    adapter_calls = _install_fake_loft_adapter(monkeypatch)
    assert loft_smoke.run(True, recheck=True) == 0
    out = capsys.readouterr().out
    assert "修复后单独授权复核" in out and "通过" in out
    assert len(adapter_calls) == 1
    call = adapter_calls[0]
    assert call["method"] == "POST" and call["path"] == "/chat/completions"
    assert call["files"] is None and call["data"] is None
    assert call["json_body"] == loft_smoke.instructions.payload(loft_smoke.MODEL, loft_smoke.TEXT)
    assert len(settings_calls) == 1
    settings_call = settings_calls[0]
    assert settings_call["real"] is True
    assert settings_call["marker"] == recheck
    assert settings_call["report"] != report
    assert settings_call["report_existed"] is False
    assert settings_call["marker_existed"] is False
    assert loft_smoke._is_regular_file(marker) and marker.stat().st_size == 0
    assert loft_smoke._is_regular_file(recheck) and recheck.stat().st_size == 0
    after_lines = report.read_text(encoding="utf-8").splitlines()
    assert after_lines[0] == before_lines[0]
    assert len(after_lines) == len(before_lines) + 1
    assert before_lines[-1] in after_lines
    new_row = after_lines[-1]
    assert "修复后单独授权复核" in new_row
    assert "| 通过 |" in new_row
    assert "| 0 |" in new_row
    assert report.resolve() == report
    after_content = report.read_bytes()
    with pytest.raises(RuntimeError):
        loft_smoke.run(True, recheck=True)
    assert len(adapter_calls) == 1
    assert len(settings_calls) == 1
    assert report.read_bytes() == after_content


def test_loft_recheck_failure_consumes_once_and_never_resends(
    tmp_path, monkeypatch
):
    loft_smoke, root, report, marker, recheck, raw = _recheck_fixture(
        tmp_path, monkeypatch
    )
    before_lines = raw.decode("utf-8").splitlines()
    settings_calls = _install_fake_loft_settings(loft_smoke, monkeypatch)
    adapter_calls = _install_fake_loft_adapter(monkeypatch, reply="{}")
    assert loft_smoke.run(True, recheck=True) == 1
    assert len(adapter_calls) == 1
    assert len(settings_calls) == 1
    assert loft_smoke._is_regular_file(recheck) and recheck.stat().st_size == 0
    assert loft_smoke._is_regular_file(marker) and marker.stat().st_size == 0
    after_lines = report.read_text(encoding="utf-8").splitlines()
    assert after_lines[0] == before_lines[0]
    assert len(after_lines) == len(before_lines) + 1
    new_row = after_lines[-1]
    assert "修复后单独授权复核" in new_row
    assert "| 失败 |" in new_row
    assert "不重发" in new_row
    after_content = report.read_bytes()
    with pytest.raises(RuntimeError):
        loft_smoke.run(True, recheck=True)
    assert len(adapter_calls) == 1
    assert len(settings_calls) == 1
    assert report.read_bytes() == after_content


def test_loft_recheck_revalidates_before_commit_and_fails_closed(
    tmp_path, monkeypatch, capsys
):
    loft_smoke, root, report, marker, recheck, raw = _recheck_fixture(
        tmp_path, monkeypatch
    )
    settings_calls = _install_fake_loft_settings(loft_smoke, monkeypatch)

    def mutate_record():
        report.write_bytes(report.read_bytes() + b"| concurrent-change |\n")

    adapter_calls = _install_fake_loft_adapter(
        monkeypatch, on_request=mutate_record
    )
    assert loft_smoke.run(True, recheck=True) == 1
    out = capsys.readouterr().out
    assert "提交前一次性检查未通过" in out
    assert len(adapter_calls) == 1
    assert len(settings_calls) == 1
    assert loft_smoke._is_regular_file(recheck) and recheck.stat().st_size == 0
    content = report.read_text(encoding="utf-8")
    assert content.endswith("| concurrent-change |\n")
    assert "修复后单独授权复核" not in content


# ---------------------------------------------------------------------------
# --authorized-ux-once: full-site interaction review one-shot guard.
# Synthetic temporary fixtures only; never touches real data, .env, evidence,
# markers, network, or paid APIs.
# ---------------------------------------------------------------------------

LOFT_UX_RECORD_SHA = (
    "fe3976fd3f57e9019b26a157625a2836cc166887fb75ef3ae4140911551dfee3"
)


def _two_success_record_bytes() -> bytes:
    return (
        "# 冒烟记录（冒烟脚本自动写入，不得手填）\n"
        "- 产品：端侧 AI Studio\n"
        "- 阶段：阶段3-23\n"
        "- 模型：DeepSeek deepseek-flash\n"
        "- 写入时间：2026-12-29 00:00:00\n"
        "\n"
        "| 时间 | 链路 | 请求 ID | 输入 token | 输出 token | 首字耗时 | 总耗时 | 结构校验 | 重试次数 | 结果 |\n"
        "| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |\n"
        "| 2026-12-29 00:00:00 | 虚构摄影棚指令→一次在线解析 | first-request | 183 | 16 | - | 1.00s | 供应商原始五个摆放字段与预期一致 | 0 | 通过 |\n"
        "| 2026-12-29 00:01:00 | 修复后单独授权复核→虚构摄影棚指令→一次在线解析 | second-request | 183 | 16 | - | 1.00s | 供应商原始五个摆放字段与预期一致 | 0 | 通过 |\n"
    ).encode("utf-8")


def _ux_fixture(tmp_path, monkeypatch, *, patch_hash=True):
    loft_smoke = _loft_smoke_module()
    import smoke

    root = tmp_path / "product"
    report = root / "docs" / "evidence" / "阶段3-23" / "冒烟记录.md"
    marker = root / "data" / "frontend-3-23-loft-once"
    recheck = root / "data" / "frontend-3-23-loft-recheck-once"
    ux = root / "data" / "frontend-3-23-loft-ux-once"
    focus = root / "data" / "frontend-3-23-loft-focus-once"
    raw = _two_success_record_bytes()
    report.parent.mkdir(parents=True, exist_ok=True)
    report.write_bytes(raw)
    marker.parent.mkdir(parents=True, exist_ok=True)
    marker.write_bytes(b"")
    recheck.write_bytes(b"")
    monkeypatch.setattr(smoke, "PRODUCT_ROOT", root)
    monkeypatch.setattr(loft_smoke, "REPORT", report)
    monkeypatch.setattr(loft_smoke, "MARKER", marker)
    monkeypatch.setattr(loft_smoke, "RECHECK_MARKER", recheck)
    monkeypatch.setattr(loft_smoke, "UX_MARKER", ux)
    monkeypatch.setattr(loft_smoke, "FOCUS_MARKER", focus)
    if patch_hash:
        monkeypatch.setattr(
            loft_smoke, "UX_RECORD_SHA", hashlib.sha256(raw).hexdigest()
        )
    return loft_smoke, root, report, marker, recheck, ux, raw


def test_loft_ux_constants_and_cli_are_mutually_exclusive(capsys):
    loft_smoke = _loft_smoke_module()
    assert loft_smoke.UX_RECORD_SHA == LOFT_UX_RECORD_SHA
    assert loft_smoke.UX_LABEL == "全站交互复检单独授权"
    assert loft_smoke.UX_MARKER == (
        loft_smoke.PRODUCT_ROOT / "data" / "frontend-3-23-loft-ux-once"
    )
    parser = loft_smoke.build_parser()
    for pair in (
        ["--authorized-once", "--authorized-ux-once"],
        ["--authorized-recheck-once", "--authorized-ux-once"],
        [
            "--authorized-once",
            "--authorized-recheck-once",
            "--authorized-ux-once",
        ],
    ):
        with pytest.raises(SystemExit) as raised:
            parser.parse_args(pair)
        assert raised.value.code == 2
        assert "not allowed with argument" in capsys.readouterr().err
    default = parser.parse_args([])
    assert default.authorized_once is False
    assert default.authorized_recheck_once is False
    assert default.authorized_ux_once is False
    assert parser.parse_args(["--authorized-ux-once"]).authorized_ux_once is True
    assert parser.parse_args(["--authorized-recheck-once"]).authorized_recheck_once is True
    assert parser.parse_args(["--authorized-once"]).authorized_once is True


def test_loft_ux_main_dispatches_only_requested_authorization(monkeypatch):
    loft_smoke = _loft_smoke_module()
    calls = []

    def fake_run(real, recheck=False, ux=False, *, ux_once=False):
        calls.append((real, recheck, ux or ux_once))
        return 0

    monkeypatch.setattr(loft_smoke, "run", fake_run)
    for argv, expected in (
        ([], (False, False, False)),
        (["--authorized-once"], (True, False, False)),
        (["--authorized-recheck-once"], (True, True, False)),
        (["--authorized-ux-once"], (True, False, True)),
    ):
        with pytest.raises(SystemExit) as raised:
            loft_smoke.main(argv)
        assert raised.value.code == 0
    assert calls == [
        (False, False, False),
        (True, False, False),
        (True, True, False),
        (True, False, True),
    ]


def test_loft_ux_default_offline_and_original_modes_keep_guards(tmp_path, monkeypatch):
    loft_smoke, root, report, marker, recheck, ux, raw = _ux_fixture(
        tmp_path, monkeypatch
    )
    adapter_calls = _install_fake_loft_adapter(monkeypatch)
    assert loft_smoke.run(False) == 0
    assert adapter_calls == []
    assert report.read_bytes() == raw
    assert marker.read_bytes() == b"" and recheck.read_bytes() == b""
    assert not ux.exists() and not ux.is_symlink()
    # --authorized-once must still refuse when the report/marker already exist.
    with pytest.raises(RuntimeError):
        loft_smoke.run(True)
    # --authorized-recheck-once keeps its own marker and pinned first record semantics,
    # and must never touch the third UX marker.
    with pytest.raises(RuntimeError):
        loft_smoke.run(True, recheck=True)
    assert not ux.exists() and not ux.is_symlink()
    assert report.read_bytes() == raw


@pytest.mark.parametrize(
    "case",
    [
        "missing_marker",
        "nonempty_marker",
        "symlink_marker",
        "directory_marker",
        "missing_recheck_marker",
        "nonempty_recheck_marker",
        "symlink_recheck_marker",
        "directory_recheck_marker",
        "missing_report",
        "symlink_report",
        "directory_report",
        "wrong_hash",
        "ux_flag_already_exists",
        "ux_flag_symlink",
        "ux_flag_directory",
    ],
)
def test_loft_ux_rejects_invalid_preconditions_or_existing_flag_before_call(
    case, tmp_path, monkeypatch
):
    loft_smoke, root, report, marker, recheck, ux, raw = _ux_fixture(
        tmp_path, monkeypatch
    )
    if case == "missing_marker":
        marker.unlink()
    elif case == "nonempty_marker":
        marker.write_bytes(b"used")
    elif case == "symlink_marker":
        target = tmp_path / "real-first-marker"
        target.write_bytes(b"")
        marker.unlink()
        marker.symlink_to(target)
    elif case == "directory_marker":
        marker.unlink()
        marker.mkdir()
    elif case == "missing_recheck_marker":
        recheck.unlink()
    elif case == "nonempty_recheck_marker":
        recheck.write_bytes(b"used")
    elif case == "symlink_recheck_marker":
        target = tmp_path / "real-recheck-marker"
        target.write_bytes(b"")
        recheck.unlink()
        recheck.symlink_to(target)
    elif case == "directory_recheck_marker":
        recheck.unlink()
        recheck.mkdir()
    elif case == "missing_report":
        report.unlink()
    elif case == "symlink_report":
        target = tmp_path / "real-two-record.md"
        target.write_bytes(raw)
        report.unlink()
        report.symlink_to(target)
    elif case == "directory_report":
        report.unlink()
        report.mkdir()
    elif case == "wrong_hash":
        monkeypatch.setattr(loft_smoke, "UX_RECORD_SHA", "0" * 64)
    elif case == "ux_flag_already_exists":
        ux.write_bytes(b"")
    elif case == "ux_flag_symlink":
        target = tmp_path / "real-ux-flag"
        target.write_bytes(b"")
        ux.symlink_to(target)
    elif case == "ux_flag_directory":
        ux.mkdir()
    settings_calls = _install_fake_loft_settings(loft_smoke, monkeypatch)
    adapter_calls = _install_fake_loft_adapter(monkeypatch)
    with pytest.raises(RuntimeError):
        loft_smoke.run(True, ux=True)
    assert settings_calls == []
    assert adapter_calls == []
    if case == "ux_flag_already_exists":
        assert ux.read_bytes() == b""
    elif case == "ux_flag_symlink":
        assert ux.is_symlink()
    elif case == "ux_flag_directory":
        assert ux.is_dir()
    else:
        assert not ux.exists() or ux.is_symlink()
    if case not in ("missing_report", "symlink_report", "directory_report"):
        assert report.read_bytes() == raw


def test_loft_ux_uses_pinned_two_record_sha_without_monkeypatch(tmp_path, monkeypatch):
    loft_smoke, root, report, marker, recheck, ux, raw = _ux_fixture(
        tmp_path, monkeypatch, patch_hash=False
    )
    assert loft_smoke.UX_RECORD_SHA == LOFT_UX_RECORD_SHA
    settings_calls = _install_fake_loft_settings(loft_smoke, monkeypatch)
    adapter_calls = _install_fake_loft_adapter(monkeypatch)
    with pytest.raises(RuntimeError):
        loft_smoke.run(True, ux=True)
    assert settings_calls == [] and adapter_calls == []
    assert not ux.exists() and not ux.is_symlink()
    assert marker.read_bytes() == b"" and recheck.read_bytes() == b""
    assert report.read_bytes() == raw


def test_loft_ux_rereads_preconditions_after_settings_before_call(tmp_path, monkeypatch):
    loft_smoke, root, report, marker, recheck, ux, raw = _ux_fixture(
        tmp_path, monkeypatch
    )
    target = tmp_path / "raced-ux-flag"
    target.write_bytes(b"")

    def race_flag():
        ux.symlink_to(target)

    settings_calls = _install_fake_loft_settings(
        loft_smoke, monkeypatch, on_call=race_flag
    )
    adapter_calls = _install_fake_loft_adapter(monkeypatch)
    assert loft_smoke.run(True, ux=True) == 1
    assert len(settings_calls) == 1
    assert adapter_calls == []
    assert ux.is_symlink()
    assert target.read_bytes() == b""
    assert report.read_bytes() == raw
    assert marker.read_bytes() == b"" and recheck.read_bytes() == b""


def test_loft_ux_rereads_report_after_settings_before_call(tmp_path, monkeypatch):
    loft_smoke, root, report, marker, recheck, ux, raw = _ux_fixture(
        tmp_path, monkeypatch
    )

    def race_report():
        report.write_bytes(report.read_bytes() + b"| concurrent-row |\n")

    settings_calls = _install_fake_loft_settings(
        loft_smoke, monkeypatch, on_call=race_report
    )
    adapter_calls = _install_fake_loft_adapter(monkeypatch)
    assert loft_smoke.run(True, ux=True) == 1
    assert len(settings_calls) == 1
    assert adapter_calls == []
    assert not ux.exists() and not ux.is_symlink()
    content = report.read_bytes()
    assert content.endswith(b"| concurrent-row |\n")
    assert content != raw
    assert b"\xe5\x85\xa8\xe7\xab\x99\xe4\xba\xa4\xe4\xba\x92" not in content


def test_loft_ux_success_appends_once_preserves_existing_rows(tmp_path, monkeypatch, capsys):
    loft_smoke, root, report, marker, recheck, ux, raw = _ux_fixture(
        tmp_path, monkeypatch
    )
    before_lines = raw.decode("utf-8").splitlines()
    settings_calls = _install_fake_loft_settings(loft_smoke, monkeypatch)
    adapter_calls = _install_fake_loft_adapter(monkeypatch)
    assert loft_smoke.run(True, ux=True) == 0
    out = capsys.readouterr().out
    assert "全站交互复检单独授权" in out and "通过" in out
    assert len(adapter_calls) == 1
    call = adapter_calls[0]
    assert call["method"] == "POST" and call["path"] == "/chat/completions"
    assert call["files"] is None and call["data"] is None
    assert call["json_body"] == loft_smoke.instructions.payload(loft_smoke.MODEL, loft_smoke.TEXT)
    assert len(settings_calls) == 1
    settings_call = settings_calls[0]
    assert settings_call["real"] is True
    assert settings_call["marker"] == ux
    assert settings_call["report"] != report
    assert settings_call["report_existed"] is False
    assert settings_call["marker_existed"] is False
    assert loft_smoke._is_regular_file(marker) and marker.stat().st_size == 0
    assert loft_smoke._is_regular_file(recheck) and recheck.stat().st_size == 0
    assert loft_smoke._is_regular_file(ux) and ux.stat().st_size == 0
    after_lines = report.read_text(encoding="utf-8").splitlines()
    assert after_lines[0] == before_lines[0]
    assert len(after_lines) == len(before_lines) + 1
    for old_line in before_lines:
        if old_line.startswith("| "):
            assert old_line in after_lines
    assert any(line == "- 产品：端侧 AI Studio" for line in after_lines)
    new_row = after_lines[-1]
    assert "全站交互复检单独授权" in new_row
    assert "| 通过 |" in new_row
    assert "| 0 |" in new_row
    after_content = report.read_bytes()
    with pytest.raises(RuntimeError):
        loft_smoke.run(True, ux=True)
    assert len(adapter_calls) == 1
    assert len(settings_calls) == 1
    assert report.read_bytes() == after_content
    assert marker.stat().st_size == 0 and recheck.stat().st_size == 0


def test_loft_ux_failure_consumes_once_record_and_never_resends(tmp_path, monkeypatch):
    loft_smoke, root, report, marker, recheck, ux, raw = _ux_fixture(
        tmp_path, monkeypatch
    )
    before_lines = raw.decode("utf-8").splitlines()
    settings_calls = _install_fake_loft_settings(loft_smoke, monkeypatch)
    adapter_calls = _install_fake_loft_adapter(monkeypatch, reply="{}")
    assert loft_smoke.run(True, ux=True) == 1
    assert len(adapter_calls) == 1
    assert len(settings_calls) == 1
    assert loft_smoke._is_regular_file(ux) and ux.stat().st_size == 0
    assert loft_smoke._is_regular_file(marker) and marker.stat().st_size == 0
    assert loft_smoke._is_regular_file(recheck) and recheck.stat().st_size == 0
    after_lines = report.read_text(encoding="utf-8").splitlines()
    assert after_lines[0] == before_lines[0]
    assert len(after_lines) == len(before_lines) + 1
    for old_line in before_lines:
        if old_line.startswith("| "):
            assert old_line in after_lines
    assert any(line == "- 产品：端侧 AI Studio" for line in after_lines)
    new_row = after_lines[-1]
    assert "全站交互复检单独授权" in new_row
    assert "| 失败 |" in new_row
    assert "不重发" in new_row
    after_content = report.read_bytes()
    with pytest.raises(RuntimeError):
        loft_smoke.run(True, ux=True)
    assert len(adapter_calls) == 1
    assert len(settings_calls) == 1
    assert report.read_bytes() == after_content


def test_loft_ux_revalidates_before_commit_and_fails_closed(
    tmp_path, monkeypatch, capsys
):
    loft_smoke, root, report, marker, recheck, ux, raw = _ux_fixture(
        tmp_path, monkeypatch
    )
    settings_calls = _install_fake_loft_settings(loft_smoke, monkeypatch)

    def mutate_record():
        report.write_bytes(report.read_bytes() + b"| concurrent-change |\n")

    adapter_calls = _install_fake_loft_adapter(monkeypatch, on_request=mutate_record)
    assert loft_smoke.run(True, ux=True) == 1
    out = capsys.readouterr().out
    assert "提交前一次性检查未通过" in out
    assert len(adapter_calls) == 1
    assert len(settings_calls) == 1
    assert loft_smoke._is_regular_file(ux) and ux.stat().st_size == 0
    assert marker.stat().st_size == 0 and recheck.stat().st_size == 0
    content = report.read_text(encoding="utf-8")
    assert content.endswith("| concurrent-change |\n")
    assert "全站交互复检单独授权" not in content


# ---------------------------------------------------------------------------
# --authorized-focus-once: first-click focus-fix standalone one-shot guard.
# Synthetic temporary fixtures only; no real data, reports, markers, .env,
# network, or paid calls are touched.
# ---------------------------------------------------------------------------

LOFT_FOCUS_RECORD_SHA = (
    "e4b3fd06f57b684a3025fe51deb72e0a40aa9dea209748d9fbee82a1fd8a2365"
)


def _three_success_record_bytes() -> bytes:
    return (
        "# 冒烟记录（冒烟脚本自动写入，不得手填）\n"
        "- 产品：端侧 AI Studio\n"
        "- 阶段：阶段3-23\n"
        "- 模型：DeepSeek deepseek-flash\n"
        "- 写入时间：2026-12-29 00:00:00\n"
        "\n"
        "| 时间 | 链路 | 请求 ID | 输入 token | 输出 token | 首字耗时 | 总耗时 | 结构校验 | 重试次数 | 结果 |\n"
        "| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |\n"
        "| 2026-12-29 00:00:00 | 虚构摄影棚指令→一次在线解析 | first-request | 183 | 16 | - | 1.00s | 供应商原始五个摆放字段与预期一致 | 0 | 通过 |\n"
        "| 2026-12-29 00:01:00 | 修复后单独授权复核→虚构摄影棚指令→一次在线解析 | second-request | 183 | 16 | - | 1.00s | 供应商原始五个摆放字段与预期一致 | 0 | 通过 |\n"
        "| 2026-12-29 00:02:00 | 全站交互复检单独授权→虚构摄影棚指令→一次在线解析 | third-request | 183 | 16 | - | 1.00s | 供应商原始五个摆放字段与预期一致 | 0 | 通过 |\n"
    ).encode("utf-8")


def _focus_fixture(tmp_path, monkeypatch, *, patch_hash=True):
    loft_smoke = _loft_smoke_module()
    import smoke

    root = tmp_path / "product"
    report = root / "docs" / "evidence" / "阶段3-23" / "冒烟记录.md"
    marker = root / "data" / "frontend-3-23-loft-once"
    recheck = root / "data" / "frontend-3-23-loft-recheck-once"
    ux = root / "data" / "frontend-3-23-loft-ux-once"
    focus = root / "data" / "frontend-3-23-loft-focus-once"
    raw = _three_success_record_bytes()
    report.parent.mkdir(parents=True, exist_ok=True)
    report.write_bytes(raw)
    marker.parent.mkdir(parents=True, exist_ok=True)
    marker.write_bytes(b"")
    recheck.write_bytes(b"")
    ux.write_bytes(b"")
    monkeypatch.setattr(smoke, "PRODUCT_ROOT", root)
    monkeypatch.setattr(loft_smoke, "REPORT", report)
    monkeypatch.setattr(loft_smoke, "MARKER", marker)
    monkeypatch.setattr(loft_smoke, "RECHECK_MARKER", recheck)
    monkeypatch.setattr(loft_smoke, "UX_MARKER", ux)
    monkeypatch.setattr(loft_smoke, "FOCUS_MARKER", focus)
    if patch_hash:
        monkeypatch.setattr(
            loft_smoke, "FOCUS_RECORD_SHA", hashlib.sha256(raw).hexdigest()
        )
    return loft_smoke, root, report, marker, recheck, ux, focus, raw


def test_loft_focus_constants_and_cli_are_mutually_exclusive(capsys):
    loft_smoke = _loft_smoke_module()
    assert loft_smoke.FOCUS_RECORD_SHA == LOFT_FOCUS_RECORD_SHA
    assert loft_smoke.FOCUS_LABEL == "选稿首次点击修正单独授权"
    assert loft_smoke.FOCUS_MARKER == (
        loft_smoke.PRODUCT_ROOT / "data" / "frontend-3-23-loft-focus-once"
    )
    parser = loft_smoke.build_parser()
    for other in (
        "--authorized-once",
        "--authorized-recheck-once",
        "--authorized-ux-once",
    ):
        with pytest.raises(SystemExit) as raised:
            parser.parse_args([other, "--authorized-focus-once"])
        assert raised.value.code == 2
        assert "not allowed with argument" in capsys.readouterr().err
    with pytest.raises(SystemExit) as raised:
        parser.parse_args(
            [
                "--authorized-once",
                "--authorized-recheck-once",
                "--authorized-ux-once",
                "--authorized-focus-once",
            ]
        )
    assert raised.value.code == 2
    assert "not allowed with argument" in capsys.readouterr().err
    default = parser.parse_args([])
    assert default.authorized_once is False
    assert default.authorized_recheck_once is False
    assert default.authorized_ux_once is False
    assert default.authorized_focus_once is False
    assert parser.parse_args(["--authorized-focus-once"]).authorized_focus_once is True
    assert parser.parse_args(["--authorized-recheck-once"]).authorized_recheck_once is True
    assert parser.parse_args(["--authorized-once"]).authorized_once is True
    assert parser.parse_args(["--authorized-ux-once"]).authorized_ux_once is True


def test_loft_focus_main_dispatches_only_requested_authorization(monkeypatch):
    loft_smoke = _loft_smoke_module()
    calls = []

    def fake_run(
        real,
        recheck=False,
        ux=False,
        *,
        ux_once=False,
        focus=False,
        focus_once=False,
    ):
        calls.append((real, recheck, ux or ux_once, focus or focus_once))
        return 0

    monkeypatch.setattr(loft_smoke, "run", fake_run)
    for argv in (
        [],
        ["--authorized-once"],
        ["--authorized-recheck-once"],
        ["--authorized-ux-once"],
        ["--authorized-focus-once"],
    ):
        with pytest.raises(SystemExit) as raised:
            loft_smoke.main(argv)
        assert raised.value.code == 0
    assert calls == [
        (False, False, False, False),
        (True, False, False, False),
        (True, True, False, False),
        (True, False, True, False),
        (True, False, False, True),
    ]


def test_loft_focus_default_offline_and_earlier_modes_keep_guards(tmp_path, monkeypatch):
    loft_smoke, root, report, marker, recheck, ux, focus, raw = _focus_fixture(
        tmp_path, monkeypatch
    )
    adapter_calls = _install_fake_loft_adapter(monkeypatch)
    assert loft_smoke.run(False) == 0
    assert adapter_calls == []
    assert report.read_bytes() == raw
    assert marker.read_bytes() == b"" and recheck.read_bytes() == b""
    assert ux.read_bytes() == b"" and not focus.exists() and not focus.is_symlink()
    with pytest.raises(RuntimeError):
        loft_smoke.run(True)
    with pytest.raises(RuntimeError):
        loft_smoke.run(True, recheck=True)
    with pytest.raises(RuntimeError):
        loft_smoke.run(True, ux=True)
    assert not focus.exists() and not focus.is_symlink()
    assert report.read_bytes() == raw
    with pytest.raises(RuntimeError):
        loft_smoke.run(False, focus=True)
    with pytest.raises(RuntimeError):
        loft_smoke.run(True, recheck=True, focus=True)
    with pytest.raises(RuntimeError):
        loft_smoke.run(True, ux=True, focus=True)
    assert adapter_calls == []


@pytest.mark.parametrize(
    "case",
    [
        "marker_missing",
        "marker_nonempty",
        "marker_symlink",
        "marker_directory",
        "recheck_missing",
        "recheck_nonempty",
        "recheck_symlink",
        "recheck_directory",
        "ux_missing",
        "ux_nonempty",
        "ux_symlink",
        "ux_directory",
        "report_missing",
        "report_symlink",
        "report_directory",
        "report_nonempty",
        "wrong_hash",
        "focus_flag_already_exists",
        "focus_flag_symlink",
        "focus_flag_directory",
    ],
)
def test_loft_focus_rejects_invalid_preconditions_or_existing_flag_before_call(
    case, tmp_path, monkeypatch
):
    loft_smoke, root, report, marker, recheck, ux, focus, raw = _focus_fixture(
        tmp_path, monkeypatch
    )
    targets = {"marker": marker, "recheck": recheck, "ux": ux}
    if case.endswith("_missing") and case.split("_")[0] in targets:
        targets[case.split("_")[0]].unlink()
    elif case.endswith("_nonempty") and case.split("_")[0] in targets:
        targets[case.split("_")[0]].write_bytes(b"used")
    elif case.endswith("_symlink") and case.split("_")[0] in targets:
        target = tmp_path / ("real-" + case)
        target.write_bytes(b"")
        targets[case.split("_")[0]].unlink()
        targets[case.split("_")[0]].symlink_to(target)
    elif case.endswith("_directory") and case.split("_")[0] in targets:
        targets[case.split("_")[0]].unlink()
        targets[case.split("_")[0]].mkdir()
    elif case == "report_missing":
        report.unlink()
    elif case == "report_symlink":
        target = tmp_path / "real-three-record.md"
        target.write_bytes(raw)
        report.unlink()
        report.symlink_to(target)
    elif case == "report_directory":
        report.unlink()
        report.mkdir()
    elif case == "report_nonempty":
        report.write_bytes(report.read_bytes() + b"| concurrent-row |\n")
    elif case == "wrong_hash":
        monkeypatch.setattr(loft_smoke, "FOCUS_RECORD_SHA", "0" * 64)
    elif case == "focus_flag_already_exists":
        focus.write_bytes(b"")
    elif case == "focus_flag_symlink":
        target = tmp_path / "real-focus-flag"
        target.write_bytes(b"")
        focus.symlink_to(target)
    elif case == "focus_flag_directory":
        focus.mkdir()
    settings_calls = _install_fake_loft_settings(loft_smoke, monkeypatch)
    adapter_calls = _install_fake_loft_adapter(monkeypatch)
    with pytest.raises(RuntimeError):
        loft_smoke.run(True, focus=True)
    assert settings_calls == []
    assert adapter_calls == []
    if case == "focus_flag_already_exists":
        assert focus.read_bytes() == b""
    elif case == "focus_flag_symlink":
        assert focus.is_symlink()
    elif case == "focus_flag_directory":
        assert focus.is_dir()
    else:
        assert not focus.exists() and not focus.is_symlink()
    if case not in ("report_missing", "report_symlink", "report_directory"):
        assert report.read_bytes() == raw or case == "report_nonempty"
    if case == "report_nonempty":
        assert report.read_bytes().endswith(b"| concurrent-row |\n")


def test_loft_focus_uses_pinned_three_record_sha_without_monkeypatch(tmp_path, monkeypatch):
    loft_smoke, root, report, marker, recheck, ux, focus, raw = _focus_fixture(
        tmp_path, monkeypatch, patch_hash=False
    )
    assert loft_smoke.FOCUS_RECORD_SHA == LOFT_FOCUS_RECORD_SHA
    settings_calls = _install_fake_loft_settings(loft_smoke, monkeypatch)
    adapter_calls = _install_fake_loft_adapter(monkeypatch)
    with pytest.raises(RuntimeError):
        loft_smoke.run(True, focus=True)
    assert settings_calls == [] and adapter_calls == []
    assert not focus.exists() and not focus.is_symlink()
    assert marker.read_bytes() == b"" and recheck.read_bytes() == b""
    assert ux.read_bytes() == b""
    assert report.read_bytes() == raw


@pytest.mark.parametrize("race", ["focus_flag", "report", "ux_marker"])
def test_loft_focus_rereads_preconditions_after_settings_before_call(
    race, tmp_path, monkeypatch
):
    loft_smoke, root, report, marker, recheck, ux, focus, raw = _focus_fixture(
        tmp_path, monkeypatch
    )
    target = tmp_path / "raced-focus-flag"
    target.write_bytes(b"")

    def mutate():
        if race == "focus_flag":
            focus.symlink_to(target)
        elif race == "report":
            report.write_bytes(report.read_bytes() + b"| concurrent-row |\n")
        else:
            ux.write_bytes(b"used")

    settings_calls = _install_fake_loft_settings(
        loft_smoke, monkeypatch, on_call=mutate
    )
    adapter_calls = _install_fake_loft_adapter(monkeypatch)
    assert loft_smoke.run(True, focus=True) == 1
    assert len(settings_calls) == 1
    assert adapter_calls == []
    if race == "focus_flag":
        assert focus.is_symlink() and target.read_bytes() == b""
        assert report.read_bytes() == raw
    elif race == "report":
        assert not focus.exists() and not focus.is_symlink()
        assert report.read_bytes().endswith(b"| concurrent-row |\n")
        assert "选稿首次点击修正单独授权" not in report.read_text(encoding="utf-8")
    else:
        assert not focus.exists() and not focus.is_symlink()
        assert ux.read_bytes() == b"used"
        assert report.read_bytes() == raw


def test_loft_focus_success_appends_once_preserves_existing_rows(tmp_path, monkeypatch, capsys):
    loft_smoke, root, report, marker, recheck, ux, focus, raw = _focus_fixture(
        tmp_path, monkeypatch
    )
    before_lines = raw.decode("utf-8").splitlines()
    settings_calls = _install_fake_loft_settings(loft_smoke, monkeypatch)
    adapter_calls = _install_fake_loft_adapter(monkeypatch)
    assert loft_smoke.run(True, focus=True) == 0
    out = capsys.readouterr().out
    assert "选稿首次点击修正单独授权" in out and "通过" in out
    assert len(adapter_calls) == 1
    call = adapter_calls[0]
    assert call["method"] == "POST" and call["path"] == "/chat/completions"
    assert call["files"] is None and call["data"] is None
    assert call["json_body"] == loft_smoke.instructions.payload(loft_smoke.MODEL, loft_smoke.TEXT)
    assert len(settings_calls) == 1
    settings_call = settings_calls[0]
    assert settings_call["real"] is True
    assert settings_call["marker"] == focus
    assert settings_call["report"] != report
    assert settings_call["report_existed"] is False
    assert settings_call["marker_existed"] is False
    for item in (marker, recheck, ux, focus):
        assert loft_smoke._is_regular_file(item) and item.stat().st_size == 0
    after_lines = report.read_text(encoding="utf-8").splitlines()
    assert after_lines[0] == before_lines[0]
    assert len(after_lines) == len(before_lines) + 1
    for old_line in before_lines:
        if old_line.startswith("| "):
            assert old_line in after_lines
    assert any(line == "- 产品：端侧 AI Studio" for line in after_lines)
    new_row = after_lines[-1]
    assert "选稿首次点击修正单独授权" in new_row
    assert "| 通过 |" in new_row
    assert "| 0 |" in new_row
    after_content = report.read_bytes()
    with pytest.raises(RuntimeError):
        loft_smoke.run(True, focus=True)
    assert len(adapter_calls) == 1
    assert len(settings_calls) == 1
    assert report.read_bytes() == after_content
    for item in (marker, recheck, ux):
        assert item.stat().st_size == 0


def test_loft_focus_failure_consumes_once_record_and_never_resends(tmp_path, monkeypatch):
    loft_smoke, root, report, marker, recheck, ux, focus, raw = _focus_fixture(
        tmp_path, monkeypatch
    )
    before_lines = raw.decode("utf-8").splitlines()
    settings_calls = _install_fake_loft_settings(loft_smoke, monkeypatch)
    adapter_calls = _install_fake_loft_adapter(monkeypatch, reply="{}")
    assert loft_smoke.run(True, focus=True) == 1
    assert len(adapter_calls) == 1
    assert len(settings_calls) == 1
    for item in (marker, recheck, ux, focus):
        assert loft_smoke._is_regular_file(item) and item.stat().st_size == 0
    after_lines = report.read_text(encoding="utf-8").splitlines()
    assert after_lines[0] == before_lines[0]
    assert len(after_lines) == len(before_lines) + 1
    for old_line in before_lines:
        if old_line.startswith("| "):
            assert old_line in after_lines
    new_row = after_lines[-1]
    assert "选稿首次点击修正单独授权" in new_row
    assert "| 失败 |" in new_row
    assert "不重发" in new_row
    after_content = report.read_bytes()
    with pytest.raises(RuntimeError):
        loft_smoke.run(True, focus=True)
    assert len(adapter_calls) == 1
    assert len(settings_calls) == 1
    assert report.read_bytes() == after_content


def test_loft_focus_revalidates_before_commit_and_fails_closed(
    tmp_path, monkeypatch, capsys
):
    loft_smoke, root, report, marker, recheck, ux, focus, raw = _focus_fixture(
        tmp_path, monkeypatch
    )
    settings_calls = _install_fake_loft_settings(loft_smoke, monkeypatch)

    def mutate_record():
        report.write_bytes(report.read_bytes() + b"| concurrent-change |\n")

    adapter_calls = _install_fake_loft_adapter(monkeypatch, on_request=mutate_record)
    assert loft_smoke.run(True, focus=True) == 1
    out = capsys.readouterr().out
    assert "提交前一次性检查未通过" in out
    assert len(adapter_calls) == 1
    assert len(settings_calls) == 1
    assert loft_smoke._is_regular_file(focus) and focus.stat().st_size == 0
    assert marker.stat().st_size == 0 and recheck.stat().st_size == 0
    assert ux.stat().st_size == 0
    content = report.read_text(encoding="utf-8")
    assert content.endswith("| concurrent-change |\n")
    assert "选稿首次点击修正单独授权" not in content

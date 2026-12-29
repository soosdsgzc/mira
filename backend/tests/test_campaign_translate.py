"""Text-only translation is separately authorized. There is no network in this suite."""
from __future__ import annotations

import json
import secrets

import pytest
from pydantic import ValidationError

from app.core.errors import AppError
from app.core.timeutil import new_id
from app.services import campaign_translate as service
from app.services.campaign_ops import check_pair
from app.services.campaign_types import TextBrief, TextOrder
from app.services.usage import current_usage
from app.services.workdesk import Workdesk

ROOT = "/api/v1/studio-batch/campaign-translations"
ONE = {"texts": ["柔和香气"], "locale": "en"}


@pytest.fixture
def local(app, client, auth, monkeypatch):
    client.headers.update(auth)
    settings = app.state.workdesk.settings
    settings.model_mode = "api"
    settings.api_key = secrets.token_hex(22)
    settings.api_base_url = "https://api.deepseek.com"
    settings.api_vlm_model = "deepseek-flash"
    calls = []
    def send(self, method, **kw):
        assert method == "POST"
        calls.append(kw["json_body"])
        return {
            "usage": {"prompt_tokens": 111, "completion_tokens": 22},
            "choices": [{"message": {"content": json.dumps({"translations": ["Gentle Aroma"]})}}],
        }
    monkeypatch.setattr(service.CloudApiModelAdapter, "_request_json", send)
    return client, settings, calls


def order(c, brief=ONE):
    quote = c.post(ROOT + "/quote", json=brief).raise_for_status().json()
    assert quote["available"] and 0 < quote["estimate"] < .10
    return dict(confirmed=True, brief=brief, request_id=new_id(), model=quote["model"],
                digest=quote["digest"], estimate=quote["estimate"])


def test_confirmation_precedes_one_text_request(app, local):
    c, settings, calls = local
    req = order(c)
    assert not calls
    for change in [{"estimate": 0}, {"model": "unknown"}, {"confirmed": False},
                   {"brief": {**ONE, "locale": "fr"}}, {"digest": "0"*64}]:
        assert c.post(ROOT, json={**req, **change}).status_code == 409
    assert c.post(ROOT, json={**req, "images": ["x"]}).status_code == 422
    assert not calls
    first = c.post(ROOT, json=req)
    assert first.status_code == 202 and first.json()["status"] == "queued"
    current = c.get(ROOT+"/"+req["request_id"]).raise_for_status().json()
    assert current["status"] == "succeeded" and current["translations"] == ["Gentle Aroma"]
    assert c.post(ROOT, json=req).json() == current
    assert c.post(ROOT, json={**req, "brief": {**ONE,"locale":"ko"}}).status_code == 409
    assert len(calls) == 1
    body = calls[0]
    assert body["messages"][0]["content"] == service.SYSTEM
    assert len(body["messages"]) == 2
    assert json.loads(body["messages"][1]["content"]) == {"source": ONE["texts"], "target": "英语"}
    assert all(isinstance(m["content"], str) for m in body["messages"])
    assert settings.api_key not in json.dumps([body, current])
    use = current_usage(app.state.db, settings)
    assert use.counts.vlm_calls == 1 and use.counts.image_units == 0 and use.spent_cny > 0
    assert service.result(Workdesk(settings).get("translation", req["request_id"])).model_dump() == current


def test_budget_and_unsafe_fields_fail_before_sending(local):
    c, settings, calls = local
    req = order(c)
    settings.monthly_budget_cny = .01
    assert c.post(ROOT, json=req).status_code == 402
    settings.monthly_budget_cny = 1
    assert c.post(ROOT, json=order(c, {"texts": ["全网最低"],"locale":"ja"})).status_code == 422
    assert not calls
    settings.api_base_url = "https://example.invalid"
    assert not c.post(ROOT+"/quote", json=ONE).json()["available"]
    assert c.post(ROOT, json=req).status_code == 503 and not calls
    assert c.get(ROOT+"/"+new_id()).status_code == 404


def test_in_flight_translation_coalesced_and_never_auto_resent(local, app):
    c, settings, calls = local
    req = TextOrder.model_validate(order(c))
    desk, db = app.state.workdesk, app.state.db
    job, spawn = service.enqueue(desk, db, req)
    assert spawn and not calls
    other, spawn = service.enqueue(desk, db, req.model_copy(update={"request_id":new_id()}))
    assert not spawn and other.id == job.id
    with pytest.raises(AppError):
        service.enqueue(desk, db, TextOrder.model_validate(order(c, {**ONE, "locale":"es"})))
    restarted = Workdesk(settings)
    assert service.result(restarted.get("translation", job.id)).status == "interrupted"
    service.execute(restarted, db, job.id)
    assert not calls and not service.enqueue(restarted, db, req)[1]


@pytest.mark.parametrize("failure", ["init","down","empty","too_many","missing_usage","extra_keys","numbers","forbidden"])
def test_model_output_errors_do_not_retry_or_leak_content(local, monkeypatch, failure):
    c, _, calls = local
    def model(*args, **kw):
        calls.append("attempt")
        if failure in ("init","down"):
            raise RuntimeError("sensitive-provider-payload")
        body = {"translations": {"empty": [], "too_many": ["a","b"], "numbers":["50 mL"],
                                 "forbidden":["全网最低"]}.get(failure, ["something"])}
        if failure == "extra_keys":
            body["secret"] = "sensitive-provider-payload"
        return {"choices":[{"message":{"content":json.dumps(body)}}],
                "usage": {} if failure=="missing_usage" else {"prompt_tokens":123,"completion_tokens":33}}
    monkeypatch.setattr(service.CloudApiModelAdapter, "__init__" if failure=="init" else "_request_json", model)
    req = order(c)
    assert c.post(ROOT, json=req).status_code == 202
    failed = c.post(ROOT, json=req).json()
    assert failed["status"] == "failed" and failed["translations"] == [] and len(calls) == 1
    assert "sensitive" not in str(failed) and "计费" in failed["error"]


@pytest.mark.parametrize("lang", ["zh","en","ja","ko","fr","es","de"])
def test_offline_glossary_reserves_unmatched_lines(client, auth, lang):
    quote = client.post(ROOT+"/quote", headers=auth, json={"texts":["新品上市","用户特别命名"],"locale":lang})
    data = quote.raise_for_status().json()
    assert not data["available"] and data["estimate"] == 0 and data["offline"][0] and data["offline"][1] == ""
    with pytest.raises(ValidationError):
        TextBrief(texts=["a","a"], locale=lang)


@pytest.mark.parametrize("original,bad", [
    ("温润 50 ml", "Glow 50 g"), ("柔和香气", "Scent 1"), ("X-10 清洁","Care Y-10"), ("X-10 清洁","Care ZX-10"), ("¥20 限时", "$20"),
    ("15% 优惠", "15 off"), ("2.0 L", "2 L"), ("10瓶 50 ml", "10 bottles 50 kg"),
])
def test_value_changes_rejected(original, bad):
    with pytest.raises(AppError):
        check_pair(original, bad)
    check_pair("香气 50 毫升", "Scent 50 ml")
    check_pair("香气 50ml", "Scent 50 ml")
    check_pair("香气 50 毫升", "Scent 50ml")
    check_pair("网纱 A-5 ¥168","Mesh A-5 ¥168")

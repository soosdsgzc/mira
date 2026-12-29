"""Structured suggestions are always advisory. Test clients can never contact a provider."""

from . import ADAPTER_VALUE

import json
from dataclasses import replace

import pytest
from app.core.timeutil import new_id
from app.services.launch import intent
from app.services.series import instructions

from tests.test_series_import import SERIES, ok, ui

TEXT = "选择第二版样片，保留主图，只补场景图、详情首屏和上架文案。"


def test_local_suggestion(ui):
    q = ok(ui.post(SERIES + "intent/quote", json={"text": TEXT}))
    assert not q["available"] and not q["estimate"]
    assert q["local"] == {"sample": 2, "photos": ["scene"], "sections": ["hero"], "listing": True}
    assert instructions.local("保留主图，不要文案，只补商品规格").sections == ["specs"]
    assert instructions.local("保留主图，不要文案，只补商品规格").listing is False


@pytest.mark.parametrize("case", ["ok", "malformed", "extra", "units", "init", "timeout", "repeated"])
def test_response_and_limits(ui, app, monkeypatch, case):
    desk = app.state.workdesk
    desk.settings = replace(
        desk.settings,
        model_mode="api",
        api_key=ADAPTER_VALUE,
        api_vlm_model="local-test",
        api_base_url="https://api.deepseek.com",
    )
    calls = []

    class Dummy:
        def __init__(self, cfg):
            if case == "init":
                raise ValueError()
            self.settings = cfg
            self.base_url = cfg.api_base_url
            self.provider = "test"

        @property
        def api_key(self):
            return self.settings.api_key

        def _request_json(self, method, **kw):
            calls.append(kw["json_body"])
            if case == "timeout":
                raise TimeoutError()
            result = dict(sample=3, photos=["hero", "scene"], sections=["hero"], listing=True)
            if case == "extra":
                result["price"] = "100"
            if case == "repeated":
                result["sections"] = ["hero", "hero"]
            body = json.dumps(result) if case != "malformed" else "incorrect"
            return {
                "usage": {} if case == "units" else {"prompt_tokens": 123, "completion_tokens": 15},
                "choices": [{"message": {"content": body}}],
            }

    monkeypatch.setattr(intent, "CloudApiModelAdapter", Dummy)
    url = SERIES + "intent"
    q = ok(ui.post(url + "/quote", json={"text": TEXT}))
    assert not calls and 0 < q["estimate"] < 0.1
    body = dict(
        confirmed=True,
        request_id=new_id(),
        model=q["model"],
        text=TEXT,
        digest=q["digest"],
        estimate=q["estimate"],
    )
    assert ui.post(url, json={**body, "confirmed": False}).status_code == 409
    assert ui.post(url, json={**body, "estimate": 0.099}).status_code == 409
    assert ui.post(url, json={**body, "text": "换成别的"}).status_code == 409
    assert not calls
    assert ok(ui.post(url, json=body))["status"] == "queued"
    approved = ok(ui.get(url + "/" + body["request_id"]))
    assert approved == ok(ui.post(url, json=body))
    assert calls == ([] if case == "init" else [instructions.payload("local-test", TEXT)])
    if case == "ok":
        assert approved["suggestion"] == q["local"] and approved["status"] == "succeeded"
    else:
        assert approved["status"] == "failed" and not approved["suggestion"]
    assert not desk.recent("series_project")


@pytest.mark.parametrize(
    "text,sample,photos,sections,listing",
    [
        ("用第二版暖白背景，保留已通过的主图，只补场景图和详情首屏", 2, ["scene"], ["hero"], False),
        ("主图和详情首屏不要改，补上架文案", 0, [], [], True),
        ("补场景图，保留详情页和文案", 0, ["scene"], [], False),
        ("保留主图、场景图和文案，只补详情页首屏", 0, [], ["hero"], False),
        ("不要第二版，用第三版，主图保留", 3, [], [], False),
        ("保留主图，补商品规格图和商品规格模块", 0, ["spec"], ["specs"], False),
        ("场景图、详情首屏和文案照旧，做白底图", 0, ["white"], [], False),
        ("用第 2 版，主图别碰，文案也不动，补材质特写和核心卖点", 2, [], ["benefits", "detail"], False),
        ("已通过的主图不用改，做第1版，补细节图和详情页", 1, ["detail"], list(instructions.SECTION), False),
    ],
)
def test_grouped_series_instructions(text, sample, photos, sections, listing):
    s = instructions.local(text)
    assert (s.sample, s.photos, s.sections, s.listing) == (sample, photos, sections, listing)


def test_model_cannot_override_protected_photos_sections_or_declined_samples():
    parsed = instructions.Suggestion(
        sample=2, photos=["hero", "scene", "detail"], sections=["hero", "benefits"], listing=True
    )
    x = instructions.constrain("不要第二版。保留已通过的主图、详情首屏和上架文案，只补场景图", parsed)
    assert x == instructions.Suggestion(sample=0, photos=["scene"], sections=[], listing=False)

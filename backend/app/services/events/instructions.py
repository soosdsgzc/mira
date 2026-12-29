"""Classify a creative brief. Money and dates are never chosen by the model."""

import re
from typing import Literal

from app.services.launch import intent
from app.services.workdesk import Strict

SYSTEM = (
    "只分类活动排版要求。只返回 JSON 对象，禁止附带文字、商品、金额、日期或其他字段。"
    "layout 为整数，主次错落 0，并排陈列 1，留白叙事 2，没提到 0。"
    "scene 为整数，暖白石台 0，冰川蓝 1，绯红丝绒 2，银白柔光 3，未指定 0。"
    "teaser 表示是否需要预热海报，sale 表示是否需要开售海报，均为布尔值。四个字段全部必填。"
)


class Suggestion(Strict):
    layout: Literal[0, 1, 2]
    scene: Literal[0, 1, 2, 3]
    teaser: bool
    sale: bool


class Quote(intent.IntentQuote):
    local: Suggestion


class Result(intent.Result):
    suggestion: Suggestion | None = None


def local(text):
    text = re.sub(r"(?:别|不要|不做|取消|无需)[^，。；,;]*", "", text)
    return Suggestion(
        layout=1 if "并排" in text else 2 if "留白" in text else 0,
        scene=1
        if re.search("冰川|冰蓝", text)
        else 2
        if re.search("绯红|丝绒", text)
        else 3
        if re.search("银白|柔光", text)
        else 0,
        teaser="预热" in text,
        sale="开售" in text,
    )


def payload(model, text):
    body = intent.payload(model, text)
    body["messages"][0]["content"] = SYSTEM
    return body


SPEC = intent.Interpreter(
    "event_intent", Suggestion, Quote, Result, local, payload, lambda text, v: v
)

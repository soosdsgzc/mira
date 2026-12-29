from __future__ import annotations

import json
from dataclasses import dataclass
from functools import lru_cache
from pathlib import Path
from typing import Any

from app.core.errors import AppError

KNOWLEDGE_DIR = Path(__file__).resolve().parents[1] / "knowledge"


@dataclass(frozen=True)
class ChannelSpec:
    key: str
    slug: str
    label: str
    width: int
    height: int


@lru_cache(maxsize=1)
def _load_channels_raw() -> dict[str, Any]:
    with open(KNOWLEDGE_DIR / "channel_specs.json", "r", encoding="utf-8") as fh:
        return json.load(fh)


@lru_cache(maxsize=1)
def load_channels() -> tuple[ChannelSpec, ...]:
    data = _load_channels_raw()
    return tuple(
        ChannelSpec(
            key=item["key"],
            slug=item["slug"],
            label=item["label"],
            width=int(item["width"]),
            height=int(item["height"]),
        )
        for item in data["channels"]
    )


@lru_cache(maxsize=1)
def get_channel_map() -> dict[str, ChannelSpec]:
    return {spec.key: spec for spec in load_channels()}


def get_channel(key: str) -> ChannelSpec:
    spec = get_channel_map().get(key)
    if spec is None:
        raise AppError(422, "UNSUPPORTED_CHANNEL", f"不支持的渠道规格：{key}")
    return spec


@lru_cache(maxsize=1)
def load_compliance_wordlist() -> dict[str, Any]:
    with open(KNOWLEDGE_DIR / "compliance_words.json", "r", encoding="utf-8") as fh:
        return json.load(fh)


@lru_cache(maxsize=1)
def load_prompt_templates() -> dict[str, Any]:
    with open(KNOWLEDGE_DIR / "prompt_templates.json", "r", encoding="utf-8") as fh:
        return json.load(fh)


@lru_cache(maxsize=1)
def load_scene_templates() -> list[dict[str, Any]]:
    with open(KNOWLEDGE_DIR / "scenes.json", "r", encoding="utf-8") as fh:
        data = json.load(fh)
    return list(data.get("scenes", []))


@lru_cache(maxsize=1)
def load_suite_templates() -> list[dict[str, Any]]:
    with open(KNOWLEDGE_DIR / "suite_templates.json", "r", encoding="utf-8") as fh:
        data = json.load(fh)
    return list(data.get("templates", []))


def get_suite_template(suite_id: str) -> dict[str, Any]:
    for template in load_suite_templates():
        if template.get("id") == suite_id:
            return template
    raise AppError(404, "SUITE_TEMPLATE_NOT_FOUND", "套图模板不存在")

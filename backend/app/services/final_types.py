"""Contracts for SKU-scoped, ordered, explicitly approved image sets."""

from __future__ import annotations

from typing import Literal

from pydantic import Field, model_validator

from app.services.catalog_types import MAX_PICKS, CatalogCartWrite, CatalogShot
from app.services.pricing_rules import PriceCheck
from app.services.workdesk import RecordKey, Strict


class FinalQuery(Strict):
    query: str = Field(default="", max_length=300)
    filter: Literal["all", "open", "ready", "review"] = "all"
    focus: RecordKey | None = None
    offset: int = Field(default=0, ge=0)
    limit: int = Field(default=40, ge=1, le=100)


class FinalSummary(Strict):
    id: RecordKey
    sku: str
    name: str
    approved: int
    count: int
    revision: int
    updated: str
    state: Literal["open", "ready", "review"]
    cover: CatalogShot | None
    target: str
    saved_target: str
    issues: int


class FinalPage(Strict):
    total: int
    offset: int
    counts: dict[str, int]
    items: list[FinalSummary]
    focus: RecordKey | None
    limit: int = MAX_PICKS


class FinalChoice(Strict):
    shot: CatalogShot
    check: PriceCheck
    available: bool


class FinalLine(Strict):
    shot: CatalogShot
    issue: Literal["", "withdrawn", "changed", "missing"]
    current: FinalChoice | None


class FinalDetail(Strict):
    item: FinalSummary
    lines: list[FinalLine]
    choices: list[FinalChoice]
    offset: int
    limit: int = MAX_PICKS


class FinalWrite(CatalogCartWrite):
    target: str = Field(max_length=32)
    confirmed: bool
    clear: bool = False

    @model_validator(mode="after")
    def require_explicit_clear(self):
        if bool(self.items) == self.clear:
            raise ValueError("请选择主图，解除定稿时必须单独确认")
        return self


class FinalVersion(Strict):
    id: RecordKey
    revision: int = Field(ge=1)


class FinalStart(Strict):
    request_id: RecordKey
    plans: list[FinalVersion] = Field(min_length=1, max_length=MAX_PICKS)

    @model_validator(mode="after")
    def distinct(self):
        if len({p.id for p in self.plans}) != len(self.plans):
            raise ValueError("同一货号不能重复交付")
        return self

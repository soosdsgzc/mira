"""Contracts for local, SKU-scoped prices and revision-bound copy previews."""

from __future__ import annotations

from typing import Literal

from pydantic import Field, model_validator

from app.services.campaign_types import JobState
from app.services.catalog_types import MAX_PICKS, CatalogCartWrite, CatalogReference, CatalogShot
from app.services.pricing_rules import PriceCheck
from app.services.workdesk import RecordKey, SourceKey, Strict

MAX_SHEET = 64000


class PriceRow(Strict):
    sku: str
    name: str
    shot: CatalogShot | None
    check: PriceCheck
    editable_target: bool


class PriceQuery(Strict):
    query: str = Field(default="", max_length=300)
    filter: Literal["all", "change", "matched", "manual", "unset", "archived"] = "all"
    offset: int = Field(default=0, ge=0)
    limit: int = Field(default=40, ge=1, le=100)


class PricePage(Strict):
    revision: int
    updated: str
    targets: int
    total: int
    counts: dict[str, int]
    items: list[PriceRow]


class PriceInput(Strict):
    sku: str = Field(min_length=1, max_length=100)
    price: str | None = Field(max_length=32)


class PriceDraft(Strict):
    revision: int = Field(ge=0)
    entry: PriceInput | None = None
    sheet: str | None = Field(default=None, min_length=1, max_length=MAX_SHEET)

    @model_validator(mode="after")
    def one_source(self):
        if (self.entry is None) == (self.sheet is None):
            raise ValueError("请手填一件商品或导入一份价格表")
        return self


class PriceSave(PriceDraft):
    confirmed: bool
    request_id: RecordKey
    proof: SourceKey


class PriceImpact(Strict):
    sku: str
    name: str
    before: str
    after: str
    approved: int
    changes: int
    manual: int


class PricePreview(Strict):
    revision: int
    proof: SourceKey
    changed: int
    items: list[PriceImpact]


class PriceSaved(Strict):
    revision: int
    changed: int


class PricePick(Strict):
    ref: CatalogReference
    item: CatalogShot
    check: PriceCheck
    valid: bool


class PriceJob(Strict):
    id: RecordKey
    name: str
    proof: SourceKey
    updated: str
    status: JobState


class PricePicks(Strict):
    revision: int
    price_revision: int
    proof: SourceKey
    limit: int = MAX_PICKS
    lines: list[PricePick]
    latest: PriceJob | None = None


class PickWrite(CatalogCartWrite):
    price_revision: int = Field(ge=0)


class PriceCopy(Strict):
    request_id: RecordKey
    proof: SourceKey
    confirmed: bool

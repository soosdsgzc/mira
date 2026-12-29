"""Validated contracts for local multi-format deliveries. Paths are server-only."""
from __future__ import annotations

from typing import Literal

from pydantic import Field, model_validator

from app.services.template_models import ComplianceCheckOut
from app.services.pricing_rules import PriceCheck
from app.services.workdesk import RecordKey, SourceKey, Strict

Status = Literal["queued", "checking", "ready", "blocked", "packing", "succeeded", "failed",
                 "cancelled", "interrupted"]
WarningCode = Literal["crop", "upscale", "flatten", "price", "sku", "duplicate", "quality"]
MAX_FILES = 1200
MAX_BYTES = 512 * 1024**2


class DeliverySize(Strict):
    name: str = Field(min_length=1, max_length=24, pattern=r"^[^\x00-\x1f\x7f/\\]+$")
    width: int = Field(ge=64, le=4096)
    height: int = Field(ge=64, le=4096)

    @model_validator(mode="after")
    def label(self):
        if not self.name.strip():
            raise ValueError("请给规格命名")
        return self


class DeliverySettings(Strict):
    targets: list[DeliverySize] = Field(min_length=1, max_length=6)
    format: Literal["png", "jpg", "webp"] = "jpg"
    quality: int = Field(default=92, ge=60, le=100)
    limit_kb: int = Field(default=0, ge=0, le=20000)
    paper: str = Field(default="#ffffff", pattern=r"^#[a-fA-F0-9]{6}$")
    transparent: bool = False
    fit: Literal["contain", "cover"] = "contain"
    x: float = Field(default=0.5, ge=0, le=1)
    y: float = Field(default=0.5, ge=0, le=1)

    @model_validator(mode="after")
    def valid(self):
        if len({(t.width, t.height) for t in self.targets}) != len(self.targets):
            raise ValueError("相同宽高只需一个规格")
        if self.transparent and self.format == "jpg":
            raise ValueError("JPG 不支持透明背景")
        return self


class NewDelivery(Strict):
    request_id: RecordKey
    selection_id: RecordKey
    revision: int = Field(ge=1)
    candidate_ids: list[RecordKey] = Field(min_length=1, max_length=1200)
    settings: DeliverySettings

    @model_validator(mode="after")
    def valid(self):
        if len(set(self.candidate_ids)) != len(self.candidate_ids):
            raise ValueError("重复成片")
        if len(self.candidate_ids) * len(self.settings.targets) > MAX_FILES:
            raise ValueError("每次最多交付 1200 张，请分批")
        return self


class DeliveryConfirm(Strict):
    proof: SourceKey
    confirmed: bool
    accept_warnings: bool = False
    accept_prices: bool = False


class DeliveryFile(Strict):
    id: RecordKey
    status: Literal["succeeded"] = "succeeded"
    size: int = Field(gt=0)
    sha256: SourceKey
    file_url: str
    download_name: str
    product: int
    count: int


class DeliveryItem(Strict):
    final_position: int | None = Field(default=None, ge=1)
    number: int
    candidate_id: RecordKey
    original_index: int
    source_width: int
    source_height: int
    source_sha256: SourceKey
    product: int
    folder: str
    sku: str
    title: str
    price: str
    price_check: PriceCheck | None = None
    shot: str
    language: str
    color: str
    target: int
    width: int
    height: int
    filename: str
    size: int
    sha256: SourceKey
    quality: int | None
    warnings: list[WarningCode]
    error: str


class DeliverySummary(Strict):
    id: RecordKey
    from_catalog: bool = False
    from_finals: bool = False
    price_reviews: int = 0
    selection_id: RecordKey
    name: str
    revision: int
    status: Status
    created: str
    updated: str
    done: int
    total: int
    products: int
    image_bytes: int
    warnings: int
    blocked: int
    error: str
    error_code: str
    settings: DeliverySettings


class DeliveryDetail(DeliverySummary):
    prices_changed: bool = False
    finals_changed: bool = False
    candidate_ids: list[RecordKey]
    proof: str
    items: list[DeliveryItem]
    compliance: ComplianceCheckOut | None
    files: list[DeliveryFile]


class DeliveryList(Strict):
    items: list[DeliverySummary]
    more: bool

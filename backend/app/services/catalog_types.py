"""Public, pathname-free contracts for the local product center."""

from __future__ import annotations

from typing import Literal

from pydantic import Field, model_validator

from app.services.campaign_types import MAX_FRAMES
from app.services.delivery_types import DeliveryFile, DeliverySize
from app.services.workdesk import RecordKey, SourceKey, Strict

MAX_PICKS = MAX_FRAMES
Action = Literal["campaign", "delivery"]
Filter = Literal["all", "approved", "delivered", "prices", "names", "grouped", "archived", "drafts"]


class CatalogReference(Strict):
    selection_id: RecordKey
    revision: int = Field(ge=1)
    candidate_id: RecordKey
    sha256: SourceKey


class CatalogShot(Strict):
    ref: CatalogReference
    unit: RecordKey
    name: str
    sku: str
    price: str
    source: Literal["campaign", "template_draft", "batch_job"]
    source_id: str
    batch: str
    updated: str
    width: int
    height: int
    shot: str
    language: str
    color: str
    note: str
    editable: bool


class LaunchDeliveryLink(Strict):
    plan: RecordKey
    mode: Literal["full", "delta"]
    cover: RecordKey | None = None
    index: int = Field(ge=0, default=0)


class CatalogDelivery(Strict):
    id: RecordKey
    updated: str
    name: str
    number: int
    count: int
    format: Literal["jpg", "webp", "png"]
    targets: list[DeliverySize]
    skus: list[str]
    prices: list[str]
    files: list[DeliveryFile]
    launch: LaunchDeliveryLink | None = None


class CatalogProduct(Strict):
    id: RecordKey
    name: str
    names: list[str]
    skus: list[str]
    prices: list[str]
    updated: str
    batches: int
    approved: int
    delivered: int
    aliases: int
    similar: int
    cover: CatalogShot | None
    pinned: bool = False
    has_profile: bool = False
    reference: SourceKey | None = None
    latest: CatalogDelivery | None


class CatalogFocus(Strict):
    selection_id: RecordKey
    candidate_id: RecordKey


class CatalogDeliveryFocus(Strict):
    delivery_id: RecordKey
    product: int = Field(ge=1)


class CatalogSearch(Strict):
    include_profiles: bool = False
    focus: RecordKey | CatalogFocus | CatalogDeliveryFocus | None = None
    query: str = Field(default="", max_length=300)
    filter: Filter = "all"
    sort: Literal["recent", "name", "count"] = "recent"
    offset: int = Field(ge=0, default=0)
    limit: int = Field(ge=1, le=100, default=36)


class CatalogPage(Strict):
    items: list[CatalogProduct]
    focus: RecordKey | None
    focus_index: int = Field(default=0, ge=0)
    offset: int
    total: int
    counts: dict[str, int]
    revision: int


class CatalogDetail(Strict):
    item: CatalogProduct
    revision: int
    shots: list[CatalogShot]
    deliveries: list[CatalogDelivery]
    matches: list[CatalogProduct]
    members: list[CatalogProduct]


class CatalogGroupChange(Strict):
    request_id: RecordKey
    revision: int = Field(ge=0)
    id: RecordKey
    other: RecordKey | None = None
    confirmed: bool


class CatalogGrouping(Strict):
    id: RecordKey
    revision: int


class CatalogCartWrite(Strict):
    revision: int = Field(ge=0)
    items: list[CatalogReference] = Field(max_length=MAX_PICKS)

    @model_validator(mode="after")
    def distinct(self):
        if len({(i.selection_id, i.candidate_id) for i in self.items}) != len(self.items):
            raise ValueError("同一张稿件只能选择一次")
        return self


class CatalogLine(Strict):
    ref: CatalogReference
    item: CatalogShot
    valid: bool


class CatalogCart(Strict):
    revision: int
    lines: list[CatalogLine]
    limit: int = MAX_PICKS


class CatalogStart(Strict):
    request_id: RecordKey
    revision: int = Field(ge=1)
    action: Action


class CatalogReceipt(Strict):
    id: RecordKey
    action: Action
    count: int
    name: str
    campaign_id: RecordKey | None = None

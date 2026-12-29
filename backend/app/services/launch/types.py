"""Wire formats shared by the launch board, local planners and renderers."""

from __future__ import annotations

from typing import Annotated, Literal

from pydantic import Field, field_validator, model_validator

from app.services.catalog_types import CatalogReference, CatalogShot
from app.services.delivery_types import DeliverySettings, DeliverySize
from app.services.detail_pages import Kind, Page
from app.services.pricing_rules import normalize, safe_sku
from app.services.workdesk import Listing, RecordKey, Source, SourceKey, Strict

Key = Annotated[str, Field(pattern=r"^[a-z][a-z0-9_-]{0,31}$")]
Name = Annotated[str, Field(min_length=1, max_length=120, pattern=r"\S")]
SlotName = Annotated[str, Field(min_length=1, max_length=24, pattern=r"^[^\x00-\x1f/\\]+$")]
PhotoKind = Literal["hero", "white", "scene", "detail", "selling", "spec", "custom"]
Role = Literal["title", "selling", "price"]
Stage = Literal["missing", "review", "ready"]
REV = Annotated[int, Field(ge=0)]
Step = Literal["all", "ready", "missing", "review"]
# A product can appear in several storefronts, but a single pack must fit the
# local renderer and the existing download bridge.
MAX_UNITS = 30


class Slot(Strict):
    key: Key
    label: SlotName
    kind: PhotoKind
    scene: str = Field(default="", max_length=260)


def basic_sizes():
    return DeliverySettings(targets=[DeliverySize(name="方形图", width=800, height=800)])


def basic_slots():
    return [Slot(key="main", label="主图", kind="hero"), Slot(key="scene", label="场景图", kind="scene")]


class Scheme(Strict):
    name: Name
    language: SlotName = "简体中文"
    slots: list[Slot] = Field(default_factory=basic_slots, min_length=1, max_length=12)
    copy_required: bool = True
    sections: list[Kind] = Field(default_factory=lambda: ["hero"], max_length=5)
    mode: Literal["long", "sections", "both"] = "sections"
    sizes: DeliverySettings = Field(default_factory=basic_sizes)
    style: str = Field(default="", max_length=240)

    @model_validator(mode="after")
    def validate_plan(self):
        if not self.name.strip() or not self.language.strip() or any(not s.label.strip() for s in self.slots):
            raise ValueError("请填写店铺方案、语言和图位名称")
        if (
            self.slots[0].key != "main"
            or self.slots[0].kind != "hero"
            or any(s.kind == "hero" for s in self.slots[1:])
        ):
            raise ValueError("第一个图位必须是唯一的主图")
        if len({s.key for s in self.slots}) != len(self.slots) or len(
            {s.label.strip() for s in self.slots}
        ) != len(self.slots):
            raise ValueError("图位编号或名称不能重复")
        if len(self.sections) != len(set(self.sections)):
            raise ValueError("请勿重复选择相同的详情模块")
        return self


class PlanRead(Strict):
    id: RecordKey
    revision: REV
    scheme: Scheme


class PlanWrite(Strict):
    revision: REV
    scheme: Scheme
    confirmed: bool


class Card(Strict):
    sku: str = Field(min_length=1, max_length=100)
    name: Name
    selling: str = Field(default="", max_length=300)
    facts: str = Field(default="", max_length=300)
    photos: list[Source] = Field(default_factory=list, max_length=6)

    @field_validator("sku")
    @classmethod
    def identifier(cls, v):
        if not safe_sku(v.strip()):
            raise ValueError("请填写不含公式或控制符的货号")
        return v.strip()

    @field_validator("photos")
    @classmethod
    def refs(cls, v):
        if len({p.key for p in v}) != len(v):
            raise ValueError("同一张参考图只需选择一次")
        return v


class CardWrite(Strict):
    revision: REV
    card: Card
    confirmed: bool


class CardRead(Strict):
    id: RecordKey
    revision: REV
    card: Card


class Mark(Strict):
    role: Role
    text: str = Field(min_length=1, max_length=100, pattern=r"\S")


class Art(Strict):
    ref: CatalogReference | None = None
    media: SourceKey | None = None
    mark: Mark | None = None
    edits: dict[Role, Annotated[str, Field(min_length=1, max_length=300)]] = Field(default_factory=dict)

    @model_validator(mode="after")
    def one_source(self):
        if bool(self.ref) == bool(self.media) or (self.edits and not self.ref):
            raise ValueError("请为每个图位选一张有效通过稿或本机素材")
        return self

    def digest(self) -> str:
        return self.ref.sha256 if self.ref else self.media


class StoreEdition(Strict):
    title: Name
    selling: str = Field(default="", max_length=300)
    price: str = Field(default="", max_length=32)
    images: dict[Key, Art] = Field(default_factory=dict, max_length=12)
    listing: Listing | None = None
    page: Page | None = None

    @field_validator("price")
    @classmethod
    def price_value(cls, v):
        return normalize(v) if v.strip() else ""

    @field_validator("images")
    @classmethod
    def unique_images(cls, v):
        if len({i.digest() for i in v.values()}) != len(v):
            raise ValueError("相同图片不能重复占位，请更换素材")
        return v


class Pin(Strict):
    unit: RecordKey
    stamp: SourceKey


class Scope(Strict):
    plan: RecordKey
    picks: list[Pin] = Field(min_length=1, max_length=MAX_UNITS)

    @field_validator("picks")
    @classmethod
    def distinct(cls, v):
        if len({p.unit for p in v}) != len(v):
            raise ValueError("不能重复勾选同一件商品")
        return v


class Approve(Strict):
    request_id: RecordKey
    confirmed: bool


class EditionWrite(Approve):
    stamp: SourceKey
    edition: StoreEdition


class Inspect(Strict):
    plan: RecordKey
    unit: RecordKey
    art: Art


class Status(Strict):
    key: str
    picture: Art | None = None
    label: str
    state: Stage
    issue: str = ""


class Row(Pin):
    sku: str
    name: str
    target: str
    price: str
    saved: bool
    revision: REV
    approved: int
    cover: Art | None = None
    source_photo: SourceKey | None = None
    cells: list[Status]
    state: Stage
    notices: list[str]
    previous: RecordKey | None = None
    updated: str = ""


class BoardQuery(Strict):
    plan: RecordKey
    selected: list[RecordKey] = Field(default_factory=list, max_length=MAX_UNITS)
    query: str = Field(default="", max_length=300)
    filter: Step = "all"
    gap: str = Field(default="", max_length=32)
    focus: RecordKey | None = None
    offset: int = Field(default=0, ge=0)
    limit: int = Field(default=40, ge=1, le=100)


class Board(Strict):
    plan: PlanRead
    selected: list[Row]
    rows: list[Row]
    total: int
    counts: dict[str, int]
    offset: int
    focus: RecordKey | None


class Attachment(Strict):
    id: RecordKey
    run: RecordKey | None = None
    revision: REV
    name: str
    updated: str
    sku: str = ""


class Choice(Strict):
    shot: CatalogShot
    available: bool
    layers: dict[Role, str]


class LaunchProduct(Strict):
    plan: PlanRead
    row: Row
    profile: CardRead
    edition: StoreEdition
    choices: list[Choice]
    pages: list[Attachment]
    copies: list[Attachment]
    versions: list[Attachment]
    baseline: list[CatalogReference]
    pending: list[Attachment] = Field(default_factory=list)


class Preview(Strict):
    jpeg: str
    width: int
    height: int
    layers: dict[Role, str]
    issues: list[str] = Field(default_factory=list)


class Snapshot(Strict):
    listing: Listing | None = None
    page: Page | None = None
    edition: StoreEdition | None = None


class StageArt(Inspect, Approve):
    stamp: SourceKey

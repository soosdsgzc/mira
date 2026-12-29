"""Public, validated value objects. Templates contain no SKU, text values, masks or media."""

from __future__ import annotations

from typing import Annotated, Literal

from pydantic import Field, field_validator, model_validator

from app.services.campaign_types import Rect, Unit
from app.services.detail_pages import Arrangement, Theme, Typeface
from app.services.launch.types import (
    Approve,
    Key,
    Pin,
    PlanRead,
    Preview,
    Scope,
    StoreEdition,
)
from app.services.template_models import Hex
from app.services.workdesk import RecordKey, Source, SourceKey, Strict

Name = Annotated[str, Field(min_length=1, max_length=50, pattern=r"\S")]
Target = Annotated[
    str, Field(pattern=r"^(?:[a-z][a-z0-9_-]{0,31}|@copy|@(?:hero|benefits|detail|scene|specs))$")
]
Revision = Annotated[int, Field(ge=1)]
ImageFit = Literal["soft", "stage", "arch", "plain", "ice", "stone", "rouge", "pearl"]
SlotKey = Annotated[str, Field(min_length=1, max_length=80)]


class Style(Strict):
    paper: Hex = "#e8f1f6"
    accent: Hex = "#a2bacb"
    set: ImageFit = "soft"
    x: float = Field(default=0.50, ge=0.12, le=0.88)
    y: float = Field(default=0.56, ge=0.12, le=0.88)
    scale: float = Field(default=0.68, ge=0.22, le=1.2)
    shadow: Unit = 0.35
    light: float = Field(default=-0.42, ge=-1, le=1)
    align: Literal["left", "center", "right"] = "center"
    text_x: float = Field(default=0.0, ge=-0.42, le=0.42)
    text_y: float = Field(default=0.0, ge=-0.5, le=0.65)
    headline: bool = True
    show_selling: bool = False
    show_price: bool = False
    font: Typeface = "modern"
    theme: Theme = "glacier"
    arrangement: Arrangement = "left"
    copy_order: Literal["selling", "facts"] = "selling"
    scene_backdrop: Literal["match", "ice", "stone", "pearl", "rouge"] = "match"


class Preset(Strict):
    name: Name
    style: Style
    targets: list[Target] = Field(min_length=1, max_length=18)

    @field_validator("targets")
    @classmethod
    def unique(cls, v):
        if len(set(v)) != len(v):
            raise ValueError("请勿重复选择相同内容")
        return v


class SavePreset(Preset, Approve):
    pass


class StoredPreset(Preset):
    id: RecordKey
    updated: str


class Dot(Strict):
    x: Unit
    y: Unit


class Stroke(Strict):
    tool: Literal["keep", "erase"]
    radius: float = Field(ge=0.002, le=0.25)
    dots: list[Dot] = Field(min_length=1, max_length=256)


class Cut(Strict):
    source: SourceKey | None = None
    mode: Literal["auto", "whole"] = "auto"
    strokes: list[Stroke] = Field(default_factory=list, max_length=60)

    @model_validator(mode="after")
    def require_source(self):
        if self.strokes and not self.source:
            raise ValueError("修边需指定原始图片")
        if sum(len(stroke.dots) for stroke in self.strokes) > 4000:
            raise ValueError("修边点过多，请精简笔画")
        return self


class Probe(Pin):
    plan: RecordKey
    reference: SourceKey | None = None
    cut: Cut = Field(default_factory=Cut)
    # The optional rectangle belongs to the reference, never to the source.
    subject: Rect | None = None
    style: Style | None = None
    slot: Key | None = None


class Warning(Strict):
    level: Literal["error", "attention", "manual"]
    message: str
    box: Rect | None = None


class Sample(Strict):
    style: Style
    picture: Preview
    warnings: list[Warning]
    method: Literal["solid", "alpha", "whole", "manual", "vision"]


class Trial(Strict):
    source: Source
    subject: Rect
    colors: list[Hex]
    variants: list[Sample]


class Design(Scope, Preset):
    cuts: dict[RecordKey, Cut] = Field(default_factory=dict, max_length=30)

    @model_validator(mode="after")
    def own_cut(self):
        if set(self.cuts) - {p.unit for p in self.picks}:
            raise ValueError("修边与选中范围不符")
        return self


class Change(Strict):
    key: Target
    label: str
    status: Literal["make", "keep", "missing", "review"]
    note: str = ""
    source: SourceKey | None = None


class ItemPlan(Pin):
    fields: dict[str, str] = Field(default_factory=dict)
    name: str
    sku: str
    changes: list[Change]


class Outline(Strict):
    lines: list[ItemPlan]
    proof: SourceKey
    estimate: float = 0


class Create(Design, Approve):
    proof: SourceKey


class Region(Strict):
    unit: RecordKey
    key: Target
    version: Revision
    format: SlotKey
    box: Rect
    text: str = Field(min_length=1, max_length=300, pattern=r"\S")


class Note(Region):
    id: RecordKey
    created: str
    resolved: bool = False


class Frame(Strict):
    key: Target
    label: str
    format: SlotKey
    width: int
    height: int
    digest: SourceKey
    flags: list[Warning]
    thumb: SourceKey | None = None
    words: str = ""
    editable: bool = True
    revised: bool = False


class Asset(Strict):
    source: SourceKey
    cut: Cut
    style: Style
    subject: Rect
    captions: dict[str, Rect]
    fields: dict[str, str]
    method: str
    warnings: list[Warning]


class Take(Strict):
    version: Revision
    edition: StoreEdition
    assets: dict[Target, Asset]
    frames: list[Frame]
    changed: list[Target]
    reason: str
    created: str
    affected: list[str] = Field(default_factory=list)


class Line(ItemPlan):
    status: Literal["waiting", "ready", "failed", "approved"] = "waiting"
    version: int = 0
    approved_version: int = Field(default=0, ge=0)
    error: str = ""
    frames: list[Frame] = Field(default_factory=list)
    notes: list[Note] = Field(default_factory=list)
    reason: str = ""
    affected: list[str] = Field(default_factory=list)
    stale: bool = False


class Summary(Strict):
    id: RecordKey
    revision: Revision
    updated: str
    name: str
    plan: RecordKey
    status: Literal["open", "running", "stopped", "interrupted", "complete"]
    total: int
    made: int
    approved: int
    notes: int
    error: str = ""


class Project(Summary):
    ticket: RecordKey | None = None
    style: Style
    config: PlanRead
    lines: list[Line]


class Write(Approve):
    revision: Revision


class Stop(Write):
    ticket: RecordKey


class Produce(Write):
    units: list[RecordKey] = Field(min_length=1, max_length=30)


class Comment(Region, Write):
    pass


class Resolve(Write):
    unit: RecordKey
    note: RecordKey


class Tweak(Write):
    unit: RecordKey
    version: Revision
    key: Target
    note: RecordKey | None = None
    note_format: SlotKey | None = None
    style: Style | None = None
    cut: Cut | None = None
    heading: str | None = Field(default=None, max_length=100)
    subtitle: str | None = Field(default=None, max_length=500)
    points: list[Annotated[str, Field(min_length=1, max_length=100)]] | None = Field(
        default=None, min_length=1, max_length=3
    )
    keywords: list[Annotated[str, Field(min_length=1, max_length=32)]] | None = Field(
        default=None, min_length=1, max_length=8
    )
    price: str | None = Field(default=None, max_length=32)
    restore: int | None = Field(default=None, ge=1)
    instruction: str = Field(default="", max_length=300)


class Inspect(Strict):
    unit: RecordKey
    version: Revision
    key: Target
    format: SlotKey


class Rendered(Strict):
    preview: Preview | None = None
    words: str = ""
    flags: list[Warning]
    digest: SourceKey


class InspectText(Inspect, Write):
    pass

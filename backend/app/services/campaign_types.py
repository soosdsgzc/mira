"""Wire types for immutable campaign editions. File references are server-only."""
from __future__ import annotations

from typing import Annotated, Literal

from pydantic import Field, model_validator

from app.services.template_models import Hex, TemplateBoard, TemplateBrand
from app.services.workdesk import RecordKey, Source, Strict

MAX_FRAMES = 360
Locale = Literal['en', 'ja', 'ko', 'fr', 'de', 'es', 'zh']
LOCALES = {'en': '英语', 'ja': '日语', 'ko': '韩语', 'fr': '法语', 'de': '德语', 'es': '西班牙语', 'zh': '简体中文'}
JobState = Literal["queued", "running", "failed", "interrupted", "succeeded"]
Title = Annotated[str, Field(min_length=1, max_length=100, pattern=r'\S')]
Unit = Annotated[float, Field(ge=0, le=1)]
ShortText = Annotated[str, Field(max_length=300)]
Phrase = Annotated[str, Field(min_length=1, max_length=300, pattern=r'\S')]


class Rect(Strict):
    x: Unit
    y: Unit
    w: float = Field(gt=0, le=1)
    h: float = Field(gt=0, le=1)

    @model_validator(mode="after")
    def contained(self):
        if self.x + self.w > 1.000001 or self.y + self.h > 1.000001:
            raise ValueError("选区必须在图内")
        return self


class Stamp(Strict):
    caption: str = Field(min_length=1, max_length=48, pattern=r"\S")
    date: str = Field(default="", max_length=60)
    style: Literal["pill", "ticket", "seal", "flag"] = "ticket"
    color: Hex = "#dc482e"
    ink: Hex = "#ffffff"
    x: Unit = .96
    y: Unit = .026
    size: float = Field(default=.245, ge=.12, le=.65)


class Patch(Strict):
    box: Rect
    text: ShortText
    ink: Hex = "#212c37"
    fill: Literal["blend", "solid", "keep"] = "blend"
    paper: Hex = "#ffffff"
    align: Literal["left", "center", "right"] = "center"
    scale: float = Field(default=.84, ge=.15, le=1)
    bold: bool = False
    role: Literal["custom", "price", "title", "selling"] = "custom"


class Swatch(Strict):
    name: str = Field(min_length=1, max_length=24, pattern=r"\S")
    color: Hex


class Tint(Strict):
    box: Rect
    protect: list[Rect] = Field(default_factory=list, max_length=12)
    origin: Hex
    tolerance: int = Field(default=42, ge=1, le=100)
    strength: int = Field(default=95, ge=1, le=100)
    target: Swatch


class NewCampaign(Strict):
    request_id: RecordKey
    name: Title
    source: Literal["example", "poster", "uploads", "selection", "draft", "catalog"]
    files: list[Source] = Field(default_factory=list, max_length=30)
    source_id: RecordKey | None = None
    source_revision: int | None = Field(default=None, ge=1)
    candidates: list[RecordKey] = Field(default_factory=list, max_length=MAX_FRAMES)

    @model_validator(mode="after")
    def consistent(self):
        bound = self.source in ("selection", "draft", "catalog")
        if bool(self.files) != (self.source == "uploads") or bound != (self.source_id is not None):
            raise ValueError("请选择正确的改图来源")
        if bound != (self.source_revision is not None):
            raise ValueError("要从已有作品创建副本，需核对来源版本")
        if (self.candidates and self.source != 'selection') or len(set(self.candidates)) != len(self.candidates):
            raise ValueError("成片选择无效")
        return self


class Scope(Strict):
    ids: list[RecordKey] = Field(min_length=1, max_length=MAX_FRAMES)

    @model_validator(mode="after")
    def distinct(self):
        if len(set(self.ids)) != len(self.ids):
            raise ValueError("选择包含重复成片")
        return self


class Promotion(Scope):
    kind: Literal["batch"]
    price_mode: Literal["keep", "set", "discount", "csv"] = "keep"
    value: str = Field(default="", max_length=32)
    sheet: str = Field(default="", max_length=64_000)
    title: str | None = Field(default=None, max_length=160)
    selling: ShortText | None = None
    find: str = Field(default="", max_length=120)
    replace: ShortText = ""
    stamp: Stamp | None = None
    remove_stamp: bool = False

    @model_validator(mode="after")
    def coherent(self):
        if self.stamp and self.remove_stamp:
            raise ValueError("请选择添加或移除贴纸")
        if self.price_mode == "csv" and not self.sheet.strip():
            raise ValueError("请先导入 SKU 价格表")
        if self.price_mode in ("discount", "set") and not self.value.strip():
            raise ValueError("请输入金额或折扣")
        return self


class Retouch(Strict):
    kind: Literal["retouch"]
    frame_id: RecordKey
    patch: Patch
    index: int | None = Field(default=None, ge=0, le=39)


class RemovePatch(Strict):
    kind: Literal["remove_patch"]
    frame_id: RecordKey
    index: int = Field(ge=0, le=39)


class Variant(Strict):
    kind: Literal["variant"]
    frame_id: RecordKey
    box: Rect
    protect: list[Rect] = Field(default_factory=list, max_length=12)
    origin: Hex
    tolerance: int = Field(default=42, ge=1, le=100)
    strength: int = Field(default=95, ge=1, le=100)
    colors: list[Swatch] = Field(min_length=1, max_length=8)

    @model_validator(mode="after")
    def distinct(self):
        if (len({c.color.lower() for c in self.colors}) != len(self.colors)
                or len({c.name.strip().casefold() for c in self.colors}) != len(self.colors)):
            raise ValueError("请为每个色款填写不同的名称和颜色")
        return self


class Translated(Strict):
    original: Phrase
    text: Phrase


class Localize(Scope):
    kind: Literal["translate"]
    locale: Locale
    pairs: list[Translated] = Field(min_length=1, max_length=240)
    duplicate: bool = True
    # Recognized, user-selected regions on a single image can be translated in one pass.
    overlays: list[Patch] = Field(default_factory=list, max_length=40)

    @model_validator(mode="after")
    def one_photo(self):
        if self.overlays and (len(self.ids) != 1 or any(
            p.role != "custom" or not p.text.strip() for p in self.overlays
        )):
            raise ValueError("识字框只应用到当前图片")
        return self


class Restore(Strict):
    kind: Literal["restore"]
    version: RecordKey


Change = Annotated[Promotion | Retouch | RemovePatch | Variant | Localize | Restore, Field(discriminator="kind")]


class Preview(Strict):
    revision: int = Field(ge=1)
    change: Change
    focus: RecordKey | None = None
    variant: int = Field(default=0, ge=0, le=7)


class ProofRequest(Strict):
    revision: int = Field(ge=1)
    change: Change
    offset: int = Field(default=0, ge=0, lt=MAX_FRAMES)


class ProofItem(Strict):
    source: RecordKey
    name: str
    image: str | None
    changes: list[str]
    error: str = ""


class ProofSheet(Strict):
    items: list[ProofItem]
    total: int
    offset: int


class ApplyEdition(Strict):
    revision: int = Field(ge=1)
    request_id: RecordKey
    change: Change
    confirmed: bool


class FrameInfo(Strict):
    id: RecordKey
    sku: str
    name: str
    channel: str
    label: str
    width: int
    height: int
    sha256: str
    fields: dict[str, str]
    texts: list[str]
    editable: bool
    stamp: Stamp | None
    patches: list[Patch]
    locale: Locale | None
    color: Swatch | None


class Frame(Strict):
    """Persisted, never accepted from the browser."""
    id: RecordKey
    source_id: RecordKey
    source_file: str = ""
    source_hash: str = ""
    media_key: str = ""
    name: str
    sku: str
    label: str
    channel: str
    width: int
    height: int
    board: TemplateBoard | None = None
    brand: TemplateBrand | None = None
    fields: dict[str, str] = Field(default_factory=dict)
    stamp: Stamp | None = None
    patches: list[Patch] = Field(default_factory=list, max_length=40)
    locale: Locale | None = None
    tints: list[Tint] = Field(default_factory=list, max_length=8)
    relpath: str = ""
    sha256: str = ""


class CampaignSummary(Strict):
    id: RecordKey
    name: str
    updated: str
    revision: int
    count: int
    cover: RecordKey
    cover_sha256: str


class Edition(Strict):
    id: RecordKey
    revision: int
    title: str
    updated: str
    count: int


class CampaignDetail(CampaignSummary):
    selection_id: RecordKey
    frames: list[FrameInfo]
    history: list[Edition]


class CampaignShelf(Strict):
    items: list[CampaignSummary]


class CampaignJob(Strict):
    id: RecordKey
    campaign_id: RecordKey
    status: JobState
    title: str
    error: str = ""
    done: int
    total: int
    revision: int | None = None
    updated: str


class CampaignJobs(Strict):
    items: list[CampaignJob]


class Impact(Strict):
    id: RecordKey
    name: str
    changes: list[str]


class Comparison(Strict):
    image: str
    target: RecordKey
    width: int
    height: int
    impact: list[Impact]
    skipped: list[str]
    total: int
    match_pixels: int | None = None


class VisionLine(Strict):
    text: str = Field(min_length=1, max_length=1500)
    confidence: Unit
    box: Rect


class Recognized(Strict):
    engine: str
    lines: list[VisionLine]


class TextBrief(Strict):
    locale: Locale
    texts: list[Phrase] = Field(min_length=1, max_length=240)

    @model_validator(mode="after")
    def unique(self):
        if len(set(self.texts)) != len(self.texts):
            raise ValueError("待译文字请先去重")
        if sum(len(t) for t in self.texts) > 16_000:
            raise ValueError("文字量过大，请分批翻译")
        return self


class TextQuote(Strict):
    available: bool
    model: str
    estimate: float
    offline: list[str]
    digest: str
    reason: str


class TextOrder(Strict):
    request_id: RecordKey
    confirmed: bool
    brief: TextBrief
    model: str = Field(max_length=120)
    estimate: float = Field(ge=0)
    digest: str = Field(pattern="^[0-9a-f]{64}$")


class Translations(Strict):
    translations: list[Phrase] = Field(min_length=1, max_length=240)


class TextResult(Strict):
    id: RecordKey
    updated: str
    status: JobState
    model: str
    digest: str
    brief: TextBrief
    error: str
    translations: list[str]
    cost: float | None

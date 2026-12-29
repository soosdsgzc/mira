"""Strict request/response and persisted models for store templates and selection."""
from __future__ import annotations

from typing import Annotated, Literal

from pydantic import Field, field_validator, model_validator

from app.services.workdesk import RecordKey, SourceKey, Strict

Ratio = Literal["1:1", "3:4", "9:16", "16:9"]
Role = Literal["title", "selling", "price", "brand", "custom"]
Fill = Literal["extend", "solid", "cover"]
Veil = Literal["none", "cream", "blue", "ice"]
FontFamily = Literal["宋体", "苹方", "Bodoni 72", "Helvetica Neue"]
Status = Literal["unselected", "approved", "needs_revision", "rejected"]
Hex = Annotated[str, Field(pattern=r"^#[a-fA-F0-9]{6}$")]
SafeId = Annotated[str, Field(min_length=1, max_length=64, pattern=r"^[A-Za-z0-9_-]+$")]


class TemplateItem(Strict):
    id: SafeId
    role: Role = "custom"
    name: str = Field(min_length=1, max_length=60)
    sample_text: str = Field(default="", max_length=300)
    x: float = Field(ge=-2, le=2)
    y: float = Field(ge=-2, le=2)
    w: float = Field(gt=0, le=3)
    h: float = Field(gt=0, le=3)
    size: float = Field(gt=0, le=2)
    angle: float = Field(default=0, ge=-360, le=360)
    color: Hex
    font: FontFamily = "苹方"
    align: Literal["left", "center", "right"] = "left"
    tracking: float = Field(default=0, ge=-0.1, le=1)
    leading: float = Field(default=1.1, ge=0.8, le=2)
    bold: bool = False
    shadow: bool = False
    outline: bool = False
    hidden: bool = False


class TemplateBoard(Strict):
    x: float = Field(default=0.5, ge=0, le=1)
    y: float = Field(default=0.5, ge=0, le=1)
    zoom: float = Field(default=1, ge=0.15, le=4)
    fill: Fill = "extend"
    paper: Hex = "#e8e4dc"
    veil: Veil = "none"
    transparent: bool = False
    items: list[TemplateItem] = Field(default_factory=list, max_length=40)

    @model_validator(mode="after")
    def unique_items(self) -> "TemplateBoard":
        seen: set[str] = set()
        for item in self.items:
            if item.id in seen:
                raise ValueError("同一画板中的文字层标识不能重复")
            seen.add(item.id)
        return self


class TemplateBrand(Strict):
    brand_name: str | None = Field(default=None, max_length=120)
    slogan: str | None = Field(default=None, max_length=160)
    primary_color: Hex = "#a8cff4"
    text_color: Hex = "#ffffff"
    price_prefix: str = Field(default="", max_length=8)
    font_family: Literal["pingfang", "songti"] = "pingfang"


class TemplateSnapshot(Strict):
    version: Literal[1] = 1
    channels: list[Ratio] = Field(min_length=1, max_length=4)
    boards: dict[str, TemplateBoard]
    brand: TemplateBrand | None = None

    @model_validator(mode="after")
    def check_boards(self) -> "TemplateSnapshot":
        allowed = {"1:1", "3:4", "9:16", "16:9"}
        if len(set(self.channels)) != len(self.channels):
            raise ValueError("样板尺寸不能重复")
        if any(ch not in allowed for ch in self.channels):
            raise ValueError("不支持的样板尺寸")
        if set(self.boards.keys()) != set(self.channels):
            raise ValueError("样板画板必须与所选尺寸一一对应")
        return self


class TemplateSource(Strict):
    project_id: RecordKey | None = None
    asset_id: RecordKey | None = None
    version_id: RecordKey | None = None
    export_id: RecordKey | None = None
    selection_id: RecordKey | None = None
    candidate_id: RecordKey | None = None

    @model_validator(mode="after")
    def exactly_one(self) -> "TemplateSource":
        kinds = [bool(self.asset_id), bool(self.version_id), bool(self.export_id), bool(self.candidate_id)]
        if sum(kinds) != 1:
            raise ValueError("请指定一个样板封面来源（素材、版本、导出或选稿成片）")
        if self.candidate_id:
            if not self.selection_id or self.project_id:
                raise ValueError("选稿成片来源需要选稿批次编号，且不能附带项目编号")
        else:
            if not self.project_id or self.selection_id:
                raise ValueError("素材/版本/导出封面来源需要项目编号")
        return self


class TemplateCreate(Strict):
    name: str = Field(min_length=1, max_length=80, pattern=r"\S")
    snapshot: TemplateSnapshot
    source: TemplateSource
    include_brand: bool = False
    cover_channel: Ratio | None = None

    @field_validator("name")
    @classmethod
    def clean_name(cls, value: str) -> str:
        return value.strip()


class TemplateEdit(Strict):
    revision: int = Field(ge=1)
    name: str | None = Field(default=None, min_length=1, max_length=80, pattern=r"\S")
    archived: bool | None = None

    @model_validator(mode="after")
    def something(self) -> "TemplateEdit":
        if self.name is None and self.archived is None:
            raise ValueError("请提供要修改的样板名称或归档状态")
        return self

    @field_validator("name")
    @classmethod
    def clean_name(cls, value: str | None) -> str | None:
        return value.strip() if isinstance(value, str) else value


class TemplateCopy(Strict):
    name: str | None = Field(default=None, min_length=1, max_length=80, pattern=r"\S")

    @field_validator("name")
    @classmethod
    def clean_name(cls, value: str | None) -> str | None:
        return value.strip() if isinstance(value, str) else value


class ItemParamsOut(Strict):
    role: Role
    name: str
    color: str
    x: float
    y: float
    w: float
    h: float
    size: float
    font: str
    align: str


class BoardParamsOut(Strict):
    channel: Ratio
    x: float
    y: float
    zoom: float
    fill: Fill
    paper: str
    veil: Veil
    transparent: bool
    item_count: int
    items: list[ItemParamsOut]


class TemplateSummary(Strict):
    id: str
    name: str
    builtin: bool
    archived: bool
    editable: bool
    revision: int
    created_at: str | None
    updated_at: str | None
    cover_url: str
    cover_channel: Ratio
    cover_width: int
    cover_height: int
    sizes: list[Ratio]
    brand_included: bool
    params: list[BoardParamsOut]


class TemplateDetail(TemplateSummary):
    snapshot: TemplateSnapshot


class TemplatePreviewOut(Strict):
    image: str
    width: int
    height: int
    preview_width: int
    preview_height: int
    cover_channel: Ratio


class TemplatePreviewRequest(Strict):
    snapshot: TemplateSnapshot
    source: TemplateSource
    cover_channel: Ratio | None = None
    min_scale: float = Field(default=0.7, ge=0.5, le=1.0)


class ProductOrigin(Strict):
    project_id: RecordKey | None = None
    project_name: str | None = Field(default=None, max_length=120)
    source_type: Literal["upload", "library_asset", "library_version"] = "upload"
    source_id: RecordKey | None = None
    original_name: str | None = Field(default=None, max_length=255)


class DraftProduct(Strict):
    id: RecordKey
    sku_id: str = Field(default="", max_length=64)
    product_name: str = Field(default="", max_length=160)
    selling_point: str = Field(default="", max_length=300)
    price: str = Field(default="", max_length=80)
    media_key: SourceKey
    media_name: str = Field(min_length=1, max_length=255, pattern=r"^[^/\\\x00-\x1f\x7f]+$")
    media_width: int | None = Field(default=None, ge=1, le=12000)
    media_height: int | None = Field(default=None, ge=1, le=12000)
    origin: ProductOrigin | None = None
    template_id: SafeId
    boards: dict[str, TemplateBoard]
    brand_backup: dict[str, TemplateBoard] | None = None

    @model_validator(mode="after")
    def check_boards(self) -> "DraftProduct":
        allowed = {"1:1", "3:4", "9:16", "16:9"}
        if any(k not in allowed for k in self.boards):
            raise ValueError("不支持的画幅")
        if self.brand_backup:
            if any(k not in allowed for k in self.brand_backup):
                raise ValueError("不支持的画幅")
        return self


class DraftTemplateRef(Strict):
    template_id: SafeId
    name: str = Field(min_length=1, max_length=80)
    snapshot: TemplateSnapshot


class TemplateDraft(Strict):
    name: str = Field(min_length=1, max_length=120, pattern=r"\S")
    channels: list[Ratio] = Field(min_length=1, max_length=4)
    products: list[DraftProduct] = Field(default_factory=list, max_length=30)
    templates: dict[str, DraftTemplateRef] = Field(min_length=1)

    @model_validator(mode="after")
    def check(self) -> "TemplateDraft":
        allowed = {"1:1", "3:4", "9:16", "16:9"}
        if len(set(self.channels)) != len(self.channels) or any(c not in allowed for c in self.channels):
            raise ValueError("请选择不重复的常用画幅")
        if len({p.id for p in self.products}) != len(self.products):
            raise ValueError("商品编号不能重复")
        for product in self.products:
            if set(product.boards.keys()) != set(self.channels):
                raise ValueError("每件商品的画板必须与所选尺寸一一对应")
            if product.template_id not in self.templates:
                raise ValueError("商品引用的样板快照不存在")
        for key, ref in self.templates.items():
            if ref.template_id != key:
                raise ValueError("样板快照编号不一致")
        return self


class DraftProductInput(Strict):
    media_key: SourceKey
    media_name: str = Field(min_length=1, max_length=255, pattern=r"^[^/\\\x00-\x1f\x7f]+$")
    sku_id: str = Field(default="", max_length=64)
    product_name: str = Field(default="", max_length=160)
    selling_point: str = Field(default="", max_length=300)
    price: str = Field(default="", max_length=80)
    origin: ProductOrigin | None = None


class DraftCreate(Strict):
    template_id: SafeId
    name: str | None = Field(default=None, min_length=1, max_length=120, pattern=r"\S")
    channels: list[Ratio] | None = Field(default=None, min_length=1, max_length=4)
    products: list[DraftProductInput] = Field(default_factory=list, max_length=30)

    @model_validator(mode="after")
    def distinct_channels(self) -> "DraftCreate":
        if self.channels is not None and len(set(self.channels)) != len(self.channels):
            raise ValueError("样板尺寸不能重复")
        return self


class DraftSave(Strict):
    revision: int = Field(ge=1)
    draft: TemplateDraft


class DraftPreviewRequest(Strict):
    revision: int = Field(ge=0)
    product: DraftProduct
    channel: Ratio
    brand: TemplateBrand | None = None


class DraftPreviewOut(Strict):
    image: str
    width: int
    height: int
    preview_width: int
    preview_height: int
    revision: int
    channel: Ratio
    product_id: RecordKey
    text_items: int
    render_hash: str


class TemplateDraftSummary(Strict):
    id: RecordKey
    revision: int
    updated: str
    name: str
    template_id: str
    template_name: str
    channels: list[Ratio]
    product_count: int
    output_count: int
    preview_key: str


class RecordOut(Strict):
    id: str
    revision: int
    updated: str
    data: dict


class ItemsOut(Strict):
    items: list


class RemovedOut(Strict):
    removed: bool


class TemplateListOut(Strict):
    items: list[TemplateSummary]


class DraftListOut(Strict):
    items: list[TemplateDraftSummary]


class SelectionListOut(Strict):
    items: list[SelectionSummary]


class SelectionExportListOut(Strict):
    items: list[SelectionExportOut]


class LibraryItem(Strict):
    project_id: RecordKey
    project_name: str
    source_type: Literal["asset", "version"]
    source_id: RecordKey
    kind: str
    name: str
    title: str
    subtitle: str
    version_code: str = ""
    width: int
    height: int
    created_at: str
    preview_url: str
    thumbnail_url: str


class LibraryList(Strict):
    items: list[LibraryItem]
    total: int


class LibraryImport(Strict):
    project_id: RecordKey
    source_type: Literal["asset", "version"]
    source_id: RecordKey


class LibraryImportOut(Strict):
    key: SourceKey
    name: str
    width: int
    height: int
    size: int
    mime: Literal["image/png", "image/jpeg", "image/webp"]
    project_id: RecordKey
    project_name: str
    source_type: Literal["asset", "version"]
    source_id: RecordKey


class Decision(Strict):
    candidate_id: RecordKey
    status: Status
    note: str = Field(default="", max_length=500)


class DecisionsUpdate(Strict):
    revision: int = Field(ge=1)
    decisions: list[Decision] = Field(min_length=1, max_length=2000)

    @model_validator(mode="after")
    def distinct(self) -> "DecisionsUpdate":
        if len({d.candidate_id for d in self.decisions}) != len(self.decisions):
            raise ValueError("同一成片不能在一次更新中重复标记")
        return self


class SelectionFields(Strict):
    sku_id: str | None = Field(default=None, max_length=64)
    product_name: str | None = Field(default=None, max_length=160)
    selling_point: str | None = Field(default=None, max_length=300)
    price: str | None = Field(default=None, max_length=80)


class SelectionEdit(Strict):
    revision: int = Field(ge=1)
    candidate_id: RecordKey
    fields: SelectionFields | None = None
    board: TemplateBoard | None = None
    media_key: SourceKey | None = None
    media_name: str | None = Field(default=None, min_length=1, max_length=255, pattern=r"^[^/\\\x00-\x1f\x7f]+$")

    @model_validator(mode="after")
    def something(self) -> "SelectionEdit":
        if self.fields is None and self.board is None and self.media_key is None:
            raise ValueError("请提供需要修改的文案、构图或替换图片")
        if self.media_name is not None and self.media_key is None:
            raise ValueError("更换图片名称需要同时提供图片标识")
        return self


class SelectionFromDraft(Strict):
    draft_id: RecordKey


class SelectionFromJob(Strict):
    job_id: RecordKey


class SelectionCandidateOut(Strict):
    id: RecordKey
    index: int
    product_id: str
    sku_id: str
    product_name: str
    selling_point: str
    price: str
    shot: str
    channel_key: str
    width: int
    height: int
    file_url: str
    thumbnail_url: str
    sha256: str
    render_hash: str
    status: Status
    note: str
    update_note: str = ""
    available: bool
    editable: bool
    locked_reason: str = ""
    media_name: str = ""
    board: TemplateBoard
    snapshot: TemplateSnapshot


class SelectionDetail(Strict):
    final_positions: list[int] | None = None
    id: RecordKey
    revision: int
    updated: str
    name: str
    source_kind: Literal["template_draft", "batch_job", "campaign", "catalog"]
    source_id: str
    draft_id: str | None
    job_id: str | None
    draft_revision: int | None
    template_name: str = ""
    created_at: str
    total: int
    removed_count: int = 0
    counts: dict[str, int]
    candidates: list[SelectionCandidateOut]


class SelectionSummary(Strict):
    id: RecordKey
    revision: int
    updated: str
    name: str
    source_kind: Literal["template_draft", "batch_job", "campaign"]
    source_id: str
    draft_id: str | None
    job_id: str | None
    total: int
    removed_count: int = 0
    counts: dict[str, int]


class SelectionEditPreviewRequest(Strict):
    candidate_id: RecordKey
    fields: SelectionFields | None = None
    board: TemplateBoard | None = None
    media_key: SourceKey | None = None
    media_name: str | None = Field(default=None, min_length=1, max_length=255, pattern=r"^[^/\\\x00-\x1f\x7f]+$")

    @model_validator(mode="after")
    def something(self) -> "SelectionEditPreviewRequest":
        if self.fields is None and self.board is None and self.media_key is None:
            raise ValueError("请提供需要预览的文案、构图或替换图片")
        if self.media_name is not None and self.media_key is None:
            raise ValueError("更换图片名称需要同时提供图片标识")
        return self


class SelectionEditPreviewOut(Strict):
    image: str
    width: int
    height: int
    preview_width: int
    preview_height: int
    channel: str
    candidate_id: RecordKey
    text_items: int
    render_hash: str


class ExampleAsset(Strict):
    key: SourceKey
    name: str
    width: int
    height: int
    size: int
    mime: Literal["image/png", "image/jpeg", "image/webp"]
    sku_id: str
    product_name: str
    selling_point: str
    price: str
    origin_label: str


class ExampleAssetsOut(Strict):
    items: list[ExampleAsset]


class ExportCheckItem(Strict):
    candidate_id: RecordKey
    index: int
    sku_id: str
    product_name: str
    shot: str
    channel_key: str
    width: int
    height: int
    filename: str
    sha256: str


class ComplianceCheckOut(Strict):
    passed: bool
    hits: list[dict]
    checked_text_count: int
    wordlist_version: str
    ocr_claimed: bool
    note: str


class ExportCheckOut(Strict):
    selection_id: RecordKey
    revision: int
    filter: Literal["all", "unselected", "approved", "needs_revision", "rejected"]
    crosses_filter: bool
    approved_count: int
    file_count: int
    items: list[ExportCheckItem]
    compliance: ComplianceCheckOut


class ExportCheckRequest(Strict):
    revision: int = Field(ge=1)
    candidate_ids: list[RecordKey] = Field(min_length=1, max_length=2000)
    filter: Literal["all", "unselected", "approved", "needs_revision", "rejected"] = "all"

    @model_validator(mode="after")
    def distinct(self) -> "ExportCheckRequest":
        if len(set(self.candidate_ids)) != len(self.candidate_ids):
            raise ValueError("待导出清单包含重复成片")
        return self


class SelectionExportRequest(Strict):
    request_id: RecordKey
    revision: int = Field(ge=1)
    candidate_ids: list[RecordKey] = Field(min_length=1, max_length=2000)
    filter: Literal["all", "unselected", "approved", "needs_revision", "rejected"] = "all"
    confirmed: bool = False

    @model_validator(mode="after")
    def distinct(self) -> "SelectionExportRequest":
        if len(set(self.candidate_ids)) != len(self.candidate_ids):
            raise ValueError("待导出清单包含重复成片")
        return self


class ExportItemOut(Strict):
    candidate_id: RecordKey
    sku_id: str
    product_name: str
    shot: str
    channel_key: str
    filename: str
    width: int
    height: int
    size: int
    sha256: str


class SelectionExportOut(Strict):
    id: RecordKey
    selection_id: RecordKey
    name: str
    status: Literal["queued", "running", "succeeded", "failed", "interrupted"]
    revision: int
    filter: str
    crosses_filter: bool
    file_count: int
    done: int
    size: int
    sha256: str
    error: str
    created_at: str
    updated_at: str
    file_url: str | None
    download_name: str
    compliance: ComplianceCheckOut
    items: list[ExportItemOut]

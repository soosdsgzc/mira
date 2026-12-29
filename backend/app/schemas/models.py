from __future__ import annotations

from typing import Any, Literal

from pydantic import BaseModel, ConfigDict, Field, StrictInt, field_validator, model_validator


# ---------- 基础 / 元信息 ----------
class HealthOut(BaseModel):
    status: str
    service: str
    version: str
    time: str


class HardwareOut(BaseModel):
    platform: str
    architecture: str
    chip: str
    model: str | None = None
    total_memory_gb: float
    available_memory_gb: float | None = None
    disk_free_gb: float
    temperature_c: float | None = None
    tier: Literal["entry", "standard", "flagship"]
    tier_label: str
    memory_redline_gb: float
    recommended_quantization: str
    supports_apple_silicon: bool
    temperature_capability: str = "unavailable"


class ChannelSpecOut(BaseModel):
    key: str
    slug: str
    label: str
    width: int
    height: int


class WordlistMetaOut(BaseModel):
    version: str
    term_count: int


class MetaOut(BaseModel):
    api_version: str
    channels: list[ChannelSpecOut]
    compliance_wordlist: WordlistMetaOut


class ModelEntryOut(BaseModel):
    id: str
    display_name: str
    role: str
    required: bool
    license: str | None = None
    tier_quantization: dict[str, str] = Field(default_factory=dict)
    files_total: int
    files_ok: int
    checksums_verified: bool
    status: Literal["ok", "missing", "corrupt", "not_configured"]
    problems: list[str] = Field(default_factory=list)


class ModelStatusOut(BaseModel):
    mode: Literal["mock", "local", "api"]
    adapter: str
    mock_mode: bool
    ready: bool
    real_models_ready: bool
    model_dir_configured: bool
    model_dir_exists: bool
    manifest_path_configured: bool
    manifest_version: str | None = None
    api_provider: str | None = None
    api_base_url_configured: bool = False
    api_key_configured: bool = False
    api_image_base_url_configured: bool = False
    api_image_key_configured: bool = False
    api_models: dict[str, str] = Field(default_factory=dict)
    models: list[ModelEntryOut] = Field(default_factory=list)
    blocked_reasons: list[str] = Field(default_factory=list)
    note: str


class UsageCountsOut(BaseModel):
    image_units: int = 0
    vlm_calls: int = 0
    prompt_tokens: int = 0
    completion_tokens: int = 0


class UsageCostConfigOut(BaseModel):
    per_image_cny: float
    per_1k_input_tokens_cny: float
    per_1k_output_tokens_cny: float


class UsageOut(BaseModel):
    month: str
    model_mode: str
    budget_cny: float
    spent_cny: float
    remaining_cny: float
    budget_exceeded: bool
    counts: UsageCountsOut
    cost_config: UsageCostConfigOut
    note: str


# ---------- 项目 / 画板 / 素材 / 图层 / 版本 ----------
class ProjectCreate(BaseModel):
    name: str = Field(min_length=1, max_length=200)
    sku_code: str | None = Field(default=None, max_length=64)

    @model_validator(mode="after")
    def _strip(self) -> "ProjectCreate":
        self.name = self.name.strip()
        if not self.name:
            raise ValueError("项目名不能为空")
        if self.sku_code is not None:
            self.sku_code = self.sku_code.strip() or None
        return self


class ProjectUpdate(BaseModel):
    name: str | None = Field(default=None, min_length=1, max_length=200)
    sku_code: str | None = Field(default=None, max_length=64)

    @model_validator(mode="after")
    def _strip(self) -> "ProjectUpdate":
        if self.name is not None:
            self.name = self.name.strip()
            if not self.name:
                raise ValueError("项目名不能为空")
        if self.sku_code is not None:
            self.sku_code = self.sku_code.strip() or None
        return self


class ArtboardOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: str
    project_id: str
    channel_key: str
    name: str
    width: int
    height: int
    created_at: str


class ProjectOut(BaseModel):
    id: str
    name: str
    sku_code: str | None = None
    current_version_id: str | None = None
    created_at: str
    updated_at: str


class ProjectDetailOut(ProjectOut):
    artboards: list[ArtboardOut] = Field(default_factory=list)


class ProjectListOut(BaseModel):
    items: list[ProjectOut]


class AssetOut(BaseModel):
    id: str
    project_id: str
    original_filename: str
    media_type: str
    width: int
    height: int
    size_bytes: int
    sha256: str
    read_only: bool
    created_at: str
    preview_url: str


class AssetListOut(BaseModel):
    items: list[AssetOut]


class LayerCreate(BaseModel):
    name: str = Field(min_length=1, max_length=200)
    layer_type: Literal["background", "text"]
    text_content: str | None = Field(default=None, max_length=2000)
    visible: bool = True
    locked: bool = False
    z_index: int = 0

    @model_validator(mode="after")
    def _validate(self) -> "LayerCreate":
        self.name = self.name.strip()
        if not self.name:
            raise ValueError("图层名不能为空")
        if self.layer_type == "text":
            if not self.text_content or not self.text_content.strip():
                raise ValueError("text 图层必须填写文案内容")
            self.text_content = self.text_content.strip()
        elif self.text_content is not None:
            raise ValueError("只有 text 图层可以填写文案内容")
        return self


class LayerUpdate(BaseModel):
    name: str | None = Field(default=None, min_length=1, max_length=200)
    visible: bool | None = None
    locked: bool | None = None
    text_content: str | None = Field(default=None, max_length=2000)
    z_index: int | None = None

    @model_validator(mode="after")
    def _strip(self) -> "LayerUpdate":
        if self.name is not None:
            self.name = self.name.strip()
            if not self.name:
                raise ValueError("图层名不能为空")
        if self.text_content is not None:
            self.text_content = self.text_content.strip()
            if not self.text_content:
                raise ValueError("文案内容不能为空")
        return self


class LayerOut(BaseModel):
    id: str
    project_id: str
    asset_id: str | None = None
    layer_type: str
    name: str
    z_index: int
    visible: bool
    locked: bool
    text_content: str | None = None
    has_mask: bool
    mask_url: str | None = None
    created_at: str
    updated_at: str


class LayerListOut(BaseModel):
    items: list[LayerOut]


class VersionOut(BaseModel):
    id: str
    project_id: str
    parent_version_id: str | None = None
    kind: str
    width: int
    height: int
    meta: dict[str, Any] | None = None
    is_current: bool = False
    created_at: str
    file_url: str


class VersionListOut(BaseModel):
    items: list[VersionOut]


class VersionCompareOut(BaseModel):
    base: VersionOut
    target: VersionOut
    metadata_diff: dict[str, Any]


# ---------- 原图修复（阶段 3-13 / v1.14） ----------
class RepairRect(BaseModel):
    model_config = ConfigDict(extra="forbid", allow_inf_nan=False)

    x: float = Field(ge=0, le=1)
    y: float = Field(ge=0, le=1)
    w: float = Field(gt=0, le=1)
    h: float = Field(gt=0, le=1)

    @field_validator("x", "y", "w", "h", mode="before")
    @classmethod
    def _finite_number(cls, value: Any) -> float:
        if isinstance(value, bool) or not isinstance(value, (int, float)):
            raise ValueError("区域坐标必须是有限数字")
        number = float(value)
        if number != number or number in (float("inf"), float("-inf")):
            raise ValueError("区域坐标必须是有限数字")
        return number

    @model_validator(mode="after")
    def _inside_image(self) -> "RepairRect":
        if self.x + self.w > 1.0000001 or self.y + self.h > 1.0000001:
            raise ValueError("框选区域超出图片范围，请重新框选")
        if self.x + self.w > 1:
            self.w = max(1e-6, 1 - self.x)
        if self.y + self.h > 1:
            self.h = max(1e-6, 1 - self.y)
        return self


class RepairAlignmentOut(BaseModel):
    mode: Literal["auto", "manual", "trial", "unmapped"]
    applied: bool
    dx: int
    dy: int
    margin_px: int = 0


class RepairPreviewRequest(BaseModel):
    model_config = ConfigDict(extra="forbid", allow_inf_nan=False)

    target_version_id: str | None = Field(default=None, pattern=r"^[a-f0-9]{32}$")
    target_asset_id: str | None = Field(default=None, pattern=r"^[a-f0-9]{32}$")
    reference_asset_id: str = Field(pattern=r"^[a-f0-9]{32}$")
    target: RepairRect
    source: RepairRect
    align: Literal["auto", "manual"] = "auto"
    feather_px: StrictInt = Field(default=0, ge=0, le=48)

    @model_validator(mode="after")
    def _one_target(self) -> "RepairPreviewRequest":
        if bool(self.target_version_id) == bool(self.target_asset_id):
            raise ValueError("请且仅请指定目标版本或目标素材之一")
        return self


class RepairPreviewOut(BaseModel):
    preview_id: str
    project_id: str
    target_version_id: str | None = None
    target_asset_id: str | None = None
    reference_asset_id: str
    width: int
    height: int
    target: RepairRect
    source: RepairRect
    effective_source: RepairRect
    target_pixels: list[int]
    source_pixels: list[int]
    feather_px: int
    align: Literal["auto", "manual"]
    alignment: RepairAlignmentOut
    params_hash: str
    preview_url: str
    expires_at: str
    notes: list[str] = Field(default_factory=list)


class RepairApplyRequest(BaseModel):
    model_config = ConfigDict(extra="forbid", allow_inf_nan=False)

    preview_id: str = Field(pattern=r"^[a-f0-9]{32}$")
    request_id: str = Field(pattern=r"^[a-f0-9]{32}$")
    params_hash: str = Field(pattern=r"^[a-f0-9]{64}$")
    canvas_revision: StrictInt | None = Field(default=None, ge=0)


class RepairOut(BaseModel):
    repair_id: str
    request_id: str
    preview_id: str
    params_hash: str
    version_id: str
    parent_version_id: str | None = None
    target_version_id: str | None = None
    target_asset_id: str | None = None
    reference_asset_id: str
    width: int
    height: int
    file_url: str
    created_at: str
    params: dict[str, Any]
    idempotent: bool = False
    version: VersionOut | None = None


class SourceMappingRepairOut(BaseModel):
    repair_id: str
    reference_asset_id: str
    target: RepairRect
    source: RepairRect
    effective_source: RepairRect
    target_pixels: list[int]
    source_pixels: list[int]
    trial_geometry: dict[str, Any] | None = None


class SourceMappingOut(BaseModel):
    version_id: str
    kind: Literal["trial", "repair", "other"]
    reference_asset_id: str | None = None
    trial_source_asset_id: str | None = None
    trial_geometry: dict[str, Any] | None = None
    trial_error: str | None = None
    repairs: list[SourceMappingRepairOut] = Field(default_factory=list)


class RepairListOut(BaseModel):
    items: list[RepairOut]


class RepairRemovedOut(BaseModel):
    removed: bool


class CanvasStateUpdate(BaseModel):
    model_config = ConfigDict(extra="forbid")

    schema_version: int = Field(default=1, ge=1, le=100)
    state: dict[str, Any] = Field(default_factory=dict)
    base_revision: int | None = Field(default=None, ge=0)


class CanvasStateOut(BaseModel):
    project_id: str
    schema_version: int
    revision: int
    state: dict[str, Any]
    updated_at: str | None = None


# ---------- 任务 / 工具 ----------
TaskPriority = Literal["P0", "P1", "P2"]
ToolType = Literal[
    "pipeline",
    "analyze_product_image",
    "extract_product_mask",
    "generate_product_image",
    "relight_image",
    "upscale_image",
    "check_compliance",
]


class PipelineExportOptions(BaseModel):
    confirmed: bool = False
    channels: list[str] = Field(default_factory=lambda: ["1:1", "3:4", "9:16", "16:9"])
    overwrite: bool = False


class PipelinePayload(BaseModel):
    asset_id: str = Field(min_length=1)
    reference_asset_id: str | None = None
    scene_description: str | None = Field(default=None, max_length=500)
    prompt: str | None = Field(default=None, max_length=2000)
    mode: Literal["draft", "refine"] = "draft"
    seed: int | None = None
    relight_direction: str = Field(default="top-left", max_length=32)
    relight_intensity: float = Field(default=0.5, ge=0.0, le=1.0)
    upscale_target: Literal["2K", "4K"] = "2K"
    extra_texts: list[str] = Field(default_factory=list, max_length=20)
    export: PipelineExportOptions | None = None

    @model_validator(mode="after")
    def _clean_texts(self) -> "PipelinePayload":
        self.extra_texts = [t.strip() for t in self.extra_texts if t and t.strip()]
        return self


class AnalyzePayload(BaseModel):
    asset_id: str = Field(min_length=1)
    scene_description: str | None = Field(default=None, max_length=500)


class ExtractMaskPayload(BaseModel):
    asset_id: str = Field(min_length=1)


class GeneratePayload(BaseModel):
    asset_id: str = Field(min_length=1)
    reference_asset_id: str | None = None
    prompt: str | None = Field(default=None, max_length=2000)
    mode: Literal["draft", "refine"] = "draft"
    seed: int | None = None


class RelightPayload(BaseModel):
    version_id: str = Field(min_length=1)
    light_direction: str = Field(default="top-left", max_length=32)
    intensity: float = Field(default=0.5, ge=0.0, le=1.0)


class UpscalePayload(BaseModel):
    version_id: str = Field(min_length=1)
    target: Literal["2K", "4K"] = "2K"


class ComplianceTaskPayload(BaseModel):
    texts: list[str] = Field(default_factory=list, max_length=20)
    version_id: str | None = None

    @model_validator(mode="after")
    def _clean_texts(self) -> "ComplianceTaskPayload":
        self.texts = [t.strip() for t in self.texts if t and t.strip()]
        return self


class TaskCreate(BaseModel):
    type: ToolType
    priority: TaskPriority = "P1"
    payload: dict[str, Any] = Field(default_factory=dict)


class StepOut(BaseModel):
    id: str
    step_index: int
    step_name: str
    tool_name: str
    status: str
    input: dict[str, Any] | None = None
    output: dict[str, Any] | None = None
    error_code: str | None = None
    error_message: str | None = None
    started_at: str | None = None
    finished_at: str | None = None


class TaskOut(BaseModel):
    id: str
    project_id: str
    type: str
    priority: str
    status: str
    progress: float
    payload: dict[str, Any]
    result: dict[str, Any] | None = None
    error_code: str | None = None
    error_message: str | None = None
    degradation_level: int = 0
    pause_requested: bool
    cancel_requested: bool
    retry_count: int
    created_at: str
    started_at: str | None = None
    finished_at: str | None = None
    updated_at: str
    steps: list[StepOut] = Field(default_factory=list)


class TaskListOut(BaseModel):
    items: list[TaskOut]


# ---------- 合规 / 导出 / 审计 ----------
class ComplianceCheckRequest(BaseModel):
    texts: list[str] = Field(default_factory=list, max_length=20)
    version_id: str | None = None

    @model_validator(mode="after")
    def _clean_texts(self) -> "ComplianceCheckRequest":
        self.texts = [t.strip() for t in self.texts if t and t.strip()]
        return self


class ComplianceHitOut(BaseModel):
    term: str
    category: str
    suggestion: str
    text_index: int


class ComplianceResultOut(BaseModel):
    id: str
    project_id: str
    version_id: str | None = None
    purpose: str
    passed: bool
    blocked: bool
    wordlist_version: str
    hits: list[ComplianceHitOut] = Field(default_factory=list)
    checked_text_count: int
    created_at: str


class ComplianceListOut(BaseModel):
    items: list[ComplianceResultOut]


class ExportRequest(BaseModel):
    version_id: str | None = None
    channel_key: str = Field(min_length=1)
    filename: str | None = None
    confirmed: bool = False
    confirm_overwrite: bool = False
    texts: list[str] = Field(default_factory=list, max_length=20)

    @model_validator(mode="after")
    def _clean_texts(self) -> "ExportRequest":
        self.texts = [t.strip() for t in self.texts if t and t.strip()]
        return self


class ExportOut(BaseModel):
    id: str
    project_id: str
    version_id: str
    channel_key: str
    filename: str
    width: int
    height: int
    overwritten: bool
    created_at: str
    file_url: str


class ExportListOut(BaseModel):
    items: list[ExportOut]


class AuditOut(BaseModel):
    id: str
    project_id: str | None = None
    task_id: str | None = None
    event_type: str
    tool_name: str | None = None
    action: str | None = None
    decision: str | None = None
    summary: str
    meta: dict[str, Any] | None = None
    created_at: str


class AuditListOut(BaseModel):
    items: list[AuditOut]


# ---------- 模型适配器结构化输出 ----------
class AnalysisResult(BaseModel):
    category: str = Field(min_length=1, max_length=100)
    material: str = Field(min_length=1, max_length=100)
    angle: str = Field(min_length=1, max_length=50)
    colors: list[str] = Field(min_length=1, max_length=5)
    confidence: float = Field(ge=0.0, le=1.0)
    prompt_zh: str = Field(min_length=1, max_length=2000)
    prompt_en: str = Field(min_length=1, max_length=2000)
    attributes: list[str] = Field(default_factory=list, max_length=20)
    adapter: str = "mock"
    degradation_level: int = 0


# ---------- 批量自动化（阶段 3-4 / v1.6） ----------
DEFAULT_BATCH_CHANNELS = ["1:1", "3:4", "9:16", "16:9"]


class BatchTexts(BaseModel):
    brand: str | None = Field(default=None, max_length=80)
    headline: str | None = Field(default=None, max_length=120)
    selling_point: str | None = Field(default=None, max_length=160)
    price: str | None = Field(default=None, max_length=40)

    @model_validator(mode="after")
    def _strip(self) -> "BatchTexts":
        for name in ("brand", "headline", "selling_point", "price"):
            value = getattr(self, name)
            if value is not None:
                setattr(self, name, value.strip() or None)
        return self


class BatchOverlay(BaseModel):
    enabled: bool = True
    ink: str = Field(default="#ffffff", pattern=r"^#[0-9a-fA-F]{6}$")
    veil: float = Field(default=0.0, ge=0.0, le=0.8)
    x: float = Field(default=0.08, ge=0.0, le=0.9)
    top: float = Field(default=0.12, ge=0.0, le=0.9)
    price_y: float = Field(default=0.78, ge=0.0, le=0.95)
    brand_size: float = Field(default=4.0, ge=1.0, le=20.0)
    headline_size: float = Field(default=8.0, ge=1.0, le=30.0)
    selling_point_size: float = Field(default=4.5, ge=1.0, le=20.0)
    price_size: float = Field(default=8.0, ge=1.0, le=30.0)


class BatchBoard(BaseModel):
    """按渠道的构图适配：cover=居中裁切；extend=按边缘镜像延展；solid=纯色补边。"""

    fill: Literal["cover", "extend", "solid"] = "cover"
    x: float = Field(default=0.5, ge=0.0, le=1.0)
    y: float = Field(default=0.5, ge=0.0, le=1.0)
    zoom: float = Field(default=1.0, ge=0.15, le=4.0)
    paper: str = Field(default="#e8e4dc", pattern=r"^#[0-9a-fA-F]{6}$")


class BatchRecipeCreate(BaseModel):
    name: str = Field(min_length=1, max_length=120)
    scene_description: str | None = Field(default=None, max_length=500)
    mode: Literal["draft", "refine"] = "draft"
    relight_direction: str = Field(default="top-left", max_length=32)
    relight_intensity: float = Field(default=0.5, ge=0.0, le=1.0)
    upscale_target: Literal["2K", "4K"] = "2K"
    channels: list[str] = Field(default_factory=lambda: list(DEFAULT_BATCH_CHANNELS))
    texts: BatchTexts | None = None
    overlay: BatchOverlay = Field(default_factory=BatchOverlay)
    boards: dict[str, BatchBoard] = Field(default_factory=dict)
    seed: int | None = Field(default=None, ge=0, le=4294967295)
    state: dict[str, Any] = Field(default_factory=dict)

    @model_validator(mode="after")
    def _clean(self) -> "BatchRecipeCreate":
        self.name = self.name.strip()
        if not self.name:
            raise ValueError("配方名称不能为空")
        return self


class BatchRecipeOut(BaseModel):
    id: str
    name: str
    scene_description: str | None = None
    mode: Literal["draft", "refine"] = "draft"
    relight_direction: str = "top-left"
    relight_intensity: float = 0.5
    upscale_target: Literal["2K", "4K"] = "2K"
    channels: list[str]
    texts: BatchTexts | None = None
    overlay: BatchOverlay
    boards: dict[str, BatchBoard] = Field(default_factory=dict)
    seed: int | None = None
    state: dict[str, Any]
    created_at: str
    updated_at: str


class BatchRecipeListOut(BaseModel):
    items: list[BatchRecipeOut]


class BatchItemOut(BaseModel):
    id: str
    job_id: str
    position: int
    sku_id: str
    product_name: str | None = None
    selling_point: str | None = None
    price: str | None = None
    original_filename: str
    project_id: str
    task_id: str | None = None
    task_status: str | None = None
    task_progress: float | None = None
    status: str
    error_code: str | None = None
    error_message: str | None = None
    version_id: str | None = None
    style_key: str | None = None
    style_name: str | None = None
    auto_prompt: str | None = None
    auto_prompt_en: str | None = None
    exports: list[ExportOut] = Field(default_factory=list)
    created_at: str
    updated_at: str


class BatchJobCountsOut(BaseModel):
    total: int = 0
    queued: int = 0
    running: int = 0
    paused: int = 0
    succeeded: int = 0
    partially_succeeded: int = 0
    failed: int = 0
    canceled: int = 0


class BatchStyleOut(BaseModel):
    key: str
    recipe_id: str
    recipe_name: str


class BatchConsistencyOut(BaseModel):
    job_id: str
    style_key: str | None = None
    channel_key: str | None = None
    method: str = "rgb_histogram_similarity"
    sku_count: int = 0
    image_count: int = 0
    score: float | None = None
    shared_seed: int | None = None
    shared_layout: bool = True
    note: str


class StoryFrameOut(BaseModel):
    channels: list[str]
    role: str
    fallback: bool
    method: str
    reused: bool


class StoryOut(BaseModel):
    copies: int = 0
    draft_id: str
    trial: bool
    frames: list[StoryFrameOut]


class BatchJobOut(BaseModel):
    story: StoryOut | None = None
    id: str
    name: str
    recipe_id: str
    recipe_name: str
    status: str
    channels: list[str]
    styles: list[BatchStyleOut] = Field(default_factory=list)
    seed: int | None = None
    workflow_id: str | None = None
    workflow_name: str | None = None
    confirmed: bool
    estimated_cost_cny: float
    total_items: int = 0
    counts: BatchJobCountsOut
    items: list[BatchItemOut]
    created_at: str
    started_at: str | None = None
    finished_at: str | None = None
    updated_at: str


class BatchJobListOut(BaseModel):
    items: list[BatchJobOut]


class SceneTemplateOut(BaseModel):
    id: str
    name: str
    category: str
    description: str
    scene_description: str
    accent: str


class SceneTemplateListOut(BaseModel):
    items: list[SceneTemplateOut]


class SuiteShotOut(BaseModel):
    key: str
    name: str
    scene_description: str


class SuiteTemplateOut(BaseModel):
    id: str
    name: str
    description: str
    channels: list[str]
    mode: Literal["draft", "refine"] = "draft"
    relight_direction: str = "top-left"
    relight_intensity: float = 0.5
    upscale_target: Literal["2K", "4K"] = "2K"
    texts: dict[str, Any] = Field(default_factory=dict)
    overlay: dict[str, Any] = Field(default_factory=dict)
    boards: dict[str, Any] = Field(default_factory=dict)
    shots: list[SuiteShotOut]


class SuiteTemplateListOut(BaseModel):
    items: list[SuiteTemplateOut]


class BrandKitUpdate(BaseModel):
    brand_name: str | None = Field(default=None, max_length=120)
    slogan: str | None = Field(default=None, max_length=160)
    primary_color: str = Field(default="#a8cff4", pattern=r"^#[0-9a-fA-F]{6}$")
    text_color: str = Field(default="#ffffff", pattern=r"^#[0-9a-fA-F]{6}$")
    price_prefix: str = Field(default="", max_length=8)
    font_family: Literal["pingfang", "songti"] = "pingfang"

    @model_validator(mode="after")
    def _clean(self) -> "BrandKitUpdate":
        self.brand_name = (self.brand_name or "").strip() or None
        self.slogan = (self.slogan or "").strip() or None
        self.price_prefix = (self.price_prefix or "").strip()
        return self


class BrandKitOut(BrandKitUpdate):
    logo_url: str | None = None
    updated_at: str | None = None

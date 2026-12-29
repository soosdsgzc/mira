from __future__ import annotations

from fastapi import APIRouter, Depends, File, Form, Query, Request, UploadFile, status
from fastapi.responses import FileResponse

from app import __version__
from app.api.deps import get_db, get_model_registry, get_settings
from app.core.auth import require_auth
from app.core.errors import AppError
from app.core.config import Settings
from app.core.timeutil import now_iso
from app.models.db import Database
from app.models.entities import BatchJob
from app.api.workdesk import local
from app.services.workdesk import Workdesk
from app.schemas.models import (
    ArtboardOut,
    AssetListOut,
    AssetOut,
    AuditListOut,
    BatchJobListOut,
    BatchJobOut,
    BatchConsistencyOut,
    BatchRecipeCreate,
    BatchRecipeListOut,
    BatchRecipeOut,
    BrandKitOut,
    BrandKitUpdate,
    CanvasStateOut,
    CanvasStateUpdate,
    ComplianceCheckRequest,
    ComplianceListOut,
    ComplianceResultOut,
    ExportListOut,
    ExportOut,
    ExportRequest,
    HardwareOut,
    HealthOut,
    LayerCreate,
    LayerListOut,
    LayerOut,
    LayerUpdate,
    MetaOut,
    ModelStatusOut,
    ChannelSpecOut,
    ProjectCreate,
    ProjectDetailOut,
    ProjectListOut,
    ProjectOut,
    ProjectUpdate,
    SceneTemplateListOut,
    SceneTemplateOut,
    SuiteTemplateListOut,
    SuiteTemplateOut,
    TaskCreate,
    TaskListOut,
    TaskOut,
    UsageOut,
    VersionCompareOut,
    VersionListOut,
    VersionOut,
    WordlistMetaOut,
)
from app.services import projects as project_service
from app.services import tasks as task_service
from app.services import batch as batch_service
from app.services import brand as brand_service
from app.services.audit import list_audit
from app.services.compliance import list_compliance_checks, run_compliance_check
from app.services.exports import export_image_service, get_export_file, list_exports
from app.services.hardware import detect_hardware
from app.services.knowledge import (
    get_suite_template,
    load_channels,
    load_compliance_wordlist,
    load_scene_templates,
    load_suite_templates,
)
from app.services.models import ModelRegistry
from app.services.usage import current_usage

public_router = APIRouter(prefix="/api/v1")
router = APIRouter(prefix="/api/v1", dependencies=[Depends(require_auth)])


# ---------- 公开 ----------
@public_router.get("/health", response_model=HealthOut)
def health() -> HealthOut:
    return HealthOut(
        status="ok",
        service="end-side-ai-studio-backend",
        version=__version__,
        time=now_iso(),
    )


# ---------- 元信息 / 硬件 ----------
@router.get("/hardware", response_model=HardwareOut)
def hardware(settings: Settings = Depends(get_settings)) -> HardwareOut:
    return detect_hardware(settings.data_dir)


@router.get("/usage", response_model=UsageOut)
def get_usage(
    db: Database = Depends(get_db), settings: Settings = Depends(get_settings)
) -> UsageOut:
    return current_usage(db, settings)


@router.get("/meta/channels", response_model=MetaOut)
def meta_channels() -> MetaOut:
    wordlist = load_compliance_wordlist()
    return MetaOut(
        api_version="v1",
        channels=[
            ChannelSpecOut(
                key=spec.key, slug=spec.slug, label=spec.label, width=spec.width, height=spec.height
            )
            for spec in load_channels()
        ],
        compliance_wordlist=WordlistMetaOut(
            version=str(wordlist.get("version", "unknown")),
            term_count=len(wordlist.get("terms", [])),
        ),
    )


# ---------- 批量自动化（阶段 3-4 / v1.6） ----------
@router.post("/batch-recipes", response_model=BatchRecipeOut, status_code=status.HTTP_201_CREATED)
def create_batch_recipe(
    payload: BatchRecipeCreate, db: Database = Depends(get_db)
) -> BatchRecipeOut:
    return batch_service.create_recipe(db, payload)


@router.get("/batch-recipes", response_model=BatchRecipeListOut)
def list_batch_recipes(db: Database = Depends(get_db)) -> BatchRecipeListOut:
    return batch_service.list_recipes(db)


@router.get("/batch-recipes/{recipe_id}", response_model=BatchRecipeOut)
def get_batch_recipe(recipe_id: str, db: Database = Depends(get_db)) -> BatchRecipeOut:
    return batch_service.get_recipe(db, recipe_id)


@router.delete("/batch-recipes/{recipe_id}")
def delete_batch_recipe(recipe_id: str, db: Database = Depends(get_db)) -> dict[str, bool]:
    return batch_service.delete_recipe(db, recipe_id)


@router.post("/batch-jobs", response_model=BatchJobOut, status_code=status.HTTP_201_CREATED)
def create_batch_job(
    name: str = Form(...),
    recipe_id: str | None = Form(default=None),
    recipe_ids: list[str] | None = Form(default=None),
    suite_id: str | None = Form(default=None),
    suite_channels: list[str] | None = Form(default=None),
    suite_note: str = Form(default="", max_length=500),
    draft_id: str | None = Form(default=None, pattern=r"^[a-f0-9]{32}$"),
    draft_revision: int | None = Form(default=None, ge=1),
    desk: Workdesk = Depends(local),
    confirmed: bool = Form(False),
    files: list[UploadFile] = File(...),
    csv_file: UploadFile | None = File(default=None),
    db: Database = Depends(get_db),
    settings: Settings = Depends(get_settings),
) -> BatchJobOut:
    if len(files) > batch_service.MAX_BATCH_ITEMS:
        raise AppError(422, "BATCH_TOO_LARGE", f"单批最多 {batch_service.MAX_BATCH_ITEMS} 个 SKU")
    uploads: list[tuple[str, bytes]] = []
    for upload in files:
        data = upload.file.read(settings.max_upload_bytes + 1)
        uploads.append((upload.filename or "product.png", data))
    csv_bytes: bytes | None = None
    if csv_file is not None:
        csv_bytes = csv_file.file.read(batch_service.MAX_CSV_BYTES + 1)
    def submit() -> BatchJobOut:
        return batch_service.create_job(
            db, settings, name=name, recipe_id=recipe_id, recipe_ids=recipe_ids,
            suite_id=suite_id, suite_channels=suite_channels, suite_note=suite_note,
            confirmed=confirmed, uploads=uploads, csv_bytes=csv_bytes, draft_id=draft_id,
        )

    if draft_id is None:
        return submit()
    if not confirmed or draft_revision is None:
        raise AppError(409, "CONFIRMATION_REQUIRED", "请确认草稿和预计费用")
    # A draft can become exactly one job. A lost response cannot publish it twice.
    with desk.session(write=True) as con:
        with db.session() as session:
            posted = session.get(BatchJob, draft_id) is not None
        if posted:
            job = batch_service.get_job(db, draft_id)
        else:
            row = desk.get("draft", draft_id, con)
            if not row or row["revision"] != draft_revision:
                raise AppError(409, "REVISION_CONFLICT", "这份草稿已变更，请载入最新版本后再提交")
            if row["data"].get("story") and row["data"].get("story_active", True):
                raise AppError(409, "STORY_QUOTE_REQUIRED", "自选套图需要先核对镜头清单")
            job = submit()
        con.execute("DELETE FROM entries WHERE kind='draft' AND id=?", (draft_id,))
        desk.put("submitted", draft_id, {"job": job.id}, 0, con)
        return job


@router.get("/batch-jobs", response_model=BatchJobListOut)
def list_batch_jobs(db: Database = Depends(get_db)) -> BatchJobListOut:
    return batch_service.list_jobs(db)


@router.get("/batch-jobs/{job_id}", response_model=BatchJobOut)
def get_batch_job(job_id: str, db: Database = Depends(get_db)) -> BatchJobOut:
    return batch_service.get_job(db, job_id)


@router.post("/batch-jobs/{job_id}/pause", response_model=BatchJobOut)
def pause_batch_job(
    job_id: str, db: Database = Depends(get_db), settings: Settings = Depends(get_settings)
) -> BatchJobOut:
    return batch_service.pause_job(db, settings, job_id)


@router.post("/batch-jobs/{job_id}/resume", response_model=BatchJobOut)
def resume_batch_job(
    job_id: str, db: Database = Depends(get_db), settings: Settings = Depends(get_settings)
) -> BatchJobOut:
    return batch_service.resume_job(db, settings, job_id)


@router.post("/batch-jobs/{job_id}/cancel", response_model=BatchJobOut)
def cancel_batch_job(
    job_id: str, db: Database = Depends(get_db), settings: Settings = Depends(get_settings)
) -> BatchJobOut:
    return batch_service.cancel_job(db, settings, job_id)


@router.post("/batch-jobs/{job_id}/retry-failed", response_model=BatchJobOut)
def retry_failed_batch_job(
    job_id: str, db: Database = Depends(get_db), settings: Settings = Depends(get_settings)
) -> BatchJobOut:
    return batch_service.retry_failed_job(db, settings, job_id)


@router.get("/batch-jobs/{job_id}/consistency", response_model=BatchConsistencyOut)
def batch_consistency(
    job_id: str,
    style_key: str | None = Query(default=None),
    db: Database = Depends(get_db),
    settings: Settings = Depends(get_settings),
) -> BatchConsistencyOut:
    return batch_service.consistency_report(db, settings, job_id, style_key=style_key)


@router.get("/scene-templates", response_model=SceneTemplateListOut)
def list_scene_templates() -> SceneTemplateListOut:
    return SceneTemplateListOut(
        items=[SceneTemplateOut(**item) for item in load_scene_templates()]
    )


@router.get("/suite-templates", response_model=SuiteTemplateListOut)
def list_suite_templates() -> SuiteTemplateListOut:
    return SuiteTemplateListOut(
        items=[SuiteTemplateOut(**item) for item in load_suite_templates()]
    )


@router.get("/suite-templates/{suite_id}", response_model=SuiteTemplateOut)
def get_suite_template_route(suite_id: str) -> SuiteTemplateOut:
    return SuiteTemplateOut(**get_suite_template(suite_id))


@router.get("/brand-kit", response_model=BrandKitOut)
def get_brand_kit(db: Database = Depends(get_db)) -> BrandKitOut:
    return brand_service.get_brand_kit(db)


@router.put("/brand-kit", response_model=BrandKitOut)
def put_brand_kit(
    payload: BrandKitUpdate, db: Database = Depends(get_db)
) -> BrandKitOut:
    return brand_service.update_brand_kit(db, payload)


@router.post("/brand-kit/logo", response_model=BrandKitOut)
async def upload_brand_logo(
    file: UploadFile = File(...),
    db: Database = Depends(get_db),
    settings: Settings = Depends(get_settings),
) -> BrandKitOut:
    data = await file.read(5 * 1024 * 1024 + 1)
    return brand_service.save_brand_logo(db, settings, data)


@router.delete("/brand-kit/logo", response_model=BrandKitOut)
def delete_brand_logo(
    db: Database = Depends(get_db), settings: Settings = Depends(get_settings)
) -> BrandKitOut:
    return brand_service.delete_brand_logo(db, settings)


@router.get("/brand-kit/logo")
def get_brand_logo(settings: Settings = Depends(get_settings)) -> FileResponse:
    path = brand_service.get_logo_file(settings)
    return FileResponse(path, media_type="image/png", filename="brand-logo.png")


@router.get("/models", response_model=ModelStatusOut)
def models_status(
    verify_checksums: bool = Query(default=True),
    registry: ModelRegistry = Depends(get_model_registry),
) -> ModelStatusOut:
    return registry.status(verify_checksums=verify_checksums)


# ---------- 项目 ----------
@router.post("/projects", response_model=ProjectDetailOut, status_code=status.HTTP_201_CREATED)
def create_project(
    payload: ProjectCreate,
    db: Database = Depends(get_db),
    settings: Settings = Depends(get_settings),
) -> ProjectDetailOut:
    return project_service.create_project(db, settings, payload)


@router.get("/projects", response_model=ProjectListOut)
def list_projects(db: Database = Depends(get_db)) -> ProjectListOut:
    return project_service.list_projects(db)


@router.get("/projects/{project_id}", response_model=ProjectDetailOut)
def get_project(project_id: str, db: Database = Depends(get_db)) -> ProjectDetailOut:
    return project_service.get_project(db, project_id)


@router.patch("/projects/{project_id}", response_model=ProjectDetailOut)
def update_project(
    project_id: str, payload: ProjectUpdate, db: Database = Depends(get_db)
) -> ProjectDetailOut:
    return project_service.update_project(db, project_id, payload)


@router.get("/projects/{project_id}/artboards", response_model=list[ArtboardOut])
def list_artboards(project_id: str, db: Database = Depends(get_db)) -> list[ArtboardOut]:
    return project_service.list_artboards(db, project_id)


@router.get("/projects/{project_id}/canvas", response_model=CanvasStateOut)
def get_canvas_state(project_id: str, db: Database = Depends(get_db)) -> CanvasStateOut:
    return project_service.get_canvas_state(db, project_id)


@router.put("/projects/{project_id}/canvas", response_model=CanvasStateOut)
def save_canvas_state(
    project_id: str, payload: CanvasStateUpdate, db: Database = Depends(get_db)
) -> CanvasStateOut:
    return project_service.save_canvas_state(db, project_id, payload)


# ---------- 素材 ----------
@router.post(
    "/projects/{project_id}/assets",
    response_model=AssetOut,
    status_code=status.HTTP_201_CREATED,
)
async def upload_asset(
    project_id: str,
    file: UploadFile = File(...),
    db: Database = Depends(get_db),
    settings: Settings = Depends(get_settings),
) -> AssetOut:
    max_bytes = settings.max_upload_bytes
    data = await file.read(max_bytes + 1)
    return project_service.import_asset(db, settings, project_id, data, file.filename)


@router.get("/projects/{project_id}/assets", response_model=AssetListOut)
def list_assets(project_id: str, db: Database = Depends(get_db)) -> AssetListOut:
    return project_service.list_assets(db, project_id)


@router.get("/projects/{project_id}/assets/{asset_id}", response_model=AssetOut)
def get_asset(project_id: str, asset_id: str, db: Database = Depends(get_db)) -> AssetOut:
    return project_service.get_asset(db, project_id, asset_id)


@router.get("/projects/{project_id}/assets/{asset_id}/file")
def get_asset_file(
    project_id: str,
    asset_id: str,
    db: Database = Depends(get_db),
    settings: Settings = Depends(get_settings),
) -> FileResponse:
    path, media_type = project_service.get_asset_file(db, settings, project_id, asset_id)
    return FileResponse(path=path, media_type=media_type)


# ---------- 图层 ----------
@router.get("/projects/{project_id}/layers", response_model=LayerListOut)
def list_layers(project_id: str, db: Database = Depends(get_db)) -> LayerListOut:
    return project_service.list_layers(db, project_id)


@router.post(
    "/projects/{project_id}/layers",
    response_model=LayerOut,
    status_code=status.HTTP_201_CREATED,
)
def create_layer(
    project_id: str, payload: LayerCreate, db: Database = Depends(get_db)
) -> LayerOut:
    return project_service.create_layer(db, project_id, payload)


@router.patch("/projects/{project_id}/layers/{layer_id}", response_model=LayerOut)
def update_layer(
    project_id: str,
    layer_id: str,
    payload: LayerUpdate,
    db: Database = Depends(get_db),
) -> LayerOut:
    return project_service.update_layer(db, project_id, layer_id, payload)


@router.get("/projects/{project_id}/layers/{layer_id}/mask")
def get_layer_mask(
    project_id: str,
    layer_id: str,
    db: Database = Depends(get_db),
    settings: Settings = Depends(get_settings),
) -> FileResponse:
    path = project_service.get_layer_mask_file(db, settings, project_id, layer_id)
    return FileResponse(path=path, media_type="image/png")


# ---------- 版本 ----------
@router.get("/projects/{project_id}/versions", response_model=VersionListOut)
def list_versions(project_id: str, db: Database = Depends(get_db)) -> VersionListOut:
    return project_service.list_versions(db, project_id)


@router.get("/projects/{project_id}/versions/compare", response_model=VersionCompareOut)
def compare_versions(
    project_id: str,
    base_version_id: str = Query(..., min_length=1),
    target_version_id: str = Query(..., min_length=1),
    db: Database = Depends(get_db),
) -> VersionCompareOut:
    return project_service.compare_versions(db, project_id, base_version_id, target_version_id)


@router.get("/projects/{project_id}/versions/{version_id}", response_model=VersionOut)
def get_version(project_id: str, version_id: str, db: Database = Depends(get_db)) -> VersionOut:
    return project_service.get_version(db, project_id, version_id)


@router.post("/projects/{project_id}/versions/{version_id}/activate", response_model=VersionOut)
def activate_version(
    project_id: str, version_id: str, db: Database = Depends(get_db)
) -> VersionOut:
    return project_service.activate_version(db, project_id, version_id)


@router.get("/projects/{project_id}/versions/{version_id}/file")
def get_version_file(
    project_id: str,
    version_id: str,
    db: Database = Depends(get_db),
    settings: Settings = Depends(get_settings),
):
    path = project_service.get_version_file(db, settings, project_id, version_id)
    return FileResponse(path=path, media_type="image/png")


# ---------- 任务 ----------
@router.post(
    "/projects/{project_id}/tasks",
    response_model=TaskOut,
    status_code=status.HTTP_202_ACCEPTED,
)
def create_task(
    project_id: str,
    payload: TaskCreate,
    db: Database = Depends(get_db),
    settings: Settings = Depends(get_settings),
) -> TaskOut:
    return task_service.create_task(db, project_id, payload, settings=settings)


@router.get("/projects/{project_id}/tasks", response_model=TaskListOut)
def list_tasks(
    project_id: str,
    status_filter: str | None = Query(default=None, alias="status"),
    db: Database = Depends(get_db),
) -> TaskListOut:
    return task_service.list_tasks(db, project_id, status=status_filter)


@router.get("/tasks/{task_id}", response_model=TaskOut)
def get_task(task_id: str, db: Database = Depends(get_db)) -> TaskOut:
    return task_service.get_task(db, task_id)


@router.post("/tasks/{task_id}/pause", response_model=TaskOut)
def pause_task(task_id: str, db: Database = Depends(get_db)) -> TaskOut:
    return task_service.pause_task(db, task_id)


@router.post("/tasks/{task_id}/resume", response_model=TaskOut)
def resume_task(task_id: str, db: Database = Depends(get_db)) -> TaskOut:
    return task_service.resume_task(db, task_id)


@router.post("/tasks/{task_id}/cancel", response_model=TaskOut)
def cancel_task(task_id: str, db: Database = Depends(get_db)) -> TaskOut:
    return task_service.cancel_task(db, task_id)


@router.post("/tasks/{task_id}/retry", response_model=TaskOut)
def retry_task(task_id: str, db: Database = Depends(get_db)) -> TaskOut:
    return task_service.retry_task(db, task_id)


# ---------- 合规 ----------
@router.post(
    "/projects/{project_id}/compliance/check", response_model=ComplianceResultOut
)
def compliance_check(
    project_id: str,
    payload: ComplianceCheckRequest,
    db: Database = Depends(get_db),
) -> ComplianceResultOut:
    with db.session() as s:
        return run_compliance_check(
            s,
            project_id,
            texts=payload.texts,
            version_id=payload.version_id,
            purpose="canvas_check",
        )


@router.get(
    "/projects/{project_id}/compliance/checks", response_model=ComplianceListOut
)
def compliance_checks(project_id: str, db: Database = Depends(get_db)) -> ComplianceListOut:
    return list_compliance_checks(db, project_id)


# ---------- 导出 ----------
@router.post(
    "/projects/{project_id}/exports",
    response_model=ExportOut,
    status_code=status.HTTP_201_CREATED,
)
def export_image(
    project_id: str,
    payload: ExportRequest,
    db: Database = Depends(get_db),
    settings: Settings = Depends(get_settings),
) -> ExportOut:
    return export_image_service(db, settings, project_id, payload)


@router.get("/projects/{project_id}/exports", response_model=ExportListOut)
def list_exports_route(project_id: str, db: Database = Depends(get_db)) -> ExportListOut:
    return list_exports(db, project_id)


@router.get("/projects/{project_id}/exports/{export_id}/file")
def get_export_file_route(
    project_id: str,
    export_id: str,
    db: Database = Depends(get_db),
    settings: Settings = Depends(get_settings),
):
    path, _filename = get_export_file(db, settings, project_id, export_id)
    return FileResponse(path=path, media_type="image/png")


# ---------- 审计 ----------
@router.get("/projects/{project_id}/audit", response_model=AuditListOut)
def list_audit_route(
    project_id: str,
    limit: int = Query(default=100, ge=1, le=500),
    db: Database = Depends(get_db),
) -> AuditListOut:
    # 校验项目存在，避免对不存在项目返回空列表
    project_service.get_project(db, project_id)
    return list_audit(db, project_id, limit=limit)

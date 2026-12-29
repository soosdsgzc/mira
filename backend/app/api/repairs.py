"""Authenticated local original-image repair preview and confirmation endpoints."""
from __future__ import annotations

from fastapi import APIRouter, Depends
from fastapi.responses import FileResponse

from app.api.deps import get_db, get_settings
from app.core.auth import require_auth
from app.core.config import Settings
from app.models.db import Database
from app.schemas.models import (
    RepairApplyRequest,
    RepairListOut,
    RepairOut,
    RepairPreviewOut,
    RepairPreviewRequest,
    RepairRemovedOut,
    SourceMappingOut,
)
from app.services import repair as repair_service

router = APIRouter(
    prefix="/api/v1/projects/{project_id}/repairs",
    dependencies=[Depends(require_auth)],
)


@router.post("/preview", response_model=RepairPreviewOut)
def preview(
    project_id: str,
    payload: RepairPreviewRequest,
    db: Database = Depends(get_db),
    settings: Settings = Depends(get_settings),
) -> RepairPreviewOut:
    return repair_service.create_preview(db, settings, project_id, payload)


@router.get("/previews/{preview_id}", response_model=RepairPreviewOut)
def read_preview(
    project_id: str,
    preview_id: str,
    db: Database = Depends(get_db),
    settings: Settings = Depends(get_settings),
) -> RepairPreviewOut:
    return repair_service.get_preview(db, settings, project_id, preview_id)


@router.get("/previews/{preview_id}/file")
def preview_file(
    project_id: str,
    preview_id: str,
    db: Database = Depends(get_db),
    settings: Settings = Depends(get_settings),
) -> FileResponse:
    path = repair_service.get_preview_file(db, settings, project_id, preview_id)
    return FileResponse(path=path, media_type="image/png", headers={"Cache-Control": "no-store"})


@router.delete("/previews/{preview_id}", response_model=RepairRemovedOut)
def cancel_preview(
    project_id: str,
    preview_id: str,
    db: Database = Depends(get_db),
    settings: Settings = Depends(get_settings),
) -> RepairRemovedOut:
    return RepairRemovedOut(removed=repair_service.cancel_preview(db, settings, project_id, preview_id))


@router.get("/source-mapping/{version_id}", response_model=SourceMappingOut)
def source_mapping(
    project_id: str,
    version_id: str,
    db: Database = Depends(get_db),
    settings: Settings = Depends(get_settings),
) -> SourceMappingOut:
    return repair_service.get_source_mapping(db, settings, project_id, version_id)


@router.post("", response_model=RepairOut, status_code=201)
def apply(
    project_id: str,
    payload: RepairApplyRequest,
    db: Database = Depends(get_db),
    settings: Settings = Depends(get_settings),
) -> RepairOut:
    return repair_service.apply_repair(db, settings, project_id, payload)


@router.get("", response_model=RepairListOut)
def list_repairs(
    project_id: str,
    db: Database = Depends(get_db),
    settings: Settings = Depends(get_settings),
) -> RepairListOut:
    return repair_service.list_repairs(db, project_id, settings)


@router.get("/{repair_id}", response_model=RepairOut)
def get_repair(project_id: str, repair_id: str, db: Database = Depends(get_db)) -> RepairOut:
    return repair_service.get_repair(db, project_id, repair_id)

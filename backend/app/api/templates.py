"""Authenticated endpoints for store templates, cross-project picking, selection and ZIP export."""
from __future__ import annotations

from fastapi import APIRouter, Depends
from fastapi.responses import FileResponse, Response

from app.api.deps import get_db
from app.api.workdesk import local
from app.api.workdesk_schema import ProblemResponse
from app.core.auth import require_auth
from app.models.db import Database
from app.services import templates as service
from app.services.template_models import (
    DraftCreate,
    DraftListOut,
    DraftPreviewOut,
    DraftPreviewRequest,
    DraftSave,
    ExampleAssetsOut,
    ExportCheckOut,
    ExportCheckRequest,
    ItemsOut,
    LibraryImport,
    LibraryImportOut,
    LibraryList,
    RecordOut,
    SelectionDetail,
    SelectionEdit,
    SelectionEditPreviewOut,
    SelectionEditPreviewRequest,
    SelectionExportListOut,
    SelectionExportOut,
    SelectionExportRequest,
    SelectionFromDraft,
    SelectionFromJob,
    SelectionListOut,
    TemplateCopy,
    TemplateCreate,
    TemplateDetail,
    TemplateEdit,
    TemplateListOut,
    TemplatePreviewOut,
    TemplatePreviewRequest,
)
from app.services.workdesk import Workdesk

router = APIRouter(
    prefix="/api/v1/studio-batch",
    dependencies=[Depends(require_auth)],
    responses={
        code: {"model": ProblemResponse}
        for code in (400, 401, 402, 403, 404, 409, 413, 415, 422, 500, 503, 507)
    },
)


# ---------- templates ----------
@router.get("/templates", response_model=TemplateListOut)
def list_templates(desk: Workdesk = Depends(local)) -> dict:
    return {"items": service.list_templates(desk)}


@router.post("/templates", response_model=TemplateDetail, status_code=201)
def create_template(
    body: TemplateCreate,
    desk: Workdesk = Depends(local),
    db: Database = Depends(get_db),
) -> dict:
    return service.create_template(desk, db, body)


@router.post("/templates/preview", response_model=TemplatePreviewOut)
def preview_template(
    body: TemplatePreviewRequest,
    desk: Workdesk = Depends(local),
    db: Database = Depends(get_db),
) -> TemplatePreviewOut:
    return service.preview_template(desk, db, body)


@router.post("/templates/example-assets", response_model=ExampleAssetsOut)
def example_assets(desk: Workdesk = Depends(local)) -> ExampleAssetsOut:
    return service.example_assets(desk)


@router.get("/templates/library", response_model=LibraryList)
def template_library(desk: Workdesk = Depends(local), db: Database = Depends(get_db)) -> LibraryList:
    return service.list_library(desk, db)


@router.get("/templates/library/thumbnail/{source_type}/{project_id}/{source_id}")
def library_thumbnail(
    source_type: str,
    project_id: str,
    source_id: str,
    desk: Workdesk = Depends(local),
    db: Database = Depends(get_db),
) -> Response:
    data = service.library_thumbnail(desk, db, source_type, project_id, source_id)
    return Response(content=data, media_type="image/png", headers={"Cache-Control": "no-store"})


@router.post("/templates/library/import", response_model=LibraryImportOut)
def import_library(
    body: LibraryImport,
    desk: Workdesk = Depends(local),
    db: Database = Depends(get_db),
) -> LibraryImportOut:
    return service.import_library(desk, db, body)


@router.get("/templates/builtin/{template_id}/cover")
def builtin_cover(template_id: str, desk: Workdesk = Depends(local)) -> FileResponse:
    path = service.template_cover_path(desk, template_id)
    return FileResponse(path, media_type="image/png", headers={"Cache-Control": "no-store"})


@router.get("/templates/{template_id}", response_model=TemplateDetail)
def get_template(template_id: str, desk: Workdesk = Depends(local)) -> dict:
    return service.get_template(desk, template_id)


@router.get("/templates/{template_id}/cover")
def template_cover(template_id: str, desk: Workdesk = Depends(local)) -> FileResponse:
    path = service.template_cover_path(desk, template_id)
    return FileResponse(path, media_type="image/png", headers={"Cache-Control": "no-store"})


@router.put("/templates/{template_id}", response_model=TemplateDetail)
def update_template(
    template_id: str, body: TemplateEdit, desk: Workdesk = Depends(local)
) -> dict:
    return service.update_template(desk, template_id, body)


@router.post("/templates/{template_id}/copy", response_model=TemplateDetail, status_code=201)
def copy_template(
    template_id: str, body: TemplateCopy, desk: Workdesk = Depends(local)
) -> dict:
    return service.copy_template(desk, template_id, body)


# ---------- template drafts ----------
@router.get("/template-drafts", response_model=DraftListOut)
def list_template_drafts(desk: Workdesk = Depends(local)) -> dict:
    return {"items": service.list_drafts(desk)}


@router.post("/template-drafts", response_model=RecordOut, status_code=201)
def create_template_draft(body: DraftCreate, desk: Workdesk = Depends(local)) -> dict:
    return service.create_draft(desk, body)


@router.get("/template-drafts/{draft_id}", response_model=RecordOut)
def get_template_draft(draft_id: str, desk: Workdesk = Depends(local)) -> dict:
    return service.get_draft(desk, draft_id)


@router.put("/template-drafts/{draft_id}", response_model=RecordOut)
def save_template_draft(
    draft_id: str, body: DraftSave, desk: Workdesk = Depends(local)
) -> dict:
    return service.save_draft(desk, draft_id, body)


@router.post("/template-drafts/{draft_id}/preview", response_model=DraftPreviewOut)
def preview_template_draft(
    draft_id: str, body: DraftPreviewRequest, desk: Workdesk = Depends(local)
) -> DraftPreviewOut:
    return service.preview_draft(desk, draft_id, body)


# ---------- selections ----------
@router.get("/selections", response_model=SelectionListOut)
def list_selections(desk: Workdesk = Depends(local)) -> dict:
    return {"items": service.list_selections(desk)}


@router.post("/selections/from-draft", response_model=SelectionDetail)
def selection_from_draft(
    body: SelectionFromDraft, desk: Workdesk = Depends(local)
) -> dict:
    return service.selection_from_draft(desk, body)


@router.post("/selections/from-job", response_model=SelectionDetail)
def selection_from_job(
    body: SelectionFromJob,
    desk: Workdesk = Depends(local),
    db: Database = Depends(get_db),
) -> dict:
    return service.selection_from_job(desk, db, body)


@router.get("/selections/{selection_id}", response_model=SelectionDetail)
def get_selection(selection_id: str, desk: Workdesk = Depends(local)) -> dict:
    return service.get_selection(desk, selection_id)


@router.put("/selections/{selection_id}/decisions", response_model=SelectionDetail)
def update_decisions(
    selection_id: str,
    body: service.DecisionsUpdate,
    desk: Workdesk = Depends(local),
) -> dict:
    return service.update_decisions(desk, selection_id, body)


@router.post("/selections/{selection_id}/edit-preview", response_model=SelectionEditPreviewOut)
def preview_selection_edit(
    selection_id: str,
    body: SelectionEditPreviewRequest,
    desk: Workdesk = Depends(local),
) -> SelectionEditPreviewOut:
    return service.preview_selection_edit(desk, selection_id, body)


@router.post("/selections/{selection_id}/edit", response_model=SelectionDetail)
def edit_selection_candidate(
    selection_id: str,
    body: SelectionEdit,
    desk: Workdesk = Depends(local),
    db: Database = Depends(get_db),
) -> dict:
    return service.edit_selection_candidate(desk, db, selection_id, body)


@router.post("/selections/{selection_id}/sync", response_model=SelectionDetail)
def sync_selection(
    selection_id: str,
    desk: Workdesk = Depends(local),
    db: Database = Depends(get_db),
) -> dict:
    return service.sync_selection(desk, db, selection_id)


@router.post("/selections/{selection_id}/export-check", response_model=ExportCheckOut)
def check_selection_export(
    selection_id: str,
    body: ExportCheckRequest,
    desk: Workdesk = Depends(local),
) -> dict:
    return service.export_check(desk, selection_id, body.revision, body.candidate_ids, body.filter)


@router.post("/selections/{selection_id}/exports", response_model=SelectionExportOut, status_code=201)
def export_selection(
    selection_id: str,
    body: SelectionExportRequest,
    desk: Workdesk = Depends(local),
) -> dict:
    return service.create_selection_export(desk, selection_id, body)


@router.get("/selections/{selection_id}/candidates/{candidate_id}/file")
def candidate_file(
    selection_id: str, candidate_id: str, desk: Workdesk = Depends(local)
) -> FileResponse:
    path, _sha = service.candidate_file(desk, selection_id, candidate_id)
    return FileResponse(path, media_type="image/png", headers={"Cache-Control": "no-store"})


@router.get("/selections/{selection_id}/candidates/{candidate_id}/thumbnail")
def candidate_thumbnail(
    selection_id: str, candidate_id: str, desk: Workdesk = Depends(local)
) -> Response:
    raw = service.candidate_thumbnail(desk, selection_id, candidate_id)
    return Response(raw, media_type="image/png", headers={"Cache-Control": "no-store"})


# ---------- immutable export records ----------
@router.get("/selection-exports", response_model=SelectionExportListOut)
def list_selection_exports(desk: Workdesk = Depends(local)) -> dict:
    return {"items": service.list_exports(desk)}


@router.get("/selection-exports/{export_id}", response_model=SelectionExportOut)
def get_selection_export(export_id: str, desk: Workdesk = Depends(local)) -> dict:
    return service.get_export(desk, export_id)


@router.get("/selection-exports/{export_id}/file")
def selection_export_file(export_id: str, desk: Workdesk = Depends(local)) -> FileResponse:
    path, filename = service.export_file(desk, export_id)
    return FileResponse(
        path,
        media_type="application/zip",
        filename=filename,
        headers={"Cache-Control": "no-store"},
    )

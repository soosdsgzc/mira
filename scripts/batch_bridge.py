"""Read-only helpers for the authenticated, local Studio interface."""
from tempfile import SpooledTemporaryFile
from zipfile import ZipFile

from fastapi import APIRouter, Depends, File, Form, UploadFile
from pydantic import TypeAdapter, ValidationError
from fastapi.responses import StreamingResponse

from app.api.deps import get_db, get_settings
from app.core.auth import require_auth
from app.core.config import Settings
from app.core.errors import AppError
from app.models.db import Database
from app.models.entities import BatchItem
from app.schemas.models import BatchTexts
from app.services import batch
from app.services.brand import get_brand_snapshot
from app.services.compliance import text_hits
from app.services.knowledge import load_compliance_wordlist
from app.services.exports import get_export_file
from app.services.usage import current_usage


def inspect_copy(db: Database, entries, proof: str) -> None:
    """Report all offending rows without saving a recipe, writing files or queuing a task."""
    try:
        if len(proof) > 10000:
            raise ValueError
        styles = TypeAdapter(list[BatchTexts | None]).validate_json(proof)
        if not 1 <= len(styles) <= 3:
            raise ValueError
    except (ValueError, ValidationError):
        raise AppError(422, "INVALID_COPY", "请核对配方文字和长度") from None
    brand = get_brand_snapshot(db)
    configs = [batch._apply_brand_to_style({"texts": plan.model_dump()}, brand)
               for plan in styles if plan is not None]
    wordlist = load_compliance_wordlist()
    issues = []
    for index, (row, filename, _) in enumerate(entries):
        item = BatchItem(**row, original_filename=filename)
        lines = [text for cfg in configs
                 for text in batch._compliance_texts(batch._overlay_texts(cfg, item), brand)]
        hits = text_hits(lines, wordlist)
        if hits:
            terms = list(dict.fromkeys(str(hit["term"]) for hit in hits))
            issues.append(f"第 {index + 1} 行「{'、'.join(terms[:3])}」")
    if issues:
        message = "、".join(issues[:2])
        if len(issues) > 2:
            message += f" 等 {len(issues)} 行"
        raise AppError(422, "COPY_BLOCKED", f"{message}需修改，请检查商品文案和品牌口号。尚未提交或计费。")


def install_batch_routes(app):
    router = APIRouter(prefix="/api/v1/studio-batch", dependencies=[Depends(require_auth)])

    @router.post("/inspect")
    def inspect(files: list[UploadFile] = File(...), csv_file: UploadFile | None = File(None),
                proof: str | None = Form(None), db: Database = Depends(get_db)):
        if not 1 <= len(files) <= batch.MAX_BATCH_ITEMS:
            raise AppError(422, "BATCH_TOO_LARGE", "请选择 1 到 30 张商品图")
        uploads = [(f.filename or "", f.file.read(20 * 1024 * 1024 + 1)) for f in files]
        csv = csv_file.file.read(batch.MAX_CSV_BYTES + 1) if csv_file else None
        entries = batch._prepare_items(uploads, csv)
        if proof is not None:
            inspect_copy(db, entries, proof)
        indices = {id(data): i for i, (_, data) in enumerate(uploads)}
        return {"items": [{**row, "filename": name, "index": indices[id(data)]}
                          for row, name, data in entries]}

    @router.get("/quote/{count}")
    def quote(count: int, db: Database = Depends(get_db), settings: Settings = Depends(get_settings)):
        max_items = batch.MAX_BATCH_ITEMS * 3
        if not 1 <= count <= max_items:
            raise AppError(422, "BATCH_TOO_LARGE", f"每批支持 1 到 {max_items} 项（SKU × 镜头/风格）")
        usage = current_usage(db, settings)
        limited = settings.model_mode == "api" and usage.budget_cny > 0
        return {"mode": settings.model_mode, "count": count,
                "cost": batch._estimated_cost(settings, count),
                "remaining": max(0, round(usage.budget_cny - usage.spent_cny, 4)) if limited else None}

    @router.get("/archive/{job_id}")
    def archive(job_id: str, db: Database = Depends(get_db), settings: Settings = Depends(get_settings)):
        job = batch.get_job(db, job_id)
        if not any(item.exports for item in job.items):
            raise AppError(409, "NO_EXPORT", "还没有可下载的成图")
        buf = SpooledTemporaryFile(max_size=8 * 1024 * 1024)
        detailed = len(job.styles) > 1 or bool(job.workflow_id)
        try:
            with ZipFile(buf, "w") as bundle:
                for item in job.items:
                    for out in item.exports:
                        path, _ = get_export_file(db, settings, item.project_id, out.id)
                        if buf.tell() + path.stat().st_size > 255 * 1024 * 1024:
                            raise AppError(413, "ZIP_TOO_LARGE", "文件较大，请在矩阵中逐张下载")
                        sku = "".join(c if c.isalnum() or c in "-_" else "_" for c in item.sku_id)
                        folder = f"{item.position + 1:02d}-{sku}"
                        if detailed:
                            label = (item.style_name or item.style_key or "").strip()
                            label = "".join(c if c.isalnum() or c in "-_" else "_" for c in label)[:24].strip("_")
                            if label:
                                folder += f"-{label}"
                        bundle.write(path, f"{folder}/{out.width}x{out.height}.png")
            buf.seek(0)
        except BaseException:
            buf.close()
            raise

        def chunks():
            with buf:
                while data := buf.read(1024 * 1024):
                    yield data

        return StreamingResponse(chunks(), media_type="application/zip")

    app.include_router(router)

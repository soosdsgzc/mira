from __future__ import annotations

import csv
import io
import json
import math
import re
import shutil
import unicodedata
from contextlib import ExitStack
from pathlib import Path
from typing import Any

from sqlalchemy import select, update
from sqlalchemy.orm import Session
from PIL import Image

from app.core.config import Settings
from app.core.errors import AppError
from app.core.paths import sanitize_upload_filename, validate_export_filename
from app.core.timeutil import new_id, now_iso
from app.models.db import Database
from app.models.entities import (
    BatchItem,
    BatchJob,
    BatchRecipe,
    ExportRecord,
    Task,
    TaskStep,
)
from app.schemas.models import (
    BatchBoard,
    BatchConsistencyOut,
    BatchItemOut,
    BatchJobCountsOut,
    BatchJobListOut,
    BatchJobOut,
    BatchOverlay,
    BatchRecipeCreate,
    BatchRecipeListOut,
    BatchRecipeOut,
    BatchStyleOut,
    BatchTexts,
    CanvasStateUpdate,
    ExportOut,
    ProjectCreate,
    TaskCreate,
)
from app.services import projects as project_service
from app.services import story_render
from app.services.workdesk import Shot
from app.services import tasks as task_service
from app.services.audit import log_audit, log_event
from app.services.brand import get_brand_snapshot
from app.services.batch_render import render_batch_export
from app.services.compliance import compliance_message, run_compliance_check
from app.services.exports import _export_out, get_export_file
from app.services.images import atomic_write_bytes, inspect_image_bytes
from app.services.knowledge import get_channel, get_suite_template
from app.services.projects import (
    get_version_row,
    project_sandbox,
    save_canvas_state,
    version_file_path,
)
from app.services.usage import current_usage
from app.services.studio import LocalSet, open_product, prepare_cut

MAX_BATCH_ITEMS = 30
MAX_CSV_BYTES = 1_000_000
MAX_STATE_BYTES = 5 * 1024 * 1024

_HEADER_ALIASES = {
    "sku_id": {"sku_id", "skuid", "sku", "sku编号", "sku编码", "编号", "货号"},
    "filename": {"filename", "file", "文件名", "图片", "图片文件名"},
    "product_name": {"product_name", "productname", "商品名", "商品名称", "品名", "名称", "name", "title"},
    "selling_point": {"selling_point", "sellingpoint", "卖点", "产品卖点", "slogan", "subtitle"},
    "price": {"price", "价格", "售价", "到手价"},
}

_PLACEHOLDER_RE = re.compile(r"\{([a-zA-Z_][a-zA-Z0-9_]*)\}")


def _clean_header(value: str) -> str:
    return re.sub(r"[\s_\-]+", "", (value or "").strip().lower())


_ALIAS_LOOKUP = {
    _clean_header(alias): key for key, aliases in _HEADER_ALIASES.items() for alias in aliases
}


def _dedupe_channels(channels: list[str]) -> list[str]:
    seen: set[str] = set()
    out: list[str] = []
    for channel_key in channels:
        spec = get_channel(channel_key)
        if spec.key not in seen:
            seen.add(spec.key)
            out.append(spec.key)
    if not out:
        raise AppError(422, "VALIDATION_ERROR", "批量配方至少需要一个导出渠道")
    return out


def _state_bytes(state: dict[str, Any]) -> int:
    return len(json.dumps(state, ensure_ascii=False, default=str).encode("utf-8"))


def _recipe_to_out(row: BatchRecipe) -> BatchRecipeOut:
    cfg = row.config or {}
    return BatchRecipeOut(
        id=row.id,
        name=row.name,
        scene_description=cfg.get("scene_description"),
        mode=cfg.get("mode", "draft"),
        relight_direction=cfg.get("relight_direction", "top-left"),
        relight_intensity=float(cfg.get("relight_intensity", 0.5)),
        upscale_target=cfg.get("upscale_target", "2K"),
        channels=list(cfg.get("channels") or []),
        texts=BatchTexts(**cfg["texts"]) if cfg.get("texts") else None,
        overlay=BatchOverlay(**(cfg.get("overlay") or {})),
        boards={k: BatchBoard(**v) for k, v in (cfg.get("boards") or {}).items()},
        seed=cfg.get("seed"),
        state=row.state or {},
        created_at=row.created_at,
        updated_at=row.updated_at,
    )


def create_recipe(db: Database, payload: BatchRecipeCreate) -> BatchRecipeOut:
    if _state_bytes(payload.state) > MAX_STATE_BYTES:
        raise AppError(413, "CANVAS_STATE_TOO_LARGE", "配方画布状态超过 5MB 上限")
    channels = _dedupe_channels(payload.channels)
    board_keys = set(payload.boards.keys())
    if not board_keys.issubset(set(channels)):
        raise AppError(422, "VALIDATION_ERROR", "boards 只能配置配方已选择的渠道（1:1/3:4/9:16/16:9）")
    now = now_iso()
    config = {
        "scene_description": payload.scene_description,
        "mode": payload.mode,
        "relight_direction": payload.relight_direction,
        "relight_intensity": payload.relight_intensity,
        "upscale_target": payload.upscale_target,
        "channels": channels,
        "texts": payload.texts.model_dump() if payload.texts else None,
        "overlay": payload.overlay.model_dump(),
        "boards": {key: board.model_dump() for key, board in payload.boards.items()},
        "seed": payload.seed,
    }
    row = BatchRecipe(
        id=new_id(),
        name=payload.name,
        config=config,
        state=payload.state,
        created_at=now,
        updated_at=now,
    )
    with db.session() as s:
        s.add(row)
        s.flush()
        log_audit(
            s,
            event_type="batch_recipe_created",
            tool_name="batch_recipe",
            action="create",
            decision="allow",
            summary="保存批量配方",
            meta={"recipe_id": row.id, "channels": channels, "name": row.name},
        )
        return _recipe_to_out(row)


def list_recipes(db: Database) -> BatchRecipeListOut:
    with db.session() as s:
        rows = s.scalars(
            select(BatchRecipe).order_by(BatchRecipe.created_at.desc(), BatchRecipe.id.desc())
        ).all()
        return BatchRecipeListOut(items=[_recipe_to_out(r) for r in rows])


def get_recipe(db: Database, recipe_id: str) -> BatchRecipeOut:
    with db.session() as s:
        row = s.get(BatchRecipe, recipe_id)
        if row is None:
            raise AppError(404, "BATCH_RECIPE_NOT_FOUND", "批量配方不存在")
        return _recipe_to_out(row)


def delete_recipe(db: Database, recipe_id: str) -> dict[str, bool]:
    with db.session() as s:
        row = s.get(BatchRecipe, recipe_id)
        if row is None:
            raise AppError(404, "BATCH_RECIPE_NOT_FOUND", "批量配方不存在")
        s.delete(row)
        s.flush()
        return {"deleted": True}


def _estimated_cost(settings: Settings, item_count: int) -> float:
    if settings.model_mode != "api":
        return 0.0
    # 单 SKU 保守估算：最多 5 次图像调用（mask 兜底）+ 约 2000 输入 / 1000 输出 token 的 VLM 余量
    per_item = (
        5 * settings.cost_per_image_cny
        + 2.0 * settings.cost_per_1k_input_tokens_cny
        + 1.0 * settings.cost_per_1k_output_tokens_cny
    )
    return round(per_item * item_count, 4)


def _check_batch_budget(db: Database, settings: Settings, item_count: int) -> float:
    estimate = _estimated_cost(settings, item_count)
    if settings.model_mode != "api" or settings.monthly_budget_cny <= 0:
        return estimate
    usage = current_usage(db, settings)
    remaining = max(0.0, round(usage.budget_cny - usage.spent_cny, 4))
    if estimate > remaining + 1e-9:
        log_event(
            db,
            event_type="budget_blocked",
            tool_name="batch_job",
            action="batch_estimate",
            decision="deny",
            summary="批量任务预估费用超过本月剩余预算",
            meta={
                "estimated_cost_cny": estimate,
                "remaining_cny": remaining,
                "budget_cny": usage.budget_cny,
                "spent_cny": usage.spent_cny,
                "item_count": item_count,
            },
        )
        raise AppError(
            402,
            "BUDGET_EXCEEDED",
            f"本批预估费用约 ¥{estimate:.2f}，本月剩余预算约 ¥{remaining:.2f}，不足；"
            "请调整 APP_MONTHLY_BUDGET_CNY、减少 SKU 数量或切换 APP_MODEL_MODE=mock",
        )
    return estimate


def _parse_csv(raw: bytes) -> list[dict[str, str]]:
    if len(raw) > MAX_CSV_BYTES:
        raise AppError(413, "INVALID_CSV", "CSV 文件超过 1MB 上限")
    text = ""
    for encoding in ("utf-8-sig", "gb18030"):
        try:
            text = raw.decode(encoding)
            break
        except Exception:
            continue
    if not text.strip():
        raise AppError(422, "INVALID_CSV", "CSV 文件为空或编码不支持（请使用 UTF-8）")
    try:
        reader = csv.reader(io.StringIO(text))
        rows = [r for r in reader if any((c or "").strip() for c in r)]
    except Exception:
        raise AppError(422, "INVALID_CSV", "CSV 解析失败")
    if len(rows) < 2:
        raise AppError(422, "INVALID_CSV", "CSV 需要包含表头和至少一行 SKU 数据")
    headers = [_ALIAS_LOOKUP.get(_clean_header(h)) for h in rows[0]]
    if not any(headers):
        raise AppError(
            422,
            "INVALID_CSV",
            "CSV 表头无法识别；支持 sku_id/filename/product_name/selling_point/price（或对应中文列名）",
        )
    parsed: list[dict[str, str]] = []
    for row in rows[1:]:
        item: dict[str, str] = {}
        for index, key in enumerate(headers):
            if key is None:
                continue
            value = row[index].strip() if index < len(row) and row[index] is not None else ""
            item[key] = value
        if not any(item.values()):
            continue
        parsed.append(item)
    if not parsed:
        raise AppError(422, "INVALID_CSV", "CSV 没有有效的 SKU 数据行")
    if len(parsed) > MAX_BATCH_ITEMS:
        raise AppError(422, "BATCH_TOO_LARGE", f"单批最多 {MAX_BATCH_ITEMS} 个 SKU")
    if not any(("sku_id" in r and r["sku_id"]) or ("filename" in r and r["filename"]) for r in parsed):
        raise AppError(422, "INVALID_CSV", "CSV 需要包含 sku_id 或 filename 列用于匹配图片")
    return parsed


def _basename(name: str) -> str:
    return unicodedata.normalize("NFC", name.replace("\\", "/").rsplit("/", 1)[-1].strip())


def _match_uploads(
    uploads: list[tuple[str, str, bytes]], rows: list[dict[str, str]]
) -> list[int]:
    """Reserve exact matches across the whole sheet before trying weaker fallbacks."""
    available = set(range(len(uploads)))
    matches: dict[int, int] = {}
    names = [(_basename(raw), safe.casefold()) for safe, raw, _ in uploads]
    for rank in range(4):
        for n, row in enumerate(rows):
            if n in matches:
                continue
            given = _basename(row.get("filename") or "")
            sku = _basename(row.get("sku_id") or "").casefold()
            if (rank < 3 and not given) or (rank == 3 and not sku):
                continue
            candidates = []
            for i in sorted(available):
                raw, safe = names[i]
                if rank == 0:
                    hit = given == raw
                elif rank == 1:
                    hit = given.casefold() == raw.casefold()
                elif rank == 2:
                    hit = sanitize_upload_filename(given).casefold() == safe
                else:
                    hit = sku in {Path(raw).stem.casefold(), Path(safe).stem}
                if hit:
                    candidates.append(i)
            if not candidates:
                continue
            if len({names[i][0] for i in candidates}) > 1:
                raise AppError(422, "CSV_IMAGE_MISMATCH", f"CSV 第 {n + 2} 行匹配到多张图片，请填写完整原文件名")
            matches[n] = candidates[0]
            available.remove(candidates[0])

    for n in range(len(rows)):
        if n not in matches:
            raise AppError(422, "CSV_IMAGE_MISMATCH",
                           f"CSV 第 {n + 2} 行没有匹配图片，请核对文件名（含扩展名）或 SKU 编号")
    return [matches[n] for n in range(len(rows))] + sorted(available)


def _prepare_items(
    uploads: list[tuple[str, bytes]], csv_bytes: bytes | None
) -> list[tuple[dict[str, str], str, bytes]]:
    if not uploads:
        raise AppError(422, "VALIDATION_ERROR", "至少上传一张商品图")
    if len(uploads) > MAX_BATCH_ITEMS:
        raise AppError(422, "BATCH_TOO_LARGE", f"单批最多 {MAX_BATCH_ITEMS} 个 SKU")
    validated: list[tuple[str, str, bytes]] = []
    for filename, data in uploads:
        if len(data) == 0:
            raise AppError(415, "INVALID_IMAGE", f"文件为空：{filename}")
        if len(data) > 20 * 1024 * 1024:
            raise AppError(413, "FILE_TOO_LARGE", f"图片超过上传上限：{filename}")
        inspect_image_bytes(data)
        raw_name = (filename or "").strip() or "product.png"
        safe_name = sanitize_upload_filename(raw_name, default="product.png")
        validated.append((safe_name, raw_name, data))
    rows = _parse_csv(csv_bytes) if csv_bytes is not None else []
    # Rank raw names before safe aliases. "主 图" and "主_图" share an on-disk
    # spelling, but a CSV with those two names must still select the right images.
    ordered = _match_uploads(validated, rows)
    normalized: list[tuple[dict[str, str], str, bytes]] = []
    seen_skus: set[str] = set()
    explicit: dict[int, str] = {}
    for index, row in enumerate(rows):
        supplied = (row.get("sku_id") or "").strip()
        if supplied:
            sku = sanitize_upload_filename(supplied, default=f"SKU{index + 1}")[:64]
            if sku.casefold() in seen_skus:
                raise AppError(422, "DUPLICATE_SKU", f"SKU 编号重复：{sku}")
            explicit[index] = sku
            seen_skus.add(sku.casefold())

    for index, upload_index in enumerate(ordered):
        filename, _, data = validated[upload_index]
        row = rows[index] if index < len(rows) else {}
        sku = explicit.get(index)
        if not sku:
            base = sanitize_upload_filename(Path(filename).stem, default=f"SKU{index + 1}")[:64]
            sku = base
            suffix = 2
            while sku.casefold() in seen_skus:
                tail = f"_{suffix}"
                sku = base[:64 - len(tail)] + tail
                suffix += 1
            seen_skus.add(sku.casefold())
        product_name = (row.get("product_name") or "").strip() or Path(filename).stem
        selling_point = (row.get("selling_point") or "").strip()
        price = (row.get("price") or "").strip()
        if len(product_name) > 120 or len(selling_point) > 160 or len(price) > 40:
            raise AppError(422, "INVALID_CSV", "CSV 字段过长（商品名≤120、卖点≤160、价格≤40）")
        normalized.append(
            (
                {
                    "sku_id": sku,
                    "product_name": product_name,
                    "selling_point": selling_point,
                    "price": price,
                },
                filename,
                data,
            )
        )
    return normalized


def _variables(item: BatchItem) -> dict[str, str]:
    # The fallback filename identifies the row only. Apply this rule to saved
    # canvas captions and to exports, while leaving explicit {sku_id} intact.
    product = (item.product_name or "").strip()
    if product == Path(item.original_filename or "").stem.strip():
        product = ""
    return {
        "sku_id": item.sku_id or "",
        "product_name": product,
        "selling_point": item.selling_point or "",
        "price": item.price or "",
    }


def _render_text(template: str | None, values: dict[str, str]) -> str | None:
    if template is None:
        return None
    rendered = _PLACEHOLDER_RE.sub(lambda m: values.get(m.group(1), m.group(0)), template).strip()
    return rendered or None


def _render_obj(obj: Any, values: dict[str, str], asset_id: str) -> Any:
    if isinstance(obj, str):
        rendered = _PLACEHOLDER_RE.sub(lambda m: values.get(m.group(1), m.group(0)), obj)
        return rendered.replace("__ASSET__", asset_id)
    if isinstance(obj, list):
        return [_render_obj(v, values, asset_id) for v in obj]
    if isinstance(obj, dict):
        return {k: _render_obj(v, values, asset_id) for k, v in obj.items()}
    return obj


def _overlay_texts(config: dict[str, Any], item: BatchItem) -> dict[str, str]:
    texts_cfg = config.get("texts") or {}
    values = _variables(item)
    out: dict[str, str] = {}
    for key in ("brand", "headline", "selling_point", "price"):
        template = texts_cfg.get(key)
        if key == "price" and template and "{price}" in template:
            if not values["price"]:
                continue
            prefix = config.get("price_prefix") or ""
            if prefix and values["price"].startswith(prefix) and template.startswith(prefix):
                template = template[len(prefix):]
            if values["price"].startswith(("¥", "￥")):
                template = re.sub(r"[¥￥]\s*\{price\}", "{price}", template)
        rendered = _render_text(template, values)
        if rendered:
            out[key] = rendered
    return out


def _compliance_texts(
    overlay_texts: dict[str, str],
    brand: dict[str, Any] | None = None,
    overlay: dict[str, Any] | None = None,
) -> list[str]:
    texts = [value for value in overlay_texts.values() if value and value.strip()]
    if (
        brand
        and brand.get("configured")
        and brand.get("slogan")
        and (overlay or {}).get("enabled", True)
    ):
        slogan = str(brand["slogan"]).strip()
        if slogan and slogan not in texts:
            texts.append(slogan)
    return texts


def _job_styles(job: BatchJob) -> list[BatchStyleOut]:
    cfg = job.config or {}
    styles = cfg.get("styles")
    if isinstance(styles, list) and styles:
        out: list[BatchStyleOut] = []
        for index, style in enumerate(styles):
            if not isinstance(style, dict):
                continue
            out.append(
                BatchStyleOut(
                    key=str(style.get("key") or f"style{index + 1}"),
                    recipe_id=str(style.get("recipe_id") or job.recipe_id),
                    recipe_name=str(style.get("name") or job.recipe_name),
                )
            )
        if out:
            return out
    return [BatchStyleOut(key="style1", recipe_id=job.recipe_id, recipe_name=job.recipe_name)]


def _style_config(job: BatchJob, item: BatchItem) -> dict[str, Any]:
    cfg = job.config or {}
    styles = cfg.get("styles")
    if isinstance(styles, list) and styles:
        for style in styles:
            if isinstance(style, dict) and item.style_key and style.get("key") == item.style_key:
                return style.get("config") or {}
        if isinstance(styles[0], dict):
            return styles[0].get("config") or {}
    return cfg


def _apply_brand_to_style(cfg: dict[str, Any], brand: dict[str, Any]) -> dict[str, Any]:
    """套用本机品牌套件的默认文字（品牌名/价格前缀）；配方已填写时以配方为准。"""
    out = dict(cfg)
    if not brand.get("configured"):
        return out
    if not isinstance(out.get("texts"), dict):
        return out
    texts = dict(out["texts"])
    if not (texts.get("brand") or "").strip() and brand.get("brand_name"):
        texts["brand"] = brand["brand_name"]
    price = texts.get("price")
    prefix = (brand.get("price_prefix") or "").strip()
    if isinstance(price, str) and prefix and "{price}" in price:
        out["price_prefix"] = prefix
        if not price.startswith(prefix) and not (prefix in {"¥", "￥"} and price.startswith(("¥", "￥"))):
            texts["price"] = prefix + price
    out["texts"] = texts
    return out


def _remove_uncommitted_project(settings: Settings, project_id: str) -> None:
    # Only newly allocated, never committed project ids are registered for cleanup.
    folder = settings.projects_dir / project_id
    if folder.parent == settings.projects_dir and re.fullmatch(r"[0-9a-f]{32}", project_id):
        shutil.rmtree(folder, ignore_errors=True)


def create_job(
    db: Database,
    settings: Settings,
    *,
    name: str,
    recipe_id: str | None = None,
    recipe_ids: list[str] | None = None,
    suite_id: str | None = None,
    suite_note: str = "",
    suite_channels: list[str] | None = None,
    draft_id: str | None = None,
    confirmed: bool,
    uploads: list[tuple[str, bytes]],
    csv_bytes: bytes | None = None,
) -> BatchJobOut:
    if draft_id and not re.fullmatch("[a-f0-9]{32}", draft_id):
        raise AppError(422, "BAD_DRAFT_ID", "无效的草稿标识")
    clean_name = (name or "").strip()
    if not clean_name or len(clean_name) > 120:
        raise AppError(422, "VALIDATION_ERROR", "批量任务名称需为 1–120 字")
    if not confirmed:
        raise AppError(409, "CONFIRMATION_REQUIRED", "批量生成会产生模型费用，需要确认后提交（confirmed=true）")
    brand = get_brand_snapshot(db)
    style_defs: list[dict[str, Any]] = []
    workflow_meta: dict[str, Any] | None = None
    if suite_id:
        if recipe_id or recipe_ids:
            raise AppError(422, "VALIDATION_ERROR", "suite_id 与 recipe_id/recipe_ids 不能同时使用")
        template = get_suite_template(suite_id)
        channels = _dedupe_channels(list(template.get("channels") or []))
        if suite_channels:
            if any(c not in channels for c in suite_channels):
                raise AppError(422, "INVALID_CHANNEL", "请从本套图支持的规格中选择")
            channels = _dedupe_channels(suite_channels)
        suite_note = suite_note.strip()
        overlay_cfg = dict(template.get("overlay") or {})
        overlay_cfg.setdefault("enabled", True)
        if not overlay_cfg.get("ink"):
            overlay_cfg["ink"] = (
                brand.get("text_color") if brand.get("configured") else None
            ) or "#ffffff"
        for shot in template.get("shots") or []:
            shot_key = str(shot.get("key") or "").strip()
            if not shot_key:
                continue
            description = shot.get("scene_description") or ""
            if suite_note:
                description += "\n补充要求：" + suite_note
                if len(description) > 500:
                    raise AppError(422, "BRIEF_TOO_LONG", "补充要求过长，请缩短后再提交")
            shot_cfg: dict[str, Any] = {
                "scene_description": description,
                "mode": template.get("mode") or "draft",
                "relight_direction": template.get("relight_direction") or "top-left",
                "relight_intensity": float(template.get("relight_intensity", 0.5)),
                "upscale_target": template.get("upscale_target") or "2K",
                "channels": channels,
                "texts": dict(template.get("texts") or {}),
                "overlay": overlay_cfg,
                "boards": shot.get("boards") or template.get("boards") or {},
                "seed": template.get("seed"),
                "state": {},
            }
            shot_cfg = _apply_brand_to_style(shot_cfg, brand)
            style_defs.append(
                {
                    "key": shot_key,
                    "name": str(shot.get("name") or shot_key),
                    "recipe_id": f"suite:{template['id']}"[:32],
                    "config": shot_cfg,
                }
            )
        if not style_defs:
            raise AppError(422, "VALIDATION_ERROR", "套图模板没有可执行的镜头")
        workflow_meta = {"id": template["id"], "name": template["name"]}
        multi = len(style_defs) > 1
        config: dict[str, Any] = {
            "workflow": workflow_meta,
            "styles": style_defs,
            "channels": channels,
            "brand": brand,
        }
        job_recipe_id = f"suite:{template['id']}"[:32]
        job_recipe_name = str(template.get("name") or template["id"])[:120]
        log_summary_styles = f"{len(style_defs)} 个镜头"
    else:
        ordered_ids: list[str] = []
        for rid in ([recipe_id] if recipe_id else []) + (recipe_ids or []):
            rid = (rid or "").strip()
            if rid and rid not in ordered_ids:
                ordered_ids.append(rid)
        if not ordered_ids:
            raise AppError(422, "VALIDATION_ERROR", "缺少 recipe_id、recipe_ids 或 suite_id")
        if len(ordered_ids) > 3:
            raise AppError(422, "VALIDATION_ERROR", "单批最多支持 3 种风格")
        recipes = [get_recipe(db, rid) for rid in ordered_ids]
        channel_sets = [tuple(r.channels) for r in recipes]
        if len(set(channel_sets)) > 1:
            raise AppError(422, "RECIPE_CHANNELS_MISMATCH", "多种风格时各配方的导出渠道必须一致")
        channels = list(recipes[0].channels)
        multi = len(recipes) > 1
        for index, recipe in enumerate(recipes):
            recipe_cfg = {
                "scene_description": recipe.scene_description,
                "mode": recipe.mode,
                "relight_direction": recipe.relight_direction,
                "relight_intensity": recipe.relight_intensity,
                "upscale_target": recipe.upscale_target,
                "channels": list(recipe.channels),
                "texts": recipe.texts.model_dump() if recipe.texts else None,
                "overlay": recipe.overlay.model_dump(),
                "boards": {key: b.model_dump() for key, b in recipe.boards.items()},
                "seed": recipe.seed,
                "state": recipe.state,
            }
            recipe_cfg = _apply_brand_to_style(recipe_cfg, brand)
            style_defs.append(
                {
                    "key": f"style{index + 1}",
                    "name": recipe.name,
                    "recipe_id": recipe.id,
                    "config": recipe_cfg,
                }
            )
        if multi:
            config = {"styles": style_defs, "channels": channels, "brand": brand}
        else:
            config = style_defs[0]["config"]
            config["brand"] = brand
            config["seed"] = recipes[0].seed
        job_recipe_id = recipes[0].id
        job_recipe_name = (recipes[0].name if not multi else " / ".join(r.name for r in recipes))[:120]
        log_summary_styles = f"{len(recipes)} 种风格"
    entries = _prepare_items(uploads, csv_bytes)
    item_total = len(entries) * len(style_defs)
    estimate = _check_batch_budget(db, settings, item_total)
    job_id = draft_id or new_id()
    # Publish the job, every item, and all queue entries together. A scheduler tick
    # must never see an unbound item or start charging for an incomplete submission.
    with ExitStack() as rollback:
        if brand.get("configured") and brand.get("logo_relpath"):
            source_logo = settings.data_dir / brand["logo_relpath"]
            if source_logo.exists():
                target_rel = f"brand/jobs/{job_id}.png"
                target_logo = settings.data_dir / target_rel
                target_logo.parent.mkdir(parents=True, exist_ok=True)
                rollback.callback(target_logo.unlink, missing_ok=True)
                shutil.copyfile(source_logo, target_logo)
                brand = {**brand, "logo_relpath": target_rel}
                config["brand"] = brand
        now = now_iso()
        with db.session() as s:
            job = BatchJob(
                id=job_id,
                name=clean_name,
                recipe_id=job_recipe_id,
                recipe_name=job_recipe_name,
                config=config,
                channels=channels,
                status="queued",
                confirmed=True,
                estimated_cost_cny=estimate,
                total_items=item_total,
                created_at=now,
                started_at=None,
                finished_at=None,
                updated_at=now,
            )
            s.add(job)
            s.flush()
            position = 0
            blocked = 0
            for row, filename, data in entries:
                for style in style_defs:
                    style_cfg = style["config"]
                    item_id = new_id()
                    suffix = f" · {style['name']}" if multi else ""
                    project_name = (f"{clean_name} · {row['sku_id']}{suffix}")[:200]
                    project = project_service.create_project(
                        db, settings, ProjectCreate(name=project_name, sku_code=row["sku_id"]), session=s
                    )
                    rollback.callback(_remove_uncommitted_project, settings, project.id)
                    asset = project_service.import_asset(db, settings, project.id, data, filename, session=s)
                    item_row = BatchItem(
                        id=item_id,
                        job_id=job_id,
                        position=position,
                        sku_id=row["sku_id"],
                        product_name=row["product_name"],
                        selling_point=row["selling_point"],
                        price=row["price"],
                        original_filename=filename,
                        project_id=project.id,
                        task_id=None,
                        status="queued",
                        error_code=None,
                        error_message=None,
                        version_id=None,
                        style_key=style["key"] if multi else None,
                        style_name=style["name"],
                        exports=[],
                        created_at=now,
                        updated_at=now,
                    )
                    if style_cfg.get("state") or draft_id:
                        rendered_state = _render_obj(style_cfg.get("state") or {}, _variables(item_row), asset.id)
                        if draft_id:
                            # A newly created shot should reopen on its chosen channel and brief.
                            studio = rendered_state.setdefault("studio", {})
                            if isinstance(studio, dict):
                                studio.setdefault("asset", asset.id)
                                studio.setdefault("selected", "a")
                                studio.setdefault("ratio", channels[0])
                                studio.setdefault("mode", style_cfg.get("mode") or "draft")
                                studio.setdefault("prompt", style_cfg.get("scene_description") or "")
                        save_canvas_state(
                            db,
                            project.id,
                            CanvasStateUpdate(schema_version=1, state=rendered_state),
                            session=s,
                        )
                    overlay_texts = _overlay_texts(style_cfg, item_row)
                    payload: dict[str, Any] = {
                        "asset_id": asset.id,
                        "mode": style_cfg.get("mode") or "draft",
                        "relight_direction": style_cfg.get("relight_direction") or "top-left",
                        "relight_intensity": float(style_cfg.get("relight_intensity", 0.5)),
                        "upscale_target": style_cfg.get("upscale_target") or "2K",
                        "extra_texts": _compliance_texts(
                            overlay_texts, brand, style_cfg.get("overlay")
                        ),
                    }
                    if payload["extra_texts"]:
                        gate = run_compliance_check(
                            s, project.id, texts=payload["extra_texts"], purpose="batch_precheck"
                        )
                        if not gate.passed:
                            # No task is created, so neither scheduler nor retry can bill this SKU.
                            item_row.status = "failed"
                            item_row.error_code = "COMPLIANCE_BLOCKED"
                            item_row.error_message = "未调用模型。" + compliance_message(gate)
                            s.add(item_row)
                            position += 1
                            blocked += 1
                            continue
                    if style_cfg.get("scene_description"):
                        payload["scene_description"] = style_cfg["scene_description"]
                    if style_cfg.get("seed") is not None:
                        payload["seed"] = style_cfg["seed"]
                    task = task_service.create_task(
                        db,
                        project.id,
                        TaskCreate(type="pipeline", priority="P2", payload=payload),
                        settings=settings, session=s,
                    )
                    item_row.task_id = task.id
                    s.add(item_row)
                    position += 1
            if blocked:
                estimate = _estimated_cost(settings, item_total - blocked)
                job.estimated_cost_cny = estimate
            log_audit(
                s,
                event_type="batch_created",
                tool_name="batch_job",
                action="create",
                decision="allow",
                summary=(
                    f"创建套图任务：{len(entries)} 个 SKU × {len(style_defs)} 个镜头 × {len(channels)} 渠道"
                    if workflow_meta
                    else f"创建批量任务：{len(entries)} 个 SKU × {log_summary_styles} × {len(channels)} 渠道"
                ),
                meta={
                    "job_id": job_id,
                    "recipe_ids": [style["recipe_id"] for style in style_defs] if not workflow_meta else [],
                    "workflow_id": workflow_meta["id"] if workflow_meta else None,
                    "skus": len(entries),
                    "styles": len(style_defs),
                    "items": item_total,
                    "blocked_before_model": blocked,
                    "channels": channels,
                    "estimated_cost_cny": estimate,
                },
            )
        rollback.pop_all()
    advance_batch_jobs(db, settings, job_id=job_id)
    return get_job(db, job_id)


def _job_counts(items: list[BatchItem]) -> BatchJobCountsOut:
    counts = BatchJobCountsOut(total=len(items))
    for item in items:
        key = item.status if item.status in {
            "queued", "running", "paused", "succeeded", "partially_succeeded", "failed", "canceled"
        } else "queued"
        if item.status == "export_pending":
            key = "running"
        setattr(counts, key, getattr(counts, key) + 1)
    return counts


def _item_to_out(item: BatchItem, task: Task | None, output: dict[str, Any] | None) -> BatchItemOut:
    output = output if isinstance(output, dict) else {}
    raw_zh, raw_en = output.get("prompt_zh"), output.get("prompt_en")
    auto_prompt = raw_zh if isinstance(raw_zh, str) and raw_zh.strip() else None
    auto_prompt_en = raw_en if isinstance(raw_en, str) and raw_en.strip() else None
    exports: list[ExportOut] = []
    for raw in item.exports or []:
        try:
            exports.append(ExportOut(**raw))
        except Exception:
            continue
    return BatchItemOut(
        id=item.id,
        job_id=item.job_id,
        position=item.position,
        sku_id=item.sku_id,
        product_name=item.product_name,
        selling_point=item.selling_point,
        price=item.price,
        original_filename=item.original_filename,
        project_id=item.project_id,
        task_id=item.task_id,
        task_status=task.status if task else None,
        task_progress=float(task.progress) if task else None,
        status=item.status,
        error_code=item.error_code,
        error_message=item.error_message,
        version_id=item.version_id,
        style_key=item.style_key,
        style_name=item.style_name,
        auto_prompt=auto_prompt,
        auto_prompt_en=auto_prompt_en,
        exports=exports,
        created_at=item.created_at,
        updated_at=item.updated_at,
    )


def _job_to_out(session: Session, job: BatchJob) -> BatchJobOut:
    items = session.scalars(
        select(BatchItem).where(BatchItem.job_id == job.id).order_by(BatchItem.position.asc())
    ).all()
    # The matrix polls every 1.5 seconds. Read tasks and prompts in two
    # queries per job, independent of the SKU and style counts.
    ids = [item.task_id for item in items if item.task_id]
    tasks = {task.id: task for task in session.scalars(select(Task).where(Task.id.in_(ids)))}
    prompts = dict(session.execute(
        select(TaskStep.task_id, TaskStep.output)
        .where(TaskStep.task_id.in_(ids), TaskStep.tool_name == "analyze_product_image",
               TaskStep.status == "succeeded")
        .order_by(TaskStep.step_index.desc())
    ).all())
    workflow = (job.config or {}).get("workflow") or {}
    return BatchJobOut(
        id=job.id,
        name=job.name,
        recipe_id=job.recipe_id,
        recipe_name=job.recipe_name,
        status=job.status,
        channels=list(job.channels or []),
        styles=_job_styles(job),
        story=({**job.config["story"], "frames": job.config["frames"], "copies":len(job.config.get("copy") or {})}
               if (job.config or {}).get("story") else None),
        seed=(job.config or {}).get("seed") if not (job.config or {}).get("styles") else None,
        workflow_id=str(workflow.get("id") or "") or None,
        workflow_name=str(workflow.get("name") or "") or None,
        confirmed=bool(job.confirmed),
        estimated_cost_cny=float(job.estimated_cost_cny or 0.0),
        total_items=int(job.total_items or len(items)),
        counts=_job_counts(items),
        items=[_item_to_out(item, tasks.get(item.task_id), prompts.get(item.task_id)) for item in items],
        created_at=job.created_at,
        started_at=job.started_at,
        finished_at=job.finished_at,
        updated_at=job.updated_at,
    )


def get_job(db: Database, job_id: str) -> BatchJobOut:
    with db.session() as s:
        job = s.get(BatchJob, job_id)
        if job is None:
            raise AppError(404, "BATCH_JOB_NOT_FOUND", "批量任务不存在")
        return _job_to_out(s, job)


def list_jobs(db: Database) -> BatchJobListOut:
    with db.session() as s:
        jobs = s.scalars(
            select(BatchJob).order_by(BatchJob.created_at.desc(), BatchJob.id.desc())
        ).all()
        return BatchJobListOut(items=[_job_to_out(s, job) for job in jobs])


_TASK_TO_ITEM = {
    "queued": "queued",
    "running": "running",
    "canceling": "running",
    "paused": "paused",
    "canceled": "canceled",
    "failed": "failed",
    "succeeded": "succeeded",
}
_TERMINAL_JOB = {"succeeded", "partially_succeeded", "failed", "canceled"}


def _local_set(s: Session, settings: Settings, item: BatchItem) -> LocalSet | None:
    """Reframe only a local mock whose original asset, mask and scene are known."""
    outputs = dict(s.execute(
        select(TaskStep.tool_name, TaskStep.output)
        .where(TaskStep.task_id == item.task_id, TaskStep.status == "succeeded",
               TaskStep.tool_name.in_(("extract_product_mask", "generate_product_image", "relight_image")))
        .order_by(TaskStep.step_index)
    ).all())
    mask = outputs.get("extract_product_mask") or {}
    generated = (outputs.get("generate_product_image") or {}).get("meta") or {}
    lighting = (outputs.get("relight_image") or {}).get("meta") or {}
    scene = generated.get("studio_scene")
    if not mask.get("mock") or not generated.get("mock") or not lighting.get("mock"):
        return None
    if scene not in {"ice", "stone", "rouge", "pearl", "white"}:
        return None
    try:
        asset = project_service.get_asset_row(s, item.project_id, mask["asset_id"])
        layer = project_service.get_layer_row(s, item.project_id, mask["layer_id"])
        if not layer.mask_relpath or layer.asset_id != asset.id:
            return None
        path = project_service.asset_file_path(settings, item.project_id, asset)
        matte = project_sandbox(settings, item.project_id).resolve_rel(layer.mask_relpath)
        cut = prepare_cut(open_product(path.read_bytes(), limit=2400), matte.read_bytes())
    except (AppError, KeyError, OSError):
        # Historical jobs can still be exported from their pinned generated version.
        return None
    return LocalSet(cut, scene, lighting.get("light_direction", "top-left"), lighting.get("intensity", .5))


def _export_item(db: Database, settings: Settings, job: BatchJob, item: BatchItem) -> None:
    """任务成功后：合规复核 + 按渠道导出（含配方文字层），写入导出记录。"""
    now = now_iso()
    style_cfg = _style_config(job, item)
    overlay_texts = _overlay_texts(style_cfg, item)
    shot = Shot.model_validate(style_cfg["shot"]) if (job.config or {}).get("story") else None
    frame = job.config["frames"][item.position] if shot else {}
    if frame.get("text"):
        overlay_texts["headline"] = frame["text"]
    local = shot and shot.method == "local"
    overlay = style_cfg.get("overlay") or {}
    boards = style_cfg.get("boards") or {}
    multi_style = len(_job_styles(job)) > 1
    brand = (job.config or {}).get("brand") or {}
    brand_configured = bool(brand.get("configured"))
    brand_logo = None
    if brand_configured and brand.get("logo_relpath"):
        candidate = (settings.data_dir / brand["logo_relpath"]).resolve()
        data_root = settings.data_dir.resolve()
        if data_root in candidate.parents and candidate.exists():
            brand_logo = candidate
    with db.session() as s:
        # A scheduler tick and an API action can both reach the same pending
        # item. Only one can still own it once SQLite grants the write lock.
        claimed = s.execute(
            update(BatchItem).where(BatchItem.id == item.id, BatchItem.status == "export_pending")
            .values(updated_at=now)
        )
        if not claimed.rowcount:
            return
        stored = s.get(BatchItem, item.id)
        if stored is None:
            return
        # Users can keep editing while an export is pending. Pin the actual
        # pipeline output so an export-only retry cannot publish a later edit.
        output = s.scalar(
            select(TaskStep.output)
            .where(
                TaskStep.task_id == stored.task_id,
                TaskStep.status == "succeeded",
                TaskStep.tool_name.in_(("generate_product_image", "relight_image", "upscale_image")),
            )
            .order_by(TaskStep.step_index.desc())
            .limit(1)
        )
        version_id = output.get("version_id") if isinstance(output, dict) else stored.version_id
        if not version_id and local:
            version_id = story_render.pin_master(s, settings, stored, frame, shot, brand, brand_logo)
        if not version_id:
            stored.status = "failed"
            stored.error_code = "EXPORT_FAILED"
            stored.error_message = "没有可导出的版本"
            stored.updated_at = now
            return
        stored.version_id = version_id
        version = get_version_row(s, stored.project_id, version_id)
        texts = _compliance_texts(overlay_texts, brand, overlay)
        compliance = run_compliance_check(
            s,
            stored.project_id,
            texts=texts,
            version_id=version_id,
            purpose="export_precheck",
            task_id=stored.task_id,
        )
        if not compliance.passed:
            terms: list[str] = []
            for hit in compliance.hits:
                if hit.term not in terms:
                    terms.append(hit.term)
            log_audit(
                s,
                project_id=stored.project_id,
                task_id=stored.task_id,
                event_type="export_blocked",
                tool_name="export_image",
                action="batch_export",
                decision="deny",
                summary="批量导出被合规门禁强制拦截",
                meta={
                    "hit_terms": terms,
                    "wordlist_version": compliance.wordlist_version,
                    "version_id": version_id,
                },
            )
            stored.status = "failed"
            stored.error_code = "COMPLIANCE_BLOCKED"
            stored.error_message = compliance_message(compliance)
            stored.exports = []
            stored.updated_at = now
            return
        sandbox = project_sandbox(settings, stored.project_id)
        sandbox.ensure_dir("exports")
        sku = sanitize_upload_filename(stored.sku_id or "SKU", default="SKU")[:60].replace(".", "_")
        source = version_file_path(settings, stored.project_id, version)
        export_rows: list[dict[str, Any]] = []
        mock = bool((version.meta or {}).get("mock"))
        local_set = _local_set(s, settings, stored) if mock and any(
            board.get("fill") == "extend" for board in boards.values()
        ) else None
        for channel_key in (shot.channels if shot else job.channels or []):
            proof = frame.get("export")
            if proof and channel_key == proof["channel_key"]:
                # Keep the exact accepted PNG. Never render over the proof on a retry.
                accepted, _ = get_export_file(db, settings, stored.project_id, proof["id"])
                if story_render.proof_digest(accepted, source) != proof.get("proof_digest"):
                    raise AppError(409, "PROOF_CHANGED", "试稿文件已改变，请恢复原文件后再导出")
                export_rows.append(proof)
                continue
            channel = get_channel(channel_key)
            style_prefix = (
                "_" + stored.style_key.replace(".", "_")
                if multi_style and stored.style_key
                else ""
            )
            default_slug = f"{sku}{style_prefix}_{channel.slug}_{channel.width}x{channel.height}"
            if shot:
                default_slug = f"{default_slug}_{stored.id[:8]}"
            filename = validate_export_filename(default_slug, default_slug)
            relpath = f"exports/{filename}"
            dest = sandbox.resolve_rel(relpath)
            overwritten = dest.exists()
            if local:
                data = source.read_bytes() if channel_key == shot.channels[0] else story_render.from_asset(
                    s, settings, stored, frame, shot, channel_key, brand, brand_logo)
                atomic_write_bytes(dest, data)
            else:
                render_batch_export(
                    source,
                    dest,
                    channel.width,
                    channel.height,
                    brand=overlay_texts.get("brand", ""),
                    headline=overlay_texts.get("headline", ""),
                    selling_point=overlay_texts.get("selling_point", ""),
                    price=overlay_texts.get("price", ""),
                    overlay=overlay,
                    board=boards.get(channel_key),
                    logo=brand_logo,
                    mock=mock,
                    local_set=local_set,
                    accent=brand.get("primary_color") if brand_configured else None,
                    font_family=(brand.get("font_family") or "pingfang") if brand_configured else "pingfang",
                    slogan=(brand.get("slogan") or "") if brand_configured else "",
                )
            export_id = new_id()
            record = ExportRecord(
                id=export_id,
                project_id=stored.project_id,
                version_id=version_id,
                channel_key=channel.key,
                filename=filename,
                relpath=relpath,
                width=channel.width,
                height=channel.height,
                overwritten=overwritten,
                created_at=now,
            )
            s.add(record)
            s.flush()
            out = _export_out(record)
            entry = out.model_dump()
            if shot and job.config["story"]["trial"]:
                entry["proof_digest"] = story_render.proof_digest(dest, source)
            export_rows.append(entry)
            log_audit(
                s,
                project_id=stored.project_id,
                task_id=stored.task_id,
                event_type="export_completed",
                tool_name="export_image",
                action="batch_export",
                decision="allow",
                summary=f"批量导出 PNG：{channel.key} {channel.width}×{channel.height}",
                meta={
                    "export_id": export_id,
                    "channel_key": channel.key,
                    "width": channel.width,
                    "height": channel.height,
                    "version_id": version_id,
                    "overwritten": overwritten,
                    "batch_job_id": job.id,
                },
            )
        stored.exports = export_rows
        stored.status = "succeeded"
        stored.error_code = None
        stored.error_message = None
        stored.updated_at = now


def _refresh_job(job: BatchJob, items: list[BatchItem]) -> None:
    statuses = [item.status for item in items]
    now = now_iso()
    if any(status in {"running", "export_pending"} for status in statuses):
        job.status = "running"
    elif any(status == "paused" for status in statuses):
        job.status = "paused" if all(s in {"paused", "succeeded", "failed", "canceled"} for s in statuses) else "running"
    elif any(status == "queued" for status in statuses):
        job.status = "queued" if not job.started_at else "running"
    elif statuses and all(status == "succeeded" for status in statuses):
        job.status = "succeeded"
    elif statuses and all(status == "canceled" for status in statuses):
        job.status = "canceled"
    elif statuses and all(status == "failed" for status in statuses):
        job.status = "failed"
    elif any(status == "succeeded" for status in statuses) and any(
        status in {"failed", "canceled"} for status in statuses
    ):
        job.status = "partially_succeeded"
    else:
        job.status = "failed"
    if job.status not in {"queued"} and job.started_at is None:
        job.started_at = now
    if job.status in _TERMINAL_JOB:
        if job.finished_at is None:
            job.finished_at = now
    else:
        job.finished_at = None
    job.updated_at = now


def advance_batch_jobs(db: Database, settings: Settings, job_id: str | None = None) -> None:
    """同步批量项任务状态；任务成功的项执行合规与导出；更新批量任务状态。"""
    with db.session() as s:
        stmt = select(BatchJob).where(BatchJob.status.notin_(list(_TERMINAL_JOB)))
        if job_id:
            stmt = select(BatchJob).where(BatchJob.id == job_id)
        jobs = s.scalars(stmt).all()
        job_ids = [job.id for job in jobs]
    for jid in job_ids:
        with db.session() as s:
            job = s.get(BatchJob, jid)
            if job is None:
                continue
            items = s.scalars(
                select(BatchItem).where(BatchItem.job_id == jid).order_by(BatchItem.position.asc())
            ).all()
            pending_export: list[str] = []
            live = [item for item in items if item.status not in {"failed", "succeeded", "canceled"}]
            ids = [item.task_id for item in live if item.task_id]
            tasks = {task.id: task for task in s.scalars(select(Task).where(Task.id.in_(ids)))}
            for item in live:
                task = tasks.get(item.task_id)
                if task is None:
                    if not item.task_id and (job.config or {}).get("story"):
                        if item.status == "export_pending":
                            pending_export.append(item.id)
                        continue
                    if item.status in {"queued", "running", "paused", "export_pending"}:
                        item.status = "failed"
                        item.error_code = "BATCH_PREPARE_FAILED"
                        item.error_message = "任务创建失败"
                        item.updated_at = now_iso()
                    continue
                mapped = _TASK_TO_ITEM.get(task.status, "queued")
                if task.status == "succeeded":
                    if item.status != "export_pending":
                        item.status = "export_pending"
                        item.updated_at = now_iso()
                    pending_export.append(item.id)
                elif mapped == "failed":
                    item.status = "failed"
                    item.error_code = task.error_code or "MODEL_ERROR"
                    item.error_message = task.error_message or "任务失败"
                    item.updated_at = now_iso()
                elif mapped == "canceled":
                    item.status = "canceled"
                    item.updated_at = now_iso()
                else:
                    if item.status != mapped:
                        item.status = mapped
                        item.updated_at = now_iso()
        # 导出在独立事务内完成，避免长时间持有数据库写锁
        for item_id in pending_export:
            with db.session() as s:
                job = s.get(BatchJob, jid)
                item = s.get(BatchItem, item_id)
                if job is None or item is None:
                    continue
                if item.status != "export_pending":
                    continue
                try:
                    _export_item(db, settings, job, item)
                except Exception as exc:
                    code = exc.code if isinstance(exc, AppError) else "EXPORT_FAILED"
                    message = (
                        exc.message
                        if isinstance(exc, AppError)
                        else "批量导出失败，可重试仅重新导出该项"
                    )
                    with db.session() as mark_session:
                        failed = mark_session.get(BatchItem, item_id)
                        if failed is not None and failed.status != "succeeded":
                            failed.status = "failed"
                            failed.error_code = code
                            failed.error_message = message
                            failed.exports = []
                            failed.updated_at = now_iso()
        with db.session() as s:
            job = s.get(BatchJob, jid)
            if job is None:
                continue
            items = s.scalars(
                select(BatchItem).where(BatchItem.job_id == jid).order_by(BatchItem.position.asc())
            ).all()
            _refresh_job(job, items)


def _active_task_ids(db: Database, job_id: str) -> list[str]:
    with db.session() as s:
        return [
            task_id
            for task_id in s.scalars(
                select(BatchItem.task_id).where(
                    BatchItem.job_id == job_id, BatchItem.task_id.is_not(None)
                )
            ).all()
            if task_id
        ]


def _run_task_action(db: Database, task_ids: list[str], action: str) -> None:
    fn = {
        "pause": task_service.pause_task,
        "resume": task_service.resume_task,
        "cancel": task_service.cancel_task,
    }[action]
    for task_id in task_ids:
        try:
            fn(db, task_id)
        except AppError:
            continue


def _local_action(db: Database, job_id: str, action: str) -> None:
    before, after = {
        "pause": (["export_pending"], "paused"),
        "resume": (["paused"], "export_pending"),
        "cancel": (["paused", "export_pending"], "canceled"),
    }[action]
    with db.session() as s:
        job = s.get(BatchJob, job_id)
        if job and (job.config or {}).get("story"):
            s.execute(update(BatchItem).where(
                BatchItem.job_id == job_id, BatchItem.task_id.is_(None), BatchItem.status.in_(before)
            ).values(status=after, updated_at=now_iso()))


def pause_job(db: Database, settings: Settings, job_id: str) -> BatchJobOut:
    get_job(db, job_id)
    _local_action(db, job_id, "pause")
    _run_task_action(db, _active_task_ids(db, job_id), "pause")
    advance_batch_jobs(db, settings, job_id=job_id)
    return get_job(db, job_id)


def resume_job(db: Database, settings: Settings, job_id: str) -> BatchJobOut:
    get_job(db, job_id)
    _local_action(db, job_id, "resume")
    _run_task_action(db, _active_task_ids(db, job_id), "resume")
    advance_batch_jobs(db, settings, job_id=job_id)
    return get_job(db, job_id)


def cancel_job(db: Database, settings: Settings, job_id: str) -> BatchJobOut:
    get_job(db, job_id)
    _local_action(db, job_id, "cancel")
    _run_task_action(db, _active_task_ids(db, job_id), "cancel")
    advance_batch_jobs(db, settings, job_id=job_id)
    return get_job(db, job_id)


def retry_failed_job(db: Database, settings: Settings, job_id: str) -> BatchJobOut:
    get_job(db, job_id)
    with db.session() as s:
        items = s.scalars(
            select(BatchItem).where(BatchItem.job_id == job_id, BatchItem.status == "failed")
        ).all()
        story = (s.get(BatchJob, job_id).config or {}).get("story")
        local_ids = [it.id for it in items if story and not it.task_id and it.error_code != "COMPLIANCE_BLOCKED"]
        failed_pairs = [(item.id, item.task_id) for item in items
                        if item.task_id and item.error_code != "COMPLIANCE_BLOCKED"]
        needs_model = sum(task.status == "failed" for task in s.scalars(
            select(Task).where(Task.id.in_([task_id for _, task_id in failed_pairs]))
        ))
    if not failed_pairs and not local_ids:
        return get_job(db, job_id)
    if needs_model:
        _check_batch_budget(db, settings, needs_model)
    if local_ids:
        with db.session() as s:
            s.execute(update(BatchItem).where(BatchItem.id.in_(local_ids), BatchItem.status == "failed")
                      .values(status="export_pending", error_code=None, error_message=None, updated_at=now_iso()))
    for item_id, task_id in failed_pairs:
        if task_id:
            task = task_service.get_task(db, task_id)
            if task.status == "failed":
                try:
                    task_service.retry_task(db, task_id)
                except AppError:
                    continue
                with db.session() as s:
                    item = s.get(BatchItem, item_id)
                    if item is not None:
                        item.status = "queued"
                        item.error_code = None
                        item.error_message = None
                        item.exports = []
                        item.updated_at = now_iso()
                continue
            if task.status == "succeeded":
                # 任务本身成功但导出失败（例如写入文件错误）：重新尝试导出
                with db.session() as s:
                    item = s.get(BatchItem, item_id)
                    if item is not None:
                        item.status = "export_pending"
                        item.error_code = None
                        item.error_message = None
                        item.exports = []
                        item.updated_at = now_iso()
                continue
            # 任务仍在排队/运行：恢复批量项状态，避免误判失败后一直保持 failed
            with db.session() as s:
                item = s.get(BatchItem, item_id)
                if item is not None:
                    item.status = "queued" if task.status == "queued" else "running"
                    item.error_code = None
                    item.error_message = None
                    item.updated_at = now_iso()
    with db.session() as s:
        job = s.get(BatchJob, job_id)
        if job is not None:
            job.status = "running"
            job.finished_at = None
            job.updated_at = now_iso()
    advance_batch_jobs(db, settings, job_id=job_id)
    return get_job(db, job_id)


def consistency_report(
    db: Database, settings: Settings, job_id: str, style_key: str | None = None
) -> BatchConsistencyOut:
    """多 SKU 一致性辅助报告：比较同一批次（同一风格）各 SKU 的统一渠道成图颜色分布相似度。"""
    with db.session() as s:
        job = s.get(BatchJob, job_id)
        if job is None:
            raise AppError(404, "BATCH_JOB_NOT_FOUND", "批量任务不存在")
        items = s.scalars(
            select(BatchItem).where(BatchItem.job_id == job_id).order_by(BatchItem.position.asc())
        ).all()
        styles = _job_styles(job)
        selected = list(items)
        if style_key:
            filtered = [it for it in items if it.style_key == style_key]
            if not filtered and style_key == "style1" and all(it.style_key is None for it in items):
                filtered = list(items)
            selected = filtered
            if not selected:
                raise AppError(422, "VALIDATION_ERROR", "该风格没有可统计的 SKU")
        shared_seed = None
        job_channels = list(job.channels or [])
        if style_key and selected and (job.config or {}).get("story"):
            job_channels = _style_config(job, selected[0]).get("channels") or job_channels
        target_channel = (
            "1:1" if "1:1" in job_channels else (job_channels[0] if job_channels else None)
        )
        if selected:
            cfg = _style_config(job, selected[0])
            raw_seed = cfg.get("seed")
            shared_seed = int(raw_seed) if isinstance(raw_seed, int) else None
        item_data = [
            (
                it.sku_id,
                it.project_id,
                next(
                    (
                        e
                        for e in (it.exports or [])
                        if target_channel and e.get("channel_key") == target_channel
                    ),
                    None,
                ),
            )
            for it in selected
        ]
    vectors: list[list[float]] = []
    skus: set[str] = set()
    for sku_id, project_id, export in item_data:
        if not export or not export.get("id"):
            continue
        try:
            path, _ = get_export_file(db, settings, project_id, str(export["id"]))
            with Image.open(path) as img:
                small = img.convert("RGB").resize((64, 64), Image.Resampling.BILINEAR)
                hist = small.histogram()
        except Exception:
            continue
        vec = [0.0] * 48
        for channel_index in range(3):
            base = channel_index * 256
            for value in range(256):
                vec[channel_index * 16 + value // 16] += float(hist[base + value])
        total = sum(vec)
        if total <= 0:
            continue
        vectors.append([v / total for v in vec])
        skus.add(sku_id)
    score: float | None = None
    if len(vectors) >= 2:
        mean = [sum(v[i] for v in vectors) / len(vectors) for i in range(48)]
        mean_norm = math.sqrt(sum(x * x for x in mean)) or 1.0
        similarities: list[float] = []
        for vec in vectors:
            norm = math.sqrt(sum(x * x for x in vec)) or 1.0
            dot = sum(a * b for a, b in zip(vec, mean))
            similarities.append(max(0.0, min(1.0, dot / (norm * mean_norm))))
        score = round(sum(similarities) / len(similarities), 4)
    channel_label = target_channel or "未指定渠道"
    note = (
        f"颜色分布余弦相似度（0–1，越高越一致）；对比渠道：{channel_label}。"
        "同一配方/版式/文字层且可锁定 seed 时更稳定。"
        "该指标仅作辅助参考，不代表商品主体保真度或主观风格一致性。"
        if score is not None
        else f"至少需要 2 张同渠道（{channel_label}）成图才能计算一致性分数。"
    )
    return BatchConsistencyOut(
        job_id=job_id,
        style_key=style_key,
        channel_key=target_channel,
        method="rgb_histogram_similarity",
        sku_count=len(skus),
        image_count=len(vectors),
        score=score,
        shared_seed=shared_seed,
        shared_layout=True,
        note=note,
    )

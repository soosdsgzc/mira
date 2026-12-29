"""Local, model-free repair of one region from a trusted reference original.

The preview and the confirmed version are produced by the same deterministic
composition. Only pixels inside the target box may change; outside pixels are
left byte-for-byte comparable in the target image's colour space.
"""
from __future__ import annotations

import hashlib
import io
import json
import math
import re
import threading
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Any

from PIL import Image, ImageChops, ImageMath, ImageOps, UnidentifiedImageError
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.core.config import Settings
from app.core.errors import AppError
from app.core.timeutil import new_id, now_iso
from app.models.db import Database
from app.models.entities import (
    Asset,
    CanvasState,
    Project,
    RepairPreview,
    RepairRecord,
    Version,
)
from app.schemas.models import (
    RepairAlignmentOut,
    RepairApplyRequest,
    RepairListOut,
    RepairOut,
    RepairPreviewOut,
    RepairPreviewRequest,
    RepairRect,
    SourceMappingOut,
    SourceMappingRepairOut,
)
from app.services.audit import log_audit
from app.services.images import atomic_write_bytes, png_bytes, sha256_bytes
from app.services.studio import open_product, separate
from app.services.projects import (
    asset_file_path,
    create_version_row,
    get_asset_row,
    get_project_row,
    get_version_row,
    project_sandbox,
    version_file_path,
    version_to_out,
)

PREVIEW_TTL = timedelta(hours=24)
MAX_REPAIR_PIXELS = 36_000_000
MAX_IMAGE_EDGE = 12000
MAX_FEATHER_PX = 48
_APPLY_LOCK = threading.Lock()


# ---------- 基础工具 ----------
def _hash_params(params: dict[str, Any]) -> str:
    raw = json.dumps(params, ensure_ascii=False, sort_keys=True, separators=(",", ":"), allow_nan=False)
    return hashlib.sha256(raw.encode("utf-8")).hexdigest()


def _rect_dict(rect: RepairRect) -> dict[str, float]:
    return {
        "x": float(rect.x),
        "y": float(rect.y),
        "w": float(rect.w),
        "h": float(rect.h),
    }


def _canonical_params(req: RepairPreviewRequest) -> dict[str, Any]:
    return {
        "target_version_id": req.target_version_id,
        "target_asset_id": req.target_asset_id,
        "reference_asset_id": req.reference_asset_id,
        "target": _rect_dict(req.target),
        "source": _rect_dict(req.source),
        "align": req.align,
        "feather_px": int(req.feather_px),
    }


def _expiry(created: str) -> str:
    try:
        base = datetime.fromisoformat(created.replace("Z", "+00:00"))
    except ValueError:
        base = datetime.now(timezone.utc)
    return (base + PREVIEW_TTL).isoformat(timespec="microseconds").replace("+00:00", "Z")


def _is_expired(expires_at: str) -> bool:
    try:
        when = datetime.fromisoformat(expires_at.replace("Z", "+00:00"))
    except (ValueError, TypeError):
        return True
    return when <= datetime.now(timezone.utc)


def _read_bytes(path: Path, *, role: str) -> bytes:
    try:
        return path.read_bytes()
    except OSError:
        raise AppError(404, "FILE_MISSING", f"{role}文件不存在，请重新导入或导出后再试") from None


def _round_half_up(value: float) -> int:
    """Match JavaScript Math.round for non-negative coordinates (half-up, not banker's rounding)."""
    return int(math.floor(value + 0.5))


def _open_image(raw: bytes, *, role: str) -> Image.Image:
    if not raw:
        raise AppError(415, "INVALID_IMAGE", f"{role}是空文件，请重新导入有效图片")
    try:
        with Image.open(io.BytesIO(raw)) as opened:
            fmt = (opened.format or "").upper()
            if fmt not in {"PNG", "JPEG", "WEBP"}:
                raise AppError(415, "UNSUPPORTED_FILE_TYPE", f"{role}仅支持 PNG / JPEG / WebP 静态图片，请重新导出")
            if getattr(opened, "n_frames", 1) > 1:
                raise AppError(415, "UNSUPPORTED_FILE_TYPE", f"{role}不支持动图，请换用单张静态图")
            width, height = opened.size
            if width <= 0 or height <= 0 or width > MAX_IMAGE_EDGE or height > MAX_IMAGE_EDGE:
                raise AppError(422, "IMAGE_TOO_LARGE", f"{role}尺寸超出支持范围（{width}×{height}），请换用较小图片")
            if width * height > MAX_REPAIR_PIXELS:
                raise AppError(
                    422,
                    "IMAGE_TOO_LARGE",
                    f"{role}像素过大（{width}×{height}），暂不支持本机修复，请换用较小尺寸的图片",
                )
            opened.load()
            # Normalize to visual orientation once while palette/transparency metadata is still intact.
            try:
                oriented = ImageOps.exif_transpose(opened)
            except Exception:
                oriented = opened.copy()
            # PNG tRNS (P/RGB/L), LA/PA and RGBA must become per-pixel alpha BEFORE info is cleared.
            # Pillow's convert("RGBA") resolves tRNS palette/color/key transparency at C speed.
            has_alpha = (
                oriented.mode in {"RGBA", "LA", "PA"}
                or "transparency" in oriented.info
                or "transparency" in opened.info
            )
            if has_alpha:
                image = oriented.convert("RGBA")
            elif oriented.mode == "RGB":
                image = oriented.copy()
            else:
                image = oriented.convert("RGB")
            # Strip metadata/rotation tags only after alpha has been materialized in pixels.
            image.info.clear()
            if image.getexif():
                image.getexif().clear()
            return image
    except AppError:
        raise
    except (UnidentifiedImageError, OSError, ValueError, SyntaxError, Image.DecompressionBombError):
        raise AppError(415, "INVALID_IMAGE", f"{role}文件无效或已损坏，请重新导入后再试") from None


def _pixel_box(rect: RepairRect, width: int, height: int, *, role: str) -> tuple[int, int, int, int]:
    x0 = max(0, min(width, _round_half_up(float(rect.x) * width)))
    y0 = max(0, min(height, _round_half_up(float(rect.y) * height)))
    x1 = max(0, min(width, _round_half_up((float(rect.x) + float(rect.w)) * width)))
    y1 = max(0, min(height, _round_half_up((float(rect.y) + float(rect.h)) * height)))
    if x1 - x0 < 2 or y1 - y0 < 2:
        raise AppError(422, "REGION_TOO_SMALL", f"{role}区域过小或为空，请重新框选更大的区域")
    return x0, y0, x1, y1


def _normalized_rect(box: tuple[int, int, int, int], width: int, height: int) -> dict[str, float]:
    x0, y0, x1, y1 = box
    return {
        "x": round(x0 / width, 8),
        "y": round(y0 / height, 8),
        "w": round((x1 - x0) / width, 8),
        "h": round((y1 - y0) / height, 8),
    }


# ---------- 局部对齐 ----------
MAX_ALIGN_RESIDUAL = 24.0


def _auto_align(
    target_img: Image.Image,
    target_box: tuple[int, int, int, int],
    ref_img: Image.Image,
    base_box: tuple[int, int, int, int],
) -> tuple[tuple[int, int, int, int], dict[str, Any], str]:
    """Local translation search that never moves a same-position content without evidence."""
    bx0, by0, bx1, by1 = base_box
    sw, sh = bx1 - bx0, by1 - by0
    tw, th = target_box[2] - target_box[0], target_box[3] - target_box[1]
    width, height = ref_img.size
    margin = min(max(8, int(round(0.12 * max(tw, th)))), 80)
    ex0 = max(0, bx0 - margin)
    ey0 = max(0, by0 - margin)
    ex1 = min(width, bx1 + margin)
    ey1 = min(height, by1 + margin)
    max_left, max_right = bx0 - ex0, ex1 - bx1
    max_up, max_down = by0 - ey0, ey1 - by1
    none = {"mode": "auto", "applied": False, "dx": 0, "dy": 0, "margin_px": margin}
    steady_note = "已尝试局部对齐，保持原位；如仍有错位，可拖动或微调来源框。"
    if max_left + max_right <= 0 and max_up + max_down <= 0:
        return base_box, none, steady_note
    same_size = sw == tw and sh == th
    rw, rh = ex1 - ex0, ey1 - ey0
    max_u, max_v = rw - sw, rh - sh
    if max_u < 0 or max_v < 0:
        return base_box, none, steady_note
    u0, v0 = bx0 - ex0, by0 - ey0
    if same_size:
        # 1) Full-resolution exact match pass: a unique identical translation wins immediately.
        candidate_count = (max_u + 1) * (max_v + 1)
        if rw * rh <= 2_000_000 and candidate_count * max(1, th) <= 1_500_000:
            try:
                target_rgba = target_img.crop(target_box).convert("RGBA").tobytes()
                ref_rgba = ref_img.crop((ex0, ey0, ex1, ey1)).convert("RGBA").tobytes()
            except Exception:
                target_rgba = ref_rgba = b""
            if target_rgba and ref_rgba:
                row_bytes = sw * 4
                target_rows = [target_rgba[j * row_bytes : (j + 1) * row_bytes] for j in range(th)]
                exact: list[tuple[int, int]] = []
                for v in range(max_v + 1):
                    for u in range(max_u + 1):
                        ok = True
                        for j in range(th):
                            start = ((v + j) * rw + u) * 4
                            if ref_rgba[start : start + row_bytes] != target_rows[j]:
                                ok = False
                                break
                        if ok:
                            exact.append((u - u0, v - v0))
                if exact:
                    if len(exact) == 1:
                        dx, dy = exact[0]
                        if dx == 0 and dy == 0:
                            return base_box, none, "原位与来源完整一致，保持原位。"
                        return (bx0 + dx, by0 + dy, bx1 + dx, by1 + dy), {
                            "mode": "auto",
                            "applied": True,
                            "dx": dx,
                            "dy": dy,
                            "margin_px": margin,
                        }, f"已自动局部对齐来源（偏移 {dx:+d}、{dy:+d} 像素）。"
                    if (0, 0) in exact:
                        return base_box, none, "存在多个相同匹配位置，保持原位；如仍有错位请手动框选来源区域。"
                    return base_box, none, "存在多个相同匹配位置，无法确定唯一对齐；请手动框选来源区域。"
        # 2) If the ring around the box is informative and already matches, keep the same position.
        if target_img.size == ref_img.size:
            tx0, ty0, tx1, ty1 = target_box
            t_ex0, t_ey0 = max(0, tx0 - margin), max(0, ty0 - margin)
            t_ex1, t_ey1 = min(target_img.width, tx1 + margin), min(target_img.height, ty1 + margin)
            r_ex0, r_ey0 = max(0, bx0 - margin), max(0, by0 - margin)
            r_ex1, r_ey1 = min(width, bx1 + margin), min(height, by1 + margin)
            if (t_ex1 - t_ex0, t_ey1 - t_ey0) == (r_ex1 - r_ex0, r_ey1 - r_ey0):
                try:
                    t_gray_img = target_img.crop((t_ex0, t_ey0, t_ex1, t_ey1)).convert("L")
                    r_gray_img = ref_img.crop((r_ex0, r_ey0, r_ex1, r_ey1)).convert("L")
                    t_gray = t_gray_img.tobytes()
                    r_gray = r_gray_img.tobytes()
                    cw = t_ex1 - t_ex0
                    ch = t_ey1 - t_ey0
                    off_tx, off_ty = tx0 - t_ex0, ty0 - t_ey0
                    off_rx, off_ry = bx0 - r_ex0, by0 - r_ey0
                    if off_tx == off_rx and off_ty == off_ry:
                        ring_diffs: list[int] = []
                        values: list[int] = []
                        for yy in range(ch):
                            for xx in range(cw):
                                if off_tx <= xx < off_tx + tw and off_ty <= yy < off_ty + th:
                                    continue
                                idx = yy * cw + xx
                                a, b = t_gray[idx], r_gray[idx]
                                ring_diffs.append(abs(a - b))
                                values.append(a)
                        if ring_diffs and (max(values) - min(values)) >= 4:
                            ring_diffs.sort()
                            keep = max(1, int(len(ring_diffs) * 0.85))
                            ring_residual = sum(ring_diffs[:keep]) / keep
                            if ring_residual <= 5.0:
                                return base_box, none, "原位一致，保持当前来源位置。"
                except Exception:
                    pass
        # 3) Robust full-resolution search for small/medium boxes, or scaled search for big ones.
        full_work = candidate_count * tw * th
        if tw * th <= 20_000 and full_work <= 1_800_000:
            try:
                target_gray = target_img.crop(target_box).convert("L").tobytes()
                ref_gray = ref_img.crop((ex0, ey0, ex1, ey1)).convert("L").tobytes()
            except Exception:
                target_gray = ref_gray = b""
            if target_gray and ref_gray:
                keep_frac = 0.85

                def score_px(u: int, v: int) -> float:
                    diffs: list[int] = []
                    for j in range(th):
                        rb_row = (v + j) * rw + u
                        tb_row = j * tw
                        for i in range(tw):
                            diffs.append(abs(ref_gray[rb_row + i] - target_gray[tb_row + i]))
                    diffs.sort()
                    keep = max(1, int(len(diffs) * keep_frac))
                    return sum(diffs[:keep]) / keep

                zero = score_px(u0, v0)
                best_score, best_u, best_v = zero, u0, v0
                second_score = float("inf")
                for v in range(max_v + 1):
                    for u in range(max_u + 1):
                        if u == u0 and v == v0:
                            continue
                        value = score_px(u, v)
                        if value < best_score:
                            second_score = best_score
                            best_score, best_u, best_v = value, u, v
                        elif value < second_score:
                            second_score = value
                dx, dy = best_u - u0, best_v - v0
                if dx == 0 and dy == 0:
                    return base_box, none, steady_note
                if best_score > MAX_ALIGN_RESIDUAL or zero <= 0 or best_score > zero * 0.60:
                    if zero > MAX_ALIGN_RESIDUAL:
                        return base_box, none, "参考图与目标区域差异较大，未自动移动来源框；请手动框选参考区域以确认对齐。"
                    return base_box, none, steady_note
                if second_score <= max(best_score * 1.15, best_score + 0.5):
                    return base_box, none, "存在多个相近匹配位置，无法确定唯一对齐；请手动框选来源区域。"
                return (bx0 + dx, by0 + dy, bx1 + dx, by1 + dy), {
                    "mode": "auto",
                    "applied": True,
                    "dx": dx,
                    "dy": dy,
                    "margin_px": margin,
                }, f"已自动局部对齐来源（偏移 {dx:+d}、{dy:+d} 像素）。"
        # Scaled fallback for large boxes/images.
        scale = min(1.0, 48.0 / max(tw, th))
        rw_s = max(1, int(round((ex1 - ex0) * scale)))
        rh_s = max(1, int(round((ey1 - ey0) * scale)))
        tw_s = min(rw_s, max(1, int(round(tw * scale))))
        th_s = min(rh_s, max(1, int(round(th * scale))))
        try:
            ref_gray_img = ref_img.crop((ex0, ey0, ex1, ey1)).convert("L")
            if ref_gray_img.size != (rw_s, rh_s):
                ref_gray_img = ref_gray_img.resize((rw_s, rh_s), Image.Resampling.BILINEAR)
            target_gray_img = target_img.crop(target_box).convert("L")
            if target_gray_img.size != (tw_s, th_s):
                target_gray_img = target_gray_img.resize((tw_s, th_s), Image.Resampling.BILINEAR)
        except Exception:
            return base_box, none, steady_note
        rb = ref_gray_img.tobytes()
        tb = target_gray_img.tobytes()
        max_us, max_vs = rw_s - tw_s, rh_s - th_s
        if max_us < 0 or max_vs < 0:
            return base_box, none, steady_note
        keep_s = max(1, int(tw_s * th_s * 0.85))

        def score_scaled(u: int, v: int) -> float:
            diffs: list[int] = []
            for j in range(th_s):
                rb_row = (v + j) * rw_s + u
                tb_row = j * tw_s
                for i in range(tw_s):
                    diffs.append(abs(rb[rb_row + i] - tb[tb_row + i]))
            diffs.sort()
            return sum(diffs[:keep_s]) / keep_s

        u0s = min(max_us, max(0, int(round((bx0 - ex0) * rw_s / max(1, ex1 - ex0)))))
        v0s = min(max_vs, max(0, int(round((by0 - ey0) * rh_s / max(1, ey1 - ey0)))))
        zero_s = score_scaled(u0s, v0s)
        best_s, best_us, best_vs = zero_s, u0s, v0s
        second_s = float("inf")
        for v in range(max_vs + 1):
            for u in range(max_us + 1):
                if u == u0s and v == v0s:
                    continue
                value = score_scaled(u, v)
                if value < best_s:
                    second_s = best_s
                    best_s, best_us, best_vs = value, u, v
                elif value < second_s:
                    second_s = value
        if best_us == u0s and best_vs == v0s:
            return base_box, none, steady_note
        if best_s > MAX_ALIGN_RESIDUAL or zero_s <= 0 or best_s > zero_s * 0.60:
            if zero_s > MAX_ALIGN_RESIDUAL:
                return base_box, none, "参考图与目标区域差异较大，未自动移动来源框；请手动框选参考区域以确认对齐。"
            return base_box, none, steady_note
        if second_s <= max(best_s * 1.15, best_s + 0.5):
            return base_box, none, "存在多个相近匹配位置，无法确定唯一对齐；请手动框选来源区域。"
        dx = int(round(best_us * (ex1 - ex0) / rw_s)) - (bx0 - ex0)
        dy = int(round(best_vs * (ey1 - ey0) / rh_s)) - (by0 - ey0)
        dx = max(-max_left, min(max_right, dx))
        dy = max(-max_up, min(max_down, dy))
        if dx == 0 and dy == 0:
            return base_box, none, steady_note
        return (bx0 + dx, by0 + dy, bx1 + dx, by1 + dy), {
            "mode": "auto",
            "applied": True,
            "dx": dx,
            "dy": dy,
            "margin_px": margin,
        }, f"已自动局部对齐来源（偏移 {dx:+d}、{dy:+d} 像素）。"
    # Different pixel dimensions cannot be compared exactly; use the scaled search.
    scale = min(1.0, 48.0 / max(tw, th))
    rw_s = max(1, int(round((ex1 - ex0) * scale)))
    rh_s = max(1, int(round((ey1 - ey0) * scale)))
    tw_s = min(rw_s, max(1, int(round(tw * scale))))
    th_s = min(rh_s, max(1, int(round(th * scale))))
    try:
        ref_gray_img = ref_img.crop((ex0, ey0, ex1, ey1)).convert("L")
        if ref_gray_img.size != (rw_s, rh_s):
            ref_gray_img = ref_gray_img.resize((rw_s, rh_s), Image.Resampling.BILINEAR)
        target_gray_img = target_img.crop(target_box).convert("L")
        if target_gray_img.size != (tw_s, th_s):
            target_gray_img = target_gray_img.resize((tw_s, th_s), Image.Resampling.BILINEAR)
    except Exception:
        return base_box, none, steady_note
    rb = ref_gray_img.tobytes()
    tb = target_gray_img.tobytes()
    max_us, max_vs = rw_s - tw_s, rh_s - th_s
    if max_us < 0 or max_vs < 0:
        return base_box, none, steady_note
    keep_s = max(1, int(tw_s * th_s * 0.85))

    def score_scaled_other(u: int, v: int) -> float:
        diffs: list[int] = []
        for j in range(th_s):
            rb_row = (v + j) * rw_s + u
            tb_row = j * tw_s
            for i in range(tw_s):
                diffs.append(abs(rb[rb_row + i] - tb[tb_row + i]))
        diffs.sort()
        return sum(diffs[:keep_s]) / keep_s

    u0s = min(max_us, max(0, int(round((bx0 - ex0) * rw_s / max(1, ex1 - ex0)))))
    v0s = min(max_vs, max(0, int(round((by0 - ey0) * rh_s / max(1, ey1 - ey0)))))
    zero_s = score_scaled_other(u0s, v0s)
    best_s, best_us, best_vs = zero_s, u0s, v0s
    second_s = float("inf")
    for v in range(max_vs + 1):
        for u in range(max_us + 1):
            if u == u0s and v == v0s:
                continue
            value = score_scaled_other(u, v)
            if value < best_s:
                second_s = best_s
                best_s, best_us, best_vs = value, u, v
            elif value < second_s:
                second_s = value
    if best_us == u0s and best_vs == v0s:
        return base_box, none, steady_note
    if best_s > MAX_ALIGN_RESIDUAL or zero_s <= 0 or best_s > zero_s * 0.60:
        if zero_s > MAX_ALIGN_RESIDUAL:
            return base_box, none, "参考图与目标区域差异较大，未自动移动来源框；请手动框选参考区域以确认对齐。"
        return base_box, none, steady_note
    if second_s <= max(best_s * 1.15, best_s + 0.5):
        return base_box, none, "存在多个相近匹配位置，无法确定唯一对齐；请手动框选来源区域。"
    dx = int(round(best_us * (ex1 - ex0) / rw_s)) - (bx0 - ex0)
    dy = int(round(best_vs * (ey1 - ey0) / rh_s)) - (by0 - ey0)
    dx = max(-max_left, min(max_right, dx))
    dy = max(-max_up, min(max_down, dy))
    if dx == 0 and dy == 0:
        return base_box, none, steady_note
    return (bx0 + dx, by0 + dy, bx1 + dx, by1 + dy), {
        "mode": "auto",
        "applied": True,
        "dx": dx,
        "dy": dy,
        "margin_px": margin,
    }, f"已自动局部对齐来源（偏移 {dx:+d}、{dy:+d} 像素）。"


# ---------- 试拍几何换算 ----------
def _bound_js(value: float, low: float, high: float) -> float:
    return min(high, max(low, value))


def _trial_ancestor_info(session: Session, target_version: Version | None) -> dict[str, Any] | None:
    """Return the nearest trial ancestor for a trial or repair-parent chain, without following other kinds."""
    if target_version is None:
        return None
    visited: set[str] = set()
    current: Version | None = target_version
    while current is not None and current.id not in visited:
        visited.add(current.id)
        if current.kind == "trial":
            meta = dict(current.meta or {})
            return {
                "trial_version_id": current.id,
                "trial_width": current.width,
                "trial_height": current.height,
                "target_width": target_version.width,
                "target_height": target_version.height,
                "same_dimensions": (current.width, current.height) == (target_version.width, target_version.height),
                "source_asset_id": meta.get("source_asset_id"),
                "trial": meta.get("trial"),
            }
        if current.kind != "repair":
            return None
        parent_id = current.parent_version_id
        current = session.get(Version, parent_id) if parent_id else None
    return None


def _compute_trial_geometry(
    info: dict[str, Any] | None,
    reference_raw: bytes,
    reference_img: Image.Image,
) -> tuple[dict[str, Any] | None, str | None]:
    """Compute the same cut/frame geometry as trialRender.prepareSubject/frameFor/drawOriginal."""
    unavailable_note = (
        "当前试拍成图缺少可用的几何依据，无法自动换算来源位置；请在参考图上手动框选来源区域。"
    )
    if info is None:
        return None, unavailable_note
    if not info.get("same_dimensions"):
        return None, "试拍版本与当前成图尺寸不同，无法自动换算来源位置；请在参考图上手动框选来源区域。"
    settings = info.get("trial")
    if not isinstance(settings, dict):
        return None, unavailable_note
    try:
        scale = float(settings["scale"])
        pose_x = float(settings["x"])
        pose_y = float(settings["y"])
        keep = bool(settings["keep"])
        if not (math.isfinite(scale) and math.isfinite(pose_x) and math.isfinite(pose_y)):
            return None, unavailable_note
        if not (0.5 <= scale <= 1.25 and 0.0 <= pose_x <= 1.0 and 0.0 <= pose_y <= 1.0):
            return None, unavailable_note
    except (KeyError, TypeError, ValueError):
        return None, unavailable_note
    try:
        natural_w, natural_h = reference_img.width, reference_img.height
        trial_factor = min(1.0, 2560.0 / max(natural_w, natural_h))
        canvas_w = max(1, _round_half_up(natural_w * trial_factor))
        canvas_h = max(1, _round_half_up(natural_h * trial_factor))
        item = separate(open_product(reference_raw, limit=2048))
        mw, mh = item.mask.size
        bx = item.bbox
        left_frac, top_frac, right_frac, bottom_frac = bx[0] / mw, bx[1] / mh, bx[2] / mw, bx[3] / mh
        crop_x = math.floor(left_frac * canvas_w)
        crop_y = math.floor(top_frac * canvas_h)
        cut_w = max(1, math.ceil(right_frac * canvas_w) - crop_x)
        cut_h = max(1, math.ceil(bottom_frac * canvas_h) - crop_y)
        canvas_trial_w, canvas_trial_h = int(info["trial_width"]), int(info["trial_height"])
        photo_w, photo_h = (canvas_w, canvas_h) if keep else (cut_w, cut_h)
        factor = min(0.76 * canvas_trial_w / photo_w, 0.657 * canvas_trial_h / photo_h) * scale
        frame_w, frame_h = photo_w * factor, photo_h * factor
        cx = _bound_js(pose_x * canvas_trial_w, frame_w / 2 + canvas_trial_w * 0.02, canvas_trial_w * 0.98 - frame_w / 2)
        bottom = _bound_js(pose_y * canvas_trial_h, frame_h + canvas_trial_h * 0.025, canvas_trial_h * 0.975)
        left = cx - frame_w / 2
        top = bottom - frame_h
        if factor <= 0:
            raise ValueError()
        return {
            "trial_version_id": info["trial_version_id"],
            "source_asset_id": info["source_asset_id"],
            "canvas_width": canvas_w,
            "canvas_height": canvas_h,
            "trial_canvas": [canvas_trial_w, canvas_trial_h],
            "crop": [crop_x, crop_y],
            "cut_size": [cut_w, cut_h],
            "keep": keep,
            "factor": factor,
            "left": left,
            "top": top,
            "photo_size": [photo_w, photo_h],
            "scale": scale,
            "x": pose_x,
            "y": pose_y,
        }, None
    except Exception:
        return None, unavailable_note


def _trial_context(
    info: dict[str, Any] | None,
    reference_asset_id: str,
    reference_raw: bytes,
    reference_img: Image.Image,
    target_box: tuple[int, int, int, int],
) -> dict[str, Any] | None:
    if info is None:
        return None
    if not info.get("same_dimensions"):
        return {
            "mode": "unmapped",
            "note": "试拍版本与当前成图尺寸不同，无法自动换算来源位置；请在参考图上手动框选来源区域。",
        }
    if not info.get("source_asset_id") or info.get("source_asset_id") != reference_asset_id:
        return {
            "mode": "unmapped",
            "note": "当前参考原图不是这张试拍的原始商品图，试拍位置无法自动换算；请切回原始商品图，或在参考图上手动框选来源区域。",
        }
    geometry, error = _compute_trial_geometry(info, reference_raw, reference_img)
    if geometry is None:
        return {"mode": "unmapped", "note": error or "当前试拍成图缺少可用的几何依据，无法自动换算来源位置；请在参考图上手动框选来源区域。"}
    factor = float(geometry["factor"])
    left = float(geometry["left"])
    top = float(geometry["top"])
    canvas_w = int(geometry["canvas_width"])
    canvas_h = int(geometry["canvas_height"])
    keep = bool(geometry["keep"])
    if keep:
        offset_x, offset_y = 0.0, 0.0
    else:
        offset_x, offset_y = float(geometry["crop"][0]), float(geometry["crop"][1])
    tx0, ty0, tx1, ty1 = target_box
    ox0 = (tx0 - left) / factor + offset_x
    ox1 = (tx1 - left) / factor + offset_x
    oy0 = (ty0 - top) / factor + offset_y
    oy1 = (ty1 - top) / factor + offset_y
    sx0, sx1 = ox0 / canvas_w, ox1 / canvas_w
    sy0, sy1 = oy0 / canvas_h, oy1 / canvas_h
    eps = 1e-9
    if sx0 < -eps or sy0 < -eps or sx1 > 1 + eps or sy1 > 1 + eps or sx1 - sx0 <= 0 or sy1 - sy0 <= 0:
        return {
            "mode": "unmapped",
            "note": "目标区域超出试拍原始商品图范围，无法自动换算位置；请改选目标区域或手动框选来源区域。",
        }
    sx0, sy0 = min(1.0, max(0.0, sx0)), min(1.0, max(0.0, sy0))
    sx1, sy1 = min(1.0, max(0.0, sx1)), min(1.0, max(0.0, sy1))
    if sx1 - sx0 <= 0 or sy1 - sy0 <= 0:
        return {"mode": "unmapped", "note": "当前试拍成图缺少可用的几何依据，无法自动换算来源位置；请在参考图上手动框选来源区域。"}
    return {
        "mode": "trial",
        "source": {"x": sx0, "y": sy0, "w": sx1 - sx0, "h": sy1 - sy0},
        "geometry": geometry,
        "note": "已按试拍几何映射到原始商品图。",
    }


def _plan_region(
    target_img: Image.Image,
    target_box: tuple[int, int, int, int],
    ref_img: Image.Image,
    source_box: tuple[int, int, int, int],
    align: str,
    feather_px: int,
    trial_context: dict[str, Any] | None = None,
) -> tuple[tuple[int, int, int, int], dict[str, Any], list[str]]:
    notes: list[str] = []
    if align == "auto":
        if trial_context is not None:
            if trial_context.get("mode") == "trial":
                mapped = RepairRect.model_validate(trial_context["source"])
                effective_box = _pixel_box(mapped, ref_img.width, ref_img.height, role="来源")
                alignment = {"mode": "trial", "applied": True, "dx": 0, "dy": 0, "margin_px": 0}
                notes.append(str(trial_context["note"]))
            else:
                effective_box = source_box
                alignment = {"mode": "unmapped", "applied": False, "dx": 0, "dy": 0, "margin_px": 0}
                notes.append(str(trial_context["note"]))
        else:
            effective_box, alignment, note = _auto_align(target_img, target_box, ref_img, source_box)
            notes.append(note)
    else:
        effective_box = source_box
        alignment = {"mode": "manual", "applied": False, "dx": 0, "dy": 0, "margin_px": 0}
        notes.append("使用手动指定的来源框取样，未自动对齐。")
    tw, th = target_box[2] - target_box[0], target_box[3] - target_box[1]
    sw, sh = effective_box[2] - effective_box[0], effective_box[3] - effective_box[1]
    if (sw, sh) == (tw, th):
        if feather_px == 0:
            notes.append("同尺寸且零柔化：直接取回来源。")
        else:
            notes.append(f"同尺寸取样，边缘从边界向内柔化 {feather_px} 像素。")
    else:
        ratio_s, ratio_t = sw / max(1, sh), tw / max(1, th)
        diff = abs(ratio_s - ratio_t) / max(ratio_s, ratio_t, 1e-9)
        if diff > 0.12:
            notes.append("来源区域与目标区域比例不同，已缩放取样；如出现拉伸或字形变形，请重新调整来源框。")
        else:
            notes.append(f"来源区域（{sw}×{sh}）与目标区域（{tw}×{th}）像素尺寸不同，已按目标尺寸缩放取样。")
    if (ref_img.width, ref_img.height) != (target_img.width, target_img.height):
        notes.append(
            f"参考图（{ref_img.width}×{ref_img.height}）与成图（{target_img.width}×{target_img.height}）尺寸不同，已按各自框选区域独立取样。"
        )
    if feather_px > 0 and feather_px * 2 >= min(tw, th):
        notes.append("边缘柔化范围已覆盖目标区域大部分，可按需减小柔化或扩大目标框。")
    return effective_box, alignment, notes


# ---------- 真实像素合成 ----------
def _resize_rgba_premultiplied(img: Image.Image, size: tuple[int, int]) -> Image.Image:
    """Resize RGBA in floating-point premultiplied space to avoid 8-bit dark fringes.

    Only the source crop (and its resized box) is converted to F channels; we never create
    full-frame float copies of the target image.
    """
    if img.size == size:
        return img
    r, g, b, a = img.split()
    alpha_f = a.convert("F")
    resample = Image.Resampling.LANCZOS

    def premultiply(channel: Image.Image) -> Image.Image:
        return ImageMath.lambda_eval(
            lambda env: env["c"] * env["a"] / 255.0,
            c=channel.convert("F"),
            a=alpha_f,
        )

    pr = premultiply(r).resize(size, resample)
    pg = premultiply(g).resize(size, resample)
    pb = premultiply(b).resize(size, resample)
    alpha_resized = alpha_f.resize(size, resample)
    alpha_safe = ImageMath.lambda_eval(
        lambda env: env["max"](env["a"], 0.0001), a=alpha_resized
    )

    def unpremultiply(channel: Image.Image) -> Image.Image:
        return ImageMath.lambda_eval(
            lambda env: env["convert"](
                env["min"](
                    env["max"](env["p"] * 255.0 / env["a"], 0.0),
                    255.0,
                ),
                "L",
            ),
            p=channel,
            a=alpha_safe,
        )

    alpha_out = ImageMath.lambda_eval(
        lambda env: env["convert"](
            env["min"](env["max"](env["a"], 0.0), 255.0),
            "L",
        ),
        a=alpha_resized,
    )
    return Image.merge("RGBA", (unpremultiply(pr), unpremultiply(pg), unpremultiply(pb), alpha_out))


def _feather_mask(width: int, height: int, feather_px: int) -> Image.Image:
    if feather_px <= 0:
        return Image.new("L", (width, height), 255)

    def value(distance: int) -> int:
        if distance >= feather_px:
            return 255
        return int(round(255 * distance / feather_px))

    row = bytes(value(min(x, width - 1 - x)) for x in range(width))
    col = [value(min(y, height - 1 - y)) for y in range(height)]
    horizontal = Image.frombytes("L", (width, height), row * height)
    vertical = Image.frombytes("L", (width, height), b"".join(bytes([value_y]) * width for value_y in col))
    return ImageChops.darker(horizontal, vertical)


def _compose(
    target_img: Image.Image,
    ref_img: Image.Image,
    target_box: tuple[int, int, int, int],
    source_box: tuple[int, int, int, int],
    feather_px: int,
) -> Image.Image:
    x0, y0, x1, y1 = target_box
    tw, th = x1 - x0, y1 - y0
    sx0, sy0, sx1, sy1 = source_box
    sw, sh = sx1 - sx0, sy1 - sy0
    width = target_img.width
    has_alpha = target_img.mode == "RGBA"
    base = target_img.copy() if target_img.mode in {"RGB", "RGBA"} else target_img.convert("RGBA" if has_alpha else "RGB")
    # Crop before converting so huge reference images do not produce a full-frame RGBA copy.
    src_crop = ref_img.crop(source_box)
    src = src_crop if src_crop.mode == "RGBA" else src_crop.convert("RGBA")
    if (sw, sh) != (tw, th):
        src = _resize_rgba_premultiplied(src, (tw, th))
    sr, sg, sb, sa = src.split()
    mask = _feather_mask(tw, th, feather_px)
    effective_alpha = ImageChops.multiply(sa, mask) if feather_px > 0 else sa
    rgb = Image.merge("RGB", (sr, sg, sb))
    if not has_alpha:
        base.paste(rgb, (x0, y0), effective_alpha)
        return base
    box_alpha = base.crop((x0, y0, x1, y1)).getchannel("A")
    if box_alpha.getextrema() == (255, 255):
        base.paste(rgb, (x0, y0), effective_alpha)
        return base
    # Source-over with existing transparency: use Pillow's C-level alpha_composite for the box.
    source_over = src.copy()
    source_over.putalpha(effective_alpha)
    base.alpha_composite(source_over, dest=(x0, y0))
    return base


def _stored_box(values: Any, width: int, height: int, role: str) -> tuple[int, int, int, int]:
    try:
        if not isinstance(values, list) or len(values) != 4:
            raise ValueError()
        if any(isinstance(v, bool) or not isinstance(v, int) for v in values):
            raise ValueError()
        x0, y0, x1, y1 = values
        if not (0 <= x0 < x1 <= width and 0 <= y0 < y1 <= height and x1 - x0 >= 2 and y1 - y0 >= 2):
            raise ValueError()
        return x0, y0, x1, y1
    except ValueError:
        raise AppError(409, "PREVIEW_INVALID", f"修复预览中的{role}区域无效，请重新预览") from None


def _compose_from_params(
    target_img: Image.Image,
    ref_img: Image.Image,
    params: dict[str, Any],
) -> tuple[bytes, tuple[int, int, int, int], tuple[int, int, int, int], dict[str, Any], list[str]]:
    target = RepairRect.model_validate(params["target"])
    feather_px = int(params.get("feather_px", 0))
    target_box = _pixel_box(target, target_img.width, target_img.height, role="目标")
    stored_target = params.get("target_pixels")
    if stored_target is not None and _stored_box(stored_target, target_img.width, target_img.height, "目标") != target_box:
        raise AppError(409, "PREVIEW_INVALID", "修复预览的目标区域与当前成图不一致，请重新预览")
    stored_source = params.get("source_pixels")
    if stored_source is not None:
        # Preview stores the trusted effective source box (including trial geometry or automatic alignment).
        effective_box = _stored_box(stored_source, ref_img.width, ref_img.height, "来源")
        raw_alignment = params.get("alignment") or {}
        alignment = {
            "mode": raw_alignment.get("mode", params.get("align", "auto")),
            "applied": bool(raw_alignment.get("applied", False)),
            "dx": int(raw_alignment.get("dx", 0)),
            "dy": int(raw_alignment.get("dy", 0)),
            "margin_px": int(raw_alignment.get("margin_px", 0)),
        }
        notes = [str(n) for n in (params.get("notes") or [])]
    else:
        source = RepairRect.model_validate(params["source"])
        align = str(params.get("align", "auto"))
        source_box = _pixel_box(source, ref_img.width, ref_img.height, role="来源")
        effective_box, alignment, notes = _plan_region(
            target_img, target_box, ref_img, source_box, align, feather_px
        )
    output = _compose(target_img, ref_img, target_box, effective_box, feather_px)
    return png_bytes(output), target_box, effective_box, alignment, notes


# ---------- 预览 ----------
def _preview_out(row: RepairPreview, params: dict[str, Any] | None = None) -> RepairPreviewOut:
    data = params if params is not None else dict(row.params or {})
    alignment = data.get("alignment") or {"mode": row.params.get("align", "auto"), "applied": False, "dx": 0, "dy": 0}
    return RepairPreviewOut(
        preview_id=row.id,
        project_id=row.project_id,
        target_version_id=row.target_version_id,
        target_asset_id=row.target_asset_id,
        reference_asset_id=row.reference_asset_id,
        width=row.width,
        height=row.height,
        target=RepairRect.model_validate(data["target"]),
        source=RepairRect.model_validate(data["source"]),
        effective_source=RepairRect.model_validate(data["effective_source"]),
        target_pixels=[int(v) for v in data["target_pixels"]],
        source_pixels=[int(v) for v in data["source_pixels"]],
        feather_px=int(data.get("feather_px", 0)),
        align=data.get("align", "auto"),
        alignment=RepairAlignmentOut(
            mode=alignment.get("mode", "auto"),
            applied=bool(alignment.get("applied")),
            dx=int(alignment.get("dx", 0)),
            dy=int(alignment.get("dy", 0)),
            margin_px=int(alignment.get("margin_px", 0)),
        ),
        params_hash=row.params_hash,
        preview_url=f"/api/v1/projects/{row.project_id}/repairs/previews/{row.id}/file",
        expires_at=row.expires_at,
        notes=[str(n) for n in (data.get("notes") or [])],
    )


def _preview_path(settings: Settings, project_id: str, relpath: str) -> Path:
    return project_sandbox(settings, project_id).resolve_rel(relpath)


def _remove_preview(session: Session, settings: Settings, row: RepairPreview) -> None:
    path = _preview_path(settings, row.project_id, row.preview_relpath)
    session.delete(row)
    try:
        path.unlink(missing_ok=True)
    except OSError:
        pass


def _purge_expired(session: Session, settings: Settings, project_id: str) -> None:
    rows = session.scalars(select(RepairPreview).where(RepairPreview.project_id == project_id)).all()
    for row in rows:
        if _is_expired(row.expires_at):
            _remove_preview(session, settings, row)


def create_preview(
    db: Database, settings: Settings, project_id: str, req: RepairPreviewRequest
) -> RepairPreviewOut:
    with db.session() as session:
        project = get_project_row(session, project_id)
        target_version = (
            get_version_row(session, project_id, req.target_version_id) if req.target_version_id else None
        )
        target_asset = (
            get_asset_row(session, project_id, req.target_asset_id) if req.target_asset_id else None
        )
        reference = get_asset_row(session, project_id, req.reference_asset_id)
        if target_asset is not None and target_asset.id == reference.id:
            raise AppError(422, "SAME_SOURCE", "参考原图不能与待修图片是同一张素材，请选择另一张商品原图")
        if target_version is not None:
            target_path = version_file_path(settings, project_id, target_version)
        else:
            assert target_asset is not None
            target_path = asset_file_path(settings, project_id, target_asset)
        reference_path = asset_file_path(settings, project_id, reference)
        reference_expected_sha = reference.sha256
        target_expected_sha = target_asset.sha256 if target_asset is not None else None
        trial_info = _trial_ancestor_info(session, target_version)
        base_current_version_id = project.current_version_id
    params = _canonical_params(req)
    params_hash = _hash_params(params)
    target_raw = _read_bytes(target_path, role="目标成图")
    reference_raw = _read_bytes(reference_path, role="参考原图")
    target_sha = sha256_bytes(target_raw)
    if target_expected_sha is not None and target_sha != target_expected_sha:
        raise AppError(409, "TARGET_CHANGED", "目标成图文件与导入记录不一致，请重新导入后再修复")
    reference_sha = sha256_bytes(reference_raw)
    if reference_sha != reference_expected_sha:
        raise AppError(409, "SOURCE_CHANGED", "参考原图文件与导入记录不一致，请重新导入参考图后再修复")
    target_img = _open_image(target_raw, role="目标成图")
    reference_img = _open_image(reference_raw, role="参考原图")
    target_box = _pixel_box(req.target, target_img.width, target_img.height, role="目标")
    source_box = _pixel_box(req.source, reference_img.width, reference_img.height, role="来源")
    trial_context = (
        _trial_context(trial_info, req.reference_asset_id, reference_raw, reference_img, target_box)
        if trial_info is not None
        else None
    )
    effective_box, alignment, notes = _plan_region(
        target_img, target_box, reference_img, source_box, req.align, req.feather_px, trial_context
    )
    output = _compose(target_img, reference_img, target_box, effective_box, req.feather_px)
    output_bytes = png_bytes(output)
    output_sha = sha256_bytes(output_bytes)
    params.update(
        {
            "target_pixels": list(target_box),
            "source_pixels": list(effective_box),
            "effective_source": _normalized_rect(effective_box, reference_img.width, reference_img.height),
            "alignment": alignment,
            "notes": notes,
            "target_width": target_img.width,
            "target_height": target_img.height,
            "reference_width": reference_img.width,
            "reference_height": reference_img.height,
            "output_sha256": output_sha,
        }
    )
    if trial_context is not None and trial_context.get("mode") == "trial":
        params["trial_geometry"] = trial_context["geometry"]
    preview_id = new_id()
    relpath = f"repairs/previews/{preview_id}.png"
    sandbox = project_sandbox(settings, project_id)
    sandbox.ensure_dir("repairs/previews")
    target = sandbox.resolve_rel(relpath)
    atomic_write_bytes(target, output_bytes)
    created_at = now_iso()
    expires_at = _expiry(created_at)
    try:
        with db.session() as session:
            get_project_row(session, project_id)
            _purge_expired(session, settings, project_id)
            row = RepairPreview(
                id=preview_id,
                project_id=project_id,
                target_version_id=req.target_version_id,
                target_asset_id=req.target_asset_id,
                reference_asset_id=req.reference_asset_id,
                params=params,
                params_hash=params_hash,
                preview_relpath=relpath,
                output_sha256=output_sha,
                width=target_img.width,
                height=target_img.height,
                target_sha256=target_sha,
                reference_sha256=reference_sha,
                base_current_version_id=base_current_version_id,
                created_at=created_at,
                expires_at=expires_at,
            )
            session.add(row)
            session.flush()
            log_audit(
                session,
                project_id=project_id,
                event_type="repair_previewed",
                tool_name="repair_image",
                action="preview_repair",
                decision="allow",
                summary="生成原图修复预览（本机，不调用模型）",
                meta={
                    "preview_id": preview_id,
                    "target_version_id": req.target_version_id,
                    "target_asset_id": req.target_asset_id,
                    "reference_asset_id": req.reference_asset_id,
                    "target_pixels": list(target_box),
                    "source_pixels": list(effective_box),
                    "feather_px": req.feather_px,
                    "align": req.align,
                    "alignment_mode": alignment.get("mode"),
                    "alignment_applied": bool(alignment.get("applied")),
                    "params_hash": params_hash,
                },
            )
            return _preview_out(row, params)
    except Exception:
        try:
            target.unlink(missing_ok=True)
        except OSError:
            pass
        raise


def _preview_orphan_path(settings: Settings, project_id: str, preview_id: str) -> Path | None:
    if not re.fullmatch(r"[a-f0-9]{32}", preview_id or ""):
        return None
    try:
        return _preview_path(settings, project_id, f"repairs/previews/{preview_id}.png")
    except AppError:
        return None


def get_preview(db: Database, settings: Settings, project_id: str, preview_id: str) -> RepairPreviewOut:
    expired = False
    result: RepairPreviewOut | None = None
    with db.session() as session:
        get_project_row(session, project_id)
        row = session.get(RepairPreview, preview_id)
        if row is None or row.project_id != project_id:
            raise AppError(404, "PREVIEW_NOT_FOUND", "修复预览不存在或已取消，请重新预览")
        if _is_expired(row.expires_at):
            _remove_preview(session, settings, row)
            session.flush()
            expired = True
        else:
            result = _preview_out(row)
    if expired or result is None:
        raise AppError(410, "PREVIEW_EXPIRED", "修复预览已过期，请重新预览")
    return result


def get_preview_file(db: Database, settings: Settings, project_id: str, preview_id: str) -> Path:
    expired = False
    relpath = ""
    expected_sha = ""
    with db.session() as session:
        get_project_row(session, project_id)
        row = session.get(RepairPreview, preview_id)
        if row is None or row.project_id != project_id:
            raise AppError(404, "PREVIEW_NOT_FOUND", "修复预览不存在或已取消，请重新预览")
        if _is_expired(row.expires_at):
            _remove_preview(session, settings, row)
            session.flush()
            expired = True
        else:
            relpath = row.preview_relpath
            expected_sha = row.output_sha256
    if expired:
        raise AppError(410, "PREVIEW_EXPIRED", "修复预览已过期，请重新预览")
    path = _preview_path(settings, project_id, relpath)
    if not path.is_file():
        raise AppError(404, "PREVIEW_NOT_FOUND", "修复预览文件不存在，请重新预览")
    try:
        data = path.read_bytes()
    except OSError:
        raise AppError(404, "PREVIEW_NOT_FOUND", "修复预览文件不存在，请重新预览") from None
    if sha256_bytes(data) != expected_sha:
        with db.session() as session:
            row = session.get(RepairPreview, preview_id)
            if row is not None and row.project_id == project_id:
                _remove_preview(session, settings, row)
                session.flush()
        raise AppError(409, "PREVIEW_INVALID", "修复预览文件完整性校验失败，请重新预览")
    return path


def cancel_preview(db: Database, settings: Settings, project_id: str, preview_id: str) -> bool:
    with _APPLY_LOCK:
        with db.session() as session:
            get_project_row(session, project_id)
            row = session.get(RepairPreview, preview_id)
            if row is None:
                orphan = _preview_orphan_path(settings, project_id, preview_id)
                if orphan is not None:
                    try:
                        orphan.unlink(missing_ok=True)
                    except OSError:
                        pass
                return False
            if row.project_id != project_id:
                raise AppError(404, "PREVIEW_NOT_FOUND", "修复预览不存在或已取消，请重新预览")
            _remove_preview(session, settings, row)
            session.flush()
            return True


# ---------- 确认应用 ----------
def _repair_out_from_record(
    session: Session, project: Project, record: RepairRecord, *, idempotent: bool
) -> RepairOut:
    version = session.get(Version, record.version_id)
    if version is None or version.project_id != project.id:
        raise AppError(404, "VERSION_NOT_FOUND", "修复版本不存在")
    return RepairOut(
        repair_id=record.id,
        request_id=record.request_id,
        preview_id=record.preview_id,
        params_hash=record.params_hash,
        version_id=version.id,
        parent_version_id=record.target_version_id,
        target_version_id=record.target_version_id,
        target_asset_id=record.target_asset_id,
        reference_asset_id=record.reference_asset_id,
        width=version.width,
        height=version.height,
        file_url=f"/api/v1/projects/{project.id}/versions/{version.id}/file",
        created_at=record.created_at,
        params=dict(record.params or {}),
        idempotent=idempotent,
        version=version_to_out(version, project.current_version_id),
    )


def _find_existing(
    db: Database, project_id: str, request_id: str, preview_id: str, params_hash: str
) -> RepairOut | None:
    with db.session() as session:
        project = get_project_row(session, project_id)
        record = session.scalars(
            select(RepairRecord).where(
                RepairRecord.project_id == project_id,
                RepairRecord.request_id == request_id,
            )
        ).first()
        if record is None:
            return None
        if record.params_hash != params_hash or record.preview_id != preview_id:
            raise AppError(409, "ID_CONFLICT", "该请求编号已绑定其他预览或参数，请重新核对后再应用")
        return _repair_out_from_record(session, project, record, idempotent=True)


def apply_repair(
    db: Database, settings: Settings, project_id: str, req: RepairApplyRequest
) -> RepairOut:
    with _APPLY_LOCK:
        existing = _find_existing(db, project_id, req.request_id, req.preview_id, req.params_hash)
        if existing is not None:
            return existing
        # Clean up an expired preview without rolling back the cleanup on the error response.
        expired_preview = False
        with db.session() as session:
            get_project_row(session, project_id)
            peek = session.get(RepairPreview, req.preview_id)
            if peek is not None and peek.project_id == project_id and _is_expired(peek.expires_at):
                _remove_preview(session, settings, peek)
                session.flush()
                expired_preview = True
        if expired_preview:
            raise AppError(410, "PREVIEW_EXPIRED", "修复预览已过期，请重新预览")
        version_path: Path | None = None
        preview_path_to_remove: Path | None = None
        try:
            with db.session() as session:
                project = get_project_row(session, project_id)
                record = session.scalars(
                    select(RepairRecord).where(
                        RepairRecord.project_id == project_id,
                        RepairRecord.request_id == req.request_id,
                    )
                ).first()
                if record is not None:
                    if record.params_hash != req.params_hash or record.preview_id != req.preview_id:
                        raise AppError(
                            409, "ID_CONFLICT", "该请求编号已绑定其他预览或参数，请重新核对后再应用"
                        )
                    return _repair_out_from_record(session, project, record, idempotent=True)
                row = session.get(RepairPreview, req.preview_id)
                if row is None or row.project_id != project_id:
                    raise AppError(404, "PREVIEW_NOT_FOUND", "修复预览不存在或已取消，请重新预览")
                if _is_expired(row.expires_at):
                    raise AppError(410, "PREVIEW_EXPIRED", "修复预览已过期，请重新预览")
                if row.params_hash != req.params_hash:
                    raise AppError(409, "PARAMS_CHANGED", "修复参数与预览不一致，请重新预览后再应用")
                if req.canvas_revision is not None:
                    canvas_row = session.get(CanvasState, project_id)
                    actual_revision = int(canvas_row.revision or 0) if canvas_row is not None else 0
                    if actual_revision != req.canvas_revision:
                        raise AppError(
                            409,
                            "REVISION_CONFLICT",
                            f"画布已被其他窗口修改（当前 revision {actual_revision}，本次基于 {req.canvas_revision}），未生成修复版本；请先处理画布冲突或重新打开项目后再试",
                        )
                if (project.current_version_id or None) != (row.base_current_version_id or None):
                    raise AppError(409, "STALE_PREVIEW", "当前成图已变化，请重新预览后再应用")
                params = dict(row.params or {})
                preview_relpath = row.preview_relpath
                preview_sha = row.output_sha256
                preview_path_to_remove = _preview_path(settings, project_id, preview_relpath)
                if not preview_path_to_remove.is_file():
                    raise AppError(409, "PREVIEW_INVALID", "修复预览文件已失效，请重新预览")
                if sha256_bytes(preview_path_to_remove.read_bytes()) != preview_sha:
                    raise AppError(409, "PREVIEW_INVALID", "修复预览文件已变化，请重新预览")
                if row.target_version_id:
                    target_version = get_version_row(session, project_id, row.target_version_id)
                    target_path = version_file_path(settings, project_id, target_version)
                else:
                    assert row.target_asset_id is not None
                    target_asset = get_asset_row(session, project_id, row.target_asset_id)
                    target_path = asset_file_path(settings, project_id, target_asset)
                    if target_asset.sha256 != row.target_sha256:
                        raise AppError(409, "TARGET_CHANGED", "目标成图与原记录不一致，请重新预览")
                reference = get_asset_row(session, project_id, row.reference_asset_id)
                reference_path = asset_file_path(settings, project_id, reference)
                target_raw = _read_bytes(target_path, role="目标成图")
                reference_raw = _read_bytes(reference_path, role="参考原图")
                if sha256_bytes(target_raw) != row.target_sha256:
                    raise AppError(409, "TARGET_CHANGED", "目标成图已变化，请重新预览后再应用")
                if sha256_bytes(reference_raw) != row.reference_sha256:
                    raise AppError(409, "SOURCE_CHANGED", "参考原图已变化，请重新导入后再修复")
                target_img = _open_image(target_raw, role="目标成图")
                reference_img = _open_image(reference_raw, role="参考原图")
                output_bytes, target_box, effective_box, alignment, notes = _compose_from_params(
                    target_img, reference_img, params
                )
                if sha256_bytes(output_bytes) != preview_sha:
                    raise AppError(409, "PREVIEW_INVALID", "最终成图与预览不一致，请重新预览")
                repair_id = new_id()
                version_id = new_id()
                relpath = f"outputs/repair-{version_id}.png"
                sandbox = project_sandbox(settings, project_id)
                sandbox.ensure_dir("outputs")
                version_path = sandbox.resolve_rel(relpath)
                atomic_write_bytes(version_path, output_bytes)
                parent_version_id = row.target_version_id
                now = now_iso()
                trace_params = dict(params)
                trace_params.update(
                    {
                        "target_pixels": list(target_box),
                        "source_pixels": list(effective_box),
                        "effective_source": _normalized_rect(
                            effective_box, reference_img.width, reference_img.height
                        ),
                        "alignment": alignment,
                        "notes": notes,
                        "output_sha256": preview_sha,
                    }
                )
                meta = {
                    "adapter": "local_repair",
                    "mock": False,
                    "source_asset_id": row.reference_asset_id,
                    "repair": {
                        "repair_id": repair_id,
                        "request_id": req.request_id,
                        "preview_id": req.preview_id,
                        "params_hash": req.params_hash,
                        "parent_version_id": parent_version_id,
                        "target_version_id": row.target_version_id,
                        "target_asset_id": row.target_asset_id,
                        "reference_asset_id": row.reference_asset_id,
                        "reference_sha256": row.reference_sha256,
                        "target_sha256": row.target_sha256,
                        "target_width": target_img.width,
                        "target_height": target_img.height,
                        "reference_width": reference_img.width,
                        "reference_height": reference_img.height,
                        "created_at": now,
                        **trace_params,
                    },
                }
                version = Version(
                    id=version_id,
                    project_id=project_id,
                    parent_version_id=parent_version_id,
                    kind="repair",
                    relpath=relpath,
                    width=target_img.width,
                    height=target_img.height,
                    meta=meta,
                    created_at=now,
                )
                session.add(version)
                session.flush()
                project.current_version_id = version.id
                project.updated_at = now
                session.flush()
                repair_record = RepairRecord(
                    id=repair_id,
                    project_id=project_id,
                    request_id=req.request_id,
                    preview_id=req.preview_id,
                    params_hash=req.params_hash,
                    version_id=version.id,
                    target_version_id=row.target_version_id,
                    target_asset_id=row.target_asset_id,
                    reference_asset_id=row.reference_asset_id,
                    params=trace_params,
                    created_at=now,
                )
                session.add(repair_record)
                session.flush()
                session.delete(row)
                log_audit(
                    session,
                    project_id=project_id,
                    event_type="repair_applied",
                    tool_name="repair_image",
                    action="apply_repair",
                    decision="allow",
                    summary="用原图修复局部区域，生成新版本（本机，不调用模型）",
                    meta={
                        "repair_id": repair_id,
                        "version_id": version.id,
                        "parent_version_id": parent_version_id,
                        "target_version_id": row.target_version_id,
                        "target_asset_id": row.target_asset_id,
                        "reference_asset_id": row.reference_asset_id,
                        "target_pixels": list(target_box),
                        "source_pixels": list(effective_box),
                        "feather_px": int(params.get("feather_px", 0)),
                        "align": params.get("align", "auto"),
                        "params_hash": req.params_hash,
                    },
                )
                result = _repair_out_from_record(session, project, repair_record, idempotent=False)
            if preview_path_to_remove is not None:
                try:
                    preview_path_to_remove.unlink(missing_ok=True)
                except OSError:
                    pass
            return result
        except Exception:
            if version_path is not None:
                try:
                    version_path.unlink(missing_ok=True)
                except OSError:
                    pass
            raise


def list_repairs(db: Database, project_id: str, settings: Settings | None = None) -> RepairListOut:
    with db.session() as session:
        project = get_project_row(session, project_id)
        if settings is not None:
            _purge_expired(session, settings, project_id)
        rows = session.scalars(
            select(RepairRecord)
            .where(RepairRecord.project_id == project_id)
            .order_by(RepairRecord.created_at.desc(), RepairRecord.id.desc())
        ).all()
        items = [
            _repair_out_from_record(session, project, row, idempotent=False)
            for row in rows
        ]
        return RepairListOut(items=items)


def get_repair(db: Database, project_id: str, repair_id: str) -> RepairOut:
    with db.session() as session:
        project = get_project_row(session, project_id)
        record = session.get(RepairRecord, repair_id)
        if record is None or record.project_id != project_id:
            raise AppError(404, "REPAIR_NOT_FOUND", "未找到这次原图修复记录")
        return _repair_out_from_record(session, project, record, idempotent=False)


def get_source_mapping(
    db: Database, settings: Settings, project_id: str, version_id: str
) -> SourceMappingOut:
    """Return server-trusted source-region mappings for proof comparison of a version."""
    with db.session() as session:
        project = get_project_row(session, project_id)
        version = get_version_row(session, project_id, version_id)
        trial_info = _trial_ancestor_info(session, version)
        repair_rows: list[dict[str, Any]] = []
        visited: set[str] = set()
        current: Version | None = version
        while current is not None and current.id not in visited:
            visited.add(current.id)
            if current.kind == "repair":
                meta = dict(current.meta or {})
                rep = meta.get("repair")
                if isinstance(rep, dict):
                    repair_rows.append(dict(rep))
            parent_id = current.parent_version_id
            current = session.get(Version, parent_id) if parent_id else None
        trial_source_id = trial_info.get("source_asset_id") if trial_info else None
        trial_asset: Asset | None = None
        if trial_source_id:
            candidate = session.get(Asset, trial_source_id)
            if candidate is not None and candidate.project_id == project_id:
                trial_asset = candidate
    trial_geometry: dict[str, Any] | None = None
    trial_error: str | None = None
    if trial_info is not None:
        if not trial_source_id or trial_asset is None:
            trial_error = "试拍原始商品图不存在，无法自动换算来源位置；请手动框选来源区域。"
        else:
            try:
                path = asset_file_path(settings, project_id, trial_asset)
                raw = _read_bytes(path, role="试拍原始商品图")
                if sha256_bytes(raw) != trial_asset.sha256:
                    trial_error = "试拍原始商品图文件与导入记录不一致，无法自动换算来源位置；请重新导入或手动框选来源区域。"
                else:
                    ref_img = _open_image(raw, role="试拍原始商品图")
                    trial_geometry, trial_error = _compute_trial_geometry(trial_info, raw, ref_img)
            except AppError as exc:
                trial_error = exc.message
            except Exception:
                trial_error = "试拍原始商品图无法读取，无法自动换算来源位置；请手动框选来源区域。"
    repairs: list[SourceMappingRepairOut] = []
    for rep in repair_rows:
        try:
            effective = rep.get("effective_source") or rep.get("source")
            geometry = rep.get("trial_geometry") if isinstance(rep.get("trial_geometry"), dict) else trial_geometry
            repairs.append(
                SourceMappingRepairOut(
                    repair_id=str(rep.get("repair_id") or ""),
                    reference_asset_id=str(rep.get("reference_asset_id") or ""),
                    target=RepairRect.model_validate(rep["target"]),
                    source=RepairRect.model_validate(rep["source"]),
                    effective_source=RepairRect.model_validate(effective),
                    target_pixels=[int(v) for v in rep.get("target_pixels", [])],
                    source_pixels=[int(v) for v in rep.get("source_pixels", [])],
                    trial_geometry=geometry,
                )
            )
        except Exception:
            continue
    meta = dict(version.meta or {})
    reference_asset_id = (
        meta.get("source_asset_id")
        or (repairs[0].reference_asset_id if repairs else None)
        or trial_source_id
    )
    kind = "trial" if version.kind == "trial" else "repair" if (version.kind == "repair" or repairs) else "other"
    return SourceMappingOut(
        version_id=version.id,
        kind=kind,
        reference_asset_id=reference_asset_id,
        trial_source_asset_id=trial_source_id,
        trial_geometry=trial_geometry,
        trial_error=trial_error,
        repairs=repairs,
    )

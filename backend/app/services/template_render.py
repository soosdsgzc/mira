"""Deterministic local renderer for store-template boards. No model is involved."""
from __future__ import annotations

import io
import math
import re
from functools import lru_cache
from typing import Any, Callable

from PIL import Image, ImageDraw, ImageOps

from app.core.errors import AppError
from app.services.knowledge import get_channel_map
from app.services.template_models import TemplateBoard, TemplateBrand, TemplateItem

_FONT_STYLE = {
    "宋体": "song",
    "苹方": "modern",
    "Bodoni 72": "number",
    "Helvetica Neue": "latin",
}
_TOKEN_RE = re.compile(
    r"(?i)\d+(?:\.\d+)?[ \t]*(?:ml|kg|mg|cm|mm|mah|gb|tb|oz|g|l|m|h|w)(?![a-zA-Z])"
    r"|[a-zA-Z0-9]+(?:[-.][a-zA-Z0-9]+)*|."
)
_MIN_FONT = 8
_MAX_INTERMEDIATE_PIXELS = 24_000_000
_BOUND_TOLERANCE = 1.0


def channel_size(channel: str) -> tuple[int, int]:
    spec = get_channel_map().get(channel)
    if spec is None:
        raise AppError(422, "UNSUPPORTED_CHANNEL", "不支持的输出规格")
    return spec.width, spec.height


def hex_rgb(value: str) -> tuple[int, int, int]:
    cleaned = (value or "").lstrip("#")
    if len(cleaned) != 6:
        return (255, 255, 255)
    try:
        return int(cleaned[0:2], 16), int(cleaned[2:4], 16), int(cleaned[4:6], 16)
    except ValueError:
        return (255, 255, 255)


@lru_cache(maxsize=512)
def _font(size: int, family: str):
    from app.services.detail_render import face

    size = max(6, int(size))
    try:
        return face(size, _FONT_STYLE.get(family, "modern"))
    except Exception:
        from app.services.batch_render import _font as fallback

        return fallback(size, "songti" if family == "宋体" else "pingfang")


@lru_cache(maxsize=96)
def _system_face(script: str, size: int):
    from PIL import ImageFont

    family = {"ja": "ヒラギノ角ゴシック W4.ttc", "ko": "AppleSDGothicNeo.ttc"}[script]
    try:
        return ImageFont.truetype("/System/Library/Fonts/" + family, size, index=0)
    except OSError:
        try:
            return ImageFont.truetype("/System/Library/Fonts/Supplemental/Arial Unicode.ttf", size)
        except OSError:
            return _font(size, "苹方")


def font_for_text(text: str, size: int, family: str):
    # Label text can mix CJK scripts with Latin letters and digits.
    if re.search("[가-힣ㄱ-ㅎㅏ-ㅣ]", text):
        return _system_face("ko", size)
    if re.search("[ぁ-ヿ]", text):
        return _system_face("ja", size)
    if family in {"Bodoni 72", "Helvetica Neue"} and re.search("[\u3400-\u9fff]", text):
        family = "苹方"
    return _font(size, family)


def role_for_name(name: str) -> str:
    """Map canvas item names to template roles; selling/subtitle win over title."""
    lowered = (name or "").strip().lower()
    if re.search(r"卖点|副标题|说明|selling|subtitle|info", lowered):
        return "selling"
    if re.search(r"价格|售价|price", lowered) and "新品价" not in lowered:
        return "price"
    if re.search(r"品牌|brand", lowered):
        return "brand"
    if re.search(r"标题|主标题|headline|title", lowered):
        return "title"
    return "custom"


def resolve_text(
    item: TemplateItem,
    fields: dict[str, str] | None,
    brand: TemplateBrand | None,
    *,
    use_sample: bool = False,
) -> str:
    if use_sample or fields is None:
        return item.sample_text or ""
    if item.role == "title":
        return fields.get("product_name", "") or ""
    if item.role == "selling":
        return fields.get("selling_point", "") or ""
    if item.role == "price":
        return fields.get("price", "") or ""
    if item.role == "brand":
        return item.sample_text or ((brand.brand_name or "") if brand else "")
    return item.sample_text or ""


def _char_widths(text: str, probe: ImageDraw.ImageDraw, font) -> list[float]:
    widths: list[float] = []
    for ch in text:
        try:
            widths.append(float(probe.textlength(ch, font=font)))
        except Exception:
            widths.append(8.0)
    return widths


def _measure(text: str, probe: ImageDraw.ImageDraw, font, size: int, tracking: float) -> float:
    if not text:
        return 0.0
    if not tracking or len(text) < 2:
        try:
            return float(probe.textlength(text, font=font))
        except Exception:
            return len(text) * size * 0.6
    widths = _char_widths(text, probe, font)
    return sum(widths) + size * tracking * (len(text) - 1)


def _wrap_text(
    text: str,
    probe: ImageDraw.ImageDraw,
    font,
    max_width: float,
    size: int,
    tracking: float,
) -> list[str]:
    if text == "":
        return []
    lines: list[str] = []
    for paragraph in text.splitlines() or [""]:
        if paragraph.strip() == "":
            lines.append("")
            continue
        current = ""
        for token in _TOKEN_RE.findall(paragraph):
            fits = _measure(token, probe, font, size, tracking) <= max_width
            pieces = [token] if fits else list(token)
            for piece in pieces:
                if not piece:
                    continue
                candidate = current + piece
                if current and _measure(candidate, probe, font, size, tracking) > max_width:
                    lines.append(current.rstrip())
                    current = piece.lstrip()
                else:
                    current = candidate
        lines.append(current.rstrip())
    return lines


def _effective_box(item: TemplateItem, width: int, height: int) -> tuple[float, float, float, float]:
    left = max(0.0, item.x * width)
    top = max(0.0, item.y * height)
    right = min(float(width), (item.x + item.w) * width)
    bottom = min(float(height), (item.y + item.h) * height)
    return left, top, right, bottom


def _stroke_for(item: TemplateItem, size: int) -> int:
    stroke = 0
    if item.outline:
        stroke = max(1, round(size * 0.023))
    if item.bold:
        # Local system fonts have no separate bold face in every family: simulate bold with same-colour stroke.
        stroke = max(stroke, max(1, round(size * 0.02)))
    return stroke


def _char_positions(
    line: str,
    anchor_x: float,
    align: str,
    size: int,
    tracking: float,
    probe: ImageDraw.ImageDraw,
    font,
) -> list[tuple[str, float, float]]:
    widths = _char_widths(line, probe, font)
    extra = size * tracking
    total = sum(widths) + extra * max(0, len(line) - 1)
    if align == "left":
        x = anchor_x
    elif align == "center":
        x = anchor_x - total / 2.0
    else:
        x = anchor_x - total
    out: list[tuple[str, float, float]] = []
    for ch, cw in zip(line, widths):
        out.append((ch, x, cw))
        x += cw + extra
    return out


def _text_bbox(
    probe: ImageDraw.ImageDraw,
    font,
    item: TemplateItem,
    text: str,
    x: float,
    y: float,
    anchor: str,
    size: int,
    tracking: float,
    stroke: int,
    shadow: bool,
) -> tuple[float, float, float, float] | None:
    boxes: list[tuple[float, float, float, float]] = []
    widths = _char_widths(text, probe, font) if tracking and len(text) > 1 else []
    extra = size * tracking
    total = sum(widths) + extra * max(0, len(text) - 1) if widths else 0.0
    if tracking and len(text) > 1:
        if item.align == "left":
            cx = x
        elif item.align == "center":
            cx = x - total / 2.0
        else:
            cx = x - total
        for ch, cw in zip(text, widths):
            try:
                b = probe.textbbox((cx, y), ch, font=font, anchor="lm", stroke_width=stroke)
            except TypeError:
                b = probe.textbbox((cx, y), ch, font=font, anchor="lm")
            boxes.append((float(b[0]), float(b[1]), float(b[2]), float(b[3])))
            cx += cw + extra
    else:
        try:
            b = probe.textbbox((x, y), text, font=font, anchor=anchor, stroke_width=stroke)
        except TypeError:
            b = probe.textbbox((x, y), text, font=font, anchor=anchor)
        boxes.append((float(b[0]), float(b[1]), float(b[2]), float(b[3])))
    if not boxes:
        return None
    left = min(b[0] for b in boxes)
    top = min(b[1] for b in boxes)
    right = max(b[2] for b in boxes)
    bottom = max(b[3] for b in boxes)
    if shadow:
        dx = max(1.0, size * 0.05)
        dy = max(1.0, size * 0.05)
        left = min(left, left + dx)
        top = min(top, top + dy)
        right = max(right, right + dx)
        bottom = max(bottom, bottom + dy)
    return left, top, right, bottom


def _rotated_box(
    box: tuple[float, float, float, float], center: tuple[float, float], angle: float
) -> tuple[float, float, float, float]:
    if abs(angle) <= 0.01:
        return box
    rad = math.radians(angle)
    c, s = math.cos(rad), math.sin(rad)
    cx, cy = center
    pts = []
    for px, py in ((box[0], box[1]), (box[2], box[1]), (box[2], box[3]), (box[0], box[3])):
        dx, dy = px - cx, py - cy
        pts.append((cx + dx * c - dy * s, cy + dx * s + dy * c))
    return (
        min(p[0] for p in pts),
        min(p[1] for p in pts),
        max(p[0] for p in pts),
        max(p[1] for p in pts),
    )


def _fit_shift(
    box: tuple[float, float, float, float],
    left: float,
    top: float,
    right: float,
    bottom: float,
) -> tuple[float, float] | None:
    """Return the inward translation that fits ink `box` inside the target rectangle, if possible."""
    l, t, r, b = box
    box_w = right - left
    box_h = bottom - top
    ink_w = r - l
    ink_h = b - t
    eps = 0.01
    if ink_w > box_w + eps or ink_h > box_h + eps:
        return None
    dx = 0.0
    if l < left:
        dx = left - l
    elif r > right:
        dx = right - r
    # Clamp for numerical safety when ink width equals box width.
    dx = min(max(dx, left - l), right - r)
    dy = 0.0
    if t < top:
        dy = top - t
    elif b > bottom:
        dy = bottom - b
    dy = min(max(dy, top - t), bottom - b)
    return dx, dy


def _layout_item(
    item: TemplateItem,
    text: str,
    width: int,
    height: int,
    min_scale: float,
    context: str,
) -> dict[str, Any]:
    left, top, right, bottom = _effective_box(item, width, height)
    if right - left <= 1.0 or bottom - top <= 1.0:
        raise AppError(
            422,
            "TEXT_OVERFLOW",
            f"{context}文字图层「{item.name}」超出文本框，无法完整显示；请缩短文案、增大文本框或减小字号",
        )
    box_w = right - left
    box_h = bottom - top
    center = ((left + right) / 2.0, (top + bottom) / 2.0)
    probe = ImageDraw.Draw(Image.new("L", (1, 1)))
    base = max(6.0, item.size * min(width, height))
    scale = 1.0
    while True:
        size = max(_MIN_FONT, int(round(base * scale)))
        font = font_for_text(text, size, item.font)
        lines = _wrap_text(text, probe, font, box_w, size, item.tracking)
        if not lines:
            return {"empty": True}
        line_h = size * item.leading
        total_h = size + (len(lines) - 1) * line_h
        if total_h > box_h + _BOUND_TOLERANCE:
            if scale <= min_scale or size <= _MIN_FONT:
                break
            scale = max(min_scale, scale - 0.03)
            continue
        stroke = _stroke_for(item, size)
        if item.align == "center":
            anchor_x = (left + right) / 2.0
            anchor = "mm"
        elif item.align == "right":
            anchor_x = right
            anchor = "rm"
        else:
            anchor_x = left
            anchor = "lm"
        start_y = center[1] - (len(lines) - 1) * line_h / 2.0
        boxes: list[tuple[float, float, float, float]] = []
        for i, line in enumerate(lines):
            if line == "":
                continue
            # For tracked text the anchor passed to _text_bbox is the left/center/right reference.
            anchor_y = start_y + i * line_h
            if item.tracking and len(line) > 1:
                if item.align == "left":
                    ref_x = left
                elif item.align == "center":
                    ref_x = (left + right) / 2.0
                else:
                    ref_x = right
            else:
                ref_x = anchor_x
            bbox = _text_bbox(
                probe, font, item, line, ref_x, anchor_y, anchor, size, item.tracking, stroke, item.shadow
            )
            if bbox:
                boxes.append(bbox)
        if not boxes:
            return {"empty": True}
        union = (
            min(b[0] for b in boxes),
            min(b[1] for b in boxes),
            max(b[2] for b in boxes),
            max(b[3] for b in boxes),
        )
        # Fit the real ink bounds (including side bearings, tracking, stroke, shadow and rotation)
        # strictly inside the effective box and canvas; nudge inward when it still fits.
        # _effective_box is already clipped to the canvas, so box containment implies canvas containment.
        if abs(item.angle) <= 0.01:
            shift = _fit_shift(union, left, top, right, bottom)
            if shift is not None:
                dx, dy = shift
                return {
                    "font": font,
                    "lines": lines,
                    "size": size,
                    "line_h": line_h,
                    "start_y": start_y + dy,
                    "anchor_x": anchor_x + dx,
                    "anchor": anchor,
                    "tracking": item.tracking,
                    "center": center,
                    "stroke": stroke,
                    "empty": False,
                    "ink_shift": shift,
                }
        else:
            rotated = _rotated_box(union, center, item.angle)
            post_shift = _fit_shift(rotated, left, top, right, bottom)
            if post_shift is not None:
                rad = math.radians(item.angle)
                c, sn = math.cos(rad), math.sin(rad)
                sx, sy = post_shift
                # Rotating the pre-rotation text shift by angle yields the post-rotation shift.
                dx = sx * c + sy * sn
                dy = -sx * sn + sy * c
                return {
                    "font": font,
                    "lines": lines,
                    "size": size,
                    "line_h": line_h,
                    "start_y": start_y + dy,
                    "anchor_x": anchor_x + dx,
                    "anchor": anchor,
                    "tracking": item.tracking,
                    "center": center,
                    "stroke": stroke,
                    "empty": False,
                    "ink_shift": (dx, dy),
                }
        if scale <= min_scale or size <= _MIN_FONT:
            break
        scale = max(min_scale, scale - 0.03)
    raise AppError(
        422,
        "TEXT_OVERFLOW",
        f"{context}文字图层「{item.name}」超出文本框，无法完整显示；请缩短文案、增大文本框或减小字号",
    )


def _draw_run(
    draw: ImageDraw.ImageDraw,
    text: str,
    x: float,
    y: float,
    font,
    fill: tuple[int, int, int, int],
    anchor: str,
    stroke: int,
    stroke_fill: tuple[int, int, int, int] | None,
) -> None:
    try:
        if stroke:
            draw.text(
                (x, y), text, font=font, fill=fill, anchor=anchor,
                stroke_width=stroke, stroke_fill=stroke_fill or fill,
            )
        else:
            draw.text((x, y), text, font=font, fill=fill, anchor=anchor)
    except Exception:
        draw.text((x, y), text, font=font, fill=fill, anchor=anchor)


def _draw_item(layer: Image.Image, item: TemplateItem, layout: dict[str, Any], text: str) -> None:
    if layout.get("empty"):
        return
    font = layout["font"]
    lines = layout["lines"]
    size = layout["size"]
    line_h = layout["line_h"]
    start_y = layout["start_y"]
    anchor = layout["anchor"]
    color = (*hex_rgb(item.color), 255)
    stroke = layout["stroke"]
    draw = ImageDraw.Draw(layer)
    tracking = item.tracking
    for i, line in enumerate(lines):
        if line == "":
            continue
        y = start_y + i * line_h
        shadow_dx = max(1.0, size * 0.05) if item.shadow else 0.0
        shadow_dy = max(1.0, size * 0.05) if item.shadow else 0.0
        if tracking and len(line) > 1:
            positions = _char_positions(
                line, layout["anchor_x"], item.align, size, tracking, draw, font
            )
            for ch, x, _cw in positions:
                if item.shadow:
                    _draw_run(draw, ch, x + shadow_dx, y + shadow_dy, font, (0, 0, 0, 90), "lm", stroke, (0, 0, 0, 90))
                _draw_run(draw, ch, x, y, font, color, "lm", stroke, color)
        else:
            if item.shadow:
                _draw_run(
                    draw, line, layout["anchor_x"] + shadow_dx, y + shadow_dy,
                    font, (0, 0, 0, 90), anchor, stroke, (0, 0, 0, 90),
                )
            _draw_run(draw, line, layout["anchor_x"], y, font, color, anchor, stroke, color)


def _paste_clipped(dest: Image.Image, src: Image.Image, x: int, y: int) -> None:
    dw, dh = dest.size
    sw, sh = src.size
    left, top = max(0, x), max(0, y)
    right, bottom = min(dw, x + sw), min(dh, y + sh)
    if right <= left or bottom <= top:
        return
    crop = src.crop((left - x, top - y, right - x, bottom - y))
    dest.alpha_composite(crop, (left, top))


def _composite_mirror(canvas: Image.Image, resized: Image.Image, x0: int, y0: int) -> None:
    """Place the visible photo; mirror only opaque outer bands and never duplicate transparent products."""
    W, H = canvas.size
    rw, rh = resized.size
    alpha = resized.getchannel("A")
    has_transparency = alpha.getextrema()[0] < 255
    middle = Image.new("RGBA", (W, rh), (0, 0, 0, 0))
    _paste_clipped(middle, resized, x0, 0)
    if not has_transparency:
        if x0 > 0:
            gap = min(W, x0)
            sample = min(rw, max(1, round(rw * 0.05)))
            strip = ImageOps.mirror(resized.crop((0, 0, sample, rh))).resize((gap, rh), Image.Resampling.BILINEAR)
            middle.alpha_composite(strip, (0, 0))
        right = W - (x0 + rw)
        if right > 0:
            gap = min(W, right)
            sample = min(rw, max(1, round(rw * 0.05)))
            strip = ImageOps.mirror(resized.crop((rw - sample, 0, rw, rh))).resize((gap, rh), Image.Resampling.BILINEAR)
            middle.alpha_composite(strip, (W - gap, 0))
    _paste_clipped(canvas, middle, 0, y0)
    if not has_transparency:
        if y0 > 0:
            gap = min(H, y0)
            sample = min(rh, max(1, round(rh * 0.05)))
            strip = ImageOps.flip(middle.crop((0, 0, W, sample))).resize((W, gap), Image.Resampling.BILINEAR)
            canvas.alpha_composite(strip, (0, 0))
        bottom = H - (y0 + rh)
        if bottom > 0:
            gap = min(H, bottom)
            sample = min(rh, max(1, round(rh * 0.05)))
            strip = ImageOps.flip(middle.crop((0, rh - sample, W, rh))).resize((W, gap), Image.Resampling.BILINEAR)
            canvas.alpha_composite(strip, (0, H - gap))


def _apply_veil(canvas: Image.Image, veil: str) -> None:
    if veil == "none":
        return
    W, H = canvas.size
    if veil == "blue":
        color, vertical = (8, 20, 42), True
        stops = [(0.0, 0.91), (0.32, 0.18), (0.46, 0.0), (1.0, 0.0)]
    else:
        color = (255, 237, 217) if veil == "cream" else (215, 235, 255)
        vertical = False
        stops = [(0.0, 0.91), (0.32, 0.87), (0.5, 0.68), (0.6, 0.0), (1.0, 0.0)]
    length = H if vertical else W

    def alpha_at(pos: float) -> int:
        prev_p, prev_a = stops[0]
        for p, a in stops[1:]:
            if pos <= p:
                if p == prev_p:
                    return int(round(a * 255))
                t = (pos - prev_p) / (p - prev_p)
                return int(round((prev_a + (a - prev_a) * t) * 255))
            prev_p, prev_a = p, a
        return int(round(stops[-1][1] * 255))

    values = [alpha_at(i / max(1, length - 1)) for i in range(length)]
    mask = Image.new("L", (1, H) if vertical else (W, 1))
    mask.putdata(values)
    mask = mask.resize((W, H), Image.Resampling.NEAREST)
    overlay = Image.new("RGBA", (W, H), (*color, 0))
    overlay.putalpha(mask)
    canvas.alpha_composite(overlay)


def _place_photo(canvas: Image.Image, src: Image.Image, board: TemplateBoard) -> None:
    W, H = canvas.size
    if board.fill == "cover":
        ratio = max(W / max(1, src.width), H / max(1, src.height))
    else:
        ratio = min(W / max(1, src.width), H / max(1, src.height))
    scale = ratio * board.zoom
    rw = max(1, int(round(src.width * scale)))
    rh = max(1, int(round(src.height * scale)))
    x0 = int(round(W * board.x - rw / 2.0))
    y0 = int(round(H * board.y - rh / 2.0))
    if rw * rh > _MAX_INTERMEDIATE_PIXELS:
        # Only the visible canvas region matters. Crop from the source before allocating.
        dl, dt = max(0, x0), max(0, y0)
        dr, db = min(W, x0 + rw), min(H, y0 + rh)
        if dr <= dl or db <= dt:
            raise AppError(422, "IMAGE_TOO_LARGE", "图片缩放或位置异常，画面为空，请调整缩放或更换图片")
        covers_visible = x0 <= 0 and y0 <= 0 and x0 + rw >= W and y0 + rh >= H
        if board.fill == "solid" or covers_visible:
            sx0 = max(0.0, min(float(src.width), (dl - x0) * src.width / rw))
            sy0 = max(0.0, min(float(src.height), (dt - y0) * src.height / rh))
            sx1 = max(0.0, min(float(src.width), (dr - x0) * src.width / rw))
            sy1 = max(0.0, min(float(src.height), (db - y0) * src.height / rh))
            if sx1 - sx0 <= 1e-6 or sy1 - sy0 <= 1e-6:
                raise AppError(422, "IMAGE_TOO_LARGE", "图片缩放或位置异常，画面为空，请调整缩放或更换图片")
            piece = src.resize((dr - dl, db - dt), Image.Resampling.LANCZOS, (sx0, sy0, sx1, sy1))
            _paste_clipped(canvas, piece, dl, dt)
            return
        raise AppError(
            422,
            "IMAGE_TOO_LARGE",
            "图片比例过于极端，缩放后中间画布过大，请减小缩放或更换图片",
        )
    resized = src.resize((rw, rh), Image.Resampling.LANCZOS)
    if board.fill == "solid":
        _paste_clipped(canvas, resized, x0, y0)
    else:
        _composite_mirror(canvas, resized, x0, y0)


def render_board(
    base: Image.Image,
    board: TemplateBoard,
    channel: str,
    *,
    fields: dict[str, str] | None = None,
    brand: TemplateBrand | None = None,
    min_scale: float = 0.7,
    use_sample: bool = False,
    context: str = "",
    edit_photo: Callable[[Image.Image], None] | None = None,
) -> Image.Image:
    """Render one product board at real output pixels. Raises TEXT_OVERFLOW instead of clipping."""
    W, H = channel_size(channel)
    src = base.convert("RGBA")
    background = (0, 0, 0, 0) if board.transparent else (*hex_rgb(board.paper), 255)
    canvas = Image.new("RGBA", (W, H), background)
    _place_photo(canvas, src, board)
    if board.veil != "none":
        _apply_veil(canvas, board.veil)
    if edit_photo:
        edit_photo(canvas)
    context = context or f"规格 {channel} · "
    for item in board.items:
        text = resolve_text(item, fields, brand, use_sample=use_sample)
        if item.hidden or text == "":
            continue
        layout = _layout_item(item, text, W, H, min_scale, context)
        if layout.get("empty"):
            continue
        if abs(item.angle) > 0.01:
            layer = Image.new("RGBA", (W, H), (0, 0, 0, 0))
            _draw_item(layer, item, layout, text)
            layer = layer.rotate(-item.angle, resample=Image.Resampling.BICUBIC, center=layout["center"])
            canvas.alpha_composite(layer)
        else:
            _draw_item(canvas, item, layout, text)
    if board.transparent:
        return canvas
    return canvas.convert("RGB")


def encode_png(image: Image.Image, *, compress_level: int = 3) -> bytes:
    buf = io.BytesIO()
    image.save(buf, format="PNG", compress_level=compress_level)
    return buf.getvalue()


def thumbnail_png(
    image: Image.Image, *, max_width: int = 780, max_height: int = 1100
) -> tuple[bytes, int, int]:
    copy = image.copy()
    copy.thumbnail((max_width, max_height), Image.Resampling.LANCZOS)
    return encode_png(copy, compress_level=4), copy.width, copy.height


def open_image(raw: bytes, *, role: str = "商品原图") -> Image.Image:
    from app.services.repair import _open_image

    return _open_image(raw, role=role)

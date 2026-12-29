from __future__ import annotations

import io
from pathlib import Path
from typing import Any

from PIL import Image, ImageDraw, ImageFont, ImageOps

from app.core.errors import AppError
from app.services.studio import LocalSet
from app.services.images import _srgb_icc_profile, atomic_write_bytes

_FONT_CANDIDATES = (
    "/System/Library/Fonts/PingFang.ttc",
    "/System/Library/Fonts/STHeiti Medium.ttc",
    "/System/Library/Fonts/Supplemental/Songti.ttc",
    "/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf",
)
_FONT_CACHE: dict[tuple[int, str], ImageFont.FreeTypeFont | ImageFont.ImageFont] = {}


def _font(size: int, family: str = "pingfang") -> ImageFont.FreeTypeFont | ImageFont.ImageFont:
    size = max(8, int(size))
    cache_key = (size, family)
    if cache_key in _FONT_CACHE:
        return _FONT_CACHE[cache_key]
    candidates = _FONT_CANDIDATES
    if family == "songti":
        candidates = (
            "/System/Library/Fonts/Supplemental/Songti.ttc",
            "/System/Library/Fonts/PingFang.ttc",
            *_FONT_CANDIDATES,
        )
    for path in candidates:
        try:
            font = ImageFont.truetype(path, size)
            _FONT_CACHE[cache_key] = font
            return font
        except Exception:
            continue
    try:
        font = ImageFont.load_default(size=size)
    except Exception:
        font = ImageFont.load_default()
    _FONT_CACHE[cache_key] = font
    return font


def _hex_rgb(value: str) -> tuple[int, int, int]:
    try:
        cleaned = value.lstrip("#")
        return int(cleaned[0:2], 16), int(cleaned[2:4], 16), int(cleaned[4:6], 16)
    except Exception:
        return (255, 255, 255)


def _wrap(draw: ImageDraw.ImageDraw, text: str, font: Any, max_width: int, max_lines: int = 2) -> list[str]:
    text = text.strip()
    if not text:
        return []
    lines: list[str] = []
    current = ""
    for ch in text:
        trial = current + ch
        try:
            width = draw.textlength(trial, font=font)
        except Exception:
            width = len(trial) * 10
        if current and width > max_width:
            lines.append(current)
            current = ch
            if len(lines) >= max_lines:
                break
        else:
            current = trial
    if current and len(lines) < max_lines:
        lines.append(current)
    if len(lines) == max_lines and len("".join(lines)) < len(text):
        last = lines[-1]
        lines[-1] = (last[:-1] if len(last) > 1 else last) + "…"
    return lines


def _extend_edges(
    resized: Image.Image,
    width: int,
    height: int,
    px: int,
    py: int,
    *,
    mock: bool = False,
) -> Image.Image:
    """Mirror only the outer 5% of each edge. Tiling the full photo duplicates the product."""
    rw, rh = resized.size
    if mock:
        # Mock 角标靠近外沿：只用最外侧 1 像素背景线延展，避免镜像出第二份角标。
        middle = Image.new("RGB", (width, rh))
        middle.paste(resized, (px, 0))
        for gap, right in ((px, False), (width - px - rw, True)):
            if gap > 0:
                start = rw - 1 if right else 0
                strip = resized.crop((start, 0, start + 1, rh))
                middle.paste(strip.resize((gap, rh), Image.Resampling.BILINEAR), (width - gap if right else 0, 0))
        canvas = Image.new("RGB", (width, height))
        canvas.paste(middle, (0, py))
        for gap, bottom in ((py, False), (height - py - rh, True)):
            if gap > 0:
                start = rh - 1 if bottom else 0
                strip = middle.crop((0, start, width, start + 1))
                canvas.paste(strip.resize((width, gap), Image.Resampling.BILINEAR), (0, height - gap if bottom else 0))
        return canvas
    # Extend left/right before top/bottom so the corners follow both axes.
    middle = Image.new("RGB", (width, rh))
    middle.paste(resized, (px, 0))
    for gap, right in ((px, False), (width - px - rw, True)):
        if gap > 0:
            sample = min(gap, max(1, round(rw * 0.05)))
            start = rw - sample if right else 0
            strip = ImageOps.mirror(resized.crop((start, 0, start + sample, rh)))
            middle.paste(strip.resize((gap, rh), Image.Resampling.BILINEAR), (width - gap if right else 0, 0))
    canvas = Image.new("RGB", (width, height))
    canvas.paste(middle, (0, py))
    for gap, bottom in ((py, False), (height - py - rh, True)):
        if gap > 0:
            sample = min(gap, max(1, round(rh * 0.05)))
            start = rh - sample if bottom else 0
            strip = ImageOps.flip(middle.crop((0, start, width, start + sample)))
            canvas.paste(strip.resize((width, gap), Image.Resampling.BILINEAR), (0, height - gap if bottom else 0))
    return canvas


def layout_board(
    base: Image.Image,
    width: int,
    height: int,
    board: dict[str, Any] | None = None,
    *,
    mock: bool = False,
) -> Image.Image:
    """按渠道板设置做智能适配：cover（居中裁切）/ extend（边缘镜像延展）/ solid（纯色补边）。"""
    cfg = board or {}
    fill = str(cfg.get("fill", "cover"))
    if fill not in {"cover", "extend", "solid"}:
        fill = "cover"
    paper = _hex_rgb(str(cfg.get("paper", "#e8e4dc") or "#e8e4dc"))
    # 透明 PNG 不能直接丢弃 alpha（会变黑底）或做 5% 镜像（会复制贴边商品）：
    # 先按所选底色合成，再按纯色补边方式放置，与前端画布透明源不延展保持一致。
    transparent = False
    if base.mode == "RGB" and "transparency" not in base.info:
        source_img = base
    else:
        rgba = base.convert("RGBA")
        transparent = rgba.getchannel("A").getextrema()[0] < 255
        if transparent:
            source_img = Image.new("RGB", rgba.size, paper)
            source_img.paste(rgba, (0, 0), rgba)
        else:
            source_img = rgba.convert("RGB")
    x = max(0.0, min(1.0, float(cfg.get("x", 0.5))))
    y = max(0.0, min(1.0, float(cfg.get("y", 0.5))))
    zoom = max(0.15, min(4.0, float(cfg.get("zoom", 1.0) or 1.0)))
    if fill == "cover":
        return ImageOps.fit(source_img, (width, height), method=Image.Resampling.LANCZOS)
    src_w, src_h = source_img.size
    scale = min(width / float(max(1, src_w)), height / float(max(1, src_h))) * zoom
    rw = max(1, int(round(src_w * scale)))
    rh = max(1, int(round(src_h * scale)))
    resized = source_img.resize((rw, rh), Image.Resampling.LANCZOS)
    px = int(round(width * x - rw / 2.0))
    py = int(round(height * y - rh / 2.0))
    if fill == "solid" or transparent:
        canvas = Image.new("RGB", (width, height), paper)
        canvas.paste(resized, (px, py))
        return canvas
    return _extend_edges(resized, width, height, px, py, mock=mock)


def render_batch_export(
    src_path: Path,
    dest_path: Path,
    width: int,
    height: int,
    *,
    brand: str = "",
    headline: str = "",
    selling_point: str = "",
    price: str = "",
    overlay: dict[str, Any] | None = None,
    board: dict[str, Any] | None = None,
    logo: Path | None = None,
    accent: str | None = None,
    font_family: str = "pingfang",
    slogan: str = "",
    mock: bool = False,
    local_set: LocalSet | None = None,
) -> None:
    """按渠道尺寸做适配（cover/extend/solid）并绘制配方文字层（批量自动化导出）。"""
    cfg = overlay or {}
    enabled = bool(cfg.get("enabled", True))
    specs = [
        ("brand", brand, float(cfg.get("brand_size", 4.0) or 4.0), 1),
        ("headline", headline, float(cfg.get("headline_size", 8.0) or 8.0), 2),
        ("selling_point", selling_point, float(cfg.get("selling_point_size", 4.5) or 4.5), 2),
    ]
    if (slogan or "").strip():
        specs.insert(
            1,
            ("slogan", slogan, float(cfg.get("brand_size", 4.0) or 4.0) * 0.78, 1),
        )
    if mock and local_set is not None and board and board.get("fill") == "extend":
        headroom = 0.0
        # Leave the selected position alone for manually adjusted boards.
        if (enabled and height >= width and board.get("zoom", 1) == 1 and board.get("y", .5) == .5
                and any(text and text.strip() for _, text, _, _ in specs)):
            probe = ImageDraw.Draw(Image.new("L", (1, 1)))
            max_width = max(40, width - 2 * int(width * float(cfg.get("x", .08))))
            headroom = float(cfg.get("top", .12)) + .025
            if accent and brand.strip():
                headroom += .022
            for _, text, percent, limit in specs:
                if text and text.strip():
                    size = max(10, int(height * percent / 100))
                    lines = _wrap(probe, text, _font(size, font_family), max_width, limit)
                    headroom += (1.24 * len(lines) + .18) * size / height
        fitted = local_set.render(width, height, board, headroom)
    else:
        try:
            with Image.open(src_path) as src:
                base = src.convert("RGBA")
        except Exception:
            raise AppError(500, "EXPORT_FAILED", "读取版本成图失败") from None
        fitted = layout_board(base, width, height, board, mock=mock)
    lines = [
        t.strip()
        for t in (brand, slogan, headline, selling_point, price)
        if t and t.strip()
    ]
    brand_image: Image.Image | None = None
    if enabled and logo is not None and logo.exists():
        try:
            with Image.open(logo) as raw_logo:
                brand_image = raw_logo.convert("RGBA")
                brand_image.thumbnail(
                    (max(24, int(width * 0.16)), max(16, int(height * 0.09))),
                    Image.Resampling.LANCZOS,
                )
        except Exception:
            brand_image = None
    if enabled and (lines or brand_image is not None):
        rgba = fitted.convert("RGBA")
        veil = max(0.0, min(0.8, float(cfg.get("veil", 0.0) or 0.0)))
        if lines and veil > 0:
            shade = Image.new("RGBA", rgba.size, (0, 0, 0, int(255 * veil)))
            rgba = Image.alpha_composite(rgba, shade)
        if brand_image is not None:
            rgba.alpha_composite(
                brand_image,
                (max(0, width - brand_image.width - int(width * 0.04)), int(height * 0.05)),
            )
        # Composite shadows onto the actual photo. Drawing onto RGBA and then
        # converting to RGB drops the alpha and turns soft shadows solid black.
        lettering = Image.new("RGBA", rgba.size)
        draw = ImageDraw.Draw(lettering)
        ink = _hex_rgb(str(cfg.get("ink", "#ffffff")))
        x_ratio = float(cfg.get("x", 0.08))
        top_ratio = float(cfg.get("top", 0.12))
        price_y_ratio = float(cfg.get("price_y", 0.78))
        x = int(width * x_ratio)
        max_width = max(40, width - 2 * x)
        y = int(height * top_ratio)
        if accent and brand.strip():
            accent_rgb = _hex_rgb(accent)
            bar_w = max(24, int(width * 0.115))
            bar_h = max(3, int(height * 0.006))
            draw.rounded_rectangle(
                (x, y, x + bar_w, y + bar_h), radius=bar_h // 2, fill=(*accent_rgb, 255)
            )
            y += bar_h + int(height * 0.016)
        for _, value, size_pct, max_lines in specs:
            value = (value or "").strip()
            if not value:
                continue
            size = max(10, int(height * size_pct / 100.0))
            font = _font(size, font_family)
            wrapped = _wrap(draw, value, font, max_width, max_lines=max_lines)
            for n, line in enumerate(wrapped):
                shadow = max(1, size // 28)
                draw.text(
                    (x + shadow, y + shadow),
                    line,
                    font=font,
                    fill=(0, 0, 0, 112),
                )
                draw.text((x, y), line, font=font, fill=(*ink, 255))
                y += int(size * 1.24)
            y += int(size * 0.18)
        if (price or "").strip():
            size = max(10, int(height * float(cfg.get("price_size", 8.0) or 8.0) / 100.0))
            font = _font(size, font_family)
            wrapped = _wrap(draw, price, font, max_width, max_lines=1)
            py = int(height * price_y_ratio)
            for line in wrapped:
                shadow = max(1, size // 28)
                draw.text((x + shadow, py + shadow), line, font=font, fill=(0, 0, 0, 112))
                draw.text((x, py), line, font=font, fill=(*ink, 255))
                py += int(size * 1.2)
        fitted = Image.alpha_composite(rgba, lettering).convert("RGB")
    if mock:
        # Cover crops and board transforms may hide the stamp on the source.
        stamp = ImageDraw.Draw(fitted)
        size = max(11, round(min(width, height) * 0.017))
        font = _font(size)
        box = stamp.textbbox((0, 0), "MOCK", font=font)
        pad = max(3, size // 3)
        x = width - (box[2] - box[0]) - pad * 5
        y = height - (box[3] - box[1]) - pad * 5
        stamp.rounded_rectangle((x - pad, y - pad, width - 4 * pad, height - 4 * pad),
                                radius=pad, fill=(30, 40, 57))
        stamp.text((x - box[0], y - box[1]), "MOCK", font=font, fill="white")
    buf = io.BytesIO()
    kwargs: dict[str, object] = {"format": "PNG", "optimize": False, "compress_level": 6}
    icc = _srgb_icc_profile()
    if icc:
        kwargs["icc_profile"] = icc
    try:
        fitted.save(buf, **kwargs)
    except Exception:
        raise AppError(500, "EXPORT_FAILED", "导出图片编码失败")
    atomic_write_bytes(dest_path, buf.getvalue())

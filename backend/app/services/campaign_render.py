"""Lossless local re-rendering shared by comparison, saved editions and exports."""
from __future__ import annotations

import colorsys
import hashlib
from pathlib import Path

from PIL import Image, ImageChops, ImageDraw, ImageFilter

from app.core.errors import AppError
from app.services import templates, template_render as render
from app.services.campaign_types import Frame, Patch, Rect, Stamp, Tint
from app.services.detail_render import lines, DoesNotFit
from app.services.workdesk import Workdesk


def bounds(box: Rect, width: int, height: int) -> tuple[int, int, int, int]:
    x, y = round(box.x * width), round(box.y * height)
    right = min(width, round((box.x + box.w) * width))
    bottom = min(height, round((box.y + box.h) * height))
    if right <= x or bottom <= y:
        raise AppError(422, "REGION_TOO_SMALL", "所选范围小于一个像素，请重新框选")
    return x, y, right, bottom


def _fit_text(size: tuple[int, int], text: str, ink: str, align: str, cap: int, bold: bool) -> Image.Image:
    """Keep glyph ink within the requested rectangle even for italic/negative bearings."""
    width, height = size
    max_px = min(1000, cap, height)
    canvas = Image.new("RGBA", size)
    if not text.strip():
        return canvas
    low, high = max(6, max_px // 5), max_px
    draw = ImageDraw.Draw(canvas)
    best = None
    while low <= high:
        px = (low + high) // 2
        font = render.font_for_text(text, px, "苹方")
        stroke = max(1, round(px / 45)) if bold else 0
        gap = max(1, int(px * .16))
        try:
            rows = lines(text, font, width - 2 * stroke)
            if len(rows) > 10:
                raise DoesNotFit()
            label = "\n".join(rows)
            box = draw.multiline_textbbox((0, 0), label, font=font, align=align, spacing=gap, stroke_width=stroke)
            if box[2] - box[0] > width or box[3] - box[1] > height:
                raise DoesNotFit()
            best = (font, label, box, stroke, gap)
            low = px + 1
        except DoesNotFit:
            high = px - 1
    if best is None:
        raise AppError(422, "TEXT_OVERFLOW", "文字超出选区，请扩大范围、减小字号或缩短文字")
    font, label, box, stroke, gap = best
    extra = width - box[2] + box[0]
    left = {"center": extra // 2, "left": 0, "right": extra}[align]
    top = (height - box[3] + box[1]) // 2
    draw.multiline_text((left - box[0], top - box[1]), label, ink, font=font, spacing=gap,
                        align=align, stroke_width=stroke, stroke_fill=ink)
    return canvas


def _edge_fill(canvas: Image.Image, rect: tuple[int, int, int, int]) -> Image.Image:
    """Interpolate only from pixels immediately outside the selected box."""
    left, top, right, bottom = rect
    w, h = right - left, bottom - top
    parts = []
    for horizontal in [True, False]:
        strips = []
        if horizontal:
            if top:
                strips.append(canvas.crop((left, max(0, top - 3), right, top)))
            if bottom < canvas.height:
                strips.append(canvas.crop((left, bottom, right, min(canvas.height, bottom + 3))))
            unit = (w, 1)
        else:
            if left:
                strips.append(canvas.crop((max(0, left - 3), top, left, bottom)))
            if right < canvas.width:
                strips.append(canvas.crop((right, top, min(canvas.width, right + 3), bottom)))
            unit = (1, h)
        if not strips:
            continue
        result = Image.new("RGBA", (w, h))
        for i, strip in enumerate(strips):
            strip = strip.resize(unit, Image.Resampling.BOX)
            if unit[0] * unit[1] > 20:
                strip = strip.filter(ImageFilter.MedianFilter(3))
            if not i:
                result = strip.resize((w, h), Image.Resampling.BILINEAR)
            else:
                gradient = Image.linear_gradient("L")
                if not horizontal:
                    gradient = gradient.transpose(Image.Transpose.ROTATE_90)
                result.paste(strip.resize((w, h)), (0, 0), gradient.resize((w, h)))
        parts.append((horizontal, result))
    if not parts:
        raise AppError(422, "NO_EDGE", "整图没有可采样的边缘，请选择纯色填底")
    return next((image for hor, image in parts if hor == (w >= h)), parts[0][1])


def apply_patch(canvas: Image.Image, patch: Patch) -> None:
    rect = bounds(patch.box, *canvas.size)
    left, top, right, bottom = rect
    area = (right - left, bottom - top)
    if patch.fill == "blend":
        canvas.paste(_edge_fill(canvas, rect), (left, top))
    elif patch.fill == "solid":
        canvas.paste((*render.hex_rgb(patch.paper), 255), rect)
    if patch.text:
        inset = min(6, min(area) // 18)
        img = _fit_text((area[0] - 2 * inset, area[1] - 2 * inset), patch.text, patch.ink,
                        patch.align, round(area[1] * patch.scale), patch.bold)
        canvas.alpha_composite(img, dest=(left + inset, top + inset))


def apply_stamp(canvas: Image.Image, stamp: Stamp) -> None:
    # Position is an anchor in the available travel, including the two outer edges.
    size = round(min(canvas.size) * stamp.size)
    if size < 40:
        raise AppError(422, "STAMP_TOO_SMALL", "贴纸过小，请增大贴纸或选择分辨率更高的图片")
    seal = stamp.style == "seal"
    height = round(size * (1 if seal else (.54 if stamp.date else .36)))
    left, top = round((canvas.width - size) * stamp.x), round((canvas.height - height) * stamp.y)
    factor = 2 if size <= 1600 else 1
    width, h = size * factor, height * factor
    art = Image.new("RGBA", (width, h))
    draw = ImageDraw.Draw(art)
    rect = (0, 0, width-1, h-1)
    fg, bg = stamp.ink, stamp.color
    if seal:
        draw.ellipse(rect, fill=bg)
        gap = max(2, width // 20)
        draw.ellipse((gap, gap, width-1-gap, h-1-gap), outline=fg, width=max(1, width // 125))
    elif stamp.style == "flag":
        draw.polygon([(0, 0), (width-1, 0), (width-1-h//7, h//2),
                      (width-1, h-1), (0, h-1)], fill=bg)
    else:
        draw.rounded_rectangle(rect, radius=h//2 if stamp.style == "pill" else h//8, fill=bg)
        if stamp.style == "ticket":
            cut = max(3, h//12)
            for x in (0, width-1):
                draw.ellipse((x-cut, h//2-cut, x+cut, h//2+cut), fill=(0, 0, 0, 0))
    label_w = round(width * (.70 if seal else .78))
    label_h = round(h * (.29 if seal else (.43 if stamp.date else .64)))
    y = round(h * (.28 if seal else .12)) if stamp.date else (h-label_h)//2
    x = (width-label_w)//2 - (h//15 if stamp.style == "flag" else 0)
    art.alpha_composite(_fit_text((label_w, label_h), stamp.caption, fg, "center", label_h, True), (x, y))
    if stamp.date:
        dh = round(h * (.14 if seal else .24))
        date = _fit_text((label_w, dh), stamp.date, fg, "center", dh, False)
        art.alpha_composite(date, (x, round(h * (.61 if seal else .64))))
    canvas.alpha_composite(art.resize((size, height), Image.Resampling.LANCZOS), (left, top))


def _ramp(dist: float, reach: float) -> int:
    return round(255 * max(0, min(1, (reach - dist) / max(1, reach * .45))))


def _match(rgb: Image.Image, tint: Tint) -> Image.Image:
    # Ignore lightness changes due to folds. Neutrals need a separate tonal selection.
    hue, sat, value = colorsys.rgb_to_hsv(*(n / 255 for n in render.hex_rgb(tint.origin)))
    h, s, v = rgb.convert("HSV").split()
    n = tint.tolerance
    if sat < .125 or value < .10:
        neutral = s.point([_ramp(i, 20 + n * 1.05) for i in range(256)])
        level = v.point([_ramp(abs(i - value * 255), 10 + n * 2.3) for i in range(256)])
        return ImageChops.multiply(neutral, level)
    def weight(i: int) -> int:
        distance = abs(i - hue * 255)
        return _ramp(min(distance, 255 - distance), 2 + .62 * n)
    hue_mask = h.point([weight(i) for i in range(256)])
    lower = max(8, sat * 255 * (.57 - .005 * n))
    saturation = s.point([round(255 * min(1, max(0, (i - 5) / lower))) for i in range(256)])
    return ImageChops.multiply(hue_mask, saturation)


def apply_tint(canvas: Image.Image, tint: Tint) -> int:
    rect = bounds(tint.box, *canvas.size)
    x0, y0, x1, y1 = rect
    origin = render.hex_rgb(tint.origin)
    target = render.hex_rgb(tint.target.color)
    source_l = Image.new("RGB", (1, 1), origin).convert("L").getpixel((0, 0))
    # Map the picked luminance to its swatch, retaining shadows and highlights.
    def lut(channel: int):
        return [round(channel * i / source_l) if i < source_l else
                round(channel + (255-channel) * (i-source_l) / max(1, 255-source_l))
                for i in range(256)]
    tables = [lut(c) for c in target]
    matches = 0
    # Work in strips to limit peak memory on full-resolution 24MP assets.
    for y in range(y0, y1, 420):
        stop = min(y+420, y1)
        part = canvas.crop((x0, y, x1, stop))
        rgb = part.convert("RGB")
        mask = _match(rgb, tint).point([round(i*tint.strength/100) for i in range(256)])
        alpha = part.getchannel("A")
        mask = ImageChops.multiply(mask, alpha.point([0]+[255]*255))
        for area in tint.protect:
            x, a, right, b = bounds(area, *canvas.size)
            if x < x1 and right > x0 and a < stop and b > y:
                mask.paste(0, (max(x-x0, 0), max(a-y, 0), min(right, x1)-x0, min(b, stop)-y))
        if not mask.getbbox():
            continue
        gray = rgb.convert("L")
        new = Image.merge("RGB", tuple(gray.point(table) for table in tables))
        old = rgb.copy()
        rgb.paste(new, (0, 0), mask)
        changed = ImageChops.difference(rgb, old).convert("L")
        matches += changed.width * changed.height - changed.histogram()[0]
        rgb.putalpha(alpha)
        canvas.paste(rgb, (x0, y))
    if not matches:
        raise AppError(422, "COLOR_EMPTY", "范围内没有可替换的匹配色，请重新吸色、放宽容差或调整保护区")
    return matches


def _read_asset(desk: Workdesk, frame: Frame) -> Image.Image:
    if frame.media_key:
        return templates._media_image(desk, frame.media_key)
    source = templates._rel_path(desk, frame.source_file)
    if not source.is_file() or hashlib.sha256(raw := source.read_bytes()).hexdigest() != frame.source_hash:
        raise AppError(409, "SOURCE_CHANGED", "原成片已损坏或被移除，请重新导入")
    return render.open_image(raw)


def render_image(desk: Workdesk, frame: Frame) -> tuple[Image.Image, int | None]:
    src = _read_asset(desk, frame)
    matches = None

    def tone(canvas: Image.Image) -> None:
        nonlocal matches
        for tint in frame.tints:
            matches = apply_tint(canvas, tint)

    if frame.board is not None:
        img = render.render_board(src, frame.board, frame.channel, fields=frame.fields, brand=frame.brand,
                                  min_scale=.39 if frame.locale else .64, context=frame.name + " · ",
                                  edit_photo=tone).convert("RGBA")
    else:
        img = src.convert("RGBA")
        tone(img)
    if img.size != (frame.width, frame.height):
        raise AppError(409, "SIZE_CHANGED", "原图尺寸发生变化，请重新核对")
    for patch in frame.patches:
        apply_patch(img, patch)
    if frame.stamp:
        apply_stamp(img, frame.stamp)
    return img, matches


def verified_file(desk: Workdesk, frame: Frame) -> Path:
    path = templates._rel_path(desk, frame.relpath)
    if not path.is_file() or templates._sha256_file(path)[0] != frame.sha256:
        raise AppError(409, "EDITION_CHANGED", "未找到完整的历史成片，请核对本地工作区")
    return path

"""Extract only palette and geometry from references. Composite the actual foreground last."""

from __future__ import annotations

import io
import math
from statistics import median

from PIL import Image, ImageChops, ImageDraw, ImageFilter, ImageOps, ImageStat

from app.core.errors import AppError
from app.services import campaign_ocr, detail_render, listings, template_render
from app.services.campaign_types import Rect
from app.services.launch import art, board, local_scene
from app.services.launch.types import Pin
from app.services.studio import _set_tile, open_product, separate

from .schema import Asset, Sample, Style, Trial, Warning


def clamp(x, a=0, b=1):
    return min(b, max(a, x))


def mix(a, b, t):
    return tuple(round(clamp(x + (y - x) * t, 0, 255)) for x, y in zip(a, b, strict=True))


def hex_color(rgb):
    return "#%02X%02X%02X" % tuple(rgb)


def light(rgb):
    return sum(c * w for c, w in zip(rgb, (0.2126, 0.7152, 0.0722), strict=True))


def rect(box, size):
    left, top, right, bottom = box
    w, h = size
    return Rect(x=left / w, y=top / h, w=(right - left) / w, h=(bottom - top) / h)


def original(desk, key, limit=2000):
    if not art.medium(desk, key, True):
        raise art.unavailable()
    return open_product(art.read(desk, board.Art(media=key), None), limit)


def photo(item, cut, kind="hero"):
    sources = item.profile.card.photos
    if cut.source:
        found = next((p for p in sources if p.key == cut.source), None)
        if not found:
            raise AppError(409, "SERIES_SOURCE", "修边原图不在该商品档案中，请重新选择")
        return found
    if not sources:
        raise AppError(422, "SOURCE_REQUIRED", "请先给这款商品添加一张参考照片")
    role = {"detail": "细节", "spec": "侧面", "scene": "场景"}.get(kind, "正面")
    return next((p for p in sources if p.name.startswith(role + " · ")), sources[0])


def protected_layer(desk, image, cut):
    """Cache one unpainted mask per source. Brush work belongs only to the current product."""
    if cut.mode == "whole":
        return image.getchannel("A"), "whole"
    slot = board.key("edge-1", cut.source, str(image.size))
    saved = desk.get("series_edge", slot)
    if saved:
        info = saved["data"]
        if info["method"] in {"alpha", "whole"}:
            return image.getchannel("A"), info["method"]
        mask = original(desk, info["mask"]).getchannel("R")
        if mask.size != image.size:
            raise art.unavailable()
        return mask, info["method"]
    layer = local_scene.separate_floor(image, separate(image))
    mask, method = layer.mask, layer.method
    if method == "whole":
        segmented = campaign_ocr.isolate(image)
        if segmented is not None:
            mask, method = segmented, "vision"
    uid = save_image(desk, mask) if method in {"vision", "solid"} else None
    desk.put("series_edge", slot, {"method": method, "mask": uid}, 0)
    return mask, method


def foreground(image, cut, protected=None):
    alpha = image.getchannel("A")
    if protected is not None:
        mask, method = protected
        mask = mask.copy()
    elif cut.mode == "whole":
        mask = alpha.copy()
        method = "whole"
    else:
        layer = local_scene.separate_floor(image, separate(image))
        mask, method = layer.mask.copy(), layer.method
    w, h = image.size
    if cut.strokes:
        draw = ImageDraw.Draw(mask)
        method = "manual"
        for stroke in cut.strokes:
            tone = 255 if stroke.tool == "keep" else 0
            radius = max(1, round(stroke.radius * min(w, h)))
            points = [(round(p.x * w), round(p.y * h)) for p in stroke.dots]
            if len(points) > 1:
                draw.line(points, fill=tone, width=radius * 2, joint="curve")
            for x, y in (points[0], points[-1]):
                draw.ellipse((x - radius, y - radius, x + radius, y + radius), fill=tone)
    mask = ImageChops.darker(mask, alpha)
    bbox = mask.point(lambda c: 255 if c > 12 else 0).getbbox()
    if not bbox:
        raise AppError(422, "EMPTY_CUT", "没有可见的商品，请撤销修边或保留整图")
    tile = image.crop(bbox)
    tile.putalpha(mask.crop(bbox))
    return tile, method, rect(bbox, image.size)


def analyze(reference, region=None):
    sub = separate(reference)
    bounds = region or rect(sub.bbox, reference.size)
    thumb = reference.copy()
    thumb.thumbnail((120, 120), Image.Resampling.BILINEAR)
    w, h = thumb.size
    mask = sub.mask.resize((w, h), Image.Resampling.BILINEAR)
    edge_colors = []
    foreground_colors = []
    # Pixels sampled here only contribute to statistics, never to the output bitmap.
    for y in range(h):
        for x in range(w):
            r, g, b, a = thumb.getpixel((x, y))
            if a < 150:
                continue
            inside = bounds.x <= x / w <= bounds.x + bounds.w and bounds.y <= y / h <= bounds.y + bounds.h
            if region and inside or not region and mask.getpixel((x, y)) > 190 and sub.method != "whole":
                foreground_colors.append((r, g, b))
            elif min(x, y, w - x - 1, h - y - 1) < max(1, min(w, h) * 0.12):
                edge_colors.append((r, g, b))
            else:
                foreground_colors.append((r, g, b))

    def med(pixels, fallback):
        if not pixels:
            return fallback
        return tuple(round(median(channel)) for channel in zip(*pixels))

    paper = med(edge_colors, (228, 237, 244))
    accent = med(foreground_colors, paper)
    if abs(light(paper) - light(accent)) < 16:
        accent = mix(paper, (105, 132, 157), 0.56)
    main = mix(paper, (255, 255, 255), 0.28 if light(paper) > 120 else 0.08)
    tint = mix(paper, accent, 0.34)
    # Estimate negative space for complex editorial photographs without an isolated mask.
    if not region and sub.method == "whole" and w >= 6 and h >= 6:
        edges = thumb.convert("L").filter(ImageFilter.FIND_EDGES)
        energies = [
            ImageStat.Stat(edges.crop((max(1, int(a * w)), 1, min(w - 1, int(b * w)), h - 1))).mean[0]
            for a, b in [(0, 0.33), (0.33, 0.67), (0.67, 1)]
        ]
        x = 0.62 if energies[2] > energies[0] * 1.4 else 0.38 if energies[0] > energies[2] * 1.4 else 0.5
        bounds = Rect(x=x - 0.25, y=0.2, w=0.5, h=0.68)
    return bounds, [hex_color(c) for c in (main, tint, accent)]


def options(bounds, colors, with_ref):
    x = clamp(bounds.x + bounds.w / 2, 0.27, 0.73) if with_ref else 0.50
    y = clamp(bounds.y + bounds.h / 2, 0.46, 0.65) if with_ref else 0.56
    scale = clamp(max(bounds.w, bounds.h), 0.48, 0.76) if with_ref else 0.66
    paper = template_render.hex_rgb(colors[0])
    tint = template_render.hex_rgb(colors[1])
    style = Style(
        paper=colors[0] if with_ref else "#EDF3F7",
        accent=colors[1] if with_ref else "#B0C6DA",
        x=x,
        y=y,
        scale=scale,
        align="left" if x > 0.57 else "right" if x < 0.43 else "center",
        theme="ink" if light(paper) < 100 else "glacier",
    )
    warmth = 0.22 if with_ref else 0.0
    second = Style(
        paper=hex_color(mix((249, 242, 229), paper, warmth)),
        accent=hex_color(mix((198, 161, 124), tint, warmth)),
        set="stage",
        x=0.66 if x >= 0.5 else 0.34,
        y=0.56,
        align="left" if x >= 0.5 else "right",
        light=-0.8,
        scale=0.64,
        shadow=0.44,
        font="song",
        theme="linen",
        arrangement="right",
    )
    third = Style(
        paper=hex_color(mix((197, 221, 226), paper, 0.35 if with_ref else 0)),
        accent=hex_color(mix((85, 126, 143), tint, 0.25 if with_ref else 0)),
        set="arch",
        x=0.5,
        y=0.58,
        scale=0.63,
        shadow=0.5,
        light=0.65,
        theme="glacier",
        arrangement="stack",
    )
    return [style, second, third]


def make_backdrop(style, w, h, support):
    pale = template_render.hex_rgb(style.paper)
    tint = template_render.hex_rgb(style.accent)
    if style.set == "plain":
        return Image.new("RGBA", (w, h), pale)
    if style.set in {"ice", "stone", "rouge", "pearl"}:
        photo = _set_tile(style.set)
        if style.light > 0:
            photo = ImageOps.mirror(photo)
        base = ImageOps.fit(photo, (w, h), Image.Resampling.LANCZOS, centering=(0.5, 0.82))
        return Image.blend(base, Image.new("RGB", (w, h), pale), 0.09).convert("RGBA")
    # Low-frequency studio lighting sampled at a fixed resolution, separate from the crisp cutout.
    unit = 180
    wall = Image.new("RGB", (unit, unit))
    source = (1 + style.light) / 2
    line = []
    for j in range(unit):
        y = j / unit
        for i in range(unit):
            x = i / unit
            glow = math.exp(-((x - source) ** 2 * 3.4 + (y - 0.38) ** 2 * 2.5))
            fall = clamp(math.hypot(x - source, y - 0.54) * 0.8)
            edge = 0.13 * math.sin((x * 0.8 - y * 0.34) * math.pi)
            if style.set == "stage":
                # Soft-edged light through a window.
                u = x + 0.38 * y if style.light < 0 else 1 - x + 0.38 * y
                edge += 0.22 * clamp((u - 0.44) * 22) * clamp((0.84 - u) * 20) + 0.18 * clamp(
                    (u - 1.03) * 18
                )
            line.append(mix(mix(pale, tint, clamp(fall * 0.85 + edge)), (255, 255, 255), glow * 0.36))
    wall.putdata(line)
    bg = wall.resize((w, h), Image.Resampling.BICUBIC).convert("RGBA")
    horizon = clamp(support - 0.09, 0.55, 0.83)
    if style.set == "arch":
        panel = Image.new("L", (w, h), 0)
        draw = ImageDraw.Draw(panel)
        ww = min(0.79 * w, 0.8 * h)
        center = w * (0.5 + style.light * 0.13)
        top = h * 0.15
        draw.rounded_rectangle((center - ww / 2, top, center + ww / 2, h + ww / 2), radius=ww / 2, fill=185)
        inner = ImageOps.colorize(
            Image.linear_gradient("L").resize((w, h)),
            mix(pale, (255, 255, 255), 0.68),
            mix(tint, pale, 0.4),
        ).convert("RGBA")
        bg.paste(inner, mask=panel.filter(ImageFilter.GaussianBlur(w * 0.002)))
    if style.set in {"stage", "arch"}:
        top = round(h * horizon)
        floor = ImageOps.colorize(
            Image.linear_gradient("L").resize((w, h - top)),
            mix(pale, tint, 0.23),
            mix(pale, (255, 255, 255), 0.55),
        )
        bg.paste(floor, (0, top))
        if style.set == "stage":
            edge = round(h * min(0.98, support + 0.05))
            ImageDraw.Draw(bg).rectangle((0, edge, w, h), fill=mix(tint, pale, 0.66))
    return bg


def shadow(bg, box, style):
    if not style.shadow:
        return
    x, y, r, b = box
    w, h = r - x, b - y
    cx = (x + r) / 2
    size = min(bg.size)
    for offset, rx, ry, blur, power in [
        (-style.light * 0.18, 0.74, 0.044, 0.026, 0.48),
        (0, 0.46, 0.015, 0.008, 0.83),
    ]:
        mid = cx + w * offset
        mask = Image.new("L", bg.size)
        ImageDraw.Draw(mask).ellipse(
            (mid - w * rx, b - h * ry * 0.85, mid + w * rx, b + h * ry),
            fill=round(clamp(power * style.shadow) * 255),
        )
        bg.paste((27, 27, 36, 255), (0, 0, *bg.size), mask.filter(ImageFilter.GaussianBlur(size * blur)))


def paste_text(bg, text, field, style, box, color):
    w, h = bg.size
    x, y, r, b = box
    role = field == "title"
    area = max(1, r - x)
    size = round(min(w, h) * (0.061 if role else 0.029))
    family = "宋体" if style.font == "song" else "苹方"
    draw = ImageDraw.Draw(bg)
    for px in range(max(8, size), 5, -1):
        font = template_render.font_for_text(text, px, family)
        try:
            lines = detail_render.lines(text, font, area)
        except detail_render.DoesNotFit:
            continue
        if len(lines) > (2 if role else 3):
            continue
        label = "\n".join(lines)
        gap = max(1, round(0.22 * px))
        ink = draw.multiline_textbbox((0, 0), label, font=font, align=style.align, spacing=gap)
        if ink[2] - ink[0] > area or ink[3] - ink[1] > b - y:
            continue
        extra = area - ink[2] + ink[0]
        xx = x + {"left": 0, "center": extra // 2, "right": extra}[style.align]
        yy = y + (b - y - ink[3] + ink[1]) // 2
        draw.multiline_text(
            (xx - ink[0], yy - ink[1]), label, fill=color, font=font, align=style.align, spacing=gap
        )
        return rect((xx, yy, xx + max(1, ink[2] - ink[0]), yy + max(1, ink[3] - ink[1])), (w, h)), px / size
    raise AppError(422, "TEXT_OVERFLOW", "标题或卖点放不下，请缩短文案或关闭该文字层")


def intersect(a, b):
    return min(a.x + a.w, b.x + b.w) > max(a.x, b.x) and min(a.y + a.h, b.y + b.h) > max(a.y, b.y)


def compose(image, cut, style, fields, size, protected=None):
    tile, method, _ = foreground(image, cut, protected)
    w, h = size
    ratio = style.scale * min(w / tile.width, h / tile.height)
    tw, th = max(1, round(tile.width * ratio)), max(1, round(tile.height * ratio))
    x, y = round(style.x * w - tw / 2), round(style.y * h - th / 2)
    box = x, y, x + tw, y + th
    visible = max(x, 0), max(y, 0), min(x + tw, w), min(y + th, h)
    bounds = rect(visible, size)
    bg = make_backdrop(style, w, h, (y + th) / h)
    warnings = []
    if x < 0 or y < 0 or x + tw > w or y + th > h:
        warnings.append(Warning(level="error", message="商品超出画面，请缩小或移动主体", box=bounds))
    elif min(x, y, w - x - tw, h - y - th) < 0.026 * min(w, h):
        warnings.append(Warning(level="attention", message="主体靠近边缘，请检查留白", box=bounds))
    if method == "whole" and cut.mode == "auto":
        warnings.append(
            Warning(level="manual", message="背景较复杂，已保留整图。请检查边界或手动修边", box=bounds)
        )
    if method == "vision":
        warnings.append(
            Warning(level="manual", message="本机已分离主体，请放大检查瓶口、反光和细边", box=bounds)
        )
    if method == "alpha":
        warnings.append(
            Warning(level="manual", message="透明素材保留原透明度，请检查反光、瓶壁与边缘", box=bounds)
        )
    shadow(bg, box, style)
    shown = {}
    if style.headline:
        shown["title"] = fields.get("title", "")
    if style.show_selling:
        shown["selling"] = fields.get("selling", "")
    if style.show_price:
        shown["price"] = fields.get("price", "")
    shown = {key: text for key, text in shown.items() if text.strip()}
    listings.allowed_words(list(shown.values()))
    labels = {}
    dark = style.set == "rouge" or light(template_render.hex_rgb(style.paper)) < 107
    ink = (250, 250, 246, 255) if dark else mix(template_render.hex_rgb(style.accent), (14, 22, 29), 0.78)
    side = style.align != "center"
    wide = round(w * (0.368 if side else 0.85))
    xx = round(w * ({"left": 0.069, "right": 0.563, "center": 0.075}[style.align] + style.text_x))
    xx = clamp(xx, 0, w - wide)
    start = 0.235 if side else 0.025
    for key, text in shown.items():
        length = round(h * (0.135 if key == "title" else 0.077))
        start_y = clamp(round(h * (start + style.text_y)), 0, h - length)
        loc, scale = paste_text(bg, text, key, style, (xx, start_y, xx + wide, start_y + length), ink)
        labels[key] = loc
        if scale < 0.60:
            warnings.append(
                Warning(level="attention", message="文字较长，已缩小字号，请检查可读性", box=loc)
            )
        if intersect(loc, bounds) or any(intersect(loc, v) for k, v in labels.items() if k != key):
            warnings.append(
                Warning(level="attention", message="文字与商品或其他文字可能重叠，请调整位置", box=loc)
            )
        start += length / h + 0.008
    # The bitmap, not an image generator or a text layer, owns every opaque foreground pixel.
    resized = tile.resize((tw, th), Image.Resampling.LANCZOS)
    bg.alpha_composite(resized, (x, y))
    return bg, Asset(
        source=cut.source,
        cut=cut,
        style=style,
        subject=bounds,
        captions=labels,
        fields=shown,
        method=method,
        warnings=warnings,
    )


def output_size(target, limit=2048):
    maximum = max(target.width, target.height)
    ratio = clamp(maximum, 800, limit) / maximum
    return max(16, round(target.width * ratio)), max(16, round(target.height * ratio))


def prove(desk, req):
    with desk.session() as con:
        con.execute("BEGIN")
        view = board.View(desk, con, req.plan)
        item = view.checked(Pin(unit=req.unit, stamp=req.stamp))
        schema = view.plan.scheme
    slot = next((s for s in schema.slots if s.key == req.slot), None)
    if req.slot and not slot:
        raise board.stale()
    source = photo(item, req.cut, slot.kind if slot else "hero")
    cut = req.cut.model_copy(update={"source": source.key})
    with desk.render_lock:
        img = original(desk, source.key)
        ref = original(desk, req.reference, 700) if req.reference else img
        bounds, colors = analyze(ref, req.subject)
        styles = [req.style] if req.style else options(bounds, colors, bool(req.reference))
        protected = protected_layer(desk, img, cut)
        samples = []
        for style in styles:
            view_style = style
            if slot and slot.kind == "scene" and style.scene_backdrop != "match":
                view_style = style.model_copy(update={"set": style.scene_backdrop})
            if slot and slot.kind == "white":
                view_style = style.model_copy(
                    update={
                        "set": "plain",
                        "paper": "#FFFFFF",
                        "shadow": 0.0,
                        "x": 0.5,
                        "y": 0.5,
                        "scale": 0.78,
                        "headline": False,
                        "show_selling": False,
                        "show_price": False,
                    }
                )
            size = output_size(schema.sizes.targets[0], 1024)
            values = item.edition.model_dump()
            values["selling"] = values["selling"].strip() or item.profile.card.selling.strip()
            try:
                frame, asset = compose(img, cut, view_style, values, size, protected)
            except AppError as exc:
                if exc.code != "TEXT_OVERFLOW":
                    raise
                frame, asset = compose(img, cut, view_style, {}, size, protected)
                asset.warnings.append(
                    Warning(level="error", message="文字溢出，未放入试样。请缩短文案或关闭文字层")
                )
            samples.append(
                Sample(
                    style=style, picture=art.preview(frame), warnings=asset.warnings, method=asset.method
                )
            )
        return Trial(source=source, subject=bounds, colors=colors, variants=samples)


def save_image(desk, frame, small=False):
    if small:
        frame = frame.copy()
        frame.thumbnail((400, 460), Image.Resampling.LANCZOS)
    buf = io.BytesIO()
    if small:
        frame.convert("RGB").save(buf, "JPEG", quality=88, subsampling=0)
    else:
        frame.save(buf, "PNG", compress_level=4)
    return desk.stage(
        buf.getvalue(), "series.jpg" if small else "series.png", "image/jpeg" if small else "image/png"
    ).key

"""Non-generative product separation and local studio backdrops.

The original file is never changed. Only alpha or an edge-connected solid field
is safe to treat as a background, so textured scenes fall back to the full image.
"""
from __future__ import annotations

import io
from dataclasses import dataclass
from functools import lru_cache
from statistics import median
from typing import Literal

from PIL import Image, ImageChops, ImageDraw, ImageEnhance, ImageFilter, ImageOps, ImageStat

from app.core.errors import AppError
from app.services.knowledge import KNOWLEDGE_DIR

SETS = KNOWLEDGE_DIR / "studio" / "sets.png"
SetName = Literal["ice", "stone", "rouge", "pearl", "white"]
Method = Literal["alpha", "solid", "whole"]


@dataclass(frozen=True)
class Subject:
    mask: Image.Image
    method: Method

    @property
    def bbox(self) -> tuple[int, int, int, int]:
        # Ignore near-transparent noise when fitting a packshot into a frame.
        box = self.mask.point(lambda v: 255 if v > 12 else 0).getbbox()
        return box or self.mask.getbbox() or (0, 0, *self.mask.size)


def open_product(data: bytes, limit: int | None = None) -> Image.Image:
    try:
        with Image.open(io.BytesIO(data), formats=["PNG", "JPEG", "WEBP"]) as image:
            if getattr(image, "n_frames", 1) != 1 or max(image.size) > 12000:
                raise ValueError()
            if limit:
                image.thumbnail((limit, limit), Image.Resampling.LANCZOS)
            # Strip EXIF and all original metadata before returning a derived image.
            result = ImageOps.exif_transpose(image).convert("RGBA")
            result.info.clear()
            return result
    except (OSError, SyntaxError, ValueError, Image.DecompressionBombError):
        raise AppError(422, "INVALID_IMAGE", "无法读取商品图，请使用静态 PNG、JPG 或 WebP") from None


def separate(image: Image.Image) -> Subject:
    alpha = image.getchannel("A")
    lo, hi = alpha.getextrema()
    if not hi:
        raise AppError(422, "EMPTY_SUBJECT", "这张图片完全透明，请换一张可见的商品图")
    if lo < 245:
        return Subject(alpha, "alpha")

    # Work on a bounded copy. Flood only the background connected to an outer
    # pixel, never the matching highlights, white letters or labels inside.
    small = image.copy()
    small.thumbnail((420, 420), Image.Resampling.LANCZOS)
    w, h = small.size
    if min(w, h) < 12:
        return Subject(alpha, "whole")
    rgb = small.convert("RGB")
    edges = [rgb.getpixel((x, y)) for x in range(w) for y in (0, h - 1)]
    edges += [rgb.getpixel((x, y)) for y in range(h) for x in (0, w - 1)]
    color = tuple(int(median(c)) for c in zip(*edges))
    deviations = sorted(max(abs(c - b) for c, b in zip(px, color)) for px in edges)
    noise = deviations[int(0.9 * len(deviations))]
    if noise > 21:
        return Subject(alpha, "whole")
    threshold = max(11, min(34, 2 * noise + 8))
    r, g, b = ImageChops.difference(rgb, Image.new("RGB", rgb.size, color)).split()
    diff = ImageChops.lighter(r, ImageChops.lighter(g, b))
    candidates = diff.point(lambda v: 0 if v <= threshold else 255)
    connected = ImageOps.expand(candidates, border=1, fill=0)
    ImageDraw.floodfill(connected, (0, 0), 127)
    binary = connected.crop((1, 1, w + 1, h + 1)).point(lambda v: 0 if v == 127 else 255)
    fraction = ImageStat.Stat(binary).mean[0] / 255
    if not 0.012 <= fraction <= 0.89:
        return Subject(alpha, "whole")

    # Refine at native size in the narrow edge band, retaining interior pixels.
    band = binary.filter(ImageFilter.MaxFilter(3))
    inside = binary.filter(ImageFilter.MinFilter(3))
    ramp = diff.point(lambda v: max(0, min(255, (v - threshold * 0.45) * 12)))
    mask = ImageChops.lighter(inside, ImageChops.darker(ramp, band))
    mask = mask.resize(image.size, Image.Resampling.LANCZOS)
    return Subject(mask, "solid")


def scene_from_prompt(prompt: str) -> SetName:
    value = prompt.casefold()
    for scene, keywords in (
        ("white", ("纯白", "白底", "white background")),
        ("rouge", ("酒红", "绯红", "深红", "红色", "勃艮第", "burgundy")),
        ("ice", ("海洋", "冰", "水面", "水影", "水波", "雪山", "glacier", "ocean")),
        ("pearl", ("珍珠", "大理石台面", "银灰色弧形展厅", "pearl")),
        ("stone", ("晨光", "米色", "米白", "树影", "叶影", "暖阳", "石台", "午后", "夕阳", "阳光", "sunlight")),
    ):
        if any(word in value for word in keywords):
            return scene
    return "pearl"


@lru_cache(maxsize=4)
def _set_tile(name: SetName) -> Image.Image:
    index = ("ice", "stone", "rouge", "pearl").index(name)
    with Image.open(SETS) as sheet:
        w, h = sheet.width // 2, sheet.height // 2
        x, y = w * (index % 2), h * (index // 2)
        return sheet.crop((x + 3, y + 3, x + w - 3, y + h - 3)).convert("RGB")


def prepare_cut(image: Image.Image, mask_bytes: bytes | None) -> Image.Image:
    if mask_bytes:
        try:
            with Image.open(io.BytesIO(mask_bytes), formats=["PNG"]) as raw:
                mask = raw.convert("L").resize(image.size, Image.Resampling.LANCZOS)
            item = Subject(mask, "alpha")
            if not mask.getbbox():
                raise ValueError()
        except (OSError, ValueError, Image.DecompressionBombError):
            raise AppError(422, "INVALID_MASK", "主体蒙版无效，请重新提取") from None
    else:
        item = separate(image)
    cut = image.copy()
    cut.putalpha(ImageChops.darker(image.getchannel("A"), item.mask))
    return cut.crop(item.bbox)


def mock_scene(image: Image.Image, mask_bytes: bytes | None, prompt: str, size: tuple[int, int]):
    """Compose the actual product for the clearly labelled mock pipeline."""
    scene = scene_from_prompt(prompt)
    return compose_set(prepare_cut(image, mask_bytes), scene, size), scene


def compose_set(cut: Image.Image, scene: SetName, size: tuple[int, int],
                board: dict | None = None, headroom: float = 0) -> Image.Image:
    """Fit the selected background and the isolated product independently."""
    cfg = board or {}
    w, h = size
    if scene == "white":
        canvas = Image.new("RGB", size, "white")
    else:
        canvas = ImageOps.fit(_set_tile(scene), size, Image.Resampling.LANCZOS, centering=(0.5, 0.8))
    zoom = float(cfg.get("zoom", 1))
    available = min(.68, .80 - min(.42, headroom))
    scale = min(w * .78 / cut.width, h * available / cut.height) * zoom
    cut = cut.resize((max(1, round(cut.width * scale)), max(1, round(cut.height * scale))),
                     Image.Resampling.LANCZOS)
    x = round(w * float(cfg.get("x", .5)) - cut.width / 2)
    y = round(h * (float(cfg.get("y", .5)) + .30) - cut.height)
    shadow = Image.new("L", size)
    baseline = y + cut.height
    radius = max(1, int(min(cut.width, cut.height) * 0.065))
    ImageDraw.Draw(shadow).ellipse((x, baseline - radius, x + cut.width * 1.1, baseline + radius),
                                   fill=112 if scene != "white" else 55)
    canvas.paste((22, 24, 40), (0, 0, w, h), shadow.filter(ImageFilter.GaussianBlur(radius)))
    canvas.paste(cut, (x, y), cut)
    return canvas


def relight_local(img: Image.Image, direction: str, intensity: float) -> Image.Image:
    """Use a continuous linear falloff in the selected direction."""
    vertical = Image.linear_gradient("L")
    horizontal = vertical.transpose(Image.Transpose.ROTATE_90)
    if "left" in direction:
        horizontal = ImageOps.invert(horizontal)
    if "top" in direction:
        vertical = ImageOps.invert(vertical)
    if "-" in direction:
        gradient = Image.blend(horizontal, vertical, .5)
    elif direction in {"left", "right"}:
        gradient = horizontal
    else:
        gradient = vertical
    light = ImageEnhance.Brightness(img).enhance(1.0 + 0.08 * max(0, min(1, intensity)))
    return Image.composite(light, img, gradient.resize(img.size, Image.Resampling.BILINEAR))


@dataclass(frozen=True)
class LocalSet:
    cut: Image.Image
    scene: SetName
    light: str
    intensity: float

    def render(self, width: int, height: int, board: dict, headroom: float = 0) -> Image.Image:
        photo = compose_set(self.cut, self.scene, (width, height), board, headroom)
        return relight_local(photo, self.light, self.intensity)

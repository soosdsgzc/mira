"""Refine edge-connected shadows on light neutral packshots before local scene layout."""

from __future__ import annotations

from statistics import median

from PIL import Image, ImageChops, ImageDraw, ImageFilter, ImageOps, ImageStat

from app.services.studio import Subject


def separate_floor(photo: Image.Image, subject: Subject) -> Subject:
    """Ignore diffuse casts reaching the border, not interior white highlights.

    On studio floors a long contact shadow can close the gap between legs.
    Treat it as a variation of the background only when connected to an
    outer pixel, low in chroma, and free of sharp edges. Preserve the original
    mask on transparent photos and uncertain or large changes.
    """
    if subject.method != "solid":
        return subject
    original = subject.mask
    w, h = photo.size
    x0, _, x1, y1 = subject.bbox
    if x0 > 1 and x1 < w - 1 and y1 < h - 1:
        return subject
    preview = photo.convert("RGB")
    preview.thumbnail((840, 840), Image.Resampling.LANCZOS)
    w, h = preview.size
    if min(w, h) < 24:
        return subject
    edges = [preview.getpixel((x, y)) for x in range(w) for y in (0, h - 1)]
    edges.extend(preview.getpixel((x, y)) for y in range(h) for x in (0, w - 1))
    paper = tuple(int(median(channel)) for channel in zip(*edges, strict=True))
    if min(paper) < 166 or max(paper) - min(paper) > 44:
        return subject
    # Common darkening of all channels is typical of the floor, a colour
    # change or a steep luminance edge belongs to the product.
    channels = [
        band.point(lambda n, base=base: max(0, min(255, n - base + 128)))
        for band, base in zip(preview.split(), paper, strict=True)
    ]
    red, green, blue = channels
    high = ImageChops.lighter(red, ImageChops.lighter(green, blue))
    low = ImageChops.darker(red, ImageChops.darker(green, blue))
    chroma = ImageChops.subtract(high, low)
    gray = preview.convert("L")
    contrast = ImageChops.subtract(
        gray.filter(ImageFilter.MaxFilter(3)), gray.filter(ImageFilter.MinFilter(3))
    )
    boundary = ImageChops.lighter(chroma, contrast)
    edge = boundary.point(lambda n: 255 if n > 20 else 0)
    edge = ImageChops.lighter(edge, low.point(lambda n: 255 if n < 44 else 0))
    connected = ImageOps.expand(edge, border=1, fill=0)
    ImageDraw.floodfill(connected, (0, 0), 127)
    keep = connected.crop((1, 1, w + 1, h + 1)).point(lambda p: 0 if p == 127 else 255)
    # Protect the product contour while suppressing the thin light halo.
    keep = keep.filter(ImageFilter.MinFilter(3)).filter(ImageFilter.GaussianBlur(0.6))
    core = original.filter(ImageFilter.MinFilter(3)) if max(photo.size) >= 500 else original
    mask = ImageChops.darker(core, keep.resize(photo.size, Image.Resampling.LANCZOS))
    fraction = ImageStat.Stat(mask).sum[0] / max(1, ImageStat.Stat(original).sum[0])
    if fraction < 0.63 or fraction > 0.992:
        return subject
    return Subject(mask, "solid")


def isolated(photo: Image.Image, subject: Subject):
    refined = separate_floor(photo, subject)
    cut = photo.copy()
    cut.putalpha(ImageChops.darker(cut.getchannel("A"), refined.mask))
    return _ground(cut.crop(refined.bbox))


def _ground(cut: Image.Image):
    """Anchor narrow supports to the ground in perspective, below the cutout."""
    w, h = cut.size
    if min(w, h) < 110:
        return cut
    y = round(0.782 * h)
    bottom = cut.getchannel("A").crop((0, y, w, h)).point(lambda v: 255 if v >= 165 else 0)
    xs, _ = bottom.getprojection()
    columns = [i for i, v in enumerate(xs) if v]
    if not columns or len(columns) > w * 0.5:
        return cut
    ranges = []
    for i in columns:
        if not ranges or i > ranges[-1][1] + max(2, w // 100):
            ranges.append([i, i])
        ranges[-1][1] = i
    if len(ranges) < 2 or len(ranges) > 8:
        return cut
    unit = min(w, h)
    pad = round(unit * 0.055)
    size = w + 2 * pad, h + pad
    tight = Image.new("L", size)
    soft = Image.new("L", size)
    for a, b in ranges:
        part = bottom.crop((a, 0, b + 1, h - y))
        l, t, r, j = part.getbbox()
        if j - t < h * 0.02 or r - l > w * 0.22:
            continue
        # Use a small strip at the tip so an angled leg still lands on its foot.
        top = max(t, j - max(2, round(unit * 0.012)))
        l, _, r, _ = part.crop((0, top, part.width, j)).getbbox()
        x = pad + a + (l + r) / 2
        foot = y + j
        radius = min(unit * 0.06, max((r - l) * 0.68, unit * 0.014))
        ry = max(1, unit * 0.007)
        ImageDraw.Draw(tight).ellipse((x - radius, foot - ry, x + radius * 1.2, foot + ry), fill=125)
        ImageDraw.Draw(soft).ellipse(
            (x - radius * 1.6, foot - ry * 2, x + radius * 2.8, foot + ry * 2), fill=80
        )
    placed = Image.new("RGBA", size, (22, 19, 33, 0))
    placed.putalpha(
        ImageChops.add(
            tight.filter(ImageFilter.GaussianBlur(unit * 0.004)),
            soft.filter(ImageFilter.GaussianBlur(unit * 0.015)),
        )
    )
    # Fade at the padding boundary to avoid a hard crop at the outer foot.
    fade = Image.new("L", (size[0], 1))
    fade.putdata([min(255, round(255 * min(x, size[0] - x - 1) / pad)) for x in range(size[0])])
    placed.putalpha(ImageChops.multiply(placed.getchannel("A"), fade.resize(size)))
    placed.alpha_composite(cut, (pad, 0))
    return placed


def mounted(photo: Image.Image):
    """A framed photo for complex scenes, without painting over the subject."""
    unit = min(photo.size)
    border = max(1, round(0.014 * unit))
    return ImageOps.expand(photo, border=border, fill="#FAFAFA")

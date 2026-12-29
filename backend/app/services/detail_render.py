"""The editor preview and all download formats share this pixel layout."""
from __future__ import annotations

import re
from functools import lru_cache

from PIL import Image, ImageDraw, ImageFont

from app.core.errors import AppError
from app.services.batch_render import _font
from app.services.detail_pages import Block, Design

# page paper, panel paper, headline, copy, detail, rule
PALETTES = {
    "glacier": ("#f8fbff", "#e7f0fa", "#122b47", "#38516a", "#3f6d9c", "#c9d9ea"),
    "linen": ("#fffdf8", "#f1e8db", "#402e20", "#685447", "#966643", "#decebd"),
    "ink": ("#1b2229", "#10171d", "#f4f4ee", "#d6dce1", "#b9c8d2", "#404e59"),
    "petal": ("#fffafb", "#f7e9ec", "#472632", "#703f50", "#975473", "#e6ccd4"),
}


@lru_cache(maxsize=256)
def face(size: int, style: str):
    folder = "/System/Library/Fonts/"
    name, index = {
        "modern": ("STHeiti Medium.ttc", 1), "body": ("STHeiti Light.ttc", 1),
        "song": ("Supplemental/Songti.ttc", 1), "latin": ("HelveticaNeue.ttc", 0),
        "number": ("Supplemental/Didot.ttc", 1),
    }[style]
    try:
        return ImageFont.truetype(folder+name, size, index=index)
    except OSError:
        return _font(size, "songti" if style == "song" else "pingfang")


def place(bg: Image.Image, img: Image.Image, block: Block, box: tuple[int, int, int, int]):
    """Scale the visible window only, even for very wide or tall source photos."""
    x, y, w, h = box
    factor = (min if block.fit == "fit" else max)(w/img.width, h/img.height)*block.zoom/100
    sw, sh = min(w/factor, img.width), min(h/factor, img.height)
    sx, sy = (img.width-sw)*block.x/100, (img.height-sh)*block.y/100
    width, height = max(1, round(sw*factor)), max(1, round(sh*factor))
    layer = img.resize((width, height), Image.Resampling.LANCZOS,
                       (sx, sy, min(sx+sw, img.width), min(sy+sh, img.height)))
    bg.paste(layer, (x+round((w-width)*block.x/100), y+round((h-height)*block.y/100)), layer)


class DoesNotFit(Exception):
    pass


def lines(text: str, font, width: int) -> list[str]:
    if not text.strip():
        return []
    result = []
    for paragraph in text.strip().splitlines():
        row = ""
        for token in re.findall(r"(?i)\d+(?:\.\d+)?[ \t]*(?:ml|kg|mg|cm|mm|mah|gb|tb|oz|g|l|m|h|w)"
                                r"(?![a-zA-Z])|[a-zA-Z0-9]+(?:[-.][a-zA-Z0-9]+)*|.", paragraph.strip()):
            # Keep words intact unless one word already exceeds the text area.
            for piece in ([token] if font.getlength(token) <= width else list(token)):
                if row and font.getlength(row+piece) > width:
                    if piece in "，、。；：？！）”」】,.!?%" and len(row) > 1:
                        result.append(row[:-1].rstrip())
                        row = row[-1] + piece
                    else:
                        result.append(row.rstrip())
                        row = piece.lstrip()
                else:
                    row += piece
        result.append(row.rstrip())
    if any(font.getlength(s) > width + 1 for s in result):
        raise DoesNotFit()
    return result


def copy_layout(design: Design, block: Block, width: int, height: int, factor: float):
    """Return measured lines and rules, never an ellipsis or an invisible overflow."""
    u = design.width
    _, _, title, body, accent, rule = PALETTES[design.theme]
    narrow = block.layout in ("left", "right")
    center = block.layout in ("poster", "stack", "type")
    features = block.kind == "benefits"
    specs = block.kind == "specs"
    large = block.kind == "hero"
    commands = []
    y = 0

    def unit(value: float):
        return max(1, round(value*factor*u))

    def text_row(value, font, color, row_height, left=0, centered=False, tracking=0):
        nonlocal y
        length = font.getlength(value) + max(0, len(value)-1)*tracking
        if length > width-left+1:
            raise DoesNotFit()
        commands.append(("text", (width-length)/2 if centered else left, y+row_height/2,
                         value, font, color, tracking))
        y += row_height

    def divider():
        commands.append(("line", 0, y, width-1, rule))

    if block.tag.strip():
        tag = block.tag.strip()
        font = face(unit(.018 if not narrow else .021), "latin" if tag.isascii() else "modern")
        tracking = unit(.006) if tag.isascii() else unit(.003)
        if len(tag) > 1:
            tracking = min(tracking, max(0, int((width-font.getlength(tag))/(len(tag)-1))))
        for line in lines(tag, font, width):
            # A wrapped heading should keep the same spacing on each line.
            text_row(line, font, accent, unit(.032), centered=center, tracking=tracking)
        y += unit(.018 if large else .022)
    if block.title.strip():
        size = (.069 if large else .05) if not narrow else .045
        heading = face(unit(size), design.font)
        for value in lines(block.title, heading, width):
            text_row(value, heading, title, unit(size*1.34), centered=center)
        if block.body.strip():
            y += unit(.018 if large else .03)
    base = .028 if large else (.026 if narrow else .029)
    font = face(unit(base), "body")
    if block.body.strip() and (features or specs):
        entries = [s.strip() for s in block.body.splitlines() if s.strip()]
        for i, entry in enumerate(entries):
            divider()
            y += unit(.014)
            label = ""
            if specs:
                parts = re.split(r"[|｜:：\t]", entry, maxsplit=1)
                if len(parts) == 2 and parts[0].strip() and parts[1].strip():
                    label, entry = [v.strip() for v in parts]
            left = 0
            if features:
                commands.append(("text", 0, y+unit(.022), f"{i+1:02d}",
                                 face(unit(.026), "number"), accent, 0))
                left = unit(.059)
            elif label:
                if font.getlength(label) < width*.35:
                    left = round(width*.39)
                    commands.append(("text", 0, y+unit(.022), label, font, accent, 0))
                else:
                    entry = label + "　" + entry
            for value in lines(entry, font, width-left):
                text_row(value, font, body, unit(.044), left)
            y += unit(.014)
        divider()
    else:
        for value in lines(block.body, font, width):
            text_row(value, font, body, unit(base*1.65), centered=center)
    if block.price and design.price.strip():
        y += unit(.022)
        price = design.price.strip()
        if re.fullmatch(r"\d+(?:\.\d+)?", price):
            price = "¥ " + price
        text_row(price, face(unit(.044), "modern"), accent, unit(.057), centered=center)
    if y > height:
        raise DoesNotFit()
    return commands, y


def measure(design: Design, block: Block, rect: tuple[int, int, int, int]):
    x, y, w, h = rect
    for factor in (1., .95, .9, .85, .8, .75, .7):
        try:
            commands, total = copy_layout(design, block, w, h, factor)
            break
        except DoesNotFit:
            continue
    else:
        raise AppError(422, "DETAIL_TEXT_LONG", "文字放不下，请增高模块、换版式或精简内容")
    if block.layout != "poster":
        y += (h-total)//2
    return x, y, commands, total


def print_copy(canvas: Image.Image, design: Design, block: Block, rect: tuple[int, int, int, int]):
    x, y, commands, _ = measure(design, block, rect)
    draw = ImageDraw.Draw(canvas)
    for kind, left, offset, *args in commands:
        if kind == "line":
            end, color = args
            draw.line((x, y+offset, x+end, y+offset), fill=color, width=max(1, round(design.width/1000)))
            continue
        value, font, color, tracking = args
        if tracking:
            for ch in value:
                draw.text((round(x+left), round(y+offset)), ch, fill=color, font=font, anchor="lm")
                left += font.getlength(ch) + tracking
        else:
            draw.text((round(x+left), round(y+offset)), value, fill=color, font=font, anchor="lm")


def regions(design: Design, block: Block):
    w = design.width
    h = block.pixels(w)
    pad = round(w*.063)
    picture = None
    area = (pad, pad, w-2*pad, h-2*pad)
    if block.layout in ("left", "right"):
        split = round(w*.50)
        picture = (0 if block.layout == "left" else w-split, 0, split, h)
        area = (pad+(split if block.layout == "left" else 0), pad, w-split-2*pad, h-2*pad)
    elif block.layout == "stack":
        frame = round(h*.56)
        picture = (0, 0, w, frame)
        area = (pad, frame+pad//3, w-2*pad, h-frame-2*(pad//3))
    elif block.layout == "poster":
        picture = (0, 0, w, h)
        area = (pad, round(h*.084), w-2*pad, round(h*.32))
    elif block.layout == "photo":
        picture = (0, 0, w, h)
    return picture, area


def render(design: Design, block: Block, image: Image.Image | None) -> Image.Image:
    w = design.width
    h = block.pixels(w)
    paper, tint, *_ = PALETTES[design.theme]
    base = tint if block.kind in {"detail", "specs"} or (block.kind == "hero" and block.layout == "type") else paper
    canvas = Image.new("RGB", (w, h), base)
    picture, area = regions(design, block)
    poster_text = block.layout == "poster" and bool(
        block.tag.strip() or block.title.strip() or block.body.strip() or (block.price and design.price.strip()))
    if picture and image:
        if poster_text and block.fit == "fit":
            # In full-product mode the copy must not obscure the package.
            # Cropped, full-bleed posters still allow photography under the text.
            lines_height = measure(design, block, area)[3]
            top = area[1] + lines_height + round(w*.023)
            picture = (0, top, w, h-top)
        place(canvas, image, block, picture)
    if poster_text and block.fit == "fill":
        # Fade only the top text band. The photograph underneath remains untouched.
        fade = round(h*.5)
        mask = Image.new("L", (1, fade))
        mask.putdata([round(228 * min(1, ((fade-i)/(.76*fade))**1.9)) for i in range(fade)])
        canvas.paste(Image.new("RGB", (w, fade), paper), (0, 0), mask.resize((w, fade)))
    if block.layout != "photo":
        print_copy(canvas, design, block, area)
    return canvas

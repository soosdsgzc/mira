"""Read checked approvals or media and re-render editable layers without touching originals."""

from __future__ import annotations

import base64
import hashlib
import io
from collections import Counter

from PIL import Image

from app.core.errors import AppError
from app.services import (
    campaign_ops,
    campaign_render,
    catalog_refs,
    listings,
    pricing_picks,
    pricing_rules,
    templates,
)
from app.services.campaign_types import Frame
from app.services.studio import open_product
from app.services.template_models import TemplateBoard, TemplateBrand
from app.services.workdesk import Workdesk

from .types import Art, Preview


def unavailable():
    return AppError(409, "LAUNCH_SOURCE", "素材缺失、已更改或通过状态已撤回，请重新选图")


def medium(desk, key, force=False):
    try:
        path = desk.source_path(key)
        if not desk.get("media", key):
            return False
        stat = path.stat()
        if force:
            return templates._sha256_file(path)[0] == key
        return (
            catalog_refs._digest(
                path, (stat.st_dev, stat.st_ino, stat.st_size, stat.st_ctime_ns, stat.st_mtime_ns)
            )
            == key
        )
    except (OSError, AppError):
        return False


def frame_of(resolved):
    if not resolved:
        return None
    shot, c, original = resolved
    if original:
        return Frame.model_validate(original)
    if not (c.get("editable") and c.get("media_key") and c.get("board")):
        return None
    return Frame(
        id=c["id"],
        source_id=shot.unit,
        channel=c["channel_key"],
        width=shot.width,
        height=shot.height,
        name=shot.name,
        sku=shot.sku,
        label=shot.shot,
        media_key=c["media_key"],
        source_file=c["relpath"],
        source_hash=c["sha256"],
        fields=templates._product_fields(c),
        board=TemplateBoard.model_validate(c["board"]),
        brand=TemplateBrand.model_validate(c["brand"]) if c.get("brand") else None,
    )


def available_roles(value):
    f = frame_of(value)
    if not f:
        return {}
    roles = campaign_ops._bindings(f)
    counts = Counter(layer.role for layer in (f.board.items if f.board else []) if not layer.hidden)
    counts.update(p.role for p in f.patches)
    if "price" in roles and pricing_rules.layer_issue(value[1], value[2]):
        roles.pop("price")
    return {role: text for role, text in roles.items() if counts[role] == 1 and text.strip()}


def resolve(desk, con, unit, picture: Art, *, force=False):
    if picture.media:
        if not medium(desk, picture.media, force):
            raise unavailable()
        return None
    found = catalog_refs.resolve(desk, con, [picture.ref], soft=True)[0]
    if not found or found[0].unit != unit or not catalog_refs.intact(desk, found[1], force=force):
        raise unavailable()
    if not set(picture.edits).issubset(available_roles(found)):
        raise AppError(409, "LAYER_CHANGED", "无法定位唯一可编辑文字层，请重新选图")
    return found


def active(picture: Art, resolved):
    return {**available_roles(resolved), **picture.edits}


def check_text(picture: Art, resolved):
    frame = frame_of(resolved)
    if frame:
        frame = frame.model_copy(deep=True)
        for role, change in picture.edits.items():
            if role == "price":
                pricing_rules.normalize(change)
            campaign_ops._write_role(frame, role, change)
        listings.allowed_words(campaign_ops.visible(frame))
    if picture.mark:
        if picture.mark.role == "price":
            pricing_rules.normalize(picture.mark.text)
        listings.allowed_words([picture.mark.text])
    return frame


def read(desk: Workdesk, picture: Art, resolved):
    path = (
        desk.source_path(picture.media) if picture.media else templates._rel_path(desk, resolved[1]["relpath"])
    )
    try:
        raw = path.read_bytes()
    except OSError:
        raise unavailable() from None
    if hashlib.sha256(raw).hexdigest() != picture.digest():
        raise unavailable()
    return raw


def render(desk, picture: Art, resolved):
    modified = check_text(picture, resolved)
    if picture.edits:
        src = frame_of(resolved)
        # Includes an exact comparison against the approved original before any redraw.
        raw = pricing_picks.render_price(desk, src, modified)
    else:
        raw = read(desk, picture, resolved)
    image = open_product(raw)
    if picture.mark:
        w, h = image.size
        pad = max(2, round(w * 0.035))
        bottom = max(32, round(h * 0.14))
        if h < 80 or w < 100:
            raise AppError(422, "IMAGE_TOO_SMALL", "原图尺寸过小，请移除图上文字或更换图片")
        strip = Image.new("RGBA", (w, bottom), (16, 30, 49, 226))
        text = campaign_render._fit_text(
            (w - pad * 2, bottom * 3 // 4), picture.mark.text, "#FFFFFF", "left", round(bottom * 0.45), True
        )
        strip.alpha_composite(text, (pad, bottom // 8))
        image.alpha_composite(strip, (0, h - bottom))
    return image


def preview(image, fields=None, issues=None):
    width, height = image.size
    image.thumbnail((1000, 1150), Image.Resampling.LANCZOS)
    rgb = Image.new("RGB", image.size, "white")
    rgb.paste(image, mask=image.getchannel("A") if "A" in image.getbands() else None)
    buf = io.BytesIO()
    rgb.save(buf, "JPEG", quality=90, subsampling=0)
    return Preview(
        jpeg=base64.b64encode(buf.getvalue()).decode("ascii"),
        width=width,
        height=height,
        layers=fields or {},
        issues=issues or [],
    )


def inspect(desk, body):
    with desk.session() as con:
        con.execute("BEGIN")
        item = resolve(desk, con, body.unit, body.art)
        fields = active(body.art, item)
    with desk.render_lock:
        return preview(
            render(desk, body.art, item), fields, [] if "price" in fields else ["请人工核对图中价格"]
        )

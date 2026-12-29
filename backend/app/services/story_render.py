"""Render the same photograph and typography for proof, master and each output size."""
from __future__ import annotations

import hashlib
import io
from pathlib import Path

from PIL import Image, ImageDraw, ImageOps
from sqlalchemy.orm import Session

from app.core.config import Settings
from app.core.errors import AppError
from app.models.entities import BatchItem
from app.services import projects
from app.services.batch_render import _font, _wrap
from app.services.images import atomic_write_bytes
from app.services.knowledge import get_channel
from app.services.studio import compose_set, open_product, prepare_cut, separate
from app.services.workdesk import DraftRow, Shot


def caption(row: DraftRow, shot: Shot, brand: dict) -> str:
    value = {"none": "", "name": row.product_name, "selling": row.selling_point,
             "price": row.price, "facts": row.facts or ""}[shot.caption].strip()
    prefix = brand.get("price_prefix") or ""
    if shot.caption == "price" and value and prefix and not value.startswith((prefix, "¥", "￥")):
        value = prefix + value
    return " ".join(value.split())


def picture(row: DraftRow, shot: Shot):
    if shot.role != "front":
        for view in row.views or []:
            if view.role == shot.role:
                return view, False
        return row, True
    return row, False


def _text(image: Image.Image, text: str, brand: dict, ink: str,
          area: tuple[int, int, int, int], *, large: bool, center: bool, limit: int) -> None:
    x, y, width, height = area
    surface = ImageDraw.Draw(image)
    unit = min(image.size)
    # Scale to fit before increasing the number of lines. No silent clipping of values.
    top = round(unit * (.064 if large else .044))
    for size in range(top, max(7, round(unit * .017)) - 1, -max(1, unit // 320)):
        font = _font(size, brand.get("font_family") or "pingfang")
        lines = _wrap(surface, text, font, width, max_lines=limit + 1)
        line_h = round(size * 1.38)
        if len(lines) <= limit and line_h * len(lines) <= height and "".join(lines) == text:
            y += (height - line_h * len(lines)) // 2
            for line in lines:
                left = x + (width - surface.textlength(line, font=font)) / 2 if center else x
                surface.text((round(left), y + line_h // 2), line, anchor="lm", font=font, fill=ink)
                y += line_h
            return
    raise AppError(422, "CAPTION_TOO_LONG", "当前画幅放不下这段文字，请精简照片上的文案")


def _place(bg: Image.Image, img: Image.Image, rect: tuple[int, int, int, int]) -> None:
    x, y, w, h = rect
    layer = ImageOps.contain(img, (w, h), Image.Resampling.LANCZOS)
    bg.paste(layer, (x + (w-layer.width)//2, y + (h-layer.height)//2), layer)


def render(raw: bytes, shot: Shot, value: str, size: tuple[int, int], brand: dict,
           logo: Path | None, *, preview: bool = False, frame_fallback: bool = False) -> tuple[bytes, bool]:
    w, h = size
    unit = min(w, h)
    original = open_product(raw, limit=1100 if preview else 3000)
    subject = separate(original)
    intact = shot.background == "original" or subject.method == "whole"
    dark = shot.background == "rouge" and not intact
    paper = "#ffffff" if shot.background == "white" else "#f5f6f8"
    ink = "#fffaf5" if dark else "#1c2a3b"
    landscape = w > h
    margin = round(unit * .065)
    is_info = bool(value and shot.caption in ("facts", "selling"))
    if intact and frame_fallback and not value and shot.background not in ("original", "white"):
        # Keep every edge of a complex photograph. The backdrop sits outside the photograph.
        from app.services.launch.local_scene import mounted

        canvas = compose_set(mounted(original), shot.background, size, board={"x": .5, "y": .56, "zoom": 1.04})
    elif intact:
        canvas = Image.new("RGB", size, paper)
        if not value:
            _place(canvas, original, (0, 0, w, h))
        elif landscape:
            _place(canvas, original, (round(w*.45), 0, round(w*.55), h))
        else:
            offset = round(h * .285)
            _place(canvas, original, (0, offset, w, h-offset))
    else:
        if frame_fallback:
            from app.services.launch.local_scene import isolated

            cut = isolated(original, subject)
        else:
            cut = prepare_cut(original, None)
        pos = {"x": .72 if landscape and value else .5, "y": .52 if value else .54,
               "zoom": 1.0 if value else 1.09}
        if landscape and value:
            pos["zoom"] = min(1.0, .47*w*cut.height / (.68*h*cut.width))
        canvas = compose_set(cut, shot.background, size, board=pos,
                             headroom=.29 if value and not landscape else 0)
    if value:
        if landscape:
            area = (margin, round(.18*h), round(.38*w)-margin, round(.64*h))
        else:
            area = (margin, round(.052*h), w-margin*2, round(.21*h))
        _text(canvas, value, brand, ink, area, large=not is_info, center=not landscape, limit=6 if landscape else 4)
    if logo is not None and shot.caption != "none":
        with Image.open(logo, formats=["PNG"]) as im:
            mark = im.convert("RGBA")
            mark.thumbnail((round(unit*.135), round(unit*.05)), Image.Resampling.LANCZOS)
            canvas.paste(mark, (w - margin - mark.width, h - round(margin*.6) - mark.height), mark)
    out = io.BytesIO()
    canvas.save(out, "PNG", compress_level=3)
    return out.getvalue(), intact and shot.background != "original"


def proof_digest(export: Path, version: Path) -> str:
    # Track the pixels accepted by the user and the master used for extra sizes.
    # Keep this private metadata out of the public export schema.
    digest = hashlib.sha256()
    for path in (export, version):
        if not path.is_file() or not path.stat().st_size:
            raise AppError(409, "PROOF_MISSING", "试稿文件缺失，请重新核对")
        with path.open("rb") as source:
            content = hashlib.sha256()
            for chunk in iter(lambda: source.read(256 * 1024), b""):
                content.update(chunk)
        digest.update(content.digest())
    return digest.hexdigest()


def from_asset(session: Session, settings: Settings, item: BatchItem, frame: dict, shot: Shot,
               channel: str, brand: dict, logo: Path | None, *, status: dict | None = None) -> bytes:
    asset = projects.get_asset_row(session, item.project_id, frame["asset_id"])
    path = projects.asset_file_path(settings, item.project_id, asset)
    spec = get_channel(channel)
    data = path.read_bytes()
    if hashlib.sha256(data).hexdigest() != asset.sha256:
        raise AppError(409, "CHANGED_SOURCE", "项目原图已变更，请重新导入")
    image, kept = render(data, shot, frame["text"], (spec.width, spec.height), brand, logo,
                         frame_fallback=frame.get("frame_fallback", False))
    if status is not None:
        status["kept_original"] = kept
        status["photo_inset"] = kept and frame.get("frame_fallback", False) and shot.background != "white"
    return image


def pin_master(session: Session, settings: Settings, item: BatchItem, frame: dict,
               shot: Shot, brand: dict, logo: Path | None) -> str:
    spec = get_channel(shot.channels[0])
    status = {}
    data = from_asset(session, settings, item, frame, shot, spec.key, brand, logo, status=status)
    relpath = f"versions/story-{item.id}.png"
    atomic_write_bytes(projects.project_sandbox(settings, item.project_id).resolve_rel(relpath), data)
    return projects.create_version_row(
        session, project_id=item.project_id, parent_version_id=None, kind="story",
        relpath=relpath, width=spec.width, height=spec.height,
        meta={"adapter": "local_story", "mock": False, "asset_id": frame["asset_id"], **status},
    ).id

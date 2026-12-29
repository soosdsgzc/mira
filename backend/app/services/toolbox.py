"""Deterministic, non-generative image tools. No model or scheduler dependency."""
from __future__ import annotations

import io
import math
import re
import unicodedata
from pathlib import Path
from typing import Annotated, Literal, Protocol

from PIL import Image
from pydantic import Field, model_validator

from app.core.errors import AppError
from app.core.paths import sanitize_upload_filename
from app.services.images import atomic_write_bytes, png_bytes
from app.services.studio import open_product
from app.services.workdesk import Source, SourceKey, Strict, Workdesk

Unit = Annotated[float, Field(ge=0, le=1)]
MAX_AREA = 24_000_000
MIMES = {"png": "image/png", "jpg": "image/jpeg", "webp": "image/webp"}
EXTENSIONS = {v: k for k, v in MIMES.items()}
TOOLS = Literal["size", "compress", "convert", "mark", "collage", "rename", "crop"]


class Dimensions(Strict):
    width: int = Field(ge=16, le=8192)
    height: int = Field(ge=16, le=8192)

    @model_validator(mode="after")
    def area(self):
        if self.width * self.height > MAX_AREA:
            raise ValueError("单张成图请控制在 2400 万像素以内")
        return self


class Toolset(Strict):
    tool: TOOLS
    sources: list[Source] = Field(min_length=1, max_length=30)
    sizes: list[Dimensions] = Field(default_factory=list, max_length=5)
    format: Literal["png", "jpg", "webp", "keep"] = "keep"
    quality: int = Field(default=88, ge=10, le=100)
    limit_kb: int = Field(default=0, ge=0, le=20000)
    fit: Literal["contain", "cover"] = "contain"
    x: Unit = 0.5
    y: Unit = 0.5
    scale: float = Field(default=1, ge=0.25, le=3)
    paper: str = Field(default="#ffffff", pattern=r"^#[a-fA-F0-9]{6}$")
    transparent: bool = True
    prefix: str = Field(default="", max_length=40)
    naming: Literal["original", "serial", "both"] = "original"
    start: int = Field(default=1, ge=0, le=99999)
    logo: SourceKey | None = None
    logo_x: Unit = 1
    logo_y: Unit = 0
    logo_scale: float = Field(default=0.18, ge=0.03, le=0.8)
    opacity: Unit = 0.85
    columns: int = Field(default=2, ge=1, le=30)
    gap: int = Field(default=12, ge=0, le=160)

    @model_validator(mode="after")
    def check(self):
        if self.tool == "collage" and len(self.sizes) != 1:
            raise ValueError("拼图需要一个成图尺寸")
        if self.tool == "mark" and not self.logo:
            raise ValueError("请先放入 Logo")
        if self.tool == "rename" and (self.logo or self.sizes or self.format != "keep"):
            raise ValueError("仅改名时保持原文件不变")
        if self.limit_kb and self.format not in ("jpg", "webp"):
            raise ValueError("限制文件大小请选择 JPG 或 WebP")
        if any(c in self.prefix for c in "/\\\x00") or ".." in self.prefix:
            raise ValueError("命名前缀不可包含路径")
        if len({(s.width, s.height) for s in self.sizes}) != len(self.sizes):
            raise ValueError("相同尺寸只需选择一次")
        return self


def layout(plan: Toolset, desk: Workdesk) -> list[dict]:
    """Names are unique even after filename normalization or case folding."""
    used: set[str] = set()
    result = []
    media = [desk.media(source.key) for source in plan.sources]
    if plan.logo:
        desk.media(plan.logo)
    prefix = sanitize_upload_filename(plan.prefix, "") if plan.prefix.strip() else ""
    for i, meta in enumerate(media):
        original = sanitize_upload_filename(Path(plan.sources[i].name).stem, "商品")[:48]
        if plan.tool == "collage":
            original = "拼图"
        serial = f"{i + plan.start:03d}"
        parts = {"original": [original], "serial": [serial], "both": [serial, original]}
        root = "-".join(filter(None, [prefix, *parts[plan.naming]]))
        ext = EXTENSIONS[meta.mime] if plan.format == "keep" else plan.format
        sizes = [(s.width, s.height) for s in plan.sizes] or [(meta.width, meta.height)]
        for width, height in sizes:
            if plan.tool != "rename" and width * height > MAX_AREA:
                raise AppError(422, "OUTPUT_SIZE", "原图较大，请先设置不超过 2400 万像素的输出尺寸")
            suffix = f"-{width}x{height}" if len(plan.sizes) > 1 else ""
            stem = root.encode()[:178].decode("utf-8", errors="ignore") + suffix
            basename = stem
            n = 1
            while unicodedata.normalize("NFC", basename.casefold()) in used:
                n += 1
                basename = f"{stem}-{n}"
            used.add(unicodedata.normalize("NFC", basename.casefold()))
            result.append(dict(index=len(result), source=i, width=width, height=height,
                               name=f"{basename}.{ext}", ext=ext))
        if plan.tool == "collage":
            cols = min(plan.columns, len(media))
            rows = math.ceil(len(media) / cols)
            if min((width - (cols - 1) * plan.gap) // cols,
                   (height - (rows - 1) * plan.gap) // rows) < 8:
                raise AppError(422, "GAP_TOO_WIDE", "间距过大，请调小间距或增大画布")
            break
    return result


class Placement(Protocol):
    fit: Literal["contain", "cover"]
    x: float
    y: float
    scale: float


def paste_cell(canvas: Image.Image, source: Image.Image, cell: tuple[int, int, int, int],
               plan: Placement) -> None:
    """Transform only the visible pixels, even for very panoramic sources."""
    left, top, right, bottom = cell
    w, h = right - left, bottom - top
    choose = max if plan.fit == "cover" else min
    k = choose(w / source.width, h / source.height) * plan.scale
    fw, fh = max(1, round(source.width * k)), max(1, round(source.height * k))
    x, y = round((w - fw) * plan.x), round((h - fh) * plan.y)
    x1, y1 = max(0, x), max(0, y)
    x2, y2 = min(w, x + fw), min(h, y + fh)
    box = (max(0, x1 - x) * source.width / fw, max(0, y1 - y) * source.height / fh,
           min(source.width, (x2 - x) * source.width / fw),
           min(source.height, (y2 - y) * source.height / fh))
    tile = source.resize((x2 - x1, y2 - y1), Image.Resampling.LANCZOS, box=box)
    canvas.alpha_composite(tile, (left + x1, top + y1))


def compose(desk: Workdesk, plan: Toolset, shot: dict, preview: bool = False) -> Image.Image:
    w, h = shot["width"], shot["height"]
    k = min(1, 900 / max(w, h)) if preview else 1
    pw, ph = max(1, round(w * k)), max(1, round(h * k))
    clear = plan.transparent and shot["ext"] != "jpg"
    canvas = Image.new("RGBA", (pw, ph), (0, 0, 0, 0) if clear else plan.paper)

    def read(index: int) -> Image.Image:
        path = desk.source_path(plan.sources[index].key)
        return open_product(path.read_bytes(), limit=1800 if preview else None)

    if plan.tool == "collage":
        cols = min(plan.columns, len(plan.sources))
        rows = math.ceil(len(plan.sources) / cols)
        dx = (w + plan.gap) / cols
        dy = (h + plan.gap) / rows
        for i in range(len(plan.sources)):
            row, col = divmod(i, cols)
            x, y = min(pw - 1, round(col * dx * k)), min(ph - 1, round(row * dy * k))
            right = max(x + 1, round(((col + 1) * dx - plan.gap) * k))
            bottom = max(y + 1, round(((row + 1) * dy - plan.gap) * k))
            paste_cell(canvas, read(i), (x, y, right, bottom), plan)
    else:
        paste_cell(canvas, read(shot["source"]), (0, 0, pw, ph), plan)

    if plan.logo:
        emblem = open_product(desk.source_path(plan.logo).read_bytes(), limit=4096)
        factor = min(pw * plan.logo_scale / emblem.width, 0.75 * ph / emblem.height)
        emblem = emblem.resize((max(1, round(emblem.width * factor)), max(1, round(emblem.height * factor))),
                                Image.Resampling.LANCZOS)
        emblem.putalpha(emblem.getchannel("A").point(lambda a: round(a * plan.opacity)))
        margin = round(min(pw, ph) * 0.04)
        canvas.alpha_composite(emblem, (
            margin + round((pw - emblem.width - 2 * margin) * plan.logo_x),
            margin + round((ph - emblem.height - 2 * margin) * plan.logo_y)))
    return canvas


def encode(image: Image.Image, plan: Toolset, ext: str) -> bytes:
    if ext == "png":
        out = io.BytesIO()
        image.save(out, "PNG", compress_level=9 if plan.tool == "compress" else 6)
        return out.getvalue()
    if ext == "jpg":
        image = image.convert("RGB")

    def attempt(quality: int) -> bytes:
        buf = io.BytesIO()
        if ext == "jpg":
            image.save(buf, "JPEG", quality=quality, optimize=True)
        else:
            image.save(buf, "WEBP", quality=quality, method=4)
        return buf.getvalue()

    result = attempt(plan.quality)
    limit = plan.limit_kb * 1024
    if limit and len(result) > limit:
        # Keep pixel dimensions fixed and find the highest acceptable quality.
        lo, hi = 8, plan.quality - 1
        best = None
        while lo <= hi:
            q = (lo + hi) // 2
            data = attempt(q)
            if len(data) <= limit:
                best, lo = data, q + 1
            else:
                hi = q - 1
        if best is None:
            raise AppError(422, "TOO_LARGE", "无法在当前尺寸下压到目标大小，请放宽上限或缩小尺寸")
        result = best
    return result


def preview_bytes(desk: Workdesk, plan: Toolset, shot: dict) -> bytes:
    image = compose(desk, plan, shot, preview=True)
    if shot["ext"] != "png" and plan.tool != "rename":
        sample = encode(image, plan.model_copy(update={"limit_kb": 0}), shot["ext"])
        with Image.open(io.BytesIO(sample)) as viewed:
            image = viewed.convert("RGBA")
    return png_bytes(image)


def output_path(desk: Workdesk, uid: str, shot: dict) -> Path:
    if not re.fullmatch(r"[a-f0-9]{32}", uid) or shot["ext"] not in MIMES:
        raise AppError(400, "BAD_OUTPUT", "文件标识错误")
    return desk.sandbox.resolve_rel(f"desk-v1/outputs/{uid}/{int(shot['index'])}.{shot['ext']}")


def process(desk: Workdesk, uid: str) -> None:
    """A single render at a time limits memory. Checkpoint every successful file."""
    with desk.render_lock:
        record = desk.get("tools", uid)
        if not record or record["data"]["status"] != "queued":
            return
        state = record["data"]
        plan = Toolset.model_validate(state["plan"])
        state.update(status="running", error="")
        record = desk.put("tools", uid, state, record["revision"])
        for shot in state["files"]:
            if shot.get("size"):
                continue
            if (desk.get("cancel", uid) or {}).get("data", {}).get("requested"):
                state.update(status="cancelled", error="已停止处理，已完成的文件仍可取回。")
                break
            try:
                if plan.tool == "rename":
                    raw = desk.source_path(plan.sources[shot["source"]].key).read_bytes()
                else:
                    raw = encode(compose(desk, plan, shot), plan, shot["ext"])
                if len(raw) > 100 * 1024 * 1024:
                    raise AppError(413, "OUTPUT_TOO_LARGE", "成片过大，请缩小尺寸")
                atomic_write_bytes(output_path(desk, uid, shot), raw)
                shot.update(size=len(raw), error="")
                del raw
            except AppError as exc:
                shot["error"] = exc.message
            except (ValueError, OSError, RuntimeError, MemoryError, SyntaxError):
                shot["error"] = "无法处理此图，请检查原图和剩余空间"
            state["done"] = sum(bool(f.get("size")) for f in state["files"])
            record = desk.put("tools", uid, state, record["revision"])
        else:
            state["status"] = ("succeeded" if state["done"] == len(state["files"])
                               else "partial" if state["done"] else "failed")
            state["error"] = next((f["error"] for f in state["files"] if f.get("error")), "")
        desk.put("tools", uid, state, record["revision"])

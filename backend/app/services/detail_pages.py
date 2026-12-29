"""Editable, device-local product pages. No model is involved in page rendering."""
from __future__ import annotations

import base64
import hashlib
import io
import math
from pathlib import Path
from typing import Annotated, Literal
from zipfile import ZIP_STORED, ZipFile

from PIL import Image
from pydantic import Field, model_validator
from sqlalchemy import select

from app.core.errors import AppError
from app.models.db import Database
from app.models.entities import BatchItem, BatchJob
from app.services import listings
from app.services.exports import get_export_file
from app.services.images import atomic_write_bytes, _srgb_icc_profile
from app.services.studio import open_product
from app.services.workdesk import Listing, RecordKey, Source, Strict, Workdesk

Width = Literal[750, 790, 970, 1080, 1440]
Theme = Literal["glacier", "linen", "ink", "petal"]
Typeface = Literal["modern", "song"]
Kind = Literal["hero", "benefits", "detail", "scene", "specs"]
Arrangement = Literal["poster", "left", "right", "stack", "type", "photo"]
Unit = Annotated[int, Field(ge=0, le=100)]
MAX_AREA = 24_000_000
NAMES = {"hero": "商品首屏", "benefits": "核心卖点", "detail": "材质特写", "scene": "使用场景", "specs": "商品规格"}
MIME = {"png": "image/png", "jpg": "image/jpeg", "zip": "application/zip"}


class Block(Strict):
    id: RecordKey
    kind: Kind
    layout: Arrangement
    photo: str = Field(default="", pattern=r"^(?:[a-f0-9]{64})?$")
    tag: str = Field(default="", max_length=36)
    title: str = Field(default="", max_length=100)
    body: str = Field(default="", max_length=500)
    height: int = Field(ge=45, le=145)
    fit: Literal["fit", "fill"] = "fit"
    x: Unit = 50
    y: Unit = 50
    zoom: int = Field(default=100, ge=100, le=220)
    price: bool = False
    hidden: bool = False

    def pixels(self, width: int) -> int:
        return (width*self.height+50)//100


class Design(Strict):
    width: Width
    theme: Theme
    font: Typeface
    price: str = Field(default="", max_length=40)


class Page(Design):
    name: str = Field(max_length=100)
    sku: str = Field(default="", max_length=64)
    photos: list[Source] = Field(max_length=30)
    blocks: list[Block] = Field(min_length=1, max_length=12)

    @model_validator(mode="after")
    def validate_links(self):
        keys = {v.key for v in self.photos}
        if len(keys) != len(self.photos) or len({b.id for b in self.blocks}) != len(self.blocks):
            raise ValueError("配图或模块标识重复")
        if any(b.photo and b.photo not in keys for b in self.blocks):
            raise ValueError("请选择本稿中的照片")
        return self

    def visible(self) -> list[Block]:
        return [b for b in self.blocks if not b.hidden]


class SavePage(Strict):
    revision: int = Field(ge=0)
    page: Page


class Summary(Strict):
    id: RecordKey
    revision: int
    updated: str
    name: str
    count: int
    width: int
    height: int
    theme: Theme


class Preview(Design):
    block: Block


class Thumbnail(Strict):
    jpeg: str
    height: int


class ChooseProduct(Strict):
    job: RecordKey
    sku: str = Field(min_length=1, max_length=64)


class Picture(Source):
    kind: str
    caption: str
    width: int
    height: int


class Product(Strict):
    sku: str
    name: str
    features: str
    facts: str
    price: str
    photos: list[Picture]
    listing: Listing | None


def product(desk: Workdesk, db: Database, choice: ChooseProduct) -> Product:
    """Take one finished frame per shot, from a single SKU. Never trust client paths."""
    with db.session() as s:
        job = s.get(BatchJob, choice.job)
        if not job:
            raise AppError(404, "JOB_NOT_FOUND", "这批商品不存在，请刷新批次")
        items = list(s.scalars(select(BatchItem).where(
            BatchItem.job_id == choice.job, BatchItem.sku_id == choice.sku,
            BatchItem.status == "succeeded").order_by(BatchItem.position)))
        if not items or not any(item.exports for item in items):
            raise AppError(404, "NO_OUTPUT", "这件商品还没有可用的成片")
        config = job.config or {}
        styles = {v.get("key"): (v.get("config") or {}).get("shot", {}) for v in config.get("styles", [])}
        facts = (config.get("facts") or {}).get(choice.sku, "")
        copy = (config.get("copy") or {}).get(choice.sku)
        product_name = items[0].product_name or ""
        features = items[0].selling_point or ""
        price = items[0].price or ""
        results = []
        for item in items:
            if not item.exports:
                continue
            style = styles.get(item.style_key) or {}
            role = style.get("kind", "")
            label = style.get("caption", "")
            if not facts and label == "facts" and item.position < len(config.get("frames", [])):
                facts = config["frames"][item.position].get("text") or ""
            results.append((item.project_id, item.exports[0]["id"], role, label))
    if len(results) > 30:
        raise AppError(422, "TOO_MANY", "单件商品超过 30 张成片，请在详情页中单独添加")
    photos = []
    seen = set()
    for pid, ident, kind, caption in results:
        path, filename = get_export_file(db, desk.settings, pid, ident)
        if path.stat().st_size > desk.settings.max_upload_bytes:
            raise AppError(413, "FILE_TOO_LARGE", "请先用图片工具箱将成片压缩到 20 MB 以内")
        info = desk.stage(path.read_bytes(), filename, "image/png")
        if info.key not in seen:
            photos.append(Picture(key=info.key, name=filename, kind=kind, caption=caption,
                                  width=info.width, height=info.height))
            seen.add(info.key)
    return Product(sku=choice.sku, name=product_name, features=features, price=price, facts=facts,
                   photos=photos, listing=Listing.model_validate(copy) if copy else None)


def save(desk: Workdesk, uid: str, body: SavePage) -> dict:
    for ref in body.page.photos:
        desk.media(ref.key)
    return desk.put("detail", uid, body.page.model_dump(), body.revision)


def index(desk: Workdesk) -> list[Summary]:
    result = []
    for row in desk.recent("detail", -1):
        doc = Page.model_validate(row["data"])
        blocks = doc.visible()
        result.append(Summary(id=row["id"], revision=row["revision"], updated=row["updated"],
                              name=doc.name, theme=doc.theme, width=doc.width, count=len(blocks),
                              height=sum(v.pixels(doc.width) for v in blocks)))
    return result


def picture(desk: Workdesk, block: Block) -> Image.Image | None:
    if block.layout == "type" or not block.photo:
        return None
    desk.media(block.photo)
    try:
        data = desk.source_path(block.photo).read_bytes()
    except OSError:
        raise AppError(404, "SOURCE_MISSING", "找不到配图，请重新选择") from None
    if hashlib.sha256(data).hexdigest() != block.photo:
        raise AppError(409, "CHANGED_SOURCE", "配图已发生变化，请重新选择")
    return open_product(data, limit=3200)


def thumb(desk: Workdesk, key: str) -> bytes:
    """Do not deliver up to thirty full-size originals to an open media tray."""
    with desk.render_lock:
        desk.media(key)
        try:
            image = open_product(desk.source_path(key).read_bytes(), limit=240)
        except OSError:
            raise AppError(404, "SOURCE_MISSING", "配图已移除，请重新选择") from None
        out = io.BytesIO()
        image.save(out, "PNG")
        return out.getvalue()


def draw(desk: Workdesk, design: Design, block: Block) -> Image.Image:
    from app.services.detail_render import render
    return render(design, block, picture(desk, block))


def preview(desk: Workdesk, body: Preview) -> Thumbnail:
    # Lay out text in actual output pixels, then downsample. All fonts stay local.
    with desk.render_lock:
        image = draw(desk, body, body.block)
        height = image.height
        image.thumbnail((900, 1400), Image.Resampling.LANCZOS)
        output = io.BytesIO()
        image.save(output, "JPEG", quality=89, subsampling=0)
    return Thumbnail(jpeg=base64.b64encode(output.getvalue()).decode(), height=height)


class Options(Strict):
    revision: int = Field(ge=1)
    mode: Literal["long", "sections", "both"]
    format: Literal["png", "jpg"]
    cut: int = Field(default=0, ge=0, le=4096)

    @model_validator(mode="after")
    def cuts(self):
        if self.cut and (self.cut < 320 or self.mode == "long"):
            raise ValueError("切片高度请选 320 至 4096 像素，整图请关闭切片")
        return self


class Publish(Options):
    confirmed: bool
    request_id: RecordKey


class Estimate(Strict):
    width: int
    height: int
    count: int
    files: int
    slices: int


class Export(Strict):
    page_id: RecordKey
    options: Options
    name: str
    estimate: Estimate
    status: Literal["queued", "running", "succeeded", "failed", "interrupted"]
    done: int
    size: int
    error: str


def check(doc: Page, opts: Options) -> Estimate:
    from app.services.detail_render import measure, regions
    blocks = doc.visible()
    if not doc.name.strip() or not blocks:
        raise AppError(422, "EMPTY_PAGE", "请填写详情页名称并显示至少一个模块")
    height = sum(b.pixels(doc.width) for b in blocks)
    if doc.width*height > MAX_AREA:
        raise AppError(422, "PAGE_TOO_LARGE", "整页超过 2400 万像素，请降低页宽、减小模块高度或隐藏部分模块")
    for i, b in enumerate(blocks):
        where = f"第 {i+1} 段「{NAMES[b.kind]}」"
        if b.layout != "type" and not b.photo:
            raise AppError(422, "MISSING_PHOTO", f"{where}请添加配图、切换为纯文字或隐藏")
        if b.layout == "photo":
            continue
        if b.kind == "specs" and not b.body.strip():
            raise AppError(422, "MISSING_SPECS", f"{where}请填写已核实的规格，或隐藏此段")
        if b.layout == "type" and not any(t.strip() for t in [b.title, b.body]):
            raise AppError(422, "MISSING_TEXT", f"{where}请补充标题或正文")
        if b.price and not doc.price.strip():
            raise AppError(422, "MISSING_PRICE", f"{where}请填写价格或关闭价格显示")
        try:
            listings.allowed_words([b.tag, b.title, b.body, doc.price if b.price else ""])
            measure(doc, b, regions(doc, b)[1])
        except AppError as exc:
            raise AppError(422, exc.code, where + exc.message) from None
    slices = (math.ceil(height/opts.cut) if opts.cut else len(blocks)) if opts.mode != "long" else 0
    return Estimate(width=doc.width, height=height, count=len(blocks),
                    files=slices+int(opts.mode != "sections"), slices=slices)


def revision(desk: Workdesk, uid: str, opts: Options, con=None) -> Page:
    saved = desk.get("detail", uid, con)
    if not saved:
        raise AppError(404, "NOT_FOUND", "没有找到详情页草稿")
    if saved["revision"] != opts.revision:
        raise AppError(409, "REVISION_CONFLICT", "页面已更改，请重新打开最新草稿后核对")
    return Page.model_validate(saved["data"])


def plan(desk: Workdesk, uid: str, opts: Options) -> Estimate:
    doc = revision(desk, uid, opts)
    outcome = check(doc, opts)
    for i, v in enumerate(doc.visible()):
        if v.layout != "type":
            try:
                desk.media(v.photo)
            except AppError as exc:
                raise AppError(exc.status_code, exc.code, f"第 {i+1} 段「{NAMES[v.kind]}」" + exc.message) from None
    return outcome


def enqueue(desk: Workdesk, uid: str, req: Publish) -> tuple[dict, bool]:
    if not req.confirmed:
        raise AppError(409, "CONFIRMATION_REQUIRED", "请先核对详情页、尺寸和输出文件")
    options = Options.model_validate(req.model_dump(include=set(Options.model_fields)))
    with desk.session(write=True) as con:
        old = desk.get("detail_export", req.request_id, con)
        if old:
            if old["data"]["options"] != options.model_dump() or old["data"]["page_id"] != uid:
                raise AppError(409, "ID_CONFLICT", "任务编号已使用，请核对导出记录")
            return old, False
        doc = revision(desk, uid, options, con)
        size = check(doc, options)
        pending = con.execute("""SELECT id FROM entries WHERE kind='detail_export'
            AND json_extract(body,'$.status') IN ('queued','running')""").fetchall()
        for item in pending:
            prior = desk.get("detail_export", item[0], con)
            if prior["data"]["page_id"] == uid and prior["data"]["options"] == options.model_dump():
                return prior, False
        if len(pending) >= 3:
            raise AppError(409, "EXPORT_BUSY", "本机已有三份详情页正在导出，请稍候")
        # Both rows commit together. Edits after the click cannot change what is exported.
        desk.put("detail_snapshot", req.request_id, doc.model_dump(), 0, con)
        job = Export(page_id=uid, options=options, estimate=size, name=doc.name, done=0,
                     status="queued", size=0, error="")
        return desk.put("detail_export", req.request_id, job.model_dump(), 0, con), True


def filename(job: Export) -> str:
    return job.options.format if job.options.mode == "long" else "zip"


def location(desk: Workdesk, uid: str, job: Export) -> Path:
    return desk.sandbox.resolve_rel(f"desk-v1/pages/{uid}.{filename(job)}")


def encode(image: Image.Image, fmt: str) -> bytes:
    out = io.BytesIO()
    if fmt == "png":
        image.save(out, "PNG", compress_level=4, icc_profile=_srgb_icc_profile())
    else:
        image.save(out, "JPEG", quality=94, subsampling=0, icc_profile=_srgb_icc_profile())
    return out.getvalue()


def package(doc: Page, full: Image.Image, options: Options) -> bytes:
    fmt = options.format
    if options.mode == "long":
        return encode(full, fmt)
    blocks = doc.visible()
    cuts = [b.pixels(doc.width) for b in blocks]
    if options.cut:
        cuts = [min(options.cut, full.height-i) for i in range(0, full.height, options.cut)]
    output = io.BytesIO()
    with ZipFile(output, "w", compression=ZIP_STORED) as archive:
        if options.mode == "both":
            archive.writestr(f"详情长图-{full.width}x{full.height}.{fmt}", encode(full, fmt))
        top = 0
        for i, h in enumerate(cuts):
            part = full.crop((0, top, doc.width, top+h))
            label = "切片" if options.cut else NAMES[blocks[i].kind]
            archive.writestr(f"{i+1:02d}-{label}-{doc.width}x{h}.{fmt}", encode(part, fmt))
            top += h
    return output.getvalue()


def run(desk: Workdesk, uid: str) -> None:
    with desk.render_lock:
        with desk.session(write=True) as con:
            record = desk.get("detail_export", uid, con)
            if not record or record["data"]["status"] != "queued":
                return
            job = Export.model_validate(record["data"])
            job.status = "running"
            record = desk.put("detail_export", uid, job.model_dump(), record["revision"], con)
        try:
            doc = Page.model_validate(desk.get("detail_snapshot", uid)["data"])
            expected = check(doc, job.options)
            if expected != job.estimate:
                raise AppError(409, "PLAN_CHANGED", "尺寸已变动，请重新核对")
            sheet = Image.new("RGB", (doc.width, expected.height), "white")
            offset = 0
            for i, block in enumerate(doc.visible()):
                try:
                    part = draw(desk, doc, block)
                except AppError as exc:
                    raise AppError(exc.status_code, exc.code, f"第 {i+1} 段「{NAMES[block.kind]}」" + exc.message) from None
                sheet.paste(part, (0, offset))
                offset += part.height
                job.done = i + 1
                record = desk.put("detail_export", uid, job.model_dump(), record["revision"])
            content = package(doc, sheet, job.options)
            if len(content) > (220 if filename(job) == "zip" else 95) * 1024**2:
                raise AppError(413, "TOO_LARGE", "文件过大，请减小宽度或选择 JPG")
            atomic_write_bytes(location(desk, uid, job), content)
            job.size = len(content)
            job.status = "succeeded"
        except Exception as exc:
            job.status = "failed"
            job.error = exc.message if isinstance(exc, AppError) else "导出未完成，请检查本机空间和素材后重试"
        desk.put("detail_export", uid, job.model_dump(), record["revision"])


def download(desk: Workdesk, uid: str) -> tuple[Path, str]:
    record = desk.get("detail_export", uid)
    if not record:
        raise AppError(404, "NOT_FOUND", "未找到导出记录")
    job = Export.model_validate(record["data"])
    if job.status != "succeeded":
        raise AppError(409, "NOT_READY", "导出尚未成功，请查看进度")
    path = location(desk, uid, job)
    if not path.is_file() or path.stat().st_size != job.size:
        raise AppError(404, "OUTPUT_MISSING", "导出文件缺失或已更改，请重新导出")
    return path, MIME[filename(job)]

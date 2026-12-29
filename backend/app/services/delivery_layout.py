"""Render checked, non-generative sales images and spreadsheet-safe local manifests."""
from __future__ import annotations

import csv
import hashlib
import io
import re
import unicodedata
from collections import defaultdict
from dataclasses import dataclass
from decimal import Decimal
from typing import Literal

from PIL import Image

from app.core.errors import AppError
from app.services import templates, pricing_rules
from app.services.campaign_types import LOCALES
from app.services.delivery_types import DeliveryItem, DeliverySettings, DeliverySize
from app.services.studio import open_product
from app.services.toolbox import paste_cell
from app.services.workdesk import Workdesk

FORMATS = {"png": "PNG", "webp": "WEBP", "jpg": "JPEG"}
WARNINGS = {
    "crop": "边缘裁切", "upscale": "放大", "flatten": "透明区域已铺底", "price": "同款价格不一致",
    "sku": "缺少 SKU", "duplicate": "同款图片相同", "quality": "压缩质量降低",
}


def sha(blob: bytes) -> str:
    return hashlib.sha256(blob).hexdigest()


def safe(text: str, limit: int = 42) -> str:
    # Every disk name is a server ID. These portable labels are only used inside the ZIP.
    value = re.sub(r"[^\w-]+", "_", unicodedata.normalize("NFC", text)).strip("-_")
    return value.encode("utf-8")[:limit].decode("utf-8", "ignore").strip("-_")


def _amount(text: str) -> str:
    value = unicodedata.normalize("NFKC", text).strip().removeprefix("¥").strip()
    if re.fullmatch(r"[0-9]{1,16}(?:\.[0-9]{1,6})?", value):
        return str(Decimal(value).normalize())
    return value


def sources(desk: Workdesk, data: dict, selected: set[str], con=None) -> list[dict]:
    """SKU equality follows the price sheet. Never merge unrelated, unnamed products."""
    frames = {}
    if data.get("source_kind") == "campaign":
        row = desk.get("campaign", data["source_id"], con)
        if not row:
            raise AppError(409, "STALE_APPROVAL", "改图批次不存在，请重新打开选稿")
        frames = {f["id"]: f for f in row["data"]["frames"]}

    _, targets, _ = pricing_rules.book(desk, con)
    rows = []
    folders: dict[tuple, tuple[int, str]] = {}
    prices: dict[int, set[str]] = defaultdict(set)
    for number, c in enumerate(data["candidates"], 1):
        if c["id"] not in selected:
            continue
        frame = frames.get(c["id"])
        if data.get("source_kind") == "campaign" and (not frame or frame["sha256"] != c["sha256"]):
            raise AppError(409, "STALE_APPROVAL", "改图批次与选稿不一致，请重新核对")
        frame = frame or {}
        tints = frame.get("tints") or []
        language = LOCALES.get(frame.get("locale"), "")
        color = tints[-1]["target"]["name"] if tints else ""
        sku = str(c.get("sku_id") or "").strip()
        title = str(c.get("product_name") or "")
        key = ("sku", sku) if sku else ("product", c.get("product_id") or c["id"])
        if key not in folders:
            k = len(folders) + 1
            folders[key] = (k, f"{k:03d}_{safe(sku or title) or '商品'}")
        group, folder = folders[key]
        price = str(c.get("price") or "")
        if price.strip():
            prices[group].add(_amount(price))
        rows.append({
            "candidate_id": c["id"], "source_width": int(c["width"]), "source_height": int(c["height"]),
            "source_sha256": c["sha256"], "original_index": number, "product": group, "folder": folder,
            "title": title, "sku": sku, "price": price, "shot": str(c.get("shot") or ""),
            "language": c.get("_language", language), "color": c.get("_color", color), "relpath": c["relpath"],
            **({"catalog_unit": c["product_id"]} if data.get("source_kind") == "catalog" else {}),
        })
        if c.get("_final_position"):
            rows[-1]["final_position"] = c["_final_position"]
        if sku in targets:
            actual = frame or c.get("_frame")
            rows[-1]["price_check"] = pricing_rules.assess(c, actual, targets).model_dump()
    for item in rows:
        item["different_prices"] = len(prices[item["product"]]) > 1
    return rows


def read_source(desk: Workdesk, entry: dict) -> Image.Image:
    try:
        raw = templates._rel_path(desk, entry["relpath"]).read_bytes()
    except OSError:
        raise AppError(409, "STALE_APPROVAL", "通过稿文件不可用，请回选稿检查原图") from None
    if sha(raw) != entry["source_sha256"]:
        raise AppError(409, "STALE_APPROVAL", "通过稿文件已改变，请重新选稿")
    image = open_product(raw)
    if image.size != (entry["source_width"], entry["source_height"]):
        raise AppError(409, "DIMENSIONS_CHANGED", "源图宽高和选稿记录不符，请重新检查原图")
    return image


@dataclass(frozen=True)
class _Placement:
    fit: Literal["contain", "cover"]
    x: float
    y: float
    scale: float = 1


def _encode(image: Image.Image, settings: DeliverySettings) -> tuple[bytes, int | None]:
    fmt = FORMATS[settings.format]
    if fmt == "PNG":
        stream = io.BytesIO()
        image.save(stream, "PNG", compress_level=6)
        return stream.getvalue(), None
    if fmt == "JPEG":
        image = image.convert("RGB")

    def attempt(quality: int) -> bytes:
        stream = io.BytesIO()
        if fmt == "JPEG":
            image.save(stream, fmt, quality=quality, optimize=True, subsampling=0)
        else:
            image.save(stream, fmt, quality=quality, method=4)
        return stream.getvalue()

    result, quality = attempt(settings.quality), settings.quality
    cap = settings.limit_kb * 1024
    # No silent dimension changes. Keep a usable floor even when the requested limit is impossible.
    if cap and len(result) > cap and quality > 60:
        result, quality = attempt(60), 60
        if len(result) <= cap:
            lo, hi = 61, settings.quality - 1
            while lo <= hi:
                q = (lo + hi) // 2
                test = attempt(q)
                if len(test) <= cap:
                    result, quality, lo = test, q, q + 1
                else:
                    hi = q - 1
    return result, quality


def encode_target(source: Image.Image, target: DeliverySize, settings: DeliverySettings) -> tuple[bytes, int | None]:
    size = (target.width, target.height)
    if source.size == size and settings.transparent:
        image = source
    else:
        image = Image.new("RGBA", size, (0, 0, 0, 0) if settings.transparent else settings.paper)
        paste_cell(image, source, (0, 0, *size), _Placement(settings.fit, settings.x, settings.y))
    raw, quality = _encode(image, settings)
    with Image.open(io.BytesIO(raw)) as decoded:
        decoded.load()
        if decoded.format != FORMATS[settings.format] or decoded.size != size:
            raise AppError(422, "INVALID_OUTPUT", "成片尺寸或格式异常，请更换规格")
    return raw, quality


def proof_item(entry: dict, number: int, target: int, settings: DeliverySettings, source: Image.Image) -> DeliveryItem:
    spec = settings.targets[target]
    raw, quality = encode_target(source, spec, settings)
    flags = []
    ratio_x, ratio_y = spec.width / source.width, spec.height / source.height
    if settings.fit == "cover" and source.width * spec.height != source.height * spec.width:
        flags.append("crop")
    if (max if settings.fit == "cover" else min)(ratio_x, ratio_y) > 1:
        flags.append("upscale")
    if not settings.transparent and source.getextrema()[3][0] < 255:
        flags.append("flatten")
    if not entry["sku"]:
        flags.append("sku")
    if entry["different_prices"]:
        flags.append("price")
    if quality is not None and quality < settings.quality:
        flags.append("quality")
    position = entry.get("final_position")
    role = ("主图" if position == 1 else f"副图{position - 1:02d}") if position else ""
    filename = "_".join(s for s in (
        f"{position or entry['original_index']:03d}", safe(entry["sku"] or entry["title"], 32), role,
        safe(entry["language"], 16), safe(entry["color"], 20), safe(spec.name, 24),
        f"{spec.width}x{spec.height}",
    ) if s) + "." + settings.format
    excess = settings.limit_kb and len(raw) > settings.limit_kb * 1024
    return DeliveryItem(
        **{k: v for k, v in entry.items() if k not in {"relpath", "different_prices", "catalog_unit"}},
        number=number, target=target, width=spec.width, height=spec.height, size=len(raw),
        sha256=sha(raw), quality=quality, filename=filename, warnings=flags,
        error=f"超过 {settings.limit_kb} KB，请放宽上限、缩小尺寸或更换格式" if excess else "",
    )


def encoded_match(image: Image.Image, item: DeliveryItem, settings: DeliverySettings) -> bytes:
    raw, _ = encode_target(image, settings.targets[item.target], settings)
    if sha(raw) != item.sha256 or len(raw) != item.size:
        raise AppError(409, "PROOF_CHANGED", "成片已与核对结果不同，请重新检查")
    return raw


def csv_cell(value: str) -> str:
    clean = "".join(" " if unicodedata.category(c) in {"Cc", "Cf", "Zl", "Zp"} else c for c in value).strip()
    check = unicodedata.normalize("NFKC", clean).lstrip()
    return "'" + clean if check.startswith(("=", "+", "-", "@")) else clean


def manifest(items: list[DeliveryItem], settings: DeliverySettings) -> bytes:
    buf = io.StringIO(newline="")
    writer = csv.writer(buf, quoting=csv.QUOTE_ALL, lineterminator="\r\n")
    pricing = any(i.price_check is not None for i in items)
    headings = ["SKU", "商品", "价格", "语言", "色款", "镜头", "原稿序号", "输出规格", "宽", "高",
                "格式", "文件字节", "编码质量", "文件路径", "核对提醒", "成片SHA256", "原稿SHA256"]
    ordered = any(i.final_position for i in items)
    writer.writerow(headings + (["目标价", "价格核对"] if pricing else []) + (["图片角色", "定稿顺序"] if ordered else []))
    for item in items:
        extra = []
        if pricing:
            check = item.price_check
            status = {"matched": "一致", "change": "与目标价不同，已人工确认", "manual": "已人工核对",
                      "unset": "未设目标价"}
            extra = [check.target, status[check.state]] if check else ["", "未设目标价"]
        if ordered:
            n = item.final_position
            extra.extend(["主图" if n == 1 else "副图", n] if n else ["", ""])
        writer.writerow([csv_cell(str(value)) for value in (
            item.sku, item.title, item.price, item.language, item.color, item.shot, item.original_index,
            settings.targets[item.target].name, item.width, item.height, settings.format.upper(), item.size,
            item.quality or "", f"{item.folder}/{item.filename}", "、".join(WARNINGS[w] for w in item.warnings),
            item.sha256, item.source_sha256, *extra,
        )])
    return buf.getvalue().encode("utf-8-sig")

"""Small read-only table reader. Never evaluate formulas, visit links or extract archives."""

from __future__ import annotations

import csv
import io
import posixpath
import re
import zipfile
from xml.etree import ElementTree as ET

from pydantic import Field

from app.core.errors import AppError
from app.services.workdesk import Strict

MAX_FILE = 2 * 1024 * 1024
MAX_ROWS = 30
MAX_COLS = 40
MAX_CELL = 512
FIELDS = {
    "sku": ("sku", "货号", "商家编码", "商品编码", "商品编号", "产品编号", "款号", "商品货号", "skuid"),
    "name": ("商品名", "品名", "产品名", "名称", "商品名称", "产品名称", "标题", "name", "title"),
    "facts": ("规格", "型号", "产品规格", "商品规格", "规格型号", "容量", "spec", "facts", "specs"),
    "selling": ("卖点", "商品卖点", "核心卖点", "特点", "selling", "benefits"),
    "price": ("售价", "价格", "现价", "单价", "店铺价", "price", "销售价"),
    "front": ("主图", "正面", "正面图", "首图", "front", "图片", "照片"),
    "side": ("侧面", "侧面图", "侧图", "side"),
    "detail": ("细节", "细节图", "特写", "detail"),
    "back": ("背面", "背面图", "back"),
    "pack": ("包装", "包装图", "pack"),
    "context": ("环境", "场景图", "场景", "context"),
}
ROLES = tuple(FIELDS)[5:]


def invalid(message="无法读取表格，请使用 UTF-8 CSV 或普通 XLSX 文件"):
    return AppError(422, "TABLE_INVALID", message)


class Sheet(Strict):
    columns: list[str] = Field(min_length=2, max_length=MAX_COLS)
    rows: list[list[str]] = Field(min_length=1, max_length=MAX_ROWS)
    mapping: dict[str, int]


def xml(book, path):
    raw = book.read(path)
    # Limit input to normal UTF-8 Open XML. No DTD, expansion or unbounded trees.
    text = raw.decode("utf-8-sig")
    if re.search(r"<!\s*(?:DOCTYPE|ENTITY)", text, re.I) or "\x00" in text or text.count("<") > 70000:
        raise invalid()
    return ET.fromstring(text)


def value_text(node):
    return "".join(x.text or "" for x in node.iter() if x.tag.rsplit("}", 1)[-1] == "t")


def cell_value(c, strings, pads):
    if c.find("{*}f") is not None:
        raise invalid("表格含公式，请先复制并粘贴为值，再导入")
    kind = c.get("t", "n")
    val = c.findtext("{*}v", "")
    if kind == "inlineStr":
        return value_text(c)
    if not val:
        return ""
    if kind == "s" and val.isdecimal():
        return strings[int(val)]
    if kind == "str":
        return val
    if kind == "n":
        if not re.fullmatch(r"-?\d+(?:\.\d+)?", val) or len(val.replace(".", "")) > 15:
            raise invalid("长货号或科学计数法可能丢失数字，请将货号存为文本")
        if val.isdecimal():
            return val.zfill(pads.get(c.get("s", "0"), 0))
        return val
    if kind == "b":
        return "是" if val == "1" else "否"
    raise invalid("有单元格需要处理，请改为普通文字或数字")


def excel(stream):
    with zipfile.ZipFile(stream) as book:
        entries = book.infolist()
        if len(entries) > 200 or sum(f.file_size for f in entries) > MAX_FILE * 8:
            raise invalid("工作簿解压后太大，请只保留本批商品")
        paths = set()
        for f in entries:
            path = f.filename
            if (
                path in paths
                or f.file_size > MAX_FILE * 3
                or f.flag_bits & 1
                or path.startswith("/")
                or "\\" in path
                or ".." in path.split("/")
                or "vbaproject" in path.lower()
                or path.lower().endswith(".bin")
                or f.compress_type not in (zipfile.ZIP_DEFLATED, zipfile.ZIP_STORED)
            ):
                raise invalid("请使用无宏、未加密的普通 XLSX")
            paths.add(path)
        if "[Content_Types].xml" not in paths or b"macroEnabled" in book.read("[Content_Types].xml"):
            raise invalid()
        workbook = xml(book, "xl/workbook.xml")
        sheet = next(
            (s for s in workbook.findall("./{*}sheets/{*}sheet") if s.get("state", "visible") == "visible"),
            None,
        )
        if sheet is None:
            raise invalid("请保留一张可见工作表")
        rid = next((v for k, v in sheet.attrib.items() if k.endswith("}id")), "")
        rel = next((r for r in xml(book, "xl/_rels/workbook.xml.rels") if r.get("Id") == rid), None)
        if rel is None or rel.get("TargetMode") == "External":
            raise invalid()
        location = posixpath.normpath(posixpath.join("xl", rel.get("Target", ""))).lstrip("/")
        if not re.fullmatch(r"xl/worksheets/[^/]+\.xml", location):
            raise invalid()
        strings = (
            [value_text(n) for n in xml(book, "xl/sharedStrings.xml")]
            if "xl/sharedStrings.xml" in paths
            else []
        )
        pads = {}
        if "xl/styles.xml" in paths:
            styles = xml(book, "xl/styles.xml")
            custom = {
                f.get("numFmtId"): f.get("formatCode", "") for f in styles.findall("./{*}numFmts/{*}numFmt")
            }
            for i, fmt in enumerate(styles.findall("./{*}cellXfs/{*}xf")):
                mask = custom.get(fmt.get("numFmtId"), "")
                if re.fullmatch("0{2,100}", mask):
                    pads[str(i)] = len(mask)
        for row in xml(book, location).findall("./{*}sheetData/{*}row"):
            cells = []
            for c in row.findall("{*}c"):
                ref = re.fullmatch(r"([A-Z]{1,3})[0-9]{1,7}", c.get("r", ""))
                index = 0
                if not ref:
                    raise invalid()
                for char in ref[1]:
                    index = index * 26 + ord(char) - 64
                val = cell_value(c, strings, pads)
                if not val:
                    continue
                if index <= len(cells) or index > MAX_COLS:
                    raise invalid("请按列顺序填写，最多 40 列")
                cells.extend([""] * (index - len(cells) - 1))
                cells.append(val)
            yield cells


def plain(data):
    text = data.decode("utf-8-sig")
    if "\0" in text:
        raise invalid()
    first = text.split("\n", 1)[0]
    sep = "\t" if "\t" in first and "," not in first else ","
    yield from csv.reader(io.StringIO(text, newline=""), delimiter=sep, strict=True)


def parse(name, data):
    if len(data) > MAX_FILE:
        raise AppError(413, "TABLE_SIZE", "商品表不能超过 2 MB")
    if not re.fullmatch(r"[^/\\\x00-\x1f\x7f]{1,230}\.(csv|xlsx)", name or "", re.I):
        raise AppError(415, "TABLE_TYPE", "只接收 .csv 或 .xlsx 商品表")
    is_csv = name.lower().endswith(".csv")
    if not data or data.startswith(b"PK") == is_csv:
        raise invalid()
    rows = []
    try:
        for values in plain(data) if is_csv else excel(io.BytesIO(data)):
            if not any(v.strip() for v in values):
                continue
            if len(rows) >= MAX_ROWS + 1 or len(values) > MAX_COLS:
                raise invalid("每批最多 30 款、40 列，请拆分后导入")
            if any(len(v) > MAX_CELL or re.search(r"[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]", v) for v in values):
                raise invalid("请精简单元格内容，每格最多 512 个字")
            if rows and len(values) > len(rows[0]):
                raise invalid("有数据超出了表头列数，请检查分隔符")
            rows.append([v.strip() for v in values])
    except AppError:
        raise
    except Exception:
        raise invalid() from None
    if len(rows) < 2 or len(rows[0]) < 2:
        raise invalid("至少要有货号、商品名两列表头和一行商品")
    columns = rows.pop(0)
    mapping = {}
    for field, names in FIELDS.items():
        matches = [i for i, h in enumerate(columns) if re.sub(r"[\s_-]", "", h.casefold()) in names]
        if len(matches) == 1:
            mapping[field] = matches[0]
    return Sheet(columns=columns, rows=[r + [""] * (len(columns) - len(r)) for r in rows], mapping=mapping)

"""Pure edit planning on immutable frame recipes; no files or records written here."""
from __future__ import annotations

import csv
import io
import re
import unicodedata
from dataclasses import dataclass
from decimal import Decimal, ROUND_HALF_UP

from pydantic import ValidationError

from app.core.errors import AppError
from app.core.timeutil import new_id
from app.services.campaign_types import (
    MAX_FRAMES, LOCALES, Change, Frame, FrameInfo, Impact, Localize, Promotion, Restore,
    RemovePatch, Retouch, Tint, Variant,
)
from app.services.template_render import resolve_text

ROLES = {"title": "product_name", "selling": "selling_point", "price": "price"}
NAMES = {"title": "标题", "selling": "卖点", "price": "价格"}


def invalid(message: str, code: str = "INVALID_EDIT"):
    raise AppError(422, code, message)


def _norm(value: str) -> str:
    return unicodedata.normalize("NFKC", value.strip())


def _amount(value: str, label: str = "价格") -> tuple[str, Decimal]:
    value = _norm(value)
    m = re.fullmatch(r"([¥$€£₩]?)[ \t]*(\d{1,9}(?:\.\d{1,2})?)", value)
    if not m:
        invalid(f"{label}应为非负金额，最多两位小数。区间价请先改为单价", "PRICE_FORMAT")
    return m[1], Decimal(m[2])


def _money(symbol: str, amount: Decimal) -> str:
    return symbol + format(amount.quantize(Decimal(".01"), rounding=ROUND_HALF_UP), "f").rstrip("0").rstrip(".")


def _parse_sheet(sheet: str) -> dict[str, str]:
    if "\x00" in sheet:
        invalid("价格表只支持 UTF-8 文本", "BAD_SHEET")
    reader = csv.reader(io.StringIO(sheet.lstrip("\ufeff")), strict=True)
    fields = {"sku": "sku", "sku_id": "sku", "商品编码": "sku", "商品编号": "sku",
              "price": "price", "价格": "price", "目标价": "price", "活动价": "price", "新价格": "price"}
    result = {}
    try:
        head = [fields.get(c.strip().lower()) for c in next(reader, [])]
        if len(head) != 2 or set(head) != {"sku", "price"}:
            invalid("CSV 表头需为 SKU,价格 两列", "BAD_SHEET")
        for i, row in enumerate(reader, start=2):
            if not row or all(not c.strip() for c in row):
                continue
            if len(row) != 2 or len(result) >= MAX_FRAMES:
                invalid(f"第 {i} 行列数错误或超过 {MAX_FRAMES} 个 SKU", "BAD_SHEET")
            sku, raw = row[head.index("sku")].strip(), row[head.index("price")].strip()
            if (not sku or len(sku) > 100 or re.search(r"[\x00-\x1f\x7f-\x9f]", row[head.index("sku")])
                    or _norm(sku).startswith(("=", "+", "-", "@"))):
                invalid(f"第 {i} 行 SKU 为空或格式不正确", "BAD_SKU")
            if sku in result:
                invalid(f"第 {i} 行 SKU 重复，请每件商品只保留一行", "DUPLICATE_SKU")
            _amount(raw, f"第 {i} 行价格")
            result[sku] = raw
    except csv.Error:
        invalid("价格表引号或换行不正确，请按示例重新导出 CSV", "BAD_SHEET")
    if not result:
        invalid("价格表内没有商品行", "BAD_SHEET")
    return result


def visible(frame: Frame, *, translate: bool = False) -> list[str]:
    strings: list[str] = []
    if frame.board:
        for item in frame.board.items:
            if item.hidden or (translate and item.role in ("price", "brand")):
                continue
            strings.append(resolve_text(item, frame.fields, frame.brand))
    strings.extend(p.text for p in frame.patches if not translate or p.role != "price")
    if frame.stamp:
        strings.extend([frame.stamp.caption, frame.stamp.date])
    return list(dict.fromkeys(v for v in strings if v.strip() and
                              (not translate or any(c.isalpha() for c in v))))


def _bindings(frame: Frame) -> dict[str, str]:
    values: dict[str, str] = {}
    if frame.board:
        for item in frame.board.items:
            if not item.hidden and item.role in ROLES:
                values[item.role] = frame.fields.get(ROLES[item.role], "")
    for patch in frame.patches:
        if patch.role in ROLES:
            values[patch.role] = patch.text
    return values


def summary(frame: Frame) -> FrameInfo:
    return FrameInfo(
        id=frame.id, name=frame.name, sku=frame.sku, channel=frame.channel, label=frame.label,
        width=frame.width, height=frame.height, sha256=frame.sha256,
        fields=_bindings(frame), texts=visible(frame, translate=True), editable=bool(frame.board),
        patches=frame.patches, stamp=frame.stamp, locale=frame.locale,
        color=frame.tints[-1].target if frame.tints else None,
    )


def _write_role(frame: Frame, role: str, value: str) -> None:
    if role == "price" and len(value) > 80 or role == "title" and len(value) > 160 or len(value) > 300:
        invalid(f"{frame.name} 的{NAMES[role]}过长")
    if frame.board and any(it.role == role and not it.hidden for it in frame.board.items):
        frame.fields[ROLES[role]] = value
    for p in frame.patches:
        if p.role == role:
            p.text = value
    if role == "title" and frame.board and value.strip():
        frame.name = value.strip()


def _rewrite(frame: Frame, fn) -> None:
    for role, value in _bindings(frame).items():
        if role != "price" and fn(value) != value:
            _write_role(frame, role, fn(value))
    if frame.board:
        for it in frame.board.items:
            if not it.hidden and it.role == "custom":
                it.sample_text = fn(it.sample_text)
    for patch in frame.patches:
        if patch.role == "custom":
            patch.text = fn(patch.text)
    if frame.stamp:
        frame.stamp.caption = fn(frame.stamp.caption)
        frame.stamp.date = fn(frame.stamp.date)


def _price(req: Promotion, frame: Frame, previous: str, prices: dict[str, str]) -> str:
    prefix = _norm(previous)[:1]
    currency = prefix if prefix in ("¥", "$", "€", "£", "₩") else ""
    if req.price_mode == "discount":
        currency, base = _amount(previous, f"{frame.sku or frame.name} 的价格")
        return _money(currency, base * Decimal(_norm(req.value).removesuffix("折")) / 10)
    amount = prices[frame.sku.strip()] if prices else req.value
    new_currency, price = _amount(amount)
    return _money(new_currency or currency, price)


def _promote(req: Promotion, frame: Frame, prices: dict[str, str]) -> tuple[list[str], list[str]]:
    bindings = _bindings(frame)
    changes, skipped = [], []
    if req.price_mode != "keep":
        if "price" not in bindings:
            skipped.append("没有价格层")
        else:
            new = _price(req, frame, bindings["price"], prices)
            if new != bindings["price"]:
                changes.append(f"价格 {bindings['price'] or '空'} → {new}")
                _write_role(frame, "price", new)
    for role, value in (("title", req.title), ("selling", req.selling)):
        if value is None:
            continue
        if role not in bindings:
            skipped.append("没有" + NAMES[role] + "层")
        elif bindings[role] != value:
            _write_role(frame, role, value)
            changes.append(NAMES[role] + " → " + (value or "留空"))
    if req.find:
        if any(req.find in t for t in visible(frame)):
            before = visible(frame)
            _rewrite(frame, lambda s: s.replace(req.find, req.replace))
            if visible(frame) != before:
                changes.append(f"{req.find} → {req.replace or '清空'}")
            else:
                skipped.append("价格或品牌层不参与替换")
        else:
            skipped.append("未找到文字")
    if req.stamp is not None and req.stamp != frame.stamp:
        frame.stamp = req.stamp.model_copy(deep=True)
        changes.append("贴纸 · " + req.stamp.caption)
    if req.remove_stamp and frame.stamp:
        frame.stamp = None
        changes.append("移除贴纸")
    return changes, skipped


def _value_tokens(s: str) -> list[str]:
    # Keep values intact even if the source repeats one of them in different fields.
    return re.findall(r"[¥$€£₩]|[0-9]+(?:\.[0-9]+)?|[%‰]", _norm(s))


def _model_numbers(s: str) -> list[str]:
    matches = re.findall(r"(?i)(?<![A-Za-z0-9])(?=[A-Za-z0-9-]*[0-9])(?=[A-Za-z0-9-]*[A-Za-z])"
                      r"[A-Za-z0-9]+(?:-[A-Za-z0-9]+)*(?![A-Za-z0-9])",
                      _norm(s).lower())
    # Unit tokens are validated separately. "50ml", "50 ml" and "50 毫升" are equivalent.
    return [token for token in matches if not (re.fullmatch(r"[0-9]+[a-z]+", token) and _units(token))]


def _units(text: str) -> list[str]:
    units = {"毫升": "ml", "升": "l", "毫克": "mg", "千克": "kg", "公斤": "kg", "克": "g",
             "厘米": "cm", "毫米": "mm", "米": "m", "瓦": "w", "毫安时": "mah"}
    matches = re.findall(
        r"\d+(?:\.\d+)?\s*(毫升|升|毫克|千克|公斤|克|厘米|毫米|米|瓦|毫安时|"
        r"(?:ml|l|kg|mg|cm|mm|mah|gb|tb|oz|g|m|w|°c)(?![a-z]))", _norm(text).lower())
    return [units.get(m, m) for m in matches]


def check_pair(original: str, text: str) -> None:
    if _value_tokens(original) != _value_tokens(text):
        invalid("译文中的数字、百分号或货币符号发生变化，请核对后再应用", "VALUE_CHANGED")
    if _units(original) != _units(text) or _model_numbers(original) != _model_numbers(text):
        invalid("译文缺少原来的商品型号或规格，请保留原样", "VALUE_CHANGED")


def _translations(change: Localize, selected: list[Frame]) -> dict[str, str]:
    available = {s for f in selected for s in visible(f, translate=True)}
    available.update(p.text for p in change.overlays)
    pairs = change.pairs
    mapping = {}
    for pair in pairs:
        if pair.original not in available or pair.original in mapping:
            invalid("原文已改变或重复，请重新提取当前成片文字", "STALE_TEXT")
        check_pair(pair.original, pair.text)
        mapping[pair.original] = pair.text
    return mapping


@dataclass
class Plan:
    frames: list[Frame]
    # All affected source/target pairs in presentation order, including new variants.
    pairs: list[tuple[str, Frame]]
    impact: list[Impact]
    skipped: list[str]
    title: str
    price_sources: dict[str, Frame] | None = None


def _validated(frame: Frame) -> Frame:
    try:
        return Frame.model_validate(frame.model_dump())
    except ValidationError:
        invalid("更改后的文案过长或贴纸内容为空，请检查日期、文案和字数")


def _prepare_price(req: Promotion, selected: list[Frame]) -> dict[str, str]:
    if req.price_mode == "discount":
        number = _norm(req.value).removesuffix("折")
        if not re.fullmatch(r"\d{1,2}(?:\.\d{1,2})?", number) or not 0 <= Decimal(number) <= 10:
            invalid("折扣应在 0 到 10 折之间，例如 8.5", "DISCOUNT")
    elif req.price_mode == "set":
        _amount(req.value)
    elif req.price_mode == "csv":
        sheet = _parse_sheet(req.sheet)
        matches = set()
        origins: dict[str, set[str]] = {}
        for f in selected:
            sku = f.sku.strip()
            if not sku or sku not in sheet:
                invalid(f"请在价格表补全 {sku or f.name} 的 SKU 和价格", "MISSING_SKU")
            matches.add(sku)
            origins.setdefault(sku, set()).add(f.source_id)
            if len(origins[sku]) > 1:
                invalid(f"所选商品中 SKU {sku} 不唯一，请分批改价", "AMBIGUOUS_SKU")
        if set(sheet) != matches:
            invalid("表里还有未选中的 SKU，请核对选中范围或移除多余行", "UNKNOWN_SKU")
        return sheet
    return {}


def _display_name(frame: Frame) -> str:
    parts = (frame.sku, frame.name, frame.tints[-1].target.name if frame.tints else "",
             LOCALES.get(frame.locale, ""), frame.channel)
    return " · ".join(p for p in parts if p)


def plan_edit(frames: list[Frame], change: Change, restore: list[Frame] | None = None) -> Plan:
    index = {f.id: f for f in frames}
    if isinstance(change, Restore):
        if not restore:
            invalid("要恢复的版本不存在")
        # A change to an editable field can leave the pixels identical (e.g. an OCR role).
        pairs = [(f.id, f) for f in restore if f.id not in index or
                 f.model_dump(exclude={"relpath"}) != index[f.id].model_dump(exclude={"relpath"})]
        ids = {f.id for f in restore}
        impact = [Impact(id=i, name=_display_name(f), changes=["恢复历史图"]) for i, f in pairs]
        impact.extend(Impact(id=f.id, name=_display_name(f), changes=["仅留在历史中"]) for f in frames if f.id not in ids)
        if not impact:
            invalid("当前内容与选择的历史版本相同")
        return Plan(restore, pairs, impact, [], "恢复历史版本")
    ids = set(change.ids if isinstance(change, (Promotion, Localize)) else [change.frame_id])
    if ids - set(index):
        invalid("有成片未找到，请重新选择", "FRAME_MISSING")
    selected = [f for f in frames if f.id in ids]
    prices = _prepare_price(change, selected) if isinstance(change, Promotion) else {}
    translations = _translations(change, selected) if isinstance(change, Localize) else {}
    result = Plan([], [], [], [], "")
    if isinstance(change, Promotion):
        result.title = "批量改图" if len(selected) > 1 else "单张调整"
    elif isinstance(change, (Retouch, RemovePatch)):
        result.title = "图内改字" if isinstance(change, Retouch) else "移除改字区域"
    elif isinstance(change, Variant):
        result.title = f"新增 {len(change.colors)} 个色款"
    else:
        result.title = LOCALES[change.locale] + "排版"
    for old in frames:
        if old.id not in ids:
            result.frames.append(old)
            continue
        frame = old.model_copy(deep=True)
        changes: list[str] = []
        name = _display_name(old)
        if isinstance(change, Variant):
            if len(old.tints) >= 8:
                invalid("此图已连续调色八次，请回到原款生成新配色")
            result.frames.append(old)
            for swatch in change.colors:
                if swatch.color.lower() == change.origin.lower():
                    invalid("目标色与取样色相同，请选择其他颜色")
                f = old.model_copy(deep=True)
                f.id = new_id()
                f.tints.append(Tint(box=change.box, protect=change.protect, origin=change.origin,
                                    tolerance=change.tolerance, strength=change.strength, target=swatch))
                result.pairs.append((old.id, f))
                result.frames.append(f)
                changes.append(swatch.name)
        elif isinstance(change, RemovePatch):
            if change.index >= len(frame.patches):
                invalid("改字区域已变化，请重新选择")
            frame.patches.pop(change.index)
            changes.append("移除改字区域")
        elif isinstance(change, Retouch):
            role = change.patch.role
            if role != "custom" and (
                    (frame.board and any(not it.hidden and it.role == role for it in frame.board.items))
                    or any(i != change.index and p.role == role for i, p in enumerate(frame.patches))):
                invalid(f"此图已绑定{NAMES[role]}，可从营销工具修改，或将新区域设为普通文字")
            if change.index is None:
                if len(frame.patches) >= 40:
                    invalid("每张图最多保留 40 个改字区域")
                frame.patches.append(change.patch)
            else:
                if change.index >= len(frame.patches):
                    invalid("改字区域已变化，请重新选择")
                frame.patches[change.index] = change.patch
            changes.append("框选改字 · " + (change.patch.text or "擦除"))
        elif isinstance(change, Localize):
            extra = [p.model_copy(update={"text": translations[p.text]}) for p in change.overlays
                     if translations.get(p.text, p.text) != p.text]
            if len(frame.patches) + len(extra) > 40:
                invalid("每张图最多可保留 40 个改字区域")
            if extra or any(s in translations and translations[s] != s for s in visible(old, translate=True)):
                _rewrite(frame, lambda s: translations.get(s, s))
                frame.patches.extend(extra)
                frame.locale = change.locale
                if change.duplicate:
                    frame.id = new_id()
                    result.frames.append(old)
                changes.append(result.title)
            else:
                result.skipped.append(name + " · 无待替换原文")
        else:
            changes, warnings = _promote(change, frame, prices)
            if warnings:
                result.skipped.append(name + " · " + "、".join(warnings))
        if not isinstance(change, Variant):
            if changes and frame != old:
                frame = _validated(frame)
                result.pairs.append((old.id, frame))
            result.frames.append(frame)
        if changes and (isinstance(change, Variant) or frame != old):
            result.impact.append(Impact(id=old.id, name=name, changes=changes))
    if len(result.frames) > MAX_FRAMES:
        invalid(f"本批上限为 {MAX_FRAMES} 张，请缩小范围后再试", "FRAME_LIMIT")
    if not result.pairs:
        invalid((result.skipped[0] + "。请先框选改字，或调整范围") if result.skipped
                else "没有实际变化，请调整参数", "NO_CHANGE")
    return result

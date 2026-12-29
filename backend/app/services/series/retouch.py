"""Narrow, deterministic edits of one review target. Persist a new candidate before approval."""

from __future__ import annotations

import re

from app.core.errors import AppError
from app.services import detail_pages as pages
from app.services import pricing_rules
from app.services.launch import board
from app.services.launch.types import Art
from app.services.workdesk import Source

from . import production, studio
from .schema import Cut, Style

# 与 studio.compose 的文字块几何保持一致：左/右对齐块宽 36.8%，居中 85%。
_TEXT_BASE = {"left": 0.069, "right": 0.563, "center": 0.075}
_TEXT_WIDTH = {"left": 0.368, "right": 0.368, "center": 0.85}
_TEXT_MOVE_STEP = 0.03
_TEXT_SAFE_MARGIN = 0.03


def invalid(text="这项修改没有改变成片，请检查选中图位和参数"):
    return AppError(422, "SERIES_EDIT", text)


def _move_heading_x(style, delta):
    base = _TEXT_BASE[style.align]
    width = _TEXT_WIDTH[style.align]
    low = round(max(-0.42, _TEXT_SAFE_MARGIN - base), 9)
    high = round(min(0.42, 1 - _TEXT_SAFE_MARGIN - width - base), 9)
    current = style.text_x
    target = current + delta
    if delta < 0:
        # 已越过左安全线的旧稿继续左移时保持原值，不能被夹回而反向移动。
        return min(current, max(low, target))
    if delta > 0:
        # 同理，已越过右安全线的旧稿继续右移时不反向移动，向内移动只走一个步幅。
        return max(current, min(high, target))
    return current


def direction(text, style):
    updates = {}
    for part in re.split(r"[，。；,;！!\n]", text):
        # A location in a comment (e.g. 左侧枝影) is not a request to move the title.
        if re.search(
            r"保留|别动|别改|不要改|不动|不改|别换|不要换|不换|保持|不变|不需要|无需|不要移动|不要放大|不要缩小",
            part,
        ):
            continue
        updates.update(_clause(part.strip(), style))
    if not updates:
        raise invalid("未找到明确的修改项。可调整参数，或试试「减淡阴影」「标题往左移」「换暖白背景」")
    return Style.model_validate({**style.model_dump(), **updates})


def _clause(text, style):
    updates = {}
    dim = bool(re.search("浅|轻|减|淡|弱|低|小", text))
    if ("阴影" in text or "投影" in text) and re.search(
        "浅|轻|减|淡|弱|低|小|浓|重|加|深|强|提高|去掉|不要|移除|关闭|取消", text
    ):
        updates["shadow"] = (
            0
            if re.search("去掉|不要|移除|关闭|取消", text)
            else studio.clamp(style.shadow + (-0.2 if dim else 0.2))
        )
    if re.search("放大|缩小|大一点|小一点", text) and "影" not in text:
        updates["scale"] = studio.clamp(style.scale + (-0.08 if dim else 0.08), 0.22, 1.2)
    heading = bool(re.search("标题|文字|字往|文案", text))
    for axis, a, b in [("x", "左", "右"), ("y", "上", "下")]:
        match = re.search(
            r"(?:向|往|朝|靠|移到|移动到|偏)?(["
            + a
            + b
            + r"])(?:移动|挪|移|一点)|(?:靠|移到|移至)(["
            + a
            + b
            + r"])(?:边|侧|方)?",
            text,
        )
        if match:
            key = "text_" + axis if heading else axis
            rightward = (match[1] or match[2]) == b
            if heading and axis == "x":
                updates[key] = _move_heading_x(
                    style,
                    _TEXT_MOVE_STEP if rightward else -_TEXT_MOVE_STEP,
                )
            else:
                delta = 0.07 if rightward else -0.07
                lo, hi = (-0.42, 0.42) if heading else (0.12, 0.88)
                updates[key] = studio.clamp(getattr(style, key) + delta, lo, hi)
    if re.search("去掉标题|不要标题|隐藏标题", text):
        updates["headline"] = False
    if re.search("去掉价格|不要价格|隐藏价格", text):
        updates["show_price"] = False
    if "石台" in text:
        updates.update(paper="#F7E9D8", set="stone")
    elif "银白" in text:
        updates.update(paper="#EFEBF8", set="pearl")
    elif "绯红" in text:
        updates.update(paper="#741526", set="rouge")
    elif "暖白" in text or "米白" in text:
        updates.update(paper="#F8F0E4", accent="#D7B691", set="stage")
    elif "白底" in text or "纯白" in text:
        updates.update(paper="#FFFFFF", set="plain")
    elif "冰川" in text:
        updates.update(paper="#CFE4FA", set="ice")
    elif "蓝色" in text:
        updates.update(paper="#ECF6FD", accent="#99BFDD", set="soft")
    return updates


def restore(ed, assets, src, key):
    if key == "@copy":
        ed.listing = src.edition.listing
    elif key.startswith("@"):
        if not src.edition.page or not ed.page:
            raise board.stale()
        prev = next((b for b in src.edition.page.blocks if "@" + b.kind == key), None)
        if not prev:
            raise board.stale()
        before = next((b.photo for b in ed.page.blocks if b.id == prev.id), None)
        ed.page.blocks = [prev if b.id == prev.id else b for b in ed.page.blocks]
        if before and not any(b.photo == before for b in ed.page.blocks):
            ed.page.photos = [p for p in ed.page.photos if p.key != before]
        if prev.photo and prev.photo not in {s.key for s in ed.page.photos}:
            ed.page.photos.append(next(p for p in src.edition.page.photos if p.key == prev.photo))
        if prev.price and src.edition.page.price != ed.page.price:
            if any(b.price and b.id != prev.id for b in ed.page.blocks):
                raise invalid("详情价格由多段共用，请从方案核价后修改")
            ed.page.price = src.edition.page.price
    else:
        if key not in src.edition.images:
            raise board.stale()
        ed.images[key] = src.edition.images[key]
    if key in src.assets:
        assets[key] = src.assets[key]
    else:
        assets.pop(key, None)


def fields_for(item, asset, req):
    fields = production.info(item)
    if asset:
        fields.update(asset.fields)
    if req.heading is not None:
        fields["title"] = req.heading.strip()
    if req.subtitle is not None:
        fields["selling"] = req.subtitle.strip()
    if req.price is not None:
        fields["price"] = pricing_rules.normalize(req.price) if req.price.strip() else ""
    return fields


def photo(desk, plan, item, ed, assets, req, base):
    key = req.key
    asset = assets.get(key)
    cut = req.cut or (asset.cut if asset else Cut())
    fallback = production.style_for(base, plan, key, [key])
    style = req.style or (asset.style if asset else fallback)
    if req.instruction.strip():
        style = direction(req.instruction, style)
    if cut.source and asset and cut.source == asset.source:
        src = asset.source
    else:
        kind = next((s.kind for s in plan.scheme.slots if s.key == key), "hero")
        src = studio.photo(item, cut, kind).key
    cut = cut.model_copy(update={"source": src})
    fields = fields_for(item, asset, req)
    for on, k, name in [
        (style.headline, "title", "标题"),
        (style.show_price, "price", "售价"),
        (style.show_selling, "selling", "卖点"),
    ]:
        if on and not fields[k]:
            raise invalid(f"请填写{name}或关闭对应文字层")
    media, meta = production.make_asset(desk, item, plan, cut, style, fields)
    ed.images[key] = Art(media=media)
    assets[key] = meta


def copy(ed, req):
    if not ed.listing or req.style or req.cut or req.instruction:
        raise invalid("请直接编辑文案")
    if req.heading is not None:
        ed.listing.title = req.heading.strip()
    if req.subtitle is not None:
        ed.listing.description = req.subtitle.strip()
    if req.points is not None:
        ed.listing.points = req.points
    if req.keywords is not None:
        ed.listing.keywords = req.keywords


def block(desk, plan, item, ed, assets, req, base):
    b = next((b for b in ed.page.visible() if "@" + b.kind == req.key), None) if ed.page else None
    if not b:
        raise board.stale()
    if req.heading is not None:
        b.title = req.heading.strip()
    if req.subtitle is not None:
        b.body = req.subtitle.strip()
    if req.price is not None:
        price = pricing_rules.normalize(req.price) if req.price.strip() else ""
        if price and ed.page.price != price and any(t.price and b.id != t.id for t in ed.page.blocks):
            raise invalid("多段共用详情价格，请回到方案联动改价")
        b.price = bool(price)
        if price:
            ed.page.price = price
    if req.cut or req.style or req.instruction:
        old = assets.get(req.key)
        if req.style:
            b.layout = req.style.arrangement
        if b.layout == "type":
            if req.instruction or req.cut:
                raise invalid("纯文字段落请直接改字或切换为图文")
            # The original photograph stays attached but hidden, as in the page editor.
            return
        cut = req.cut or (old.cut if old else Cut())
        if not cut.source or not old or cut.source != old.source:
            cut = cut.model_copy(update={"source": studio.photo(item, cut, b.kind).key})
        style = req.style or (old.style if old else production.style_for(base, plan, req.key, [req.key]))
        if req.instruction:
            style = direction(req.instruction, style)
        style = style.model_copy(update={"headline": False, "show_selling": False, "show_price": False})
        media, record = production.make_asset(desk, item, plan, cut, style, {}, (1080, 1080))
        before = b.photo
        b.photo = media
        if before and before not in {v.photo for v in ed.page.blocks}:
            ed.page.photos = [p for p in ed.page.photos if p.key != before]
        if media not in {p.key for p in ed.page.photos}:
            ed.page.photos.append(Source(key=media, name=pages.NAMES[b.kind]))
        assets[req.key] = record


def apply(desk, plan, item, take, req, base, prior=None):
    key = req.key
    if not any(f.key == key and f.editable for f in take.frames):
        raise invalid("请到方案的原编辑位置核对这张成片")
    ed = take.edition.model_copy(deep=True)
    assets = dict(take.assets)
    if prior:
        restore(ed, assets, prior, key)
    elif key == "@copy":
        copy(ed, req)
    elif key.startswith("@"):
        block(desk, plan, item, ed, assets, req, base)
    else:
        photo(desk, plan, item, ed, assets, req, base)
    production.check(desk, plan, item, ed)
    if ed == take.edition:
        raise invalid()
    return ed, assets, [key]

"""Review the pixels the existing store packer emits, including channel crop and encoding."""

from __future__ import annotations

import hashlib
import re
from collections import defaultdict

from app.services import campaign_ocr, delivery_layout
from app.services import detail_pages as pages
from app.services.launch import art, board, packages
from app.services.studio import open_product

from . import studio
from .schema import Frame, Rendered, Warning

SPEC = re.compile(
    r"(?<![\d.])(\d+(?:\.\d+)?)\s*(m[lL]|k[gG]|m[gG]|c[mM]|mm|mAh|GB|TB|[gGlL])(?![a-z])", re.I
)


def text_issues(text, price, facts, ocr=False, box=None):
    result = []
    if packages._text_notes(text, price):
        result.append(
            Warning(
                level="manual" if ocr else "attention",
                message="识别到疑似旧价" if ocr else "文字中的价格与方案价不一致，请核对",
                box=box,
            )
        )
    units = defaultdict(set)
    for amount, suffix in SPEC.findall(facts):
        units[suffix.lower()].add(float(amount))
    for amount, suffix in SPEC.findall(text):
        if units[suffix.lower()] and float(amount) not in units[suffix.lower()]:
            result.append(
                Warning(
                    level="manual" if ocr else "attention",
                    message=f"请核对规格 {amount}{suffix}，与档案数值不同",
                    box=box,
                )
            )
    return result


def transform(box, src, target, config):
    """Map recorded source bounds using the same placement as toolbox.paste_cell."""
    sw, sh = src
    w, h = target
    ratio = (max if config.fit == "cover" else min)(w / sw, h / sh)
    fw, fh = max(1, round(sw * ratio)), max(1, round(sh * ratio))
    x = round((w - fw) * config.x) + box.x * fw
    y = round((h - fh) * config.y) + box.y * fh
    right = x + box.w * fw
    bottom = y + box.h * fh
    overflow = x < -0.51 or y < -0.51 or right > w + 0.51 or bottom > h + 0.51
    if right <= 0 or bottom <= 0 or x >= w or y >= h:
        return True, None
    return overflow, studio.rect((max(0, x), max(0, y), min(w, right), min(h, bottom)), target)


def photo_checks(asset, src, target, config, values, flags):
    if not asset:
        if config.fit == "cover" and src[0] * target[1] != src[1] * target[0]:
            flags.append(Warning(level="attention", message="此尺寸存在裁切，请核对画面边缘"))
        flags.append(Warning(level="manual", message="平面图没有分层记录，请看图核对标签、文字与价格"))
        return
    for note in asset.warnings:
        flags.append(
            note.model_copy(update={"box": transform(note.box, src, target, config)[1]})
            if note.box
            else note
        )
    for key, box in {"subject": asset.subject, **asset.captions}.items():
        cut, loc = transform(box, src, target, config)
        if cut:
            flags.append(
                Warning(
                    level="error",
                    message=("主体" if key == "subject" else "文字") + "被当前输出尺寸裁切",
                    box=loc,
                )
            )
        if key == "price":
            if not packages._match_price(asset.fields["price"], values["price"]):
                expected = f"方案价 {values['price']}" if values["price"] else "本方案尚未定价"
                flags.append(
                    Warning(
                        level="error",
                        message=f"成片标价 {asset.fields['price']}，{expected}，请核对",
                        box=loc,
                    )
                )
        elif key in asset.fields:
            flags.extend(text_issues(asset.fields[key], values["price"], values["facts"], box=loc))


def checksum(raw):
    return hashlib.sha256(raw).hexdigest()


def photo_bytes(desk, unit, ed, k):
    picture = ed.images[k]
    with desk.session() as con:
        con.execute("BEGIN")
        resolved = art.resolve(desk, con, unit, picture, force=True)
        fields = art.active(picture, resolved)
        if picture.mark:
            fields = {**fields, picture.mark.role: picture.mark.text}
    return art.render(desk, picture, resolved), fields


def output(desk, plan, unit, ed, key, fmt):
    if key == "@copy":
        return packages._copy(ed)
    if key.startswith("@"):
        block = next((b for b in ed.page.visible() if "@" + b.kind == key and b.id == fmt), None)
        if not block:
            raise board.missing()
        with pages.draw(desk, ed.page, block) as picture:
            return pages.encode(picture.convert("RGB"), "png")
    target = next((t for t in plan.scheme.sizes.targets if fmt == f"{t.width}x{t.height}"), None)
    if not target or key not in ed.images:
        raise board.missing()
    picture, _ = photo_bytes(desk, unit, ed, key)
    with picture:
        return delivery_layout.encode_target(picture, target, plan.scheme.sizes)[0]


def preview(desk, plan, unit, take, selected, ocr=False):
    raw = output(desk, plan, unit, take.edition, selected.key, selected.format)
    if selected.digest != checksum(raw):
        raise board.stale()
    flags = selected.flags.copy()
    if selected.key == "@copy":
        return Rendered(words=raw.decode("utf-8-sig"), flags=flags, digest=selected.digest)
    img = open_product(raw)
    if ocr:
        with desk.session() as con:
            item = board.View(desk, con, plan.id).one(unit)
        seen = campaign_ocr.recognize(img)
        if not seen.lines:
            flags.append(Warning(level="manual", message="未识别到可靠文字，请放大确认"))
        for position, detected in enumerate(seen.lines, 1):
            flags.extend(
                text_issues(detected.text, take.edition.price, item.profile.card.facts, True, detected.box)
            )
            if detected.confidence < 0.6:
                # Give each location a recognizable cue without duplicating OCR documents.
                words = " ".join(detected.text.split())
                excerpt = words[:14] + ("…" if len(words) > 14 else "")
                flags.append(
                    Warning(
                        level="manual",
                        message=f"第 {position} 处「{excerpt}」识别不确定，请对照原图",
                        box=detected.box,
                    )
                )
    return Rendered(preview=art.preview(img), flags=flags, digest=selected.digest)


def image_frame(desk, key, label, fmt, raw, flags, editable=True):
    with open_product(raw) as image:
        return Frame(
            key=key,
            label=label,
            format=fmt,
            digest=checksum(raw),
            width=image.width,
            height=image.height,
            flags=flags,
            thumb=studio.save_image(desk, image, True),
            editable=editable,
        )


def frames(desk, plan, item, ed, assets):
    result = []
    settings = plan.scheme.sizes
    facts = item.profile.card.facts
    prior = []
    for slot in plan.scheme.slots:
        k = slot.key
        if k not in ed.images:
            continue
        asset = assets.get(k)
        photo, fields = photo_bytes(desk, item.row.unit, ed, k)
        with photo:
            similar = packages._similar(prior, photo, slot.label)
            for target in settings.targets:
                raw = delivery_layout.encode_target(photo, target, settings)[0]
                flags = [Warning(level="attention", message=s) for s in similar]
                if settings.limit_kb and len(raw) > settings.limit_kb * 1024:
                    flags.append(Warning(level="error", message="成片超过本方案文件体积限制"))
                if item.row.target and not packages._match_price(item.row.target, ed.price):
                    flags.append(Warning(level="attention", message="本方案与核价目标不同，请确认活动价"))
                if fields.get("price") and not packages._match_price(fields["price"], ed.price):
                    flags.append(Warning(level="error", message="图片上的可编辑标价与本方案不同"))
                flags.extend(text_issues("\n".join(fields.values()), ed.price, facts))
                photo_checks(
                    asset,
                    photo.size,
                    (target.width, target.height),
                    settings,
                    {"price": ed.price, "facts": facts},
                    flags,
                )
                fmt = f"{target.width}x{target.height}"
                result.append(
                    image_frame(
                        desk, k, slot.label, fmt, raw, flags, bool(asset or item.profile.card.photos)
                    )
                )
    if ed.page and plan.scheme.sections:
        blocks = ed.page.visible()
        for b in blocks:
            k = "@" + b.kind
            raw = output(desk, plan, item.row.unit, ed, k, b.id)
            flags = []
            if b.layout != "photo":
                flags = text_issues("\n".join((b.tag, b.title, b.body)), ed.price, facts)
                if b.price and not packages._match_price(ed.page.price, ed.price):
                    flags.append(Warning(level="error", message="详情价格与方案不同，请核对"))
            if b.layout != "type" and (b.fit == "fill" or b.zoom > 100):
                flags.append(Warning(level="attention", message="详情配图有裁切，请核对"))
            if b.layout != "type" and k in assets:
                # The crop coordinates refer to the embedded photograph, not the page.
                # An uncertain region must not be drawn at a misleading page location.
                for warning in assets[k].warnings:
                    flags.append(
                        warning.model_copy(update={"box": None, "message": "详情配图 · " + warning.message})
                    )
            if b.layout != "type" and k not in assets:
                flags.append(Warning(level="manual", message="请放大核对详情原图中的文字和规格"))
            result.append(
                image_frame(
                    desk,
                    k,
                    "详情 · " + pages.NAMES[b.kind],
                    b.id,
                    raw,
                    flags,
                    sum(other.kind == b.kind for other in blocks) == 1,
                )
            )
    if ed.listing and plan.scheme.copy_required:
        raw = packages._copy(ed)
        words = raw.decode("utf-8-sig")
        result.append(
            Frame(
                key="@copy",
                format="txt",
                width=0,
                height=0,
                label="上架文案",
                words=words,
                digest=checksum(raw),
                flags=text_issues(words, ed.price, facts),
            )
        )
    first = {}
    for frame in result:
        if frame.digest in first:
            frame.flags.append(
                Warning(
                    level="error", message="与「" + first[frame.digest] + "」输出完全相同，请检查是否错用"
                )
            )
        first[frame.digest] = frame.label
    return result


def mark_shared(lines):
    """Read-time cross-row alerts disappear when either product changes."""
    owners = defaultdict(dict)
    for line in lines:
        for f in line.frames:
            if f.key != "@copy":
                owners[f.digest][line.unit] = line.sku
    for line in lines:
        for f in line.frames:
            other = next((sku for k, sku in owners[f.digest].items() if k != line.unit), None)
            if other:
                f.flags.append(Warning(level="attention", message=f"与 {other} 图片相同，请确认是否串款"))

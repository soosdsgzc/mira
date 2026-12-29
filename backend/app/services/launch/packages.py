"""Two-step local delivery. Pin a store, compare per SKU, publish one immutable ZIP."""

from __future__ import annotations

import csv
import io
import os
import shutil
import unicodedata
import zipfile
from dataclasses import dataclass
from typing import Literal

from PIL import Image, ImageChops, ImageStat
from pydantic import Field

from app.core.errors import AppError
from app.core.timeutil import new_id
from app.services import delivery_layout as layout
from app.services import delivery_packages as archive
from app.services import detail_pages as pages
from app.services import (
    pricing_rules,
    templates,
)
from app.services.delivery_types import MAX_BYTES, MAX_FILES, DeliveryFile
from app.services.studio import open_product
from app.services.workdesk import RecordKey, SourceKey, Strict

from . import amend, art, board
from .types import Preview, Scope

STORE = "launch_pack"
PROOF = "launch_proof"
ACTIVE = {"checking", "packing"}
FROZEN = {"ready", "succeeded"}
MANIFEST = "交付清单.csv"
INSTRUCTIONS = "替换说明.txt"
ACTION = {"add": "新增", "replace": "替换", "move": "改名或重排", "remove": "建议移除", "same": "沿用"}
Mode = Literal["full", "delta"]


class Prepare(Scope):
    request_id: RecordKey


class Confirm(Strict):
    confirmed: bool
    proof: SourceKey
    mode: Mode
    accept_warnings: bool = False


class File(Strict):
    unit: RecordKey
    sku: str
    key: str
    title: str
    path: str
    sha256: SourceKey
    size: int
    kind: Literal["photo", "page", "copy"]
    width: int = 0
    height: int = 0
    order: int = 0
    flags: list[str] = Field(default_factory=list)


class Difference(File):
    change: Literal["same", "add", "replace", "move", "remove"]
    previous_path: str = ""
    previous_hash: str = ""


class PackBrief(Strict):
    id: RecordKey
    plan: RecordKey
    name: str
    updated: str
    status: Literal["checking", "ready", "packing", "succeeded", "failed", "cancelled", "interrupted"]
    error: str = ""
    mode: Mode | None = None
    total: int
    done: int = 0
    changed: int = 0
    included: int = 0
    products: int
    warning_count: int = 0
    file: DeliveryFile | None = None


class Job(PackBrief):
    proof: str = ""
    units: list[RecordKey]
    items: list[Difference] = Field(default_factory=list)
    stale: bool = False


class Sample(Strict):
    image: Preview | None = None
    text: str = ""


def _name(item):
    return (layout.safe(item.row.sku, 44) or "商品") + "_" + item.row.unit[:10]


def _copy(edition):
    c = edition.listing
    return (
        "标题\n"
        + c.title
        + "\n\n卖点\n"
        + "\n".join(c.points)
        + "\n\n商品描述\n"
        + c.description
        + "\n\n关键词\n"
        + "、".join(c.keywords)
        + "\n"
    ).encode("utf-8-sig")


def _match_price(p, q):
    return pricing_rules.money(p) == pricing_rules.money(q) and bool(pricing_rules.money(p))


def _price_notes(item):
    if item.row.target and not _match_price(item.row.price, item.row.target):
        return ["方案价格与核价目标不同，请确认活动价"]
    return []


def _entry(item, k, title, label, raw, kind, flags, width=0, height=0, order=0):
    return File(
        unit=item.row.unit,
        sku=item.row.sku,
        key=k,
        title=title,
        path=_name(item) + "/" + label,
        sha256=layout.sha(raw),
        size=len(raw),
        width=width,
        height=height,
        order=order,
        kind=kind,
        flags=flags,
    )


def _text_notes(text, price):
    values = {match[0].strip().removesuffix("元").strip() for match in amend.PRICE.finditer(text)}
    if any(not _match_price(v, price) for v in values):
        return ["文字里还有其他标价，请核对"]
    return []


def _similar(previews, source, label):
    # A recompressed photo may have a different file hash. Comparing small
    # previews is advisory only so close-up variants can still be delivered.
    sample = source.resize((48, 48), Image.Resampling.LANCZOS).convert("RGBA")
    previous = next(
        (
            name
            for name, other in previews
            if max(ImageStat.Stat(ImageChops.difference(sample, other)).mean) < 1.8
        ),
        None,
    )
    previews.append((label, sample))
    return [f"画面与「{previous}」接近，请检查是否重复"] if previous else []


def _files(desk, plan, item):
    schema = plan.scheme
    ed = item.edition
    cfg = schema.sizes
    previews = []
    produced = set()
    for index, slot in enumerate(schema.slots, 1):
        picture = ed.images[slot.key]
        with desk.session() as con:
            con.execute("BEGIN")
            resolved = art.resolve(desk, con, item.row.unit, picture, force=True)
        fields = art.active(picture, resolved)
        alerts = _price_notes(item)
        marked = picture.mark and picture.mark.role == "price"
        if not fields.get("price"):
            alerts.append("请人工核对照片和包装上的文字与价格")
        if any(
            not _match_price(p, ed.price)
            for p in (fields.get("price"), picture.mark.text if marked else "")
            if p
        ):
            alerts.append("图上标价与本方案不同")
        if resolved and resolved[0].language and resolved[0].language != schema.language:
            alerts.append("稿件语言与方案不同，请复核")
        text = list(fields.values()) + ([picture.mark.text] if picture.mark else [])
        alerts.extend(_text_notes("\n".join(text), ed.price))
        with art.render(desk, picture, resolved) as source:
            alerts.extend(_similar(previews, source, slot.label))
            for target in cfg.targets:
                raw, _ = layout.encode_target(source, target, cfg)
                if cfg.limit_kb and len(raw) > cfg.limit_kb * 1024:
                    raise AppError(422, "FILE_TOO_LARGE", f"{item.row.sku} 的{slot.label}超过规格体积限制")
                signature = layout.sha(raw)
                if signature in produced:
                    raise AppError(
                        409,
                        "DUPLICATE_PICTURE",
                        f"{item.row.sku} 的{slot.label}与其他图位输出相同，请更换图片",
                    )
                produced.add(signature)
                flags = alerts.copy()
                if cfg.fit == "cover" and source.width * target.height != source.height * target.width:
                    flags.append("边缘裁切")
                if target.width > source.width or target.height > source.height:
                    flags.append("尺寸放大")
                if not cfg.transparent and source.getextrema()[3][0] != 255:
                    flags.append("透明处已铺底色")
                size = f"{target.width}x{target.height}"
                label = f"{index:02d}_{layout.safe(slot.label)}_{layout.safe(target.name)}_{size}.{cfg.format}"
                yield (
                    _entry(
                        item,
                        slot.key + "/" + size,
                        slot.label + " · " + target.name,
                        label,
                        raw,
                        "photo",
                        flags,
                        target.width,
                        target.height,
                        index,
                    ),
                    raw,
                )
    if schema.sections:
        page = ed.page
        blocks = page.visible()
        sheet = (
            Image.new("RGB", (page.width, sum(b.pixels(page.width) for b in blocks)), "white")
            if schema.mode != "sections"
            else None
        )
        top = 0
        long_notes = []
        for i, b in enumerate(blocks, 1):
            notes = []
            if b.layout != "type":
                notes.append("请核对详情配图中文字")
            if b.price and b.layout != "photo" and not _match_price(page.price, ed.price):
                notes.append("详情页标价与方案不同")
            if b.layout != "photo":
                notes.extend(_text_notes(f"{b.title}\n{b.tag}\n{b.body}", ed.price))
            long_notes.extend(notes)
            with pages.draw(desk, page, b) as piece:
                if sheet:
                    sheet.paste(piece, (0, top))
                    top += piece.height
                if schema.mode != "long":
                    raw = pages.encode(piece.convert("RGB"), "png")
                    title = pages.NAMES[b.kind]
                    yield (
                        _entry(
                            item,
                            "@" + b.id,
                            "详情 · " + title,
                            f"详情_{i:02d}_{title}.png",
                            raw,
                            "page",
                            notes,
                            page.width,
                            piece.height,
                            i,
                        ),
                        raw,
                    )
        if sheet:
            raw = pages.encode(sheet, "png")
            yield (
                _entry(
                    item,
                    "@long",
                    "详情长图",
                    "详情长图.png",
                    raw,
                    "page",
                    list(dict.fromkeys(long_notes)),
                    sheet.width,
                    sheet.height,
                ),
                raw,
            )
            sheet.close()
    if schema.copy_required:
        raw = _copy(ed)
        notes = _text_notes(raw.decode("utf-8-sig"), ed.price)
        yield _entry(item, "@copy", "上架文案", "上架文案.txt", raw, "copy", notes), raw


def compare(files: list[File], old: list[File]) -> list[Difference]:
    # Digest first, then stable slot. This preserves a two-way rename without treating
    # the old contents of the destination as disposable.
    matched = {}
    unused = set(range(len(old)))
    for score in (
        lambda f: (f.unit, f.path, f.sha256),
        lambda f: (f.unit, f.kind, f.sha256),
        lambda f: (f.unit, f.key),
    ):
        pool = {}
        for j in sorted(unused, reverse=True):
            pool.setdefault(score(old[j]), []).append(j)
        for i, f in enumerate(files):
            if i in matched:
                continue
            ids = pool.get(score(f))
            if ids:
                k = ids.pop()
                matched[i] = old[k]
                unused.remove(k)
    results = []
    for i, item in enumerate(files):
        prev = matched.get(i)
        if not prev:
            op = "add"
        elif item.sha256 != prev.sha256:
            op = "replace"
        elif item.path != prev.path or item.order != prev.order:
            op = "move"
        else:
            op = "same"
        results.append(
            Difference(
                **item.model_dump(),
                change=op,
                previous_path=prev.path if prev else "",
                previous_hash=prev.sha256 if prev else "",
            )
        )
    for j in sorted(unused):
        row = old[j]
        results.append(
            Difference(**row.model_dump(), change="remove", previous_path=row.path, previous_hash=row.sha256)
        )
    return results


@dataclass
class Order:
    plan: board.PlanRead
    items: list[board.Made]
    old: list[File]
    baseline: dict[str, str]
    total: int


def _collect(desk, con, req, force=False):
    view = board.View(desk, con, req.plan)
    items = []
    old = []
    baseline = {}
    n = 0
    schema = view.plan.scheme
    for pin in req.picks:
        item = view.checked(pin, force=force)
        if item.row.state != "ready":
            raise AppError(409, "LAUNCH_INCOMPLETE", f"{item.row.sku} 还有缺项或变动，请先保存并复核")
        board.validate(view, item, item.edition, force=False)
        items.append(item)
        prior = view.heads.get(item.storage_id)
        baseline[pin.unit] = item.row.previous or ""
        if prior:
            old.extend(File.model_validate(f) for f in prior["data"]["files"])
        n += len(schema.slots) * len(schema.sizes.targets) + int(schema.copy_required)
        if schema.sections:
            n += int(schema.mode != "sections") + (
                0 if schema.mode == "long" else len(item.edition.page.visible())
            )
    if n > MAX_FILES:
        raise AppError(422, "LAUNCH_LIMIT", f"本次需输出 {n} 个文件，超过单包 {MAX_FILES} 个上限，请分批")
    return Order(view.plan, items, old, baseline, n)


def _record(desk, uid, con):
    rec = desk.get(STORE, uid, con)
    if not rec:
        raise board.missing()
    return rec


def _brief(rec):
    data = rec["data"]
    return PackBrief(
        id=rec["id"], updated=rec["updated"], **{k: v for k, v in data.items() if k in PackBrief.model_fields}
    )


def history(desk, plan=None):
    return [_brief(r) for r in desk.recent(STORE, -1) if plan is None or r["data"]["plan"] == plan][:100]


def _current(desk, con, record, force=False):
    req = Prepare.model_validate(record["data"]["request"])
    order = _collect(desk, con, req, force)
    if order.baseline != record["data"]["baseline"]:
        raise board.stale()
    return order


def detail(desk, uid):
    with desk.session() as con:
        con.execute("BEGIN")
        record = _record(desk, uid, con)
        data = record["data"]
        stale = False
        if data["status"] == "ready":
            try:
                _current(desk, con, record)
            except AppError:
                stale = True
        proof = desk.get(PROOF, uid, con)
        return Job(
            **_brief(record).model_dump(),
            proof=data.get("proof", ""),
            stale=stale,
            units=[v["unit"] for v in data["request"]["picks"]],
            items=proof["data"]["items"] if proof else [],
        )


def prepare(desk, req):
    with desk.session(write=True) as con:
        existing = desk.get(STORE, req.request_id, con)
        board.check_request(existing, req.model_dump())
        if existing:
            return _brief(existing), False
        order = _collect(desk, con, req)
        pending = con.execute(
            "SELECT COUNT(*) FROM entries WHERE kind=? AND json_extract(body,'$.status') IN ('packing','checking')",
            (STORE,),
        ).fetchone()
        if pending[0] >= 3:
            raise AppError(409, "LAUNCH_BUSY", "本机已有三份交付正在处理，请稍后再试")
        schema = order.plan.scheme
        body = {
            "status": "checking",
            "plan": req.plan,
            "request": req.model_dump(),
            "baseline": order.baseline,
            "name": schema.name + " · " + str(len(order.items)) + " 件",
            "language": schema.language,
            "products": len(req.picks),
            "total": order.total,
            "done": 0,
        }
        return _brief(desk.put(STORE, req.request_id, body, 0, con)), True


def confirm(desk, uid, req):
    board.require(req.confirmed)
    with desk.session(write=True) as con:
        rec = _record(desk, uid, con)
        data = rec["data"]
        if req.proof != data.get("proof"):
            raise board.stale()
        if data["status"] in ("packing", "succeeded") and req.mode == data.get("mode"):
            return _brief(rec), False
        if data["status"] != "ready":
            raise board.stale()
        if req.mode == "delta" and not data.get("changed"):
            raise AppError(409, "NO_DIFFERENCE", "和上次交付相同，无需补发")
        if data["warning_count"] and not req.accept_warnings:
            raise AppError(409, "LAUNCH_REVIEW", "请逐项核对图片、价格和版面提醒")
        _current(desk, con, rec)
        data.update(status="packing", mode=req.mode, done=0)
        return _brief(desk.put(STORE, uid, data, rec["revision"], con)), True


def stop(desk, uid):
    with desk.session(write=True) as con:
        rec = _record(desk, uid, con)
        if rec["data"]["status"] in ACTIVE | {"ready"}:
            rec = desk.put(STORE, uid, {**rec["data"], "status": "cancelled"}, rec["revision"], con)
        return _brief(rec)


def include(f, mode):
    return f.change != "remove" if mode == "full" else f.change in ("add", "replace")


def manifest(items, order, mode):
    text = io.StringIO(newline="")
    writer = csv.writer(text, quoting=csv.QUOTE_ALL, lineterminator="\r\n")
    writer.writerow(
        [
            "方案",
            "语言",
            "SKU",
            "商品",
            "方案价格",
            "核价目标",
            "上次交付",
            "操作",
            "名称",
            "顺序",
            "本包包含",
            "文件路径",
            "原路径",
            "SHA256",
            "旧摘要",
            "字节",
            "宽",
            "高",
            "核对提醒",
        ]
    )
    meta = {v.row.unit: v for v in order.items}
    scheme = order.plan.scheme
    for item in items:
        sku = meta[item.unit]
        writer.writerow(
            [
                layout.csv_cell(str(value))
                for value in (
                    scheme.name,
                    scheme.language,
                    item.sku,
                    sku.edition.title,
                    sku.edition.price,
                    sku.row.target,
                    order.baseline[item.unit],
                    ACTION[item.change],
                    item.title,
                    item.order or "",
                    "是" if include(item, mode) else "否",
                    item.path if item.change != "remove" else "",
                    item.previous_path,
                    item.sha256 if item.change != "remove" else "",
                    item.previous_hash,
                    item.size,
                    item.width or "",
                    item.height or "",
                    " / ".join(item.flags),
                )
            ]
        )
    return text.getvalue().encode("utf-8-sig")


def instructions(mode):
    title = (
        "全套交付。可解压到一个新目录。"
        if mode == "full"
        else "仅交变化。请保留原包并在副本上操作。先按旧摘要找到所有改名文件，全部临时改名，再移至对应新路径，最后放入新增和替换文件。"
    )
    return (
        title
        + "\n交付清单列出完整目标顺序。沿用的文件从上次交付保留。建议移除只供人工核对，不会自动删除旧文件。\n"
        + "同一个 SKU 的清单只适用于所列店铺方案。上传店铺前再次核对图片、文案和价格。\n"
    ).encode("utf-8-sig")


def _update(desk, uid, expected, **fields):
    with desk.session(write=True) as con:
        rec = _record(desk, uid, con)
        if rec["data"]["status"] != expected:
            raise board.stale()
        return desk.put(STORE, uid, {**rec["data"], **fields}, rec["revision"], con)


def _walk(desk, uid, order, stage):
    count = 0
    size = 0
    names = set()
    for item in order.items:
        for record, raw in _files(desk, order.plan, item):
            count += 1
            size += len(raw)
            path = unicodedata.normalize("NFD", record.path).casefold()
            if path in names or record.path.count("/") != 1 or ".." in path:
                raise AppError(409, "NAME_COLLISION", "文件名冲突，请更换规格名称")
            names.add(path)
            if size > MAX_BYTES:
                raise AppError(413, "DELIVERY_LIMIT", "包超过 512 MB，请分批交付")
            if count in (1, order.total) or not count % 4:
                _update(desk, uid, stage, done=count)
            yield record, raw
    if count != order.total:
        raise board.stale()


def _check(desk, uid, order):
    files = [meta for meta, _ in _walk(desk, uid, order, "checking")]
    lines = compare(files, order.old)
    proof = [f.model_dump() for f in lines]
    with desk.session(write=True) as con:
        rec = _record(desk, uid, con)
        if rec["data"]["status"] != "checking":
            raise board.stale()
        _current(desk, con, rec)
        rec["data"].update(
            status="ready",
            proof=board.digest([uid, proof, order.baseline]),
            changed=sum(d.change != "same" for d in lines),
            warning_count=sum(bool(f.flags) for f in files),
        )
        desk.put(PROOF, uid, {"items": proof}, 0, con)
        desk.put(STORE, uid, rec["data"], rec["revision"], con)


def _checked_zip(path, items, manifest_data, note):
    with zipfile.ZipFile(path) as z:
        if z.namelist() != [item.path for item in items] + [MANIFEST, INSTRUCTIONS]:
            raise board.stale()
        if z.read(MANIFEST) != manifest_data or z.read(INSTRUCTIONS) != note:
            raise board.stale()
        for f in items:
            if layout.sha(z.read(f.path)) != f.sha256:
                raise board.stale()


def _origin(desk, con, record, line, cache):
    """Follow the same SKU and bytes to the actual ZIP, never the current live artwork."""
    unit = line.unit
    seen = set()
    plan = record["plan"]
    while True:
        uid = record["baseline"].get(unit)
        if not uid or uid in seen:
            raise board.missing()
        seen.add(uid)
        if uid not in cache:
            previous = _record(desk, uid, con)["data"]
            proof = desk.get(PROOF, uid, con)
            if not proof or previous["status"] != "succeeded" or previous["plan"] != plan:
                raise board.missing()
            cache[uid] = (
                previous,
                {
                    (v["unit"], v["kind"], v["sha256"]): (i, v)
                    for i, v in enumerate(proof["data"]["items"])
                    if v["change"] != "remove"
                },
            )
        record, entries = cache[uid]
        found = entries.get((unit, line.kind, line.sha256))
        if not found:
            raise board.missing()
        index, old = found
        candidate = Difference.model_validate(old)
        if include(candidate, record["mode"]):
            return uid, index, record["file"], candidate.path
        # Another rename or carry-forward may sit between this delivery and the full pack.


def _cover(desk, con, uid, data, unit, lines, cache):
    for i, line in enumerate(lines):
        if line.unit == unit and line.key.startswith("main/") and line.change != "remove":
            if not include(line, data["mode"]):
                uid, i, _, _ = _origin(desk, con, data, line, cache)
            return {"cover": uid, "index": i}
    raise board.stale()


def _pack(desk, uid, order, data):
    proof = desk.get(PROOF, uid)["data"]["items"]
    if board.digest([uid, proof, order.baseline]) != data["proof"]:
        raise board.stale()
    lines = [Difference.model_validate(v) for v in proof]
    current = [line for line in lines if line.change != "remove"]
    mode = data["mode"]
    chosen = [v for v in lines if include(v, mode)]
    directory = desk.sandbox.ensure_dir(archive.FOLDER)
    if shutil.disk_usage(directory).free < sum(v.size for v in chosen) + 16 * 1024**2:
        raise AppError(507, "STORAGE_LOW", "本机空间不足，请清理磁盘或分批交付")
    file_id = new_id()
    temp = directory / f".{uid}-0-{file_id}.part"
    dest = archive.archive(desk, file_id)
    csv_data = manifest(lines, order, mode)
    note = instructions(mode)
    published = False
    made = False
    try:
        with zipfile.ZipFile(temp, "x", compression=zipfile.ZIP_STORED) as z:
            made = True
            for (fresh, raw), f in zip(_walk(desk, uid, order, "packing"), current, strict=True):
                if fresh.model_dump() != f.model_dump(include=set(File.model_fields)):
                    raise board.stale()
                if include(f, mode):
                    z.writestr(f.path, raw)
            z.writestr(MANIFEST, csv_data)
            z.writestr(INSTRUCTIONS, note)
        _checked_zip(temp, chosen, csv_data, note)
        sha, size = templates._sha256_file(temp)
        if size > MAX_BYTES:
            raise AppError(413, "DELIVERY_LIMIT", "打包超过 512 MB，请分批交付")
        label = layout.safe(order.plan.scheme.name) or "店铺"
        part = "全套" if mode == "full" else "补发"
        meta = DeliveryFile(
            id=file_id,
            size=size,
            sha256=sha,
            product=0,
            count=len(chosen) + 2,
            file_url=f"/api/v1/studio-batch/delivery-files/{file_id}/file",
            download_name=f"映造-{label}-{part}-{file_id[:8]}.zip",
        )
        with desk.session(write=True) as con:
            rec = _record(desk, uid, con)
            if rec["data"]["status"] != "packing":
                raise board.stale()
            _current(desk, con, rec)
            os.link(temp, dest)
            desk.put("delivery_file", file_id, meta.model_dump(), 0, con)
            sources = []
            cache = {}
            for position, item in enumerate(order.items, 1):
                if mode == "delta" and not any(x.unit == item.row.unit and x.change != "same" for x in lines):
                    continue
                prev = desk.get(board.HEAD, item.storage_id, con)
                bundle = [
                    x.model_dump(include=set(File.model_fields)) for x in current if x.unit == item.row.unit
                ]
                rows = [
                    (i, line)
                    for i, line in enumerate(lines)
                    if line.unit == item.row.unit
                    and (include(line, mode) or mode == "delta" and line.change != "same")
                ]
                thumbnail = _cover(desk, con, uid, data, item.row.unit, lines, cache)
                sources.append(
                    {
                        "sku": item.row.sku,
                        "title": item.edition.title,
                        "price": item.edition.price,
                        "product": position,
                        "number": rows[0][0] + 1,
                        "count": len(rows),
                        "launch": {"plan": order.plan.id, "mode": mode, **thumbnail},
                    }
                )
                desk.put(
                    board.HEAD,
                    item.storage_id,
                    {"plan": order.plan.id, "pack": uid, "files": bundle, "thumbnail": thumbnail},
                    prev["revision"] if prev else 0,
                    con,
                )
            spec = order.plan.scheme.sizes
            desk.put(
                "launch_history",
                uid,
                {
                    "rows": sources,
                    "name": order.plan.scheme.name + " · " + part,
                    "files": [meta.model_dump()],
                    "format": spec.format,
                    "targets": [v.model_dump() for v in spec.targets],
                },
                0,
                con,
            )
            rec["data"].update(status="succeeded", included=len(chosen), file=meta.model_dump())
            desk.put(STORE, uid, rec["data"], rec["revision"], con)
        published = True
    finally:
        if made and temp.exists():
            if not published and dest.is_file() and dest.samefile(temp):
                dest.unlink()
            temp.unlink(missing_ok=True)


def run(desk, uid):
    with desk.render_lock:
        stage = None
        try:
            with desk.session() as con:
                con.execute("BEGIN")
                record = _record(desk, uid, con)
                stage = record["data"]["status"]
                if stage not in ACTIVE:
                    return
                order = _current(desk, con, record, True)
            if stage == "checking":
                _check(desk, uid, order)
            else:
                _pack(desk, uid, order, record["data"])
        except Exception as exc:  # noqa: BLE001 - persist renderer or disk failures for recovery.
            if not stage:
                return
            error = exc.message if isinstance(exc, AppError) else "上新交付未完成，请检查文件或存储空间后重试"
            try:
                _update(desk, uid, stage, status="failed", error=error)
            except AppError:
                pass


def sample(desk, uid, index):
    with desk.session() as con:
        con.execute("BEGIN")
        record = _record(desk, uid, con)
        if record["data"]["status"] not in FROZEN:
            raise board.stale()
        rows = desk.get(PROOF, uid, con)["data"]["items"]
        if index >= len(rows):
            raise board.missing()
        selected = Difference.model_validate(rows[index])
        if selected.change == "remove":
            raise board.missing()
        file = record["data"].get("file")
        path_in_zip = selected.path
        if file and not include(selected, record["data"]["mode"]):
            _, _, file, path_in_zip = _origin(desk, con, record["data"], selected, {})
        if not file:
            order = _current(desk, con, record)
            item = next(v for v in order.items if v.row.unit == selected.unit)
    if file:
        _, path = archive.download(desk, file["id"])
        with zipfile.ZipFile(path) as z:
            payload = z.read(path_in_zip)
    else:
        with desk.render_lock:
            payload = next((raw for f, raw in _files(desk, order.plan, item) if f.key == selected.key), None)
    if not payload or layout.sha(payload) != selected.sha256:
        raise board.stale()
    if selected.kind == "copy":
        return Sample(text=payload.decode("utf-8-sig"))
    if selected.kind == "page":
        with Image.open(io.BytesIO(payload)) as im:
            if im.width * im.height > pages.MAX_AREA:
                raise board.stale()
            return Sample(image=art.preview(im))
    return Sample(image=art.preview(open_product(payload)))

"""Transactional review, lineage and replayable local delivery."""

from __future__ import annotations

import csv
import io
import zipfile
from datetime import date

from app.core.errors import AppError
from app.core.timeutil import now_iso
from app.services.launch import art, board
from app.services.listings import allowed_words
from app.services.loft import store as loft_store

from .model import SIZES, Design, Receipt, State, Summary

DRAFT = "event_design"
HISTORY = "event_history"
PACK = "event_pack"
BRAND = "event_brand"


def stop(msg):
    raise AppError(409, "EVENT_CHECK", msg)


def read(desk, uid, con=None, rev=None):
    row = desk.get(DRAFT, uid, con)
    if not row:
        raise AppError(404, "EVENT_MISSING", "没有找到该活动，请重新打开活动列表")
    if rev is not None and row["revision"] != rev:
        stop("活动已在其他窗口更新，请重新打开核对。")
    return row


def state(row):
    data = row["data"]
    d = Design.model_validate(data["design"])
    keys = d.signatures()
    last = Receipt.model_validate(data["last"]) if data["last"] else None
    base = last.signatures if last else {}
    warnings = []
    for i, p in enumerate(d.phases):
        if p.show and not p.price:
            warnings.append(("开售" if i else "预热") + "组合价未填，请填写或关闭标价")
        if p.singles and any(not m.price and m.role != "赠品" for m in d.products):
            warnings.append("请补齐单品价格或关闭单品标价")
    return State(
        id=row["id"],
        revision=row["revision"],
        updated=row["updated"],
        **data,
        expired=bool(d.ends and d.ends < date.today().isoformat()),
        warnings=warnings,
        signatures=keys,
        changed=[
            k
            for k, v in keys.items()
            if base.get(k) != v
            or (
                last
                and k in data["approved"]
                and last.files.get(k) != data["approved"][k]
            )
        ],
        removed=[k for k in base if k not in keys],
    )


def write(desk, uid, data, rev, con):
    row = desk.put(DRAFT, uid, data, rev, con)
    desk.put(HISTORY, board.key(uid, str(row["revision"])), row, 0, con)
    return state(row)


def version(desk, uid, n):
    rec = desk.get(HISTORY, board.key(uid, str(n)))
    if not rec:
        raise board.missing()
    return state(rec["data"])


def summaries(desk):
    return [
        Summary(
            id=r["id"],
            name=r["data"]["design"]["name"],
            updated=r["updated"],
            revision=r["revision"],
            ends=r["data"]["design"]["ends"],
        )
        for r in desk.recent(DRAFT, 500)
    ]


def verify_brand(desk, b):
    for key in [b.logo, b.background]:
        if key and not art.medium(desk, key):
            raise art.unavailable()


def verify_loft(desk, loft):
    """A scene snapshot must still match an actual saved loft scene revision."""
    try:
        source = loft_store.kit_version(desk, loft.id, loft.revision)
    except AppError as exc:
        if exc.status_code == 404:
            raise AppError(
                409, "EVENT_LOFT", "所选摄影棚版本不存在或已移除，请重新选择"
            ) from None
        raise
    if (source.name, source.scene) != (loft.name, loft.scene):
        raise AppError(409, "EVENT_LOFT", "摄影棚版本与保存的快照不一致，请重新选择")
    loft_store.check_scene_media(desk, loft.scene)


def verify_design(desk, d):
    verify_brand(desk, d.brand)
    for p in d.products:
        if not all(art.medium(desk, k) for k in [p.original, p.image]):
            raise art.unavailable()
    for page in d.pages.values():
        if page.loft is not None:
            verify_loft(desk, page.loft)


def save(desk, uid, req):
    d = req.design
    verify_design(desk, d)
    with desk.session(write=True) as con:
        old = state(read(desk, uid, con, req.revision)) if req.revision else None
        if not old and desk.get(DRAFT, uid, con):
            stop("该活动编号已存在")
        keys = d.signatures()
        approvals = (
            {
                k: v
                for k, v in old.approved.items()
                if keys.get(k) == old.signatures.get(k)
            }
            if old
            else {}
        )
        data = dict(
            design=d.model_dump(),
            approved=approvals,
            notes={k: n.model_dump() for k, n in old.notes.items()} if old else {},
            last=old.last.model_dump() if old and old.last else None,
        )
        return write(desk, uid, data, req.revision, con)


def check_file(desk, k, key):
    media = desk.media(key)
    if (
        media.mime != "image/jpeg"
        or (media.width, media.height) != SIZES[int(k[2])]
        or media.size > 5500000
    ):
        stop("复审稿的格式、文件大小或实际像素不符合要求")
    if not art.medium(desk, key, True):
        raise art.unavailable()


def check_design(desk, s):
    if s.expired:
        stop("活动已结束，请先更新日期并核对价格、赠品")
    if s.warnings:
        stop(s.warnings[0])
    d = s.design
    verify_design(desk, d)
    for k in s.signatures:
        f = d.visible(k)
        allowed_words(
            [
                d.name,
                d.brand.name,
                d.brand.badge,
                f["title"],
                f["caption"],
                *(v.name for v in d.products),
                *(v.sub for v in d.products),
            ]
        )


def review(desk, uid, req):
    board.require(req.confirmed)
    with desk.session(write=True) as con:
        row = read(desk, uid, con, req.revision)
        s = state(row)
        if (set(req.proofs) | set(req.notes) | set(req.revoke)) - set(s.signatures):
            stop("画幅已变化，请重新核对")
        if req.proofs:
            check_design(desk, s)
        data = row["data"]
        for k, n in req.notes.items():
            data["notes"][k] = n.model_dump()
            data["approved"].pop(k, None)
        for k in req.revoke:
            data["approved"].pop(k, None)
        for k, key in req.proofs.items():
            if k in data["notes"] and not data["notes"][k]["resolved"]:
                stop("请先处理未解决的批注")
            if (
                s.last
                and s.last.files.get(k) == key
                and s.last.prices.get(k) != s.design.visible(k)["price"]
            ):
                stop("价格已变化，不能复用旧价成片，请重新排版后复审")
            check_file(desk, k, key)
            data["approved"][k] = key
        return write(desk, uid, data, req.revision, con)


def filename(k):
    p, i, r = map(int, k)
    w, h = SIZES[r]
    return (
        ("开售期" if p else "预热期")
        + "/"
        + ("组合" if not i else f"单品{i}")
        + f"/{w}x{h}.jpg"
    )


def commit(desk, uid, req):
    board.require(req.confirmed)
    with desk.session(write=True) as con:
        prior = desk.get(PACK, req.request_id, con)
        if prior:
            if (
                prior["data"]["uid"] != uid
                or prior["data"]["request"] != req.model_dump()
            ):
                stop("请求编号已使用")
            return state(read(desk, uid, con))
        row = read(desk, uid, con, req.revision)
        s = state(row)
        check_design(desk, s)
        if set(s.approved) != set(s.signatures):
            stop("请先复核所有待审画面")
        if req.mode == "delta" and (not s.last or not (s.changed or s.removed)):
            stop("需要先有完整包，且本次有变化")
        for k, key in s.approved.items():
            check_file(desk, k, key)
        receipt = Receipt(
            id=req.request_id,
            version=s.revision,
            time=now_iso(),
            mode=req.mode,
            changed=s.changed,
            removed=s.removed,
            files=s.approved,
            signatures=s.signatures,
            names={k: filename(k) for k in s.signatures},
            prices={k: s.design.visible(k)["price"] for k in s.signatures},
        )
        desk.put(
            PACK,
            receipt.id,
            dict(uid=uid, request=req.model_dump(), pack=receipt.model_dump()),
            0,
            con,
        )
        row["data"]["last"] = receipt.model_dump()
        return write(desk, uid, row["data"], req.revision, con)


def packages(desk, uid):
    import json

    with desk.session() as con:
        return [
            Receipt.model_validate(json.loads(raw)["pack"])
            for (raw,) in con.execute(
                "SELECT body FROM entries WHERE kind=? AND json_extract(body,'$.uid')=? ORDER BY rowid DESC",
                (PACK, uid),
            )
        ]


def archive(desk, uid, pid):
    row = desk.get(PACK, pid)
    if not row or row["data"]["uid"] != uid:
        raise board.missing()
    p = Receipt.model_validate(row["data"]["pack"])
    saved = version(desk, uid, p.version)
    d = saved.design
    buf = io.BytesIO()
    table = io.StringIO()
    writer = csv.writer(table)
    writer.writerow(
        [
            "档期",
            "用途",
            "规格",
            "货号",
            "标价",
            "处理",
            "本包包含",
            "文件路径",
            "SHA256",
        ]
    )
    with zipfile.ZipFile(buf, "w") as z:

        def put(name, content):
            z.writestr(zipfile.ZipInfo(name), content)

        for k, key in p.files.items():
            chosen = p.mode == "full" or k in p.changed
            if chosen:
                check_file(desk, k, key)
                put(p.names[k], desk.source_path(key).read_bytes())
            v = d.visible(k)
            codes = " / ".join(m["sku"] for m in v["products"])
            if codes.lstrip().startswith(("=", "+", "-", "@")):
                codes = "'" + codes
            writer.writerow(
                [
                    *p.names[k].split("/")[:2],
                    ["1:1", "3:4", "9:16", "16:9"][int(k[2])],
                    codes,
                    f"{p.prices[k] / 100:.2f}" if p.prices[k] else "",
                    "更新" if k in p.changed else "沿用",
                    "是" if chosen else "否",
                    p.names[k],
                    key,
                ]
            )
        for k in p.removed:
            writer.writerow(["", "", "", "", "", "请核对移除", "否", filename(k), ""])
        put("交付清单.csv", table.getvalue().encode("utf-8-sig"))
        put(
            "使用说明.txt",
            (
                "请保留原包。补发时仅替换副本中的同路径文件，按清单核对移除项。\\n".replace(
                    "\\n", "\n"
                )
                + "交付版本 "
                + str(p.version)
                + " · "
                + p.time
                + " · "
                + p.mode
            ).encode(),
        )
    return buf.getvalue()

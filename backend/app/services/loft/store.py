"""Transactional loft projects, segmented review, replayable packs and scene sets.

All records live in the existing local Workdesk SQLite index and local source
files. Nothing here touches the network, a model or any shop account.
"""

from __future__ import annotations

import csv
import hashlib
import io
import json
import re
import zipfile

from pydantic import ValidationError

from app.core.errors import AppError
from app.core.timeutil import now_iso
from app.services.images import inspect_image_bytes
from app.services.workdesk import Workdesk

from . import model
from .model import Design, Kit, Pack, SetSave, State, Summary

PROJECT = "loft_project"
HISTORY = "loft_history"
PACK = "loft_pack"
SET = "loft_set"
SET_HISTORY = "loft_set_history"

MAX_PROOF_BYTES = 8 * 1024 * 1024
_SAFE_PART = re.compile(r"[^0-9A-Za-z\u4e00-\u9fff._-]+")
_FORMULA_PREFIX = ("=", "+", "-", "@")
RESERVED_ENTRIES = {"交付清单.csv", "替换说明.txt"}
SHAPE_LABELS = {"tall": "高瓶", "jar": "矮罐", "box": "盒装"}


def stop(message: str) -> None:
    raise AppError(409, "LOFT_CHECK", message)


def missing(message: str = "没有找到该摄影棚项目，请重新打开摄影棚列表") -> None:
    raise AppError(404, "LOFT_NOT_FOUND", message)


def require_confirmed(value: bool, message: str = "请核对后明确确认这一步") -> None:
    if not value:
        raise AppError(409, "CONFIRMATION_REQUIRED", message)


def _sha256(raw: bytes) -> str:
    return hashlib.sha256(raw).hexdigest()


def _safe_part(value: str, fallback: str, limit: int = 32) -> str:
    cleaned = _SAFE_PART.sub("_", value.strip())[:limit].strip("._- ")
    return cleaned or fallback


def _cell(value: object) -> str:
    text = str(value)
    if text.lstrip().startswith(_FORMULA_PREFIX):
        return "'" + text
    return text


def _history_key(uid: str, revision: int) -> str:
    return f"{uid}:{revision}"


# ---------------------------------------------------------------------------
# Local media integrity. A digest is not trusted unless the file still hashes
# to it, so a moved, edited or missing file is reported instead of delivered.


def checked_media(desk: Workdesk, key: str) -> bytes | None:
    """Return the raw bytes when the local source exists and still matches its digest."""
    try:
        desk.media(key)
        path = desk.source_path(key)
        raw = path.read_bytes()
    except AppError:
        raise
    except OSError:
        raise AppError(404, "SOURCE_MISSING", "本机找不到这张素材，请重新选择原图") from None
    if _sha256(raw) != key:
        raise AppError(409, "MEDIA_CHANGED", "本机素材内容已变动，请重新选择原图")
    return raw


def check_scene_media(desk: Workdesk, scene: model.Scene) -> None:
    for key in (scene.background, scene.overlay):
        if key:
            checked_media(desk, key)


def check_design_media(desk: Workdesk, design: Design) -> None:
    seen: set[str] = set()
    keys = [design.scene.background, design.scene.overlay]
    keys.extend(p.image for p in design.products)
    keys.extend(p.original for p in design.products)
    for key in keys:
        if key and key not in seen:
            checked_media(desk, key)
            seen.add(key)


def proof_bytes(desk: Workdesk, slot: str, key: str) -> bytes:
    """Validate a JPEG proof: real local image, exact frame size, hash and limit."""
    try:
        _, fmt = model.split_slot(slot)
    except ValueError:
        stop("画面槽位无效，请重新核对当前画面")
    raw = checked_media(desk, key)
    assert raw is not None
    try:
        info = inspect_image_bytes(raw)
    except AppError:
        stop("复审稿不是有效的静态图片，请重新导出 JPEG 成片")
        raise AssertionError("unreachable")
    if info.media_type != "image/jpeg":
        stop("复审稿必须是由画布导出的 JPEG 成片")
    if (info.width, info.height) != model.SIZES[fmt]:
        stop("复审稿的实际尺寸与画幅不一致，请按最终尺寸重新导出")
    if len(raw) > MAX_PROOF_BYTES:
        stop("复审稿文件过大，请重新导出 JPEG 成片")
    return raw


# ---------------------------------------------------------------------------
# Project state, history and packs


def project_row(desk: Workdesk, uid: str, con=None, revision: int | None = None) -> dict:
    row = desk.get(PROJECT, uid, con)
    if not row:
        missing()
    if revision is not None and row["revision"] != revision:
        stop("摄影棚项目已在其他窗口更新，请重新打开核对后再保存")
    return row


def package_names(design: Design) -> dict[str, str]:
    """Merchant-readable delivery paths for every slot, independent of internal ids.

    Folders are named after the SKU and files after the product name and frame,
    with dangerous characters sanitized. Products whose sanitized folders or
    names would collide get a stable numeric suffix in product order so two
    products can never overwrite each other on disk.
    """
    folders: set[str] = set()
    names: dict[str, str] = {}
    for product in design.products:
        base = _safe_part(product.sku, "SKU", 40)
        folder = base
        index = 1
        while folder.casefold() in folders:
            index += 1
            folder = f"{base}-{index}"
        folders.add(folder.casefold())
        stem = _safe_part(product.name, "商品", 32)
        for fmt in model.FORMATS:
            width, height = model.SIZES[fmt]
            label = "方图" if fmt == "sq" else "竖版"
            names[model.make_slot(product.id, fmt)] = (
                f"{folder}/{stem}-{label}-{width}x{height}.jpg"
            )
    return names


def package_name(design: Design, slot: str) -> str:
    return package_names(design)[slot]


def state(row: dict) -> State:
    data = row["data"]
    design = Design.model_validate(data["design"])
    keys = design.signatures()
    approved = {
        key: value
        for key, value in (data.get("approved") or {}).items()
        if key in keys
    }
    last = Pack.model_validate(data["last"]) if data.get("last") else None
    names = package_names(design)
    if last is None:
        changed = list(keys)
    else:
        # Delivery changes are judged by the actual approved JPEG bytes and
        # paths against the last pack. Re-reviewing a slot whose bytes and path
        # did not change (for example after adjusting only a protection box or
        # helper spacing) must not ask for the same image to be re-delivered.
        changed = [
            key
            for key in keys
            if approved.get(key) != last.files.get(key)
            or last.names.get(key) != names.get(key)
        ]
    return State(
        id=row["id"],
        revision=row["revision"],
        updated=row["updated"],
        design=design,
        signatures=keys,
        approved=approved,
        changed=changed,
        last=last,
    )


def write(desk: Workdesk, uid: str, data: dict, revision: int, con) -> State:
    row = desk.put(PROJECT, uid, data, revision, con)
    desk.put(HISTORY, _history_key(uid, row["revision"]), row, 0, con)
    return state(row)


def version(desk: Workdesk, uid: str, revision: int) -> State:
    if revision < 1:
        missing("没有找到该摄影棚版本")
    record = desk.get(HISTORY, _history_key(uid, revision))
    if not record:
        missing("没有找到该摄影棚版本")
    inner = record["data"]
    if not isinstance(inner, dict) or "data" not in inner:
        missing("没有找到该摄影棚版本")
    return state(inner)


def summaries(desk: Workdesk) -> list[Summary]:
    return [
        Summary(
            id=row["id"],
            revision=row["revision"],
            updated=row["updated"],
            name=row["data"]["design"]["name"],
        )
        for row in desk.recent(PROJECT, 500)
    ]


def save(desk: Workdesk, uid: str, body: model.Save) -> State:
    design = body.design
    check_design_media(desk, design)
    if design.libraryId is not None and not desk.get(
        SET_HISTORY, _history_key(design.libraryId, design.libraryRevision)
    ):
        missing("没有找到引用的摄影棚场景版本，请重新选择")
    names = package_names(design)
    with desk.session(write=True) as con:
        old_row = desk.get(PROJECT, uid, con)
        if body.revision == 0:
            if old_row:
                stop("该摄影棚编号已存在，请新建或重新打开原项目")
            old = None
        else:
            old_row = project_row(desk, uid, con, body.revision)
            old = state(old_row)
        keys = design.signatures()
        approved: dict[str, str] = {}
        if old is not None:
            old_names = package_names(old.design)
            for key, value in old.approved.items():
                if key not in keys or old.signatures.get(key) != keys[key]:
                    continue
                # Compare with the previous saved draft's actual paths. A path
                # change invalidates the approval; once the new path has been
                # reviewed, later unrelated saves (title, other products, ...)
                # keep it even though the last delivered pack still has the old
                # path. Delivery changes still compare against old.last.
                if old_names.get(key) != names.get(key):
                    continue
                approved[key] = value
        data = {
            "design": design.model_dump(),
            "approved": approved,
            "last": old.last.model_dump() if old is not None and old.last else None,
        }
        return write(desk, uid, data, body.revision, con)


def review(desk: Workdesk, uid: str, body: model.Review) -> State:
    require_confirmed(body.confirmed, "请核对审稿结果后再提交")
    with desk.session(write=True) as con:
        row = project_row(desk, uid, con, body.revision)
        current = state(row)
        active = set(current.signatures)
        touched = set(body.proofs) | set(body.revoke)
        if touched - active:
            stop("画面已变化，请重新核对当前待审画面后再审稿")
        if set(body.proofs) & set(body.revoke):
            stop("同一画面不能同时通过和撤回")
        data = {
            "design": row["data"]["design"],
            "approved": dict(current.approved),
            "last": current.last.model_dump() if current.last else None,
        }
        if body.proofs:
            check_design_media(desk, current.design)
        for key in body.revoke:
            data["approved"].pop(key, None)
        for key, proof in body.proofs.items():
            proof_bytes(desk, key, proof)
            data["approved"][key] = proof
        return write(desk, uid, data, body.revision, con)


def commit(desk: Workdesk, uid: str, body: model.PackOrder) -> State:
    require_confirmed(body.confirmed, "请核对交付内容后再确认打包")
    request = body.model_dump()
    with desk.session(write=True) as con:
        prior = desk.get(PACK, body.request_id, con)
        if prior:
            if prior["data"].get("uid") != uid or prior["data"].get("request") != request:
                raise AppError(409, "ID_CONFLICT", "这个请求编号已用于其他打包操作，请刷新查看原记录")
            return state(project_row(desk, uid, con))
        row = project_row(desk, uid, con, body.revision)
        current = state(row)
        design = current.design
        if not design.expanded:
            stop("请先确认三类试样并展开整批，再生成交付包")
        check_design_media(desk, design)
        if set(current.approved) != set(current.signatures):
            stop("请先复核所有当前画面，再生成交付包")
        for key, proof in current.approved.items():
            proof_bytes(desk, key, proof)
        last = current.last
        removed = [key for key in (last.files if last else {}) if key not in current.signatures]
        if body.mode == "delta":
            if last is None:
                stop("请先生成完整包，再补发有变化的画面")
            if not current.changed and not removed:
                stop("本次没有画面变化，无需补发")
        all_names = package_names(design)
        names = {key: all_names[key] for key in current.signatures}
        if last is not None:
            for key in removed:
                names[key] = last.names.get(key, f"{key}.jpg")
        moved: dict[str, str] = {}
        if last is not None:
            for key in current.signatures:
                old_name = last.names.get(key)
                if key in last.files and old_name and old_name != names[key]:
                    moved[key] = old_name
        pack = Pack(
            id=body.request_id,
            version=current.revision,
            time=now_iso(),
            mode=body.mode,
            changed=list(current.changed),
            removed=removed,
            files=dict(current.approved),
            signatures=dict(current.signatures),
            names=names,
        )
        record = {"uid": uid, "request": request, "pack": pack.model_dump()}
        if moved:
            record["moved"] = moved
        desk.put(PACK, pack.id, record, 0, con)
        data = {
            "design": design.model_dump(),
            "approved": dict(current.approved),
            "last": pack.model_dump(),
        }
        return write(desk, uid, data, body.revision, con)


def packages(desk: Workdesk, uid: str) -> list[Pack]:
    with desk.session() as con:
        rows = con.execute(
            "SELECT body FROM entries WHERE kind=? AND json_extract(body,'$.uid')=? ORDER BY rowid DESC",
            (PACK, uid),
        ).fetchall()
    return [Pack.model_validate(json.loads(raw)["pack"]) for (raw,) in rows]


def _safe_archive_name(name: str) -> bool:
    if not name or name.startswith("/") or name.startswith("\\") or "\\" in name:
        return False
    if any(part in ("", ".", "..") for part in name.split("/")):
        return False
    if "\x00" in name or len(name) > 220:
        return False
    return name.lower().endswith(".jpg")


def _unique_paths(values: list[str]) -> list[str]:
    seen: set[str] = set()
    result: list[str] = []
    for value in values:
        folded = value.casefold()
        if folded not in seen:
            seen.add(folded)
            result.append(value)
    return result


def archive(desk: Workdesk, uid: str, pid: str) -> bytes:
    row = desk.get(PACK, pid)
    if not row or not isinstance(row.get("data"), dict) or row["data"].get("uid") != uid:
        missing("没有找到对应的交付包，请核对项目与包记录")
    record = row["data"]
    try:
        pack = Pack.model_validate(record.get("pack"))
    except (ValidationError, TypeError, ValueError):
        stop("交付包记录不完整或字段冲突，请重新核对后再下载")
    request = record.get("request")
    if not isinstance(request, dict):
        stop("交付包记录缺少请求信息，请重新核对")
    if pack.id != pid or request.get("request_id") != pid:
        stop("交付包编号与请求记录不一致，请重新核对")
    if request.get("mode") != pack.mode:
        stop("交付包模式与请求记录不一致，请重新核对")
    if request.get("revision") != pack.version:
        stop("交付包版本与请求记录不一致，请重新核对")
    if request.get("confirmed") is not True:
        stop("交付包请求缺少明确确认，请重新核对")
    saved = version(desk, uid, pack.version)
    if saved.revision != pack.version:
        stop("交付包版本历史不一致，请重新核对")
    design = saved.design
    recomputed = design.signatures()
    if recomputed != pack.signatures:
        stop("交付包签名与项目版本不一致，请重新核对后再下载")
    if set(pack.files) != set(pack.signatures) or saved.approved != pack.files:
        stop("交付包的成片清单与审批记录不一致，请重新打包")
    if set(pack.changed) - set(pack.signatures):
        stop("交付包的改动清单包含当前版本不存在的画面，请重新核对")
    if set(pack.changed) != set(saved.changed):
        stop("交付包的改动清单与打包前版本不一致，请重新核对")
    if pack.mode == "delta" and not pack.changed and not pack.removed:
        stop("补发包缺少改动与移除清单，请重新核对")
    if set(pack.removed) & set(pack.signatures):
        stop("交付包的移除项与当前画面冲突，请重新核对")
    if set(pack.names) != set(pack.signatures) | set(pack.removed):
        stop("交付包文件名清单与画面清单不一致，请重新核对")
    expected_names = package_names(design)
    current_names: list[str] = []
    for key in pack.signatures:
        name = pack.names.get(key)
        if not _safe_archive_name(name):
            stop("交付包文件名无效，请重新打包")
        if name.casefold() in RESERVED_ENTRIES:
            stop("交付包文件名复用了保留文件名，请重新打包")
        if name != expected_names.get(key):
            stop("交付包文件路径与该版本原稿不一致，已拒绝下载")
        current_names.append(name)
    if len({name.casefold() for name in current_names}) != len(current_names):
        stop("交付包中多个画面复用了同一文件名，请重新打包")
    removed_names: list[str] = []
    for key in pack.removed:
        try:
            model.split_slot(key)
        except ValueError:
            stop("交付包的移除项无效，请重新核对")
        if key not in pack.names:
            stop("交付包缺少移除项的文件路径，请重新核对")
        name = pack.names[key]
        if not _safe_archive_name(name):
            stop("交付包的移除项文件名无效，请重新核对")
        if name.casefold() in RESERVED_ENTRIES:
            stop("交付包移除项复用了保留文件名，请重新核对")
        removed_names.append(name)
    if len({name.casefold() for name in removed_names}) != len(removed_names):
        stop("交付包移除项复用了同一旧路径，请重新核对")
    moved: dict[str, str] = {}
    raw_moved = record.get("moved") or {}
    if not isinstance(raw_moved, dict):
        stop("交付包的路径变更记录无效，请重新核对")
    seen_moved_old: set[str] = set()
    for key, old_name in raw_moved.items():
        if (
            key not in pack.files
            or key not in pack.changed
            or not isinstance(old_name, str)
            or not _safe_archive_name(old_name)
            or old_name.casefold() in RESERVED_ENTRIES
            or old_name == pack.names.get(key)
            or old_name.casefold() in seen_moved_old
        ):
            stop("交付包的路径变更记录无效，请重新核对")
        seen_moved_old.add(old_name.casefold())
        moved[key] = old_name
    previous: Pack | None = saved.last
    previous_design = None
    if pack.mode == "delta" and previous is None:
        stop("补发包缺少上一次交付记录，请重新核对")
    if previous is None:
        if pack.removed or moved:
            stop("首个交付包不应包含移除项或旧路径记录，请重新核对")
    else:
        previous_state = version(desk, uid, previous.version)
        if (
            previous_state.revision != previous.version
            or previous_state.signatures != previous.signatures
            or previous_state.approved != previous.files
        ):
            stop("上一次交付版本历史不完整，无法核对本次移除与改动项")
        previous_design = previous_state.design
        expected_removed = set(previous.files) - set(pack.signatures)
        if set(pack.removed) != expected_removed:
            stop("交付包移除项与上一次交付不一致，请重新核对")
        for key in pack.removed:
            if pack.names.get(key) != previous.names.get(key):
                stop("交付包移除项的旧路径与上一次交付不一致，请重新核对")
        expected_moved = {
            key: previous.names.get(key)
            for key in pack.signatures
            if key in previous.files and previous.names.get(key) != pack.names.get(key)
        }
        if moved != expected_moved:
            stop("交付包路径变更记录与上一次交付不一致，请重新核对")

    current_folded = {name.casefold() for name in current_names}
    moved_old = _unique_paths(list(moved.values()))
    removed_old = _unique_paths(removed_names)
    all_old = _unique_paths([*moved_old, *removed_old])
    safe_remove = [name for name in all_old if name.casefold() not in current_folded]
    reused_old = [name for name in all_old if name.casefold() in current_folded]

    buf = io.BytesIO()
    table = io.StringIO()
    writer = csv.writer(table)
    writer.writerow(
        [
            "项目",
            "画面槽位",
            "货号",
            "商品",
            "外形",
            "画幅",
            "尺寸",
            "处理",
            "本包包含",
            "文件路径",
            "原路径",
            "旧路径说明",
            "SHA256",
        ]
    )
    included = 0
    with zipfile.ZipFile(buf, "w") as bundle:

        def put(name: str, content: bytes) -> None:
            bundle.writestr(zipfile.ZipInfo(name), content)

        for key, proof in pack.files.items():
            chosen = pack.mode == "full" or key in pack.changed
            raw = proof_bytes(desk, key, proof)
            if chosen:
                put(pack.names[key], raw)
                included += 1
            product = design.product_of_slot(key)
            _, fmt = model.split_slot(key)
            width, height = model.SIZES[fmt]
            old_path = moved.get(key, "")
            old_note = ""
            if old_path:
                old_note = (
                    "请勿删除：旧路径已被本次新成片使用"
                    if old_path.casefold() in current_folded
                    else "确认新图就位后可移除旧路径"
                )
            writer.writerow(
                [
                    _cell(design.name),
                    key,
                    _cell(product.sku),
                    _cell(product.name),
                    SHAPE_LABELS.get(product.shape, product.shape),
                    "方图" if fmt == "sq" else "竖版",
                    f"{width}×{height}",
                    "更新" if key in pack.changed else "沿用",
                    "是" if chosen else "否",
                    pack.names[key],
                    old_path,
                    old_note,
                    proof,
                ]
            )
        for key in pack.removed:
            try:
                old_product = (
                    previous_design.product_of_slot(key) if previous_design is not None else None
                )
            except ValueError:
                old_product = None
            if old_product is None:
                stop("移除项在上一版历史稿中找不到对应商品，请重新核对")
            _, fmt = model.split_slot(key)
            width, height = model.SIZES[fmt]
            old_name = pack.names[key]
            reused = old_name.casefold() in current_folded
            writer.writerow(
                [
                    _cell(design.name),
                    key,
                    _cell(old_product.sku),
                    _cell(old_product.name),
                    SHAPE_LABELS.get(old_product.shape, old_product.shape),
                    "方图" if fmt == "sq" else "竖版",
                    f"{width}×{height}",
                    "路径已被新图复用，请勿移除" if reused else "请核对移除",
                    "否",
                    old_name,
                    "",
                    "请勿删除：该路径已被本次新成片使用" if reused else "确认不再使用后可移除",
                    "",
                ]
            )
        put("交付清单.csv", table.getvalue().encode("utf-8-sig"))
        total_rows = len(pack.files) + len(pack.removed)
        if pack.removed:
            reuse_count = sum(1 for key in pack.files if key not in pack.changed)
            update_count = len(pack.files) - reuse_count
            summary = (
                f"本包含：{included} 张成片，清单共 {total_rows} 项（沿用 {reuse_count} 项"
                + (f"，更新 {update_count} 项" if update_count else "")
                + f"，移除 {len(pack.removed)} 项）"
            )
        else:
            summary = f"本包含：{included} 张成片，清单共 {len(pack.files)} 项"
        lines = [
            "替换说明",
            f"摄影棚项目：{design.name}",
            f"交付版本：{pack.version} · {pack.time} · {pack.mode}",
            summary,
            "",
            "请保留旧完整包与已交付原图；操作前先复制备份当前成片文件夹。",
            "完整包：请把本包解压到一个新的空目录中保存使用，按「交付清单.csv」核对后再使用；不要覆盖或删除旧的成片文件夹、旧包与已交付原图。",
            "补发包：先复制备份当前成片文件夹并保留原完整包；按清单只移除确认不再使用的旧路径，再把「本包包含=是」的新图按「文件路径」复制到副本；「处理=沿用」的文件保持不动，未列明或标记请勿删除的路径不要删除，避免误删新图或已交付原图。",
            "「处理=请核对移除」表示该画面已不在当前项目中；仅当其路径未被新成片复用时才可移除。",
            "「处理=路径已被新图复用，请勿移除」表示该旧路径现在是本次新成片的位置，请勿删除。",
            "所有图片均为本机画布导出的 JPEG 成片；外形为高瓶、矮罐、盒装，SHA256 可与清单逐项核对。",
        ]
        if safe_remove:
            lines.append("")
            lines.append("确认新图已复制到位后，可移除以下不再使用的旧路径：")
            for name in safe_remove:
                lines.append(f"- {name}")
        if reused_old:
            lines.append("")
            lines.append("以下旧路径已被本次新成片使用或仍在使用，请勿删除（避免误删新图或已交付原图）：")
            for name in reused_old:
                lines.append(f"- {name}")
        put("替换说明.txt", ("\n".join(lines) + "\n").encode("utf-8"))
    return buf.getvalue()


# ---------------------------------------------------------------------------
# Reusable scene sets. A set never stores products, and every revision keeps
# its own snapshot so existing projects stay on the revision they reference.


def kit_of(row: dict) -> Kit:
    data = row["data"]
    return Kit(
        id=row["id"],
        revision=row["revision"],
        updated=row["updated"],
        name=data["name"],
        scene=data["scene"],
    )


def kits(desk: Workdesk) -> list[Kit]:
    return [kit_of(row) for row in desk.recent(SET, 500)]


def save_kit(desk: Workdesk, uid: str, body: SetSave) -> Kit:
    check_scene_media(desk, body.scene)
    with desk.session(write=True) as con:
        row = desk.get(SET, uid, con)
        if body.revision == 0:
            if row:
                stop("该摄影棚场景编号已存在，请重新打开原场景")
        else:
            if not row:
                missing("没有找到该摄影棚场景")
            if row["revision"] != body.revision:
                stop("摄影棚场景已在其他窗口更新，请重新打开核对后再保存")
        data = {"name": body.name, "scene": body.scene.model_dump()}
        saved = desk.put(SET, uid, data, body.revision, con)
        snapshot = {
            "id": saved["id"],
            "revision": saved["revision"],
            "updated": saved["updated"],
            "name": data["name"],
            "scene": data["scene"],
        }
        desk.put(SET_HISTORY, _history_key(uid, saved["revision"]), snapshot, 0, con)
        return kit_of(saved)


def kit_version(desk: Workdesk, uid: str, revision: int) -> Kit:
    if revision < 1:
        missing("没有找到该摄影棚场景版本")
    record = desk.get(SET_HISTORY, _history_key(uid, revision))
    if not record:
        missing("没有找到该摄影棚场景版本")
    return Kit.model_validate(record["data"])

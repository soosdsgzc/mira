"""Build and re-open local ZIP files before publishing a single download reference."""
from __future__ import annotations

import os
import shutil
import unicodedata
import zipfile
from contextlib import nullcontext
from pathlib import Path
from typing import Callable

from app.core.errors import AppError
from app.core.timeutil import new_id
from app.services import delivery_layout as layout, templates
from app.services.delivery_types import DeliveryFile, DeliveryItem, DeliverySettings, MAX_BYTES
from app.services.workdesk import Workdesk

MANIFEST = "交付清单.csv"
FOLDER = "desk-v1/delivery-zips"


def archive(desk: Workdesk, uid: str) -> Path:
    return desk.sandbox.resolve_rel(f"{FOLDER}/{uid}.zip")


def member(item: DeliveryItem) -> str:
    return f"{item.folder}/{item.filename}"


def _verify(file: Path, items: list[DeliveryItem], settings: DeliverySettings) -> tuple[str, int]:
    expected = {member(i): i for i in items}
    with zipfile.ZipFile(file, "r") as stream:
        names = stream.namelist()
        if len(names) != len(items) + 1 or set(names) != {*expected, MANIFEST}:
            raise AppError(409, "INVALID_PACKAGE", "包内文件数量或名称与核对结果不一致")
        if stream.read(MANIFEST) != layout.manifest(items, settings):
            raise AppError(409, "INVALID_PACKAGE", "交付清单验证未通过")
        for path, item in expected.items():
            if stream.getinfo(path).file_size != item.size or layout.sha(stream.read(path)) != item.sha256:
                raise AppError(409, "INVALID_PACKAGE", "包内成片与核对结果不一致")
    return templates._sha256_file(file)


def _finish(desk: Workdesk, tmp: Path, name: str, product: int, items: list[DeliveryItem],
            settings: DeliverySettings, owned: list[Path]) -> DeliveryFile:
    digest, size = _verify(tmp, items, settings)
    if size > MAX_BYTES:
        raise AppError(413, "DELIVERY_LIMIT", "交付包超过 512 MB，请分批制作")
    file_id = tmp.stem.rsplit("-", 1)[-1]
    final = archive(desk, file_id)
    # Same volume, no overwrite. The references only become visible in the caller's DB transaction.
    os.link(tmp, final)
    owned.append(final)
    # Retain the temporary hard link as an ownership witness until the database commits.
    # On a forced quit it lets startup distinguish our unpublished ZIP from any user file.
    return DeliveryFile(
        id=file_id, sha256=digest, size=size, count=len(items), product=product,
        file_url=f"/api/v1/studio-batch/delivery-files/{file_id}/file",
        download_name=f"映造-{name}-{file_id[:8]}.zip",
    )


def validate_names(items: list[DeliveryItem]) -> None:
    names = {unicodedata.normalize("NFD", member(i)).casefold() for i in items}
    if len(names) != len(items):
        raise AppError(409, "NAME_COLLISION", "有重复文件名，请重新检查尺寸与商品")


def build(desk: Workdesk, delivery_id: str, title: str, settings: DeliverySettings,
          entries: list[dict], items: list[DeliveryItem], owned: list[Path],
          progress: Callable[[int], None]) -> list[DeliveryFile]:
    validate_names(items)
    directory = desk.sandbox.ensure_dir(FOLDER)
    by_id = {e["candidate_id"]: e for e in entries}
    groups: dict[int, list[DeliveryItem]] = {}
    for item in items:
        groups.setdefault(item.product, []).append(item)
    separate = len(groups) > 1
    required = sum(i.size + 640 for i in items) * (2 if separate else 1)
    if shutil.disk_usage(directory).free < required + 16 * 1024**2:
        raise AppError(507, "STORAGE_LOW", "本机可用空间不足，请清理磁盘或分批交付")

    def part(suffix: int) -> Path:
        tmp = desk.sandbox.resolve_rel(f"{FOLDER}/.{delivery_id}-{suffix}-{new_id()}.part")
        if tmp.exists():
            raise AppError(409, "DUPLICATE_PACKAGE", "包正在处理中，请从记录查看进度")
        owned.append(tmp)
        return tmp

    all_zip = part(0)
    outputs: list[DeliveryFile] = []
    done = 0
    with zipfile.ZipFile(all_zip, "x", compression=zipfile.ZIP_STORED) as combined:
        for group, rows in groups.items():
            target = part(group) if separate else None
            single = zipfile.ZipFile(target, "x", compression=zipfile.ZIP_STORED) if target else nullcontext()
            with single as product_zip:
                current_id, image = "", None
                for item in rows:
                    progress(done)
                    if current_id != item.candidate_id:
                        if image is not None:
                            image.close()
                        current_id = item.candidate_id
                        image = layout.read_source(desk, by_id[current_id])
                    assert image is not None
                    data = layout.encoded_match(image, item, settings)
                    combined.writestr(member(item), data)
                    if product_zip:
                        product_zip.writestr(member(item), data)
                    done += 1
                if product_zip:
                    product_zip.writestr(MANIFEST, layout.manifest(rows, settings))
                if image is not None:
                    image.close()
            if target:
                outputs.append(_finish(desk, target, rows[0].folder, group, rows, settings, owned))
        combined.writestr(MANIFEST, layout.manifest(items, settings))
    progress(done)
    label = layout.safe(title) or "交付"
    outputs.insert(0, _finish(desk, all_zip, f"{label}-{len(items)}张", 0, items, settings, owned))
    return outputs


def download(desk: Workdesk, file_id: str) -> tuple[DeliveryFile, Path]:
    row = desk.get("delivery_file", file_id)
    if not row:
        raise AppError(404, "DELIVERY_FILE_NOT_FOUND", "没有可下载的交付文件")
    meta = DeliveryFile.model_validate(row["data"])
    path = archive(desk, file_id)
    if not path.is_file():
        raise AppError(404, "DELIVERY_MISSING", "本机找不到这个包，请重新检查并打包")
    digest, size = templates._sha256_file(path)
    if meta.id != file_id or digest != meta.sha256 or size != meta.size:
        raise AppError(409, "DELIVERY_DAMAGED", "文件不完整或已更改，请重新交付")
    return meta, path


def photo(desk: Workdesk, file_id: str, item: DeliveryItem) -> bytes:
    # Validate one entry for preview. Downloads always validate the entire archive.
    try:
        with zipfile.ZipFile(archive(desk, file_id)) as source:
            path = member(item)
            if source.getinfo(path).file_size != item.size:
                raise ValueError()
            raw = source.read(path)
            if layout.sha(raw) != item.sha256:
                raise ValueError()
            return raw
    except (OSError, RuntimeError, KeyError, ValueError, zipfile.BadZipFile):
        raise AppError(409, "DELIVERY_DAMAGED", "本机成片读取失败，请重新交付") from None

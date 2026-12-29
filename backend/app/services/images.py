from __future__ import annotations

import hashlib
import io
import os
import struct
import uuid
import errno
from dataclasses import dataclass
from pathlib import Path

from PIL import Image, ImageOps, UnidentifiedImageError

from app.core.errors import AppError

try:
    from PIL import ImageCms
except Exception:  # pragma: no cover - Pillow 无 littlecms 时的降级
    ImageCms = None  # type: ignore[assignment]

ALLOWED_FORMATS: dict[str, tuple[str, str]] = {
    "PNG": ("image/png", "png"),
    "JPEG": ("image/jpeg", "jpg"),
    "WEBP": ("image/webp", "webp"),
}
MAX_IMAGE_EDGE = 12000


@dataclass(frozen=True)
class ImageInfo:
    fmt: str
    media_type: str
    ext: str
    width: int
    height: int


def inspect_image_bytes(data: bytes) -> ImageInfo:
    if not data:
        raise AppError(415, "INVALID_IMAGE", "空文件不是有效图片")
    try:
        with Image.open(io.BytesIO(data)) as img:
            fmt = (img.format or "").upper()
            if fmt not in ALLOWED_FORMATS:
                raise AppError(415, "UNSUPPORTED_FILE_TYPE", "仅支持 PNG / JPEG / WebP 图片")
            if getattr(img, "n_frames", 1) > 1:
                raise AppError(415, "UNSUPPORTED_FILE_TYPE", "不支持动图，请上传单张静态商品图")
            width, height = img.size
            if width <= 0 or height <= 0 or width > MAX_IMAGE_EDGE or height > MAX_IMAGE_EDGE:
                raise AppError(415, "INVALID_IMAGE", "图片尺寸超出支持范围")
            img.load()
    except AppError:
        raise
    except (UnidentifiedImageError, OSError, ValueError, Image.DecompressionBombError):
        raise AppError(415, "INVALID_IMAGE", "文件不是有效图片或已损坏")
    media_type, ext = ALLOWED_FORMATS[fmt]
    return ImageInfo(fmt=fmt, media_type=media_type, ext=ext, width=width, height=height)


def png_bytes(img: Image.Image) -> bytes:
    buf = io.BytesIO()
    img.save(buf, format="PNG")
    return buf.getvalue()


def open_png_bytes(data: bytes) -> Image.Image:
    try:
        img = Image.open(io.BytesIO(data))
        img.load()
        return img
    except Exception:
        raise AppError(500, "INVALID_IMAGE", "内部图片数据无效")


def atomic_write_bytes(path: Path, data: bytes, *, read_only: bool = False) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.parent / f".{path.name}.{uuid.uuid4().hex}.tmp"
    try:
        with open(tmp, "wb") as fh:
            fh.write(data)
            fh.flush()
            os.fsync(fh.fileno())
        os.replace(tmp, path)
        os.chmod(path, 0o444 if read_only else 0o644)
    except OSError as exc:
        try:
            if tmp.exists():
                tmp.unlink()
        except OSError:
            pass
        if exc.errno == errno.ENOSPC:
            raise AppError(507, "DISK_FULL", "磁盘空间不足，请清理空间后重试；已保留已有文件")
        raise AppError(500, "FILE_WRITE_FAILED", "文件写入失败，请稍后重试")
    except Exception:
        try:
            if tmp.exists():
                tmp.unlink()
        except OSError:
            pass
        raise


def sha256_bytes(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


def _srgb_icc_profile() -> bytes | None:
    if ImageCms is None:
        return None
    try:
        profile = ImageCms.createProfile("sRGB")
        data = ImageCms.ImageCmsProfile(profile).tobytes()
        # LittleCMS stamps this generated sRGB profile with the wall clock. Use a
        # fixed creation time for that unsigned built-in only, so exports remain
        # byte-identical across processes. Never modify a source image's profile.
        if data[36:40] == b"acsp" and data[84:100] == bytes(16):
            return data[:24] + struct.pack(">6H", 1970, 1, 1, 0, 0, 0) + data[36:]
        return data
    except Exception:
        return None


def save_export_png(src_path: Path, dest_path: Path, width: int, height: int) -> None:
    """把版本成图按渠道规格居中裁切缩放，输出 RGB sRGB PNG（原子写入）。"""
    try:
        with Image.open(src_path) as src:
            img = src.convert("RGB")
    except Exception:
        raise AppError(500, "EXPORT_FAILED", "读取版本成图失败")
    fitted = ImageOps.fit(img, (width, height), method=Image.Resampling.LANCZOS)
    buf = io.BytesIO()
    save_kwargs: dict[str, object] = {"format": "PNG", "optimize": False, "compress_level": 6}
    icc = _srgb_icc_profile()
    if icc:
        save_kwargs["icc_profile"] = icc
    try:
        fitted.save(buf, **save_kwargs)
    except Exception:
        raise AppError(500, "EXPORT_FAILED", "导出图片编码失败")
    atomic_write_bytes(dest_path, buf.getvalue())

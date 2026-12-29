from __future__ import annotations

import re
from pathlib import Path

from app.core.errors import AppError

_SAFE_NAME_RE = re.compile(r"^[\w.\-\u4e00-\u9fff]+$", re.UNICODE)


def sanitize_upload_filename(name: str | None, default: str = "image") -> str:
    """去掉路径与控制字符，只保留安全文件名（用户原始文件名仅作展示）。"""
    raw = (name or "").replace("\\", "/")
    base = raw.rsplit("/", 1)[-1]
    base = re.sub(r"[\x00-\x1f\x7f]", "", base)
    base = base.strip().strip(".")
    if not base or base in {".", ".."}:
        base = default
    base = re.sub(r"[^\w.\-\u4e00-\u9fff]", "_", base, flags=re.UNICODE)
    base = base.strip("._ ") or default
    return base[:120]


def validate_export_filename(name: str, default_slug: str) -> str:
    """校验用户提供的导出文件名；只允许项目 exports/ 下的单层 .png 文件名。"""
    cleaned = (name or "").strip()
    if not cleaned:
        cleaned = default_slug
    if any(ch in cleaned for ch in ("/", "\\", "\x00")) or ".." in cleaned:
        raise AppError(400, "PATH_NOT_ALLOWED", "导出文件名不能包含路径或上级目录")
    if not cleaned.lower().endswith(".png"):
        if "." in cleaned:
            raise AppError(400, "INVALID_FILENAME", "导出文件只支持 .png 后缀")
        cleaned += ".png"
    if len(cleaned) > 120:
        raise AppError(400, "INVALID_FILENAME", "导出文件名过长")
    stem = cleaned[:-4]
    if not stem or not _SAFE_NAME_RE.match(stem):
        raise AppError(400, "INVALID_FILENAME", "导出文件名包含不支持的字符")
    if stem in {".", ".."}:
        raise AppError(400, "PATH_NOT_ALLOWED", "非法导出文件名")
    return cleaned


class ProjectSandbox:
    """项目目录沙箱：所有相对路径必须解析在项目根目录内，防止路径穿越/符号链接逃逸。"""

    def __init__(self, root: Path):
        self.root = root.resolve()

    def resolve_rel(self, rel_path: str) -> Path:
        if not rel_path or not isinstance(rel_path, str):
            raise AppError(400, "PATH_NOT_ALLOWED", "路径不能为空")
        if rel_path.startswith("/") or rel_path.startswith("\\") or "\x00" in rel_path:
            raise AppError(400, "PATH_NOT_ALLOWED", "只允许项目内相对路径")
        candidate = self.root / rel_path
        resolved = candidate.resolve(strict=False)
        if resolved != self.root and not resolved.is_relative_to(self.root):
            raise AppError(400, "PATH_NOT_ALLOWED", "路径越出当前项目目录")
        return resolved

    def resolve_abs(self, path: Path) -> Path:
        resolved = path.resolve(strict=False)
        if resolved != self.root and not resolved.is_relative_to(self.root):
            raise AppError(400, "PATH_NOT_ALLOWED", "路径越出当前项目目录")
        return resolved

    def ensure_dir(self, rel_path: str) -> Path:
        target = self.resolve_rel(rel_path)
        target.mkdir(parents=True, exist_ok=True)
        return target

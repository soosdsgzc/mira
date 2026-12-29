from __future__ import annotations

import os
import platform
import re
import shutil
import subprocess
from pathlib import Path

from app.schemas.models import HardwareOut


def _sysctl(name: str) -> str | None:
    try:
        out = subprocess.run(
            ["sysctl", "-n", name],
            capture_output=True,
            text=True,
            timeout=3,
            check=False,
        )
        if out.returncode == 0 and out.stdout.strip():
            return out.stdout.strip()
    except Exception:
        return None
    return None


def tier_for_memory(total_memory_gb: float) -> dict[str, object]:
    """PRD 三档：入门 <32GB；标准 32–64GB（MVP 主适配）；旗舰 >64GB。"""
    if total_memory_gb < 32:
        return {
            "tier": "entry",
            "tier_label": "入门兼容档",
            "memory_redline_gb": 12.0,
            "recommended_quantization": "GGUF Q4_K_M + Tiled VAE + 串行",
        }
    if total_memory_gb <= 64:
        return {
            "tier": "standard",
            "tier_label": "标准档",
            "memory_redline_gb": 18.0,
            "recommended_quantization": "FP8 / GGUF Q8_0 主模型常驻，辅助模型按需加载",
        }
    return {
        "tier": "flagship",
        "tier_label": "旗舰档",
        "memory_redline_gb": 40.0,
        "recommended_quantization": "BF16 / 高精度，多模型常驻",
    }


def _available_memory_gb() -> float | None:
    """尽量从 vm_stat 读取可用内存（free + inactive + speculative）；失败返回 None。"""
    try:
        out = subprocess.run(
            ["vm_stat"],
            capture_output=True,
            text=True,
            timeout=3,
            check=False,
        )
        if out.returncode != 0:
            return None
        page_size_match = re.search(r"page size of (\d+) bytes", out.stdout)
        page_size = int(page_size_match.group(1)) if page_size_match else 16384
        values: dict[str, int] = {}
        for line in out.stdout.splitlines():
            m = re.match(r"(.+?):\s+(\d+)\.", line)
            if m:
                values[m.group(1).strip()] = int(m.group(2))
        pages = (
            values.get("Pages free", 0)
            + values.get("Pages inactive", 0)
            + values.get("Pages speculative", 0)
        )
        if pages <= 0:
            return None
        return round(pages * page_size / (1024**3), 2)
    except Exception:
        return None


def detect_hardware(data_dir: Path | None = None) -> HardwareOut:
    system = platform.system()
    machine = platform.machine()
    chip = _sysctl("machdep.cpu.brand_string") or _sysctl("hw.model") or "Unknown"
    model = _sysctl("hw.model")
    memsize_raw = _sysctl("hw.memsize")
    if memsize_raw and memsize_raw.isdigit():
        total_memory_gb = round(int(memsize_raw) / (1024**3), 2)
    else:
        try:
            total_memory_gb = round(os.sysconf("SC_PHYS_PAGES") * os.sysconf("SC_PAGE_SIZE") / (1024**3), 2)
        except Exception:
            total_memory_gb = 32.0
    try:
        disk_free_gb = round(shutil.disk_usage(data_dir or Path.home()).free / (1024**3), 2)
    except Exception:
        disk_free_gb = 0.0
    tier_info = tier_for_memory(total_memory_gb)
    return HardwareOut(
        platform="macOS" if system == "Darwin" else system,
        architecture=machine,
        chip=chip,
        model=model,
        total_memory_gb=total_memory_gb,
        available_memory_gb=_available_memory_gb(),
        disk_free_gb=disk_free_gb,
        temperature_c=None,
        tier=tier_info["tier"],  # type: ignore[arg-type]
        tier_label=str(tier_info["tier_label"]),
        memory_redline_gb=float(tier_info["memory_redline_gb"]),
        recommended_quantization=str(tier_info["recommended_quantization"]),
        supports_apple_silicon=(system == "Darwin" and machine == "arm64"),
        temperature_capability="unavailable（标准系统命令无温度读数，预留接口）",
    )

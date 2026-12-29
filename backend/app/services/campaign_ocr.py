"""Run Apple's Vision on normalized pixels. No filenames or image content in logs."""
from __future__ import annotations

import io
import json
import os
import subprocess
import sys
import tempfile
import threading
from functools import lru_cache
from pathlib import Path

from PIL import Image

from app.core.errors import AppError
from app.services.campaign_types import Recognized, VisionLine

LANGUAGES = {"zh": "zh-Hans", "en": "en-US", "ja": "ja-JP", "ko": "ko-KR",
             "fr": "fr-FR", "de": "de-DE", "es": "es-ES"}
_lock = threading.Lock()


@lru_cache(maxsize=1)
def _binary() -> tuple[Path, tempfile.TemporaryDirectory | None]:
    if getattr(sys, "frozen", False):
        return Path(sys._MEIPASS) / "mira-vision", None
    # In development use a private process directory; never run a cached user-supplied path.
    folder = tempfile.TemporaryDirectory(prefix="mira-vision-")
    exe = Path(folder.name) / "mira-vision"
    build = Path(__file__).resolve().parents[3] / "scripts" / "build-vision.sh"
    subprocess.run(["/bin/bash", str(build), str(exe)], check=True, timeout=45,
                   capture_output=True, env={"PATH": "/usr/bin:/bin", "HOME": os.environ.get("HOME", folder.name)})
    return exe, folder


def recognize(image: Image.Image, language: str = "zh") -> Recognized:
    if sys.platform != "darwin" or language not in LANGUAGES:
        raise AppError(503, "OCR_UNAVAILABLE", "当前环境不支持该语言的本机识别，可直接框选改字")
    if not _lock.acquire(timeout=8):
        raise AppError(409, "OCR_BUSY", "本机正在识别其他图片，请稍后再试")
    try:
        program, _ = _binary()
        src = image.convert("RGBA")
        src.thumbnail((3200, 3200), Image.Resampling.LANCZOS)
        clean = Image.new("RGB", src.size, "white")
        clean.paste(src, mask=src.getchannel("A"))
        buff = io.BytesIO()
        clean.save(buff, "PNG", compress_level=1)
        proc = subprocess.run([str(program), LANGUAGES[language]], input=buff.getvalue(), check=True,
                              capture_output=True, timeout=80,
                              env={"PATH": "/usr/bin:/bin", "HOME": os.path.expanduser("~")})
        raw = json.loads(proc.stdout)
        if not isinstance(raw, list) or len(raw) > 160:
            raise ValueError()
        found = [VisionLine.model_validate(line) for line in raw]
        found.sort(key=lambda line: (round(line.box.y, 2), line.box.x))
        return Recognized(engine="Apple Vision", lines=found)
    except (OSError, ValueError, subprocess.SubprocessError):
        raise AppError(503, "OCR_UNAVAILABLE", "本机文字识别暂不可用，原图已保留。请直接框选，或稍后再试") from None
    finally:
        _lock.release()

def isolate(image: Image.Image) -> Image.Image | None:
    """Use only a confident, single-instance Vision mask from this Mac. Never supply RGB to output."""
    if sys.platform != "darwin" or min(image.size) < 80 or max(image.size)>2000:
        return None
    if not _lock.acquire(timeout=6):
        return None
    try:
        program,_ = _binary()
        clean=image.convert("RGB")
        clean.info.clear()
        buff=io.BytesIO()
        clean.save(buff,"PNG",compress_level=1)
        out=subprocess.run([str(program),"--foreground"],input=buff.getvalue(),check=True,
                           capture_output=True,timeout=16,
                           env={"PATH":"/usr/bin:/bin","HOME":os.path.expanduser("~")})
        w,h=image.size
        if len(out.stdout)!=w*h:
            return None
        mask=Image.frombytes("L",image.size,out.stdout)
        hist=mask.histogram()
        area=sum(hist[128:])
        if not .01*w*h<area<.91*w*h or sum(hist[230:])<.7*area:
            return None
        return mask
    except (OSError,ValueError,subprocess.SubprocessError):
        return None
    finally:
        _lock.release()

from __future__ import annotations

import hashlib
import io
from abc import ABC, abstractmethod
from typing import Any

from PIL import Image, ImageDraw

from app.core.config import Settings
from app.core.errors import AppError
from app.schemas.models import AnalysisResult
from app.services.images import png_bytes
from app.services.studio import mock_scene, open_product, relight_local, separate
from app.services.knowledge import load_prompt_templates


class ModelOOMError(Exception):
    """模型显存/统一内存不足，触发 OOM 三级降级状态机。"""


class ModelNotReadyError(Exception):
    """local 模式但真实本地模型未就绪（禁止静默退回 mock）。"""


class ModelTimeoutError(Exception):
    """云端模型 API 请求超时（触发有限重试后转为 MODEL_TIMEOUT）。"""


class ModelAdapter(ABC):
    """本地模型适配接口：阶段 2-1 由 MockModelAdapter 实现，阶段 2-2 接真实本地模型。"""

    name: str = "base"

    def configure_degradation(self, level: int) -> None:
        """真实适配器按等级调整推理参数（卸载闲置模型/Tiled VAE/降分辨率）；Mock 记录等级。"""
        return None

    def reset_usage(self) -> None:
        return None

    def consume_usage(self) -> list[dict[str, Any]]:
        return []

    @abstractmethod
    def analyze_product_image(
        self,
        *,
        image_bytes: bytes,
        filename: str,
        scene_description: str | None = None,
    ) -> AnalysisResult: ...

    @abstractmethod
    def extract_product_mask(self, *, image_bytes: bytes) -> tuple[bytes, dict[str, Any]]: ...

    @abstractmethod
    def generate_product_image(
        self,
        *,
        image_bytes: bytes,
        mask_bytes: bytes | None,
        prompt: str,
        mode: str,
        seed: int | None,
        width: int,
        height: int,
    ) -> tuple[bytes, dict[str, Any]]: ...

    @abstractmethod
    def relight_image(
        self,
        *,
        image_bytes: bytes,
        light_direction: str,
        intensity: float,
    ) -> tuple[bytes, dict[str, Any]]: ...

    @abstractmethod
    def upscale_image(
        self,
        *,
        image_bytes: bytes,
        target: str,
        max_edge_2k: int,
        max_edge_4k: int,
    ) -> tuple[bytes, dict[str, Any]]: ...


class MockModelAdapter(ModelAdapter):
    """确定性 mock 适配器：生成带 MOCK 水印的本机合成图，绝不冒充真实模型输出。"""

    name = "mock"

    def __init__(self, settings: Settings):
        self.settings = settings
        self.templates = load_prompt_templates()
        self.degradation_level = 0

    def configure_degradation(self, level: int) -> None:
        self.degradation_level = max(0, min(3, int(level)))

    @staticmethod
    def _open_rgb(image_bytes: bytes) -> Image.Image:
        try:
            img = Image.open(io.BytesIO(image_bytes))
            img.load()
            return img.convert("RGB")
        except Exception:
            raise AppError(422, "INVALID_IMAGE", "商品图数据无效")

    def _draw_mock_label(self, img: Image.Image) -> None:
        if img.width < 48 or img.height < 24:
            return
        draw = ImageDraw.Draw(img)
        text = "MOCK" if self.degradation_level <= 0 else f"MOCK L{self.degradation_level}"
        try:
            bbox = draw.textbbox((0, 0), text)
            tw, th = bbox[2] - bbox[0], bbox[3] - bbox[1]
            pad = 4
            box = (6, 6, 6 + tw + pad * 2, 6 + th + pad * 2)
            draw.rectangle(box, fill=(20, 20, 20))
            draw.text((6 + pad, 6 + pad - bbox[1]), text, fill=(255, 255, 255))
        except Exception:
            pass

    @staticmethod
    def _average_color(img: Image.Image) -> tuple[int, int, int]:
        small = img.resize((1, 1), Image.Resampling.BILINEAR)
        pixel = small.getpixel((0, 0))
        if isinstance(pixel, int):
            return (pixel, pixel, pixel)
        return (int(pixel[0]), int(pixel[1]), int(pixel[2]))

    def analyze_product_image(
        self,
        *,
        image_bytes: bytes,
        filename: str,
        scene_description: str | None = None,
    ) -> AnalysisResult:
        img = self._open_rgb(image_bytes)
        # No visual model is running. Never fabricate a classification or confidence.
        category, material = "商品", "保留原有材质"
        avg = self._average_color(img)
        colors = [
            "#%02x%02x%02x" % avg,
            "#%02x%02x%02x" % tuple(max(0, c - 30) for c in avg),
        ]
        confidence = 0.0
        scene = (scene_description or "").strip() or "极简大理石台面，柔和窗光"
        templates = self.templates.get("templates", {})
        prompt_zh = str(templates.get("generate_prompt_zh", "")).format(
            category=category, material=material, angle="正面", scene=scene
        )
        prompt_en = str(templates.get("generate_prompt_en", "")).format(
            category="product", material="original finish", angle="reference", scene="studio setting"
        )
        return AnalysisResult(
            category=category,
            material=material,
            angle="正面",
            colors=colors,
            confidence=confidence,
            prompt_zh=prompt_zh,
            prompt_en=prompt_en,
            attributes=["本机模拟", "未调用视觉模型"],
            adapter=self.name,
            degradation_level=self.degradation_level,
        )

    def extract_product_mask(self, *, image_bytes: bytes) -> tuple[bytes, dict[str, Any]]:
        img = open_product(image_bytes)
        width, height = img.size
        item = separate(img)
        mask = item.mask
        coverage = round(sum(i * n for i, n in enumerate(mask.histogram())) / (255 * width * height), 4)
        bbox = item.bbox
        meta = {
            "adapter": self.name,
            "mock": True,
            "width": width,
            "height": height,
            "coverage": coverage,
            "bbox": list(bbox),
            "separation": item.method,
            "degradation_level": self.degradation_level,
        }
        return png_bytes(mask), meta

    def generate_product_image(
        self,
        *,
        image_bytes: bytes,
        mask_bytes: bytes | None,
        prompt: str,
        mode: str,
        seed: int | None,
        width: int,
        height: int,
    ) -> tuple[bytes, dict[str, Any]]:
        src = open_product(image_bytes, limit=2400)
        prompt_digest = hashlib.sha256(prompt.encode("utf-8")).hexdigest()
        actual_seed = int(seed) if seed is not None else int(prompt_digest[:8], 16)
        width = max(64, min(int(width), 2048))
        height = max(64, min(int(height), 2048))
        canvas, scene = mock_scene(src, mask_bytes, prompt, (width, height))
        self._draw_mock_label(canvas)
        meta = {
            "adapter": self.name,
            "mock": True,
            "mode": mode,
            "seed": actual_seed,
            "studio_scene": scene,
            "width": width,
            "height": height,
            "steps": 6 if mode == "draft" else 24,
            "prompt_len": len(prompt),
            "prompt_sha256": prompt_digest[:12],
            "degradation_level": self.degradation_level,
        }
        return png_bytes(canvas), meta

    def relight_image(
        self,
        *,
        image_bytes: bytes,
        light_direction: str,
        intensity: float,
    ) -> tuple[bytes, dict[str, Any]]:
        img = self._open_rgb(image_bytes)
        clamped = max(0.0, min(1.0, float(intensity)))
        img = relight_local(img, light_direction, clamped)
        self._draw_mock_label(img)
        meta = {
            "adapter": self.name,
            "mock": True,
            "light_direction": light_direction[:32],
            "intensity": round(clamped, 3),
            "width": img.width,
            "height": img.height,
            "degradation_level": self.degradation_level,
        }
        return png_bytes(img), meta


    def upscale_image(
        self,
        *,
        image_bytes: bytes,
        target: str,
        max_edge_2k: int,
        max_edge_4k: int,
    ) -> tuple[bytes, dict[str, Any]]:
        img = self._open_rgb(image_bytes)
        input_width, input_height = img.size
        target_edge = max_edge_2k if target == "2K" else max_edge_4k
        longest = max(input_width, input_height)
        scale = max(1.0, target_edge / float(max(1, longest)))
        new_width = max(1, int(round(input_width * scale)))
        new_height = max(1, int(round(input_height * scale)))
        if scale > 1.0:
            img = img.resize((new_width, new_height), Image.Resampling.LANCZOS)
        self._draw_mock_label(img)
        meta = {
            "adapter": self.name,
            "mock": True,
            "target": target,
            "input_width": input_width,
            "input_height": input_height,
            "width": img.width,
            "height": img.height,
            "degradation_level": self.degradation_level,
        }
        return png_bytes(img), meta


class UnavailableModelAdapter(ModelAdapter):
    """local 模式下的占位适配器：真实适配器未实现/模型未就绪时拒绝推理，绝不静默退回 mock。"""

    name = "unavailable"

    def __init__(self, reason: str = "真实本地模型未就绪（阶段 2-2 待模型权重与适配器实现）"):
        self.reason = reason

    def _fail(self) -> None:
        raise ModelNotReadyError(self.reason)

    def analyze_product_image(self, **kwargs) -> AnalysisResult:  # type: ignore[override]
        self._fail()
        raise AssertionError("unreachable")

    def extract_product_mask(self, *, image_bytes: bytes) -> tuple[bytes, dict[str, Any]]:
        self._fail()
        raise AssertionError("unreachable")

    def generate_product_image(self, **kwargs) -> tuple[bytes, dict[str, Any]]:  # type: ignore[override]
        self._fail()
        raise AssertionError("unreachable")

    def relight_image(self, **kwargs) -> tuple[bytes, dict[str, Any]]:  # type: ignore[override]
        self._fail()
        raise AssertionError("unreachable")

    def upscale_image(self, **kwargs) -> tuple[bytes, dict[str, Any]]:  # type: ignore[override]
        self._fail()
        raise AssertionError("unreachable")

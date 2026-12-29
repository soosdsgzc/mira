from __future__ import annotations

import base64
import hashlib
import io
import json
import re
from typing import Any
from urllib.parse import urlparse

import httpx
from PIL import Image

from app.core.config import Settings
from app.schemas.models import AnalysisResult
from app.services.images import png_bytes
from app.services.model_adapter import (
    ModelAdapter,
    ModelNotReadyError,
    ModelOOMError,
    ModelTimeoutError,
)


class CloudApiError(Exception):
    def __init__(self, message: str, status_code: int = 0):
        super().__init__(message)
        self.status_code = status_code


class CloudApiModelAdapter(ModelAdapter):
    """OpenAI 兼容协议的云端模型适配器（阶段 2-2 / D16）。

    - VLM 分析走 base_url + api_vlm_path（OpenAI chat/completions 图像输入格式）；
    - 图像编辑/生成走 image_base_url + api_image_edit_path（OpenAI images/edits multipart）；
    - 支持 VLM 与图像模型使用不同服务商/Key（APP_MODEL_API_IMAGE_*）；
    - 永远不把 API Key / 响应原文写入异常消息或日志。
    """

    name = "cloud_api"

    def __init__(self, settings: Settings):
        self.settings = settings
        self.provider = (settings.api_provider or "openai_compatible").strip()
        self.base_url = (settings.api_base_url or "").strip().rstrip("/")
        self.api_key = (settings.api_key or "").strip()
        self.image_base_url = (settings.api_image_base_url or self.base_url).strip().rstrip("/")
        self.image_key = (settings.api_image_key or self.api_key).strip()
        self.vlm_model = (settings.api_vlm_model or "").strip()
        self.image_model = (settings.api_image_model or "").strip()
        self.mask_model = (settings.api_mask_model or self.image_model).strip()
        self.relight_model = (settings.api_relight_model or self.image_model).strip()
        self.upscale_model = (settings.api_upscale_model or self.image_model).strip()
        self.timeout = max(1.0, float(settings.api_timeout_seconds or 120.0))
        self.templates = load_prompt_templates_safe()
        self._pending_usage: list[dict[str, Any]] = []
        if not (self.base_url and self.api_key and self.vlm_model):
            raise ModelNotReadyError("云端模型 API 未配置完整（BASE_URL / KEY / VLM_MODEL）")

    def reset_usage(self) -> None:
        self._pending_usage = []

    def consume_usage(self) -> list[dict[str, Any]]:
        events = list(self._pending_usage)
        self._pending_usage = []
        return events

    def _require_image(self) -> None:
        missing: list[str] = []
        if not self.image_model:
            missing.append("APP_MODEL_API_IMAGE_MODEL")
        if not self.image_base_url:
            missing.append("APP_MODEL_API_IMAGE_BASE_URL 或 APP_MODEL_API_BASE_URL")
        if not self.image_key:
            missing.append("APP_MODEL_API_IMAGE_KEY 或 APP_MODEL_API_KEY")
        if missing:
            raise ModelNotReadyError("图像模型 API 未配置：" + "、".join(missing))

    @staticmethod
    def _headers(api_key: str, *, json_body: bool) -> dict[str, str]:
        headers = {"Authorization": f"Bearer {api_key}", "Accept": "application/json"}
        if json_body:
            headers["Content-Type"] = "application/json"
        return headers

    def _request_json(
        self,
        method: str,
        *,
        base_url: str,
        path: str,
        api_key: str,
        json_body: dict[str, Any] | None = None,
        files: dict[str, Any] | None = None,
        data: dict[str, Any] | None = None,
    ) -> dict[str, Any]:
        url = f"{base_url.rstrip('/')}/{path.lstrip('/')}"
        headers = self._headers(api_key, json_body=(files is None and data is None))
        try:
            with httpx.Client(timeout=self.timeout, follow_redirects=False) as client:
                response = client.request(
                    method, url, headers=headers, json=json_body, files=files, data=data
                )
        except httpx.TimeoutException as exc:
            raise ModelTimeoutError("云端模型 API 请求超时") from exc
        except httpx.HTTPError as exc:
            raise CloudApiError(f"云端模型 API 网络错误：{type(exc).__name__}") from exc
        if response.status_code >= 400:
            err_code = ""
            try:
                err_body = response.json()
                if isinstance(err_body, dict):
                    err_obj = err_body.get("error") if isinstance(err_body.get("error"), dict) else err_body
                    if isinstance(err_obj, dict):
                        err_code = str(err_obj.get("code") or err_obj.get("type") or "")[:60]
            except Exception:
                err_code = ""
            raise CloudApiError(
                f"云端模型 API 返回 HTTP {response.status_code}"
                + (f"（{err_code}）" if err_code else ""),
                status_code=response.status_code,
            )
        try:
            payload = response.json()
        except ValueError as exc:
            raise CloudApiError("云端模型 API 返回非 JSON") from exc
        if not isinstance(payload, dict):
            raise CloudApiError("云端模型 API 返回格式不正确")
        return payload

    def _download_image(self, url: str) -> bytes:
        if not url.startswith(("http://", "https://")):
            raise CloudApiError("云端返回的图片地址不合法")
        headers: dict[str, str] = {}
        try:
            if urlparse(url).netloc == urlparse(self.image_base_url).netloc:
                headers["Authorization"] = f"Bearer {self.image_key}"
        except Exception:
            pass
        try:
            with httpx.Client(timeout=self.timeout, follow_redirects=True) as client:
                response = client.get(url, headers=headers)
        except httpx.TimeoutException as exc:
            raise ModelTimeoutError("下载云端图片超时") from exc
        except httpx.HTTPError as exc:
            raise CloudApiError(f"下载云端图片失败：{type(exc).__name__}") from exc
        if response.status_code >= 400 or not response.content or len(response.content) > 50 * 1024 * 1024:
            raise CloudApiError("下载云端图片失败")
        return response.content

    def _extract_image_bytes(self, payload: dict[str, Any]) -> bytes:
        items = payload.get("data")
        if not isinstance(items, list) or not items or not isinstance(items[0], dict):
            raise CloudApiError("云端图像响应缺少 data")
        item = items[0]
        encoded = item.get("b64_json") or item.get("image_base64") or item.get("base64")
        if isinstance(encoded, str) and encoded.strip():
            raw = encoded.strip()
            if raw.startswith("data:") and "," in raw:
                raw = raw.split(",", 1)[1]
            try:
                data = base64.b64decode(raw)
            except Exception as exc:
                raise CloudApiError("云端图像 base64 解码失败") from exc
            if data:
                return data
        url = item.get("url")
        if isinstance(url, str) and url.strip():
            return self._download_image(url.strip())
        content_url = item.get("content_url")
        if isinstance(content_url, str) and content_url.strip():
            return self._download_image(content_url.strip())
        raise CloudApiError("云端图像响应既无 b64_json 也无 url")

    @staticmethod
    def _image_mime(data: bytes) -> str:
        try:
            with Image.open(io.BytesIO(data)) as img:
                fmt = (img.format or "PNG").upper()
        except Exception:
            fmt = "PNG"
        return {"PNG": "image/png", "JPEG": "image/jpeg", "WEBP": "image/webp"}.get(fmt, "image/png")

    @staticmethod
    def _to_png(data: bytes, *, keep_alpha: bool) -> tuple[bytes, Image.Image]:
        try:
            img = Image.open(io.BytesIO(data))
            img.load()
        except Exception as exc:
            raise CloudApiError("云端返回的不是有效图片") from exc
        if keep_alpha:
            rgba = img.convert("RGBA")
            return png_bytes(rgba), rgba
        if img.mode == "RGBA":
            background = Image.new("RGB", img.size, (255, 255, 255))
            background.paste(img, mask=img.getchannel("A"))
            img = background
        elif img.mode != "RGB":
            img = img.convert("RGB")
        return png_bytes(img), img

    def _images_edit(
        self,
        *,
        image_bytes: bytes,
        mask_bytes: bytes | None,
        prompt: str,
        model: str,
        size: str | None = None,
    ) -> bytes:
        self._require_image()
        files: dict[str, Any] = {"image": ("input.png", image_bytes, "image/png")}
        data: dict[str, Any] = {
            "model": model,
            "prompt": prompt,
            "n": "1",
            "response_format": "b64_json",
            "output_format": "png",
        }
        if size:
            data["size"] = size
        path = self.settings.api_image_edit_path or "/images/edits"
        try:
            payload = self._request_json(
                "POST",
                base_url=self.image_base_url,
                path=path,
                api_key=self.image_key,
                files=files,
                data=data,
            )
        except CloudApiError as exc:
            if exc.status_code == 400 and "response_format" in data:
                data2 = {k: v for k, v in data.items() if k != "response_format"}
                payload = self._request_json(
                    "POST",
                    base_url=self.image_base_url,
                    path=path,
                    api_key=self.image_key,
                    files=files,
                    data=data2,
                )
            else:
                raise
        raw = self._extract_image_bytes(payload)
        self._pending_usage.append(
            {
                "kind": "image",
                "provider": self.provider,
                "model": model,
                "image_units": 1,
                "prompt_tokens": 0,
                "completion_tokens": 0,
            }
        )
        return raw

    @staticmethod
    def _extract_text(content: Any) -> str:
        if isinstance(content, str):
            return content
        if isinstance(content, list):
            parts: list[str] = []
            for item in content:
                if isinstance(item, dict):
                    if isinstance(item.get("text"), str):
                        parts.append(item["text"])
                    elif item.get("type") == "text" and isinstance(item.get("content"), str):
                        parts.append(item["content"])
                elif isinstance(item, str):
                    parts.append(item)
            return "\n".join(parts)
        return str(content)

    @staticmethod
    def _parse_json_object(text: str) -> dict[str, Any]:
        cleaned = text.strip()
        if cleaned.startswith("```"):
            cleaned = re.sub(r"^```[A-Za-z0-9_-]*\s*", "", cleaned)
            cleaned = re.sub(r"\s*```$", "", cleaned)
        match = re.search(r"\{.*\}", cleaned, re.S)
        if match:
            cleaned = match.group(0)
        try:
            obj = json.loads(cleaned)
        except Exception as exc:
            raise CloudApiError("云端视觉模型输出不是合法 JSON") from exc
        if not isinstance(obj, dict):
            raise CloudApiError("云端视觉模型输出不是 JSON 对象")
        return obj

    def analyze_product_image(
        self,
        *,
        image_bytes: bytes,
        filename: str,
        scene_description: str | None = None,
    ) -> AnalysisResult:
        mime = self._image_mime(image_bytes)
        data_url = f"data:{mime};base64,{base64.b64encode(image_bytes).decode('ascii')}"
        system_prompt = (
            "你是端侧 AI Studio 的电商视觉分析助手。只输出一个严格 JSON 对象，"
            "不要 Markdown 代码块或解释文字。字段：category, material, angle, colors(数组),"
            " confidence(0到1的数字), prompt_zh, prompt_en, attributes(数组)。"
            "禁止编造品牌、功效或不可见属性；不确定时降低 confidence。"
        )
        user_text = (
            f"请识别这张商品图并扩写电商主图提示词。场景描述：{scene_description or '无'}。"
            f"文件名：{filename[:120]}。"
        )
        body: dict[str, Any] = {
            "model": self.vlm_model,
            "messages": [
                {"role": "system", "content": system_prompt},
                {
                    "role": "user",
                    "content": [
                        {"type": "text", "text": user_text},
                        {"type": "image_url", "image_url": {"url": data_url}},
                    ],
                },
            ],
            "temperature": 0.2,
            "response_format": {"type": "json_object"},
        }
        path = self.settings.api_vlm_path or "/chat/completions"
        try:
            payload = self._request_json(
                "POST",
                base_url=self.base_url,
                path=path,
                api_key=self.api_key,
                json_body=body,
            )
        except CloudApiError as exc:
            if exc.status_code == 400 and "response_format" in body:
                body2 = {k: v for k, v in body.items() if k != "response_format"}
                payload = self._request_json(
                    "POST",
                    base_url=self.base_url,
                    path=path,
                    api_key=self.api_key,
                    json_body=body2,
                )
            else:
                raise
        choices = payload.get("choices")
        usage = payload.get("usage") if isinstance(payload.get("usage"), dict) else {}
        try:
            prompt_tokens = int(usage.get("prompt_tokens") or 0)
            completion_tokens = int(usage.get("completion_tokens") or 0)
        except (TypeError, ValueError):
            prompt_tokens, completion_tokens = 0, 0
        self._pending_usage.append(
            {
                "kind": "vlm",
                "provider": self.provider,
                "model": self.vlm_model,
                "image_units": 0,
                "prompt_tokens": prompt_tokens,
                "completion_tokens": completion_tokens,
            }
        )
        if not isinstance(choices, list) or not choices:
            raise CloudApiError("云端视觉模型响应缺少 choices")
        message = choices[0].get("message") if isinstance(choices[0], dict) else None
        if not isinstance(message, dict):
            raise CloudApiError("云端视觉模型响应缺少 message")
        text = self._extract_text(message.get("content"))
        obj = self._parse_json_object(text)
        try:
            colors = [str(c) for c in obj.get("colors", []) if str(c).strip()]
            attributes = [str(a) for a in obj.get("attributes", []) if str(a).strip()]
            return AnalysisResult(
                category=str(obj["category"]).strip(),
                material=str(obj["material"]).strip(),
                angle=str(obj.get("angle") or "正面").strip(),
                colors=colors or ["#808080"],
                confidence=float(obj["confidence"]),
                prompt_zh=str(obj["prompt_zh"]).strip(),
                prompt_en=str(obj["prompt_en"]).strip(),
                attributes=attributes,
                adapter="cloud_api",
            )
        except Exception as exc:
            raise CloudApiError("云端视觉模型输出结构校验失败") from exc

    def extract_product_mask(self, *, image_bytes: bytes) -> tuple[bytes, dict[str, Any]]:
        self._require_image()
        try:
            with Image.open(io.BytesIO(image_bytes)) as src:
                in_w, in_h = src.size
        except Exception as exc:
            raise CloudApiError("待抠图商品图数据无效") from exc
        prompt = (
            "精确抠出图中商品主体，保持商品原有外观、Logo、包装文字与像素不变，去除全部背景；"
            "必须输出带透明通道的 PNG（RGBA）：背景 alpha=0 完全透明，主体 alpha=255 完全不透明；"
            "不要输出白色/纯色背景，不要添加任何新物体、阴影或文字。"
        )
        raw = self._images_edit(
            image_bytes=image_bytes,
            mask_bytes=None,
            prompt=prompt,
            model=self.mask_model,
            size=None,
        )
        result = self._mask_from_alpha(raw, in_w, in_h)
        if result is None:
            # 部分上游模型调用会返回不透明图；再用黑白蒙版提示重试一次（仍由云端真实模型产出）
            bw_prompt = (
                "生成一张与输入图片构图完全一致的黑白蒙版图：商品主体内部填充纯白色(#FFFFFF)，"
                "背景全部填充纯黑色(#000000)，只保留商品轮廓，不要任何灰阶、渐变、阴影、纹理、文字或装饰，"
                "不要改变商品位置与大小；输出 PNG。"
            )
            raw_bw = self._images_edit(
                image_bytes=image_bytes,
                mask_bytes=None,
                prompt=bw_prompt,
                model=self.mask_model,
                size=None,
            )
            result = self._mask_from_bw(raw_bw, in_w, in_h)
        if result is None:
            raise CloudApiError("云端返回图片无法提取有效蒙版（透明通道与黑白蒙版均不可用）")
        return result

    @staticmethod
    def _mask_meta(
        mask: Image.Image,
        in_w: int,
        in_h: int,
        *,
        adapter_meta: dict[str, Any],
        source: str,
    ) -> tuple[bytes, dict[str, Any]] | None:
        histogram = mask.histogram()
        total = max(1, in_w * in_h)
        coverage = round(histogram[255] / float(total), 4)
        if coverage <= 0.0 or coverage >= 0.999:
            return None
        bbox = mask.getbbox() or (0, 0, 0, 0)
        meta = {
            **adapter_meta,
            "width": in_w,
            "height": in_h,
            "coverage": coverage,
            "bbox": list(bbox),
            "mask_source": source,
        }
        return png_bytes(mask), meta

    def _mask_from_alpha(
        self, raw: bytes, in_w: int, in_h: int
    ) -> tuple[bytes, dict[str, Any]] | None:
        try:
            _, rgba = self._to_png(raw, keep_alpha=True)
            alpha = rgba.getchannel("A")
            hist = alpha.histogram()
            opaque_ratio = sum(hist[128:]) / float(max(1, rgba.width * rgba.height))
            if opaque_ratio <= 0.001 or opaque_ratio >= 0.999:
                return None
            alpha_resized = alpha.resize((in_w, in_h), Image.Resampling.LANCZOS)
            mask = alpha_resized.point(lambda v: 255 if v >= 128 else 0)
        except Exception:
            return None
        return self._mask_meta(
            mask,
            in_w,
            in_h,
            adapter_meta={
                "adapter": "cloud_api",
                "mock": False,
                "provider": self.provider,
                "model": self.mask_model,
            },
            source="alpha",
        )

    def _mask_from_bw(
        self, raw: bytes, in_w: int, in_h: int
    ) -> tuple[bytes, dict[str, Any]] | None:
        try:
            img = Image.open(io.BytesIO(raw)).convert("L")
            img.load()
            resized = img.resize((in_w, in_h), Image.Resampling.LANCZOS)
            mask = resized.point(lambda v: 255 if v >= 128 else 0)
        except Exception:
            return None
        return self._mask_meta(
            mask,
            in_w,
            in_h,
            adapter_meta={
                "adapter": "cloud_api",
                "mock": False,
                "provider": self.provider,
                "model": self.mask_model,
            },
            source="black_white",
        )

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
        self._require_image()
        final_prompt = (
            f"电商商品主图：{prompt}。保持商品主体外观、Logo 与包装文字不变，"
            "严格保留场景描述中的背景与环境元素，不要替换或删除场景，"
            "真实商业布光与接触阴影；输出 PNG。"
        )
        raw = self._images_edit(
            image_bytes=image_bytes,
            mask_bytes=mask_bytes,
            prompt=final_prompt,
            model=self.image_model,
            size=f"{max(64, min(width, 2048))}x{max(64, min(height, 2048))}",
        )
        png, img = self._to_png(raw, keep_alpha=False)
        prompt_digest = hashlib.sha256(prompt.encode("utf-8")).hexdigest()
        actual_seed = int(seed) if seed is not None else int(prompt_digest[:8], 16)
        meta = {
            "adapter": "cloud_api",
            "mock": False,
            "provider": self.provider,
            "model": self.image_model,
            "mode": mode,
            "seed": actual_seed,
            "width": img.width,
            "height": img.height,
            "prompt_len": len(prompt),
            "prompt_sha256": prompt_digest[:12],
        }
        return png, meta

    def relight_image(
        self,
        *,
        image_bytes: bytes,
        light_direction: str,
        intensity: float,
    ) -> tuple[bytes, dict[str, Any]]:
        self._require_image()
        prompt = (
            f"对输入商品成图进行重打光与光影融合：光源方向 {light_direction}，强度 {intensity}；"
            "严格保持输入图片的背景、场景元素、构图、配色和商品位置完全不变，"
            "不要更换或移除背景，不要改成纯白背景；只调整光线方向、接触阴影与环境反光，"
            "保持商品主体外观与文字不变；输出 PNG。"
        )
        raw = self._images_edit(
            image_bytes=image_bytes,
            mask_bytes=None,
            prompt=prompt,
            model=self.relight_model,
            size=None,
        )
        png, img = self._to_png(raw, keep_alpha=False)
        meta = {
            "adapter": "cloud_api",
            "mock": False,
            "provider": self.provider,
            "model": self.relight_model,
            "light_direction": light_direction[:32],
            "intensity": round(max(0.0, min(1.0, float(intensity))), 3),
            "width": img.width,
            "height": img.height,
        }
        return png, meta

    def upscale_image(
        self,
        *,
        image_bytes: bytes,
        target: str,
        max_edge_2k: int,
        max_edge_4k: int,
    ) -> tuple[bytes, dict[str, Any]]:
        self._require_image()
        edge = max_edge_2k if target == "2K" else max_edge_4k
        try:
            with Image.open(io.BytesIO(image_bytes)) as src:
                in_w, in_h = src.size
        except Exception as exc:
            raise CloudApiError("待超分图片数据无效") from exc
        scale = max(1.0, edge / float(max(1, in_w, in_h)))
        out_w = max(1, int(round(in_w * scale)))
        out_h = max(1, int(round(in_h * scale)))
        # Qwen Image 2.1 尺寸约束：总像素 262144–4194304，边长比例保持
        max_pixels = 4194304
        if out_w * out_h > max_pixels:
            shrink = (max_pixels / float(out_w * out_h)) ** 0.5
            out_w = max(1, int(out_w * shrink))
            out_h = max(1, int(out_h * shrink))
        min_pixels = 262144
        if out_w * out_h < min_pixels:
            grow = (min_pixels / float(out_w * out_h)) ** 0.5
            out_w = max(1, int(round(out_w * grow)))
            out_h = max(1, int(round(out_h * grow)))
        prompt = (
            f"将输入图片做商业级超分辨率放大到 {target}（目标约 {out_w}x{out_h}px），"
            "严格保持输入图片的背景、场景元素、构图和配色不变，不要重新设计或替换背景；"
            "只提升清晰度，保持商品主体、Logo、文字与材质纹理清晰不变；输出 PNG。"
        )
        raw = self._images_edit(
            image_bytes=image_bytes,
            mask_bytes=None,
            prompt=prompt,
            model=self.upscale_model,
            size=f"{out_w}x{out_h}",
        )
        png, img = self._to_png(raw, keep_alpha=False)
        meta = {
            "adapter": "cloud_api",
            "mock": False,
            "provider": self.provider,
            "model": self.upscale_model,
            "target": target,
            "width": img.width,
            "height": img.height,
        }
        return png, meta


def load_prompt_templates_safe() -> dict[str, Any]:
    try:
        from app.services.knowledge import load_prompt_templates

        return load_prompt_templates()
    except Exception:
        return {}

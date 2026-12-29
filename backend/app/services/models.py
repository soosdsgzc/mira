from __future__ import annotations

import hashlib
import json
from pathlib import Path
from typing import Any

from app.core.config import Settings
from app.schemas.models import ModelEntryOut, ModelStatusOut
from app.services.knowledge import KNOWLEDGE_DIR

DEFAULT_MANIFEST_PATH = KNOWLEDGE_DIR / "model_manifest.json"
_SHA_CACHE: dict[tuple[str, int, int], str] = {}


def _sha256_file(path: Path) -> str:
    st = path.stat()
    key = (str(path), st.st_size, st.st_mtime_ns)
    cached = _SHA_CACHE.get(key)
    if cached:
        return cached
    digest = hashlib.sha256()
    with open(path, "rb") as fh:
        for chunk in iter(lambda: fh.read(1024 * 1024), b""):
            digest.update(chunk)
    value = digest.hexdigest()
    _SHA_CACHE[key] = value
    return value


def _resolve_model_path(model_dir: Path, rel: str) -> Path | None:
    if not isinstance(rel, str) or not rel.strip():
        return None
    if rel.startswith("/") or rel.startswith("\\") or "\\" in rel or "\x00" in rel:
        return None
    parts = Path(rel).parts
    if any(part == ".." for part in parts):
        return None
    try:
        root = model_dir.resolve()
        candidate = (root / rel).resolve(strict=False)
    except OSError:
        return None
    if candidate != root and not candidate.is_relative_to(root):
        return None
    return candidate


class ModelRegistry:
    """读取模型清单并检查本地模型文件（存在性/大小/sha256）；不发起任何网络请求。"""

    def __init__(self, settings: Settings):
        self.settings = settings

    def _manifest_path(self) -> Path:
        return self.settings.model_manifest_path or DEFAULT_MANIFEST_PATH

    def _load_manifest(self) -> tuple[dict[str, Any] | None, str | None]:
        path = self._manifest_path()
        try:
            data = json.loads(path.read_text(encoding="utf-8"))
        except FileNotFoundError:
            return None, "模型清单文件不存在"
        except (OSError, ValueError):
            return None, "模型清单解析失败"
        if not isinstance(data, dict) or not isinstance(data.get("models"), list):
            return None, "模型清单格式不合法（缺少 models 数组）"
        return data, None

    def status(self, *, verify_checksums: bool = True) -> ModelStatusOut:
        if self.settings.model_mode in {"local", "api"}:
            mode = self.settings.model_mode
        else:
            mode = "mock"
        mock_mode = mode == "mock"
        model_dir = self.settings.model_dir
        model_dir_configured = model_dir is not None
        model_dir_exists = bool(model_dir is not None and model_dir.is_dir())
        if mode == "api":
            base_url = (self.settings.api_base_url or "").strip()
            api_key = (self.settings.api_key or "").strip()
            image_base_url = (self.settings.api_image_base_url or base_url).strip()
            image_key = (self.settings.api_image_key or api_key).strip()
            provider = (self.settings.api_provider or "openai_compatible").strip()
            api_models = {
                "vlm": self.settings.api_vlm_model or "",
                "image": self.settings.api_image_model or "",
                "mask": self.settings.api_mask_model or self.settings.api_image_model or "",
                "relight": self.settings.api_relight_model or self.settings.api_image_model or "",
                "upscale": self.settings.api_upscale_model or self.settings.api_image_model or "",
            }
            api_problems: list[str] = []
            if provider != "openai_compatible":
                api_problems.append(f"暂不支持的 API 协议：{provider}（当前支持 openai_compatible）")
            if not base_url:
                api_problems.append("未配置 APP_MODEL_API_BASE_URL")
            elif not (base_url.startswith("http://") or base_url.startswith("https://")):
                api_problems.append("APP_MODEL_API_BASE_URL 必须以 http:// 或 https:// 开头")
            if not api_key:
                api_problems.append("未配置 APP_MODEL_API_KEY（请填写 backend/.env，不要把 Key 发到对话里）")
            if not api_models["vlm"]:
                api_problems.append("未配置 APP_MODEL_API_VLM_MODEL")
            if not api_models["image"]:
                api_problems.append("未配置 APP_MODEL_API_IMAGE_MODEL（图像类工具不可用）")
            if api_models["image"]:
                if not image_base_url:
                    api_problems.append("未配置图像模型 API 的 BASE_URL（APP_MODEL_API_IMAGE_BASE_URL 或 APP_MODEL_API_BASE_URL）")
                elif not (image_base_url.startswith("http://") or image_base_url.startswith("https://")):
                    api_problems.append("图像模型 API 的 BASE_URL 必须以 http:// 或 https:// 开头")
                if not image_key:
                    api_problems.append("未配置图像模型 API 的 KEY（APP_MODEL_API_IMAGE_KEY 或 APP_MODEL_API_KEY）")
            api_configured = not api_problems
            vlm_ready = bool(base_url and api_key and api_models["vlm"])
            return ModelStatusOut(
                mode="api",
                adapter="cloud_api" if vlm_ready else "unavailable",
                mock_mode=False,
                ready=api_configured,
                real_models_ready=api_configured,
                model_dir_configured=model_dir_configured,
                model_dir_exists=model_dir_exists,
                manifest_path_configured=self.settings.model_manifest_path is not None,
                manifest_version=None,
                api_provider=provider,
                api_base_url_configured=bool(base_url),
                api_key_configured=bool(api_key),
                api_image_base_url_configured=bool(image_base_url),
                api_image_key_configured=bool(image_key),
                api_models=api_models,
                models=[],
                blocked_reasons=api_problems,
                note="当前为 api 模式：模型推理经后端调用云端模型 API（推理所需商品图/提示词会发送给服务商，请确认已获用户同意并遵守预算上限）"
                if api_configured
                else "当前为 api 模式但配置不完整：请检查 blocked_reasons（不会静默退回 mock）",
            )
        data, manifest_error = self._load_manifest()
        blocked: list[str] = []
        models: list[ModelEntryOut] = []
        manifest_version: str | None = None
        if manifest_error:
            blocked.append(manifest_error)
        if data is not None:
            manifest_version = str(data.get("schema_version")) if data.get("schema_version") is not None else None
            for raw in data.get("models", []):
                if not isinstance(raw, dict):
                    continue
                model_id = str(raw.get("id") or "unknown")
                display_name = str(raw.get("display_name") or model_id)
                role = str(raw.get("role") or "")
                required = bool(raw.get("required", True))
                license_text = raw.get("license")
                tier_quantization = {
                    str(k): str(v) for k, v in (raw.get("tier_quantization") or {}).items()
                }
                files = raw.get("files") or []
                files_total = len(files) if isinstance(files, list) else 0
                files_ok = 0
                problems: list[str] = []
                checksums_verified = True
                if not isinstance(files, list) or files_total == 0:
                    status = "not_configured"
                    problems.append("未配置模型文件清单")
                    checksums_verified = False
                elif not model_dir_configured or not model_dir_exists:
                    status = "missing"
                    problems.append("未配置或不存在 APP_MODEL_DIR")
                    checksums_verified = False
                else:
                    missing_any = False
                    corrupt_any = False
                    for spec in files:
                        if not isinstance(spec, dict):
                            corrupt_any = True
                            problems.append("文件条目格式不合法")
                            checksums_verified = False
                            continue
                        rel = str(spec.get("relative_path") or "")
                        path = _resolve_model_path(model_dir, rel)
                        if path is None:
                            corrupt_any = True
                            problems.append(f"非法相对路径：{rel}")
                            checksums_verified = False
                            continue
                        if not path.is_file():
                            missing_any = True
                            problems.append(f"缺少文件：{rel}")
                            checksums_verified = False
                            continue
                        expected_size = spec.get("size_bytes")
                        if expected_size is not None:
                            try:
                                size_ok = int(expected_size) == path.stat().st_size
                            except (TypeError, ValueError):
                                size_ok = False
                            if not size_ok:
                                corrupt_any = True
                                problems.append(f"文件大小不符：{rel}")
                                checksums_verified = False
                                continue
                        expected_sha = spec.get("sha256")
                        if expected_sha:
                            if verify_checksums:
                                if _sha256_file(path) != str(expected_sha).lower():
                                    corrupt_any = True
                                    problems.append(f"校验和不符：{rel}")
                                    checksums_verified = False
                                    continue
                            else:
                                checksums_verified = False
                        else:
                            checksums_verified = False
                        files_ok += 1
                    if corrupt_any:
                        status = "corrupt"
                    elif missing_any:
                        status = "missing"
                    elif files_ok == files_total:
                        status = "ok"
                        if not checksums_verified:
                            problems.append("存在未提供 sha256 或未校验的文件")
                    else:
                        status = "corrupt"
                if required and status != "ok":
                    blocked.append(f"必需模型 {model_id} 未就绪（{status}）")
                if required and status == "ok" and not checksums_verified:
                    blocked.append(f"必需模型 {model_id} 校验信息不完整（需要 sha256 并完成校验）")
                models.append(
                    ModelEntryOut(
                        id=model_id,
                        display_name=display_name,
                        role=role,
                        required=required,
                        license=str(license_text) if license_text is not None else None,
                        tier_quantization=tier_quantization,
                        files_total=files_total,
                        files_ok=files_ok,
                        checksums_verified=checksums_verified,
                        status=status,  # type: ignore[arg-type]
                        problems=problems,
                    )
                )
        required_models = [model for model in models if model.required]
        real_models_ready = (
            data is not None
            and manifest_error is None
            and len(required_models) > 0
            and all(model.status == "ok" and model.checksums_verified for model in required_models)
        )
        if mode == "local":
            # 阶段 2-1 尚未实现真实本地推理适配器；即使文件齐全也不悄悄退回 mock
            blocked.append("真实本地模型适配器尚未实现（阶段 2-2 待接入）")
            adapter = "unavailable"
            ready = False
        else:
            adapter = "mock"
            ready = True
        # 去重保持顺序
        dedup_blocked: list[str] = []
        for item in blocked:
            if item not in dedup_blocked:
                dedup_blocked.append(item)
        if mock_mode:
            note = "当前为 mock 模式：按原商品和预设背景合成带 MOCK 标记的示意图，不调用云端模型"
        else:
            note = "当前为 local 模式：真实本地模型适配器尚未实现（阶段 2-2），推理请求会被拒绝，不会静默退回 mock"
        return ModelStatusOut(
            mode=mode,  # type: ignore[arg-type]
            adapter=adapter,
            mock_mode=mock_mode,
            ready=ready,
            real_models_ready=real_models_ready,
            model_dir_configured=model_dir_configured,
            model_dir_exists=model_dir_exists,
            manifest_path_configured=self.settings.model_manifest_path is not None,
            manifest_version=manifest_version,
            models=models,
            blocked_reasons=dedup_blocked,
            note=note,
        )

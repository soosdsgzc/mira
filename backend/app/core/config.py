from __future__ import annotations

import os
import secrets
from dataclasses import dataclass
from pathlib import Path

PRODUCT_ROOT = Path(__file__).resolve().parents[3]
BACKEND_ROOT = Path(__file__).resolve().parents[2]


def _load_dotenv() -> None:
    """读取 backend/.env（若存在）作为环境变量默认值；不覆盖已设置的环境变量，不打印内容。"""
    env_path = BACKEND_ROOT / ".env"
    if not env_path.is_file():
        return
    try:
        lines = env_path.read_text(encoding="utf-8").splitlines()
    except OSError:
        return
    for raw_line in lines:
        line = raw_line.strip()
        if not line or line.startswith("#") or "=" not in line:
            continue
        key, value = line.split("=", 1)
        key = key.strip()
        if key.startswith("export "):
            key = key[len("export "):].strip()
        value = value.strip()
        if len(value) >= 2 and value[0] == value[-1] and value[0] in {"'", '"'}:
            value = value[1:-1]
        if key and key not in os.environ:
            os.environ[key] = value


_load_dotenv()


def _env_bool(name: str, default: bool) -> bool:
    raw = os.getenv(name)
    if raw is None or raw.strip() == "":
        return default
    return raw.strip().lower() in {"1", "true", "yes", "on"}


def _env_int(name: str, default: int) -> int:
    raw = os.getenv(name)
    if raw is None or raw.strip() == "":
        return default
    try:
        return int(raw.strip())
    except ValueError:
        return default


@dataclass
class Settings:
    data_dir: Path
    auth_token: str
    host: str = "127.0.0.1"
    port: int = 8765
    max_upload_bytes: int = 20 * 1024 * 1024
    scheduler_enabled: bool = True
    scheduler_poll_ms: int = 50
    mock_upscale_2k_edge: int = 2048
    mock_upscale_4k_edge: int = 3840
    mock_step_delay_ms: int = 0
    model_timeout_seconds: float = 120.0
    model_mode: str = "mock"
    model_dir: Path | None = None
    model_manifest_path: Path | None = None
    api_provider: str = "openai_compatible"
    api_base_url: str | None = None
    api_key: str | None = None
    api_image_base_url: str | None = None
    api_image_key: str | None = None
    api_vlm_model: str = "qwen-vl-max"
    api_image_model: str = ""
    api_mask_model: str = ""
    api_relight_model: str = ""
    api_upscale_model: str = ""
    api_vlm_path: str = "/chat/completions"
    api_image_generate_path: str = "/images/generations"
    api_image_edit_path: str = "/images/edits"
    api_timeout_seconds: float = 120.0
    monthly_budget_cny: float = 200.0
    cost_per_image_cny: float = 0.25
    cost_per_1k_input_tokens_cny: float = 0.002
    cost_per_1k_output_tokens_cny: float = 0.008

    @property
    def db_path(self) -> Path:
        return self.data_dir / "app.db"

    @property
    def projects_dir(self) -> Path:
        return self.data_dir / "projects"

    def ensure_dirs(self) -> None:
        self.data_dir.mkdir(parents=True, exist_ok=True)
        self.projects_dir.mkdir(parents=True, exist_ok=True)

    @classmethod
    def from_env(
        cls,
        *,
        data_dir: str | Path | None = None,
        auth_token: str | None = None,
        host: str | None = None,
        port: int | None = None,
        scheduler_enabled: bool | None = None,
        max_upload_bytes: int | None = None,
        model_mode: str | None = None,
        model_dir: str | Path | None = None,
        model_manifest_path: str | Path | None = None,
        api_provider: str | None = None,
        api_base_url: str | None = None,
        api_key: str | None = None,
        api_image_base_url: str | None = None,
        api_image_key: str | None = None,
        api_vlm_model: str | None = None,
        api_image_model: str | None = None,
        api_mask_model: str | None = None,
        api_relight_model: str | None = None,
        api_upscale_model: str | None = None,
    ) -> "Settings":
        if data_dir is None:
            raw_dir = os.getenv("APP_DATA_DIR", "").strip()
            resolved_dir = Path(raw_dir).expanduser().resolve() if raw_dir else PRODUCT_ROOT / "data"
        else:
            resolved_dir = Path(data_dir).expanduser().resolve()

        token = auth_token if auth_token is not None else os.getenv("APP_AUTH_TOKEN", "").strip()
        if not token:
            token = secrets.token_urlsafe(32)
        mode = (model_mode if model_mode is not None else os.getenv("APP_MODEL_MODE", "mock")).strip().lower()
        if mode not in {"mock", "local", "api"}:
            mode = "mock"
        raw_model_dir = model_dir if model_dir is not None else os.getenv("APP_MODEL_DIR", "").strip()
        resolved_model_dir = (
            Path(raw_model_dir).expanduser().resolve()
            if raw_model_dir not in (None, "")
            else None
        )
        raw_manifest = (
            model_manifest_path
            if model_manifest_path is not None
            else os.getenv("APP_MODEL_MANIFEST", "").strip()
        )
        resolved_manifest = (
            Path(raw_manifest).expanduser().resolve()
            if raw_manifest not in (None, "")
            else None
        )

        def _pick(explicit: str | None, env_name: str, default: str = "") -> str:
            value = explicit if explicit is not None else os.getenv(env_name, default)
            return (value or "").strip()

        return cls(
            data_dir=resolved_dir,
            auth_token=token,
            host=host or os.getenv("APP_HOST", "127.0.0.1").strip() or "127.0.0.1",
            port=port if port is not None else _env_int("APP_PORT", 8765),
            max_upload_bytes=(
                max_upload_bytes
                if max_upload_bytes is not None
                else _env_int("APP_MAX_UPLOAD_BYTES", 20 * 1024 * 1024)
            ),
            scheduler_enabled=(
                scheduler_enabled
                if scheduler_enabled is not None
                else _env_bool("APP_SCHEDULER_ENABLED", True)
            ),
            scheduler_poll_ms=max(5, _env_int("APP_SCHEDULER_POLL_MS", 50)),
            mock_upscale_2k_edge=max(64, _env_int("APP_MOCK_UPSCALE_2K_EDGE", 2048)),
            mock_upscale_4k_edge=max(64, _env_int("APP_MOCK_UPSCALE_4K_EDGE", 3840)),
            mock_step_delay_ms=max(0, _env_int("APP_MOCK_STEP_DELAY_MS", 0)),
            model_timeout_seconds=max(1.0, float(os.getenv("APP_MODEL_TIMEOUT_SECONDS", "120") or "120")),
            model_mode=mode,
            model_dir=resolved_model_dir,
            model_manifest_path=resolved_manifest,
            api_provider=_pick(api_provider, "APP_MODEL_API_PROVIDER", "openai_compatible") or "openai_compatible",
            api_base_url=_pick(api_base_url, "APP_MODEL_API_BASE_URL") or None,
            api_key=_pick(api_key, "APP_MODEL_API_KEY") or None,
            api_image_base_url=_pick(api_image_base_url, "APP_MODEL_API_IMAGE_BASE_URL") or None,
            api_image_key=_pick(api_image_key, "APP_MODEL_API_IMAGE_KEY") or None,
            api_vlm_model=_pick(api_vlm_model, "APP_MODEL_API_VLM_MODEL", "qwen-vl-max") or "qwen-vl-max",
            api_image_model=_pick(api_image_model, "APP_MODEL_API_IMAGE_MODEL"),
            api_mask_model=_pick(api_mask_model, "APP_MODEL_API_MASK_MODEL"),
            api_relight_model=_pick(api_relight_model, "APP_MODEL_API_RELIGHT_MODEL"),
            api_upscale_model=_pick(api_upscale_model, "APP_MODEL_API_UPSCALE_MODEL"),
            api_vlm_path=_pick(None, "APP_MODEL_API_VLM_PATH", "/chat/completions") or "/chat/completions",
            api_image_generate_path=_pick(None, "APP_MODEL_API_IMAGE_GENERATE_PATH", "/images/generations") or "/images/generations",
            api_image_edit_path=_pick(None, "APP_MODEL_API_IMAGE_EDIT_PATH", "/images/edits") or "/images/edits",
            api_timeout_seconds=max(1.0, float(os.getenv("APP_MODEL_API_TIMEOUT_SECONDS", "120") or "120")),
            monthly_budget_cny=max(0.0, float(os.getenv("APP_MONTHLY_BUDGET_CNY", "200") or "200")),
            cost_per_image_cny=max(0.0, float(os.getenv("APP_COST_PER_IMAGE_CNY", "0.25") or "0.25")),
            cost_per_1k_input_tokens_cny=max(0.0, float(os.getenv("APP_COST_PER_1K_INPUT_TOKENS_CNY", "0.002") or "0.002")),
            cost_per_1k_output_tokens_cny=max(0.0, float(os.getenv("APP_COST_PER_1K_OUTPUT_TOKENS_CNY", "0.008") or "0.008")),
        )

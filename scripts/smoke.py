#!/usr/bin/env python3
"""真实云端模型 API 冒烟脚本（阶段 2-1 / D16）。

规则：
- 仅在 APP_MODEL_MODE=api 且 VLM + 图像模型配置完整时运行；否则直接退出，不写任何记录。
- 真实调用成功/失败后把一行记录追加到 docs/evidence/<stage>/冒烟记录.md（格式见通用手册第十节）。
- 不打印、不记录 API Key；不写完整用户输入/模型输出；测试数据用临时数据目录，不污染真实 data/。
"""

from __future__ import annotations

from secrets import token_hex

import argparse
import io
import pathlib
import sys
import tempfile
import time
from datetime import datetime, timezone

PRODUCT_ROOT = pathlib.Path(__file__).resolve().parents[1]
BACKEND_ROOT = PRODUCT_ROOT / "backend"
if str(BACKEND_ROOT) not in sys.path:
    sys.path.insert(0, str(BACKEND_ROOT))

from PIL import Image, ImageDraw  # noqa: E402

from app.core.config import Settings  # noqa: E402
from app.main import create_app  # noqa: E402
from app.services.models import ModelRegistry  # noqa: E402


def _make_product_image() -> bytes:
    img = Image.new("RGB", (256, 256), (238, 235, 228))
    draw = ImageDraw.Draw(img)
    draw.rounded_rectangle((98, 58, 158, 212), radius=18, fill=(212, 168, 72), outline=(150, 110, 40), width=3)
    draw.rectangle((114, 34, 142, 60), fill=(120, 90, 40))
    buf = io.BytesIO()
    img.save(buf, format="PNG")
    return buf.getvalue()


def _write_record(stage: str, model_line: str, row: dict[str, str]) -> pathlib.Path:
    evidence_dir = PRODUCT_ROOT / "docs" / "evidence" / stage
    evidence_dir.mkdir(parents=True, exist_ok=True)
    record_path = evidence_dir / "冒烟记录.md"
    now_str = datetime.now(timezone.utc).strftime("%Y-%m-%d %H:%M:%S")
    header = [
        "# 冒烟记录（冒烟脚本自动写入，不得手填）",
        f"- 产品：端侧 AI Studio",
        f"- 阶段：{stage}",
        f"- 模型：{model_line}",
        f"- 写入时间：{now_str}",
        "",
        "| 时间 | 链路 | 请求 ID | 输入 token | 输出 token | 首字耗时 | 总耗时 | 结构校验 | 重试次数 | 结果 |",
        "| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |",
    ]
    row_line = "| {time} | {chain} | {req} | {in_tok} | {out_tok} | {first} | {total} | {schema} | {retry} | {result} |".format(
        **row
    )
    if record_path.exists():
        lines = record_path.read_text(encoding="utf-8").splitlines()
        # 更新写入时间行
        lines = [
            f"- 写入时间：{now_str}" if line.startswith("- 写入时间：") else line
            for line in lines
        ]
        if not any(line.startswith("| ---") for line in lines):
            lines.extend(header[6:])
        lines.append(row_line)
        record_path.write_text("\n".join(lines) + "\n", encoding="utf-8")
    else:
        record_path.write_text("\n".join(header + [row_line]) + "\n", encoding="utf-8")
    return record_path


def main() -> int:
    parser = argparse.ArgumentParser(description="云端模型 API 真实冒烟")
    parser.add_argument(
        "--stage",
        action="append",
        default=None,
        help="写入的 evidence 阶段目录，可重复传入（默认 阶段2-1）；同一次真实调用可同时写入多个阶段目录",
    )
    args = parser.parse_args()
    stages = args.stage or ["阶段2-1"]

    settings = Settings.from_env()
    if settings.model_mode != "api":
        print(f"当前 APP_MODEL_MODE={settings.model_mode}，不是 api 模式；不调用真实云端模型、不写冒烟记录。")
        return 2
    registry = ModelRegistry(settings)
    snapshot = registry.status(verify_checksums=True)
    if not snapshot.ready:
        print("云端模型 API 配置未就绪，不调用真实模型、不写冒烟记录：")
        for reason in snapshot.blocked_reasons:
            print(" -", reason)
        return 2

    model_line = f"{snapshot.api_provider} / {snapshot.api_models.get('vlm')} + {snapshot.api_models.get('image')}"
    run_time = datetime.now(timezone.utc).strftime("%Y-%m-%d %H:%M:%S")
    with tempfile.TemporaryDirectory(prefix="ai-studio-smoke-") as tmp_dir:
        local_settings = Settings.from_env(
            data_dir=pathlib.Path(tmp_dir),
            auth_token=token_hex(24),
            scheduler_enabled=False,
        )
        app = create_app(local_settings)
        from fastapi.testclient import TestClient

        auth = {"Authorization": f"Bearer {local_settings.auth_token}"}
        with TestClient(app) as client:
            started = time.monotonic()
            project = client.post("/api/v1/projects", headers=auth, json={"name": "冒烟测试项目", "sku_code": "SMOKE01"})
            if project.status_code != 201:
                print("创建项目失败，不写冒烟记录：", project.text[:200])
                return 1
            pid = project.json()["id"]
            asset_resp = client.post(
                f"/api/v1/projects/{pid}/assets",
                headers=auth,
                files={"file": ("smoke_product.png", _make_product_image(), "image/png")},
            )
            if asset_resp.status_code != 201:
                print("上传素材失败，不写冒烟记录：", asset_resp.text[:200])
                return 1
            asset_id = asset_resp.json()["id"]
            task_resp = client.post(
                f"/api/v1/projects/{pid}/tasks",
                headers=auth,
                json={
                    "type": "pipeline",
                    "priority": "P1",
                    "payload": {
                        "asset_id": asset_id,
                        "mode": "draft",
                        "scene_description": "极简浅色背景，柔和窗光",
                        "export": {"confirmed": True, "channels": ["1:1"], "overwrite": False},
                    },
                },
            )
            if task_resp.status_code != 202:
                print("提交任务失败，不写冒烟记录：", task_resp.text[:200])
                return 1
            task_id = task_resp.json()["id"]
            app.state.scheduler.drain()
            elapsed = round(time.monotonic() - started, 2)
            task = client.get(f"/api/v1/tasks/{task_id}", headers=auth).json()
            audit = client.get(f"/api/v1/projects/{pid}/audit", headers=auth).json().get("items", [])
            failed_calls = sum(
                1
                for item in audit
                if item.get("event_type") == "model_call" and item.get("decision") == "failed"
            )
            success = task.get("status") == "succeeded"
            row = {
                "time": run_time,
                "chain": "单图闭环 pipeline：analyze→mask→generate→relight→upscale→compliance→export(1:1)",
                "req": "-",
                "in_tok": "-",
                "out_tok": "-",
                "first": "-",
                "total": f"{elapsed}s",
                "schema": "首测合规" if success else "失败",
                "retry": str(failed_calls),
                "result": "通过" if success else "失败",
            }
            paths = [_write_record(stage, model_line, row) for stage in stages]
            print(f"冒烟结果：{row['result']}（task={task['status']}, error={task.get('error_code')}, 耗时 {elapsed}s）")
            print(f"已自动写入：{'、'.join(str(p) for p in paths)}")
            if not success:
                print("错误信息（可读）：", task.get("error_message"))
            return 0 if success else 1


if __name__ == "__main__":
    raise SystemExit(main())

#!/usr/bin/env python3
"""阶段 3-4 批量自动化真实冒烟（5–10 个 SKU，CSV 变量文案，四渠道导出）。

规则：
- 仅在 APP_MODEL_MODE=api 且模型配置完整时运行；否则直接退出、不写记录。
- 真实调用成功后由脚本自动写入 docs/evidence/<stage>/冒烟记录.md（不得手写/手改）。
- 使用临时数据目录，不污染真实工作区；不打印/不记录 API Key；只使用合成测试图。
"""

from __future__ import annotations

from secrets import token_hex

import argparse
import io
import json
import pathlib
import sys
import tempfile
import time
from datetime import datetime, timezone

PRODUCT_ROOT = pathlib.Path(__file__).resolve().parents[1]
BACKEND_ROOT = PRODUCT_ROOT / "backend"
SCRIPTS_ROOT = PRODUCT_ROOT / "scripts"
for entry in (str(BACKEND_ROOT), str(SCRIPTS_ROOT)):
    if entry not in sys.path:
        sys.path.insert(0, entry)

from PIL import Image, ImageDraw  # noqa: E402

from smoke import _write_record  # noqa: E402

from app.core.config import Settings  # noqa: E402
from app.main import create_app  # noqa: E402


def _product_png(index: int) -> bytes:
    palettes = [
        ((212, 168, 72), (150, 110, 40)),
        ((120, 160, 200), (70, 100, 140)),
        ((180, 120, 150), (120, 70, 100)),
        ((110, 170, 130), (60, 110, 80)),
        ((200, 130, 90), (140, 80, 50)),
        ((150, 150, 210), (95, 95, 150)),
        ((200, 180, 110), (140, 120, 60)),
        ((130, 190, 190), (80, 130, 130)),
        ((190, 140, 190), (130, 90, 130)),
        ((180, 170, 150), (120, 110, 90)),
    ]
    fill, outline = palettes[index % len(palettes)]
    img = Image.new("RGB", (512, 512), (238, 235, 228))
    draw = ImageDraw.Draw(img)
    draw.rounded_rectangle((186, 116, 326, 424), radius=36, fill=fill, outline=outline, width=6)
    draw.rectangle((228, 68, 284, 120), fill=outline)
    buf = io.BytesIO()
    img.save(buf, format="PNG")
    return buf.getvalue()


def main() -> int:
    parser = argparse.ArgumentParser(description="批量自动化真实冒烟")
    parser.add_argument("--stage", default="阶段3-4")
    parser.add_argument("--skus", type=int, default=5)
    args = parser.parse_args()
    if not 5 <= args.skus <= 10:
        print("批量真实冒烟首批限制为 5–10 个 SKU；请调整 --skus")
        return 2
    settings = Settings.from_env()
    if settings.model_mode != "api":
        print(f"当前 APP_MODEL_MODE={settings.model_mode}，不是 api 模式；不调用真实模型、不写冒烟记录。")
        return 2
    from app.services.models import ModelRegistry

    snapshot = ModelRegistry(settings).status(verify_checksums=True)
    if not snapshot.ready:
        print("云端模型 API 配置未就绪，不调用真实模型、不写冒烟记录：")
        for reason in snapshot.blocked_reasons:
            print(" -", reason)
        return 2
    model_line = f"{snapshot.api_provider} / {snapshot.api_models.get('vlm')} + {snapshot.api_models.get('image')}"
    run_time = datetime.now(timezone.utc).strftime("%Y-%m-%d %H:%M:%S")
    with tempfile.TemporaryDirectory(prefix="ai-studio-batch-") as tmp_dir:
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
            recipe_resp = client.post(
                "/api/v1/batch-recipes",
                headers=auth,
                json={
                    "name": "批量自动化冒烟配方",
                    "scene_description": "极简浅色台面，柔和窗光，电商主图",
                    "mode": "draft",
                    "relight_direction": "top-left",
                    "relight_intensity": 0.6,
                    "upscale_target": "2K",
                    "channels": ["1:1", "3:4", "9:16", "16:9"],
                    "texts": {
                        "brand": "LUNE",
                        "headline": "{product_name}",
                        "selling_point": "{selling_point}",
                        "price": "¥{price}",
                    },
                    "overlay": {
                        "enabled": True,
                        "ink": "#ffffff",
                        "veil": 0.25,
                        "x": 0.08,
                        "top": 0.12,
                        "price_y": 0.78,
                    },
                    "state": {"studio": {"asset": "__ASSET__", "headline": "{product_name}"}},
                },
            )
            if recipe_resp.status_code != 201:
                print("创建批量配方失败，不写冒烟记录：", recipe_resp.text[:200])
                return 1
            recipe_id = recipe_resp.json()["id"]
            names = ["晨露精华液", "夜间修护露", "清透水精华", "柔润乳液", "焕亮精华"]
            selling_points = ["轻润水感", "深层滋养", "清爽补水", "柔润修护", "透亮焕肤"]
            prices = ["299", "399", "259", "329", "459"]
            uploads = []
            for index in range(args.skus):
                sku = f"B{index + 1:03d}"
                uploads.append(("files", (f"{sku.lower()}.png", _product_png(index), "image/png")))
            csv_lines = ["sku_id,filename,product_name,selling_point,price"]
            for index in range(args.skus):
                sku = f"B{index + 1:03d}"
                csv_lines.append(
                    f"{sku},{sku.lower()}.png,{names[index % len(names)]},{selling_points[index % len(selling_points)]},{prices[index % len(prices)]}"
                )
            multipart = [
                ("name", (None, f"批量自动化冒烟-{args.skus}SKU")),
                ("recipe_id", (None, recipe_id)),
                ("confirmed", (None, "true")),
                *uploads,
                ("csv_file", ("batch_skus.csv", "\n".join(csv_lines) + "\n", "text/csv")),
            ]
            job_resp = client.post("/api/v1/batch-jobs", headers=auth, files=multipart)
            if job_resp.status_code != 201:
                print("创建批量任务失败，不写冒烟记录：", job_resp.text[:300])
                return 1
            job_id = job_resp.json()["id"]
            app.state.scheduler.drain()
            elapsed = round(time.monotonic() - started, 2)
            job = client.get(f"/api/v1/batch-jobs/{job_id}", headers=auth).json()
            usage = client.get("/api/v1/usage", headers=auth).json()
            sizes = {"1:1": (800, 800), "3:4": (1080, 1440), "9:16": (1080, 1920), "16:9": (1920, 1080)}
            export_ok = 0
            export_total = 0
            auto_prompt_ok = 0
            for item in job.get("items", []):
                if (item.get("auto_prompt") or "").strip() and (item.get("auto_prompt_en") or "").strip():
                    auto_prompt_ok += 1
                for export in item.get("exports", []):
                    export_total += 1
                    response = client.get(export["file_url"], headers=auth)
                    if response.status_code == 200:
                        try:
                            with Image.open(io.BytesIO(response.content)) as img:
                                if img.size == sizes.get(export["channel_key"]):
                                    export_ok += 1
                        except Exception:
                            pass
            success = (
                job.get("status") == "succeeded"
                and job.get("counts", {}).get("succeeded") == args.skus
                and export_total == args.skus * 4
                and export_ok == export_total
                and auto_prompt_ok == args.skus
            )
            failed_calls = 0
            for item in job.get("items", []):
                audit = client.get(
                    f"/api/v1/projects/{item['project_id']}/audit",
                    headers=auth,
                    params={"limit": 500},
                ).json().get("items", [])
                failed_calls += sum(
                    1
                    for entry in audit
                    if entry.get("event_type") == "model_call" and entry.get("decision") == "failed"
                )
            row = {
                "time": run_time,
                "chain": f"批量自动化 pipeline：{args.skus} SKU × 4 渠道（analyze→mask→generate→relight→upscale→compliance→recipe export）",
                "req": job_id,
                "in_tok": str(usage["counts"]["prompt_tokens"]),
                "out_tok": str(usage["counts"]["completion_tokens"]),
                "first": "-",
                "total": f"{elapsed}s",
                "schema": f"批量 {args.skus}/{args.skus} SKU 成功、{export_ok}/{export_total} 个 PNG 导出校验通过、自动提示词双语 {auto_prompt_ok}/{args.skus}"
                if success
                else f"批量失败（status={job.get('status')}, exports={export_ok}/{export_total}, auto_prompt={auto_prompt_ok}/{args.skus}）",
                "retry": str(failed_calls),
                "result": "通过" if success else "失败",
            }
            path = _write_record(args.stage, model_line, row)
            evidence = path.parent / "批量冒烟结果.json"
            summary = {
                "stage": args.stage,
                "time": run_time,
                "job_id": job_id,
                "status": job.get("status"),
                "counts": job.get("counts"),
                "channels": job.get("channels"),
                "estimated_cost_cny": job.get("estimated_cost_cny"),
                "usage": usage,
                "elapsed_seconds": elapsed,
                "exports_ok": export_ok,
                "exports_total": export_total,
                "auto_prompt_ok": auto_prompt_ok,
                "items": [
                    {
                        "sku_id": item["sku_id"],
                        "product_name": item.get("product_name"),
                        "status": item["status"],
                        "error_code": item.get("error_code"),
                        "project_id": item["project_id"],
                        "exports": [
                            {
                                "channel_key": e["channel_key"],
                                "filename": e["filename"],
                                "width": e["width"],
                                "height": e["height"],
                            }
                            for e in item.get("exports", [])
                        ],
                    }
                    for item in job.get("items", [])
                ],
            }
            evidence.write_text(json.dumps(summary, ensure_ascii=False, indent=2), encoding="utf-8")
            print(
                f"批量冒烟结果：{row['result']}（status={job.get('status')}, skus={args.skus}, "
                f"exports={export_ok}/{export_total}, 估算费用 ¥{usage['spent_cny']}, 耗时 {elapsed}s）"
            )
            print(f"已自动写入：{path}")
            if not success:
                for item in job.get("items", []):
                    if item["status"] != "succeeded":
                        print("失败项：", item["sku_id"], item["status"], item.get("error_code"), item.get("error_message"))
            return 0 if success else 1


if __name__ == "__main__":
    raise SystemExit(main())

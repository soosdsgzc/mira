"""0.4.8 release check. Default is offline. One authorization, one fixed text, no images."""
from __future__ import annotations

import argparse
import base64
import hashlib
import io
import logging
import math
import os
import re
import secrets
import tempfile
import time
from datetime import datetime, timezone
from pathlib import Path

from smoke import PRODUCT_ROOT, Settings, _write_record, create_app
from PIL import Image

from app.core.timeutil import new_id
from app.services import campaigns, campaign_translate as mt
from app.services.campaign_types import ApplyEdition, NewCampaign, Preview, TextBrief, TextOrder
from app.services.usage import current_usage, estimate_cost_cny

STAGE = "阶段3-15"
MODEL = "deepseek-flash"
LIMIT = .10
SOURCE = "柔和香气"
MARKER = PRODUCT_ROOT / "data" / "frontend-3-15-translation-once"
REPORT = PRODUCT_ROOT / "docs" / "evidence" / STAGE / "冒烟记录.md"
INSTRUCTION_SHA = "b677c6bf67ea0b0c317ee6241ca7d4ed079461697c9d6d6069ebe3b859e76a96"


def require(check) -> None:
    if not check:
        raise RuntimeError("未满足单次文案翻译或排版检查条件")


def settings(path: Path, real: bool, *, report: Path = REPORT, marker: Path = MARKER) -> tuple[Settings, float]:
    preset = dict(data_dir=path, auth_token=secrets.token_hex(32), scheduler_enabled=False, model_mode="api")
    if real:
        require(not (report.exists() or marker.exists()))
        src = Settings.from_env(**preset)
        require(src.api_provider == "openai_compatible" and src.api_key and src.api_vlm_model == MODEL
                and src.api_vlm_path == "/chat/completions" and (src.api_base_url or "").strip().rstrip("/")
                in {"https://api.deepseek.com", "https://api.deepseek.com/v1"})
        base, secret = src.api_base_url.strip().rstrip("/"), src.api_key
        rates = (src.cost_per_1k_input_tokens_cny, src.cost_per_1k_output_tokens_cny)
    else:
        base, secret, rates = "https://api.deepseek.com", secrets.token_hex(32), (.002, .008)
    cfg = Settings(**preset, api_provider="openai_compatible", api_key=secret, api_base_url=base,
                   api_vlm_model=MODEL, api_vlm_path="/chat/completions", api_timeout_seconds=90,
                   monthly_budget_cny=LIMIT, cost_per_1k_input_tokens_cny=rates[0],
                   cost_per_1k_output_tokens_cny=rates[1])
    cfg.api_image_model = cfg.api_mask_model = cfg.api_relight_model = cfg.api_upscale_model = ""
    cfg.api_image_base_url = cfg.api_image_key = None
    ceiling = estimate_cost_cny(cfg, prompt_tokens=2600, completion_tokens=2400)
    require(all(math.isfinite(v) and v > 0 for v in (*rates, ceiling)) and ceiling <= LIMIT)
    return cfg, ceiling


def render(desk, req, uid=None):
    job, created = campaigns.enqueue(desk, req, uid)
    require(created)
    campaigns.execute(desk, req)
    require(campaigns.get_job(desk, job.id).status == "succeeded")
    return campaigns.detail(desk, job.campaign_id)


def layout(desk, db, request_id: str, ceiling: float):
    demo = render(desk, NewCampaign(request_id=new_id(), name="虚构香氛", source="example"))
    before = render(desk, ApplyEdition(request_id=new_id(), revision=demo.revision, confirmed=True, change={
        "kind":"batch", "ids":[demo.frames[0].id], "title":SOURCE,
    }), demo.id)
    src = before.frames[0]
    require(src.fields["title"] == SOURCE)
    brief = TextBrief(locale="en", texts=[SOURCE])
    price = mt.quote(desk, brief)
    require(price.available and 0 < price.estimate <= ceiling and price.model == MODEL)
    order = TextOrder(confirmed=True, request_id=request_id, brief=brief, model=MODEL,
                      digest=price.digest, estimate=price.estimate)
    pending, created = mt.enqueue(desk, db, order)
    require(created and pending.id == request_id and pending.status == "queued")
    mt.execute(desk, db, request_id)
    done = mt.result(desk.get("translation", request_id))
    require(done.status == "succeeded" and done.digest == price.digest and done.brief == brief
            and len(done.translations) == 1 and done.cost is not None and 0 < done.cost <= LIMIT)
    text = done.translations[0]
    require(re.search("[A-Za-z]{2,}", text) and not re.search(r"[\u4e00-\u9fff]", text))
    change = dict(kind="translate", ids=[src.id], locale="en", duplicate=True,
                  pairs=[{"original":SOURCE, "text":text}])
    proof = campaigns.preview(desk, before.id, Preview(revision=before.revision, change=change, focus=src.id))
    after = render(desk, ApplyEdition(request_id=new_id(), revision=before.revision, change=change,
                                     confirmed=True), before.id)
    en = after.frames[1]
    require(after.frames[0] == src and after.frames[2:] == before.frames[1:]
            and en.sha256 != src.sha256 and en.fields["title"] == text and en.locale == "en"
            and en.fields.get("price") == src.fields.get("price") and proof.target == src.id)
    full = campaigns._current(desk, after.id, en.id, en.sha256)
    raw = campaigns.verified_file(desk, full).read_bytes()
    with Image.open(io.BytesIO(raw)) as output, Image.open(io.BytesIO(base64.b64decode(proof.image))) as pic:
        require(output.size == pic.size and output.tobytes() == pic.tobytes())
    return after, en, raw


def run(real: bool, *, delivery_check=None, catalog_check=None, pricing_check=None, finals_check=None) -> int:
    logging.disable(logging.CRITICAL)
    # Separate consent and receipts per release. The outbound text and call guard are identical.
    stage, report, marker = STAGE, REPORT, MARKER
    chain = "虚构短标题→一次中译英→本机排版→核对原图、价格与新图像素"
    extra = ""
    require(sum(test is not None for test in (delivery_check, catalog_check, pricing_check, finals_check)) <= 1)
    if finals_check is not None:
        stage = "阶段3-19"
        report = PRODUCT_ROOT / "docs" / "evidence" / stage / "冒烟记录.md"
        marker = PRODUCT_ROOT / "data" / "frontend-3-19-translation-once"
        chain = "虚构短标题→一次中译英→本机选稿→英文图置顶→副图排序→重开→交付并解包"
        extra = "跨批次英文主图与两张副图，6 张 PNG 和清单顺序核对一致，"
    elif pricing_check is not None:
        stage = "阶段3-18"
        report = PRODUCT_ROOT / "docs" / "evidence" / stage / "冒烟记录.md"
        marker = PRODUCT_ROOT / "data" / "frontend-3-18-translation-once"
        chain = "虚构短标题→一次中译英→本机英文稿改价→重新选稿→核价→交付→解包核对"
        extra = "原英文稿保留，副本价格、2 张 PNG 和交付清单核对一致，"
    elif catalog_check is not None:
        stage = "阶段3-17"
        report = PRODUCT_ROOT / "docs" / "evidence" / stage / "冒烟记录.md"
        marker = PRODUCT_ROOT / "data" / "frontend-3-17-translation-once"
        chain = "虚构短标题→一次中译英→本机选稿入库→按货号和英文标题找回→交付→复查历史包"
        extra = "商品中心仅入库英文稿，2 张 PNG、清单与交付记录一致，"
    elif delivery_check is not None:
        stage = "阶段3-16"
        report = PRODUCT_ROOT / "docs" / "evidence" / stage / "冒烟记录.md"
        marker = PRODUCT_ROOT / "data" / "frontend-3-16-translation-once"
        chain = "虚构短标题→一次中译英→本机排版与选稿→两种尺寸→解包核对"
        extra = "仅英文稿，2 张 PNG 和清单逐项核对通过，"
    require(hashlib.sha256(mt.SYSTEM.encode()).hexdigest() == INSTRUCTION_SHA)
    permitted = {
        "model": MODEL, "temperature": .1, "max_tokens": 2400, "response_format": {"type":"json_object"},
        "messages": [
            {"role":"system", "content":mt.SYSTEM},
            {"role":"user", "content":'{"target":"英语","source":["柔和香气"]}'},
        ],
    }
    with tempfile.TemporaryDirectory(prefix="mira-fixed-text-") as folder:
        cfg, ceiling = settings(Path(folder), real, report=report, marker=marker)
        app = create_app(cfg)
        db, desk = app.state.db, app.state.workdesk
        original = mt.CloudApiModelAdapter
        called = False

        class Guarded(original):
            def _request_json(self, method, *, base_url, path, api_key, json_body=None, files=None, data=None):
                nonlocal called
                require(not called and method == "POST" and base_url == cfg.api_base_url
                        and path == "/chat/completions" and api_key == cfg.api_key
                        and json_body == permitted and files is None and data is None)
                if real:
                    require(not report.exists())
                    marker.parent.mkdir(parents=True, exist_ok=True)
                    os.close(os.open(marker, os.O_CREAT | os.O_EXCL | os.O_WRONLY, 0o600))
                called = True
                if not real:
                    return {"choices":[{"message":{"content":'{"translations":["Soft fragrance"]}'}}],
                            "usage":{"prompt_tokens":140,"completion_tokens":12}}
                return super()._request_json(method, base_url=base_url, path=path,
                                               api_key=api_key, json_body=json_body)

        uid = new_id()
        counts, cost, passed = {}, 0.0, False
        started = time.monotonic()
        mt.CloudApiModelAdapter = Guarded
        try:
            translated = layout(desk, db, uid, ceiling)
            if delivery_check is not None:
                delivery_check(desk, *translated)
            if catalog_check is not None:
                catalog_check(desk, *translated)
            if pricing_check is not None:
                pricing_check(desk, *translated)
            if finals_check is not None:
                finals_check(desk, *translated)
            usage = current_usage(db, cfg)
            cost, counts = usage.spent_cny, usage.counts.model_dump()
            passed = bool(called and counts["vlm_calls"] == 1 and counts["image_units"] == 0
                          and counts["prompt_tokens"] > 0 and counts["completion_tokens"] > 0
                          and 0 < cost <= LIMIT)
        except Exception:
            passed = False
        finally:
            mt.CloudApiModelAdapter = original
            if real and called:
                _write_record(stage, "DeepSeek "+MODEL, {
                    "time":datetime.now(timezone.utc).strftime("%Y-%m-%d %H:%M:%S"),
                    "chain":chain,
                    "req":uid[:16], "in_tok":str(counts.get("prompt_tokens","-")),
                    "out_tok":str(counts.get("completion_tokens","-")),
                    "first":"-", "total":f"{time.monotonic()-started:.2f}s",
                    "schema":(f"1 条译文，0 图片收发，源稿未变，预览与成片像素一致，{extra}本机估算 {cost:.6f} 元"
                              if passed else "请求或校验失败，不重发"),
                    "retry":"0", "result":"通过" if passed else "失败",
                })
            db.dispose()
        print("真实单次" if real else "离线演练（未联网、未写授权标志或冒烟记录）",
              "通过" if passed else "失败", "调用次数" if real else "模拟次数", int(called),
              "输入", counts.get("prompt_tokens", "-"), "输出", counts.get("completion_tokens", "-"),
              "本机估算", cost, "保守估算", ceiling, "图片 0，重试 0")
        return 0 if passed else 1


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description="0.4.8 仅一次固定虚构标题中译英，默认离线")
    parser.add_argument("--authorized-once", action="store_true")
    try:
        raise SystemExit(run(parser.parse_args().authorized_once))
    except Exception:
        print("本机配置、授权标志或预算检查未通过，已停止，不自动重试")
        raise SystemExit(2)

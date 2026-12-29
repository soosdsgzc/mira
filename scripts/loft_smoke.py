"""0.7.0. One fixed text-only fixture, defaults to an offline rehearsal."""

from __future__ import annotations

import argparse
import hashlib
import json
import logging
import os
import stat
import tempfile
import time
from datetime import UTC, datetime
from pathlib import Path

from campaign_smoke import LIMIT, MODEL, settings
from smoke import PRODUCT_ROOT, _write_record, create_app

# smoke adds the bundled backend path for direct invocation from the product root.
# isort: split
from app.core.timeutil import new_id
from app.services.launch import intent
from app.services.loft import instructions
from app.services.usage import current_usage
from app.services.workdesk import Workdesk

STAGE = "阶段3-23"
MARKER = PRODUCT_ROOT / "data" / "frontend-3-23-loft-once"
RECHECK_MARKER = PRODUCT_ROOT / "data" / "frontend-3-23-loft-recheck-once"
UX_MARKER = PRODUCT_ROOT / "data" / "frontend-3-23-loft-ux-once"
FOCUS_MARKER = PRODUCT_ROOT / "data" / "frontend-3-23-loft-focus-once"
FIRST_RECORD_SHA = "df33bc969ca33faaa6df9f508cf35fcbc089ad98b3ae67ae7bc84c5316b0d362"
UX_RECORD_SHA = "fe3976fd3f57e9019b26a157625a2836cc166887fb75ef3ae4140911551dfee3"
FOCUS_RECORD_SHA = "e4b3fd06f57b684a3025fe51deb72e0a40aa9dea209748d9fbee82a1fd8a2365"
RECHECK_LABEL = "修复后单独授权复核"
UX_LABEL = "全站交互复检单独授权"
FOCUS_LABEL = "选稿首次点击修正单独授权"
REPORT = PRODUCT_ROOT / "docs" / "evidence" / STAGE / "冒烟记录.md"
TEXT = "光从左上打来，方图居中，上方留白，商品按高瓶摆放。"
FIXED = "cbe2c80f75dfc9664f73c8fca11dc93de04852558e87581098dd981d6d2f25cd"
EXPECTED = dict(light="left", align="center", head=True, format="sq", shape="tall")
REPLY = '{"light":"left","align":"center","head":true,"format":"sq","shape":"tall"}'


def require(test):
    if not test:
        raise RuntimeError("未满足本次指令解析条件")


def _is_regular_file(path: Path) -> bool:
    try:
        return stat.S_ISREG(path.lstat().st_mode) and not path.is_symlink()
    except OSError:
        return False


def _is_absent(path: Path) -> bool:
    try:
        path.lstat()
    except FileNotFoundError:
        return True
    except OSError:
        return False
    return False


def require_original_recheck() -> None:
    """The first-run record and its empty marker must be regular and intact."""
    require(_is_regular_file(REPORT))
    require(hashlib.sha256(REPORT.read_bytes()).hexdigest() == FIRST_RECORD_SHA)
    require(_is_regular_file(MARKER) and MARKER.lstat().st_size == 0)


def require_recheck_unused() -> None:
    require(_is_absent(RECHECK_MARKER))


def consume_recheck_marker() -> None:
    """Atomically claim the independent recheck authorization once."""
    require_recheck_unused()
    RECHECK_MARKER.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
    os.close(os.open(RECHECK_MARKER, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600))


def require_ux_original() -> None:
    """Both earlier one-shot markers must remain empty regular files, and the
    stage record must still be the pinned two-success report; re-read every time
    so a concurrent change fails closed."""
    require(_is_regular_file(MARKER) and MARKER.lstat().st_size == 0)
    require(
        _is_regular_file(RECHECK_MARKER)
        and RECHECK_MARKER.lstat().st_size == 0
    )
    require(_is_regular_file(REPORT))
    require(hashlib.sha256(REPORT.read_bytes()).hexdigest() == UX_RECORD_SHA)


def require_ux_unused() -> None:
    require(_is_absent(UX_MARKER))


def consume_ux_marker() -> None:
    """Atomically claim the separate full-site UX review authorization once."""
    require_ux_unused()
    UX_MARKER.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
    os.close(os.open(UX_MARKER, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600))


def require_focus_original() -> None:
    """All three earlier empty markers and the pinned three-success report must
    still be intact, re-read on every guard check."""
    for marker in (MARKER, RECHECK_MARKER, UX_MARKER):
        require(_is_regular_file(marker) and marker.lstat().st_size == 0)
    require(_is_regular_file(REPORT))
    require(hashlib.sha256(REPORT.read_bytes()).hexdigest() == FOCUS_RECORD_SHA)


def require_focus_unused() -> None:
    require(_is_absent(FOCUS_MARKER))


def consume_focus_marker() -> None:
    """Atomically claim the separate first-click focus-fix authorization once."""
    require_focus_unused()
    FOCUS_MARKER.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
    os.close(os.open(FOCUS_MARKER, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600))


def verify_before_commit(recheck: bool = False, ux: bool = False, focus: bool = False) -> None:
    if focus:
        require_focus_original()
        require(_is_regular_file(FOCUS_MARKER) and FOCUS_MARKER.lstat().st_size == 0)
    elif ux:
        require_ux_original()
        require(_is_regular_file(UX_MARKER) and UX_MARKER.lstat().st_size == 0)
    elif recheck:
        require_original_recheck()
        require(_is_regular_file(RECHECK_MARKER) and RECHECK_MARKER.lstat().st_size == 0)
    else:
        require(_is_regular_file(MARKER) and MARKER.lstat().st_size == 0)
        require(_is_absent(REPORT))


def verify_raw(content):
    """The provider's raw five fields must be right; constrain only refines storage."""
    try:
        return (
            isinstance(content, str)
            and content.strip() != ""
            and instructions.parse_reply(content).model_dump() == EXPECTED
        )
    except Exception:
        return False


def verify(desk, uid):
    parsed = intent.result(Workdesk(desk.settings), uid, spec=instructions.SPEC)
    require(
        parsed.status == "succeeded"
        and parsed.suggestion is not None
        and parsed.suggestion.model_dump() == EXPECTED
        and parsed.digest
        and parsed.model == MODEL
        and parsed.text == TEXT
        and parsed.error == ""
    )
    # Structured hints never create images, products, jobs or a second charge.
    require(instructions.local(TEXT).model_dump() == EXPECTED)


def run(
    real: bool,
    recheck: bool = False,
    ux: bool = False,
    *,
    ux_once: bool = False,
    focus: bool = False,
    focus_once: bool = False,
):
    ux = ux or ux_once
    focus = focus or focus_once
    require(not (recheck and ux) and not (recheck and focus) and not (ux and focus))
    require(not recheck or real)
    require(not ux or real)
    require(not focus or real)
    logging.disable(logging.CRITICAL)
    allowed = instructions.payload(MODEL, TEXT)
    encoded = json.dumps(allowed, ensure_ascii=False, sort_keys=True).encode()
    require(hashlib.sha256(encoded).hexdigest() == FIXED and len(encoded) < 2000)
    require(
        allowed["max_tokens"] <= 1400
        and len(allowed["messages"]) == 2
        and allowed["messages"][0]["content"] == instructions.SYSTEM
        and allowed["messages"][1]["content"] == TEXT
        and set(allowed["messages"][1]) == {"role", "content"}
        and not any(key in allowed for key in ("image", "images", "files", "photo"))
    )
    require(instructions.local(TEXT).model_dump() == EXPECTED)
    if focus:
        require_focus_original()
        require_focus_unused()
    elif ux:
        require_ux_original()
        require_ux_unused()
    elif recheck:
        require_original_recheck()
        require_recheck_unused()
    elif real:
        require(_is_absent(MARKER) and _is_absent(REPORT))
    with tempfile.TemporaryDirectory(prefix="mira-loft-") as tmp:
        if focus:
            # Shared settings keeps its fresh-path guard; the existing three-row
            # record is appended by _write_record, never moved or replaced.
            cfg, ceiling = settings(
                Path(tmp),
                real,
                report=Path(tmp) / "loft-focus-report-sentinel",
                marker=FOCUS_MARKER,
            )
        elif ux:
            # Shared settings keeps its fresh-path guard; the existing two-row
            # record is appended by _write_record, never moved or replaced.
            cfg, ceiling = settings(
                Path(tmp),
                real,
                report=Path(tmp) / "loft-ux-report-sentinel",
                marker=UX_MARKER,
            )
        elif recheck:
            # Shared settings keeps its fresh-path guard; the unchanged first
            # record is verified independently and never moved or replaced.
            cfg, ceiling = settings(
                Path(tmp),
                real,
                report=Path(tmp) / "loft-recheck-report-sentinel",
                marker=RECHECK_MARKER,
            )
        else:
            cfg, ceiling = settings(Path(tmp), real, marker=MARKER, report=REPORT)
        require(
            ceiling <= LIMIT <= 0.10
            and not cfg.api_image_model
            and not cfg.api_image_key
        )
        app = create_app(cfg)
        desk, db = app.state.workdesk, app.state.db
        quote = intent.quote(desk, intent.Command(text=TEXT), instructions.SPEC)
        require(
            quote.available
            and quote.model == MODEL
            and 0 < quote.estimate <= ceiling
            and quote.local.model_dump() == EXPECTED
        )
        uid = new_id()
        body = intent.Order(
            request_id=uid,
            text=TEXT,
            model=MODEL,
            confirmed=True,
            digest=quote.digest,
            estimate=quote.estimate,
        )
        queued, created = intent.enqueue(desk, db, body, instructions.SPEC)
        require(created and queued.id == uid and queued.status == "queued")
        adapter = intent.CloudApiModelAdapter
        called = False
        raw_holder = {"content": ""}

        class Guard(adapter):
            def _request_json(
                self,
                method,
                *,
                base_url,
                path,
                api_key,
                json_body=None,
                files=None,
                data=None,
            ):
                nonlocal called
                require(
                    not called
                    and method == "POST"
                    and base_url == cfg.api_base_url
                    and api_key == cfg.api_key
                    and path == "/chat/completions"
                    and files is None
                    and data is None
                    and json_body == allowed
                    and not self.settings.api_image_model
                    and not self.settings.api_image_key
                )
                if real:
                    if focus:
                        require_focus_original()
                        require_focus_unused()
                        consume_focus_marker()
                    elif ux:
                        require_ux_original()
                        require_ux_unused()
                        consume_ux_marker()
                    elif recheck:
                        require_original_recheck()
                        require_recheck_unused()
                        consume_recheck_marker()
                    else:
                        require(_is_absent(REPORT) and _is_absent(MARKER))
                        MARKER.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
                        os.close(
                            os.open(MARKER, os.O_WRONLY | os.O_EXCL | os.O_CREAT, 0o600)
                        )
                called = True
                if not real:
                    raw_holder["content"] = REPLY
                    return {
                        "choices": [{"message": {"content": REPLY}}],
                        "usage": {"prompt_tokens": 183, "completion_tokens": 16},
                    }
                reply = super()._request_json(
                    method,
                    base_url=base_url,
                    path=path,
                    api_key=api_key,
                    json_body=json_body,
                )
                try:
                    raw_holder["content"] = reply["choices"][0]["message"]["content"]
                except Exception:
                    raw_holder["content"] = ""
                return reply

        passed = False
        commit_error = False
        counts = {}
        cost = 0
        start = time.monotonic()
        intent.CloudApiModelAdapter = Guard
        try:
            intent.run(desk, db, uid, instructions.SPEC)
            usage = current_usage(db, cfg)
            counts = usage.counts.model_dump()
            cost = usage.spent_cny
            verify(desk, uid)
            # Even if constrain repaired a wrong model field for storage, the raw
            # provider reply must itself contain the five expected fields.
            require(verify_raw(raw_holder["content"]))
            # Replaying the exact order returns the same record without another call.
            again, fresh = intent.enqueue(desk, db, body, instructions.SPEC)
            require(not fresh and again.id == uid and again.status == "succeeded")
            passed = bool(
                called
                and counts["vlm_calls"] == 1
                and counts["image_units"] == 0
                and counts["prompt_tokens"] > 0
                and counts["completion_tokens"] > 0
                and 0 < cost <= LIMIT
            )
        except Exception:  # noqa: BLE001 - report no source data, request, response, or credentials.
            passed = False
        finally:
            intent.CloudApiModelAdapter = adapter
            if real and called:
                try:
                    verify_before_commit(recheck, ux=ux, focus=focus)
                except Exception:  # noqa: BLE001 - fail closed without touching the first record.
                    commit_error = True
                    passed = False
                else:
                    _write_record(
                        STAGE,
                        "DeepSeek " + MODEL,
                        {
                            "time": datetime.now(UTC).strftime("%Y-%m-%d %H:%M:%S"),
                            "chain": (
                                (
                                    RECHECK_LABEL + "→"
                                    if recheck
                                    else UX_LABEL + "→"
                                    if ux
                                    else FOCUS_LABEL + "→"
                                    if focus
                                    else ""
                                )
                                + "虚构摄影棚指令→一次在线解析→光向左、居中、上方留白、方图、高瓶→0 张图片、0 个制作任务"
                            ),
                            "req": uid[:16],
                            "in_tok": str(counts.get("prompt_tokens", "-")),
                            "out_tok": str(counts.get("completion_tokens", "-")),
                            "first": "-",
                            "total": f"{time.monotonic() - start:.2f}s",
                            "schema": (
                                f"供应商原始五个摆放字段与预期一致，无图片收发、无商品与任务写入、无重试，本机估算 {cost:.6f} 元"
                                if passed
                                else "请求或校验失败，不重发"
                            ),
                            "retry": "0",
                            "result": "通过" if passed else "失败",
                        },
                    )
                if commit_error:
                    print("提交前一次性检查未通过，未写入冒烟记录，不自动重试")
            db.dispose()
        print(
            (
                RECHECK_LABEL + " · "
                if recheck
                else UX_LABEL + " · "
                if ux
                else FOCUS_LABEL + " · "
                if focus
                else ""
            )
            + ("一次真实解析" if real else "离线演练（未联网，未写授权标志或冒烟记录）"),
            "通过" if passed and not commit_error else "失败",
            "调用次数" if real else "模拟次数",
            int(called),
            "输入",
            counts.get("prompt_tokens", "-"),
            "输出",
            counts.get("completion_tokens", "-"),
            "本机估算",
            cost,
            "保守估算",
            ceiling,
            "图片 0，制作 0，重试 0",
        )
        return 0 if passed and not commit_error else 1


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        description="固定虚构摄影棚指令验证，默认仅在本机演练"
    )
    permissions = parser.add_mutually_exclusive_group()
    permissions.add_argument("--authorized-once", action="store_true")
    permissions.add_argument(
        "--authorized-recheck-once",
        action="store_true",
        help="修复后的独立一次性复核许可，仅允许一次",
    )
    permissions.add_argument(
        "--authorized-ux-once",
        action="store_true",
        help="全站交互复检单独授权，仅允许一次",
    )
    permissions.add_argument(
        "--authorized-focus-once",
        action="store_true",
        help="选稿首次点击修正单独授权，仅允许一次",
    )
    return parser


def main(argv=None) -> None:
    args = build_parser().parse_args(argv)
    try:
        if args.authorized_focus_once:
            code = run(True, focus=True)
        else:
            code = run(
                args.authorized_once
                or args.authorized_recheck_once
                or args.authorized_ux_once,
                recheck=args.authorized_recheck_once,
                ux=args.authorized_ux_once,
            )
        raise SystemExit(code)
    except Exception:  # noqa: BLE001 - prevent local configuration or service details from leaking.
        print("配置、限额或一次性检查未通过，已停止，不自动重试")
        raise SystemExit(2)


if __name__ == "__main__":
    main()

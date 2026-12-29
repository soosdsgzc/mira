"""Local price comparisons. Read the editable layer, never infer a printed price."""

from __future__ import annotations

import re
import unicodedata
from decimal import Decimal
from typing import Literal

from app.core.errors import AppError
from app.services.workdesk import Strict, Workdesk


class PriceCheck(Strict):
    current: str
    target: str
    state: Literal["change", "matched", "manual", "unset", "archived"]
    difference: str = ""
    reason: str = ""


_PRICE = re.compile(r"([¥$€£₩]?)[ \t]*([0-9]{1,9}(?:\.[0-9]{1,2})?)")


def safe_sku(value: str) -> bool:
    normal = unicodedata.normalize("NFKC", value).strip()
    return bool(
        normal
        and len(value) <= 100
        and not normal.startswith(("=", "+", "-", "@"))
        and not any(unicodedata.category(ch) in ("Cc", "Cf", "Cs") for ch in value)
    )


def money(text: str) -> tuple[str, Decimal] | None:
    """An unsigned decimal without a symbol is CNY. Don't infer exchange rates."""
    if len(text) > 80 or any(unicodedata.category(c) in ("Cc", "Cf", "Cs") for c in text):
        return None
    # Accept common full-width keyboard input, never reinterpret fractions or superscripts.
    if any(c not in "¥￥$＄€£￡₩￦.． 　0123456789０１２３４５６７８９" for c in text):
        return None
    value = unicodedata.normalize("NFKC", text.strip())
    m = _PRICE.fullmatch(value)
    if not m:
        return None
    return m[1] or "¥", Decimal(m[2])


def display(coin: str, amount: Decimal) -> str:
    return coin + format(amount, ".2f").rstrip("0").rstrip(".")


def normalize(text: str) -> str:
    value = money(text)
    if not value:
        raise AppError(422, "PRICE_FORMAT", "请填非负单价，最多 9 位整数和 2 位小数")
    return display(*value)


def book(desk: Workdesk, con=None) -> tuple[int, dict[str, str], str]:
    row = desk.get("price_book", "local", con)
    if not row:
        return 0, {}, ""
    return row["revision"], row["data"]["targets"], row["updated"]


def layer_issue(candidate: dict, frame: dict | None) -> str:
    """A metadata price alone is not proof that the pixels can be updated."""
    frame = frame or {}
    board = (
        frame.get("board")
        if frame
        else (candidate.get("board") if candidate.get("editable") and candidate.get("media_key") else None)
    )
    layers = [it for it in (board or {}).get("items", []) if it["role"] == "price" and not it.get("hidden")]
    patches = [p for p in frame.get("patches", []) if p["role"] == "price"]
    if not layers and not patches:
        return "没有可编辑价格层，请核对图中文字"
    if len(layers) + len(patches) > 1:
        return "有多个价格区域，请逐一核对"
    if layers:
        layer = layers[0]
        if any(layer[k] < 0 or layer[k] + layer[size] > 1.000001 for k, size in (("x", "w"), ("y", "h"))):
            return "价格区域超出画面，请核对原稿"
    current = str(candidate.get("price") or "").strip()
    if not current:
        return "原稿未标价，请确认图中文字"
    if frame:
        bound = patches[0]["text"] if patches else frame.get("fields", {}).get("price", "")
        if current != bound.strip():
            return "价格层和原稿资料不同，请核对原稿"
    if money(current) is None:
        return "原价不是可识别的单价，请核对原稿"
    return ""


def compare(sku: str, current: str, target: str, issue: str) -> PriceCheck:
    def result(state, reason="", diff=""):
        return PriceCheck(current=current, target=target, state=state, reason=reason, difference=diff)

    if not safe_sku(sku):
        return result("manual", "没有可用的 SKU，请先核对商品编号")
    if not target:
        return result("unset", issue)
    if issue:
        return result("manual", issue)
    old, new = money(current), money(target)
    if not old or not new:
        return result("manual", "原价不是可识别的单价，请核对原稿")
    if old[0] != new[0]:
        return result("manual", "币种不同，不自动换算")
    diff = new[1] - old[1]
    if diff == 0:
        return result("matched")
    return result("change", diff=("+" if diff > 0 else "−") + display(new[0], abs(diff)))


def assess(candidate: dict, frame: dict | None, targets: dict[str, str]) -> PriceCheck:
    sku = str(candidate.get("sku_id") or "").strip()
    return compare(
        sku, str(candidate.get("price") or "").strip(), targets.get(sku, ""), layer_issue(candidate, frame)
    )

"""Local-only selection rules. A suggestion may never expand checked SKU scope."""

from __future__ import annotations

import re

from app.core.errors import AppError

_NUMBER = re.compile(
    r"(?<![一二两三四五六七八九十百零\d])([0123456789]{1,3}|[一二两三四五六七八九十]{1,3})\s*张"
)
_TOKEN = re.compile(
    r"(?<![A-Za-z0-9_-])(?:[A-Za-z0-9]+[-_][A-Za-z0-9_-]*\d[A-Za-z0-9_-]*|[A-Za-z]+\d+[A-Za-z0-9_-]*)(?![A-Za-z0-9_-])"
)
_PREFIX = re.compile(
    r"(?:排除|跳过|不要动|不改|不动|别动|保留|除去|不选|不做|不要|忽略|除)\s*(?:SKU|货号)?\s*$", re.IGNORECASE
)
_SUFFIX = re.compile(r"^\s*(?:不动|跳过|不要动|不改|不做|不补|别动|保留|除外|保持不变|不需要)")
_DIGITS = {"两": 2, **{k: v for v, k in enumerate("零一二三四五六七八九")}}


def _limit(text):
    values = list(_NUMBER.finditer(text))
    if not values:
        return None, False
    if len(values) > 1:
        raise AppError(422, "LIMIT_UNCLEAR", "多种数量请拆成两次指令，或直接选择图位")
    v = values[0].group(1)
    start = text[: values[0].start()]
    per_unit = bool(
        re.search(
            r"(?:每(?:件|个|款|种|条|只)?\s*(?:商品|货号|产品|SKU)?|各)\s*(?:都|各|分别)?\s*(?:补齐|补充|增加|补|做|拍|制作)?$",
            start,
            re.IGNORECASE,
        )
    )
    if v.isdigit():
        return int(v), per_unit
    if v in _DIGITS:
        return _DIGITS[v], per_unit
    if v.count("十") == 1:
        a, b = v.split("十")
        if len(a) < 2 and len(b) < 2:
            return _DIGITS.get(a, 1) * 10 + _DIGITS.get(b, 0), per_unit
    raise AppError(422, "LIMIT_UNCLEAR", "请用数字写清补图张数")


def _positions(text, term, exact):
    token = re.escape(term)
    if exact:
        token = r"(?<![A-Za-z0-9_-])" + token + r"(?![A-Za-z0-9_-])"
    return [(m.start(), m.end()) for m in re.finditer(token, text)]


def within(text, rows):
    if not text.strip():
        return {r.unit for r in rows}, None, False
    skip = set()
    want = set()
    sku_seen = set()
    names = {}
    for r in rows:
        names.setdefault(r.name, []).append(r)

    def classify(r, spans):
        for i, j in spans:
            if _PREFIX.search(text[:i]) or _SUFFIX.match(text[j:]):
                skip.add(r.unit)
            else:
                want.add(r.unit)

    # Keep case and leading zeros as used by the product catalogue.
    for r in rows:
        spans = _positions(text, r.sku, True)
        if r.sku.isdigit():
            spans = [
                (i, j) for i, j in spans if not re.match(r"^\s*(?:张|款|个|件|元|套|种|次|幅|页)", text[j:])
            ]
        if spans:
            sku_seen.update(spans)
            classify(r, spans)
    if not sku_seen:
        for name, group in names.items():
            if len(name) < 2:
                continue
            spans = _positions(text, name, False)
            if not spans:
                continue
            if len(group) > 1:
                raise AppError(422, "AMBIGUOUS_PRODUCT", "勾选商品中有重名，请用完整货号指明商品")
            sku_seen.update(spans)
            classify(group[0], spans)
    for match in _TOKEN.finditer(text):
        if match.group(0).lower() in ("a3", "a4", "a5") and not re.search(
            r"(?:货号|SKU)\s*$", text[: match.start()], re.IGNORECASE
        ):
            continue
        if not any(start <= match.start() and end >= match.end() for start, end in sku_seen):
            raise AppError(422, "OUTSIDE_SELECTION", "指令中有未勾选的货号，请检查大小写或调整商品范围")
    if not (want or skip) and re.search(r"(?:货号|SKU)\s*[:：#]?\s*[0-9a-zA-Z]", text, re.IGNORECASE):
        raise AppError(422, "OUTSIDE_SELECTION", "请先勾选指令中指定的货号")
    return (want or {r.unit for r in rows}) - skip, *_limit(text)

"""Match explicit photo slots with a preview and a single atomic, fill-only write."""

from __future__ import annotations

import re
from collections import Counter, defaultdict
from typing import Annotated, Literal

from pydantic import Field, ValidationError, model_validator

from app.core.errors import AppError
from app.services import pricing_rules
from app.services.launch import art, board
from app.services.launch.types import Approve, Card
from app.services.workdesk import Label, RecordKey, Source, SourceKey, Strict

from .sheets import FIELDS, MAX_CELL, MAX_ROWS, ROLES

Text = Annotated[str, Field(max_length=MAX_CELL)]
Angle = Literal["front", "side", "detail", "back", "pack", "context"]
Index = Annotated[int, Field(ge=0, lt=MAX_ROWS)]
TITLES = {
    "front": "正面",
    "side": "侧面",
    "detail": "细节",
    "back": "背面",
    "pack": "包装",
    "context": "场景",
}
ALIASES = {name: role for role in ROLES for name in FIELDS[role]}
ALIASES.update(
    {
        "hero": "front",
        "main": "front",
        "正": "front",
        "侧": "side",
        "正面照": "front",
        "侧拍": "side",
        "特写图": "detail",
        "scene": "context",
    }
)
ALIASES.update({str(i): r for i, r in enumerate(ROLES, 1)})
SPLIT = re.compile(r"[\s_.-]+")


class File(Source):
    folder: Label | None = None


class Input(Strict):
    sku: Text
    name: Text
    selling: Text = ""
    facts: Text = ""
    price: Text = ""
    names: dict[Angle, Text] = Field(default_factory=dict)
    # Index into the submitted, already staged files. Null excludes this angle.
    choices: dict[Angle, Annotated[int, Field(ge=0, lt=180)] | None] = Field(default_factory=dict)


class Batch(Strict):
    plan: RecordKey
    rows: list[Input] = Field(min_length=1, max_length=MAX_ROWS)
    files: list[File] = Field(default_factory=list, max_length=180)

    @model_validator(mode="after")
    def validate_indices(self):
        if any(x is not None and x >= len(self.files) for row in self.rows for x in row.choices.values()):
            raise ValueError("图片清单已变化，请重新选择")
        return self


class Match(Strict):
    index: Index
    sku: str
    unit: RecordKey | None = None
    stamp: str = ""
    result: Literal["new", "fill", "same", "conflict"]
    reasons: list[str]
    retain: list[str]
    matched: dict[Angle, int]
    card: Card | None = None
    price: str = ""


class Preview(Strict):
    token: SourceKey
    rows: list[Match]
    unused: list[int]


class Import(Approve):
    batch: Batch
    token: SourceKey
    selected: list[Index] = Field(min_length=1, max_length=MAX_ROWS)


class Imported(Strict):
    units: list[RecordKey]
    added: int
    filled: int


def detect(word):
    token = SPLIT.sub("", word).casefold()
    if re.fullmatch(r"0+[1-6]", token):
        token = token.lstrip("0")
    return ALIASES.get(token)


def assign(files, skus):
    by_sku = defaultdict(lambda: defaultdict(list))
    for idx, source in enumerate(files):
        stem = source.name.rsplit(".", 1)[0]
        if stem in skus:
            by_sku[stem]["front"].append(idx)
            continue
        for sku in sorted(skus, key=len, reverse=True):
            if stem.startswith(sku) and SPLIT.match(stem[len(sku) :]):
                if role := detect(stem[len(sku) :]):
                    by_sku[sku][role].append(idx)
                break
        else:
            if source.folder in skus and (role := detect(stem)):
                by_sku[source.folder][role].append(idx)
    return by_sku


def _match(row, files, auto):
    picked, errors = {}, []
    for role in ROLES:
        named = row.names.get(role, "").strip()
        if role in row.choices:
            if (i := row.choices[role]) is not None:
                picked[role] = i
            continue
        if named:
            candidates = [i for i, f in enumerate(files) if f.name == named]
            if not candidates:
                errors.append(f"{TITLES[role]}图未找到")
                continue
        else:
            candidates = auto[role]
        if len(candidates) > 1:
            errors.append(f"{TITLES[role]}图有 {len(candidates)} 张，请指定一张")
        elif candidates:
            picked[role] = candidates[0]
    return picked, errors


def _inspect(desk, con, batch, *, force=False):
    view = board.View(desk, con, batch.plan)
    counts = Counter(r.sku.strip() for r in batch.rows)
    automatic = assign(batch.files, {s for s in counts if pricing_rules.safe_sku(s)})
    used = defaultdict(list)
    output = []
    taken = set()
    for i, raw in enumerate(batch.rows):
        sku, name = raw.sku.strip(), raw.name.strip()
        photos, errors = _match(raw, batch.files, automatic[sku])
        retained = []
        unit = board.key("sku", sku) if pricing_rules.safe_sku(sku) else None
        if not unit:
            errors.append("需填写安全的货号，不能以公式符号开头")
        if counts[sku] > 1:
            errors.append("表内货号重复，请先区分")
        product = view.build(unit) if unit else None
        old = product.profile.card if product and product.profile.revision else None
        current = list(old.photos) if old else []
        existing = {p.key for p in current}
        for role, j in photos.items():
            f = batch.files[j]
            used[f.key].append(i)
            taken.add(j)
            if not art.medium(desk, f.key, force):
                errors.append(f"{TITLES[role]}图已失效")
            angle = TITLES[role]
            old_role = next((p for p in current if p.name.startswith(angle + " · ")), None)
            if old_role and old_role.key != f.key:
                errors.append(f"{angle}已有其他照片，请跳过这个角度或回档案手动更换")
                continue
            if f.key in existing and any(
                p.key == f.key
                and any(p.name.startswith(label + " · ") for label in TITLES.values() if label != angle)
                for p in current
            ):
                errors.append(f"{angle}在档案中已用作其他角度，请换图或跳过")
                continue
            if f.key not in existing:
                short_name = f.name[:230]
                current.append(Source(key=f.key, name=f"{angle} · {short_name}"))
        if not (old and old.name) and not name:
            errors.append("请补商品名")
        if (
            photos
            and "front" not in photos
            and "front" not in raw.choices
            and not (old and old.photos)
            and not errors
        ):
            errors.append("仅匹配到其他角度，请指定正面图或明确跳过")
        if not current and batch.files:
            errors.append("照片没有匹配，请手动选图")
        if len(current) > 6:
            errors.append("含旧照片超过 6 张，请减少选择")
        fields = {}
        for attr, label in [("name", "商品名"), ("selling", "卖点"), ("facts", "规格")]:
            new = getattr(raw, attr).strip()
            prior = getattr(old, attr, "") if old else ""
            if prior and new and prior != new:
                retained.append(f"{label}保留「{prior}」")
            fields[attr] = prior or new
        price = product.row.price if product else ""
        fill_price = False
        if raw.price.strip():
            try:
                supplied = pricing_rules.normalize(raw.price)
                if not price:
                    price = supplied
                    fill_price = True
                elif supplied != price:
                    retained.append(f"方案价保留 {price}")
            except AppError:
                errors.append("请检查价格格式")
        candidate = None
        if unit and fields["name"] and len(current) <= 6:
            try:
                candidate = Card(sku=sku, photos=current, **fields)
            except ValidationError:
                errors.append("名称限 120 字、规格与卖点各 300 字，照片不能重复")
        if not current and not batch.files:
            retained.append("无参考图，先建档")
        result = "new" if not old else "fill" if fill_price or candidate != old else "same"
        output.append(
            Match(
                index=i,
                sku=sku,
                unit=unit,
                stamp=product.row.stamp if product else "",
                result=result,
                reasons=errors,
                retain=retained,
                matched=photos,
                card=candidate,
                price=price,
            )
        )
    for rows in used.values():
        if len(rows) > 1:
            for j in set(rows):
                output[j].reasons.append("同一张照片分给了多个商品或角度，请核对")
    for match in output:
        if match.reasons or not match.card:
            match.result = "conflict"
    token = board.digest([view.plan.model_dump(), batch.model_dump(), [m.model_dump() for m in output]])
    return Preview(token=token, rows=output, unused=sorted(set(range(len(batch.files))) - taken))


def preview(desk, batch):
    with desk.session() as con:
        con.execute("BEGIN")
        return _inspect(desk, con, batch)


def commit(desk, req):
    board.require(req.confirmed)
    digest = board.digest(["series-import", req.model_dump()])
    batch = req.batch
    if len(set(req.selected)) != len(req.selected) or max(req.selected) >= len(batch.rows):
        raise AppError(422, "SELECTION", "请重新选择本批中的行")
    with desk.session(write=True) as con:
        if board.remember(desk, req.request_id, digest, con):
            return Imported(**desk.get(board.RECEIPT, req.request_id, con)["data"]["result"])
        check = _inspect(desk, con, batch, force=True)
        if check.token != req.token:
            raise board.stale()
        chosen = [check.rows[idx] for idx in req.selected]
        if any(m.result not in {"new", "fill"} for m in chosen):
            raise AppError(409, "IMPORT_CONFLICT", "请排除冲突或无变化的行")
        for m in chosen:
            old = desk.get(board.PROFILE, m.unit, con)
            if not old or old["data"] != m.card.model_dump():
                desk.put(board.PROFILE, m.unit, m.card.model_dump(), old["revision"] if old else 0, con)
        # Price belongs to the selected store. Never change global targets or another store.
        view = board.View(desk, con, batch.plan)
        for m in chosen:
            if not m.price:
                continue
            item = view.one(m.unit)
            if not item.edition.price:
                ed = item.edition.model_copy(update={"price": m.price})
                board.validate(view, item, ed)
                board.save_inside(view, item, ed)
        result = Imported(
            units=[m.unit for m in chosen],
            added=sum(m.result == "new" for m in chosen),
            filled=sum(m.result == "fill" for m in chosen),
        )
        desk.put(board.RECEIPT, req.request_id, {"request": digest, "result": result.model_dump()}, 0, con)
        return result

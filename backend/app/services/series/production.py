"""Compute a fill-only scope, then render the selected local assets without updating a store."""

from __future__ import annotations

from app.core.errors import AppError
from app.core.timeutil import new_id
from app.services import detail_pages as pages
from app.services import listings
from app.services.launch import art, board
from app.services.launch.types import Art, StoreEdition
from app.services.workdesk import Listing, Source

from . import studio
from .schema import Asset, Change, Cut, Design, ItemPlan, Outline, Warning


def slots(plan):
    return {
        **{s.key: s.label for s in plan.scheme.slots},
        **{"@" + k: "详情 · " + pages.NAMES[k] for k in plan.scheme.sections},
        **({"@copy": "上架文案"} if plan.scheme.copy_required else {}),
    }


def info(item):
    card = item.profile.card
    ed = item.edition
    return {
        "title": ed.title.strip(),
        "selling": ed.selling.strip() or card.selling.strip(),
        "facts": card.facts.strip(),
        "price": ed.price,
    }


def missing_fields(key, item, style):
    values = info(item)
    if key == "@copy":
        if not values["facts"] and not values["selling"]:
            return "缺少卖点或规格"
        if len(values["title"]) > 100:
            return "文案标题超过 100 字"
        if any(len(values[f]) > 100 for f in ["selling", "facts"]):
            return "请先精简卖点和规格到每项 100 字以内"
    elif key.startswith("@"):
        if len(item.row.sku) > 64:
            return "详情页货号限 64 字"
        if key == "@hero" and style.show_price and style.arrangement != "photo" and not values["price"]:
            return "样板需要本方案价"
        if key == "@specs" and not values["facts"]:
            return "缺少商品规格"
        if key == "@benefits" and not values["selling"]:
            return "缺少已核实的卖点"
        if len(values["title"]) > 100:
            return "详情标题超过 100 字"
    else:
        if style.show_selling and not values["selling"]:
            return "样板需要商品卖点"
        if style.show_price and not values["price"]:
            return "样板需要本方案价"
    return ""


def task(view, item, design):
    plan = view.plan
    labels = slots(plan)
    kinds = {s.key: s.kind for s in plan.scheme.slots}
    protected = {k for k in item.edition.images}
    if item.edition.listing:
        protected.add("@copy")
    if item.edition.page:
        protected.update("@" + b.kind for b in item.edition.page.blocks)
    existing = {c.key: c for c in item.row.cells}
    cut = design.cuts.get(item.row.unit, Cut())
    changes = []
    for k, label in labels.items():
        c = existing.get(k)
        change = Change(key=k, label=label, status="keep")
        if c and c.state == "review":
            change.status, change.note = "review", c.issue
        elif k in protected:
            change.note = "保留原稿"
        elif k not in design.targets:
            change.note = "未选择"
        elif why := missing_fields(
            k,
            item,
            style_for(design.style, plan, k, design.targets) if not k.startswith("@") else design.style,
        ):
            change.status, change.note = "missing", why
        elif k == "@copy" or (k.startswith("@") and design.style.arrangement == "type"):
            change.status = "make"
        else:
            try:
                photo = studio.photo(item, cut, kinds.get(k, k.removeprefix("@")))
                if not art.medium(view.desk, photo.key):
                    raise art.unavailable()
                change.status, change.source = "make", photo.key
            except AppError as e:
                change.status, change.note = "missing", e.message
        changes.append(change)
    return ItemPlan(
        fields=info(item),
        **{k: getattr(item.row, k) for k in ["sku", "unit", "stamp", "name"]},
        changes=changes,
    )


def outline(view, design):
    if not set(design.targets).issubset(slots(view.plan)):
        raise AppError(409, "SERIES_TARGET", "样板内有当前方案未设置的项目，请重新选择图位")
    lines = [task(view, view.checked(p), design) for p in design.picks]
    if sum(c.status == "make" for line in lines for c in line.changes) > 90:
        raise AppError(422, "SERIES_LIMIT", "本批最多制作 90 项，请减少商品或图位")
    return Outline(
        lines=lines,
        proof=board.digest(
            [design.model_dump(include=set(Design.model_fields)), [l.model_dump() for l in lines]]
        ),
    )


def listing_for(item, style):
    fields = info(item)
    keys = ["selling", "facts"] if style.copy_order == "selling" else ["facts", "selling"]
    points = list(dict.fromkeys(fields[k] for k in keys if fields[k]))
    return Listing(
        title=fields["title"],
        points=points,
        description=" · ".join(points),
        keywords=list(
            dict.fromkeys([item.profile.card.name[:32]] + [point for point in points if len(point) <= 32])
        ),
    )


def unique_config(config, key, targets):
    # The first selected photo matches the trial. Each additional angle gets a distinct composition.
    chosen = [s for s in config.scheme.slots if s.key in targets]
    idx = next((i for i, s in enumerate(chosen) if s.key == key), 0)
    slot = next((s for s in config.scheme.slots if s.key == key), None)
    return idx, slot.kind if slot else ""


def style_for(style, config, key, targets):
    if key.startswith("@"):
        return style.model_copy(
            update={
                "headline": False,
                "show_selling": False,
                "show_price": False,
                "scale": 0.72,
                "x": 0.5,
                "y": 0.5,
            }
        )
    idx, kind = unique_config(config, key, targets)
    if kind == "white":
        return style.model_copy(
            update={
                "set": "plain",
                "paper": "#FFFFFF",
                "shadow": 0.0,
                "x": 0.5,
                "y": 0.5,
                "scale": 0.78,
                "headline": False,
                "show_price": False,
                "show_selling": False,
            }
        )
    if kind == "scene" and style.scene_backdrop != "match":
        style = style.model_copy(update={"set": style.scene_backdrop})
    if idx == 0:
        return style
    factors = {"scene": 0.86, "selling": 0.8, "detail": 1.14, "spec": 0.9}
    scale = round(min(0.82, max(0.23, style.scale * factors.get(kind, 0.92) - idx * 0.011)), 3)
    updates = {"scale": scale}
    if kind == "detail":
        updates.update(x=0.5, y=0.5, headline=False, show_selling=False, show_price=False)
    return style.model_copy(update=updates)


def make_asset(desk, item, plan, cut, style, fields, size=None):
    img = studio.original(desk, cut.source)
    protected = studio.protected_layer(desk, img, cut)
    size = size or studio.output_size(plan.scheme.sizes.targets[0])
    try:
        frame, record = studio.compose(img, cut, style, fields, size, protected)
    except AppError as exc:
        if exc.code != "TEXT_OVERFLOW":
            raise
        frame, record = studio.compose(img, cut, style, {}, size, protected)
        record.warnings.append(Warning(level="error", message="文字溢出，未放入稿件。请缩短后重新排版"))
        record.fields = {
            role: fields[role]
            for role, on in (
                ("title", style.headline),
                ("selling", style.show_selling),
                ("price", style.show_price),
            )
            if on
        }
    return studio.save_image(desk, frame), record


def source_recipe(desk, item, key, pic, con):
    if not pic.media or pic.mark:
        return None
    stored = desk.get("series_asset", board.key("series", item.storage_id, key, pic.media), con)
    return Asset.model_validate(stored["data"]) if stored else None


def existing(desk, item):
    assets = {}
    with desk.session() as con:
        for key, pic in item.edition.images.items():
            if recipe := source_recipe(desk, item, key, pic, con):
                assets[key] = recipe
        if page := item.edition.page:
            for block in page.visible():
                key = "@" + block.kind
                if not block.photo or sum(b.kind == block.kind for b in page.visible()) != 1:
                    continue
                if recipe := source_recipe(desk, item, key, Art(media=block.photo), con):
                    assets[key] = recipe
    return assets


def add_block(item, edition, k, style, source):
    kind = k[1:]
    values = info(item)
    role = {
        "hero": "selling",
        "specs": "facts",
        "benefits": "selling",
        "detail": "facts",
        "scene": "selling",
    }[kind]
    title = values["title"] if kind == "hero" else pages.NAMES[kind]
    page = edition.page
    layout = style.arrangement
    if layout == "photo" and kind in {"benefits", "specs"}:
        layout = "stack"
    block = pages.Block(
        id=new_id(),
        kind=kind,
        layout=layout,
        photo=source or "",
        title=title,
        tag="" if kind == "hero" else values["title"][:36],
        body=values[role],
        height=98 if kind == "hero" else 80,
        price=bool(kind == "hero" and style.show_price and edition.price and (not page or page.price)),
    )
    if not page:
        page = pages.Page(
            name=values["title"],
            sku=item.row.sku,
            theme=style.theme,
            font=style.font,
            width=1080,
            price=edition.price,
            photos=[Source(key=source, name=pages.NAMES[kind])] if source else [],
            blocks=[block],
        )
    else:
        if source and source not in {s.key for s in page.photos}:
            page.photos.append(Source(key=source, name=pages.NAMES[kind]))
        page.blocks.append(block)
    edition.page = page


def initial(desk, plan, item, line, design):
    ed = item.edition.model_copy(deep=True)
    assets = existing(desk, item)
    added = []
    wanted = [c.key for c in line.changes if c.status == "make"]
    for c in line.changes:
        if c.key not in wanted:
            continue
        k = c.key
        if k == "@copy":
            ed.listing = listing_for(item, design.style)
        else:
            style = style_for(design.style, plan, k, wanted)
            media = None
            if c.source:
                cut = design.cuts.get(line.unit, Cut()).model_copy(update={"source": c.source})
                media, asset = make_asset(
                    desk,
                    item,
                    plan,
                    cut,
                    style,
                    {} if k.startswith("@") else info(item),
                    (1080, 1080) if k.startswith("@") else None,
                )
                assets[k] = asset
            if k.startswith("@"):
                add_block(item, ed, k, style, media)
            else:
                ed.images[k] = Art(media=media)
        added.append(k)
    check(desk, plan, item, ed)
    return ed, assets, added


def check(desk, plan, item, ed):
    StoreEdition.model_validate(ed.model_dump())
    listings.allowed_words([ed.title, ed.selling, ed.price])
    if ed.listing:
        listings.allowed_words(listings.fields(ed.listing))
    if ed.page:
        board.check_page(desk, ed.page, item.row.sku, plan.scheme, True)

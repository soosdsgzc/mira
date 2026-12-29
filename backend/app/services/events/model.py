"""Immutable inputs and visible dependencies for an activity edition."""

from __future__ import annotations

from datetime import date
from typing import Annotated, Literal

from pydantic import Field, model_validator

from app.services.launch.board import digest
from app.services.loft.model import Scene as LoftSceneData
from app.services.workdesk import RecordKey, SourceKey, Strict

Size = Literal[0, 1, 2, 3]
Slot = Annotated[str, Field(pattern=r"^[01][0-3][0-3]$")]
Label = Annotated[str, Field(min_length=1, max_length=120, pattern=r"\S")]
Color = Annotated[str, Field(pattern=r"^#[A-Fa-f0-9]{6}$")]
Cents = Annotated[int, Field(gt=0, le=9999900)]
SIZES = [(1080, 1080), (1080, 1440), (1080, 1920), (1920, 1080)]
DateText = Annotated[str, Field(pattern=r"^(\d{4}-\d{2}-\d{2})?$")]


class Brand(Strict):
    name: Label
    logo: SourceKey | None = None
    background: SourceKey | None = None
    ink: Color | None = None
    accent: Color | None = None
    font: Literal["song", "modern"] = "song"
    badge: str = Field(default="礼盒价", max_length=8)


class Product(Strict):
    sku: Label
    name: Label
    role: Literal["主推", "搭配", "赠品"]
    original: SourceKey
    image: SourceKey
    unit: RecordKey | None = None
    stamp: str = Field(default="", max_length=64)
    price: Cents | None = None
    sub: str = Field(default="", max_length=80)


class Move(Strict):
    x: float = Field(ge=-1, le=1)
    y: float = Field(ge=-1, le=1)
    s: float = Field(ge=0.1, le=2)
    shadow: float = Field(ge=0, le=2)


class LoftScene(Strict):
    """An immutable snapshot of one saved loft scene revision."""

    id: RecordKey
    revision: int = Field(ge=1)
    name: Label
    scene: LoftSceneData


def loft_visible(loft, r):
    """Only what the activity renderer actually reads from a reused loft scene.

    Visual identity is the background, foreground, lighting and the table
    baseline for this slot's format. Library name, scene id, revision and the
    unused format's poses do not change the activity pixels, so they stay out
    of the review signature.
    """
    scene = loft.scene
    frame = scene.frames["pt" if r in (1, 2) else "sq"]
    return {
        "background": scene.background,
        "overlay": scene.overlay,
        "overlayBox": scene.overlayBox.model_dump(),
        "strokes": [stroke.model_dump() for stroke in scene.strokes],
        "light": scene.light,
        "shade": scene.shade,
        "soft": scene.soft,
        "length": scene.length,
        "floor": frame.floor,
    }


class Page(Strict):
    layout: Literal[0, 1, 2] = 0
    scene: Size = 0
    title: Label | None = None
    front: Size = 0
    moves: dict[Literal["p1", "p2", "p3", "price", "title"], Move] = Field(
        default_factory=dict
    )
    locked: list[Literal["p1", "p2", "p3", "price", "title"]] = Field(
        default_factory=list, max_length=5
    )
    detached: bool = False
    loft: LoftScene | None = None


class Phase(Strict):
    title: Label
    starts: DateText = ""
    price: Cents | None = None
    show: bool = False
    singles: bool = False
    caption: str = Field(default="", max_length=40)


class Design(Strict):
    name: Label
    brand: Brand
    brandId: RecordKey | None = None
    brandVersion: int = Field(ge=0, default=0)
    products: list[Product] = Field(min_length=2, max_length=3)
    phases: list[Phase] = Field(min_length=2, max_length=2)
    ends: DateText = ""
    formats: list[Size] = Field(min_length=1, max_length=4)
    pages: dict[Slot, Page] = Field(default_factory=dict, max_length=32)

    @model_validator(mode="after")
    def sane(self):
        dates = [
            date.fromisoformat(t)
            for t in [*(p.starts for p in self.phases), self.ends]
            if t
        ]
        if dates != sorted(dates) or len(set(self.formats)) != len(self.formats):
            raise ValueError("档期顺序或尺寸不正确")
        if (
            len({p.sku.strip() for p in self.products}) != len(self.products)
            or sum(p.role == "主推" for p in self.products) != 1
        ):
            raise ValueError("需要不同货号和一个主推")
        return self

    def slots(self):
        return [
            f"{p}{i}{r}"
            for p in range(2)
            for i in range(len(self.products) + 1)
            for r in sorted(self.formats)
        ]

    def visible(self, k):
        phase, i, r = map(int, k)
        group = self.phases[phase]
        page = self.pages.get(k, Page())
        members = [self.products[i - 1]] if i else self.products
        price = (
            (members[0].price if group.singles and members[0].role != "赠品" else None)
            if i
            else group.price
            if group.show
            else None
        )
        label = page.title or (members[0].name if i else group.title)
        style = page.model_dump(exclude={"title", "locked", "detached", "loft"})
        if page.loft is not None:
            # Only pages that actually use a loft scene change their signature;
            # older activities keep exactly the same visible fingerprint.
            style["loft"] = loft_visible(page.loft, r)
        brand = self.brand.model_dump()
        if not price:
            style["moves"].pop("price", None)
            brand.pop("badge")
        if i:
            brand.pop("badge", None)
        return dict(
            slot=k,
            brand=brand,
            products=[
                m.model_dump(exclude={"price", "stamp", "unit", "original"})
                for m in members
            ],
            title=label,
            price=price,
            style=style,
            starts=group.starts,
            ends=self.ends if phase else "",
            caption=group.caption,
        )

    def signatures(self):
        return {k: digest(self.visible(k)) for k in self.slots()}


class Save(Strict):
    revision: int = Field(ge=0)
    design: Design


class BrandSave(Strict):
    revision: int = Field(ge=0)
    brand: Brand


class Note(Strict):
    text: str = Field(min_length=1, max_length=280, pattern=r"\S")
    x: float = Field(ge=0, le=1)
    y: float = Field(ge=0, le=1)
    resolved: bool = False


class Review(Strict):
    revision: int = Field(gt=0)
    proofs: dict[Slot, SourceKey] = Field(default_factory=dict, max_length=32)
    notes: dict[Slot, Note] = Field(default_factory=dict, max_length=32)
    revoke: list[Slot] = Field(default_factory=list, max_length=32)
    confirmed: bool


class Pack(Strict):
    revision: int = Field(gt=0)
    mode: Literal["full", "delta"]
    confirmed: bool
    request_id: RecordKey


class Receipt(Strict):
    id: RecordKey
    version: int
    time: str
    mode: Literal["full", "delta"]
    changed: list[Slot]
    removed: list[Slot]
    files: dict[Slot, SourceKey]
    signatures: dict[Slot, SourceKey]
    names: dict[Slot, str]
    prices: dict[Slot, int | None]


class State(Strict):
    id: RecordKey
    revision: int
    updated: str
    design: Design
    signatures: dict[Slot, SourceKey]
    approved: dict[Slot, SourceKey]
    notes: dict[Slot, Note]
    last: Receipt | None
    changed: list[Slot]
    removed: list[Slot]
    expired: bool
    warnings: list[str]


class Summary(Strict):
    id: RecordKey
    name: str
    revision: int
    updated: str
    ends: str = ""

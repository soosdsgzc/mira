"""Contracts for the loft studio: scenes, placement, designs, packs and scene sets.

Every image value is a local workdesk source digest (64 lowercase hex); every
record identifier is a 32 lowercase hex id. Nothing here touches files, the
network or a model. The JSON names match `frontend/src/loft/model.ts` exactly.
"""

from __future__ import annotations

import hashlib
import json
from typing import Annotated, Literal

from pydantic import Field, field_validator, model_validator

from app.services.workdesk import RecordKey, SourceKey, Strict

Shape = Literal["tall", "jar", "box"]
Format = Literal["sq", "pt"]
Tool = Literal["keep", "erase"]
Mode = Literal["full", "delta"]

SHAPES: tuple[Shape, ...] = ("tall", "jar", "box")
FORMATS: tuple[Format, ...] = ("sq", "pt")
SIZES: dict[Format, tuple[int, int]] = {"sq": (1080, 1080), "pt": (1080, 1440)}

Slot = Annotated[str, Field(pattern=r"^[a-f0-9]{32}-(sq|pt)$")]
Name = Annotated[str, Field(min_length=1, max_length=120, pattern=r"\S")]
Sku = Annotated[str, Field(min_length=1, max_length=120, pattern=r"\S")]
Stamp = Annotated[str, Field(max_length=256)]
Shadow = Annotated[float, Field(ge=0, le=1)]


def make_slot(product_id: str, fmt: Format) -> str:
    return f"{product_id}-{fmt}"


def split_slot(value: str) -> tuple[str, Format]:
    if not isinstance(value, str) or len(value) < 4 or value[-3] != "-":
        raise ValueError("画面槽位无效")
    pid, fmt = value[:-3], value[-2:]
    if fmt not in FORMATS or len(pid) != 32 or any(c not in "0123456789abcdef" for c in pid):
        raise ValueError("画面槽位无效")
    return pid, fmt  # type: ignore[return-value]


def digest(value: object) -> str:
    return hashlib.sha256(
        json.dumps(
            value, sort_keys=True, ensure_ascii=False, allow_nan=False, separators=(",", ":")
        ).encode("utf-8")
    ).hexdigest()


class Dot(Strict):
    x: float = Field(ge=0, le=1)
    y: float = Field(ge=0, le=1)


class Rect(Strict):
    """Free placement box; overlay boxes may sit partly outside the frame."""

    x: float = Field(ge=-1, le=1)
    y: float = Field(ge=-1, le=1)
    w: float = Field(gt=0, le=2)
    h: float = Field(gt=0, le=2)


class Protect(Strict):
    """Protection box in normalized product-image coordinates, fully in frame."""

    x: float = Field(ge=0, le=1)
    y: float = Field(ge=0, le=1)
    w: float = Field(gt=0, le=1)
    h: float = Field(gt=0, le=1)

    @model_validator(mode="after")
    def inside(self) -> "Protect":
        if self.x + self.w > 1 + 1e-9 or self.y + self.h > 1 + 1e-9:
            raise ValueError("保护区不能超出商品图片范围")
        return self


class Stroke(Strict):
    tool: Tool
    radius: float = Field(ge=0.001, le=0.2)
    dots: list[Dot] = Field(max_length=400)


class Pose(Strict):
    x: float = Field(ge=0, le=1)
    y: float = Field(ge=-0.6, le=0.6)
    s: float = Field(ge=0.15, le=1.8)


class Frame(Strict):
    floor: float = Field(ge=0.3, le=0.98)
    head: float = Field(ge=0, le=0.6)
    left: float = Field(ge=0, le=1)
    right: float = Field(ge=0, le=1)
    poses: dict[Shape, Pose]

    @field_validator("poses")
    @classmethod
    def all_shapes(cls, value: dict[str, Pose]) -> dict[str, Pose]:
        if set(value) != set(SHAPES):
            raise ValueError("每个画幅都要给出三类外形的默认摆法")
        return value

    @model_validator(mode="after")
    def span(self) -> "Frame":
        if not self.left < self.right:
            raise ValueError("台面左右边界必须左小右大")
        return self


class Scene(Strict):
    background: SourceKey
    overlay: SourceKey | None
    overlayBox: Rect
    strokes: list[Stroke] = Field(max_length=80)
    light: float = Field(ge=-1, le=1)
    shade: float = Field(ge=0, le=1)
    soft: float = Field(ge=0, le=1)
    length: float = Field(ge=0, le=1)
    frames: dict[Format, Frame]

    @field_validator("frames")
    @classmethod
    def both_formats(cls, value: dict[str, Frame]) -> dict[str, Frame]:
        if set(value) != set(FORMATS):
            raise ValueError("场景需要同时包含方图和竖版两种画幅")
        return value


class Product(Strict):
    id: RecordKey
    sku: Sku
    name: Name
    image: SourceKey
    original: SourceKey
    shape: Shape
    unit: RecordKey | None
    stamp: Stamp
    protect: Protect | None


class Design(Strict):
    name: Name
    scene: Scene
    products: list[Product] = Field(min_length=1, max_length=20)
    overrides: dict[Slot, Pose]
    samples: list[RecordKey] = Field(min_length=1, max_length=3)
    expanded: bool
    libraryId: RecordKey | None
    libraryRevision: int = Field(ge=0)
    shadows: dict[Slot, Shadow] = Field(default_factory=dict, max_length=40)

    @model_validator(mode="after")
    def coherent(self) -> "Design":
        ids = [p.id for p in self.products]
        if len(set(ids)) != len(ids):
            raise ValueError("商品编号不能重复")
        skus = [p.sku.strip().casefold() for p in self.products]
        if len(set(skus)) != len(skus):
            raise ValueError("同一摄影棚里的货号不能重复")
        if len(set(self.samples)) != len(self.samples):
            raise ValueError("试样商品不能重复")
        if not set(self.samples).issubset(ids):
            raise ValueError("试样必须来自当前商品")
        by_id = {p.id: p for p in self.products}
        for key in self.overrides:
            pid, _ = split_slot(key)
            if pid not in by_id:
                raise ValueError("单张姿势引用了不存在的商品")
        for key in self.shadows:
            pid, _ = split_slot(key)
            if pid not in by_id:
                raise ValueError("单张阴影引用了不存在的商品")
        if self.libraryId is None and self.libraryRevision != 0:
            raise ValueError("未引用摄影棚场景时版本必须为 0")
        if self.libraryId is not None and self.libraryRevision < 1:
            raise ValueError("引用摄影棚场景时必须指定存在的版本")
        return self

    def active_products(self) -> list[Product]:
        if self.expanded:
            return list(self.products)
        chosen = set(self.samples)
        return [p for p in self.products if p.id in chosen]

    def slots(self) -> list[str]:
        return [make_slot(p.id, f) for p in self.active_products() for f in FORMATS]

    def product_of_slot(self, key: str) -> Product:
        pid, _ = split_slot(key)
        for p in self.products:
            if p.id == pid:
                return p
        raise ValueError("画面槽位对应的商品不存在")

    def visible(self, key: str) -> dict:
        """Everything that changes the rendered JPEG for one slot, and nothing else."""
        pid, fmt = split_slot(key)
        product = next((p for p in self.products if p.id == pid), None)
        if product is None:
            raise ValueError("画面槽位对应的商品不存在")
        frame = self.scene.frames[fmt]
        pose = self.overrides.get(key) or frame.poses[product.shape]
        width, height = SIZES[fmt]
        scene = {
            "background": self.scene.background,
            "overlay": self.scene.overlay,
            "overlayBox": self.scene.overlayBox.model_dump(),
            "strokes": [stroke.model_dump() for stroke in self.scene.strokes],
            "light": self.scene.light,
            "shade": self.scene.shade,
            "soft": self.scene.soft,
            "length": self.scene.length,
            "floor": frame.floor,
            "head": frame.head,
            "left": frame.left,
            "right": frame.right,
        }
        if self.scene.overlay:
            # The foreground overlay's own shadow still follows scene.shade. A
            # per-slot product shade is only a real difference when it differs
            # from the shared value; equal values must keep the old signature.
            if key in self.shadows and self.shadows[key] != self.scene.shade:
                scene["productShade"] = self.shadows[key]
        else:
            # Without an overlay only the product shadow consumes shade, so
            # the slot's effective value is all that matters; unrelated shared
            # shade edits must not force this slot to be reviewed again.
            scene["shade"] = (
                self.shadows[key] if key in self.shadows else self.scene.shade
            )
        return {
            "slot": key,
            "format": fmt,
            "size": [width, height],
            "scene": scene,
            "product": {
                "image": product.image,
                "shape": product.shape,
                "protect": product.protect.model_dump() if product.protect else None,
            },
            "pose": pose.model_dump(),
        }

    def signatures(self) -> dict[str, str]:
        return {key: digest(self.visible(key)) for key in self.slots()}


class Save(Strict):
    revision: int = Field(ge=0)
    design: Design


class Review(Strict):
    revision: int = Field(gt=0)
    confirmed: bool
    proofs: dict[Slot, SourceKey] = Field(default_factory=dict, max_length=40)
    revoke: list[Slot] = Field(default_factory=list, max_length=40)


class PackOrder(Strict):
    revision: int = Field(gt=0)
    mode: Mode
    request_id: RecordKey
    confirmed: bool


class Pack(Strict):
    id: RecordKey
    version: int = Field(ge=1)
    time: str
    mode: Mode
    changed: list[Slot]
    removed: list[Slot]
    files: dict[Slot, SourceKey]
    signatures: dict[Slot, SourceKey]
    names: dict[Slot, str]

    @model_validator(mode="after")
    def coherent_lists(self) -> "Pack":
        if len(set(self.changed)) != len(self.changed):
            raise ValueError("改动清单不能重复")
        if len(set(self.removed)) != len(self.removed):
            raise ValueError("移除清单不能重复")
        if set(self.changed) & set(self.removed):
            raise ValueError("改动清单与移除清单不能冲突")
        return self


class State(Strict):
    id: RecordKey
    revision: int
    updated: str
    design: Design
    signatures: dict[Slot, SourceKey]
    approved: dict[Slot, SourceKey]
    changed: list[Slot]
    last: Pack | None


class Summary(Strict):
    id: RecordKey
    revision: int
    updated: str
    name: str


class SetSave(Strict):
    revision: int = Field(ge=0)
    name: Name
    scene: Scene


class Kit(Strict):
    id: RecordKey
    revision: int
    updated: str
    name: Name
    scene: Scene

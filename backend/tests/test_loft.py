"""Loft studio: contracts, 20-product delivery, segmented review, packs and sets."""

from __future__ import annotations

import hashlib
import io
import json
import os
from concurrent.futures import ThreadPoolExecutor
from copy import deepcopy
from zipfile import ZipFile

import pytest
from pydantic import ValidationError
from PIL import Image

from app.core.errors import AppError
from app.core.timeutil import new_id
from app.main import create_app
from app.services.loft import model, store
from app.services.workdesk import Workdesk
from tests.conftest import TEST_AUTH

ROOT = "/api/v1/studio-batch/"
LOFT = ROOT + "loft/"
PROJECTS = LOFT + "projects/"
SETS = LOFT + "sets/"
SOURCES = ROOT + "sources"
SHAPES = ("tall", "jar", "box")


def ok(response):
    assert response.status_code == 200, response.text[:500]
    return response.json()


@pytest.fixture
def ui(client, auth):
    client.headers.update(auth)
    return client


@pytest.fixture
def stage(ui, png_bytes):
    def make(color=(180, 120, 80), size=(96, 96), fmt="PNG"):
        ext = "jpg" if fmt == "JPEG" else "png"
        mime = "image/jpeg" if fmt == "JPEG" else "image/png"
        blob = png_bytes(tuple(color), tuple(size), fmt=fmt)
        return ok(
            ui.post(SOURCES, files={"file": (f"pic.{ext}", blob, mime)})
        )["key"]

    return make


def proof_for(ui, stage, slot, color=None):
    fmt = slot.rsplit("-", 1)[1]
    size = (1080, 1080) if fmt == "sq" else (1080, 1440)
    if color is None:
        seed = hashlib.sha256(slot.encode()).digest()
        color = (seed[0], seed[1], seed[2])
    return stage(color, size=size, fmt="JPEG")


def frame() -> dict:
    return {
        "floor": 0.66,
        "head": 0.1,
        "left": 0.12,
        "right": 0.9,
        "poses": {shape: {"x": 0.5, "y": 0.0, "s": 0.8} for shape in SHAPES},
    }


def scene(background: str, overlay: str | None = None, light: float = -0.25) -> dict:
    return {
        "background": background,
        "overlay": overlay,
        "overlayBox": {"x": 0.18, "y": 0.22, "w": 0.6, "h": 0.6},
        "strokes": [
            {
                "tool": "keep",
                "radius": 0.04,
                "dots": [{"x": 0.3, "y": 0.75}, {"x": 0.36, "y": 0.8}],
            }
        ],
        "light": light,
        "shade": 0.45,
        "soft": 0.5,
        "length": 0.4,
        "frames": {"sq": frame(), "pt": frame()},
    }


def build_design(stage, count=20, expanded=False, samples=None, **extra):
    background = stage((208, 204, 196))
    overlay = stage((36, 96, 58), size=(40, 40))
    products = []
    for i in range(count):
        key = stage(((60 + i * 9) % 255, (90 + i * 5) % 255, (150 + i * 3) % 255))
        products.append(
            {
                "id": f"{i + 1:032x}",
                "sku": f"LF-{i + 1:02d}",
                "name": f"演练商品{i + 1}",
                "image": key,
                "original": key,
                "shape": SHAPES[i % 3],
                "unit": None,
                "stamp": f"stamp-{i + 1}",
                "protect": None,
            }
        )
    if samples is None:
        samples = [p["id"] for p in products[: min(3, count)]]
    design = {
        "name": "窗边石台",
        "scene": scene(background, overlay),
        "products": products,
        "overrides": {},
        "samples": samples,
        "expanded": expanded,
        "libraryId": None,
        "libraryRevision": 0,
    }
    design.update(extra)
    return design


def save(ui, url, design, revision):
    return ok(ui.put(url, json={"revision": revision, "design": design}))


def review(ui, url, state, proofs=None, revoke=None, confirmed=True):
    return ok(
        ui.post(
            url + "/review",
            json={
                "revision": state["revision"],
                "confirmed": confirmed,
                "proofs": proofs or {},
                "revoke": revoke or [],
            },
        )
    )


def pack(ui, url, state, mode="full", request_id=None, confirmed=True):
    return ok(
        ui.post(
            url + "/packs",
            json={
                "revision": state["revision"],
                "mode": mode,
                "request_id": request_id or new_id(),
                "confirmed": confirmed,
            },
        )
    )


def ready_project(ui, stage, count=3):
    design = build_design(stage, count=count, expanded=True)
    url = PROJECTS + new_id()
    state = save(ui, url, design, 0)
    proofs = {slot: proof_for(ui, stage, slot) for slot in state["signatures"]}
    state = review(ui, url, state, proofs=proofs)
    return url, design, state, proofs


# ---------------------------------------------------------------------------
# Pure contract tests (no server or files)


def raw_design() -> dict:
    products = []
    for i in range(3):
        key = f"{i + 1:x}" * 64
        products.append(
            {
                "id": f"{i + 1:032x}",
                "sku": f"RAW-{i + 1}",
                "name": f"样{i + 1}",
                "image": key,
                "original": key,
                "shape": SHAPES[i],
                "unit": None,
                "stamp": "s",
                "protect": {"x": 0.1, "y": 0.2, "w": 0.5, "h": 0.4},
            }
        )
    return {
        "name": "场景",
        "scene": scene("a" * 64, "b" * 64),
        "products": products,
        "overrides": {},
        "samples": [p["id"] for p in products],
        "expanded": False,
        "libraryId": None,
        "libraryRevision": 0,
    }


def test_model_active_signatures_before_expand():
    data = raw_design()
    d = model.Design.model_validate(data)
    sigs = d.signatures()
    assert len(sigs) == 6 and set(sigs) == {f"{p['id']}-{f}" for p in data["products"] for f in ("sq", "pt")}
    data["samples"] = data["samples"][:2]
    partial = model.Design.model_validate(data)
    assert len(partial.signatures()) == 4
    assert all(partial.signatures()[k] == sigs[k] for k in partial.signatures())
    data["expanded"] = True
    assert len(model.Design.model_validate(data).signatures()) == 6


def test_model_signature_isolation():
    data = raw_design()
    data["expanded"] = True
    d = model.Design.model_validate(data)
    base = d.signatures()

    def changed(other):
        return sorted(k for k, v in other.signatures().items() if base[k] != v)

    slot = f"{data['products'][1]['id']}-pt"
    one = deepcopy(data)
    one["overrides"] = {slot: {"x": 0.58, "y": 0.05, "s": 0.82}}
    assert changed(model.Design.model_validate(one)) == [slot]

    shared = deepcopy(data)
    shared["scene"]["light"] = 0.8
    assert len(changed(model.Design.model_validate(shared))) == 6

    pt = deepcopy(data)
    pt["scene"]["frames"]["pt"]["floor"] = 0.7
    assert changed(model.Design.model_validate(pt)) == sorted(
        f"{p['id']}-pt" for p in data["products"]
    )

    pose = deepcopy(data)
    pose["overrides"] = {
        f"{data['products'][0]['id']}-sq": {"x": 0.5, "y": 0.0, "s": 0.8}
    }
    pose["scene"]["frames"]["sq"]["poses"]["tall"]["s"] = 0.9
    # A single-slot override takes priority over the shared shape pose, so the
    # only tall product keeps its original agreed placement.
    assert changed(model.Design.model_validate(pose)) == []

    stroke = deepcopy(data)
    stroke["scene"]["strokes"][0]["dots"].append({"x": 0.7, "y": 0.8})
    assert len(changed(model.Design.model_validate(stroke))) == 6

    box = deepcopy(data)
    box["scene"]["overlayBox"]["x"] = -0.2
    assert len(changed(model.Design.model_validate(box))) == 6

    image = deepcopy(data)
    image["products"][2]["image"] = "c" * 64
    assert changed(model.Design.model_validate(image)) == sorted([
        f"{image['products'][2]['id']}-sq",
        f"{image['products'][2]['id']}-pt",
    ])

    shape = deepcopy(data)
    shape["products"][2]["shape"] = "tall"
    assert changed(model.Design.model_validate(shape)) == sorted([
        f"{shape['products'][2]['id']}-sq",
        f"{shape['products'][2]['id']}-pt",
    ])

    protect = deepcopy(data)
    protect["products"][1]["protect"]["w"] = 0.6
    assert changed(model.Design.model_validate(protect)) == sorted([
        f"{protect['products'][1]['id']}-sq",
        f"{protect['products'][1]['id']}-pt",
    ])

    meta = deepcopy(data)
    meta["products"][0]["sku"] = "OTHER"
    meta["products"][0]["name"] = "改名"
    meta["products"][0]["stamp"] = "new-stamp"
    meta["products"][0]["original"] = "d" * 64
    meta["name"] = "另一个项目名"
    assert changed(model.Design.model_validate(meta)) == []


def mutate(case: str) -> dict:
    data = raw_design()
    if case == "too_many":
        data["products"] = [
            {**data["products"][0], "id": f"{i + 1:032x}", "sku": f"S-{i}"}
            for i in range(21)
        ]
        data["samples"] = [data["products"][0]["id"]]
    elif case == "none":
        data["products"] = []
        data["samples"] = [f"{1:032x}"]
    elif case == "repeat_id":
        data["products"][1]["id"] = data["products"][0]["id"]
        data["samples"] = [data["products"][0]["id"]]
    elif case == "repeat_sku":
        data["products"][1]["sku"] = data["products"][0]["sku"].lower()
    elif case == "samples_long":
        data["samples"] = [data["products"][0]["id"]] * 2 + [
            data["products"][1]["id"],
            data["products"][2]["id"],
        ]
    elif case == "samples_outside":
        data["samples"] = ["f" * 32]
    elif case == "override_slot":
        data["overrides"] = {"f" * 32 + "-sq": {"x": 0.5, "y": 0.0, "s": 0.8}}
    elif case == "override_range":
        data["overrides"] = {f"{data['products'][0]['id']}-sq": {"x": 0.5, "y": -0.7, "s": 0.8}}
    elif case == "shape":
        data["products"][0]["shape"] = "cup"
    elif case == "protect_over":
        data["products"][0]["protect"]["x"] = 0.8
    elif case == "protect_negative":
        data["products"][0]["protect"]["x"] = -0.1
    elif case == "overlay_out":
        data["scene"]["overlayBox"]["x"] = 1.2
    elif case == "overlay_zero":
        data["scene"]["overlayBox"]["w"] = 0
    elif case == "frame_missing":
        del data["scene"]["frames"]["pt"]
    elif case == "frame_pose_missing":
        del data["scene"]["frames"]["sq"]["poses"]["box"]
    elif case == "frame_span":
        data["scene"]["frames"]["sq"]["left"] = 0.9
    elif case == "frame_floor":
        data["scene"]["frames"]["sq"]["floor"] = 0.2
    elif case == "frame_head":
        data["scene"]["frames"]["pt"]["head"] = 0.7
    elif case == "light":
        data["scene"]["light"] = 1.01
    elif case == "shade":
        data["scene"]["shade"] = -0.01
    elif case == "stroke_radius":
        data["scene"]["strokes"][0]["radius"] = 0.0005
    elif case == "stroke_many":
        data["scene"]["strokes"] = [
            {"tool": "keep", "radius": 0.02, "dots": [{"x": 0.5, "y": 0.5}]}
        ] * 81
    elif case == "stroke_dots":
        data["scene"]["strokes"][0]["dots"] = [{"x": 0.5, "y": 0.5}] * 401
    elif case == "dot":
        data["scene"]["strokes"][0]["dots"] = [{"x": 1.2, "y": 0.5}]
    elif case == "tool":
        data["scene"]["strokes"][0]["tool"] = "paint"
    elif case == "background_url":
        data["scene"]["background"] = "https://example.com/a.png"
    elif case == "background_path":
        data["scene"]["background"] = "../" + "a" * 62
    elif case == "product_path":
        data["products"][0]["image"] = "/etc/passwd"
    elif case == "extra":
        data["approved"] = {"x": "y"}
    elif case == "bool_number":
        data["scene"]["light"] = True
    elif case == "nan":
        data["scene"]["shade"] = float("nan")
    elif case == "library_revision":
        data["libraryRevision"] = -1
    elif case == "name":
        data["name"] = "   "
    elif case == "shadow_bool":
        data["shadows"] = {f"{data['products'][0]['id']}-sq": True}
    elif case == "shadow_string":
        data["shadows"] = {f"{data['products'][0]['id']}-sq": "0.5"}
    elif case == "shadow_negative":
        data["shadows"] = {f"{data['products'][0]['id']}-sq": -0.01}
    elif case == "shadow_over":
        data["shadows"] = {f"{data['products'][0]['id']}-sq": 1.01}
    elif case == "shadow_nan":
        data["shadows"] = {f"{data['products'][0]['id']}-sq": float("nan")}
    elif case == "shadow_inf":
        data["shadows"] = {f"{data['products'][0]['id']}-sq": float("inf")}
    elif case == "shadow_bad_key":
        data["shadows"] = {"bad": 0.2}
    elif case == "shadow_unknown_product":
        data["shadows"] = {"f" * 32 + "-sq": 0.2}
    elif case == "shadow_bad_format":
        data["shadows"] = {data["products"][0]["id"] + "-xx": 0.2}
    else:
        raise AssertionError(case)
    return data


@pytest.mark.parametrize(
    "case",
    [
        "too_many", "none", "repeat_id", "repeat_sku", "samples_long", "samples_outside",
        "override_slot", "override_range", "shape", "protect_over", "protect_negative",
        "overlay_out", "overlay_zero", "frame_missing", "frame_pose_missing", "frame_span",
        "frame_floor", "frame_head", "light", "shade", "stroke_radius", "stroke_many",
        "stroke_dots", "dot", "tool", "background_url", "background_path", "product_path",
        "extra", "bool_number", "nan", "library_revision", "name",
        "shadow_bool", "shadow_string", "shadow_negative", "shadow_over",
        "shadow_nan", "shadow_inf", "shadow_bad_key", "shadow_unknown_product",
        "shadow_bad_format",
    ],
)
def test_invalid_design(case):
    with pytest.raises(ValidationError):
        model.Design.model_validate(mutate(case))


def test_boundary_design_accepted():
    data = raw_design()
    data["scene"]["overlayBox"] = {"x": -1, "y": -1, "w": 2, "h": 2}
    data["scene"]["light"] = -1
    data["scene"]["shade"] = 0
    data["scene"]["soft"] = 1
    data["scene"]["length"] = 0
    data["scene"]["strokes"] = [
        {"tool": "erase", "radius": 0.2, "dots": [{"x": 0, "y": 1}]}
    ]
    data["products"][0]["protect"] = {"x": 0.5, "y": 0.5, "w": 0.5, "h": 0.5}
    data["shadows"] = {
        f"{data['products'][0]['id']}-sq": 0,
        f"{data['products'][0]['id']}-pt": 1,
    }
    d = model.Design.model_validate(data)
    assert d.scene.overlayBox.x == -1 and d.products[0].protect is not None
    assert d.shadows == {
        f"{data['products'][0]['id']}-sq": 0.0,
        f"{data['products'][0]['id']}-pt": 1.0,
    }


def _legacy_signatures(design) -> dict[str, str]:
    result = {}
    for key in design.slots():
        pid, fmt = model.split_slot(key)
        product = next(p for p in design.products if p.id == pid)
        frame = design.scene.frames[fmt]
        pose = design.overrides.get(key) or frame.poses[product.shape]
        width, height = model.SIZES[fmt]
        visible = {
            "slot": key,
            "format": fmt,
            "size": [width, height],
            "scene": {
                "background": design.scene.background,
                "overlay": design.scene.overlay,
                "overlayBox": design.scene.overlayBox.model_dump(),
                "strokes": [stroke.model_dump() for stroke in design.scene.strokes],
                "light": design.scene.light,
                "shade": design.scene.shade,
                "soft": design.scene.soft,
                "length": design.scene.length,
                "floor": frame.floor,
                "head": frame.head,
                "left": frame.left,
                "right": frame.right,
            },
            "product": {
                "image": product.image,
                "shape": product.shape,
                "protect": product.protect.model_dump() if product.protect else None,
            },
            "pose": pose.model_dump(),
        }
        result[key] = model.digest(visible)
    return result


def test_shadow_model_contract_compat_and_visible_rules():
    data = raw_design()
    data["expanded"] = True
    data["scene"]["shade"] = 0.45
    design = model.Design.model_validate(data)
    assert design.shadows == {}
    assert "shadows" not in design.model_dump()["scene"]
    base = design.signatures()
    assert base == _legacy_signatures(design)
    slot0 = f"{design.products[0].id}-sq"
    other = f"{design.products[1].id}-sq"
    assert design.scene.overlay == "b" * 64

    # Overlay present: equal override keeps the exact old signature.
    same = deepcopy(data)
    same["shadows"] = {slot0: 0.45}
    ds = model.Design.model_validate(same)
    assert ds.visible(slot0) == design.visible(slot0)
    assert ds.signatures() == base
    assert "productShade" not in ds.visible(slot0)["scene"]

    # Overlay present: different override adds productShade, keeps scene.shade.
    over = deepcopy(data)
    over["shadows"] = {slot0: 0.1}
    do = model.Design.model_validate(over)
    vo = do.visible(slot0)
    assert vo["scene"] == {**design.visible(slot0)["scene"], "productShade": 0.1}
    assert vo["scene"]["shade"] == 0.45
    assert [k for k, v in do.signatures().items() if v != base[k]] == [slot0]

    # With overlay, changing shared shade still affects the overlay shadow.
    shared = deepcopy(over)
    shared["scene"]["shade"] = 0.8
    dc = model.Design.model_validate(shared)
    vc = dc.visible(slot0)
    assert vc["scene"]["shade"] == 0.8 and vc["scene"]["productShade"] == 0.1
    assert dc.signatures()[slot0] != do.signatures()[slot0]
    assert dc.signatures()[other] != base[other]

    # No overlay: scene.shade is replaced by the slot's effective value.
    plain = deepcopy(data)
    plain["scene"]["overlay"] = None
    dp = model.Design.model_validate(plain)
    pb = dp.signatures()
    assert pb == _legacy_signatures(dp)
    pover = deepcopy(plain)
    pover["shadows"] = {slot0: 0.1}
    dpo = model.Design.model_validate(pover)
    vpo = dpo.visible(slot0)
    assert vpo["scene"] == {**dp.visible(slot0)["scene"], "shade": 0.1}
    assert "productShade" not in vpo["scene"]
    po_sigs = dpo.signatures()
    assert [k for k, v in po_sigs.items() if v != pb[k]] == [slot0]
    pshared = deepcopy(pover)
    pshared["scene"]["shade"] = 0.8
    dps = model.Design.model_validate(pshared)
    psigs = dps.signatures()
    assert psigs[slot0] == po_sigs[slot0]
    assert dps.visible(slot0)["scene"]["shade"] == 0.1
    assert {k for k, v in psigs.items() if v != po_sigs[k]} == set(pb) - {slot0}

    # Zero override is a real value (not falsy) and removing it restores old signatures.
    zero = deepcopy(plain)
    zero["shadows"] = {slot0: 0.0}
    dz = model.Design.model_validate(zero)
    vz = dz.visible(slot0)
    assert vz["scene"]["shade"] == 0.0 and "productShade" not in vz["scene"]
    assert dz.signatures()[slot0] != pb[slot0]
    removed = deepcopy(zero)
    removed["shadows"] = {}
    dr = model.Design.model_validate(removed)
    assert dr.signatures() == pb and dr.visible(slot0) == dp.visible(slot0)
    over_zero = deepcopy(data)
    over_zero["shadows"] = {slot0: 0.0}
    doz = model.Design.model_validate(over_zero)
    assert doz.visible(slot0)["scene"]["productShade"] == 0.0

    # Override equal to shared value with no overlay also stays compatible.
    equal = deepcopy(plain)
    equal["shadows"] = {slot0: 0.45}
    de = model.Design.model_validate(equal)
    assert de.visible(slot0) == dp.visible(slot0) and de.signatures() == pb

    # Up to 40 slots (including non-expanded products) are accepted.
    big = deepcopy(plain)
    products = []
    for index in range(20):
        product = deepcopy(big["products"][0])
        product["id"] = f"{index + 1:032x}"
        product["sku"] = f"SH-{index + 1:02d}"
        product["name"] = f"款{index + 1}"
        products.append(product)
    big["products"] = products
    big["samples"] = [products[0]["id"]]
    big["expanded"] = False
    big["shadows"] = {
        f"{product['id']}-{fmt}": (0.2 if index % 2 else 0.8)
        for index, product in enumerate(products)
        for fmt in ("sq", "pt")
    }
    db = model.Design.model_validate(big)
    assert len(db.shadows) == 40
    assert set(db.signatures()) == {
        f"{products[0]['id']}-{fmt}" for fmt in ("sq", "pt")
    }
    inactive = f"{products[1]['id']}-sq"
    assert db.visible(inactive)["scene"]["shade"] == 0.2

    # Scene/library contracts stay scene-only; shadows never enter the scene library.
    assert "shadows" not in model.Scene.model_fields
    assert "shadows" not in model.SetSave.model_fields
    assert "shadows" not in model.Kit.model_fields
    bad_scene = deepcopy(data["scene"])
    bad_scene["shadows"] = {}
    with pytest.raises(ValidationError):
        model.Scene.model_validate(bad_scene)


# ---------------------------------------------------------------------------
# API protections and validation


def test_private_routes(client):
    paths = [
        ("get", LOFT + "projects"),
        ("get", LOFT + "sets"),
        ("put", PROJECTS + "a" * 32),
        ("post", PROJECTS + "a" * 32 + "/review"),
        ("post", PROJECTS + "a" * 32 + "/packs"),
        ("get", PROJECTS + "a" * 32 + "/packs/" + "b" * 32),
    ]
    for method, path in paths:
        response = getattr(client, method)(path)
        assert response.status_code in (401, 403), (method, path, response.status_code)
    bad = client.get(LOFT + "projects", headers={"Authorization": "Bearer wrong"})
    assert bad.status_code == 401


@pytest.mark.parametrize(
    "uid",
    ["not-a-record", "A" * 32, "a" * 31, "g" * 32],
)
def test_path_ids_are_validated(ui, uid):
    assert ui.get(PROJECTS + uid).status_code == 422
    assert ui.get(SETS + uid + "/versions/1").status_code == 422
    assert ui.post(PROJECTS + uid + "/packs", json={}).status_code in (404, 422)
    traversal = ui.get(PROJECTS + "..%2F..%2Fetc%2Fpasswd")
    assert traversal.status_code in (404, 422)
    assert ui.get(PROJECTS + "a" * 32 + "/packs/..%2F..%2Fetc").status_code in (404, 422)


def test_invalid_scene_and_media_on_save(ui, stage):
    design = build_design(stage, count=3)
    url = PROJECTS + new_id()
    missing = deepcopy(design)
    missing["scene"]["background"] = "f" * 64
    response = ui.put(url, json={"revision": 0, "design": missing})
    assert response.status_code == 404 and response.json()["error"]["code"] == "SOURCE_MISSING"

    bad = deepcopy(design)
    bad["scene"]["light"] = 2
    assert ui.put(url, json={"revision": 0, "design": bad}).status_code == 422

    extra = deepcopy(design)
    extra["scene"]["products"] = []
    assert ui.put(url, json={"revision": 0, "design": extra}).status_code == 422

    # A staged file that was edited after staging is no longer valid media.
    key = design["products"][0]["image"]
    path = ui.app.state.workdesk.source_path(key)
    os.chmod(path, 0o644)
    path.write_bytes(b"changed")
    tampered = ui.put(url, json={"revision": 0, "design": design})
    assert tampered.status_code == 409 and tampered.json()["error"]["code"] == "MEDIA_CHANGED"


def test_save_orders_and_versions(ui, stage):
    design = build_design(stage, count=3)
    url = PROJECTS + new_id()
    first = save(ui, url, design, 0)
    assert first["revision"] == 1 and first["id"] == url.rsplit("/", 1)[-1]
    assert len(first["signatures"]) == 6 and first["approved"] == {} and first["last"] is None
    assert first["changed"] == list(first["signatures"])
    again = ui.put(url, json={"revision": 0, "design": design})
    assert again.status_code == 409
    stale = ui.put(url, json={"revision": 5, "design": design})
    assert stale.status_code == 409
    updated = save(ui, url, {**design, "name": "第二版"}, first["revision"])
    assert updated["revision"] == 2 and updated["design"]["name"] == "第二版"
    old = ok(ui.get(url + "/versions/1"))
    assert old["design"]["name"] == "窗边石台" and old["revision"] == 1
    assert ui.get(url + "/versions/0").status_code == 404
    assert ui.get(url + "/versions/99").status_code == 404
    listed = ok(ui.get(LOFT + "projects"))
    row = next(item for item in listed if item["id"] == first["id"])
    assert set(row) == {"id", "revision", "updated", "name"}
    assert row["name"] == "第二版" and row["revision"] == 2
    assert ui.get(PROJECTS + new_id()).status_code == 404


def test_review_rejects_confirmation_stale_and_invalid_proofs(ui, stage):
    design = build_design(stage, count=3, expanded=True)
    url = PROJECTS + new_id()
    state = save(ui, url, design, 0)
    slots = list(state["signatures"])
    good_sq = proof_for(ui, stage, slots[0])
    good_pt = proof_for(ui, stage, slots[1])
    assert slots[0].endswith("-sq") and slots[1].endswith("-pt")

    assert ui.post(
        url + "/review",
        json={"revision": state["revision"], "confirmed": False, "proofs": {slots[0]: good_sq}},
    ).status_code == 409
    assert ui.post(
        url + "/review",
        json={"revision": state["revision"] + 5, "confirmed": True, "proofs": {slots[0]: good_sq}},
    ).status_code == 409
    unknown = "f" * 32 + "-sq"
    assert ui.post(
        url + "/review",
        json={"revision": state["revision"], "confirmed": True, "proofs": {unknown: good_sq}},
    ).status_code == 409
    assert ui.post(
        url + "/review",
        json={
            "revision": state["revision"],
            "confirmed": True,
            "proofs": {slots[0]: good_sq},
            "revoke": [slots[0]],
        },
    ).status_code == 409
    assert ui.post(
        url + "/review",
        json={"revision": state["revision"], "confirmed": True, "proofs": {slots[0]: "0" * 64}},
    ).status_code == 404
    assert ui.post(
        url + "/review",
        json={"revision": state["revision"], "confirmed": True, "proofs": {"bad": good_sq}},
    ).status_code == 422

    # Wrong frame sizes and wrong real format are rejected.
    assert ui.post(
        url + "/review",
        json={"revision": state["revision"], "confirmed": True, "proofs": {slots[0]: good_pt}},
    ).status_code == 409
    assert ui.post(
        url + "/review",
        json={"revision": state["revision"], "confirmed": True, "proofs": {slots[1]: good_sq}},
    ).status_code == 409
    small = stage((30, 60, 90), size=(500, 500), fmt="JPEG")
    assert ui.post(
        url + "/review",
        json={"revision": state["revision"], "confirmed": True, "proofs": {slots[0]: small}},
    ).status_code == 409
    png = stage((30, 60, 90), size=(1080, 1080), fmt="PNG")
    assert ui.post(
        url + "/review",
        json={"revision": state["revision"], "confirmed": True, "proofs": {slots[0]: png}},
    ).status_code == 409

    # A staged proof whose bytes were changed afterwards is rejected.
    tampered_key = proof_for(ui, stage, slots[2], color=(9, 9, 9))
    tampered_path = ui.app.state.workdesk.source_path(tampered_key)
    os.chmod(tampered_path, 0o644)
    tampered_path.write_bytes(tampered_path.read_bytes() + b"x")
    assert ui.post(
        url + "/review",
        json={"revision": state["revision"], "confirmed": True, "proofs": {slots[2]: tampered_key}},
    ).status_code == 409

    # Partial review keeps earlier approvals and bumps the revision.
    partial = review(ui, url, state, proofs={slots[0]: good_sq, slots[1]: good_pt})
    assert partial["approved"] == {slots[0]: good_sq, slots[1]: good_pt}
    assert partial["revision"] == state["revision"] + 1
    assert ui.post(
        url + "/packs",
        json={"revision": partial["revision"], "mode": "full", "request_id": new_id(), "confirmed": True},
    ).status_code == 409
    assert ui.post(
        url + "/packs",
        json={"revision": partial["revision"], "mode": "full", "request_id": new_id(), "confirmed": False},
    ).status_code == 409
    revoked = review(ui, url, partial, revoke=[slots[0]])
    assert slots[0] not in revoked["approved"] and slots[1] in revoked["approved"]
    assert revoked["revision"] == partial["revision"] + 1


def test_expand_required_and_missing_source_blocks_delivery(ui, stage):
    design = build_design(stage, count=4, expanded=False)
    url = PROJECTS + new_id()
    state = save(ui, url, design, 0)
    slots = list(state["signatures"])
    proofs = {slot: proof_for(ui, stage, slot) for slot in slots}
    state = review(ui, url, state, proofs=proofs)
    response = ui.post(
        url + "/packs",
        json={"revision": state["revision"], "mode": "full", "request_id": new_id(), "confirmed": True},
    )
    assert response.status_code == 409
    # Non-sample slots have no signature and cannot be reviewed before expanding.
    hidden = f"{design['products'][3]['id']}-sq"
    assert ui.post(
        url + "/review",
        json={"revision": state["revision"], "confirmed": True, "proofs": {hidden: proofs[slots[0]]}},
    ).status_code == 409
    expanded = save(ui, url, {**design, "expanded": True}, state["revision"])
    assert len(expanded["signatures"]) == 8 and len(expanded["approved"]) == 6
    # Deleting a local source after saving invalidates review, packing and reloading.
    source_key = design["products"][1]["image"]
    source_path = ui.app.state.workdesk.source_path(source_key)
    os.chmod(source_path, 0o644)
    source_path.unlink()
    assert ui.post(
        url + "/review",
        json={
            "revision": expanded["revision"],
            "confirmed": True,
            "proofs": {list(expanded["signatures"])[0]: proofs[slots[0]]},
        },
    ).status_code in (404, 409)
    missing_pack = ui.post(
        url + "/packs",
        json={"revision": expanded["revision"], "mode": "full", "request_id": new_id(), "confirmed": True},
    )
    assert missing_pack.status_code in (404, 409)
    assert ui.put(url, json={"revision": expanded["revision"], "design": design}).status_code in (404, 409)


def test_pack_rejects_unknown_or_cross_project_request(ui, stage):
    url_a, design, state_a, proofs = ready_project(ui, stage, count=3)
    url_b = PROJECTS + new_id()
    state_b = save(ui, url_b, deepcopy(design), 0)
    state_b = review(ui, url_b, state_b, proofs={s: proofs[s] for s in state_b["signatures"]})
    request_id = new_id()
    packed = pack(ui, url_a, state_a, mode="full", request_id=request_id)
    cross = ui.post(
        url_b + "/packs",
        json={"revision": state_b["revision"], "mode": "full", "request_id": request_id, "confirmed": True},
    )
    assert cross.status_code == 409 and cross.json()["error"]["code"] == "ID_CONFLICT"
    assert ui.get(url_b + "/packs/" + request_id).status_code == 404
    assert ui.get(url_a + "/packs/" + packed["last"]["id"]).status_code == 200
    assert ui.post(
        url_a + "/packs",
        json={"revision": state_a["revision"], "mode": "full", "request_id": new_id(), "confirmed": True},
    ).status_code == 409
    assert ui.post(
        url_a + "/packs",
        json={"revision": packed["revision"], "mode": "partial", "request_id": new_id(), "confirmed": True},
    ).status_code == 422
    assert ui.post(
        url_a + "/packs",
        json={"revision": packed["revision"], "mode": "delta", "request_id": new_id(), "confirmed": True},
    ).status_code == 409
    assert ui.post(
        url_a + "/packs",
        json={"revision": packed["revision"], "mode": "full", "request_id": "bad", "confirmed": True},
    ).status_code == 422


# ---------------------------------------------------------------------------
# Main chain: 20 products, 6 previews, 40 finals, one-slot revision and removal


def test_main_chain_20_products_6_previews_40_finals_and_delta(ui, stage):
    design = build_design(stage, count=20, expanded=False)
    url = PROJECTS + new_id()
    first = save(ui, url, design, 0)
    assert len(first["signatures"]) == 6
    assert set(first["signatures"]) == {
        f"{design['products'][i]['id']}-{fmt}" for i in range(3) for fmt in ("sq", "pt")
    }
    # A full package needs expansion and every proof.
    assert ui.post(
        url + "/packs",
        json={"revision": first["revision"], "mode": "full", "request_id": new_id(), "confirmed": True},
    ).status_code == 409

    sample_slots = list(first["signatures"])
    sample_proofs = {slot: proof_for(ui, stage, slot) for slot in sample_slots}
    partial = review(ui, url, first, proofs={slot: sample_proofs[slot] for slot in sample_slots[:3]})
    assert len(partial["approved"]) == 3
    expanded_design = {**design, "expanded": True}
    expanded = save(ui, url, expanded_design, partial["revision"])
    assert len(expanded["signatures"]) == 40
    assert all(expanded["approved"][s] == sample_proofs[s] for s in sample_slots[:3])
    assert len(expanded["changed"]) == 40
    assert ui.post(
        url + "/packs",
        json={"revision": expanded["revision"], "mode": "full", "request_id": new_id(), "confirmed": True},
    ).status_code == 409

    rest = {s: proof_for(ui, stage, s) for s in expanded["signatures"] if s not in expanded["approved"]}
    assert len(rest) == 37
    reviewed = review(ui, url, expanded, proofs=rest)
    assert len(reviewed["approved"]) == 40
    assert reviewed["approved"] == {**expanded["approved"], **rest}

    full_id = new_id()
    packed = pack(ui, url, reviewed, mode="full", request_id=full_id)
    assert packed["last"]["mode"] == "full" and packed["last"]["version"] == reviewed["revision"]
    assert packed["last"]["removed"] == []
    assert packed["last"]["changed"] == list(reviewed["signatures"])
    assert packed["last"]["files"] == reviewed["approved"]
    assert packed["last"]["signatures"] == reviewed["signatures"]
    assert packed["changed"] == []
    assert len(packed["last"]["names"]) == 40
    before_override = deepcopy(expanded_design)

    full_zip = ui.get(url + "/packs/" + full_id)
    assert full_zip.status_code == 200 and full_zip.headers["content-type"] == "application/zip"
    full_bytes = full_zip.content
    with ZipFile(io.BytesIO(full_bytes)) as bundle:
        names = bundle.namelist()
        assert len(names) == 42
        images = [n for n in names if n.endswith(".jpg")]
        assert len(images) == 40 and set(images) == set(packed["last"]["names"].values())
        assert names[-2:] == ["交付清单.csv", "替换说明.txt"]
        for slot, key in packed["last"]["files"].items():
            entry = bundle.read(packed["last"]["names"][slot])
            assert hashlib.sha256(entry).hexdigest() == key
            with Image.open(io.BytesIO(entry)) as img:
                fmt = slot.rsplit("-", 1)[1]
                assert img.size == (1080, 1080 if fmt == "sq" else 1440)
        raw_csv = bundle.read("交付清单.csv")
        assert raw_csv.startswith(b"\xef\xbb\xbf")
        import csv as csvlib

        rows = list(csvlib.DictReader(io.StringIO(raw_csv.decode("utf-8-sig"))))
        assert len(rows) == 40
        assert {row["画面槽位"] for row in rows} == set(packed["last"]["files"])
        assert all(row["本包包含"] == "是" and row["处理"] == "更新" for row in rows)
        assert {row["外形"] for row in rows} == {"高瓶", "矮罐", "盒装"}
        for row in rows:
            assert row["SHA256"] == packed["last"]["files"][row["画面槽位"]]
            assert row["文件路径"] == packed["last"]["names"][row["画面槽位"]]
        notice = bundle.read("替换说明.txt").decode("utf-8")
        assert "完整包" in notice and "新的空目录" in notice
        assert "先清空旧成片文件夹" not in notice and "清空" not in notice
        assert "不要覆盖或删除旧的成片" in notice
        assert "本包含：40 张成片，清单共 40 项" in notice
        assert "（沿用" not in notice

    listed = ok(ui.get(url + "/packs"))
    assert [item["id"] for item in listed] == [full_id]
    assert listed[0] == packed["last"]

    # Replaying the same request id is idempotent and does not create another pack.
    replay = ui.post(
        url + "/packs",
        json={"revision": reviewed["revision"], "mode": "full", "request_id": full_id, "confirmed": True},
    ).raise_for_status().json()
    assert replay == packed and len(ok(ui.get(url + "/packs"))) == 1
    conflict = ui.post(
        url + "/packs",
        json={"revision": reviewed["revision"], "mode": "delta", "request_id": full_id, "confirmed": True},
    )
    assert conflict.status_code == 409 and conflict.json()["error"]["code"] == "ID_CONFLICT"
    # With no change since the full pack, a delta is refused.
    assert ui.post(
        url + "/packs",
        json={"revision": packed["revision"], "mode": "delta", "request_id": new_id(), "confirmed": True},
    ).status_code == 409

    # Move only one product in one vertical frame: only that slot changes.
    slot = f"{design['products'][5]['id']}-pt"
    moved_design = deepcopy(before_override)
    moved_design["overrides"] = {slot: {"x": 0.58, "y": 0.05, "s": 0.82}}
    moved = save(ui, url, moved_design, packed["revision"])
    assert [k for k in moved["signatures"] if moved["signatures"][k] != packed["signatures"][k]] == [slot]
    assert len(moved["approved"]) == 39 and slot not in moved["approved"]
    assert moved["changed"] == [slot]
    assert ui.post(
        url + "/packs",
        json={"revision": moved["revision"], "mode": "delta", "request_id": new_id(), "confirmed": True},
    ).status_code == 409

    new_proof = proof_for(ui, stage, slot, color=(1, 2, 3))
    assert new_proof != reviewed["approved"][slot]
    rechecked = review(ui, url, moved, proofs={slot: new_proof})
    assert set(rechecked["approved"]) == set(rechecked["signatures"]) and len(rechecked["approved"]) == 40
    assert rechecked["approved"][slot] == new_proof
    assert rechecked["changed"] == [slot]

    delta_id = new_id()
    delta = pack(ui, url, rechecked, mode="delta", request_id=delta_id)
    assert delta["last"]["mode"] == "delta" and delta["last"]["changed"] == [slot]
    assert delta["last"]["removed"] == []
    assert delta["last"]["files"] == rechecked["approved"]
    assert delta["last"]["version"] == rechecked["revision"]
    delta_bytes = ui.get(url + "/packs/" + delta_id).content
    with ZipFile(io.BytesIO(delta_bytes)) as bundle:
        delta_names = bundle.namelist()
        assert len(delta_names) == 3
        assert delta_names[-2:] == ["交付清单.csv", "替换说明.txt"]
        assert delta_names[0] == delta["last"]["names"][slot]
        entry = bundle.read(delta_names[0])
        assert hashlib.sha256(entry).hexdigest() == new_proof
        import csv as csvlib

        rows = list(csvlib.DictReader(io.StringIO(bundle.read("交付清单.csv").decode("utf-8-sig"))))
        assert len(rows) == 40
        changed_rows = [r for r in rows if r["处理"] == "更新"]
        assert len(changed_rows) == 1 and changed_rows[0]["画面槽位"] == slot
        assert changed_rows[0]["本包包含"] == "是"
        reused = [r for r in rows if r["画面槽位"] != slot]
        assert all(r["处理"] == "沿用" and r["本包包含"] == "否" for r in reused)
        notice = bundle.read("替换说明.txt").decode("utf-8")
        assert "补发包" in notice and "备份" in notice
        assert "只移除确认不再使用的旧路径" in notice
        assert "请勿删除" in notice
        assert "本包含：1 张成片，清单共 40 项" in notice
        assert "（沿用" not in notice
    assert ui.get(url + "/packs/" + full_id).content == full_bytes
    listed = ok(ui.get(url + "/packs"))
    assert [p["id"] for p in listed] == [delta_id, full_id]
    assert listed[1] == packed["last"]

    # Removing a product keeps the other slots and reminds about removed files.
    removed_product = design["products"][-1]
    removed_design = deepcopy(moved_design)
    removed_design["products"] = removed_design["products"][:-1]
    removed = save(ui, url, removed_design, delta["revision"])
    assert len(removed["signatures"]) == 38 and len(removed["approved"]) == 38
    assert removed["changed"] == []
    removed_full = ui.post(
        url + "/packs",
        json={"revision": removed["revision"], "mode": "full", "request_id": new_id(), "confirmed": True},
    ).raise_for_status().json()
    # The previous delta pack is still byte-identical after newer state.
    assert ui.get(url + "/packs/" + delta_id).content == delta_bytes
    assert ui.get(url + "/packs/" + full_id).content == full_bytes

    # restore the removed product for the delta removal check on a clean history
    restored_design = deepcopy(removed_design)
    restored_design["products"] = deepcopy(moved_design["products"])
    restored = save(ui, url, restored_design, removed_full["revision"])
    assert len(restored["signatures"]) == 40
    # the removed product was not changed by the override, so the 2 slots are
    # pending review only because the last pack did not include it after removal
    extra = [
        s
        for s in restored["signatures"]
        if s not in restored["approved"]
    ]
    assert extra == [f"{removed_product['id']}-sq", f"{removed_product['id']}-pt"]
    restored_review = review(
        ui, url, restored, proofs={s: proof_for(ui, stage, s) for s in extra}
    )
    restored_pack = pack(ui, url, restored_review, mode="delta", request_id=new_id())
    assert set(restored_pack["last"]["changed"]) == set(extra)

    # Now delete the product again and deliver only a removal delta.
    final_design = deepcopy(restored_design)
    final_design["products"] = final_design["products"][:-1]
    gone = save(ui, url, final_design, restored_pack["revision"])
    assert gone["changed"] == [] and len(gone["approved"]) == 38
    remind_id = new_id()
    reminded = pack(ui, url, gone, mode="delta", request_id=remind_id)
    assert reminded["last"]["changed"] == []
    assert set(reminded["last"]["removed"]) == {
        f"{removed_product['id']}-sq",
        f"{removed_product['id']}-pt",
    }
    with ZipFile(io.BytesIO(ui.get(url + "/packs/" + remind_id).content)) as bundle:
        assert len(bundle.namelist()) == 2
        import csv as csvlib

        rows = list(csvlib.DictReader(io.StringIO(bundle.read("交付清单.csv").decode("utf-8-sig"))))
        removal_rows = [r for r in rows if r["处理"] == "请核对移除"]
        assert len(removal_rows) == 2
        assert {r["画面槽位"] for r in removal_rows} == set(reminded["last"]["removed"])
        assert all(r["本包包含"] == "否" for r in removal_rows)

    # Versions stay immutable snapshots (not following later edits).
    version_one = ok(ui.get(url + "/versions/1"))
    assert version_one["design"]["expanded"] is False
    assert version_one["design"] == {**design, "shadows": {}}
    assert ok(ui.get(url + "/versions/" + str(reviewed["revision"])))["design"] == {
        **before_override,
        "shadows": {},
    }


def test_protect_and_metadata_review(ui, stage):
    url, design, state, proofs = ready_project(ui, stage, count=3)
    packed = pack(ui, url, state, mode="full")
    after = deepcopy(design)
    changed_product = after["products"][1]
    changed_product["protect"] = {"x": 0.2, "y": 0.25, "w": 0.55, "h": 0.4}
    protected = save(ui, url, after, packed["revision"])
    expected = [
        f"{changed_product['id']}-sq",
        f"{changed_product['id']}-pt",
    ]
    assert protected["changed"] == expected
    assert sorted(protected["approved"]) == sorted(
        s for s in protected["signatures"] if s not in expected
    )
    assert sorted(k for k in protected["signatures"] if protected["signatures"][k] != packed["signatures"][k]) == sorted(expected)
    # Non-path metadata edits never invalidate the 4 remaining approvals.
    touched = deepcopy(after)
    touched["products"][0]["stamp"] = "new-stamp"
    touched["products"][0]["original"] = stage((200, 200, 200))
    meta = save(ui, url, touched, protected["revision"])
    assert meta["signatures"] == protected["signatures"]
    assert meta["approved"] == protected["approved"]
    assert meta["changed"] == expected
    # Re-reviewing only those two slots lets a delta contain exactly two images.
    proofs2 = {
        s: proof_for(ui, stage, s, color=(60, 80 + i * 10, 140))
        for i, s in enumerate(expected)
    }
    state2 = review(ui, url, meta, proofs=proofs2)
    assert state2["changed"] == expected
    delta = pack(ui, url, state2, mode="delta")
    assert set(delta["last"]["changed"]) == set(expected)
    assert delta["changed"] == []
    assert ui.post(
        url + "/packs",
        json={"revision": delta["revision"], "mode": "delta", "request_id": new_id(), "confirmed": True},
    ).status_code == 409
    with ZipFile(io.BytesIO(ui.get(url + "/packs/" + delta["last"]["id"]).content)) as bundle:
        assert len([n for n in bundle.namelist() if n.endswith(".jpg")]) == 2


def test_library_reference_pairing_and_existence(ui, stage):
    design = build_design(stage, count=3)
    url = PROJECTS + new_id()

    unpaired = deepcopy(design)
    unpaired["libraryRevision"] = 2
    assert ui.put(url, json={"revision": 0, "design": unpaired}).status_code == 422
    zero_version = deepcopy(design)
    zero_version["libraryId"] = new_id()
    zero_version["libraryRevision"] = 0
    assert ui.put(url, json={"revision": 0, "design": zero_version}).status_code == 422
    missing_version = deepcopy(design)
    missing_version["libraryId"] = new_id()
    missing_version["libraryRevision"] = 17
    response = ui.put(url, json={"revision": 0, "design": missing_version})
    assert response.status_code == 404 and response.json()["error"]["code"] == "LOFT_NOT_FOUND"

    kit_id = new_id()
    kit_v1 = ok(ui.put(SETS + kit_id, json={"revision": 0, "name": "场景库", "scene": scene(design["scene"]["background"])}))
    referenced = deepcopy(design)
    referenced["libraryId"] = kit_id
    referenced["libraryRevision"] = 1
    saved = save(ui, url, referenced, 0)
    assert saved["design"]["libraryRevision"] == 1

    too_new = deepcopy(referenced)
    too_new["libraryRevision"] = 17
    assert ui.put(url, json={"revision": saved["revision"], "design": too_new}).status_code == 404

    # Updating the set does not stop projects from keeping and editing on V1.
    ok(
        ui.put(
            SETS + kit_id,
            json={"revision": 1, "name": "场景库二", "scene": scene(design["scene"]["background"], light=0.4)},
        )
    )
    edited = deepcopy(referenced)
    edited["scene"]["light"] = 0.12
    edited_state = save(ui, url, edited, saved["revision"])
    assert edited_state["design"]["libraryRevision"] == 1
    assert edited_state["design"]["scene"]["light"] == 0.12
    # A real V2 can also be referenced even when the project scene was edited.
    next_ref = deepcopy(edited)
    next_ref["libraryRevision"] = 2
    next_state = save(ui, url, next_ref, edited_state["revision"])
    assert next_state["design"]["libraryRevision"] == 2
    assert next_state["design"]["scene"]["light"] == 0.12
    missing_v3 = deepcopy(next_ref)
    missing_v3["libraryRevision"] = 3
    assert ui.put(url, json={"revision": next_state["revision"], "design": missing_v3}).status_code == 404
    assert ok(ui.get(SETS + kit_id + "/versions/1")) == kit_v1


def test_path_change_requires_review_and_old_path_reminder(ui, stage):
    url, design, state, proofs = ready_project(ui, stage, count=3)
    packed = pack(ui, url, state, mode="full")
    old_zip = ui.get(url + "/packs/" + packed["last"]["id"]).content
    old_names = dict(packed["last"]["names"])
    for slot, name in old_names.items():
        assert slot.rsplit("-", 1)[0] not in name
        assert ".." not in name.split("/") and not name.startswith("/")
        assert name.endswith(".jpg")
    assert len(set(old_names.values())) == 6
    assert any("方图-1080x1080.jpg" in name for name in old_names.values())
    assert any("竖版-1080x1440.jpg" in name for name in old_names.values())

    product = design["products"][1]
    sku_changed = deepcopy(design)
    sku_changed["products"][1]["sku"] = "LFT-99"
    saved = save(ui, url, sku_changed, packed["revision"])
    slots = [f"{product['id']}-sq", f"{product['id']}-pt"]
    assert saved["signatures"] == packed["signatures"]
    assert saved["changed"] == slots
    assert sorted(saved["approved"]) == sorted(
        slot for slot in saved["signatures"] if slot not in slots
    )
    expected_names = store.package_names(model.Design.model_validate(sku_changed))
    assert all(expected_names[s] != old_names[s] for s in slots)
    assert all(expected_names[s] == old_names[s] for s in saved["signatures"] if s not in slots)
    blocked = ui.post(
        url + "/packs",
        json={"revision": saved["revision"], "mode": "delta", "request_id": new_id(), "confirmed": True},
    )
    assert blocked.status_code == 409

    # Even with the identical proof hashes, the changed path stays pending.
    rechecked = review(ui, url, saved, proofs={s: proofs[s] for s in slots})
    assert set(rechecked["approved"]) == set(rechecked["signatures"])
    assert rechecked["changed"] == slots
    delta = pack(ui, url, rechecked, mode="delta")
    assert delta["last"]["changed"] == slots
    assert all(delta["last"]["names"][s] == expected_names[s] for s in slots)
    delta_zip = ui.get(url + "/packs/" + delta["last"]["id"]).content
    with ZipFile(io.BytesIO(delta_zip)) as bundle:
        jpgs = [n for n in bundle.namelist() if n.endswith(".jpg")]
        assert len(jpgs) == 2 and set(jpgs) == {expected_names[s] for s in slots}
        import csv as csvlib

        rows = list(csvlib.DictReader(io.StringIO(bundle.read("交付清单.csv").decode("utf-8-sig"))))
        by_slot = {row["画面槽位"]: row for row in rows}
        assert len(by_slot) == 6
        for s in slots:
            assert by_slot[s]["处理"] == "更新" and by_slot[s]["本包包含"] == "是"
            assert by_slot[s]["文件路径"] == expected_names[s]
            assert by_slot[s]["原路径"] == old_names[s]
        for s in by_slot:
            if s not in slots:
                assert by_slot[s]["处理"] == "沿用" and by_slot[s]["本包包含"] == "否"
                assert by_slot[s]["原路径"] == ""
        notice = bundle.read("替换说明.txt").decode("utf-8")
        assert old_names[slots[0]] in notice
        assert "先清空旧成片文件夹" not in notice and "清空" not in notice
        assert "备份" in notice and "只移除确认不再使用的旧路径" in notice
        assert "请勿删除" in notice
        removable = notice.split("确认新图已复制到位后，可移除以下不再使用的旧路径：", 1)[1]
        assert old_names[slots[0]] in removable
        assert "请勿删除" not in removable
    assert ui.get(url + "/packs/" + packed["last"]["id"]).content == old_zip
    listed = ok(ui.get(url + "/packs"))
    assert listed[-1] == packed["last"]
    # A finished pack never keeps reporting the same change as pending.
    assert delta["changed"] == []
    assert ui.post(
        url + "/packs",
        json={"revision": delta["revision"], "mode": "delta", "request_id": new_id(), "confirmed": True},
    ).status_code == 409

    # Renaming a product changes its delivery path and follows the same rule.
    renamed = deepcopy(sku_changed)
    renamed["products"][2]["name"] = "换了新名字"
    renamed_saved = save(ui, url, renamed, delta["revision"])
    slots2 = [f"{renamed['products'][2]['id']}-sq", f"{renamed['products'][2]['id']}-pt"]
    assert renamed_saved["changed"] == slots2 and len(renamed_saved["approved"]) == 4
    expected2 = store.package_names(model.Design.model_validate(renamed))
    renamed_reviewed = review(ui, url, renamed_saved, proofs={s: proofs[s] for s in slots2})
    renamed_delta = pack(ui, url, renamed_reviewed, mode="delta")
    assert renamed_delta["last"]["changed"] == slots2
    assert renamed_delta["changed"] == []
    with ZipFile(io.BytesIO(ui.get(url + "/packs/" + renamed_delta["last"]["id"]).content)) as bundle:
        jpgs = [n for n in bundle.namelist() if n.endswith(".jpg")]
        assert set(jpgs) == {expected2[s] for s in slots2}
        import csv as csvlib

        rows = {
            row["画面槽位"]: row
            for row in csvlib.DictReader(
                io.StringIO(bundle.read("交付清单.csv").decode("utf-8-sig"))
            )
        }
        for s in slots2:
            assert rows[s]["原路径"] == old_names[s]
            assert "换了新名字" in rows[s]["文件路径"]
    assert ui.post(
        url + "/packs",
        json={"revision": renamed_delta["revision"], "mode": "delta", "request_id": new_id(), "confirmed": True},
    ).status_code == 409


def test_package_names_are_readable_sanitized_and_collision_safe():
    data = raw_design()
    data["products"] = data["products"][:2]
    data["products"][0]["sku"] = "A/B"
    data["products"][1]["sku"] = "A_B"
    data["products"][0]["name"] = "同名/商品"
    data["products"][1]["name"] = "同名/商品"
    data["products"][0]["shape"] = "tall"
    data["products"][1]["shape"] = "jar"
    data["samples"] = [p["id"] for p in data["products"]]
    design = model.Design.model_validate(data)
    names = store.package_names(design)
    assert len(names) == 4 and len(set(names.values())) == 4
    for slot, name in names.items():
        product_id = slot.rsplit("-", 1)[0]
        assert product_id not in name
        assert "/" in name and name.endswith(".jpg")
        assert ".." not in name.split("/") and not name.startswith("/")
        assert "\x00" not in name and "\\" not in name
        assert "同名_商品" in name.split("/")[-1]
    dirs = {name.split("/")[0] for name in names.values()}
    assert dirs == {"A_B", "A_B-2"}


def test_real_image_change_with_same_signature_needs_new_delta(ui, stage):
    url, design, state, proofs = ready_project(ui, stage, count=3)
    packed = pack(ui, url, state, mode="full")
    slot = next(iter(state["signatures"]))
    same = review(ui, url, packed, proofs={})
    assert same["signatures"] == packed["signatures"]
    assert same["changed"] == []
    # Re-approving the same picture is not a change.
    again = review(ui, url, same, revoke=[slot])
    assert slot not in again["approved"]
    again = review(ui, url, again, proofs={slot: proofs[slot]})
    assert again["changed"] == []
    assert ui.post(
        url + "/packs",
        json={"revision": again["revision"], "mode": "delta", "request_id": new_id(), "confirmed": True},
    ).status_code == 409
    # A genuinely different JPEG for the same signature is detected by image hash.
    fresh = proof_for(ui, stage, slot, color=(200, 30, 30))
    assert fresh != proofs[slot]
    changed = review(ui, url, again, proofs={slot: fresh})
    assert changed["signatures"] == packed["signatures"]
    assert changed["changed"] == [slot]
    delta = pack(ui, url, changed, mode="delta")
    with ZipFile(io.BytesIO(ui.get(url + "/packs/" + delta["last"]["id"]).content)) as bundle:
        images = [n for n in bundle.namelist() if n.endswith(".jpg")]
        assert len(images) == 1 and images[0] == delta["last"]["names"][slot]
        assert hashlib.sha256(bundle.read(images[0])).hexdigest() == fresh


def test_product_source_anomalies_rejected(ui, stage):
    design = build_design(stage, count=3, expanded=True)
    url = PROJECTS + new_id()
    missing_image = deepcopy(design)
    missing_image["products"][0]["image"] = "e" * 64
    assert ui.put(url, json={"revision": 0, "design": missing_image}).status_code == 404
    missing_original = deepcopy(design)
    missing_original["products"][1]["original"] = "d" * 64
    assert ui.put(url, json={"revision": 0, "design": missing_original}).status_code == 404
    bad_unit = deepcopy(design)
    bad_unit["products"][0]["unit"] = "not-a-record"
    assert ui.put(url, json={"revision": 0, "design": bad_unit}).status_code == 422
    long_stamp = deepcopy(design)
    long_stamp["products"][0]["stamp"] = "s" * 257
    assert ui.put(url, json={"revision": 0, "design": long_stamp}).status_code == 422
    # A source original edited after staging is no longer usable as origin.
    original = design["products"][0]["original"]
    path = ui.app.state.workdesk.source_path(original)
    os.chmod(path, 0o644)
    path.write_bytes(path.read_bytes() + b"x")
    tampered = ui.put(url, json={"revision": 0, "design": design})
    assert tampered.status_code == 409 and tampered.json()["error"]["code"] == "MEDIA_CHANGED"


# ---------------------------------------------------------------------------
# Pack archive integrity and tampering


def test_archive_checks_files_and_signatures(ui, stage, app):
    design = build_design(stage, count=3, expanded=True)
    design["products"][0]["sku"] = "=SUM(A1)"
    design["products"][0]["name"] = "=危险名"
    url = PROJECTS + new_id()
    state = save(ui, url, design, 0)
    different = {
        s: proof_for(ui, stage, s, color=(10 + i, 150, 90))
        for i, s in enumerate(state["signatures"])
    }
    reviewed = review(ui, url, state, proofs=different)
    packed = pack(ui, url, reviewed, mode="full")
    names = list(packed["last"]["names"].values())
    assert all(".." not in name.split("/") and not name.startswith("/") for name in names)
    assert all(
        slot.rsplit("-", 1)[0] not in name
        for slot, name in packed["last"]["names"].items()
    )
    content = ui.get(url + "/packs/" + packed["last"]["id"]).content
    with ZipFile(io.BytesIO(content)) as bundle:
        import csv as csvlib

        rows = list(csvlib.DictReader(io.StringIO(bundle.read("交付清单.csv").decode("utf-8-sig"))))
        row = next(r for r in rows if r["画面槽位"] == f"{design['products'][0]['id']}-sq")
        assert row["货号"].startswith("'=") and row["商品"].startswith("'")
        assert row["外形"] == "高瓶"

    # Missing proof file blocks the archive instead of producing a partial ZIP.
    first_slot, first_key = next(iter(packed["last"]["files"].items()))
    path = app.state.workdesk.source_path(first_key)
    os.chmod(path, 0o644)
    saved_bytes = path.read_bytes()
    path.unlink()
    missing = ui.get(url + "/packs/" + packed["last"]["id"])
    assert missing.status_code in (404, 409)
    path.write_bytes(saved_bytes)
    os.chmod(path, 0o444)
    assert ui.get(url + "/packs/" + packed["last"]["id"]).status_code == 200

    # Tampered signature or filename inside the stored pack is rejected.
    desk = app.state.workdesk
    row = desk.get(store.PACK, packed["last"]["id"])
    broken = deepcopy(row["data"])
    broken["pack"]["signatures"][first_slot] = "f" * 64
    desk.put(store.PACK, packed["last"]["id"], broken, row["revision"])
    assert ui.get(url + "/packs/" + packed["last"]["id"]).status_code == 409
    row = desk.get(store.PACK, packed["last"]["id"])
    data = {"uid": design_id(url), "request": row["data"]["request"], "pack": deepcopy(packed["last"])}
    desk.put(store.PACK, packed["last"]["id"], data, row["revision"])
    row = desk.get(store.PACK, packed["last"]["id"])
    evil = deepcopy(row["data"])
    evil["pack"]["names"][first_slot] = "../escape.jpg"
    desk.put(store.PACK, packed["last"]["id"], evil, row["revision"])
    assert ui.get(url + "/packs/" + packed["last"]["id"]).status_code == 409
    # Cross-project download is refused.
    other = PROJECTS + new_id()
    assert ui.get(other + "/packs/" + packed["last"]["id"]).status_code == 404


def design_id(url: str) -> str:
    return url.rstrip("/").rsplit("/", 1)[-1]


def test_missing_proof_file_after_approval_restart(ui, stage, app):
    url, design, state, proofs = ready_project(ui, stage, count=3)
    packed = pack(ui, url, state, mode="full")
    slot, key = next(iter(packed["last"]["files"].items()))
    path = app.state.workdesk.source_path(key)
    os.chmod(path, 0o644)
    path.write_bytes(path.read_bytes() + b"tampered")
    assert ui.get(url + "/packs/" + packed["last"]["id"]).status_code == 409
    assert ui.get(url).status_code == 200


# ---------------------------------------------------------------------------
# Scene set library and snapshot isolation


def test_scene_sets_versions_and_project_snapshots(ui, stage):
    background = stage((212, 206, 196))
    overlay = stage((42, 98, 60), size=(40, 40))
    scene_v1 = scene(background, overlay, light=-0.3)
    uid = new_id()
    first = ok(ui.put(SETS + uid, json={"revision": 0, "name": "窗边石台", "scene": scene_v1}))
    assert set(first) == {"id", "revision", "updated", "name", "scene"}
    assert first["revision"] == 1 and first["id"] == uid and first["scene"] == scene_v1
    assert ui.put(SETS + uid, json={"revision": 0, "name": "重复", "scene": scene_v1}).status_code == 409
    assert ui.get(SETS + new_id() + "/versions/1").status_code == 404
    assert ui.get(SETS + uid + "/versions/0").status_code == 404

    scene_v2 = scene(background, overlay, light=0.4)
    second = ok(
        ui.put(SETS + uid, json={"revision": first["revision"], "name": "窗边石台 · 暖光", "scene": scene_v2})
    )
    assert second["revision"] == 2 and second["scene"]["light"] == 0.4
    assert ok(ui.get(SETS + uid + "/versions/1")) == first
    assert ok(ui.get(SETS + uid + "/versions/2")) == second
    assert ok(ui.get(SETS))[0]["id"] == uid
    assert ui.put(SETS + uid, json={"revision": 1, "name": "过期写入", "scene": scene_v2}).status_code == 409

    # A project keeps the scene snapshot it saved even after the set changes.
    design = build_design(stage, count=3)
    design["scene"] = deepcopy(scene_v1)
    design["libraryId"] = uid
    design["libraryRevision"] = 1
    project_url = PROJECTS + new_id()
    saved = save(ui, project_url, design, 0)
    third_scene = scene(background, overlay, light=0.9)
    third = ok(
        ui.put(SETS + uid, json={"revision": second["revision"], "name": "第三版", "scene": third_scene})
    )
    assert third["revision"] == 3
    reread = ok(ui.get(project_url))
    assert reread == saved and reread["design"]["scene"] == scene_v1
    assert reread["design"]["libraryId"] == uid and reread["design"]["libraryRevision"] == 1
    assert ok(ui.get(SETS + uid + "/versions/1")) == first
    # The latest set still only carries the scene, never any product.
    stored = ui.app.state.workdesk.get(store.SET, uid)["data"]
    assert set(stored) == {"name", "scene"} and "products" not in json.dumps(stored)
    assert ok(ui.get(SETS + uid + "/versions/1"))["scene"] == scene_v1


def test_scene_set_rejects_invalid_media_and_payload(ui, stage):
    background = stage((212, 206, 196))
    base = scene(background, None)
    uid = new_id()
    missing = deepcopy(base)
    missing["background"] = "e" * 64
    assert ui.put(SETS + uid, json={"revision": 0, "name": "缺图", "scene": missing}).status_code == 404
    overlay_missing = deepcopy(base)
    overlay_missing["overlay"] = "d" * 64
    assert ui.put(SETS + uid, json={"revision": 0, "name": "缺前景", "scene": overlay_missing}).status_code == 404
    invalid = deepcopy(base)
    invalid["light"] = 2
    assert ui.put(SETS + uid, json={"revision": 0, "name": "坏场景", "scene": invalid}).status_code == 422
    polluted = deepcopy(base)
    polluted["products"] = []
    assert ui.put(SETS + uid, json={"revision": 0, "name": "带商品", "scene": polluted}).status_code == 422
    assert ui.put(SETS + uid, json={"revision": 0, "name": "  ", "scene": base}).status_code == 422
    ok(ui.put(SETS + uid, json={"revision": 0, "name": "有效", "scene": base}))
    assert ui.put(SETS + new_id(), json={"revision": 1, "name": "无原场景", "scene": base}).status_code == 404


def test_protect_or_spacing_review_with_identical_bytes_needs_no_delta(ui, stage):
    url, design, state, proofs = ready_project(ui, stage, count=3)
    packed = pack(ui, url, state, mode="full")
    full_url = url + "/packs/" + packed["last"]["id"]
    full_zip = ui.get(full_url).content

    # Changing only a protection box requires the two frames to be re-reviewed.
    protected_design = deepcopy(design)
    product = protected_design["products"][0]
    product["protect"] = {"x": 0.2, "y": 0.25, "w": 0.5, "h": 0.4}
    slots = [f"{product['id']}-sq", f"{product['id']}-pt"]
    protected = save(ui, url, protected_design, packed["revision"])
    assert protected["changed"] == slots
    assert len(protected["approved"]) == 4
    assert all(slot not in protected["approved"] for slot in slots)
    assert sorted(
        k
        for k in protected["signatures"]
        if protected["signatures"][k] != packed["signatures"][k]
    ) == sorted(slots)
    assert ui.post(
        url + "/packs",
        json={"revision": protected["revision"], "mode": "delta", "request_id": new_id(), "confirmed": True},
    ).status_code == 409
    # Re-review with the exact same JPEG hashes and unchanged paths: no delta.
    rechecked = review(ui, url, protected, proofs={slot: proofs[slot] for slot in slots})
    assert rechecked["approved"] == packed["last"]["files"]
    assert rechecked["signatures"] == protected["signatures"]
    assert rechecked["changed"] == []
    assert ui.post(
        url + "/packs",
        json={"revision": rechecked["revision"], "mode": "delta", "request_id": new_id(), "confirmed": True},
    ).status_code == 409
    assert ui.get(full_url).content == full_zip

    # Changing only the helper head spacing does the same for the vertical frames.
    spaced_design = deepcopy(protected_design)
    spaced_design["scene"]["frames"]["pt"]["head"] = 0.25
    pt_slots = [f"{p['id']}-pt" for p in spaced_design["products"]]
    spaced = save(ui, url, spaced_design, rechecked["revision"])
    assert spaced["changed"] == pt_slots
    assert sorted(spaced["approved"]) == sorted(
        f"{p['id']}-sq" for p in spaced_design["products"]
    )
    spaced_reviewed = review(ui, url, spaced, proofs={slot: proofs[slot] for slot in pt_slots})
    assert spaced_reviewed["approved"] == packed["last"]["files"]
    assert spaced_reviewed["changed"] == []
    assert ui.post(
        url + "/packs",
        json={"revision": spaced_reviewed["revision"], "mode": "delta", "request_id": new_id(), "confirmed": True},
    ).status_code == 409
    assert ui.get(full_url).content == full_zip


def test_removal_and_rename_path_reuse_instructions(ui, stage):
    url, design, state, proofs = ready_project(ui, stage, count=3)
    packed = pack(ui, url, state, mode="full")
    old_zip = ui.get(url + "/packs/" + packed["last"]["id"]).content
    old_names = dict(packed["last"]["names"])
    product0, product1, product2 = design["products"]
    reused_design = deepcopy(design)
    reused_design["products"] = [reused_design["products"][0], reused_design["products"][1]]
    reused_design["samples"] = [product0["id"], product1["id"]]
    # Rename product1 to exactly take over the removed product2's old paths.
    reused_design["products"][1]["sku"] = product2["sku"]
    reused_design["products"][1]["name"] = product2["name"]
    expected = store.package_names(model.Design.model_validate(reused_design))
    new_slots = [f"{product1['id']}-sq", f"{product1['id']}-pt"]
    removed_slots = [f"{product2['id']}-sq", f"{product2['id']}-pt"]
    assert expected[new_slots[0]] == old_names[removed_slots[0]]
    assert expected[new_slots[1]] == old_names[removed_slots[1]]

    saved = save(ui, url, reused_design, packed["revision"])
    assert saved["changed"] == new_slots
    assert sorted(saved["approved"]) == sorted(
        f"{product0['id']}-{fmt}" for fmt in ("sq", "pt")
    )
    rechecked = review(ui, url, saved, proofs={slot: proofs[slot] for slot in new_slots})
    assert rechecked["changed"] == new_slots
    delta = pack(ui, url, rechecked, mode="delta")
    assert delta["last"]["changed"] == new_slots
    assert set(delta["last"]["removed"]) == set(removed_slots)
    assert delta["changed"] == []
    with ZipFile(io.BytesIO(ui.get(url + "/packs/" + delta["last"]["id"]).content)) as bundle:
        jpgs = [name for name in bundle.namelist() if name.endswith(".jpg")]
        assert set(jpgs) == {expected[slot] for slot in new_slots}
        import csv as csvlib

        rows = {
            row["画面槽位"]: row
            for row in csvlib.DictReader(
                io.StringIO(bundle.read("交付清单.csv").decode("utf-8-sig"))
            )
        }
        for slot in new_slots:
            assert rows[slot]["处理"] == "更新" and rows[slot]["本包包含"] == "是"
            assert rows[slot]["文件路径"] == expected[slot]
            assert rows[slot]["原路径"] == old_names[slot]
            assert rows[slot]["旧路径说明"] == "确认新图就位后可移除旧路径"
        for slot in removed_slots:
            assert rows[slot]["处理"] == "路径已被新图复用，请勿移除"
            assert rows[slot]["本包包含"] == "否"
            assert rows[slot]["文件路径"] == old_names[slot]
            assert "请勿删除" in rows[slot]["旧路径说明"]
        for fmt in ("sq", "pt"):
            slot = f"{product0['id']}-{fmt}"
            assert rows[slot]["处理"] == "沿用" and rows[slot]["旧路径说明"] == ""
        notice = bundle.read("替换说明.txt").decode("utf-8")
        assert "先清空旧成片文件夹" not in notice and "清空" not in notice
        assert "备份" in notice and "请勿删除" in notice
        assert old_names[removed_slots[0]] in notice
        removable = notice.split(
            "确认新图已复制到位后，可移除以下不再使用的旧路径：", 1
        )[1].split("以下旧路径已被本次新成片使用或仍在使用，请勿删除", 1)[0]
        # The removed product's old path is reused by the renamed new image:
        # it must be warned about, never listed as removable.
        assert old_names[removed_slots[0]] not in removable
        assert old_names[new_slots[0]] in removable
    assert ui.get(url + "/packs/" + packed["last"]["id"]).content == old_zip


def test_pack_metadata_integrity_rejects_tamper_and_conflicts(ui, stage, app):
    url, design, state, proofs = ready_project(ui, stage, count=3)
    packed = pack(ui, url, state, mode="full")
    pid = packed["last"]["id"]
    desk = app.state.workdesk
    baseline = deepcopy(desk.get(store.PACK, pid)["data"])
    slots = list(packed["last"]["signatures"])
    slot0, slot1 = slots[0], slots[1]

    def tamper(mutator):
        row = desk.get(store.PACK, pid)
        data = deepcopy(row["data"])
        mutator(data)
        desk.put(store.PACK, pid, data, row["revision"])
        response = ui.get(url + "/packs/" + pid)
        row = desk.get(store.PACK, pid)
        desk.put(store.PACK, pid, deepcopy(baseline), row["revision"])
        return response

    assert ui.get(url + "/packs/" + pid).status_code == 200

    def swap_names(data):
        names = data["pack"]["names"]
        names[slot0], names[slot1] = names[slot1], names[slot0]

    def drop_name(data):
        data["pack"]["names"].pop(slot0)

    def extra_name(data):
        data["pack"]["names"]["e" * 32 + "-sq"] = "额外/路径-方图-1080x1080.jpg"

    cases = [
        ("缺字段", lambda d: d["pack"].pop("names")),
        ("缺文件清单", lambda d: d["pack"].pop("files")),
        ("重复改动项", lambda d: d["pack"].update(changed=[slot0, slot0])),
        ("改动项不存在", lambda d: d["pack"].update(changed=["f" * 32 + "-sq"])),
        ("移除项非法", lambda d: d["pack"].update(removed=["../bad"])),
        ("移除项与当前画面冲突", lambda d: d["pack"].update(removed=[slot0])),
        ("移除项缺少名称", lambda d: d["pack"].update(removed=["f" * 32 + "-sq"])),
        ("路径篡改", lambda d: d["pack"]["names"].__setitem__(slot0, "篡改/路径-方图-1080x1080.jpg")),
        ("路径互换", swap_names),
        ("保留文件名", lambda d: d["pack"]["names"].__setitem__(slot0, "交付清单.csv")),
        ("文件名缺失", drop_name),
        ("多余文件名", extra_name),
        ("成片哈希篡改", lambda d: d["pack"]["files"].__setitem__(slot0, "f" * 64)),
    ]
    for label, mutator in cases:
        response = tamper(mutator)
        assert 400 <= response.status_code < 500, (label, response.status_code, response.text[:200])
        assert set(response.json().get("error", {})) >= {"code", "message"}, label
    assert ui.get(url + "/packs/" + pid).status_code == 200

    # A delta pack that records moved paths must keep its moved metadata sound.
    url2, design2, state2, proofs2 = ready_project(ui, stage, count=3)
    packed2 = pack(ui, url2, state2, mode="full")
    renamed_design = deepcopy(design2)
    renamed_design["products"][0]["name"] = "改名路径"
    saved2 = save(ui, url2, renamed_design, packed2["revision"])
    rechecked2 = review(
        ui, url2, saved2, proofs={slot: proofs2[slot] for slot in saved2["changed"]}
    )
    delta2 = pack(ui, url2, rechecked2, mode="delta")
    pid2 = delta2["last"]["id"]
    baseline2 = deepcopy(desk.get(store.PACK, pid2)["data"])
    moved_key = delta2["last"]["changed"][0]
    other_changed = delta2["last"]["changed"][1]
    unchanged = next(slot for slot in delta2["last"]["signatures"] if slot not in delta2["last"]["changed"])
    moved_old = baseline2["moved"][moved_key]
    moved_new = delta2["last"]["names"][moved_key]

    def tamper2(mutator):
        row = desk.get(store.PACK, pid2)
        data = deepcopy(row["data"])
        mutator(data)
        desk.put(store.PACK, pid2, data, row["revision"])
        response = ui.get(url2 + "/packs/" + pid2)
        row = desk.get(store.PACK, pid2)
        desk.put(store.PACK, pid2, deepcopy(baseline2), row["revision"])
        return response

    moved_cases = [
        ("旧路径等于新路径", lambda d: d["moved"].__setitem__(moved_key, moved_new)),
        ("旧路径越界", lambda d: d["moved"].__setitem__(moved_key, "../escape.jpg")),
        ("旧路径为空", lambda d: d["moved"].__setitem__(moved_key, "")),
        (
            "旧路径与上次交付不符",
            lambda d: d["moved"].__setitem__(moved_key, "其他/旧路径-方图-1080x1080.jpg"),
        ),
        ("旧路径重复", lambda d: d["moved"].__setitem__(other_changed, moved_old)),
        ("旧路径非改动项", lambda d: d["moved"].__setitem__(unchanged, "旧图/旧路径.jpg")),
        ("旧路径不存在画面", lambda d: d["moved"].__setitem__("f" * 32 + "-sq", "旧图/旧路径.jpg")),
        ("旧路径复用保留文件名", lambda d: d["moved"].__setitem__(moved_key, "交付清单.csv")),
    ]
    assert ui.get(url2 + "/packs/" + pid2).status_code == 200
    for label, mutator in moved_cases:
        response = tamper2(mutator)
        assert 400 <= response.status_code < 500, (label, response.status_code, response.text[:200])
    assert ui.get(url2 + "/packs/" + pid2).status_code == 200

    # Removal-only delta metadata must match the previous delivery as well.
    url3, design3, state3, proofs3 = ready_project(ui, stage, count=3)
    packed3 = pack(ui, url3, state3, mode="full")
    removed_design = deepcopy(design3)
    removed_design["products"] = removed_design["products"][:2]
    removed_design["samples"] = [p["id"] for p in removed_design["products"]]
    saved3 = save(ui, url3, removed_design, packed3["revision"])
    delta3 = pack(ui, url3, saved3, mode="delta")
    assert delta3["last"]["changed"] == [] and len(delta3["last"]["removed"]) == 2
    pid3 = delta3["last"]["id"]
    baseline3 = deepcopy(desk.get(store.PACK, pid3)["data"])
    removed_key = delta3["last"]["removed"][0]
    removed_name = delta3["last"]["names"][removed_key]

    def tamper3(mutator):
        row = desk.get(store.PACK, pid3)
        data = deepcopy(row["data"])
        mutator(data)
        desk.put(store.PACK, pid3, data, row["revision"])
        response = ui.get(url3 + "/packs/" + pid3)
        row = desk.get(store.PACK, pid3)
        desk.put(store.PACK, pid3, deepcopy(baseline3), row["revision"])
        return response

    removed_cases = [
        ("移除旧路径篡改", lambda d: d["pack"]["names"].__setitem__(removed_key, "其他/旧图-方图-1080x1080.jpg")),
        ("移除项缺少名称", lambda d: d["pack"]["names"].pop(removed_key)),
        ("移除项与改动冲突", lambda d: d["pack"].update(changed=[removed_key])),
        ("移除项重复", lambda d: d["pack"].update(removed=[removed_key, removed_key])),
        ("移除项含当前画面", lambda d: d["pack"].update(removed=[removed_key, list(delta3["last"]["signatures"])[0]])),
        ("移除项与上次交付不符", lambda d: d["pack"].update(removed=delta3["last"]["removed"][:1])),
    ]
    assert ui.get(url3 + "/packs/" + pid3).status_code == 200
    for label, mutator in removed_cases:
        response = tamper3(mutator)
        assert 400 <= response.status_code < 500, (label, response.status_code, response.text[:200])
    assert ui.get(url3 + "/packs/" + pid3).status_code == 200


def test_request_missing_fields_rejected(ui, stage):
    design = build_design(stage, count=3)
    url = PROJECTS + new_id()
    assert ui.put(url, json={"revision": 0}).status_code == 422
    state = save(ui, url, design, 0)
    assert ui.post(
        url + "/review",
        json={"revision": state["revision"], "proofs": {}, "revoke": []},
    ).status_code == 422
    assert ui.post(
        url + "/packs",
        json={"revision": state["revision"], "mode": "full", "confirmed": True},
    ).status_code == 422
    assert ui.post(
        url + "/packs",
        json={"revision": state["revision"], "request_id": new_id(), "confirmed": True},
    ).status_code == 422
    assert ui.post(
        url + "/packs",
        json={
            "revision": state["revision"],
            "mode": "full",
            "request_id": new_id(),
            "confirmed": True,
            "extra": 1,
        },
    ).status_code == 422


def test_removal_manifest_counts_metadata_and_old_pack_redownload(ui, stage):
    # Pure removal delta: CSV has 4 current rows + 2 removed rows, and the
    # replacement notes must report the real 6-row total, not the 4 current files.
    design = build_design(stage, count=3, expanded=True)
    removed_product = design["products"][2]
    removed_sku = "=SUM(A1)"
    removed_name = "=移除商品"
    removed_product["sku"] = removed_sku
    removed_product["name"] = removed_name
    url = PROJECTS + new_id()
    state = save(ui, url, design, 0)
    proofs = {slot: proof_for(ui, stage, slot) for slot in state["signatures"]}
    reviewed = review(ui, url, state, proofs=proofs)
    packed = pack(ui, url, reviewed, mode="full")
    full_id = packed["last"]["id"]
    old_full_zip = ui.get(url + "/packs/" + full_id).content
    removed_slots = [f"{removed_product['id']}-sq", f"{removed_product['id']}-pt"]

    removal = deepcopy(design)
    removal["products"] = removal["products"][:2]
    removal["samples"] = [p["id"] for p in removal["products"]]
    saved = save(ui, url, removal, packed["revision"])
    assert saved["changed"] == [] and len(saved["approved"]) == 4
    delta = pack(ui, url, saved, mode="delta")
    assert delta["last"]["changed"] == []
    assert set(delta["last"]["removed"]) == set(removed_slots)
    delta_zip = ui.get(url + "/packs/" + delta["last"]["id"]).content
    with ZipFile(io.BytesIO(delta_zip)) as bundle:
        assert bundle.namelist() == ["交付清单.csv", "替换说明.txt"]
        raw_csv = bundle.read("交付清单.csv")
        assert raw_csv.startswith(b"\xef\xbb\xbf")
        import csv as csvlib

        rows = list(csvlib.DictReader(io.StringIO(raw_csv.decode("utf-8-sig"))))
        assert len(rows) == 6
        current_rows = [r for r in rows if r["画面槽位"] not in removed_slots]
        assert len(current_rows) == 4
        assert all(r["处理"] == "沿用" and r["本包包含"] == "否" for r in current_rows)
        removed_rows = [r for r in rows if r["画面槽位"] in removed_slots]
        assert len(removed_rows) == 2
        for row in removed_rows:
            assert row["处理"] == "请核对移除" and row["本包包含"] == "否"
            assert row["货号"] == "'" + removed_sku
            assert row["商品"] == "'" + removed_name
            assert row["外形"] == "盒装"
            assert row["文件路径"] == packed["last"]["names"][row["画面槽位"]]
            assert row["旧路径说明"] == "确认不再使用后可移除"
        notice = bundle.read("替换说明.txt").decode("utf-8")
        assert "本包含：0 张成片，清单共 6 项（沿用 4 项，移除 2 项）" in notice
        assert "先清空旧成片文件夹" not in notice and "清空" not in notice
        assert "请勿删除" in notice
        removable = notice.split("确认新图已复制到位后，可移除以下不再使用的旧路径：", 1)[1]
        for key in removed_slots:
            assert packed["last"]["names"][key] in removable
    assert ui.get(url + "/packs/" + full_id).content == old_full_zip
    assert ok(ui.get(url + "/packs"))[-1] == packed["last"]

    # Full package after a removal also reports CSV rows (4 + 2 = 6) and fills
    # the removed product's SKU/name/shape from the last delivered history.
    design2 = build_design(stage, count=3, expanded=True)
    url2 = PROJECTS + new_id()
    state2 = save(ui, url2, design2, 0)
    proofs2 = {slot: proof_for(ui, stage, slot) for slot in state2["signatures"]}
    reviewed2 = review(ui, url2, state2, proofs=proofs2)
    packed2 = pack(ui, url2, reviewed2, mode="full")
    old_zip2 = ui.get(url2 + "/packs/" + packed2["last"]["id"]).content
    removed2 = design2["products"][2]
    removal2 = deepcopy(design2)
    removal2["products"] = removal2["products"][:2]
    removal2["samples"] = [p["id"] for p in removal2["products"]]
    saved2 = save(ui, url2, removal2, packed2["revision"])
    assert saved2["changed"] == []
    full_after_removal = pack(ui, url2, saved2, mode="full")
    assert full_after_removal["last"]["changed"] == []
    assert set(full_after_removal["last"]["removed"]) == {
        f"{removed2['id']}-sq",
        f"{removed2['id']}-pt",
    }
    with ZipFile(
        io.BytesIO(ui.get(url2 + "/packs/" + full_after_removal["last"]["id"]).content)
    ) as bundle:
        assert len([n for n in bundle.namelist() if n.endswith(".jpg")]) == 4
        import csv as csvlib

        rows = list(
            csvlib.DictReader(io.StringIO(bundle.read("交付清单.csv").decode("utf-8-sig")))
        )
        assert len(rows) == 6
        removed_rows = [
            r for r in rows if r["处理"] == "请核对移除" and r["本包包含"] == "否"
        ]
        assert len(removed_rows) == 2
        for row in removed_rows:
            assert row["货号"] == removed2["sku"]
            assert row["商品"] == removed2["name"]
            assert row["外形"] == "盒装"
        notice = bundle.read("替换说明.txt").decode("utf-8")
        assert "本包含：4 张成片，清单共 6 项（沿用 4 项，移除 2 项）" in notice
    assert ui.get(url2 + "/packs/" + packed2["last"]["id"]).content == old_zip2


def test_archive_rejects_wrong_changed_lists_mode_and_id(ui, stage, app):
    url, design, state, proofs = ready_project(ui, stage, count=3)
    packed = pack(ui, url, state, mode="full")
    full_id = packed["last"]["id"]
    full_zip = ui.get(url + "/packs/" + full_id).content
    slot = list(state["signatures"])[0]
    moved_design = deepcopy(design)
    moved_design["overrides"] = {slot: {"x": 0.58, "y": 0.04, "s": 0.82}}
    saved = save(ui, url, moved_design, packed["revision"])
    assert saved["changed"] == [slot]
    fresh = proof_for(ui, stage, slot, color=(11, 22, 33))
    assert fresh != proofs[slot]
    reviewed = review(ui, url, saved, proofs={slot: fresh})
    delta = pack(ui, url, reviewed, mode="delta")
    delta_id = delta["last"]["id"]
    delta_zip = ui.get(url + "/packs/" + delta_id).content
    assert delta["last"]["changed"] == [slot]
    assert ui.get(url + "/packs/" + full_id).content == full_zip
    desk = app.state.workdesk
    baseline_full = deepcopy(desk.get(store.PACK, full_id)["data"])
    baseline_delta = deepcopy(desk.get(store.PACK, delta_id)["data"])
    other_slot = next(s for s in state["signatures"] if s != slot)

    def tamper(pid, baseline, mutate):
        row = desk.get(store.PACK, pid)
        data = deepcopy(row["data"])
        mutate(data)
        desk.put(store.PACK, pid, data, row["revision"])
        response = ui.get(url + "/packs/" + pid)
        row = desk.get(store.PACK, pid)
        desk.put(store.PACK, pid, deepcopy(baseline), row["revision"])
        return response

    assert ui.get(url + "/packs/" + delta_id).status_code == 200
    cases = [
        (
            "合法但错误的改动槽位",
            delta_id,
            baseline_delta,
            lambda d: d["pack"].__setitem__("changed", [other_slot]),
        ),
        (
            "改动列表漏一项",
            full_id,
            baseline_full,
            lambda d: d["pack"]["changed"].pop(),
        ),
        (
            "改动列表只剩一项",
            full_id,
            baseline_full,
            lambda d: d["pack"].__setitem__("changed", [other_slot]),
        ),
        (
            "补发包模式改全量",
            delta_id,
            baseline_delta,
            lambda d: d["pack"].__setitem__("mode", "full"),
        ),
        (
            "全量包模式改补发",
            full_id,
            baseline_full,
            lambda d: d["pack"].__setitem__("mode", "delta"),
        ),
        (
            "包与请求模式同步改补发",
            full_id,
            baseline_full,
            lambda d: (
                d["pack"].__setitem__("mode", "delta"),
                d["request"].__setitem__("mode", "delta"),
            ),
        ),
        (
            "请求模式不一致",
            delta_id,
            baseline_delta,
            lambda d: d["request"].__setitem__("mode", "full"),
        ),
        (
            "包ID篡改",
            delta_id,
            baseline_delta,
            lambda d: d["pack"].__setitem__("id", new_id()),
        ),
        (
            "请求ID篡改",
            delta_id,
            baseline_delta,
            lambda d: d["request"].__setitem__("request_id", new_id()),
        ),
        (
            "ID同步改成别号",
            delta_id,
            baseline_delta,
            lambda d: (
                d["pack"].__setitem__("id", "a" * 32),
                d["request"].__setitem__("request_id", "a" * 32),
            ),
        ),
        (
            "请求版本不一致",
            delta_id,
            baseline_delta,
            lambda d: d["request"].__setitem__("revision", 99),
        ),
        (
            "请求未确认",
            delta_id,
            baseline_delta,
            lambda d: d["request"].__setitem__("confirmed", False),
        ),
    ]
    for label, pid, baseline, mutate in cases:
        response = tamper(pid, baseline, mutate)
        assert 400 <= response.status_code < 500, (label, response.status_code, response.text[:200])
        assert set(response.json().get("error", {})) >= {"code", "message"}, label
    assert ui.get(url + "/packs/" + full_id).content == full_zip
    assert ui.get(url + "/packs/" + delta_id).content == delta_zip


def test_shadow_single_slot_review_delta_zero_and_restore(ui, stage):
    url, design, state, proofs = ready_project(ui, stage, count=3)
    assert state["design"]["shadows"] == {}
    packed = pack(ui, url, state, mode="full")
    full_id = packed["last"]["id"]
    full_zip = ui.get(url + "/packs/" + full_id).content
    base_sigs = dict(state["signatures"])
    slot = list(state["signatures"])[0]

    shadow_design = deepcopy(design)
    shadow_design["shadows"] = {slot: 0.0}
    saved = save(ui, url, shadow_design, packed["revision"])
    assert saved["design"]["shadows"] == {slot: 0.0}
    assert saved["signatures"][slot] != base_sigs[slot]
    assert [k for k in saved["signatures"] if saved["signatures"][k] != base_sigs[k]] == [slot]
    assert saved["changed"] == [slot]
    assert sorted(saved["approved"]) == sorted(k for k in base_sigs if k != slot)
    assert ui.post(
        url + "/packs",
        json={"revision": saved["revision"], "mode": "delta", "request_id": new_id(), "confirmed": True},
    ).status_code == 409
    fresh = proof_for(ui, stage, slot, color=(2, 4, 6))
    assert fresh != proofs[slot]
    reviewed = review(ui, url, saved, proofs={slot: fresh})
    assert reviewed["changed"] == [slot]
    delta = pack(ui, url, reviewed, mode="delta")
    assert delta["last"]["changed"] == [slot]
    with ZipFile(io.BytesIO(ui.get(url + "/packs/" + delta["last"]["id"]).content)) as bundle:
        jpgs = [name for name in bundle.namelist() if name.endswith(".jpg")]
        assert jpgs == [delta["last"]["names"][slot]]
        import csv as csvlib

        rows = list(
            csvlib.DictReader(io.StringIO(bundle.read("交付清单.csv").decode("utf-8-sig")))
        )
        assert len(rows) == 6
        row = next(r for r in rows if r["画面槽位"] == slot)
        assert row["处理"] == "更新" and row["本包包含"] == "是"
        assert all(r["处理"] == "沿用" for r in rows if r["画面槽位"] != slot)
    assert ui.get(url + "/packs/" + full_id).content == full_zip
    version_one = ok(ui.get(url + "/versions/1"))
    assert version_one["signatures"] == base_sigs
    assert version_one["design"] == {**design, "shadows": {}}

    # Remove the override: signatures return exactly to the original.
    restored_design = deepcopy(shadow_design)
    restored_design["shadows"] = {}
    restored = save(ui, url, restored_design, delta["revision"])
    assert restored["design"]["shadows"] == {}
    assert restored["signatures"] == base_sigs
    assert restored["changed"] == [slot]
    assert sorted(restored["approved"]) == sorted(k for k in base_sigs if k != slot)
    again = review(ui, url, restored, proofs={slot: proofs[slot]})
    assert again["approved"] == packed["last"]["files"]
    assert again["changed"] == [slot]
    delta2 = pack(ui, url, again, mode="delta")
    assert delta2["last"]["changed"] == [slot]
    with ZipFile(io.BytesIO(ui.get(url + "/packs/" + delta2["last"]["id"]).content)) as bundle:
        jpgs = [name for name in bundle.namelist() if name.endswith(".jpg")]
        assert jpgs == [delta2["last"]["names"][slot]]
        assert hashlib.sha256(bundle.read(jpgs[0])).hexdigest() == proofs[slot]
    assert ui.get(url + "/packs/" + full_id).content == full_zip
    assert ok(ui.get(url + "/packs"))[-1] == packed["last"]


def test_shadow_shared_value_and_equal_effective_value(ui, stage):
    design = build_design(stage, count=3, expanded=True)
    design["scene"]["overlay"] = None
    design["scene"]["shade"] = 0.6
    url = PROJECTS + new_id()
    state = save(ui, url, design, 0)
    proofs = {slot: proof_for(ui, stage, slot) for slot in state["signatures"]}
    reviewed = review(ui, url, state, proofs=proofs)
    packed = pack(ui, url, reviewed, mode="full")
    slot = list(reviewed["signatures"])[0]

    # Override equal to the shared value changes nothing.
    equal_design = deepcopy(design)
    equal_design["shadows"] = {slot: 0.6}
    equal_saved = save(ui, url, equal_design, packed["revision"])
    assert equal_saved["signatures"] == reviewed["signatures"]
    assert equal_saved["approved"] == reviewed["approved"]
    assert equal_saved["changed"] == []

    # A different single-slot shade requires only that one slot.
    over_design = deepcopy(equal_design)
    over_design["shadows"] = {slot: 0.2}
    over_saved = save(ui, url, over_design, equal_saved["revision"])
    assert [k for k in over_saved["signatures"] if over_saved["signatures"][k] != reviewed["signatures"][k]] == [slot]
    assert over_saved["changed"] == [slot]
    fresh = proof_for(ui, stage, slot, color=(3, 5, 7))
    assert fresh != proofs[slot]
    over_reviewed = review(ui, url, over_saved, proofs={slot: fresh})
    over_sigs = dict(over_reviewed["signatures"])
    over_packed = pack(ui, url, over_reviewed, mode="delta")
    assert over_packed["last"]["changed"] == [slot]

    # Without an overlay, changing shared shade only changes other slots.
    shared_design = deepcopy(over_design)
    shared_design["scene"]["shade"] = 0.8
    shared_saved = save(ui, url, shared_design, over_packed["revision"])
    assert shared_saved["signatures"][slot] == over_sigs[slot]
    changed = [
        k
        for k in shared_saved["signatures"]
        if shared_saved["signatures"][k] != over_sigs[k]
    ]
    assert slot not in changed and len(changed) == 5
    assert shared_saved["approved"].get(slot) == fresh
    assert shared_saved["changed"] == changed

    # With an overlay, the same shared edit still changes the overlay shadow.
    overlay_design = deepcopy(design)
    overlay_design["scene"]["overlay"] = state["design"]["scene"]["background"]
    url2 = PROJECTS + new_id()
    state2 = save(ui, url2, overlay_design, 0)
    proofs2 = {slot2: proof_for(ui, stage, slot2) for slot2 in state2["signatures"]}
    reviewed2 = review(ui, url2, state2, proofs=proofs2)
    packed2 = pack(ui, url2, reviewed2, mode="full")
    slot2 = list(reviewed2["signatures"])[0]
    overlay_over = deepcopy(overlay_design)
    overlay_over["shadows"] = {slot2: 0.2}
    saved2 = save(ui, url2, overlay_over, packed2["revision"])
    assert saved2["changed"] == [slot2]
    shared2 = deepcopy(overlay_over)
    shared2["scene"]["shade"] = 0.9
    saved3 = save(ui, url2, shared2, saved2["revision"])
    assert saved3["signatures"][slot2] != saved2["signatures"][slot2]
    assert slot2 in saved3["changed"]
    assert "productShade" not in model.Design.model_validate(overlay_design).visible(slot2)["scene"]


def test_rename_review_survives_title_edit_and_retire_rename(ui, stage):
    design = build_design(stage, count=20, expanded=True)
    url = PROJECTS + new_id()
    state = save(ui, url, design, 0)
    proofs = {slot: proof_for(ui, stage, slot) for slot in state["signatures"]}
    reviewed = review(ui, url, state, proofs=proofs)
    assert len(reviewed["approved"]) == 40
    full = pack(ui, url, reviewed, mode="full")
    full_id = full["last"]["id"]
    full_zip = ui.get(url + "/packs/" + full_id).content

    # Start from an existing 40-image full pack plus one delta delivery.
    current_design = deepcopy(design)
    delta_slot = f"{design['products'][0]['id']}-pt"
    current_design["overrides"] = {delta_slot: {"x": 0.58, "y": 0.04, "s": 0.82}}
    moved = save(ui, url, current_design, full["revision"])
    assert moved["changed"] == [delta_slot] and len(moved["approved"]) == 39
    moved_proof = proof_for(ui, stage, delta_slot, color=(9, 3, 4))
    assert moved_proof != proofs[delta_slot]
    moved = review(ui, url, moved, proofs={delta_slot: moved_proof})
    delta1 = pack(ui, url, moved, mode="delta")
    delta1_id = delta1["last"]["id"]
    delta1_zip = ui.get(url + "/packs/" + delta1_id).content
    assert delta1["last"]["changed"] == [delta_slot]

    product2 = current_design["products"][2]
    slots2 = [f"{product2['id']}-sq", f"{product2['id']}-pt"]
    old_names = dict(delta1["last"]["names"])
    before_rename_sigs = dict(moved["signatures"])

    # LFT-03 -> LFT-33: same visible signatures, only the two paths move.
    rename1_design = deepcopy(current_design)
    rename1_design["products"][2]["sku"] = "LF-33"
    renamed1 = save(ui, url, rename1_design, delta1["revision"])
    assert renamed1["signatures"] == before_rename_sigs
    assert renamed1["changed"] == slots2
    assert len(renamed1["approved"]) == 38
    assert set(renamed1["approved"]) == set(renamed1["signatures"]) - set(slots2)
    mid_paths = store.package_names(model.Design.model_validate(rename1_design))
    assert all(mid_paths[s] != old_names[s] for s in slots2)

    # Re-review the same JPEGs: back to 40/40, still 2 pending path changes.
    renamed1_reviewed = review(ui, url, renamed1, proofs={s: proofs[s] for s in slots2})
    assert len(renamed1_reviewed["approved"]) == 40
    assert renamed1_reviewed["approved"] == moved["approved"]
    assert renamed1_reviewed["changed"] == slots2

    # Saving only the project title must keep 40/40 after that re-review.
    titled_design = deepcopy(rename1_design)
    titled_design["name"] = "窗边石台 · 第二版标题"
    titled = save(ui, url, titled_design, renamed1_reviewed["revision"])
    assert titled["design"]["name"] == "窗边石台 · 第二版标题"
    assert titled["signatures"] == renamed1_reviewed["signatures"]
    assert titled["approved"] == renamed1_reviewed["approved"]
    assert len(titled["approved"]) == 40
    assert titled["changed"] == slots2

    # Editing another frame keeps the renamed product approved; only the
    # edited frame and the still-undelivered renamed paths are pending.
    other_slot = f"{titled_design['products'][4]['id']}-sq"
    other_design = deepcopy(titled_design)
    other_design["overrides"] = {
        **titled_design["overrides"],
        other_slot: {"x": 0.42, "y": 0.02, "s": 0.76},
    }
    other_saved = save(ui, url, other_design, titled["revision"])
    assert set(other_saved["approved"]) == set(other_saved["signatures"]) - {other_slot}
    assert all(s in other_saved["approved"] for s in slots2)
    assert set(other_saved["changed"]) == set(slots2 + [other_slot])
    reverted_design = deepcopy(titled_design)
    reverted_saved = save(ui, url, reverted_design, other_saved["revision"])
    assert reverted_saved["signatures"] == titled["signatures"]
    assert all(s in reverted_saved["approved"] for s in slots2)
    assert other_slot not in reverted_saved["approved"]
    reverted_reviewed = review(ui, url, reverted_saved, proofs={other_slot: proofs[other_slot]})
    assert len(reverted_reviewed["approved"]) == 40
    assert reverted_reviewed["changed"] == slots2

    # Renaming the already-reviewed product again requires a new review and
    # keeps only the last delivered path for the removal reminder.
    rename2_design = deepcopy(reverted_design)
    rename2_design["products"][2]["sku"] = "LF-44"
    renamed2 = save(ui, url, rename2_design, reverted_reviewed["revision"])
    assert renamed2["signatures"] == reverted_reviewed["signatures"]
    assert renamed2["changed"] == slots2
    assert len(renamed2["approved"]) == 38
    assert set(renamed2["approved"]) == set(renamed2["signatures"]) - set(slots2)
    renamed2_reviewed = review(ui, url, renamed2, proofs={s: proofs[s] for s in slots2})
    assert len(renamed2_reviewed["approved"]) == 40
    assert renamed2_reviewed["changed"] == slots2
    final_delta = pack(ui, url, renamed2_reviewed, mode="delta")
    assert final_delta["last"]["changed"] == slots2
    final_paths = store.package_names(model.Design.model_validate(rename2_design))
    with ZipFile(io.BytesIO(ui.get(url + "/packs/" + final_delta["last"]["id"]).content)) as bundle:
        jpgs = [name for name in bundle.namelist() if name.endswith(".jpg")]
        assert set(jpgs) == {final_paths[s] for s in slots2}
        import csv as csvlib

        rows = list(
            csvlib.DictReader(io.StringIO(bundle.read("交付清单.csv").decode("utf-8-sig")))
        )
        assert len(rows) == 40
        by_slot = {r["画面槽位"]: r for r in rows}
        for s in slots2:
            assert by_slot[s]["处理"] == "更新" and by_slot[s]["本包包含"] == "是"
            assert by_slot[s]["文件路径"] == final_paths[s]
            assert by_slot[s]["原路径"] == old_names[s]
        assert all(by_slot[s]["处理"] == "沿用" for s in by_slot if s not in slots2)
        notice = bundle.read("替换说明.txt").decode("utf-8")
        assert "本包含：2 张成片，清单共 40 项" in notice
        removable = notice.split("确认新图已复制到位后，可移除以下不再使用的旧路径：", 1)[1]
        for s in slots2:
            assert old_names[s] in removable
            assert mid_paths[s] not in notice
            assert final_paths[s] not in removable
    assert ui.get(url + "/packs/" + full_id).content == full_zip
    assert ui.get(url + "/packs/" + delta1_id).content == delta1_zip
    listed = ok(ui.get(url + "/packs"))
    assert listed[-2] == delta1["last"] and listed[-1] == full["last"]


def test_collision_rename_and_restore_sku_require_review(ui, stage):
    url, design, state, proofs = ready_project(ui, stage, count=3)
    packed = pack(ui, url, state, mode="full")
    full_id = packed["last"]["id"]
    full_zip = ui.get(url + "/packs/" + full_id).content
    base_sigs = dict(state["signatures"])
    product0, product1 = design["products"][0], design["products"][1]
    original_skus = (product0["sku"], product1["sku"])
    slots01 = [
        f"{product0['id']}-sq",
        f"{product0['id']}-pt",
        f"{product1['id']}-sq",
        f"{product1['id']}-pt",
    ]
    slots2 = [f"{design['products'][2]['id']}-sq", f"{design['products'][2]['id']}-pt"]
    original_paths = store.package_names(model.Design.model_validate(design))

    # Two distinct raw SKUs sanitize to the same folder: paths change for both.
    collision = deepcopy(design)
    collision["products"][0]["sku"] = "A/B"
    collision["products"][1]["sku"] = "A_B"
    saved = save(ui, url, collision, packed["revision"])
    collision_paths = store.package_names(model.Design.model_validate(collision))
    assert collision_paths[slots01[0]].startswith("A_B/")
    assert collision_paths[slots01[2]].startswith("A_B-2/")
    assert saved["signatures"] == base_sigs
    assert set(saved["changed"]) == set(slots01)
    assert len(saved["approved"]) == 2 and set(saved["approved"]) == set(slots2)
    rechecked = review(ui, url, saved, proofs={s: proofs[s] for s in slots01})
    assert len(rechecked["approved"]) == 6 and set(rechecked["changed"]) == set(slots01)
    delta = pack(ui, url, rechecked, mode="delta")
    delta_id = delta["last"]["id"]
    delta_zip = ui.get(url + "/packs/" + delta_id).content
    assert set(delta["last"]["changed"]) == set(slots01)
    with ZipFile(io.BytesIO(delta_zip)) as bundle:
        jpgs = [name for name in bundle.namelist() if name.endswith(".jpg")]
        assert set(jpgs) == {collision_paths[s] for s in slots01}
    assert ui.get(url + "/packs/" + full_id).content == full_zip

    # Restoring the old SKUs changes the paths back: all four need review again.
    restored_design = deepcopy(collision)
    restored_design["products"][0]["sku"], restored_design["products"][1]["sku"] = original_skus
    restored = save(ui, url, restored_design, delta["revision"])
    assert restored["signatures"] == base_sigs
    assert set(restored["changed"]) == set(slots01)
    assert len(restored["approved"]) == 2 and set(restored["approved"]) == set(slots2)
    restored_reviewed = review(ui, url, restored, proofs={s: proofs[s] for s in slots01})
    assert len(restored_reviewed["approved"]) == 6
    assert set(restored_reviewed["changed"]) == set(slots01)
    delta2 = pack(ui, url, restored_reviewed, mode="delta")
    assert set(delta2["last"]["changed"]) == set(slots01)
    with ZipFile(io.BytesIO(ui.get(url + "/packs/" + delta2["last"]["id"]).content)) as bundle:
        jpgs = [name for name in bundle.namelist() if name.endswith(".jpg")]
        assert set(jpgs) == {original_paths[s] for s in slots01}
        import csv as csvlib

        rows = {
            r["画面槽位"]: r
            for r in csvlib.DictReader(
                io.StringIO(bundle.read("交付清单.csv").decode("utf-8-sig"))
            )
        }
        for s in slots01:
            assert rows[s]["处理"] == "更新" and rows[s]["本包包含"] == "是"
            assert rows[s]["原路径"] == collision_paths[s]
        notice = bundle.read("替换说明.txt").decode("utf-8")
        removable = notice.split("确认新图已复制到位后，可移除以下不再使用的旧路径：", 1)[1]
        for s in slots01:
            assert collision_paths[s] in removable
    assert ui.get(url + "/packs/" + full_id).content == full_zip
    assert ui.get(url + "/packs/" + delta_id).content == delta_zip


# ---------------------------------------------------------------------------
# Restart recovery and concurrency


def test_restart_recovery(settings, stage, ui, app):
    url, design, state, proofs = ready_project(ui, stage, count=3)
    packed = pack(ui, url, state, mode="full")
    old_zip = ui.get(url + "/packs/" + packed["last"]["id"]).content
    slot = next(iter(state["signatures"]))
    changed_design = deepcopy(design)
    changed_design["overrides"] = {slot: {"x": 0.57, "y": 0.03, "s": 0.82}}
    moved = save(ui, url, changed_design, packed["revision"])
    new_proof = proof_for(ui, stage, slot, color=(23, 90, 160))
    rechecked = review(ui, url, moved, proofs={slot: new_proof})
    delta = pack(ui, url, rechecked, mode="delta")
    delta_zip = ui.get(url + "/packs/" + delta["last"]["id"]).content

    background = stage((212, 206, 196))
    kit_uid = new_id()
    kit_v1 = ok(ui.put(SETS + kit_uid, json={"revision": 0, "name": "场景库", "scene": scene(background)}))
    kit_v2 = ok(
        ui.put(SETS + kit_uid, json={"revision": 1, "name": "场景库二", "scene": scene(background, light=0.5)})
    )

    fresh = create_app(settings)
    with fresh_client(fresh) as client:
        client.headers.update(TEST_AUTH)
        assert ok(client.get(url)) == delta
        assert ok(client.get(url + "/versions/1")) == save_snapshot(ui, url)
        packs = ok(client.get(url + "/packs"))
        assert [p["id"] for p in packs] == [delta["last"]["id"], packed["last"]["id"]]
        assert client.get(url + "/packs/" + packed["last"]["id"]).content == old_zip
        assert client.get(url + "/packs/" + delta["last"]["id"]).content == delta_zip
        assert ok(client.get(SETS + kit_uid + "/versions/1")) == kit_v1
        assert ok(client.get(SETS + kit_uid + "/versions/2")) == kit_v2
        listed = ok(client.get(SETS))
        assert next(k for k in listed if k["id"] == kit_uid) == kit_v2
        assert client.put(url, json={"revision": 1, "design": design}).status_code == 409


def fresh_client(app):
    from fastapi.testclient import TestClient

    return TestClient(app)


def save_snapshot(ui, url):
    return ok(ui.get(url + "/versions/1"))


def test_concurrent_pack_requests_are_serialized(settings, ui, stage, app):
    desks = [app.state.workdesk, Workdesk(settings)]
    url, design, state, proofs = ready_project(ui, stage, count=3)
    uid = design_id(url)
    request = model.PackOrder(
        revision=state["revision"], mode="full", request_id=new_id(), confirmed=True
    )

    def run(desk):
        try:
            return ("ok", store.commit(desk, uid, request).revision)
        except AppError as exc:
            return ("err", exc.code)

    with ThreadPoolExecutor(max_workers=2) as pool:
        results = list(pool.map(run, desks))
    assert [status for status, _ in results] == ["ok", "ok"]
    assert len(store.packages(app.state.workdesk, uid)) == 1
    # Two different request ids against the same revision cannot both pack.
    url2, design2, state2, proofs2 = ready_project(ui, stage, count=3)
    uid2 = design_id(url2)
    others = [
        model.PackOrder(
            revision=state2["revision"], mode="full", request_id=new_id(), confirmed=True
        )
        for _ in range(2)
    ]

    def run_other(pair):
        desk, order = pair
        try:
            return ("ok", store.commit(desk, uid2, order).revision)
        except AppError as exc:
            return ("err", exc.code)

    with ThreadPoolExecutor(max_workers=2) as pool:
        second = list(pool.map(run_other, zip(desks, others)))
    assert sum(status == "ok" for status, _ in second) == 1
    assert sum(status == "err" for status, _ in second) == 1
    assert len(store.packages(app.state.workdesk, uid2)) == 1

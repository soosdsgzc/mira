"""Stage 3-13: real-pixel tests for local original-image repair (no model calls)."""
from __future__ import annotations

from . import OTHER_SESSION

import io
import json
import secrets
from pathlib import Path

import pytest
from fastapi.testclient import TestClient
from PIL import Image, ImageDraw, ImageFont, ImageOps
from sqlalchemy import select

from app.core.config import Settings
from app.main import create_app
from app.models.entities import RepairPreview, RepairRecord, Version
from app.services import repair as repair_service

PNG = "image/png"


def png(img: Image.Image) -> bytes:
    buf = io.BytesIO()
    img.save(buf, format="PNG")
    return buf.getvalue()


def open_png(raw: bytes) -> Image.Image:
    img = Image.open(io.BytesIO(raw))
    img.load()
    return img


def make_clean(width: int = 140, height: int = 120) -> Image.Image:
    img = Image.new("RGB", (width, height), (232, 229, 220))
    draw = ImageDraw.Draw(img)
    draw.rectangle((18, 12, 58, 42), fill=(196, 62, 44))
    draw.ellipse((72, 48, width - 24, height - 22), fill=(42, 92, 196))
    for x in range(0, width, 10):
        draw.line((x, 0, x, height), fill=(170, 170, 170))
    for y in range(0, height, 13):
        draw.line((0, y, width, y), fill=(150, 178, 150))
    return img


def upload(client: TestClient, auth: dict, root: str, name: str, raw: bytes) -> dict:
    res = client.post(f"{root}/assets", headers=auth, files={"file": (name, raw, PNG)})
    assert res.status_code == 201, res.text
    return res.json()


def new_project(client: TestClient, auth: dict, name: str = "原图修复测试") -> str:
    res = client.post("/api/v1/projects", headers=auth, json={"name": name})
    assert res.status_code == 201, res.text
    return res.json()["id"]


def rect_of_pixels(x0: int, y0: int, x1: int, y1: int, w: int, h: int) -> dict:
    return {"x": x0 / w, "y": y0 / h, "w": (x1 - x0) / w, "h": (y1 - y0) / h}


def preview_body(target_asset=None, target_version=None, reference=None, target=None, source=None, **extra):
    body = {
        "reference_asset_id": reference,
        "target": target,
        "source": source,
        "align": "manual",
        "feather_px": 0,
        **extra,
    }
    if target_version is not None:
        body["target_version_id"] = target_version
    elif target_asset is not None:
        body["target_asset_id"] = target_asset
    return body


def post_preview(client: TestClient, auth: dict, root: str, body: dict):
    return client.post(f"{root}/repairs/preview", headers=auth, json=body)


def post_apply(client: TestClient, auth: dict, root: str, preview: dict, request_id: str | None = None):
    return client.post(
        f"{root}/repairs",
        headers=auth,
        json={
            "preview_id": preview["preview_id"],
            "request_id": request_id or secrets.token_hex(16),
            "params_hash": preview["params_hash"],
        },
    )


def assert_region(out: Image.Image, target: Image.Image, reference: Image.Image, box) -> None:
    x0, y0, x1, y1 = box
    w, h = out.size
    assert out.size == target.size
    ob = out.convert("RGBA").tobytes()
    tb = target.convert("RGBA").tobytes()
    rb = reference.convert("RGBA").tobytes()
    for y in range(h):
        for x in range(w):
            i = (y * w + x) * 4
            if x0 <= x < x1 and y0 <= y < y1:
                assert ob[i : i + 4] == rb[i : i + 4], (x, y, ob[i : i + 4], rb[i : i + 4])
            else:
                assert ob[i : i + 4] == tb[i : i + 4], (x, y, ob[i : i + 4], tb[i : i + 4])


def test_exact_restore_outside_unchanged_and_export_compatible(client, auth, settings):
    pid = new_project(client, auth)
    root = f"/api/v1/projects/{pid}"
    clean = make_clean(140, 120)
    corrupted = clean.copy()
    ImageDraw.Draw(corrupted).rectangle((60, 30, 100, 70), fill=(5, 190, 20))
    ref = upload(client, auth, root, "ref.png", png(clean))
    target = upload(client, auth, root, "target.png", png(corrupted))
    target_bytes = client.get(target["preview_url"], headers=auth).content
    ref_bytes = client.get(ref["preview_url"], headers=auth).content
    rect = rect_of_pixels(60, 30, 100, 70, 140, 120)
    res = post_preview(client, auth, root, preview_body(
        target_asset=target["id"], reference=ref["id"], target=rect, source=rect))
    assert res.status_code == 200, res.text
    preview = res.json()
    assert preview["target_pixels"] == [60, 30, 100, 70]
    assert preview["source_pixels"] == [60, 30, 100, 70]
    assert preview["alignment"] == {"mode": "manual", "applied": False, "dx": 0, "dy": 0, "margin_px": 0}
    assert preview["width"] == 140 and preview["height"] == 120
    assert any("同尺寸且零柔化" in note for note in preview["notes"])
    preview_png = client.get(preview["preview_url"], headers=auth)
    assert preview_png.status_code == 200 and preview_png.headers["cache-control"] == "no-store"
    out = open_png(preview_png.content)
    assert_region(out, corrupted, clean, (60, 30, 100, 70))
    # Preview alone changes nothing in the project.
    assert client.get(root, headers=auth).json()["current_version_id"] is None
    assert client.get(f"{root}/versions", headers=auth).json()["items"] == []
    assert client.get(f"{root}/repairs", headers=auth).json()["items"] == []
    applied = post_apply(client, auth, root, preview, "1" * 32)
    assert applied.status_code == 201, applied.text
    result = applied.json()
    assert result["idempotent"] is False
    assert result["request_id"] == "1" * 32
    assert result["parent_version_id"] is None and result["target_asset_id"] == target["id"]
    version = client.get(f"{root}/versions/{result['version_id']}", headers=auth).json()
    assert version["kind"] == "repair" and version["is_current"] is True
    assert version["meta"]["adapter"] == "local_repair" and version["meta"]["mock"] is False
    assert version["meta"]["source_asset_id"] == ref["id"]
    trace = version["meta"]["repair"]
    assert trace["reference_asset_id"] == ref["id"]
    assert trace["target_asset_id"] == target["id"]
    assert trace["target_pixels"] == [60, 30, 100, 70]
    assert trace["source_pixels"] == [60, 30, 100, 70]
    assert trace["feather_px"] == 0 and trace["align"] == "manual"
    assert trace["params_hash"] == preview["params_hash"]
    assert trace["reference_sha256"] and trace["target_sha256"]
    version_bytes = client.get(result["file_url"], headers=auth).content
    assert version_bytes == preview_png.content
    assert_region(open_png(version_bytes), corrupted, clean, (60, 30, 100, 70))
    # Originals remain untouched and read-only assets keep their exact bytes.
    assert client.get(target["preview_url"], headers=auth).content == target_bytes
    assert client.get(ref["preview_url"], headers=auth).content == ref_bytes
    assert client.get(root, headers=auth).json()["current_version_id"] == result["version_id"]
    # Existing PNG export still works with the new version and no model/task/billing occurs.
    exported = client.post(
        f"{root}/exports",
        headers=auth,
        json={"version_id": result["version_id"], "channel_key": "1:1", "confirmed": True, "texts": []},
    )
    assert exported.status_code == 201, exported.text
    exported_png = open_png(client.get(exported.json()["file_url"], headers=auth).content)
    assert exported_png.size == (800, 800)
    assert client.get(f"{root}/tasks", headers=auth).json()["items"] == []
    usage = client.get("/api/v1/usage", headers=auth).json()
    assert usage["spent_cny"] == 0 and usage["counts"]["image_units"] == 0 and usage["counts"]["vlm_calls"] == 0
    audit = client.get(f"{root}/audit", headers=auth).json()["items"]
    events = [row["event_type"] for row in audit]
    assert "repair_previewed" in events and "repair_applied" in events
    assert all("data:image" not in json.dumps(row) for row in audit)
    repair = client.get(f"{root}/repairs/{result['repair_id']}", headers=auth).json()
    assert repair["version_id"] == result["version_id"] and repair["params"]["target_pixels"] == [60, 30, 100, 70]


def test_version_parent_chain_rollback_and_second_repair(client, auth):
    pid = new_project(client, auth)
    root = f"/api/v1/projects/{pid}"
    clean = make_clean(140, 120)
    corrupted = clean.copy()
    ImageDraw.Draw(corrupted).rectangle((60, 30, 100, 70), fill=(0, 0, 0))
    ImageDraw.Draw(corrupted).rectangle((20, 80, 50, 100), fill=(250, 250, 0))
    ref = upload(client, auth, root, "ref.png", png(clean))
    target = upload(client, auth, root, "target.png", png(corrupted))
    rect1 = rect_of_pixels(60, 30, 100, 70, 140, 120)
    first = post_preview(client, auth, root, preview_body(
        target_asset=target["id"], reference=ref["id"], target=rect1, source=rect1)).json()
    v1 = post_apply(client, auth, root, first, "a" * 32).json()
    v1_bytes = client.get(v1["file_url"], headers=auth).content
    # Second repair targets the first repair version; parent and first result stay intact.
    rect2 = rect_of_pixels(20, 80, 50, 100, 140, 120)
    second = post_preview(client, auth, root, preview_body(
        target_version=v1["version_id"], reference=ref["id"], target=rect2, source=rect2)).json()
    v2 = post_apply(client, auth, root, second, "b" * 32).json()
    assert v2["parent_version_id"] == v1["version_id"]
    assert v2["target_version_id"] == v1["version_id"]
    versions = client.get(f"{root}/versions", headers=auth).json()["items"]
    assert [row["id"] for row in versions] == [v2["version_id"], v1["version_id"]]
    assert versions[0]["is_current"] is True and versions[1]["is_current"] is False
    assert versions[0]["parent_version_id"] == v1["version_id"]
    assert client.get(v1["file_url"], headers=auth).content == v1_bytes
    v2_img = open_png(client.get(v2["file_url"], headers=auth).content)
    assert v2_img.getpixel((30, 90)) == clean.getpixel((30, 90))
    assert v2_img.getpixel((70, 40)) == clean.getpixel((70, 40))
    # Preview before rollback, then switch current: the old preview must not overwrite the new selection.
    rect3 = rect_of_pixels(60, 30, 100, 70, 140, 120)
    third = post_preview(client, auth, root, preview_body(
        target_version=v2["version_id"], reference=ref["id"], target=rect3, source=rect3)).json()
    rolled = client.post(f"{root}/versions/{v1['version_id']}/activate", headers=auth)
    assert rolled.status_code == 200 and rolled.json()["is_current"] is True
    assert client.get(root, headers=auth).json()["current_version_id"] == v1["version_id"]
    assert client.get(f"{root}/repairs", headers=auth).json()["items"][0]["version_id"] == v2["version_id"]
    assert client.get(f"{root}/repairs", headers=auth).json()["items"][1]["version_id"] == v1["version_id"]
    stale = post_apply(client, auth, root, third, "c" * 32)
    assert stale.status_code == 409 and stale.json()["error"]["code"] == "STALE_PREVIEW"
    assert len(client.get(f"{root}/versions", headers=auth).json()["items"]) == 2
    assert client.get(root, headers=auth).json()["current_version_id"] == v1["version_id"]


def test_feather_boundary_zero_exact_and_notes(client, auth):
    pid = new_project(client, auth)
    root = f"/api/v1/projects/{pid}"
    target_img = Image.new("RGB", (120, 100), (30, 60, 90))
    ref_img = Image.new("RGB", (120, 100), (230, 40, 20))
    ref_img.paste((20, 220, 40), (40, 30, 80, 70))
    ref = upload(client, auth, root, "ref.png", png(ref_img))
    target = upload(client, auth, root, "target.png", png(target_img))
    rect = rect_of_pixels(40, 30, 80, 70, 120, 100)
    body = preview_body(target_asset=target["id"], reference=ref["id"], target=rect, source=rect, feather_px=6)
    res = post_preview(client, auth, root, body)
    assert res.status_code == 200, res.text
    preview = res.json()
    assert preview["feather_px"] == 6
    assert any("柔化 6 像素" in note for note in preview["notes"])
    out = open_png(client.get(preview["preview_url"], headers=auth).content)
    # Outside the target box is untouched.
    assert out.getpixel((39, 50)) == target_img.getpixel((39, 50))
    assert out.getpixel((80, 50)) == target_img.getpixel((80, 50))
    # The outermost boundary ring gets alpha 0: unchanged.
    assert out.getpixel((40, 50)) == target_img.getpixel((40, 50))
    assert out.getpixel((50, 30)) == target_img.getpixel((50, 30))
    # Deep inside is fully replaced by source.
    assert out.getpixel((60, 50)) == ref_img.getpixel((60, 50))
    # At distance 3 with feather 6 the blend sits strictly between target and source.
    mid = out.getpixel((43, 50))
    assert min(target_img.getpixel((43, 50))[0], ref_img.getpixel((43, 50))[0]) < mid[0] < max(
        target_img.getpixel((43, 50))[0], ref_img.getpixel((43, 50))[0]
    )
    # Zero feather with same size restores the exact source pixels.
    exact = post_preview(client, auth, root, {**body, "feather_px": 0}).json()
    out_exact = open_png(client.get(exact["preview_url"], headers=auth).content)
    assert_region(out_exact, target_img, ref_img, (40, 30, 80, 70))
    # Feather covering most of the box is explained to the user.
    wide = post_preview(client, auth, root, {**body, "feather_px": 48}).json()
    assert any("边缘柔化范围已覆盖" in note for note in wide["notes"])


def test_scaled_source_different_sizes_and_aspect_feedback(client, auth):
    pid = new_project(client, auth)
    root = f"/api/v1/projects/{pid}"
    target_img = Image.new("RGB", (160, 120), (40, 40, 40))
    ref_img = Image.new("RGB", (320, 240), (0, 0, 0))
    ref_img.paste((255, 0, 0), (0, 0, 160, 120))
    ref_img.paste((0, 255, 0), (160, 0, 320, 120))
    ref_img.paste((0, 0, 255), (0, 120, 160, 240))
    ref_img.paste((255, 255, 0), (160, 120, 320, 240))
    ref = upload(client, auth, root, "ref.png", png(ref_img))
    target = upload(client, auth, root, "target.png", png(target_img))
    target_rect = {"x": 0.25, "y": 0.25, "w": 0.5, "h": 0.5}   # 80 x 60 px
    source_rect = {"x": 0.25, "y": 0.25, "w": 0.5, "h": 0.5}   # 160 x 120 px in 2x image
    res = post_preview(client, auth, root, preview_body(
        target_asset=target["id"], reference=ref["id"], target=target_rect, source=source_rect))
    assert res.status_code == 200, res.text
    preview = res.json()
    assert preview["target_pixels"] == [40, 30, 120, 90]
    assert preview["source_pixels"] == [80, 60, 240, 180]
    assert any("像素尺寸不同" in note for note in preview["notes"])
    assert any("尺寸不同" in note for note in preview["notes"])
    out = open_png(client.get(preview["preview_url"], headers=auth).content)
    # Scaled quadrants map to the target box; outside pixels stay untouched.
    assert out.getpixel((50, 40))[0] > 200 and out.getpixel((50, 40))[1] < 30
    assert out.getpixel((110, 40))[1] > 200 and out.getpixel((110, 40))[0] < 30
    assert out.getpixel((50, 80))[2] > 200 and out.getpixel((50, 80))[0] < 30
    assert out.getpixel((110, 80))[0] > 200 and out.getpixel((110, 80))[1] > 200
    for x, y in [(0, 0), (39, 30), (120, 90), (159, 119), (39, 89), (120, 30)]:
        assert out.getpixel((x, y)) == target_img.getpixel((x, y))
    # Different aspect ratio produces an actionable note.
    wide_source = {"x": 0.25, "y": 0.25, "w": 0.5, "h": 0.25}
    aspect = post_preview(client, auth, root, preview_body(
        target_asset=target["id"], reference=ref["id"], target=target_rect, source=wide_source)).json()
    assert any("比例不同" in note for note in aspect["notes"])


def test_transparent_source_has_no_black_fringe_and_rgba_base(client, auth):
    pid = new_project(client, auth)
    root = f"/api/v1/projects/{pid}"
    target_img = Image.new("RGB", (100, 100), (100, 100, 100))
    ref_img = Image.new("RGBA", (100, 100), (0, 0, 0, 0))
    draw = ImageDraw.Draw(ref_img)
    draw.rectangle((40, 40, 59, 59), fill=(255, 0, 0, 255))
    draw.point((30, 50), fill=(0, 0, 255, 128))
    ref = upload(client, auth, root, "ref.png", png(ref_img))
    target = upload(client, auth, root, "target.png", png(target_img))
    box = {"x": 0.2, "y": 0.2, "w": 0.6, "h": 0.6}
    res = post_preview(client, auth, root, preview_body(
        target_asset=target["id"], reference=ref["id"], target=box, source=box))
    assert res.status_code == 200, res.text
    out = open_png(client.get(res.json()["preview_url"], headers=auth).content).convert("RGB")
    # Transparent reference pixels leave the target untouched, never black.
    assert out.getpixel((25, 25)) == (100, 100, 100)
    assert out.getpixel((60, 60)) == (100, 100, 100)
    assert out.getpixel((50, 50)) == (255, 0, 0)
    semi = out.getpixel((30, 50))
    assert semi[0] < 120 and semi[2] > 130 and sum(semi) > 250
    # Scaling a transparent RGBA source must also avoid dark fringes.
    scaled = post_preview(client, auth, root, preview_body(
        target_asset=target["id"], reference=ref["id"],
        target={"x": 0.25, "y": 0.25, "w": 0.5, "h": 0.5}, source=box)).json()
    out_scaled = open_png(client.get(scaled["preview_url"], headers=auth).content).convert("RGB")
    edge = out_scaled.getpixel((35, 35))
    assert edge == (100, 100, 100), edge
    assert out_scaled.getpixel((50, 50))[0] > 200
    # RGBA target with transparent base composites alpha correctly.
    target_rgba = Image.new("RGBA", (100, 100), (0, 0, 0, 0))
    target_rgba.paste((60, 60, 60, 128), (20, 20, 80, 80))
    ref2_img = Image.new("RGBA", (100, 100), (0, 0, 0, 0))
    ImageDraw.Draw(ref2_img).rectangle((40, 40, 59, 59), fill=(200, 40, 20, 255))
    ref2 = upload(client, auth, root, "ref2.png", png(ref2_img))
    target2 = upload(client, auth, root, "target2.png", png(target_rgba))
    preview2 = post_preview(client, auth, root, preview_body(
        target_asset=target2["id"], reference=ref2["id"],
        target={"x": 0.2, "y": 0.2, "w": 0.6, "h": 0.6},
        source={"x": 0.2, "y": 0.2, "w": 0.6, "h": 0.6})).json()
    out2 = open_png(client.get(preview2["preview_url"], headers=auth).content).convert("RGBA")
    assert out2.getpixel((50, 50)) == (200, 40, 20, 255)
    assert out2.getpixel((25, 25)) == (60, 60, 60, 128)
    assert out2.getpixel((5, 5)) == (0, 0, 0, 0)


def test_auto_alignment_and_manual_reframe(client, auth):
    pid = new_project(client, auth)
    root = f"/api/v1/projects/{pid}"
    clean = make_clean(140, 140)
    target = clean.copy()
    ImageDraw.Draw(target).rectangle((55, 55, 65, 65), fill=(0, 0, 0))
    reference = Image.new("RGB", (140, 140), (232, 229, 220))
    reference.paste(clean, (3, 2))  # content shifted right 3 px, down 2 px
    ref = upload(client, auth, root, "ref.png", png(reference))
    tgt = upload(client, auth, root, "target.png", png(target))
    rect = rect_of_pixels(40, 40, 80, 80, 140, 140)
    auto = post_preview(client, auth, root, preview_body(
        target_asset=tgt["id"], reference=ref["id"], target=rect, source=rect, align="auto"))
    assert auto.status_code == 200, auto.text
    data = auto.json()
    assert data["alignment"] == {"mode": "auto", "applied": True, "dx": 3, "dy": 2, "margin_px": 8}
    assert data["source_pixels"] == [43, 42, 83, 82]
    assert any("已自动局部对齐来源" in note for note in data["notes"])
    out = open_png(client.get(data["preview_url"], headers=auth).content)
    assert_region(out, target, clean, (40, 40, 80, 80))
    assert out.getpixel((60, 60)) == clean.getpixel((60, 60))
    # Manual keeps the requested source box and copies the shifted content as-is.
    manual = post_preview(client, auth, root, preview_body(
        target_asset=tgt["id"], reference=ref["id"], target=rect, source=rect, align="manual")).json()
    assert manual["alignment"]["applied"] is False and manual["alignment"]["dx"] == 0
    assert manual["alignment"]["mode"] == "manual"
    assert manual["source_pixels"] == [40, 40, 80, 80]
    assert any("手动指定" in note for note in manual["notes"])
    out_manual = open_png(client.get(manual["preview_url"], headers=auth).content)
    assert out_manual.crop((40, 40, 80, 80)).tobytes() == reference.crop((40, 40, 80, 80)).tobytes()
    # Auto alignment on already aligned images reports not applied.
    aligned_ref = upload(client, auth, root, "aligned.png", png(clean))
    aligned = post_preview(client, auth, root, preview_body(
        target_asset=tgt["id"], reference=aligned_ref["id"], target=rect, source=rect, align="auto")).json()
    assert aligned["alignment"]["mode"] == "auto" and aligned["alignment"]["applied"] is False


def test_preview_only_cancel_expiry_and_forged_ids(client, auth, app, settings):
    pid = new_project(client, auth)
    root = f"/api/v1/projects/{pid}"
    clean = make_clean(120, 100)
    ref = upload(client, auth, root, "ref.png", png(clean))
    target_img = clean.copy()
    ImageDraw.Draw(target_img).rectangle((30, 20, 60, 50), fill=(0, 0, 0))
    target = upload(client, auth, root, "target.png", png(target_img))
    rect = rect_of_pixels(30, 20, 60, 50, 120, 100)
    body = preview_body(target_asset=target["id"], reference=ref["id"], target=rect, source=rect)
    preview = post_preview(client, auth, root, body).json()
    # GET returns the persisted preview metadata and file.
    info = client.get(f"{root}/repairs/previews/{preview['preview_id']}", headers=auth)
    assert info.status_code == 200 and info.json()["params_hash"] == preview["params_hash"]
    assert client.get(f"{root}/repairs/previews/{preview['preview_id']}/file", headers=auth).content
    # Cancel removes only the preview, leaving project/versions untouched.
    cancelled = client.delete(f"{root}/repairs/previews/{preview['preview_id']}", headers=auth)
    assert cancelled.status_code == 200 and cancelled.json() == {"removed": True}
    assert client.get(preview["preview_url"], headers=auth).status_code == 404
    assert client.get(f"{root}/repairs/previews/{preview['preview_id']}", headers=auth).status_code == 404
    assert client.delete(f"{root}/repairs/previews/{preview['preview_id']}", headers=auth).json() == {"removed": False}
    assert client.get(f"{root}/versions", headers=auth).json()["items"] == []
    assert client.get(root, headers=auth).json()["current_version_id"] is None
    preview_dir = settings.projects_dir / pid / "repairs" / "previews"
    assert list(preview_dir.glob("*.png")) == []
    # Forged ids are rejected without creating anything.
    forged = "f" * 32
    assert client.get(f"{root}/repairs/previews/{forged}", headers=auth).status_code == 404
    assert client.get(f"{root}/repairs/previews/{forged}/file", headers=auth).status_code == 404
    assert client.delete(f"{root}/repairs/previews/{forged}", headers=auth).json() == {"removed": False}
    bad_apply = client.post(
        f"{root}/repairs",
        headers=auth,
        json={"preview_id": forged, "request_id": "9" * 32, "params_hash": preview["params_hash"]},
    )
    assert bad_apply.status_code == 404 and bad_apply.json()["error"]["code"] == "PREVIEW_NOT_FOUND"
    # Expired previews return 410 and are cleaned up on metadata, file or apply access.
    def expire_preview(row: dict) -> None:
        with app.state.db.session() as session:
            entry = session.get(RepairPreview, row["preview_id"])
            assert entry is not None
            entry.expires_at = "2020-01-01T00:00:00.000000Z"

    def assert_cleaned(row: dict) -> None:
        with app.state.db.session() as session:
            assert session.get(RepairPreview, row["preview_id"]) is None
        assert not (preview_dir / f"{row['preview_id']}.png").exists()

    exp_meta = post_preview(client, auth, root, body).json()
    expire_preview(exp_meta)
    assert client.get(f"{root}/repairs/previews/{exp_meta['preview_id']}", headers=auth).status_code == 410
    assert_cleaned(exp_meta)
    assert client.get(exp_meta["preview_url"], headers=auth).status_code == 404
    exp_file = post_preview(client, auth, root, body).json()
    expire_preview(exp_file)
    assert client.get(exp_file["preview_url"], headers=auth).status_code == 410
    assert_cleaned(exp_file)
    exp_apply = post_preview(client, auth, root, body).json()
    expire_preview(exp_apply)
    expired_apply = post_apply(client, auth, root, exp_apply, "8" * 32)
    assert expired_apply.status_code == 410 and expired_apply.json()["error"]["code"] == "PREVIEW_EXPIRED"
    assert_cleaned(exp_apply)
    assert client.get(f"{root}/versions", headers=auth).json()["items"] == []
    fresh = post_preview(client, auth, root, body).json()
    assert client.get(f"{root}/repairs/previews/{fresh['preview_id']}", headers=auth).status_code == 200


def test_auth_projects_isolation_and_missing_refs(client, auth, settings):
    p1 = new_project(client, auth, "项目一")
    p2 = new_project(client, auth, "项目二")
    r1, r2 = f"/api/v1/projects/{p1}", f"/api/v1/projects/{p2}"
    clean = make_clean(120, 100)
    ref1 = upload(client, auth, r1, "ref1.png", png(clean))
    target1 = upload(client, auth, r1, "t1.png", png(clean))
    ref2 = upload(client, auth, r2, "ref2.png", png(clean))
    target2 = upload(client, auth, r2, "t2.png", png(clean))
    rect = {"x": 0.2, "y": 0.2, "w": 0.3, "h": 0.3}
    # Unauthenticated requests are rejected everywhere.
    without = {k: v for k, v in client.headers.items() if k.lower() == "authorization"}
    endpoints = [
        ("POST", f"{r1}/repairs/preview", preview_body(target_asset=target1["id"], reference=ref1["id"], target=rect, source=rect)),
        ("GET", f"{r1}/repairs", None),
        ("GET", f"{r1}/repairs/{'0' * 32}", None),
        ("GET", f"{r1}/repairs/previews/{'0' * 32}", None),
        ("GET", f"{r1}/repairs/previews/{'0' * 32}/file", None),
        ("DELETE", f"{r1}/repairs/previews/{'0' * 32}", None),
        ("POST", f"{r1}/repairs", {"preview_id": "0" * 32, "request_id": "1" * 32, "params_hash": "2" * 64}),
    ]
    for method, path, payload in endpoints:
        kwargs = {} if payload is None else {"json": payload}
        res = client.request(method, path, headers={"Authorization": ""}, **kwargs)
        assert res.status_code == 401, (method, path, res.text)
        assert set(res.json()) == {"error"}
    assert not without
    # Cross-project ids are always 404 and never leak data.
    cross = post_preview(client, auth, r1, preview_body(
        target_asset=target2["id"], reference=ref2["id"], target=rect, source=rect))
    assert cross.status_code == 404 and cross.json()["error"]["code"] == "ASSET_NOT_FOUND"
    cross_ref = post_preview(client, auth, r1, preview_body(
        target_asset=target1["id"], reference=ref2["id"], target=rect, source=rect))
    assert cross_ref.status_code == 404
    valid = post_preview(client, auth, r1, preview_body(
        target_asset=target1["id"], reference=ref1["id"], target=rect, source=rect)).json()
    assert client.get(f"{r2}/repairs/previews/{valid['preview_id']}", headers=auth).status_code == 404
    assert client.get(f"{r2}/repairs/previews/{valid['preview_id']}/file", headers=auth).status_code == 404
    assert client.delete(f"{r2}/repairs/previews/{valid['preview_id']}", headers=auth).status_code == 404
    assert post_apply(client, auth, r2, valid, "4" * 32).status_code == 404
    assert client.get(f"{r1}/repairs/previews/{valid['preview_id']}", headers=auth).status_code == 200
    # Same asset used as both target and reference is rejected.
    same = post_preview(client, auth, r1, preview_body(
        target_asset=target1["id"], reference=target1["id"], target=rect, source=rect))
    assert same.status_code == 422 and same.json()["error"]["code"] == "SAME_SOURCE"
    # Unknown but well-formed ids are 404.
    for body in [
        preview_body(target_version="a" * 32, reference=ref1["id"], target=rect, source=rect),
        preview_body(target_asset="b" * 32, reference=ref1["id"], target=rect, source=rect),
        preview_body(target_asset=target1["id"], reference="c" * 32, target=rect, source=rect),
    ]:
        assert post_preview(client, auth, r1, body).status_code == 404
    assert client.get(f"{r2}/repairs", headers=auth).json()["items"] == []


def valid_base():
    return {
        "target": {"x": 0.2, "y": 0.2, "w": 0.3, "h": 0.3},
        "source": {"x": 0.2, "y": 0.2, "w": 0.3, "h": 0.3},
        "reference_asset_id": "r" * 32,
        "target_asset_id": "t" * 32,
    }


@pytest.mark.parametrize(
    "changes",
    [
        {"target_asset_id": None, "target_version_id": None},
        {"target_version_id": "v" * 32},
        {"reference_asset_id": "short"},
        {"reference_asset_id": "R" * 32},
        {"target_asset_id": "not-a-hex-id"},
        {"target": {"x": 0.8, "y": 0.2, "w": 0.3, "h": 0.2}},
        {"target": {"x": -0.01, "y": 0, "w": 0.2, "h": 0.2}},
        {"target": {"x": 0, "y": -0.1, "w": 0.2, "h": 0.2}},
        {"target": {"x": 0, "y": 0, "w": 0, "h": 0.2}},
        {"target": {"x": 0, "y": 0, "w": 0.2, "h": -0.2}},
        {"target": {"x": "0.2", "y": 0.2, "w": 0.3, "h": 0.3}},
        {"target": {"x": True, "y": 0.2, "w": 0.3, "h": 0.3}},
        {"source": {"x": 0, "y": 0, "w": 1.2, "h": 0.3}},
        {"feather_px": -1},
        {"feather_px": 49},
        {"feather_px": 1.5},
        {"feather_px": True},
        {"feather_px": "3"},
        {"align": "skew"},
        {"extra": "not allowed"},
        {"reference_asset_id": None},
        {"target": {"x": 0.2, "y": 0.2, "w": 0.3, "h": 0.3, "extra": 1}},
    ],
)
def test_invalid_parameters_are_rejected_without_side_effects(client, auth, settings, changes):
    pid = new_project(client, auth, "非法参数")
    root = f"/api/v1/projects/{pid}"
    clean = make_clean(120, 100)
    ref = upload(client, auth, root, "ref.png", png(clean))
    target = upload(client, auth, root, "target.png", png(clean))
    body = valid_base()
    body["reference_asset_id"] = ref["id"]
    body["target_asset_id"] = target["id"]
    for key, value in changes.items():
        if value is None:
            body.pop(key, None)
        else:
            body[key] = value
    res = post_preview(client, auth, root, body)
    assert res.status_code in (400, 422), (changes, res.status_code, res.text)
    error = res.json()
    assert set(error) == {"error"} and set(error["error"]) == {"code", "message"}
    assert error["error"]["code"] == "VALIDATION_ERROR"
    assert error["error"]["message"]
    assert "Traceback" not in error["error"]["message"]
    assert client.get(f"{root}/versions", headers=auth).json()["items"] == []
    assert client.get(f"{root}/repairs", headers=auth).json()["items"] == []
    prior = settings.projects_dir / pid / "repairs" / "previews"
    assert not prior.exists() or list(prior.glob("*.png")) == []


def test_non_finite_and_region_too_small(client, auth, settings):
    pid = new_project(client, auth)
    root = f"/api/v1/projects/{pid}"
    clean = make_clean(120, 100)
    ref = upload(client, auth, root, "ref.png", png(clean))
    target = upload(client, auth, root, "target.png", png(clean))
    base = preview_body(target_asset=target["id"], reference=ref["id"],
                        target={"x": 0.2, "y": 0.2, "w": 0.3, "h": 0.3},
                        source={"x": 0.2, "y": 0.2, "w": 0.3, "h": 0.3})
    for token in ("NaN", "Infinity", "-Infinity"):
        raw = json.dumps(base).replace('"x": 0.2', f'"x": {token}', 1)
        res = client.post(f"{root}/repairs/preview", headers={**auth, "Content-Type": "application/json"}, content=raw)
        assert res.status_code == 422, (token, res.text)
        assert res.json()["error"]["code"] == "VALIDATION_ERROR"
        assert "Traceback" not in res.text
    tiny = post_preview(client, auth, root, preview_body(
        target_asset=target["id"], reference=ref["id"],
        target={"x": 0.2, "y": 0.2, "w": 0.001, "h": 0.001},
        source={"x": 0.2, "y": 0.2, "w": 0.3, "h": 0.3}))
    assert tiny.status_code == 422 and tiny.json()["error"]["code"] == "REGION_TOO_SMALL"
    assert tiny.json()["error"]["message"]
    assert list((settings.projects_dir / pid / "repairs" / "previews").glob("*.png")) == []


def test_apply_idempotency_and_id_conflict(client, auth):
    pid = new_project(client, auth)
    root = f"/api/v1/projects/{pid}"
    clean = make_clean(120, 100)
    corrupted = clean.copy()
    ImageDraw.Draw(corrupted).rectangle((30, 20, 60, 50), fill=(0, 0, 0))
    ref = upload(client, auth, root, "ref.png", png(clean))
    target = upload(client, auth, root, "target.png", png(corrupted))
    rect = rect_of_pixels(30, 20, 60, 50, 120, 100)
    p1 = post_preview(client, auth, root, preview_body(
        target_asset=target["id"], reference=ref["id"], target=rect, source=rect)).json()
    first = post_apply(client, auth, root, p1, "d" * 32)
    assert first.status_code == 201 and first.json()["idempotent"] is False
    replay = post_apply(client, auth, root, p1, "d" * 32)
    assert replay.status_code == 201, replay.text
    assert replay.json()["idempotent"] is True
    assert replay.json()["version_id"] == first.json()["version_id"]
    assert replay.json()["repair_id"] == first.json()["repair_id"]
    assert len(client.get(f"{root}/versions", headers=auth).json()["items"]) == 1
    assert len(client.get(f"{root}/repairs", headers=auth).json()["items"]) == 1
    # Same request id with the same params hash but a brand-new preview is still a conflict.
    fresh_preview = post_preview(client, auth, root, preview_body(
        target_asset=target["id"], reference=ref["id"], target=rect, source=rect)).json()
    assert fresh_preview["params_hash"] == p1["params_hash"] and fresh_preview["preview_id"] != p1["preview_id"]
    fresh_conflict = post_apply(client, auth, root, fresh_preview, "d" * 32)
    assert fresh_conflict.status_code == 409
    assert fresh_conflict.json()["error"]["code"] == "ID_CONFLICT"
    assert len(client.get(f"{root}/versions", headers=auth).json()["items"]) == 1
    # Same request id with different parameters is also rejected as a conflict.
    p2 = post_preview(client, auth, root, preview_body(
        target_asset=target["id"], reference=ref["id"], target=rect, source=rect,
        feather_px=4)).json()
    assert p2["params_hash"] != p1["params_hash"]
    conflict = post_apply(client, auth, root, p2, "d" * 32)
    assert conflict.status_code == 409
    assert conflict.json()["error"]["code"] == "ID_CONFLICT"
    assert len(client.get(f"{root}/versions", headers=auth).json()["items"]) == 1
    # The consumed preview cannot be applied again under another request id.
    other = post_apply(client, auth, root, p1, "e" * 32)
    assert other.status_code == 404
    assert other.json()["error"]["code"] == "PREVIEW_NOT_FOUND"
    # Replayed request ids still resolve idempotently even after newer previews exist.
    again = post_apply(client, auth, root, p1, "d" * 32)
    assert again.status_code == 201 and again.json()["idempotent"] is True
    assert again.json()["version_id"] == first.json()["version_id"]


def test_failure_leaves_no_partial_artifact_and_recovers(client, auth, app, settings, monkeypatch):
    tolerant_app = create_app(settings)
    with TestClient(tolerant_app, headers=auth, raise_server_exceptions=False) as local:
        pid = new_project(local, auth)
        root = f"/api/v1/projects/{pid}"
        clean = make_clean(120, 100)
        corrupted = clean.copy()
        ImageDraw.Draw(corrupted).rectangle((30, 20, 60, 50), fill=(0, 0, 0))
        ref = upload(local, auth, root, "ref.png", png(clean))
        target = upload(local, auth, root, "target.png", png(corrupted))
        rect = rect_of_pixels(30, 20, 60, 50, 120, 100)
        body = preview_body(target_asset=target["id"], reference=ref["id"], target=rect, source=rect)
        original_compose = repair_service._compose
        original_confirm = repair_service._compose_from_params

        def boom(*_args, **_kwargs):
            raise RuntimeError("synthetic failure")

        monkeypatch.setattr(repair_service, "_compose", boom)
        failed_preview = post_preview(local, auth, root, body)
        assert failed_preview.status_code == 500
        assert failed_preview.json() == {"error": {"code": "INTERNAL_ERROR", "message": "服务器内部错误"}}
        assert local.get(f"{root}/versions", headers=auth).json()["items"] == []
        preview_dir = settings.projects_dir / pid / "repairs" / "previews"
        assert list(preview_dir.glob("*.png")) == []
        monkeypatch.setattr(repair_service, "_compose", original_compose)
        preview = post_preview(local, auth, root, body).json()
        # Failure during confirmation leaves no version row, record or output file.
        monkeypatch.setattr(repair_service, "_compose_from_params", boom)
        failed_apply = post_apply(local, auth, root, preview, "7" * 32)
        assert failed_apply.status_code == 500 and failed_apply.json()["error"]["code"] == "INTERNAL_ERROR"
        assert local.get(f"{root}/versions", headers=auth).json()["items"] == []
        assert local.get(f"{root}/repairs", headers=auth).json()["items"] == []
        assert list((settings.projects_dir / pid / "outputs").glob("repair-*.png")) == []
        assert local.get(root, headers=auth).json()["current_version_id"] is None
        # Preview still works after the failure.
        assert local.get(f"{root}/repairs/previews/{preview['preview_id']}", headers=auth).status_code == 200
        monkeypatch.setattr(repair_service, "_compose_from_params", original_confirm)

        def disk_full(*_args, **_kwargs):
            from app.core.errors import AppError
            raise AppError(507, "DISK_FULL", "磁盘空间不足，请清理空间后重试；已保留已有文件")

        monkeypatch.setattr(repair_service, "atomic_write_bytes", disk_full)
        full = post_apply(local, auth, root, preview, "6" * 32)
        assert full.status_code == 507 and full.json()["error"]["code"] == "DISK_FULL"
        assert local.get(f"{root}/versions", headers=auth).json()["items"] == []
        assert local.get(f"{root}/repairs", headers=auth).json()["items"] == []
        assert list((settings.projects_dir / pid / "outputs").glob("repair-*.png")) == []
        monkeypatch.undo()
        ok = post_apply(local, auth, root, preview, "6" * 32)
        assert ok.status_code == 201, ok.text
        assert len(local.get(f"{root}/versions", headers=auth).json()["items"]) == 1


def test_stale_preview_tampering_and_invalid_image(client, auth, settings):
    pid = new_project(client, auth)
    root = f"/api/v1/projects/{pid}"
    clean = make_clean(120, 100)
    corrupted = clean.copy()
    ImageDraw.Draw(corrupted).rectangle((30, 20, 60, 50), fill=(0, 0, 0))
    ref = upload(client, auth, root, "ref.png", png(clean))
    target = upload(client, auth, root, "target.png", png(corrupted))
    rect = rect_of_pixels(30, 20, 60, 50, 120, 100)
    body = preview_body(target_asset=target["id"], reference=ref["id"], target=rect, source=rect)
    # Tampering the reference original detected at preview time.
    ref_path = settings.projects_dir / pid / "originals" / (ref["id"] + ".png")
    original_ref = ref_path.read_bytes()
    ref_path.chmod(0o644)
    ref_path.write_bytes(png(make_clean(121, 100)))
    changed_ref = post_preview(client, auth, root, body)
    assert changed_ref.status_code == 409 and changed_ref.json()["error"]["code"] == "SOURCE_CHANGED"
    ref_path.write_bytes(original_ref)
    # Tampering reference after preview detected at confirm.
    preview = post_preview(client, auth, root, body).json()
    ref_path.chmod(0o644)
    ref_path.write_bytes(png(make_clean(121, 100)))
    changed = post_apply(client, auth, root, preview, "1" * 32)
    assert changed.status_code == 409 and changed.json()["error"]["code"] == "SOURCE_CHANGED"
    ref_path.write_bytes(original_ref)
    # Tampering target after preview detected at confirm.
    target_path = settings.projects_dir / pid / "originals" / (target["id"] + ".png")
    original_target = target_path.read_bytes()
    target_path.chmod(0o644)
    target_path.write_bytes(png(clean))
    changed_target = post_apply(client, auth, root, preview, "2" * 32)
    assert changed_target.status_code == 409 and changed_target.json()["error"]["code"] == "TARGET_CHANGED"
    target_path.write_bytes(original_target)
    # Params mismatch with preview is rejected.
    wrong = client.post(
        f"{root}/repairs",
        headers=auth,
        json={"preview_id": preview["preview_id"], "request_id": "3" * 32, "params_hash": "f" * 64},
    )
    assert wrong.status_code == 409 and wrong.json()["error"]["code"] == "PARAMS_CHANGED"
    # Confirm succeeds after restoring files, then a valid version exists.
    ok = post_apply(client, auth, root, preview, "4" * 32)
    assert ok.status_code == 201, ok.text
    version_id = ok.json()["version_id"]
    # Corrupting a version file triggers a readable invalid-image error.
    version_file = settings.projects_dir / pid / "outputs" / f"repair-{version_id}.png"
    version_file.write_bytes(b"not an image")
    v_body = preview_body(
        target_version=version_id, reference=ref["id"],
        target=rect_of_pixels(30, 20, 60, 50, 120, 100),
        source=rect_of_pixels(30, 20, 60, 50, 120, 100))
    bad = post_preview(client, auth, root, v_body)
    assert bad.status_code == 415 and bad.json()["error"]["code"] == "INVALID_IMAGE"
    assert "Traceback" not in bad.text


def test_huge_image_limit_and_model_independent(client, auth, settings, tmp_path, monkeypatch):
    pid = new_project(client, auth)
    root = f"/api/v1/projects/{pid}"
    clean = make_clean(120, 100)
    ref = upload(client, auth, root, "ref.png", png(clean))
    target = upload(client, auth, root, "target.png", png(clean))
    rect = {"x": 0.2, "y": 0.2, "w": 0.3, "h": 0.3}
    body = preview_body(target_asset=target["id"], reference=ref["id"], target=rect, source=rect)
    monkeypatch.setattr(repair_service, "MAX_REPAIR_PIXELS", 1000)
    huge = post_preview(client, auth, root, body)
    assert huge.status_code == 422 and huge.json()["error"]["code"] == "IMAGE_TOO_LARGE"
    assert list((settings.projects_dir / pid / "repairs" / "previews").glob("*.png")) == []
    monkeypatch.undo()
    # Repair works even when the cloud adapter is unavailable: no model call is involved.
    api_settings = Settings(
        data_dir=tmp_path / "api-data",
        auth_token=OTHER_SESSION,
        scheduler_enabled=False,
        model_mode="api",
    )
    with TestClient(create_app(api_settings), headers={"Authorization": f"Bearer {OTHER_SESSION}"}) as local:
        local_pid = new_project(local, {"Authorization": f"Bearer {OTHER_SESSION}"}, "无模型依赖")
        local_root = f"/api/v1/projects/{local_pid}"
        local_ref = upload(local, {"Authorization": f"Bearer {OTHER_SESSION}"}, local_root, "ref.png", png(clean))
        local_target = upload(local, {"Authorization": f"Bearer {OTHER_SESSION}"}, local_root, "t.png", png(clean))
        local_body = preview_body(target_asset=local_target["id"], reference=local_ref["id"], target=rect, source=rect)
        local_headers = {"Authorization": f"Bearer {OTHER_SESSION}"}
        preview = local.post(f"{local_root}/repairs/preview", headers=local_headers, json=local_body)
        assert preview.status_code == 200, preview.text
        applied = post_apply(local, local_headers, local_root, preview.json())
        assert applied.status_code == 201, applied.text
        assert local.get("/api/v1/models", headers=local_headers).json()["ready"] is False
        assert local.get(f"{local_root}/tasks", headers=local_headers).json()["items"] == []
        usage = local.get("/api/v1/usage", headers=local_headers).json()
        assert usage["spent_cny"] == 0 and usage["counts"] == {
            "image_units": 0,
            "vlm_calls": 0,
            "prompt_tokens": 0,
            "completion_tokens": 0,
        }


def test_full_image_bounds_and_restart_persistence(settings, auth):
    app1 = create_app(settings)
    with TestClient(app1, headers=auth) as first:
        pid = new_project(first, auth, "重启恢复")
        root = f"/api/v1/projects/{pid}"
        clean = make_clean(120, 100)
        corrupted = clean.copy()
        ImageDraw.Draw(corrupted).rectangle((30, 20, 60, 50), fill=(0, 0, 0))
        ref = upload(first, auth, root, "ref.png", png(clean))
        target = upload(first, auth, root, "target.png", png(corrupted))
        # Full-image selection touches the outer bounds.
        full_rect = {"x": 0, "y": 0, "w": 1, "h": 1}
        full = post_preview(first, auth, root, preview_body(
            target_asset=target["id"], reference=ref["id"], target=full_rect, source=full_rect)).json()
        assert full["target_pixels"] == [0, 0, 120, 100]
        # Create a preview that survives the restart and is confirmed by the next process.
        rect = rect_of_pixels(30, 20, 60, 50, 120, 100)
        saved_preview = post_preview(first, auth, root, preview_body(
            target_asset=target["id"], reference=ref["id"], target=rect, source=rect)).json()
        saved_preview_png = first.get(saved_preview["preview_url"], headers=auth).content
        # Confirm another preview in the first process to check persisted history.
        done = post_apply(first, auth, root, full, "1" * 32).json()
        done_png = first.get(done["file_url"], headers=auth).content
        done_repair = first.get(f"{root}/repairs/{done['repair_id']}", headers=auth).json()
    app2 = create_app(settings)
    with TestClient(app2, headers=auth) as second:
        info = second.get(f"{root}/repairs/previews/{saved_preview['preview_id']}", headers=auth)
        assert info.status_code == 200 and info.json()["params_hash"] == saved_preview["params_hash"]
        assert second.get(saved_preview["preview_url"], headers=auth).content == saved_preview_png
        records = second.get(f"{root}/repairs", headers=auth).json()["items"]
        assert [row["repair_id"] for row in records] == [done["repair_id"]]
        assert records[0]["params"] == done_repair["params"]
        version = second.get(f"{root}/versions/{done['version_id']}", headers=auth).json()
        assert version["kind"] == "repair" and version["is_current"] is True
        assert version["meta"]["repair"]["target_pixels"] == [0, 0, 120, 100]
        assert second.get(done["file_url"], headers=auth).content == done_png
        assert second.get(root, headers=auth).json()["current_version_id"] == done["version_id"]
        # The preview created before restart is stale because current changed after it.
        stale = post_apply(second, auth, root, saved_preview, "2" * 32)
        assert stale.status_code == 409 and stale.json()["error"]["code"] == "STALE_PREVIEW"
        # A preview created in the restarted process confirms fine.
        fresh = post_preview(second, auth, root, preview_body(
            target_version=done["version_id"], reference=ref["id"], target=rect, source=rect)).json()
        applied2 = post_apply(second, auth, root, fresh, "3" * 32)
        assert applied2.status_code == 201 and applied2.json()["parent_version_id"] == done["version_id"]
        assert open_png(second.get(applied2.json()["file_url"], headers=auth).content).getpixel((40, 30)) == clean.getpixel((40, 30))


def test_half_pixel_rounding_matches_frontend_and_preserves_outside(client, auth):
    pid = new_project(client, auth, "半像素边界")
    root = f"/api/v1/projects/{pid}"
    target_img = Image.new("RGB", (80, 100), (90, 90, 90))
    # Mark pixels just outside the expected [3,3,19,29] box to verify they are never changed.
    for x in range(0, 3):
        for y in range(0, 29):
            target_img.putpixel((x, y), (10, 20, 30))
    for y in range(0, 3):
        for x in range(0, 19):
            target_img.putpixel((x, y), (30, 20, 10))
    reference_img = Image.new("RGB", (80, 100), (220, 40, 30))
    ref = upload(client, auth, root, "ref.png", png(reference_img))
    target = upload(client, auth, root, "target.png", png(target_img))
    rect = {"x": 0.03125, "y": 0.025, "w": 0.2, "h": 0.26}
    preview = post_preview(client, auth, root, preview_body(
        target_asset=target["id"], reference=ref["id"], target=rect, source=rect)).json()
    # JS Math.round (.03125*80=2.5 -> 3, .23125*80=18.5 -> 19, .025*100=2.5 -> 3, .285*100=28.5 -> 29).
    assert preview["target_pixels"] == [3, 3, 19, 29], preview["target_pixels"]
    assert preview["source_pixels"] == [3, 3, 19, 29], preview["source_pixels"]
    out = open_png(client.get(preview["preview_url"], headers=auth).content).convert("RGB")
    for y in range(100):
        for x in range(80):
            if 3 <= x < 19 and 3 <= y < 29:
                assert out.getpixel((x, y)) == (220, 40, 30), (x, y, out.getpixel((x, y)))
            else:
                assert out.getpixel((x, y)) == target_img.getpixel((x, y)), (x, y)
    assert out.getpixel((2, 2)) == (30, 20, 10)
    assert out.getpixel((2, 20)) == (10, 20, 30)
    assert out.getpixel((19, 3)) == target_img.getpixel((19, 3))


def jpeg_with_orientation(visual: Image.Image, orientation: int) -> bytes:
    visual = visual.convert("RGB")
    if orientation == 6:
        raw = visual.transpose(Image.Transpose.ROTATE_90)
    elif orientation == 8:
        raw = visual.transpose(Image.Transpose.ROTATE_270)
    elif orientation == 2:
        raw = visual.transpose(Image.Transpose.FLIP_LEFT_RIGHT)
    else:
        raw = visual
    exif = Image.Exif()
    exif[274] = orientation
    buf = io.BytesIO()
    raw.save(buf, format="JPEG", quality=95, exif=exif.tobytes())
    return buf.getvalue()


@pytest.mark.parametrize("target_orientation,ref_orientation", [(6, 6), (8, 8), (2, 2), (6, 8)])
def test_exif_orientation_6_8_and_mirror_use_visual_pixels(client, auth, target_orientation, ref_orientation):
    pid = new_project(client, auth, f"方向{target_orientation}-{ref_orientation}")
    root = f"/api/v1/projects/{pid}"
    # Visual content is 100x80 (raw stored files are 80x100 for orientations 6/8).
    visual = Image.new("RGB", (100, 80), (235, 232, 225))
    draw = ImageDraw.Draw(visual)
    draw.rectangle((25, 18, 74, 60), fill=(196, 62, 44))
    draw.rectangle((40, 30, 60, 45), fill=(32, 84, 176))
    draw.text((8, 6), "M", fill=(20, 20, 20))
    corrupted = visual.copy()
    ImageDraw.Draw(corrupted).rectangle((42, 32, 58, 43), fill=(10, 210, 40))
    ref_raw = jpeg_with_orientation(visual, ref_orientation)
    target_raw = jpeg_with_orientation(corrupted, target_orientation)
    ref_decoded = ImageOps.exif_transpose(Image.open(io.BytesIO(ref_raw))).convert("RGB")
    target_decoded = ImageOps.exif_transpose(Image.open(io.BytesIO(target_raw))).convert("RGB")
    assert ref_decoded.size == target_decoded.size == (100, 80)
    ref = upload(client, auth, root, "ref.jpg", ref_raw)
    target = upload(client, auth, root, "target.jpg", target_raw)
    # Legacy asset records keep raw pre-rotation dimensions.
    if target_orientation in (6, 8):
        assert (target["width"], target["height"]) == (80, 100)
    else:
        assert (target["width"], target["height"]) == (100, 80)
    box = rect_of_pixels(30, 20, 70, 55, 100, 80)
    preview = post_preview(client, auth, root, preview_body(
        target_asset=target["id"], reference=ref["id"], target=box, source=box)).json()
    assert preview["width"] == 100 and preview["height"] == 80
    assert preview["target_pixels"] == [30, 20, 70, 55]
    assert preview["source_pixels"] == [30, 20, 70, 55]
    out_raw = client.get(preview["preview_url"], headers=auth).content
    out = open_png(out_raw)
    assert out.size == (100, 80)
    exif_out = out.getexif()
    assert exif_out.get(274) is None
    assert b"Orientation" not in out_raw[:]
    assert_region(out.convert("RGB"), target_decoded, ref_decoded, (30, 20, 70, 55))
    # The selected visual quadrant is repaired and the mirrored/rotated other quadrants were never sampled.
    assert out.convert("RGB").getpixel((50, 38)) == ref_decoded.getpixel((50, 38))
    applied = post_apply(client, auth, root, preview, "e" * 32)
    assert applied.status_code == 201, applied.text
    saved = open_png(client.get(applied.json()["file_url"], headers=auth).content).convert("RGB")
    assert saved.size == (100, 80)
    assert_region(saved, target_decoded, ref_decoded, (30, 20, 70, 55))
    # Original files were never rewritten and keep their bytes/EXIF orientation.
    assert client.get(target["preview_url"], headers=auth).content == target_raw
    assert client.get(ref["preview_url"], headers=auth).content == ref_raw


def test_auto_alignment_keeps_same_position_for_damaged_label(client, auth):
    pid = new_project(client, auth, "同位置受损标签")
    root = f"/api/v1/projects/{pid}"
    clean = Image.new("RGB", (240, 160), (232, 229, 220))
    draw = ImageDraw.Draw(clean)
    # Label-like glyph bars and a bottom capacity-like line on the bottle.
    for k in range(5):
        draw.rectangle((70 + k * 14, 38, 78 + k * 14, 76), fill=(48, 42, 36))
    draw.rectangle((168, 112, 204, 116), fill=(70, 62, 52))
    draw.rectangle((182, 104, 186, 124), fill=(70, 62, 52))
    target = clean.copy()
    hurt = ImageDraw.Draw(target)
    hurt.rectangle((64, 32, 146, 82), fill=(224, 218, 206))
    for k in range(5):
        hurt.rectangle((70 + k * 14, 40, 78 + k * 14, 74), fill=(114, 70, 57))
    box = rect_of_pixels(64, 32, 146, 82, 240, 160)
    ref = upload(client, auth, root, "ref.png", png(clean))
    tgt = upload(client, auth, root, "target.png", png(target))
    preview = post_preview(client, auth, root, preview_body(
        target_asset=tgt["id"], reference=ref["id"], target=box, source=box, align="auto")).json()
    assert preview["alignment"]["mode"] == "auto"
    assert preview["alignment"]["applied"] is False
    assert (preview["alignment"]["dx"], preview["alignment"]["dy"]) == (0, 0)
    assert preview["source_pixels"] == [64, 32, 146, 82]
    out = open_png(client.get(preview["preview_url"], headers=auth).content)
    assert out.crop((64, 32, 146, 82)).tobytes() == clean.crop((64, 32, 146, 82)).tobytes()


def _make_trial_fixture(app, settings, auth, client, pid, root):
    """Create an oriented-neutral RGBA product + a real trial version using the frontend-equivalent geometry."""
    W, H = 1086, 1448
    product = Image.new("RGBA", (W, H), (0, 0, 0, 0))
    body = Image.new("RGBA", (744, 1350), (200, 185, 160, 255))
    bd = ImageDraw.Draw(body)
    # Brand region inside original [329,696,760,947] -> relative to cut origin [171,59] = (158,637)-(589,888).
    bd.rectangle((158, 637, 588, 887), fill=(60, 90, 160, 255))
    bd.rectangle((230, 700, 520, 820), fill=(240, 238, 230, 255))
    product.paste(body, (172, 59))
    raw = png(product)
    asset = upload(client, auth, root, "product.png", raw)
    trial_spec = {"channel_key": "3:4", "scene": "stone", "scale": 1.0, "x": 0.71, "y": 0.8,
                  "shadow": True, "keep": False}
    # Reproduce the trial placement for a 1080x1440 canvas; the frontend prepares the cut with the same API bounds.
    cut_img = Image.open(io.BytesIO(raw)).convert("RGBA").crop((172, 59, 916, 1409))
    cw, ch = 1080, 1440
    factor = min(0.76 * cw / cut_img.width, 0.657 * ch / cut_img.height) * trial_spec["scale"]
    fw, fh = cut_img.width * factor, cut_img.height * factor
    cx = min(cw * 0.98 - fw / 2, max(fw / 2 + cw * 0.02, trial_spec["x"] * cw))
    bottom = min(ch * 0.975, max(fh + ch * 0.025, trial_spec["y"] * ch))
    left, top = cx - fw / 2, bottom - fh
    trial_img = Image.new("RGB", (cw, ch), (228, 218, 200))
    placed = cut_img.resize((round(fw), round(fh)), Image.Resampling.LANCZOS)
    trial_img.paste(placed, (round(left), round(top)), placed)
    # Corrupt the brand box exactly where the user will框选 [617,652,919,828].
    ImageDraw.Draw(trial_img).rectangle((617, 652, 918, 827), fill=(240, 30, 30))
    trial_raw = png(trial_img)
    from app.services.projects import create_version_row
    with app.state.db.session() as session:
        version = create_version_row(
            session, project_id=pid, parent_version_id=None, kind="trial",
            relpath="outputs/trial-placeholder.png",
            width=cw, height=ch,
            meta={"adapter": "local_studio", "source_asset_id": asset["id"], "trial": trial_spec},
        )
        version.relpath = f"outputs/trial-{version.id}.png"
        session.flush()
        version_id = version.id
    sandbox_path = settings.projects_dir / pid / "outputs"
    sandbox_path.mkdir(parents=True, exist_ok=True)
    (sandbox_path / f"trial-{version_id}.png").write_bytes(trial_raw)
    return asset, version_id


def test_trial_geometry_maps_visual_region_and_repairs_without_blind_shift(client, auth, app, settings):
    pid = new_project(client, auth, "试拍几何")
    root = f"/api/v1/projects/{pid}"
    asset, trial_id = _make_trial_fixture(app, settings, auth, client, pid, root)
    other = upload(client, auth, root, "other.png", png(make_clean(300, 400)))
    target_rect = rect_of_pixels(617, 652, 919, 828, 1080, 1440)
    body = preview_body(target_version=trial_id, reference=asset["id"], target=target_rect,
                        source=target_rect, align="auto")
    preview = post_preview(client, auth, root, body)
    assert preview.status_code == 200, preview.text
    data = preview.json()
    # Reference crop geometry [172,59,916,1409] maps trial [617,652,919,828] back to visual original [330,696,761,947].
    assert data["alignment"]["mode"] == "trial" and data["alignment"]["applied"] is True
    assert (data["alignment"]["dx"], data["alignment"]["dy"]) == (0, 0)
    assert data["target_pixels"] == [617, 652, 919, 828], data["target_pixels"]
    assert data["source_pixels"] == [330, 696, 761, 947], data["source_pixels"]
    assert any("试拍几何" in note for note in data["notes"])
    preview_img = open_png(client.get(data["preview_url"], headers=auth).content).convert("RGB")
    # Repair replaced the red damaged block with the clean blue/ivory brand region from the real original.
    assert preview_img.getpixel((630, 665))[2] > 120 and preview_img.getpixel((630, 665))[0] < 110
    assert preview_img.getpixel((768, 745)) == (240, 238, 230), preview_img.getpixel((768, 745))
    assert preview_img.getpixel((617, 652)) != (240, 30, 30)
    # Outside the target box remains byte-identical to the trial image.
    trial_raw = (settings.projects_dir / pid / "outputs" / f"trial-{trial_id}.png").read_bytes()
    trial_img = open_png(trial_raw).convert("RGB")
    for y in range(1440):
        if 652 <= y < 828:
            continue
        for x in range(1080):
            assert preview_img.getpixel((x, y)) == trial_img.getpixel((x, y)), (x, y)
    applied = post_apply(client, auth, root, data, "a" * 32)
    assert applied.status_code == 201, applied.text
    result = applied.json()
    assert result["parent_version_id"] == trial_id and result["target_version_id"] == trial_id
    version = client.get(f"{root}/versions/{result['version_id']}", headers=auth).json()
    assert version["meta"]["repair"]["trial_geometry"]["crop"] == [172, 59]
    assert version["meta"]["repair"]["source_pixels"] == [330, 696, 761, 947]
    assert open_png(client.get(result["file_url"], headers=auth).content).tobytes() == preview_img.tobytes()
    # Repair parent chain still uses the trial geometry for a second repair on the new version.
    second_box = rect_of_pixels(640, 680, 760, 760, 1080, 1440)
    chained = post_preview(client, auth, root, preview_body(
        target_version=result["version_id"], reference=asset["id"],
        target=second_box, source=second_box, align="auto")).json()
    assert chained["alignment"]["mode"] == "trial" and chained["alignment"]["applied"] is True
    assert chained["target_pixels"] == [640, 680, 760, 760]
    assert chained["source_pixels"][0] < 400 and chained["source_pixels"][2] > 500
    # Switching to another reference asset invalidates the trial geometry and does not blindly shift.
    switched = post_preview(client, auth, root, preview_body(
        target_version=trial_id, reference=other["id"], target=target_rect,
        source=target_rect, align="auto")).json()
    assert switched["alignment"]["mode"] == "unmapped" and switched["alignment"]["applied"] is False
    assert switched["target_pixels"] == [617, 652, 919, 828]
    expected_other = list(repair_service._pixel_box(
        repair_service.RepairRect.model_validate(target_rect), 300, 400, role="来源"))
    assert switched["source_pixels"] == expected_other
    assert any("不是这张试拍的原始商品图" in note for note in switched["notes"])
    assert any("手动框选" in note for note in switched["notes"])
    # A trial version without geometry metadata asks for manual selection instead of pretending to align.
    relpath2 = "outputs/trial-missing-geometry.png"
    (settings.projects_dir / pid / "outputs" / "trial-missing-geometry.png").write_bytes(trial_raw)
    from app.services.projects import create_version_row
    with app.state.db.session() as session:
        created = create_version_row(
            session, project_id=pid, parent_version_id=None, kind="trial", relpath=relpath2,
            width=1080, height=1440, meta={"adapter": "local_studio", "source_asset_id": asset["id"]},
        )
        missing_id = created.id
    missing = post_preview(client, auth, root, preview_body(
        target_version=missing_id, reference=asset["id"], target=target_rect,
        source=target_rect, align="auto")).json()
    assert missing["alignment"]["mode"] == "unmapped"
    assert missing["source_pixels"] == list(repair_service._pixel_box(
        repair_service.RepairRect.model_validate(target_rect), 1086, 1448, role="来源"))
    assert any("手动框选" in note for note in missing["notes"])


def test_preview_file_integrity_target_asset_hash_and_orphan_cleanup(client, auth, app, settings):
    pid = new_project(client, auth, "预览完整性")
    root = f"/api/v1/projects/{pid}"
    clean = make_clean(120, 100)
    corrupted = clean.copy()
    ImageDraw.Draw(corrupted).rectangle((30, 20, 60, 50), fill=(0, 0, 0))
    ref = upload(client, auth, root, "ref.png", png(clean))
    target = upload(client, auth, root, "target.png", png(corrupted))
    rect = rect_of_pixels(30, 20, 60, 50, 120, 100)
    body = preview_body(target_asset=target["id"], reference=ref["id"], target=rect, source=rect)
    # Target asset tampering is detected at preview creation, just like the reference hash.
    target_path = settings.projects_dir / pid / "originals" / (target["id"] + ".png")
    original_target = target_path.read_bytes()
    target_path.chmod(0o644)
    target_path.write_bytes(png(make_clean(121, 100)))
    tampered_preview = post_preview(client, auth, root, body)
    assert tampered_preview.status_code == 409
    assert tampered_preview.json()["error"]["code"] == "TARGET_CHANGED"
    assert list((settings.projects_dir / pid / "repairs" / "previews").glob("*.png")) == []
    target_path.write_bytes(original_target)
    preview = post_preview(client, auth, root, body).json()
    preview_file = settings.projects_dir / pid / "repairs" / "previews" / f"{preview['preview_id']}.png"
    # Tampering the preview file is rejected and cleaned on file retrieval.
    preview_file.write_bytes(b"corrupted preview bytes")
    bad = client.get(preview["preview_url"], headers=auth)
    assert bad.status_code == 409 and bad.json()["error"]["code"] == "PREVIEW_INVALID"
    assert not preview_file.exists()
    with app.state.db.session() as session:
        assert session.get(RepairPreview, preview["preview_id"]) is None
    assert client.get(f"{root}/repairs/previews/{preview['preview_id']}", headers=auth).status_code == 404
    # Orphan files left by an interrupted delete are removed when cancel is called again.
    fresh = post_preview(client, auth, root, body).json()
    fresh_file = settings.projects_dir / pid / "repairs" / "previews" / f"{fresh['preview_id']}.png"
    assert fresh_file.exists()
    assert client.delete(f"{root}/repairs/previews/{fresh['preview_id']}", headers=auth).json() == {"removed": True}
    # Simulate a crash between DB deletion and file unlink.
    fresh_file.write_bytes(b"orphan")
    assert client.delete(f"{root}/repairs/previews/{fresh['preview_id']}", headers=auth).json() == {"removed": False}
    assert not fresh_file.exists()


def test_apply_checks_canvas_revision_in_transaction_and_keeps_other_window_change(client, auth, settings):
    pid = new_project(client, auth, "双窗口画布冲突")
    root = f"/api/v1/projects/{pid}"
    clean = make_clean(120, 100)
    corrupted = clean.copy()
    ImageDraw.Draw(corrupted).rectangle((30, 20, 60, 50), fill=(0, 0, 0))
    ref = upload(client, auth, root, "ref.png", png(clean))
    target = upload(client, auth, root, "target.png", png(corrupted))
    rect = rect_of_pixels(30, 20, 60, 50, 120, 100)
    first_canvas = client.put(
        root + "/canvas", headers=auth,
        json={"base_revision": 0, "state": {"studio": {"prompt": "窗口 A"}}},
    )
    assert first_canvas.status_code == 200 and first_canvas.json()["revision"] == 1
    preview = post_preview(client, auth, root, preview_body(
        target_asset=target["id"], reference=ref["id"], target=rect, source=rect)).json()
    # Another window saves the same project canvas; revision moves from 1 to 2.
    second_canvas = client.put(
        root + "/canvas", headers=auth,
        json={"base_revision": 1, "state": {"studio": {"prompt": "窗口 B 的改动"}}},
    )
    assert second_canvas.status_code == 200 and second_canvas.json()["revision"] == 2
    stale = client.post(
        root + "/repairs", headers=auth,
        json={"preview_id": preview["preview_id"], "request_id": "c" * 32,
              "params_hash": preview["params_hash"], "canvas_revision": 1},
    )
    assert stale.status_code == 409
    assert stale.json()["error"]["code"] == "REVISION_CONFLICT"
    message = stale.json()["error"]["message"]
    assert "画布" in message and "冲突" in message and "重新打开" in message
    # No half-generated version, record, current pointer or output file; canvas keeps B's change.
    assert client.get(f"{root}/versions", headers=auth).json()["items"] == []
    assert client.get(f"{root}/repairs", headers=auth).json()["items"] == []
    assert client.get(root, headers=auth).json()["current_version_id"] is None
    assert list((settings.projects_dir / pid / "outputs").glob("repair-*.png")) == []
    assert client.get(root + "/canvas", headers=auth).json()["revision"] == 2
    assert client.get(root + "/canvas", headers=auth).json()["state"]["studio"]["prompt"] == "窗口 B 的改动"
    # The preview is still present so an informed retry can use the latest revision explicitly.
    assert client.get(f"{root}/repairs/previews/{preview['preview_id']}", headers=auth).status_code == 200
    fresh = client.post(
        root + "/repairs", headers=auth,
        json={"preview_id": preview["preview_id"], "request_id": "c" * 32,
              "params_hash": preview["params_hash"], "canvas_revision": 2},
    )
    assert fresh.status_code == 201, fresh.text
    assert client.get(root + "/canvas", headers=auth).json()["state"]["studio"]["prompt"] == "窗口 B 的改动"
    # Idempotent replay still returns the original result even if the supplied revision is now old.
    replay = client.post(
        root + "/repairs", headers=auth,
        json={"preview_id": preview["preview_id"], "request_id": "c" * 32,
              "params_hash": preview["params_hash"], "canvas_revision": 1},
    )
    assert replay.status_code == 201 and replay.json()["idempotent"] is True
    assert replay.json()["version_id"] == fresh.json()["version_id"]


def _issue_sparse(width: int) -> Image.Image:
    img = Image.new("RGB", (144, 144), (244, 245, 254))
    draw = ImageDraw.Draw(img)
    for i in range(5):
        x0 = 39 + 9 * i
        x1 = 39 + 9 * i + width
        y0 = 45
        y1 = 57 + 5 * i
        draw.rectangle((x0, y0, x1 - 1, y1 - 1), fill=(7, 32 + i * 8, 68))
    return img


def test_auto_alignment_13_independent_samples_and_lune_label(client, auth):
    import random

    box = (36, 36, 84, 84)
    offsets = [(0, 0), (3, 2), (-4, 3), (2, -5)]
    for width in (2, 5):
        clean = _issue_sparse(width)
        for dx, dy in offsets:
            ref = Image.new("RGB", (144, 144), (244, 245, 254))
            ref.paste(clean, (dx, dy))
            _out, alignment, _note = repair_service._auto_align(clean, box, ref, box)
            if (dx, dy) == (0, 0):
                assert alignment["applied"] is False and alignment["dx"] == 0 and alignment["dy"] == 0
            else:
                assert alignment["applied"] is True, (width, dx, dy, alignment)
                assert (alignment["dx"], alignment["dy"]) == (dx, dy), (width, dx, dy, alignment)
    rng = random.Random(20261227)
    dense = Image.new("RGB", (144, 144))
    dense.putdata([(rng.randrange(256), rng.randrange(256), rng.randrange(256)) for _ in range(144 * 144)])
    for dx, dy in offsets:
        ref = Image.new("RGB", (144, 144), (244, 245, 254))
        ref.paste(dense, (dx, dy))
        _out, alignment, _note = repair_service._auto_align(dense, box, ref, box)
        if (dx, dy) == (0, 0):
            assert alignment["applied"] is False and alignment["dx"] == 0 and alignment["dy"] == 0
        else:
            assert alignment["applied"] is True, (dx, dy, alignment)
            assert (alignment["dx"], alignment["dy"]) == (dx, dy), (dx, dy, alignment)
    # Same-position LUNE/LUNF label sample: no explicit evidence, keep position.
    ref_img = Image.new("RGB", (144, 144))
    for y in range(144):
        color = (120 + y // 4, 95 + y // 8, 87 + y // 10)
        for x in range(144):
            ref_img.putpixel((x, y), color)
    try:
        font = ImageFont.load_default(size=16)
    except TypeError:
        font = ImageFont.load_default()
    ImageDraw.Draw(ref_img).text((42, 50), "LUNE", fill=(36, 35, 34), font=font)
    target_img = ref_img.copy()
    ImageDraw.Draw(target_img).rectangle((44, 49, 79, 72), fill=(227, 196, 166))
    ImageDraw.Draw(target_img).text((42, 50), "LUNF", fill=(97, 55, 32), font=font)
    for region in [(36, 36, 84, 84), (30, 30, 100, 100), (44, 49, 79, 72)]:
        _out, alignment, note = repair_service._auto_align(target_img, region, ref_img, region)
        assert alignment["applied"] is False and alignment["dx"] == 0 and alignment["dy"] == 0, (region, alignment, note)
        assert "同位置" not in note or note.count("同位置") == 1


def test_source_mapping_endpoint_for_trial_repair_chain_and_alternate_reference(client, auth, app, settings):
    pid = new_project(client, auth, "来源映射查询")
    root = f"/api/v1/projects/{pid}"
    asset, trial_id = _make_trial_fixture(app, settings, auth, client, pid, root)
    other = upload(client, auth, root, "other-ref.png", png(make_clean(300, 400)))
    trial_map = client.get(f"{root}/repairs/source-mapping/{trial_id}", headers=auth)
    assert trial_map.status_code == 200, trial_map.text
    info = trial_map.json()
    assert info["kind"] == "trial"
    assert info["trial_source_asset_id"] == asset["id"]
    assert info["trial_geometry"]["crop"] == [172, 59]
    assert info["repairs"] == []
    # First repair against the trial original.
    target_rect = rect_of_pixels(617, 652, 919, 828, 1080, 1440)
    preview = post_preview(client, auth, root, preview_body(
        target_version=trial_id, reference=asset["id"], target=target_rect,
        source=target_rect, align="auto")).json()
    first = post_apply(client, auth, root, preview, "d" * 32).json()
    map1 = client.get(f"{root}/repairs/source-mapping/{first['version_id']}", headers=auth).json()
    assert map1["kind"] == "repair"
    assert map1["trial_geometry"]["crop"] == [172, 59]
    assert len(map1["repairs"]) == 1
    assert map1["repairs"][0]["reference_asset_id"] == asset["id"]
    assert map1["repairs"][0]["source_pixels"] == [330, 696, 761, 947]
    assert map1["repairs"][0]["trial_geometry"]["crop"] == [172, 59]
    # Second repair on the repaired version with a different manual reference asset.
    second_rect = rect_of_pixels(640, 680, 760, 760, 1080, 1440)
    other_target = rect_of_pixels(30, 30, 90, 80, 1080, 1440)
    preview2 = post_preview(client, auth, root, preview_body(
        target_version=first["version_id"], reference=other["id"],
        target=other_target, source=rect_of_pixels(10, 20, 120, 100, 300, 400), align="manual")).json()
    second = post_apply(client, auth, root, preview2, "e" * 32).json()
    map2 = client.get(f"{root}/repairs/source-mapping/{second['version_id']}", headers=auth).json()
    assert map2["kind"] == "repair"
    assert [row["reference_asset_id"] for row in map2["repairs"]] == [other["id"], asset["id"]]
    assert map2["trial_geometry"]["crop"] == [172, 59]
    assert client.get(f"{root}/repairs/source-mapping/{'f' * 32}", headers=auth).status_code == 404
    assert client.get(f"{root}/repairs/source-mapping/{trial_id}").status_code == 401


def _png_with(raw_img: Image.Image, **kwargs) -> bytes:
    buf = io.BytesIO()
    raw_img.save(buf, format="PNG", **kwargs)
    return buf.getvalue()


def _trns_variants(exif_orientation: int | None = None) -> dict[str, tuple[bytes, tuple[int, int, int, int]]]:
    exif = Image.Exif()
    if exif_orientation is not None:
        exif[0x0112] = exif_orientation
    common = {"exif": exif} if exif_orientation is not None else {}
    variants: dict[str, tuple[bytes, tuple[int, int, int, int]]] = {}
    p = Image.new("P", (80, 100))
    p.putpalette([3, 65, 132, 10, 200, 30] + [0] * 762)
    p.paste(0, (0, 0, 80, 100))
    p.paste(1, (0, 0, 40, 50))
    variants["P"] = (_png_with(p, transparency=0, **common), (3, 65, 132, 0))
    rgb = Image.new("RGB", (80, 100), (3, 65, 132))
    rgb.paste((10, 200, 30), (0, 0, 40, 50))
    variants["RGB"] = (_png_with(rgb, transparency=(3, 65, 132), **common), (3, 65, 132, 0))
    gray = Image.new("L", (80, 100), 80)
    gray.paste(200, (0, 0, 40, 50))
    variants["L"] = (_png_with(gray, transparency=80, **common), (80, 80, 80, 0))
    la = Image.new("LA", (80, 100), (80, 0))
    la.paste((200, 255), (0, 0, 40, 50))
    variants["LA"] = (_png_with(la, **common), (80, 80, 80, 0))
    rgba = Image.new("RGBA", (80, 100), (3, 65, 132, 0))
    rgba.paste((10, 200, 30, 255), (0, 0, 40, 50))
    variants["RGBA"] = (_png_with(rgba, **common), (3, 65, 132, 0))
    return variants


def test_trns_png_transparency_survives_as_target_and_source_including_exif(client, auth):
    for orientation in (None, 6):
        for name, (raw, transparent_pixel) in _trns_variants(orientation).items():
            pid = new_project(client, auth, f"透明PNG-{name}-{orientation}")
            root = f"/api/v1/projects/{pid}"
            target = upload(client, auth, root, f"{name}.png", raw)
            original_target_bytes = client.get(target["preview_url"], headers=auth).content
            assert original_target_bytes == raw
            if orientation is None:
                target_box = rect_of_pixels(0, 0, 30, 30, 80, 100)
                ref_img = Image.new("RGB", (80, 100), (200, 10, 20))
                ref_raw = png(ref_img)
                expected_bg = transparent_pixel
                bg_xy = (60, 65)
                box_xy = (10, 10)
            else:
                # EXIF orientation 6 rotates 80x100 to visual 100x80; opaque top-left moves right-top.
                target_box = rect_of_pixels(75, 10, 95, 30, 100, 80)
                ref_img = Image.new("RGB", (100, 80), (200, 10, 20))
                ref_raw = png(ref_img)
                expected_bg = transparent_pixel
                bg_xy = (10, 60)
                box_xy = (85, 20)
            ref = upload(client, auth, root, "ref.png", ref_raw)
            # Target role: fix opaque box; transparent background pixel outside box must stay alpha 0.
            preview = post_preview(client, auth, root, preview_body(
                target_asset=target["id"], reference=ref["id"], target=target_box, source=target_box))
            assert preview.status_code == 200, (name, orientation, preview.text)
            out = open_png(client.get(preview.json()["preview_url"], headers=auth).content)
            assert out.mode == "RGBA", name
            assert out.getpixel(bg_xy)[3] == 0, (name, orientation, out.getpixel(bg_xy))
            assert out.getpixel(bg_xy) == expected_bg, (name, orientation, out.getpixel(bg_xy))
            assert out.getpixel(box_xy) == (200, 10, 20, 255), (name, orientation, out.getpixel(box_xy))
            # Original asset bytes are never rewritten.
            assert client.get(target["preview_url"], headers=auth).content == raw

            # Source role: transparent source pixels at bottom-right must not cover the target base.
            base_size = (80, 100) if orientation is None else (100, 80)
            base = Image.new("RGBA", base_size, (210, 220, 230, 255))
            base_asset = upload(client, auth, root, "base.png", png(base))
            source_box = (
                rect_of_pixels(40, 50, 80, 100, 80, 100)
                if orientation is None
                else rect_of_pixels(0, 40, 40, 80, 100, 80)
            )
            preview2 = post_preview(client, auth, root, preview_body(
                target_asset=base_asset["id"], reference=target["id"], target=source_box, source=source_box))
            assert preview2.status_code == 200, (name, orientation, preview2.text)
            out2 = open_png(client.get(preview2.json()["preview_url"], headers=auth).content)
            assert out2.getpixel(bg_xy) == (210, 220, 230, 255), (name, orientation, out2.getpixel(bg_xy))


def test_low_alpha_uniform_resize_is_exact_and_large_transparent_composite_is_fast(client, auth):
    import time

    for alpha in (1, 4, 128, 255):
        pid = new_project(client, auth, f"低透明缩放-{alpha}")
        root = f"/api/v1/projects/{pid}"
        ref_img = Image.new("RGBA", (358, 421), (235, 192, 99, alpha))
        target_img = Image.new("RGBA", (120, 96), (0, 0, 0, 0))
        ref = upload(client, auth, root, "ref.png", png(ref_img))
        target = upload(client, auth, root, "target.png", png(target_img))
        res = post_preview(client, auth, root, preview_body(
            target_asset=target["id"], reference=ref["id"],
            target=rect_of_pixels(0, 0, 60, 48, 120, 96),
            source=rect_of_pixels(0, 0, 179, 211, 358, 421)))
        assert res.status_code == 200, res.text
        out = open_png(client.get(res.json()["preview_url"], headers=auth).content).convert("RGBA")
        # Uniform low-alpha source must keep its colour (no black fringe) after LANCZOS downscale.
        for xy in ((0, 0), (30, 24), (59, 47)):
            assert out.getpixel(xy) == (235, 192, 99, alpha), (alpha, xy, out.getpixel(xy))
        assert out.getpixel((110, 80)) == (0, 0, 0, 0)

    # 2K x 2K mostly-transparent composite uses Pillow's C-level alpha_composite rather than Python loops.
    target = Image.new("RGBA", (2048, 2048), (0, 0, 0, 0))
    ImageDraw.Draw(target).rectangle((0, 0, 1023, 2047), fill=(30, 60, 90, 100))
    ref = Image.new("RGBA", (2048, 2048), (235, 192, 99, 128))
    started = time.perf_counter()
    out = repair_service._compose(
        target, ref, (0, 0, 2048, 2048), (0, 0, 2048, 2048), 0
    )
    elapsed = time.perf_counter() - started
    assert elapsed < 2.0, f"2K transparent composition too slow: {elapsed:.3f}s"
    assert out.getpixel((1500, 1500)) == (235, 192, 99, 128)
    mixed = out.getpixel((500, 500))
    assert mixed[3] == 178 and 100 < mixed[0] < 220, mixed


def test_palette_trns_table_alpha_levels_preserved(client, auth):
    p = Image.new("P", (24, 10))
    p.putpalette([200, 0, 0, 0, 200, 0, 0, 0, 200] + [0] * 759)
    p.paste(0, (0, 0, 8, 10))
    p.paste(1, (8, 0, 16, 10))
    p.paste(2, (16, 0, 24, 10))
    raw = _png_with(p, transparency=bytes([0, 128, 255]))
    pid = new_project(client, auth, "调色板透明表")
    root = f"/api/v1/projects/{pid}"
    source = upload(client, auth, root, "palette.png", raw)
    target_img = Image.new("RGBA", (24, 10), (210, 220, 230, 255))
    target = upload(client, auth, root, "target.png", png(target_img))
    rect = rect_of_pixels(0, 0, 24, 10, 24, 10)
    res = post_preview(client, auth, root, preview_body(
        target_asset=target["id"], reference=source["id"], target=rect, source=rect))
    assert res.status_code == 200, res.text
    out = open_png(client.get(res.json()["preview_url"], headers=auth).content).convert("RGBA")
    # alpha 0 leaves base unchanged; alpha 128 blends; alpha 255 replaces.
    assert out.getpixel((4, 5)) == (210, 220, 230, 255)
    mid = out.getpixel((12, 5))
    assert mid[3] == 255 and 90 < mid[0] < 120 and 200 < mid[1] < 220
    assert out.getpixel((20, 5)) == (0, 0, 200, 255)
    # Target role preserves palette alpha outside the fixed region.
    target2_source = Image.new("RGB", (24, 10), (10, 20, 30))
    ref2 = upload(client, auth, root, "ref2.png", png(target2_source))
    fix = rect_of_pixels(0, 0, 8, 10, 24, 10)
    res2 = post_preview(client, auth, root, preview_body(
        target_asset=source["id"], reference=ref2["id"], target=fix, source=fix))
    assert res2.status_code == 200, res2.text
    out2 = open_png(client.get(res2.json()["preview_url"], headers=auth).content).convert("RGBA")
    assert out2.getpixel((4, 5)) == (10, 20, 30, 255)
    assert out2.getpixel((12, 5))[3] == 128
    assert out2.getpixel((20, 5)) == (0, 0, 200, 255)

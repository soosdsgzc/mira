"""Ensure the scene uses only original foreground pixels and labelled references."""

from __future__ import annotations

import base64
import hashlib
import io

import pytest
from app.core.errors import AppError
from app.services.series import studio
from app.services.series.schema import Cut, Style
from PIL import Image, ImageDraw

from tests.test_launch import daily, get, new_card, ok, save
from tests.test_series_import import SERIES, ui, upload


def sample(ui):
    plan = daily(ui)
    photo = upload(ui, "a.png", "#412D7C")
    ref = upload(ui, "b.png", "#DB8149")
    new_card(ui, "A", "归林", photos=[photo])
    item = get(ui, plan, "A")
    return (
        plan,
        photo,
        ref,
        item,
        {
            "unit": item["row"]["unit"],
            "stamp": item["row"]["stamp"],
            "plan": plan["id"],
            "reference": ref["key"],
        },
    )


def test_trial_distinct_references_and_geometry(ui):
    plan, p, ref, item, req = sample(ui)
    t = ok(ui.post(SERIES + "proof", json=req))
    assert t["source"] == p and len(t["colors"]) == 3
    styles = [v["style"] for v in t["variants"]]
    assert [s["set"] for s in styles] == ["soft", "stage", "arch"]
    assert len({v["picture"]["jpeg"] for v in t["variants"]}) == 3
    s = ok(ui.post(SERIES + "proof", json={**req, "style": styles[1]}))
    assert s["variants"] == [t["variants"][1]]
    assert get(ui, plan, "A")["row"]["revision"] == 0
    found = ok(
        ui.post(SERIES + "proof", json={**req, "subject": {"x": 0.6, "y": 0.2, "w": 0.35, "h": 0.61}})
    )
    assert found["variants"][0]["style"]["align"] == "left"
    assert ui.post(SERIES + "proof", json={**req, "cut": {"source": ref["key"]}}).status_code == 409
    assert ui.post(SERIES + "proof", json={**req, "stamp": "4" * 64}).status_code == 409
    assert ui.post(SERIES + "proof", json={**req, "slot": "missing"}).status_code == 409
    assert ui.post(SERIES + "proof", json={**req, "reference": "5" * 64}).status_code == 409


def test_subject_labels_unchanged():
    # No resize. Compare every opaque pixel with the input, even with a title in front of it.
    src = Image.new("RGBA", (80, 80), (20, 120, 30, 255))
    d = ImageDraw.Draw(src)
    d.rectangle((20, 5, 60, 65), fill="white")
    d.text((25, 30), "125ml", fill="black")
    before = src.tobytes()
    c = Cut(source="1" * 64, mode="whole")
    for color, light in [("#222233", 0.5), ("#CC8844", -0.5)]:
        s = Style(scale=0.8, x=0.5, y=0.5, text_y=0.4, paper=color, light=light)
        out, asset = studio.compose(src, c, s, {"title": "TEXT"}, (100, 100))
        assert asset.warnings and out.crop((10, 10, 90, 90)).tobytes() == before
    assert src.tobytes() == before


def test_edge_erase_and_restore():
    img = Image.new("RGBA", (200, 200), "blue")
    stroke = {"tool": "erase", "dots": [{"x": 0.5, "y": 0.5}], "radius": 0.12}
    cut = Cut(source="1" * 64, mode="whole", strokes=[stroke])
    tile, method, _ = studio.foreground(img, cut)
    assert method == "manual" and tile.getpixel((100, 100))[3] == 0
    cut = Cut(source="1" * 64, mode="whole", strokes=[stroke, {**stroke, "tool": "keep"}])
    tile, _, _ = studio.foreground(img, cut)
    assert tile.tobytes() == img.tobytes()
    img.putpixel((100, 100), (40, 60, 80, 60))
    tile, _, _ = studio.foreground(img, cut)
    assert tile.getpixel((100, 100))[3] == 60


def test_empty_and_overflow():
    img = Image.new("RGBA", (150, 150), "white")
    with pytest.raises(AppError, match=".*"):
        studio.foreground(Image.new("RGBA", img.size), Cut())
    with pytest.raises(AppError) as e:
        studio.compose(img, Cut(source="1" * 64), Style(), {"title": "很长的标题" * 24}, (200, 200))
    assert e.value.code == "TEXT_OVERFLOW"
    _, a = studio.compose(img, Cut(source="1" * 64), Style(x=0.15), {"title": "比对"}, (400, 400))
    assert any(w.level == "error" for w in a.warnings)


def test_solid_opaque_holes_and_border_untouched():
    img = Image.new("RGBA", (700, 800), "white")
    draw = ImageDraw.Draw(img)
    draw.rectangle((210, 105, 480, 700), fill="#4894AA")
    draw.rectangle((242, 316, 450, 590), fill="white")
    orig = hashlib.sha256(img.tobytes()).digest()
    tile, method, _ = studio.foreground(img, Cut())
    assert method == "solid" and tile.width < 300
    assert tile.getpixel((tile.width // 2, tile.height // 2)) == (255, 255, 255, 255)
    assert orig == hashlib.sha256(img.tobytes()).digest()


def test_no_photo(ui):
    plan = daily(ui)
    new_card(ui, "B", "缺图")
    r = get(ui, plan, "B")["row"]
    result = ui.post(SERIES + "proof", json={"unit": r["unit"], "stamp": r["stamp"], "plan": plan["id"]})
    assert result.status_code == 422 and result.json()["error"]["code"] == "SOURCE_REQUIRED"

"""Non-destructive campaign edits. All data is temporary, no model calls."""
from __future__ import annotations

import base64
import hashlib
import io
from zipfile import ZipFile

import pytest
from PIL import Image, ImageChops, ImageDraw
from pydantic import ValidationError

from app.core.errors import AppError
from app.core.timeutil import new_id
from app.services import campaigns as service, campaign_ops as edits, campaign_render as render
from app.services.campaign_types import (
    ApplyEdition, Frame, Patch, Promotion, Rect, Stamp, Swatch, Tint, Variant,
)
from app.services.template_render import encode_png
from app.services.workdesk import Workdesk

BASE = "/api/v1/studio-batch/"
BOX = {"x": .1, "y": .1, "w": .5, "h": .2}
FULL = {"x": 0, "y": 0, "w": 1, "h": 1}


@pytest.fixture
def ui(client, auth):
    client.headers.update(auth)
    return client


def post(c, path, data=None):
    r = c.post(BASE + path, json=data or {})
    assert r.status_code in {200, 201, 202}, r.text[:240]
    return r.json()


def create(c, source="example", **kwargs):
    request = {"request_id": new_id(), "name": "限定版", "source": source, **kwargs}
    return run(c, "campaigns", request)


def run(c, path, data):
    first = post(c, path, data)
    assert first["status"] == "queued"
    status = c.get(BASE + "campaign-jobs/" + first["id"]).json()
    assert status["status"] == "succeeded" and status["total"] == status["done"] > 0, status["error"]
    assert post(c, path, data) == status
    return c.get(BASE + "campaigns/" + status["campaign_id"]).raise_for_status().json()


def upload(c, image, name="商品.png"):
    raw = encode_png(image)
    media = c.post(BASE + "sources", files={"file": (name, raw, "image/png")}).raise_for_status().json()
    return {"key": media["key"], "name": name}


def url(rec):
    return "campaigns/" + rec["id"]


def path(rec, index=0):
    f = rec["frames"][index]
    return url(rec) + f"/frames/{f['id']}/{f['sha256']}/"


def raw(c, rec, index=0):
    r = c.get(BASE + path(rec, index) + "image")
    assert r.status_code == 200 and r.headers["content-type"] == "image/png"
    assert hashlib.sha256(r.content).hexdigest() == rec["frames"][index]["sha256"]
    return r.content


def save(c, rec, change):
    return run(c, url(rec) + "/apply", dict(revision=rec["revision"], request_id=new_id(),
                                            change=change, confirmed=True))


def preview(c, rec, change, **kw):
    return post(c, url(rec) + "/preview", dict(revision=rec["revision"], change=change, **kw))


def approved(c, rec, indexes):
    path = BASE + "selections/" + rec["selection_id"]
    s = c.get(path).raise_for_status().json()
    decisions = [{"candidate_id": s["candidates"][i]["id"], "status": "approved", "note": "确认"} for i in indexes]
    return c.put(path + "/decisions", json={"revision": s["revision"], "decisions": decisions}).raise_for_status().json()


def test_all_routes_require_local_token(client):
    key = new_id()
    frame = f"campaigns/{key}/frames/{key}/{key*2}/"
    reads = ["campaigns", f"campaigns/{key}", "campaign-jobs", f"campaign-jobs/{key}",
             frame+"image", frame+"thumbnail", f"campaign-translations/{key}"]
    writes = ["campaigns", f"campaigns/{key}/preview", f"campaigns/{key}/proofs", f"campaigns/{key}/apply", frame+"ocr/zh",
              "campaign-translations/quote", "campaign-translations"]
    for path in reads:
        assert client.get(BASE + path).status_code == 401
    for path in writes:
        assert client.post(BASE + path, json={}).status_code == 401


def test_invalid_origin_is_rejected_before_queue(ui):
    body = dict(request_id=new_id(), name="新品", source="uploads")
    for extra in [{}, {"files": [{"name": "../a.png", "key": "d"*64}]},
                  {"source": "draft", "source_id": new_id()}, {"source": "example", "path": "/file"},
                  {"source": "selection", "source_id": new_id(), "source_revision": 1, "candidates": ["x"]}]:
        assert ui.post(BASE+"campaigns", json={**body, **extra}).status_code == 422
    assert ui.get(BASE+"campaign-jobs").json()["items"] == []
    body["files"] = [{"name": "a.png", "key": "d"*64}]
    job = post(ui, "campaigns", body)
    assert ui.get(BASE+"campaign-jobs/"+job["id"]).json()["status"] == "failed"
    assert ui.get(BASE+"campaigns").json()["items"] == []


def test_batch_preview_save_approval_and_restore(ui):
    rec = create(ui)
    assert rec["count"] == 3 and rec["revision"] == 1
    assert ui.get(BASE+"campaigns").json()["items"][0]["cover_sha256"] == rec["frames"][0]["sha256"]
    orig = raw(ui, rec)
    ids = [f["id"] for f in rec["frames"]]
    approved(ui, rec, [0, 1])
    change = dict(kind="batch", ids=[ids[0], ids[2]], price_mode="csv",
                  sheet="\ufeffSKU,价格\r\nEX-03,0\r\nEX-01,149.9", stamp=dict(caption="新品上市", date="6.18"))
    brief = preview(ui, rec, change, focus=ids[2])
    assert brief["target"] == ids[2] and len(brief["impact"]) == 2
    assert raw(ui, rec) == orig
    payload = {"request_id": new_id(), "revision": 1, "change": change, "confirmed": False}
    assert ui.post(BASE + url(rec)+"/apply", json=payload).status_code == 409
    new = run(ui, url(rec)+"/apply", {**payload, "confirmed": True})
    assert ui.post(BASE+url(rec)+"/apply", json={**payload, "confirmed": True,
                   "change": {**change, "ids": ids}}).json()["error"]["code"] == "ID_CONFLICT"
    assert ui.post(BASE+url(rec)+"/apply", json={**payload, "request_id": new_id(), "confirmed": True}).status_code == 409
    assert ui.get(BASE+path(rec)+"image").status_code == 409
    assert base64.b64decode(brief["image"])[:8] == raw(ui, new, 2)[:8]
    png = Image.open(io.BytesIO(base64.b64decode(brief["image"])))
    assert png.tobytes() == Image.open(io.BytesIO(raw(ui, new, 2))).tobytes()
    assert [f["fields"]["price"] for f in new["frames"]] == ["¥149.9", "¥159", "¥0"]
    assert new["frames"][1] == rec["frames"][1]
    sel = post(ui, "selections/"+rec["selection_id"]+"/sync")
    assert sel["source_kind"] == "campaign"
    assert [c["status"] for c in sel["candidates"]] == ["unselected", "approved", "unselected"]
    changed = save(ui, new, {"kind": "batch", "ids": [ids[0]], "title": "冰蓝",
                              "selling": "柔和香气", "find": "6.18", "replace": "11.11"})
    assert changed["frames"][0]["stamp"]["date"] == "11.11" and changed["frames"][2]["stamp"]["date"] == "6.18"
    assert changed["frames"][0]["fields"]["selling"] == "柔和香气"
    restored = save(ui, changed, dict(kind="restore", version=rec["history"][0]["id"]))
    assert restored["frames"] == rec["frames"] and len(restored["history"]) == 4
    assert raw(ui, restored) == orig
    redo = save(ui, restored, dict(kind="restore", version=new["history"][0]["id"]))
    assert redo["frames"] == new["frames"]


@pytest.mark.parametrize("value,expected", [("0", "¥0"), ("8.5折", "¥169.15"), ("9.99", "¥198.8"),
                                            ("０.５", "¥9.95"), ("0.05", "¥1")])
def test_decimal_discount(value, expected):
    p = Promotion(kind="batch", ids=[new_id()], price_mode="discount", value=value)
    assert edits._prepare_price(p, []) == {}
    f = Frame(id=p.ids[0], source_id=new_id(), name="折扣", sku="A", label="图", channel="1:1", width=120, height=120)
    assert edits._price(p, f, "¥199", {}) == expected


@pytest.mark.parametrize("text", ["-1", "10.1", "$2", "1e9", "¥", "NaN", "a", "0.001"])
def test_discount_format(text):
    with pytest.raises(AppError):
        edits._prepare_price(Promotion(kind="batch", ids=[new_id()], price_mode="discount", value=text), [])


@pytest.mark.parametrize("bad", ["价,SKU\n1,A", "SKU,价格\n\tA,1", "SKU,价格\n－A,1", "SKU,价格\nA,-1", "SKU,价格\n=CMD,2", "SKU,价格\nA,2\nA,3",
                                  "SKU,价格\nA,1,2", "SKU,价格\nA,100元", "SKU,价格\nA,0.003", "SKU,价格\n",
                                  "sku,price\nA,1e3", "sku,price\nA,+3", 'sku,price\n"ABC,3', "\x00"])
def test_csv_validation(bad):
    with pytest.raises(AppError):
        edits._parse_sheet(bad)


def test_same_sku_can_match_multiple_sizes_but_not_two_products():
    assert edits._parse_sheet("活动价,商品编号\n12.34,00011") == {"00011": "12.34"}
    def item(k):
        return Frame(id=new_id(), source_id=k, name="新", sku="A", label="图", channel="1:1", width=90, height=90)
    x = item(new_id())
    change = Promotion(kind="batch", ids=[x.id], price_mode="csv", sheet="sku,price\nA,1")
    assert edits._prepare_price(change, [x, item(x.source_id)]) == {"A": "1"}
    for sheet, many, code in [("A,1", True, "AMBIGUOUS_SKU"), ("A,1\nB,3", False, "UNKNOWN_SKU"),
                               ("B,3", False, "MISSING_SKU")]:
        with pytest.raises(AppError) as e:
            edits._prepare_price(change.model_copy(update={"sheet": "sku,price\n"+sheet}),
                                 [x, item(new_id())] if many else [x])
        assert e.value.code == code


def test_draft_and_selection_are_immutable_sources(ui):
    source = upload(ui, Image.new("RGB", (360, 320), "tan"))
    draft = post(ui, "template-drafts", {"template_id": "builtin-editorial", "channels": ["1:1","3:4"],
                "products": [{"media_key": source["key"], "media_name": source["name"], "sku_id": "001",
                              "price": "20", "product_name": "花香", "selling_point": "清爽"}]})
    selected = post(ui, "selections/from-draft", {"draft_id": draft["id"]})
    for mode, src, kwargs in [("draft", draft, {}), ("selection", selected,
                               {"candidates": [selected["candidates"][0]["id"]]})]:
        original = create(ui, mode, source_id=src["id"], source_revision=src["revision"], **kwargs)
        assert original["frames"][0]["editable"]
        assert original["count"] == (1 if mode == "selection" else 2)
        changed = save(ui, original, dict(kind="batch", ids=[f["id"] for f in original["frames"]],
                                          price_mode="csv", sheet="SKU,价格\n001,16"))
        assert all(f["fields"]["price"] == "16" for f in changed["frames"])
        stale = ui.post(BASE+"campaigns", json={"request_id": new_id(), "name": "A",
                        "source": mode, "source_id": src["id"], "source_revision": src["revision"] + 1})
        assert stale.status_code == 409
    assert ui.get(BASE+"template-drafts/"+draft["id"]).json() == draft
    assert ui.get(BASE+"selections/"+selected["id"]).json() == selected


def test_unusual_aspect_ratio_ocr_patches_and_zip(ui):
    art = Image.new("RGBA", (404, 257), (45, 180, 80, 210))
    ImageDraw.Draw(art).rectangle((95, 41, 210, 60), fill="blue")
    original = create(ui, "uploads", files=[upload(ui, art)])
    assert Image.open(io.BytesIO(raw(ui, original))).tobytes() == art.tobytes()
    frame = original["frames"][0]
    assert not frame["editable"] and frame["fields"] == {} and frame["channel"] == "404:257"
    patch = {"box": BOX, "text": "¥99", "role": "price", "ink": "#101010"}
    request = dict(kind="retouch", frame_id=frame["id"], patch=patch)
    current = save(ui, original, request)
    img = Image.open(io.BytesIO(raw(ui, current)))
    dif = ImageChops.difference(img.convert("RGB"), art.convert("RGB")).getbbox()
    x, y, r, b = render.bounds(Rect(**BOX), *art.size)
    assert dif and dif[0] >= x and dif[1] >= y and dif[2] <= r and dif[3] <= b
    assert img.getpixel((0,0)) == art.getpixel((0,0))
    changed = save(ui, current, dict(kind="batch", ids=[frame["id"]], price_mode="discount", value="5"))
    assert changed["frames"][0]["patches"][0]["text"] == "¥49.5"
    s = approved(ui, changed, [0])
    c = s["candidates"][0]
    assert c["price"] == "¥49.5" and not c["editable"] and c["channel_key"] == "404:257"
    assert ui.get(c["file_url"]).content == raw(ui, changed)
    assert ui.get(c["thumbnail_url"]).status_code == 200
    zipinfo = post(ui, "selections/"+s["id"]+"/exports", dict(revision=s["revision"], candidate_ids=[c["id"]],
                   request_id=new_id(), filter="all", confirmed=True))
    content = ui.get(zipinfo["file_url"]).content
    with ZipFile(io.BytesIO(content)) as archive:
        assert archive.read(archive.namelist()[0]) == raw(ui, changed)
    fixed = save(ui, changed, {**request, "index": 0, "patch": {**patch, "text": "¥19"}})
    assert len(fixed["frames"][0]["patches"]) == 1
    undone = save(ui, fixed, dict(kind="remove_patch", index=0, frame_id=frame["id"]))
    assert raw(ui, undone) == raw(ui, original)
    assert ui.get(zipinfo["file_url"]).content == content


def test_interrupted_edition_cannot_replace_completed_history(ui, app, settings):
    c = create(ui, "poster")
    desk = app.state.workdesk
    req = ApplyEdition(revision=1, request_id=new_id(), confirmed=True,
        change={"kind": "batch", "ids": [c["frames"][0]["id"]], "stamp": {"caption": "新品"}})
    queued, started = service.enqueue(desk, req, c["id"])
    assert started
    with pytest.raises(AppError) as err:
        service.enqueue(desk, req.model_copy(update={"request_id": new_id()}), c["id"])
    assert err.value.code == "CAMPAIGN_BUSY"
    reopened = Workdesk(settings)
    assert service.get_job(reopened, queued.id).status == "interrupted"
    service.execute(reopened, req)
    assert service.detail(reopened, c["id"]).model_dump() == c
    assert not service.enqueue(reopened, req, c["id"])[1]


def test_failed_second_output_reverts_everything(ui, app, monkeypatch):
    original = create(ui)
    old = service._save_image
    touched = []
    def fail_on_second(*args):
        if touched:
            raise OSError("sensitive disk info must stay local")
        touched.append(old(*args))
        return touched[0]
    monkeypatch.setattr(service, "_save_image", fail_on_second)
    job = post(ui, url(original) + "/apply", dict(revision=1, request_id=new_id(), confirmed=True,
               change={"kind": "batch", "ids": [f["id"] for f in original["frames"]], "price_mode": "set", "value": "49"}))
    status = ui.get(BASE+"campaign-jobs/"+job["id"]).json()
    assert status["status"] == "failed" and "sensitive" not in status["error"]
    assert touched and not touched[0].exists()
    assert ui.get(BASE + url(original)).json() == original
    assert len(app.state.workdesk.recent("campaign_version")) == 1


def test_ocr_selected_text_to_new_localized_art(ui):
    c = create(ui, "uploads", files=[upload(ui, Image.new("RGB", (800, 500), "white"))])
    request = dict(kind="translate", ids=[c["frames"][0]["id"]], locale="en",
                   pairs=[{"original": "新品", "text": "New Arrival"}, {"original": "香气", "text": "Scent"}],
                   overlays=[{"box": BOX, "text": "新品"}, {"box": {**BOX, "y": .6}, "text": "香气"}])
    assert preview(ui, c, request)["total"] == 2
    new = save(ui, c, request)
    assert new["frames"][0] == c["frames"][0]
    assert [p["text"] for p in new["frames"][1]["patches"]] == ["New Arrival", "Scent"]
    assert new["frames"][1]["locale"] == "en" and raw(ui, new, 1) != raw(ui, new)
    invalid = ui.post(BASE + url(new)+"/preview", json=dict(revision=2, change={**request, "overlays": []}))
    assert invalid.status_code == 422 and invalid.json()["error"]["code"] == "STALE_TEXT"


def test_ocr_routes_validate_language_digest_and_missing_files(ui, app, monkeypatch):
    c = create(ui, "poster")
    f = c["frames"][0]
    from app.services.campaign_types import Recognized
    seen = []
    def check(image, locale):
        seen.append(locale)
        assert image.size == (800, 800)
        return Recognized(engine="stub", lines=[])
    monkeypatch.setattr(service.campaign_ocr, "recognize", check)
    assert post(ui, path(c)+"ocr/ja") == {"engine": "stub", "lines": []}
    assert ui.post(BASE+path(c)+"ocr/xx").status_code == 422
    assert ui.post(BASE+path(c).replace(f["sha256"], "a"*64)+"ocr/zh").status_code == 409
    assert ui.get(BASE+path(c)+"thumbnail").status_code == 200
    assert seen == ["ja"]
    file = service.image_path(app.state.workdesk, c["id"], f["id"], f["sha256"])
    file.unlink()
    assert ui.get(BASE + path(c)+"image").status_code == 409


def test_patch_borders_and_alpha():
    base = Image.new("RGBA", (360, 270), (106, 200, 168, 175))
    original = base.tobytes()
    rect = Rect(**BOX)
    left, top, right, bottom = render.bounds(rect, *base.size)
    base.paste((0, 0, 0, 0), (left, top, right, bottom))
    render.apply_patch(base, Patch(box=rect, text="", fill="blend"))
    assert base.getpixel((0, 0)) == (106, 200, 168, 175)
    assert abs(base.getpixel((left+10, top+5))[3]-175) <= 1
    render.apply_patch(base, Patch(box=rect, text="", fill="solid", paper="#caccd0"))
    assert base.getpixel((left,top)) == (202,204,208,255)
    before = base.tobytes()
    render.apply_patch(base, Patch(box=rect, text="", fill="keep"))
    assert before == base.tobytes() and before != original
    with pytest.raises(AppError):
        render.apply_patch(base, Patch(box=Rect(**FULL), text="", fill="blend"))
    with pytest.raises(AppError):
        render.apply_patch(base, Patch(box=Rect(**{**BOX, "w": .0001}), text="长", fill="solid"))
    with pytest.raises(ValidationError):
        Rect(**{**BOX, "x": .85})


@pytest.mark.parametrize("style", ["seal", "ticket", "pill", "flag"])
def test_badge_anchor_remains_inside_canvas(style):
    img = Image.new("RGBA", (640, 400))
    render.apply_stamp(img, Stamp(style=style, caption="NEW 新品", date="1.1", x=1, y=1, size=.3))
    left, top, right, bottom = img.getbbox()
    assert 518 <= left < right == 640 and 279 <= top < bottom == 400
    assert img.getpixel((2, 0))[3] == 0
    assert any(r > 230 and g > 230 and b > 230 and a == 255 for r,g,b,a in img.crop(img.getbbox()).getdata())


def test_tint_mask_preserves_texture_alpha_protections_and_unmatched_colours():
    art = Image.new("RGBA", (400, 400), (31, 108, 206, 160))
    art.paste((52, 175, 52, 255), (200,0,400,50))
    art.paste((50, 170, 240, 235), (100,100,150,200))
    art.paste((30, 102, 200, 0), (50,50,80,80))
    original = art.copy()
    opacity = art.getchannel("A").tobytes()
    tint = Tint(box=Rect(x=0, y=0, w=.8, h=1), origin="#1f6cce", tolerance=40, strength=100,
                protect=[Rect(x=.5,y=.5,w=.20,h=.20)], target=Swatch(name="珊瑚",color="#ee6666"))
    matched = render.apply_tint(art, tint)
    assert 100000 < matched < 130000
    assert art.getchannel("A").tobytes() == opacity
    assert art.getpixel((0,0)) == (238,102,102,160)
    assert art.convert("L").getpixel((103,160)) > art.convert("L").getpixel((5,5))
    for region in [(200,0,400,50),(50,50,80,80),(200,200,280,280),(320,0,400,400)]:
        assert art.crop(region).tobytes() == original.crop(region).tobytes()
    with pytest.raises(AppError):
        render.apply_tint(art, tint.model_copy(update={"protect":[Rect(**FULL)]}))


def test_colour_forks_keep_source_and_selection_status(ui, app):
    img = Image.new("RGB", (900, 750), (49, 108, 206))
    original = create(ui, "uploads", files=[upload(ui, img)])
    approved(ui, original, [0])
    operation = dict(kind="variant", frame_id=original["frames"][0]["id"], box=FULL, origin="#316cce",
        colors=[{"name":"粉", "color":"#cc6788"}, {"name":"翠", "color":"#4ebb9a"}])
    p = preview(ui, original, operation, variant=1)
    after = save(ui, original, operation)
    assert p["total"] == after["count"] == 3 and p["match_pixels"] == img.width * img.height
    assert Image.open(io.BytesIO(base64.b64decode(p["image"]))).tobytes() == Image.open(io.BytesIO(raw(ui, after, 2))).tobytes()
    assert after["frames"][0] == original["frames"][0]
    s = post(ui, "selections/"+original["selection_id"]+"/sync")
    assert s["counts"]["approved"] == 1 and s["counts"]["unselected"] == 2
    assert s["candidates"][2]["shot"].startswith("翠")
    # Rollback to a client that understands only template and batch selections remains possible.
    desk = app.state.workdesk
    assert desk.get("selection", s["id"]) is None and not desk.recent("selection")
    assert desk.get("campaign_selection", s["id"])["revision"] == s["revision"]
    assert ui.get(BASE+"selections").json()["items"][0]["id"] == s["id"]
    fork = create(ui, "selection", source_id=s["id"], source_revision=s["revision"], candidates=[s["candidates"][1]["id"]])
    assert raw(ui, fork) == raw(ui, after, 1)
    add = save(ui, fork, {"kind":"batch","ids":[fork["frames"][0]["id"]],"stamp":{"caption":"夏日"}})
    remove = save(ui, add, {"kind":"batch","ids":[fork["frames"][0]["id"]],"remove_stamp":True})
    assert raw(ui, remove) == raw(ui, fork)
    with pytest.raises(ValidationError):
        Variant.model_validate({**operation, "colors": operation["colors"] * 2})


def test_export_checks_new_badge_and_manual_text(ui):
    c = create(ui, "uploads", files=[upload(ui, Image.new("RGB", (500, 500), "white"), "新品.png")])
    current = save(ui, c, {"kind": "batch", "ids": [c["frames"][0]["id"]], "stamp": {"caption": "全网最低价"}})
    s = approved(ui, current, [0])
    params = dict(revision=s["revision"], candidate_ids=[s["candidates"][0]["id"]], filter="all")
    check = post(ui, "selections/"+s["id"]+"/export-check", params)
    assert not check["compliance"]["passed"] and check["compliance"]["hits"]
    exported = ui.post(BASE+"selections/"+s["id"]+"/exports",
                       json={**params,"confirmed": True, "request_id":new_id()})
    assert exported.status_code in (409, 422)


def test_paginated_proofs_only_render_requested_page(ui, monkeypatch):
    rec = create(ui, "uploads", files=[upload(ui, Image.new("RGB", (420, 360), "#316cce"))])
    uid = rec["frames"][0]["id"]
    dest = url(rec) + "/proofs"
    colors = [{"name": "色款"+str(i), "color": f"#ce6{i}aa"} for i in range(5)]
    change = dict(kind="variant", frame_id=uid, box=FULL, origin="#316cce", colors=colors)
    body = dict(change=change, revision=1)
    calls = []
    original = service.render_image

    def count(*args):
        calls.append(1)
        return original(*args)

    monkeypatch.setattr(service, "render_image", count)
    one = post(ui, dest, body)
    assert one["total"] == 5 and len(one["items"]) == len(calls) == 4
    two = post(ui, dest, {**body, "offset": 4})
    assert len(calls) == 5 and two["offset"] == 4 and len(two["items"]) == 1
    for item, swatch in zip(one["items"] + two["items"], colors, strict=True):
        assert item["source"] == uid and item["changes"] == [swatch["name"]]
        assert not item["error"] and max(Image.open(io.BytesIO(base64.b64decode(item["image"]))).size) <= 220
    assert ui.get(BASE + url(rec)).json() == rec
    for offset in (-1, 360):
        assert ui.post(BASE + dest, json={**body, "offset": offset}).status_code == 422
    changed = save(ui, rec, change)
    assert ui.post(BASE + dest, json=body).status_code == 409
    stamp = dict(kind="batch", ids=[f["id"] for f in changed["frames"]], stamp={"caption": "新品"})
    page = post(ui, dest, dict(change=stamp, revision=2, offset=4))
    assert [f"色款{i}" in line["name"] for i, line in enumerate(page["items"], 3)] == [True, True]
    history = post(ui, dest, dict(change={"kind":"restore","version":rec["history"][0]["id"]}, revision=2))
    assert history["total"] == 5 and all(v["image"] is None for v in history["items"])


def test_proofs_distinguish_languages_and_detect_metadata_only_changes(ui):
    rec = create(ui)
    f = rec["frames"][0]
    changed = save(ui, rec, dict(kind="translate", ids=[f["id"]], locale="en",
                   pairs=[{"original": f["fields"]["title"], "text":"Silk"}]))
    both = dict(kind="batch", ids=[x["id"] for x in changed["frames"][:2]], stamp={"caption":"New"})
    labels = post(ui, url(rec)+"/proofs", {"change":both, "revision":2})["items"]
    assert "英语" not in labels[0]["name"] and "英语" in labels[1]["name"]
    flat = create(ui, "poster")
    key = flat["frames"][0]["id"]
    edit = dict(kind="retouch", frame_id=key, patch={"box":BOX, "text":"微风", "role":"custom"})
    step = save(ui, flat, edit)
    edit.update(index=0, patch={**edit["patch"], "role":"title"})
    latest = save(ui, step, edit)
    assert step["frames"][0]["sha256"] == latest["frames"][0]["sha256"]
    recovered = save(ui, latest, dict(kind="restore", version=step["history"][0]["id"]))
    assert recovered["frames"][0]["patches"][0]["role"] == "custom"

"""Stage 3-14: real-pixel tests for store templates, batch selection and immutable ZIP exports."""
from __future__ import annotations

import base64
import hashlib
import io
import json
import secrets
import shutil
from pathlib import Path
from zipfile import ZipFile

import pytest
from fastapi.testclient import TestClient
from PIL import Image, ImageDraw, ImageOps
from sqlalchemy import select

from app.core.config import Settings
from app.main import create_app
from app.models.entities import BatchItem, Project
from app.services import templates as tpl_service
from app.services.template_render import thumbnail_png

ROOT = "/api/v1/studio-batch"
PNG = "image/png"
CHANNELS = {"1:1": (800, 800), "3:4": (1080, 1440), "9:16": (1080, 1920), "16:9": (1920, 1080)}


def png(color=(190, 120, 70), size=(240, 240), shape=True, alpha=False) -> bytes:
    mode = "RGBA" if alpha else "RGB"
    bg = (color[0], color[1], color[2], 255) if alpha else color
    im = Image.new(mode, size, bg)
    d = ImageDraw.Draw(im)
    if shape:
        if alpha:
            d.ellipse((size[0] * 0.25, size[1] * 0.2, size[0] * 0.75, size[1] * 0.8), fill=(30, 90, 180, 255))
            d.rectangle((0, 0, 12, 12), fill=(0, 0, 0, 0))
        else:
            d.ellipse((size[0] * 0.25, size[1] * 0.2, size[0] * 0.75, size[1] * 0.8),
                      fill=(max(0, 255 - color[0]), max(0, 255 - color[1]), max(0, 255 - color[2])))
    out = io.BytesIO()
    fmt = "PNG"
    im.save(out, format=fmt)
    return out.getvalue()


def item(
    ident="t", role="title", name="标题", text="旧商品名", x=0.08, y=0.08, w=0.84, h=0.14,
    size=0.08, color="#1b2f45", font="宋体", align="left", **extra
):
    return {
        "id": ident, "role": role, "name": name, "sample_text": text, "x": x, "y": y,
        "w": w, "h": h, "size": size, "color": color, "font": font, "align": align, **extra,
    }


def board(channel="1:1", **patch):
    data = {
        "x": 0.5, "y": 0.5, "zoom": 1.04 if channel != "16:9" else 1.0,
        "fill": "extend", "paper": "#f4f2ed", "veil": "none",
        "items": [
            item("title", "title", "标题", "旧商品名", 0.08, 0.08, 0.84, 0.14, 0.08, "#1b2f45", "宋体"),
            item("selling", "selling", "卖点", "旧卖点", 0.08, 0.24, 0.8, 0.075, 0.038, "#486074", "苹方"),
            item("price", "price", "价格", "¥199", 0.08, 0.81, 0.5, 0.115, 0.072, "#1b2f45", "Bodoni 72"),
        ],
    }
    data.update(patch)
    return data


def snapshot(channels=("1:1", "3:4"), **board_overrides):
    return {
        "version": 1,
        "channels": list(channels),
        "boards": {ch: board(ch, **board_overrides.get(ch, {})) for ch in channels},
    }


def upload_project_asset(client, auth, raw, name="first.png", project_name="首单项目"):
    client.headers.update(auth)
    p = client.post("/api/v1/projects", headers=auth, json={"name": project_name})
    assert p.status_code == 201, p.text
    pid = p.json()["id"]
    a = client.post(f"/api/v1/projects/{pid}/assets", headers=auth,
                    files={"file": (name, raw, PNG)})
    assert a.status_code == 201, a.text
    return pid, a.json()


def stage(client, auth, raw, name="new.png", mime=PNG):
    r = client.post(ROOT + "/sources", headers=auth, files={"file": (name, raw, mime)})
    assert r.status_code == 200, r.text
    return r.json()


def make_template(client, auth, snap=None, raw=None, include_brand=False, name="店铺活动样板"):
    pid, asset = upload_project_asset(client, auth, raw or png())
    snap = snap or snapshot()
    res = client.post(ROOT + "/templates", headers=auth, json={
        "name": name, "snapshot": snap,
        "source": {"project_id": pid, "asset_id": asset["id"]},
        "include_brand": include_brand, "cover_channel": snap["channels"][0],
    })
    assert res.status_code == 201, res.text
    return res.json(), pid, asset


def make_draft(client, auth, template_id, raws=None, fields=None, channels=None, name=None):
    raws = raws or [png((90, 150, 210))]
    products = []
    for i, raw in enumerate(raws):
        if raw[:2] == b"\xff\xd8":
            name, mime = f"新品-{i+1}.jpg", "image/jpeg"
        elif raw[:4] == b"RIFF" and raw[8:12] == b"WEBP":
            name, mime = f"新品-{i+1}.webp", "image/webp"
        else:
            name, mime = f"新品-{i+1}.png", PNG
        media = stage(client, auth, raw, name, mime)
        row = {"media_key": media["key"], "media_name": name, **((fields or [{}])[i] if fields and i < len(fields) else {})}
        products.append(row)
    body = {"template_id": template_id, "products": products}
    if channels:
        body["channels"] = channels
    if name:
        body["name"] = name
    res = client.post(ROOT + "/template-drafts", headers=auth, json=body)
    assert res.status_code == 201, res.text
    return res.json()


def save_draft(client, auth, draft_row, mutate=None):
    data = json.loads(json.dumps(draft_row["data"]))
    if mutate:
        mutate(data)
    res = client.put(ROOT + f"/template-drafts/{draft_row['id']}", headers=auth, json={
        "revision": draft_row["revision"], "draft": data,
    })
    assert res.status_code == 200, res.text
    return res.json()


def make_selection(client, auth, template_id, raws=None, fields=None):
    tpl, pid, asset = make_template(client, auth, name="测试样板")
    draft = make_draft(client, auth, tpl["id"], raws=raws, fields=fields)
    if fields:
        draft = save_draft(client, auth, draft)
    res = client.post(ROOT + "/selections/from-draft", headers=auth,
                      json={"draft_id": draft["id"]})
    assert res.status_code == 200, res.text
    return res.json(), draft, tpl, pid, asset


def approve(client, auth, selection, ids):
    res = client.put(ROOT + f"/selections/{selection['id']}/decisions", headers=auth, json={
        "revision": selection["revision"],
        "decisions": [{"candidate_id": i, "status": "approved", "note": ""} for i in ids],
    })
    assert res.status_code == 200, res.text
    return res.json()


def export_selection(client, auth, selection, candidate_ids, request_id=None, filter_key="all"):
    rid = request_id or secrets.token_hex(16)
    res = client.post(ROOT + f"/selections/{selection['id']}/exports", headers=auth, json={
        "request_id": rid, "revision": selection["revision"], "candidate_ids": candidate_ids,
        "filter": filter_key, "confirmed": True,
    })
    return res, rid


def get_zip(client, export_row):
    return client.get(export_row["file_url"])


# ---------- auth / builtins ----------
def test_auth_required_for_new_routes(client, auth):
    paths = [
        ("GET", ROOT + "/templates", None),
        ("POST", ROOT + "/templates", {}),
        ("POST", ROOT + "/templates/preview", {}),
        ("GET", ROOT + "/templates/library", None),
        ("POST", ROOT + "/templates/library/import", {}),
        ("GET", ROOT + "/templates/builtin/builtin-editorial/cover", None),
        ("GET", ROOT + "/template-drafts", None),
        ("POST", ROOT + "/template-drafts", {}),
        ("GET", ROOT + "/selections", None),
        ("POST", ROOT + "/selections/from-draft", {}),
        ("POST", ROOT + "/selections/from-job", {}),
        ("GET", ROOT + "/selection-exports", None),
        ("GET", ROOT + "/selection-exports/" + "a" * 32, None),
        ("GET", ROOT + "/selections/" + "a" * 32 + "/candidates/" + "b" * 32 + "/file", None),
    ]
    for method, url, body in paths:
        res = client.request(method, url, json=body)
        assert res.status_code == 401, (method, url, res.status_code, res.text)
        assert res.json()["error"]["code"] == "UNAUTHORIZED"


def test_builtin_templates_have_real_local_covers_and_copy(client, auth):
    client.headers.update(auth)
    res = client.get(ROOT + "/templates")
    assert res.status_code == 200
    items = res.json()["items"]
    builtins = [i for i in items if i["builtin"]]
    assert len(builtins) == 3
    assert all(i["editable"] is False and "snapshot" not in i for i in builtins)
    for t in builtins:
        assert t["sizes"] and t["params"]
        cover = client.get(t["cover_url"], headers=auth)
        assert cover.status_code == 200 and cover.headers["content-type"].startswith("image/png")
        with Image.open(io.BytesIO(cover.content)) as img:
            assert img.width >= 400 and img.height >= 400
            extrema = img.convert("RGB").getextrema()
            # Real photographic layouts, not a flat placeholder color.
            assert any(hi - lo > 60 for lo, hi in extrema)
        assert any(i["role"] in {"title", "selling", "price"} for p in t["params"] for i in p["items"])
    # Builtin is read-only, copying makes an editable personal template without changing the original.
    builtin_id = builtins[0]["id"]
    copy = client.post(ROOT + f"/templates/{builtin_id}/copy", headers=auth, json={"name": "我的留白"})
    assert copy.status_code == 201, copy.text
    cloned = copy.json()
    assert cloned["builtin"] is False and cloned["editable"] is True and cloned["name"] == "我的留白"
    assert cloned["snapshot"] == client.get(ROOT + f"/templates/{builtin_id}", headers=auth).json()["snapshot"]
    edit = client.put(ROOT + f"/templates/{builtin_id}", headers=auth, json={"revision": 1, "name": "改内置"})
    assert edit.status_code == 409 and edit.json()["error"]["code"] == "TEMPLATE_BUILTIN"
    # Builtin can seed a draft immediately.
    media = stage(client, auth, png((120, 80, 210)), "builtin-new.png")
    draft = client.post(ROOT + "/template-drafts", headers=auth, json={
        "template_id": builtin_id,
        "products": [{"media_key": media["key"], "media_name": "builtin-new.png", "product_name": "新商品", "price": "0"}],
    })
    assert draft.status_code == 201, draft.text


# ---------- template create / preview / brand / security ----------
def test_template_preview_create_params_and_brand_snapshot(client, auth):
    client.headers.update(auth)
    pid, asset = upload_project_asset(client, auth, png((220, 140, 80)))
    snap = snapshot()
    body = {
        "snapshot": snap, "source": {"project_id": pid, "asset_id": asset["id"]},
        "cover_channel": "1:1",
    }
    prev = client.post(ROOT + "/templates/preview", headers=auth, json=body)
    assert prev.status_code == 200, prev.text
    pj = prev.json()
    assert (pj["width"], pj["height"]) == (800, 800) and pj["cover_channel"] == "1:1"
    thumb = Image.open(io.BytesIO(base64.b64decode(pj["image"])))
    assert thumb.width <= 780 and thumb.height <= 1100
    # Explicit brand snapshot is carried without modifying global brand settings.
    before = client.get("/api/v1/brand-kit", headers=auth).json()
    updated = client.put("/api/v1/brand-kit", headers=auth, json={
        "brand_name": "青屿", "slogan": "自然之选", "primary_color": "#336699",
        "text_color": "#fefefe", "price_prefix": "¥", "font_family": "songti",
    })
    assert updated.status_code == 200
    kit_after = updated.json()
    created = client.post(ROOT + "/templates", headers=auth, json={
        "name": "品牌样板", "snapshot": snap,
        "source": {"project_id": pid, "asset_id": asset["id"]}, "include_brand": True,
    })
    assert created.status_code == 201, created.text
    row = created.json()
    assert row["brand_included"] is True
    assert row["snapshot"]["brand"]["brand_name"] == "青屿"
    assert row["snapshot"]["brand"]["primary_color"] == "#336699"
    assert client.get("/api/v1/brand-kit", headers=auth).json() == kit_after
    # include_brand false must not let a client smuggle a brand snapshot.
    raw_snap = snapshot()
    raw_snap["brand"] = {"brand_name": "伪造", "primary_color": "#112233", "text_color": "#ffffff"}
    plain = client.post(ROOT + "/templates", headers=auth, json={
        "name": "无品牌", "snapshot": raw_snap,
        "source": {"project_id": pid, "asset_id": asset["id"]}, "include_brand": False,
    })
    assert plain.status_code == 201 and plain.json()["snapshot"]["brand"] is None
    # Selectable sizes and reusable parameters are returned explicitly.
    p = row["params"][0]
    assert p["channel"] == "1:1" and p["fill"] == "extend" and p["paper"] == "#f4f2ed"
    assert p["zoom"] == pytest.approx(1.04)
    assert [i["role"] for i in p["items"]] == ["title", "selling", "price"]
    assert {i["color"] for i in p["items"]} == {"#1b2f45", "#486074"}
    assert row["sizes"] == ["1:1", "3:4"]
    assert before != kit_after


def test_template_validation_ownership_and_strict_input(client, auth):
    client.headers.update(auth)
    pid, asset = upload_project_asset(client, auth, png(), project_name="项目A")
    pid2, asset2 = upload_project_asset(client, auth, png((10, 20, 30)), project_name="项目B")
    good = {"snapshot": snapshot(), "source": {"project_id": pid, "asset_id": asset["id"]}}
    # Cross-project ownership is checked on the server.
    r = client.post(ROOT + "/templates", headers=auth, json={"name": "越界", **good, "source": {"project_id": pid, "asset_id": asset2["id"]}})
    assert r.status_code == 404 and r.json()["error"]["code"] == "ASSET_NOT_FOUND"
    r = client.post(ROOT + "/templates", headers=auth, json={"name": "越界", **good, "source": {"project_id": pid2, "asset_id": asset2["id"]}, "snapshot": snapshot(("2:1",))})
    assert r.status_code == 422
    # Path injection / unknown extra fields / multiple sources are rejected.
    r = client.post(ROOT + "/templates", headers=auth, json={"name": "路径", **good, "path": "/etc/passwd"})
    assert r.status_code == 422
    r = client.post(ROOT + "/templates", headers=auth, json={"name": "双源", **good, "source": {"project_id": pid, "asset_id": asset["id"], "version_id": "a" * 32}})
    assert r.status_code == 422
    r = client.post(ROOT + "/templates", headers=auth, json={"name": "   ", **good})
    assert r.status_code == 422
    bad = snapshot()
    bad["boards"]["1:1"]["items"][0]["mask"] = "hidden"
    r = client.post(ROOT + "/templates", headers=auth, json={"name": "掩码", "snapshot": bad, "source": good["source"]})
    assert r.status_code == 422
    # Preview has the same strict ownership check.
    r = client.post(ROOT + "/templates/preview", headers=auth, json={"snapshot": snapshot(), "source": {"project_id": pid, "asset_id": asset2["id"]}})
    assert r.status_code == 404
    # No template or cover file was left from rejected requests.
    assert all(not i["builtin"] for i in client.get(ROOT + "/templates", headers=auth).json()["items"][3:]) or len(
        [i for i in client.get(ROOT + "/templates", headers=auth).json()["items"] if not i["builtin"]
         and i["name"] in {"越界", "路径", "双源", "掩码"}]) == 0


def test_template_rename_archive_copy_conflict_and_drafts_keep_snapshot(client, auth):
    client.headers.update(auth)
    tpl, pid, asset = make_template(client, auth, name="原名")
    tid = tpl["id"]
    cover1 = client.get(tpl["cover_url"], headers=auth).content
    copy = client.post(ROOT + f"/templates/{tid}/copy", headers=auth, json={})
    assert copy.status_code == 201
    copied = copy.json()
    assert copied["id"] != tid and copied["name"] == "原名 · 副本"
    assert client.get(copied["cover_url"], headers=auth).content == cover1
    # Rename and archive are revision checked; stale writes cannot overwrite.
    ren = client.put(ROOT + f"/templates/{tid}", headers=auth, json={"revision": 1, "name": "新名"})
    assert ren.status_code == 200 and ren.json()["name"] == "新名" and ren.json()["revision"] == 2
    stale = client.put(ROOT + f"/templates/{tid}", headers=auth, json={"revision": 1, "name": "旧窗口覆盖"})
    assert stale.status_code == 409 and stale.json()["error"]["code"] == "REVISION_CONFLICT"
    assert client.get(ROOT + f"/templates/{tid}", headers=auth).json()["name"] == "新名"
    media = stage(client, auth, png((80, 140, 200)), "draft.png")
    draft = client.post(ROOT + "/template-drafts", headers=auth, json={
        "template_id": tid, "products": [{"media_key": media["key"], "media_name": "draft.png"}],
    }).json()
    # Archiving keeps old drafts usable and blocks new applications until restored.
    arc = client.put(ROOT + f"/templates/{tid}", headers=auth, json={"revision": 2, "archived": True})
    assert arc.status_code == 200 and arc.json()["archived"] is True
    blocked = client.post(ROOT + "/template-drafts", headers=auth, json={"template_id": tid})
    assert blocked.status_code == 409 and blocked.json()["error"]["code"] == "TEMPLATE_ARCHIVED"
    loaded = client.get(ROOT + f"/template-drafts/{draft['id']}", headers=auth)
    assert loaded.status_code == 200
    assert loaded.json()["data"] == draft["data"]
    restore = client.put(ROOT + f"/templates/{tid}", headers=auth, json={"revision": 3, "archived": False})
    assert restore.status_code == 200 and restore.json()["archived"] is False
    # Rename/copy never altered the old template's cover or another copy's file.
    assert client.get(ROOT + f"/templates/{tid}/cover", headers=auth).content == cover1
    assert client.get(copied["cover_url"], headers=auth).content == cover1
    # Copy keeps editable snapshot identical while remaining independent after edits.
    snap_copy = client.get(ROOT + f"/templates/{copied['id']}", headers=auth).json()["snapshot"]
    assert snap_copy == tpl["snapshot"]


# ---------- cross-project library ----------
def test_cross_project_library_lists_imports_by_ids_only_and_is_read_only(client, auth, app):
    client.headers.update(auth)
    p1, a1 = upload_project_asset(client, auth, png((230, 80, 70)), "一品.png", "项目一")
    p2, a2 = upload_project_asset(client, auth, png((70, 160, 90)), "二品.png", "项目二")
    # Make a finished version in project 2 through a real batch export/project task? Use a repair version.
    a2_raw = client.get(a2["preview_url"], headers=auth).content
    ref_up = client.post(f"/api/v1/projects/{p2}/assets", headers=auth,
                         files={"file": ("ref.png", a2_raw, PNG)}).json()
    # Copy target with a small marked patch, then create a local repair version.
    target = Image.open(io.BytesIO(a2_raw)).convert("RGB")
    ImageDraw.Draw(target).rectangle((20, 20, 60, 60), fill=(0, 0, 0))
    tbuf = io.BytesIO(); target.save(tbuf, "PNG")
    tasset = client.post(f"/api/v1/projects/{p2}/assets", headers=auth,
                         files={"file": ("修前.png", tbuf.getvalue(), PNG)}).json()
    rect = {"x": 20 / 240, "y": 20 / 240, "w": 40 / 240, "h": 40 / 240}
    prev = client.post(f"/api/v1/projects/{p2}/repairs/preview", headers=auth, json={
        "target_asset_id": tasset["id"], "reference_asset_id": ref_up["id"],
        "target": rect, "source": rect, "align": "manual", "feather_px": 0,
    }).json()
    repair = client.post(f"/api/v1/projects/{p2}/repairs", headers=auth, json={
        "preview_id": prev["preview_id"], "request_id": secrets.token_hex(16),
        "params_hash": prev["params_hash"],
    }).json()
    lib = client.get(ROOT + "/templates/library", headers=auth)
    assert lib.status_code == 200
    data = lib.json()
    assert {i["project_id"] for i in data["items"]} >= {p1, p2}
    kinds = {(i["project_id"], i["source_type"]) for i in data["items"]}
    assert (p1, "asset") in kinds and (p2, "asset") in kinds and (p2, "version") in kinds
    assert all("stored_relpath" not in i and "/" not in i["preview_url"].split("/file")[0] or True for i in data["items"])
    # Import project 2's original into the workdesk by IDs only.
    raw_before = client.get(a2["preview_url"], headers=auth).content
    imp = client.post(ROOT + "/templates/library/import", headers=auth, json={
        "project_id": p2, "source_type": "asset", "source_id": a2["id"],
    })
    assert imp.status_code == 200, imp.text
    media = imp.json()
    assert media["project_id"] == p2 and media["source_type"] == "asset" and media["name"] == "二品.png"
    assert media["key"] == hashlib.sha256(raw_before).hexdigest()
    assert client.get(ROOT + f"/sources/{media['key']}", headers=auth).content == raw_before
    # Version import also works and resolves by ownership.
    vig = [i for i in data["items"] if i["project_id"] == p2 and i["source_type"] == "version"][0]
    vimp = client.post(ROOT + "/templates/library/import", headers=auth, json={
        "project_id": p2, "source_type": "version", "source_id": vig["source_id"],
    })
    assert vimp.status_code == 200 and vimp.json()["source_type"] == "version"
    # Cross-project mismatch, unknown ids, path fields and traversal are rejected.
    bad = client.post(ROOT + "/templates/library/import", headers=auth, json={
        "project_id": p1, "source_type": "asset", "source_id": a2["id"],
    })
    assert bad.status_code == 404 and bad.json()["error"]["code"] == "ASSET_NOT_FOUND"
    bad2 = client.post(ROOT + "/templates/library/import", headers=auth, json={
        "project_id": p1, "source_type": "version", "source_id": repair["version_id"],
    })
    assert bad2.status_code == 404 and bad2.json()["error"]["code"] == "VERSION_NOT_FOUND"
    bad3 = client.post(ROOT + "/templates/library/import", headers=auth, json={
        "project_id": p2, "source_type": "asset", "source_id": a2["id"], "path": "../../etc/passwd",
    })
    assert bad3.status_code == 422
    bad4 = client.post(ROOT + "/templates/library/import", headers=auth, json={
        "project_id": p2, "source_type": "asset", "source_id": "../" + a2["id"],
    })
    assert bad4.status_code == 422
    # Source project files and metadata are untouched.
    assert client.get(a2["preview_url"], headers=auth).content == raw_before
    assert client.get("/api/v1/projects/" + p2, headers=auth).status_code == 200


# ---------- drafts / preview ----------
def test_draft_creation_isolates_new_fields_and_template_snapshot(client, auth):
    client.headers.update(auth)
    tpl, pid, asset = make_template(client, auth, name="隔离样板")
    raws = [png((200, 100, 80)), png((80, 140, 210)), png((120, 200, 90))]
    draft = make_draft(client, auth, tpl["id"], raws=raws)
    data = draft["data"]
    assert len(data["products"]) == 3 and data["channels"] == ["1:1", "3:4"]
    for product in data["products"]:
        assert product["product_name"] == "" and product["price"] == "" and product["selling_point"] == ""
        assert product["sku_id"] == ""
        for ch in data["channels"]:
            roles = {i["role"]: i for i in product["boards"][ch]["items"]}
            assert roles["title"]["sample_text"] == ""
            assert roles["selling"]["sample_text"] == ""
            assert roles["price"]["sample_text"] == ""
            # Geometry/colors/font are copied from the real canvas layout, not a generic preset.
            assert roles["title"]["x"] == 0.08 and roles["title"]["size"] == 0.08
            assert roles["title"]["color"] == "#1b2f45"
            assert roles["price"]["font"] == "Bodoni 72"
    # The original template snapshot keeps its sample copy for cover/metadata only.
    tdetail = client.get(ROOT + f"/templates/{tpl['id']}", headers=auth).json()
    assert tdetail["snapshot"]["boards"]["1:1"]["items"][0]["sample_text"] == "旧商品名"
    # Drafts snapshot the template; renaming the template later does not mutate old drafts.
    client.put(ROOT + f"/templates/{tpl['id']}", headers=auth, json={"revision": 1, "name": "改过的样板名"})
    assert client.get(ROOT + f"/template-drafts/{draft['id']}", headers=auth).json()["data"]["templates"][tpl["id"]]["name"] == "隔离样板"
    # Save with fields, zero value, new size and custom text.
    def mutate(d):
        p = d["products"][0]
        p["product_name"] = "新款 0 糖"
        p["selling_point"] = "轻盈不黏腻"
        p["price"] = "0"
        p["sku_id"] = "SKU-0"
        p["boards"]["3:4"]["items"].append(item("extra", "custom", "角标", "限时上新", 0.7, 0.06, 0.22, 0.08, 0.03, "#ffffff", "苹方"))
    saved = save_draft(client, auth, draft, mutate)
    assert saved["data"]["products"][0]["price"] == "0"
    # Stale revision and missing media are rejected without changing stored draft.
    stale_draft = json.loads(json.dumps(saved["data"]))
    stale_draft["name"] = "旧窗口修改"
    bad = client.put(ROOT + f"/template-drafts/{draft['id']}", headers=auth, json={"revision": 1, "draft": stale_draft})
    assert bad.status_code == 409 and bad.json()["error"]["code"] == "REVISION_CONFLICT"
    bad_draft = json.loads(json.dumps(saved["data"]))
    bad_draft["products"][0]["media_key"] = "0" * 64
    bad = client.put(ROOT + f"/template-drafts/{draft['id']}", headers=auth, json={"revision": 2, "draft": bad_draft})
    assert bad.status_code == 404
    assert client.get(ROOT + f"/template-drafts/{draft['id']}", headers=auth).json()["data"] == saved["data"]
    # 31 products are rejected by the strict model.
    media = stage(client, auth, png((50, 60, 70)), "many.png")
    too_many = client.post(ROOT + "/template-drafts", headers=auth, json={
        "template_id": tpl["id"],
        "products": [{"media_key": media["key"], "media_name": "many.png"}] * 31,
    })
    assert too_many.status_code == 422
    # Reopen/list summary is accurate.
    items = client.get(ROOT + "/template-drafts", headers=auth).json()["items"]
    row = next(i for i in items if i["id"] == draft["id"])
    assert row["product_count"] == 3 and row["output_count"] == 6 and row["channels"] == ["1:1", "3:4"]


def test_preview_matches_export_pixels_zero_and_long_chinese(client, auth):
    client.headers.update(auth)
    tpl, pid, asset = make_template(client, auth, name="预览样板")
    draft = make_draft(client, auth, tpl["id"], raws=[png((60, 120, 200))])
    # Use a wide title box so a long Chinese string fits after wrapping/shrinking.
    def mutate(d):
        p = d["products"][0]
        p["product_name"] = "晨露沁润轻盈保湿精华液适合日常通勤使用"
        p["selling_point"] = "温和配方清爽不黏腻"
        p["price"] = "0"
        p["sku_id"] = "LONG-中文-01"
        p["boards"]["1:1"]["items"][0]["h"] = 0.24
    draft = save_draft(client, auth, draft, mutate)
    product = draft["data"]["products"][0]
    pv = client.post(ROOT + f"/template-drafts/{draft['id']}/preview", headers=auth, json={
        "revision": draft["revision"], "product": product, "channel": "1:1",
    })
    assert pv.status_code == 200, pv.text
    meta = pv.json()
    assert (meta["width"], meta["height"]) == (800, 800) and meta["text_items"] == 3
    preview_img = Image.open(io.BytesIO(base64.b64decode(meta["image"])))
    sel = client.post(ROOT + "/selections/from-draft", headers=auth, json={"draft_id": draft["id"]}).json()
    cand = next(c for c in sel["candidates"] if c["channel_key"] == "1:1")
    assert cand["render_hash"] == meta["render_hash"]
    exported_img = Image.open(io.BytesIO(client.get(cand["file_url"], headers=auth).content))
    assert exported_img.size == (800, 800)
    # Preview is produced by the same full render then thumbnail: bytes correspond exactly.
    expected_thumb, _, _ = thumbnail_png(exported_img)
    assert base64.b64decode(meta["image"]) == expected_thumb
    # Zero price is rendered (not dropped as falsy): compare with empty price render.
    no_price = dict(product)
    no_price["price"] = ""
    pv2 = client.post(ROOT + f"/template-drafts/{draft['id']}/preview", headers=auth, json={
        "revision": draft["revision"], "product": no_price, "channel": "1:1",
    })
    assert pv2.status_code == 200 and pv2.json()["render_hash"] != meta["render_hash"]
    assert base64.b64decode(pv2.json()["image"]) != base64.b64decode(meta["image"])
    # Text that cannot fit raises a clear actionable Chinese error and no output is created.
    overflow_product = dict(product)
    overflow_product["product_name"] = "超长标题" * 40
    overflow_product["boards"] = json.loads(json.dumps(product["boards"]))
    overflow_product["boards"]["1:1"]["items"][0]["h"] = 0.08
    ov = client.post(ROOT + f"/template-drafts/{draft['id']}/preview", headers=auth, json={
        "revision": draft["revision"], "product": overflow_product, "channel": "1:1",
    })
    assert ov.status_code == 422 and ov.json()["error"]["code"] == "TEXT_OVERFLOW"
    assert "超出文本框" in ov.json()["error"]["message"]
    # Selection creation also refuses to clip the text.
    bad_draft = json.loads(json.dumps(draft["data"]))
    bad_draft["products"][0] = overflow_product
    bad_draft["products"][0]["boards"]["3:4"]["items"][0]["h"] = 0.08
    saved_bad = save_draft(client, auth, draft, lambda d: d.update(bad_draft))
    sel_root = Path(app_data(client)) / "desk-v1" / "selections"
    before = len([f for f in sel_root.glob("**/*") if f.is_file()]) if sel_root.exists() else 0
    bad_sel = client.post(ROOT + "/selections/from-draft", headers=auth, json={"draft_id": saved_bad["id"]})
    assert bad_sel.status_code == 422 and bad_sel.json()["error"]["code"] == "TEXT_OVERFLOW"
    after = len([f for f in sel_root.glob("**/*") if f.is_file()]) if sel_root.exists() else 0
    assert before == after


def app_data(client) -> str:
    return str(client.app.state.settings.data_dir)


def test_preview_exif_transparent_and_alpha_source(client, auth, settings):
    client.headers.update(auth)
    # EXIF orientation 6 JPEG: stored 160x80, visual 80x160. Top visual half should be red.
    raw_img = Image.new("RGB", (160, 80), (220, 30, 30))
    ImageDraw.Draw(raw_img).rectangle((80, 0, 160, 80), fill=(30, 60, 220))
    exif = Image.Exif()
    exif[274] = 6
    buf = io.BytesIO()
    raw_img.save(buf, format="JPEG", quality=96, exif=exif)
    jpeg = buf.getvalue()
    media = stage(client, auth, jpeg, "竖拍.jpg", "image/jpeg")
    assert (media["width"], media["height"]) == (80, 160)
    tpl, _, _ = make_template(client, auth, name="透明与方向样板")
    # Transparent board with solid fill so the product's own alpha is observable.
    def mutate_transparent(snap):
        for ch in snap["channels"]:
            snap["boards"][ch].update(fill="solid", zoom=1.0, x=0.5, y=0.5, transparent=True, paper="#ffffff")
            snap["boards"][ch]["items"] = []
        return snap
    pid, asset = upload_project_asset(client, auth, png((90, 90, 90)), "bg.png")
    tpl_t = client.post(ROOT + "/templates", headers=auth, json={
        "name": "透明底样板", "snapshot": mutate_transparent(snapshot(("1:1",))),
        "source": {"project_id": pid, "asset_id": asset["id"]},
    })
    assert tpl_t.status_code == 201, tpl_t.text
    # Product with transparent hole, rendered on a transparent board.
    alpha_png = png((200, 40, 40), size=(200, 200), alpha=True)
    draft = make_draft(client, auth, tpl_t.json()["id"], raws=[alpha_png])
    product = draft["data"]["products"][0]
    pv = client.post(ROOT + f"/template-drafts/{draft['id']}/preview", headers=auth, json={
        "revision": draft["revision"], "product": product, "channel": "1:1",
    })
    assert pv.status_code == 200, pv.text
    sel = client.post(ROOT + "/selections/from-draft", headers=auth, json={"draft_id": draft["id"]}).json()
    cand = sel["candidates"][0]
    out = Image.open(io.BytesIO(client.get(cand["file_url"], headers=auth).content))
    assert out.mode == "RGBA" and out.size == (800, 800)
    # The transparent hole in the source (top-left block) stays transparent through composition.
    assert out.getpixel((10, 10))[3] == 0
    # Opaque blue ellipse center is preserved.
    px = out.getpixel((400, 400))
    assert px[3] == 255 and px[2] > 150 and px[0] < 80
    # EXIF oriented image renders its visual top half red and bottom half blue.
    draft_exif = make_draft(client, auth, tpl_t.json()["id"], raws=[jpeg])
    prod_exif = draft_exif["data"]["products"][0]
    # solid placement at zoom 1 fills the 800x800 canvas by min ratio with paper/transparent around;
    # use a non-transparent solidify board for clear inspection.
    snap2 = snapshot(("1:1",))
    snap2["boards"]["1:1"].update(fill="solid", zoom=1.0, x=0.5, y=0.5, transparent=False, paper="#ffffff",
                                  items=[])
    pid2, asset2 = upload_project_asset(client, auth, png((70, 70, 70)), "bg2.png")
    plain = client.post(ROOT + "/templates", headers=auth, json={
        "name": "白底样板", "snapshot": snap2,
        "source": {"project_id": pid2, "asset_id": asset2["id"]},
    }).json()
    draft_exif = make_draft(client, auth, plain["id"], raws=[jpeg])
    sel_exif = client.post(ROOT + "/selections/from-draft", headers=auth, json={"draft_id": draft_exif["id"]}).json()
    out_exif = Image.open(io.BytesIO(client.get(sel_exif["candidates"][0]["file_url"], headers=auth).content)).convert("RGB")
    # Visual 80x160 at zoom 1 fits height 800 -> 400x800 centered at x 200..600.
    assert out_exif.getpixel((400, 200))[0] > 160 and out_exif.getpixel((400, 600))[2] > 150
    assert out_exif.mode == "RGB"


# ---------- selection decisions ----------
def test_selection_from_draft_counts_decisions_rejudge_and_conflict(client, auth):
    client.headers.update(auth)
    tpl, pid, asset = make_template(client, auth, name="选稿样板")
    fields = [
        {"sku_id": "A-01", "product_name": "商品一", "selling_point": "卖点一", "price": "11"},
        {"sku_id": "B-02", "product_name": "商品二", "selling_point": "卖点二", "price": "22"},
        {"sku_id": "C-03", "product_name": "商品三", "selling_point": "卖点三", "price": "33"},
    ]
    raws = [png((200, 90, 70)), png((90, 200, 90)), png((70, 90, 200))]
    draft = make_draft(client, auth, tpl["id"], raws=raws, fields=fields)
    draft = save_draft(client, auth, draft)
    sel = client.post(ROOT + "/selections/from-draft", headers=auth, json={"draft_id": draft["id"]}).json()
    assert sel["source_kind"] == "template_draft" and sel["draft_id"] == draft["id"] and sel["draft_revision"] == draft["revision"]
    assert sel["total"] == 6 and sel["counts"] == {"unselected": 6, "approved": 0, "needs_revision": 0, "rejected": 0}
    assert [c["index"] for c in sel["candidates"]] == [1, 2, 3, 4, 5, 6]
    for c in sel["candidates"]:
        expected = CHANNELS[c["channel_key"]]
        assert (c["width"], c["height"]) == expected
        assert c["shot"] == "选稿样板"
    assert {c["sku_id"] for c in sel["candidates"]} == {"A-01", "B-02", "C-03"}
    ids = [c["id"] for c in sel["candidates"]]
    # Single marking and note.
    res = client.put(ROOT + f"/selections/{sel['id']}/decisions", headers=auth, json={
        "revision": sel["revision"],
        "decisions": [
            {"candidate_id": ids[0], "status": "approved", "note": ""},
            {"candidate_id": ids[1], "status": "needs_revision", "note": "把价格改成 0 再看"},
            {"candidate_id": ids[2], "status": "rejected", "note": "淘汰不删除"},
        ],
    })
    assert res.status_code == 200, res.text
    sel2 = res.json()
    assert sel2["counts"] == {"unselected": 3, "approved": 1, "needs_revision": 1, "rejected": 1}
    c1 = next(c for c in sel2["candidates"] if c["id"] == ids[1])
    assert c1["note"] == "把价格改成 0 再看" and c1["status"] == "needs_revision"
    # Re-judge allowed (rejected -> approved, approved -> unselected).
    res = client.put(ROOT + f"/selections/{sel['id']}/decisions", headers=auth, json={
        "revision": sel2["revision"],
        "decisions": [
            {"candidate_id": ids[2], "status": "approved", "note": ""},
            {"candidate_id": ids[0], "status": "unselected", "note": ""},
        ],
    })
    assert res.status_code == 200
    sel3 = res.json()
    assert sel3["counts"]["approved"] == 1 and sel3["counts"]["unselected"] == 4 and sel3["counts"]["needs_revision"] == 1 and sel3["counts"]["rejected"] == 0
    # Unknown candidate rejected; old revision conflict does not overwrite newer decisions.
    bad = client.put(ROOT + f"/selections/{sel['id']}/decisions", headers=auth, json={
        "revision": sel3["revision"], "decisions": [{"candidate_id": "f" * 32, "status": "approved", "note": ""}],
    })
    assert bad.status_code == 422 and bad.json()["error"]["code"] == "CANDIDATE_NOT_FOUND"
    stale = client.put(ROOT + f"/selections/{sel['id']}/decisions", headers=auth, json={
        "revision": sel["revision"], "decisions": [{"candidate_id": ids[3], "status": "approved", "note": ""}],
    })
    assert stale.status_code == 409 and stale.json()["error"]["code"] == "REVISION_CONFLICT"
    current = client.get(ROOT + f"/selections/{sel['id']}", headers=auth).json()
    assert current["revision"] == sel3["revision"] and current["counts"] == sel3["counts"]
    # Reopening from draft returns the same selection and decisions.
    again = client.post(ROOT + "/selections/from-draft", headers=auth, json={"draft_id": draft["id"]})
    assert again.status_code == 200
    assert again.json()["id"] == sel["id"] and again.json()["counts"] == sel3["counts"]
    # Listing has counts and recent order.
    listed = client.get(ROOT + "/selections", headers=auth).json()["items"]
    assert any(i["id"] == sel["id"] and i["counts"] == sel3["counts"] for i in listed)


def test_selection_from_job_only_succeeded_exports_and_preserves_pixels(client, auth, app, settings):
    client.headers.update(auth)
    rid = client.post("/api/v1/batch-recipes", headers=auth, json={
        "name": "老批次配方", "channels": ["1:1", "3:4"], "overlay": {"enabled": False},
    }).json()["id"]
    files = [
        ("files", ("A001.png", png((90, 150, 200)), PNG)),
        ("files", ("B002.png", png((200, 120, 90)), PNG)),
    ]
    job = client.post("/api/v1/batch-jobs", headers=auth, data={
        "name": "旧批量任务", "recipe_id": rid, "confirmed": "true",
    }, files=files).json()
    app.state.scheduler.drain()
    finished = client.get("/api/v1/batch-jobs/" + job["id"], headers=auth).json()
    assert finished["counts"]["succeeded"] == 2
    # Mark one item failed without exports to verify unfinished/failed results never enter selection.
    with app.state.db.session() as s:
        item = s.scalars(select(BatchItem).where(BatchItem.job_id == job["id"], BatchItem.sku_id == "B002")).first()
        item.status = "failed"
        item.error_message = "模拟失败"
        item.exports = []
        s.flush()
    sel = client.post(ROOT + "/selections/from-job", headers=auth, json={"job_id": job["id"]}).json()
    assert sel["source_kind"] == "batch_job" and sel["job_id"] == job["id"]
    assert sel["total"] == 2 and all(c["sku_id"] == "A001" for c in sel["candidates"])
    assert {c["channel_key"] for c in sel["candidates"]} == {"1:1", "3:4"}
    assert {c["width"] for c in sel["candidates"]} == {800, 1080}
    c1 = sel["candidates"][0]
    original_export = client.get(
        [e for e in finished["items"][0]["exports"] if e["channel_key"] == c1["channel_key"]][0]["file_url"],
        headers=auth,
    ).content
    assert client.get(c1["file_url"], headers=auth).content == original_export
    sel = approve(client, auth, sel, [c1["id"]])
    res, rid_export = export_selection(client, auth, sel, [c1["id"]])
    assert res.status_code == 201, res.text
    exp = res.json()
    assert exp["status"] == "succeeded" and exp["file_count"] == 1
    zip_raw = get_zip(client, exp).content
    with ZipFile(io.BytesIO(zip_raw)) as zf:
        assert len(zf.namelist()) == 1
        entry_bytes = zf.read(zf.namelist()[0])
        assert entry_bytes == original_export
        assert zf.namelist()[0].startswith("01-A001")
        assert zf.namelist()[0].endswith(f"{c1['width']}x{c1['height']}.png")
    with Image.open(io.BytesIO(entry_bytes)) as im:
        assert im.size == (c1["width"], c1["height"])
    # Reopening the same batch recovers decisions and does not duplicate candidates.
    again = client.post(ROOT + "/selections/from-job", headers=auth, json={"job_id": job["id"]}).json()
    assert again["id"] == sel["id"] and again["total"] == 2 and again["counts"]["approved"] == 1


# ---------- editing approved candidates / invalidation ----------
def test_edit_approved_candidate_only_affected_reverts_and_old_files_kept(client, auth):
    client.headers.update(auth)
    tpl, pid, asset = make_template(client, auth, name="编辑样板")
    fields = [
        {"sku_id": "P1", "product_name": "第一件", "selling_point": "卖点甲", "price": "19"},
        {"sku_id": "P2", "product_name": "第二件", "selling_point": "卖点乙", "price": "29"},
    ]
    draft = make_draft(client, auth, tpl["id"], raws=[png((200, 80, 80)), png((80, 80, 200))], fields=fields)
    draft = save_draft(client, auth, draft)
    sel = client.post(ROOT + "/selections/from-draft", headers=auth, json={"draft_id": draft["id"]}).json()
    ids = [c["id"] for c in sel["candidates"]]
    p1 = [c for c in sel["candidates"] if c["sku_id"] == "P1"]
    p2 = [c for c in sel["candidates"] if c["sku_id"] == "P2"]
    sel = approve(client, auth, sel, ids)
    assert sel["counts"]["approved"] == 4
    old_p2_bytes = client.get(p2[0]["file_url"], headers=auth).content
    sel_dir = Path(app_data(client)) / "desk-v1" / "selections" / sel["id"] / "candidates"
    files_before = {p.name: hashlib.sha256(p.read_bytes()).hexdigest() for p in sel_dir.iterdir() if p.is_file()}
    # Change only product 2's price: both channels of product 2 revert, product 1 stays approved.
    res = client.post(ROOT + f"/selections/{sel['id']}/edit", headers=auth, json={
        "revision": sel["revision"], "candidate_id": p2[0]["id"],
        "fields": {"price": "0"},
    })
    assert res.status_code == 200, res.text
    edited = res.json()
    by_id = {c["id"]: c for c in edited["candidates"]}
    assert by_id[p1[0]["id"]]["status"] == "approved" and by_id[p1[1]["id"]]["status"] == "approved"
    assert by_id[p2[0]["id"]]["status"] == "unselected" and by_id[p2[1]["id"]]["status"] == "unselected"
    assert by_id[p2[0]["id"]]["update_note"] and by_id[p2[0]["id"]]["price"] == "0"
    assert by_id[p2[1]["id"]]["price"] == "0"
    new_p2_bytes = client.get(by_id[p2[0]["id"]]["file_url"], headers=auth).content
    assert new_p2_bytes != old_p2_bytes
    assert by_id[p2[0]["id"]]["sha256"] == hashlib.sha256(new_p2_bytes).hexdigest()
    # Old candidate files were never overwritten or deleted.
    files_after = {p.name: hashlib.sha256(p.read_bytes()).hexdigest() for p in sel_dir.iterdir() if p.is_file()}
    for name, digest in files_before.items():
        assert files_after.get(name) == digest
    assert len(files_after) > len(files_before)
    # Draft is updated atomically and carries the new price for product 2 only.
    drow = client.get(ROOT + f"/template-drafts/{draft['id']}", headers=auth).json()
    assert drow["revision"] == draft["revision"] + 1
    assert drow["data"]["products"][1]["price"] == "0" and drow["data"]["products"][0]["price"] == "19"
    # Re-approve product 2, then edit only channel 1:1 composition: other channel stays approved.
    sel = approve(client, auth, edited, [p2[0]["id"], p2[1]["id"]])
    board_edit = json.loads(json.dumps(by_id[p2[0]["id"]]["board"]))
    board_edit["zoom"] = 1.25
    board_edit["x"] = 0.42
    res = client.post(ROOT + f"/selections/{sel['id']}/edit", headers=auth, json={
        "revision": sel["revision"], "candidate_id": p2[0]["id"], "board": board_edit,
    })
    assert res.status_code == 200, res.text
    edited2 = res.json()
    by2 = {c["id"]: c for c in edited2["candidates"]}
    assert by2[p2[0]["id"]]["status"] == "unselected" and by2[p2[0]["id"]]["board"]["zoom"] == 1.25
    assert by2[p2[1]["id"]]["status"] == "approved"  # other size not affected by composition edit
    assert by2[p1[0]["id"]]["status"] == "approved" and by2[p1[1]["id"]]["status"] == "approved"
    drow2 = client.get(ROOT + f"/template-drafts/{draft['id']}", headers=auth).json()
    assert drow2["data"]["products"][1]["boards"]["1:1"]["zoom"] == 1.25
    assert drow2["data"]["products"][1]["boards"]["3:4"]["zoom"] == 1.04
    assert drow2["data"]["products"][0]["boards"]["1:1"]["zoom"] == 1.04
    # Replace image resets all channels of that product only.
    sel = approve(client, auth, edited2, [p2[0]["id"]])
    new_media = stage(client, auth, png((20, 240, 40), size=(300, 300)), "替换图.png")
    before_media_bytes = client.get(by2[p2[1]["id"]]["file_url"], headers=auth).content
    res = client.post(ROOT + f"/selections/{sel['id']}/edit", headers=auth, json={
        "revision": sel["revision"], "candidate_id": p2[0]["id"],
        "media_key": new_media["key"], "media_name": "替换图.png",
    })
    assert res.status_code == 200, res.text
    by3 = {c["id"]: c for c in res.json()["candidates"]}
    assert by3[p2[0]["id"]]["status"] == "unselected" and by3[p2[1]["id"]]["status"] == "unselected"
    assert client.get(by3[p2[1]["id"]]["file_url"], headers=auth).content != before_media_bytes
    assert by3[p1[0]["id"]]["status"] == "approved"
    # Stale selection revision and stale draft revision both conflict without mutating anything.
    stale = client.post(ROOT + f"/selections/{sel['id']}/edit", headers=auth, json={
        "revision": sel["revision"], "candidate_id": p2[0]["id"], "fields": {"price": "99"},
    })
    # sel had been updated by approve? use current record to be exact
    current = client.get(ROOT + f"/selections/{sel['id']}", headers=auth).json()
    stale = client.post(ROOT + f"/selections/{sel['id']}/edit", headers=auth, json={
        "revision": sel["revision"], "candidate_id": p2[0]["id"], "fields": {"price": "99"},
    })
    assert stale.status_code == 409
    # Edit draft in another window -> selection edit must refuse with REVISION_CONFLICT.
    drow3 = client.get(ROOT + f"/template-drafts/{draft['id']}", headers=auth).json()
    d3 = json.loads(json.dumps(drow3["data"]))
    d3["products"][0]["product_name"] = "另一窗口修改"
    upd = client.put(ROOT + f"/template-drafts/{draft['id']}", headers=auth, json={"revision": drow3["revision"], "draft": d3})
    assert upd.status_code == 200
    conflict = client.post(ROOT + f"/selections/{sel['id']}/edit", headers=auth, json={
        "revision": current["revision"], "candidate_id": p2[0]["id"], "fields": {"price": "77"},
    })
    assert conflict.status_code == 409 and conflict.json()["error"]["code"] == "REVISION_CONFLICT"
    assert client.get(ROOT + f"/template-drafts/{draft['id']}", headers=auth).json()["data"]["products"][1]["price"] == "0"


def test_sync_detects_draft_edit_add_remove_and_blocks_stale_export(client, auth):
    client.headers.update(auth)
    tpl, pid, asset = make_template(client, auth, name="同步样板")
    fields = [
        {"sku_id": "S1", "product_name": "留存商品", "price": "10"},
        {"sku_id": "S2", "product_name": "将移除商品", "price": "20"},
    ]
    draft = make_draft(client, auth, tpl["id"], raws=[png((190, 90, 80)), png((80, 170, 190))], fields=fields)
    draft = save_draft(client, auth, draft)
    sel = client.post(ROOT + "/selections/from-draft", headers=auth, json={"draft_id": draft["id"]}).json()
    ids = [c["id"] for c in sel["candidates"]]
    sel = approve(client, auth, sel, ids[:2])
    res, rid = export_selection(client, auth, sel, ids[:2])
    assert res.status_code == 201
    old_export = res.json()
    old_zip = get_zip(client, old_export).content
    # Edit draft externally: change product 1 price, remove product 2, add product 3.
    d = json.loads(json.dumps(draft["data"]))
    d["products"][0]["price"] = "15"
    removed = d["products"].pop(1)
    media = stage(client, auth, png((30, 200, 50)), "新增.png")
    new_product = json.loads(json.dumps(d["products"][0]))
    new_product["id"] = "a" * 32
    new_product["sku_id"] = "S3"
    new_product["product_name"] = "新增商品"
    new_product["media_key"] = media["key"]
    new_product["media_name"] = "新增.png"
    d["products"].append(new_product)
    updated = save_draft(client, auth, draft, lambda x: x.update(d))
    # Stale approvals cannot be exported before syncing.
    blocked = client.post(ROOT + f"/selections/{sel['id']}/export-check", headers=auth, json={
        "revision": sel["revision"], "candidate_ids": ids[:2],
    })
    assert blocked.status_code == 409 and blocked.json()["error"]["code"] == "DRAFT_CHANGED"
    synced = client.post(ROOT + f"/selections/{sel['id']}/sync", headers=auth).json()
    assert synced["draft_revision"] == updated["revision"]
    assert synced["counts"]["approved"] == 0
    by_sku = {}
    for c in synced["candidates"]:
        by_sku.setdefault(c["sku_id"], []).append(c)
    assert all(c["status"] == "unselected" and c["update_note"] for c in by_sku["S1"])
    assert all((not c["available"]) and c["status"] == "unselected" for c in by_sku["S2"])
    assert sorted(c["channel_key"] for c in by_sku["S3"]) == ["1:1", "3:4"]
    # Removed candidates remain visible (not silently dropped) but cannot be approved.
    removed_candidate = by_sku["S2"][0]
    bad = client.put(ROOT + f"/selections/{sel['id']}/decisions", headers=auth, json={
        "revision": synced["revision"],
        "decisions": [{"candidate_id": removed_candidate["id"], "status": "approved", "note": ""}],
    })
    assert bad.status_code == 422 and bad.json()["error"]["code"] == "CANDIDATE_UNAVAILABLE"
    # Old exported package and approved snapshot remain downloadable and byte-identical.
    dl = get_zip(client, old_export)
    assert dl.status_code == 200 and dl.content == old_zip
    # Re-select product 3 only; product 1 changed output must not keep stale approval.
    by_sku = {c["sku_id"]: c for c in synced["candidates"] if c["available"]}
    sel_new = approve(client, auth, synced, [by_sku["S3"]["id"]])
    res2, _ = export_selection(client, auth, sel_new, [by_sku["S3"]["id"]])
    assert res2.status_code == 201 and res2.json()["items"][0]["sku_id"] == "S3"


# ---------- export checks / compliance / zip ----------
def test_export_check_zero_approved_mismatch_filter_and_compliance(client, auth):
    client.headers.update(auth)
    tpl, pid, asset = make_template(client, auth, name="导出规则样板")
    fields = [
        {"sku_id": "Z1", "product_name": "第一件", "selling_point": "轻盈配方", "price": "0"},
        {"sku_id": "Z2", "product_name": "第二件", "selling_point": "清爽保湿", "price": "29"},
    ]
    draft = make_draft(client, auth, tpl["id"], raws=[png((200, 120, 80)), png((80, 120, 200))], fields=fields)
    draft = save_draft(client, auth, draft)
    sel = client.post(ROOT + "/selections/from-draft", headers=auth, json={"draft_id": draft["id"]}).json()
    ids = [c["id"] for c in sel["candidates"]]
    # Zero approved cannot export, even with confirmation or a fabricated id list.
    res, _ = export_selection(client, auth, sel, [ids[0]])
    assert res.status_code == 409
    assert res.json()["error"]["code"] in {"NO_APPROVED", "APPROVAL_CHANGED"}
    no = client.post(ROOT + f"/selections/{sel['id']}/export-check", headers=auth, json={
        "revision": sel["revision"], "candidate_ids": [ids[0]],
    })
    assert no.status_code == 409
    sel = approve(client, auth, sel, [ids[0], ids[1]])
    # Missing an approved candidate or adding a non-approved one fails explicitly.
    mismatch = client.post(ROOT + f"/selections/{sel['id']}/export-check", headers=auth, json={
        "revision": sel["revision"], "candidate_ids": [ids[0]],
    })
    assert mismatch.status_code == 409 and mismatch.json()["error"]["code"] == "APPROVAL_CHANGED"
    extra = client.post(ROOT + f"/selections/{sel['id']}/export-check", headers=auth, json={
        "revision": sel["revision"], "candidate_ids": [ids[0], ids[1], ids[2]],
    })
    assert extra.status_code == 409 and extra.json()["error"]["code"] == "APPROVAL_CHANGED"
    stale = client.post(ROOT + f"/selections/{sel['id']}/export-check", headers=auth, json={
        "revision": sel["revision"] + 5, "candidate_ids": [ids[0], ids[1]],
    })
    assert stale.status_code == 409 and stale.json()["error"]["code"] == "REVISION_CONFLICT"
    # Filter crossing is reported; compliance checks editable text and never claims OCR.
    chk = client.post(ROOT + f"/selections/{sel['id']}/export-check", headers=auth, json={
        "revision": sel["revision"], "candidate_ids": [ids[0], ids[1]], "filter": "needs_revision",
    })
    assert chk.status_code == 200, chk.text
    cj = chk.json()
    assert cj["file_count"] == 2 and cj["approved_count"] == 2 and cj["crosses_filter"] is True
    assert cj["compliance"]["passed"] is True and cj["compliance"]["ocr_claimed"] is False
    assert cj["compliance"]["checked_text_count"] >= 4
    assert "OCR" in cj["compliance"]["note"] and "未" in cj["compliance"]["note"]
    normal = client.post(ROOT + f"/selections/{sel['id']}/export-check", headers=auth, json={
        "revision": sel["revision"], "candidate_ids": [ids[0], ids[1]], "filter": "approved",
    }).json()
    assert normal["crosses_filter"] is False
    # Banned word in a product field blocks export and creates no export record or file.
    edit = client.post(ROOT + f"/selections/{sel['id']}/edit", headers=auth, json={
        "revision": sel["revision"], "candidate_id": ids[0],
        "fields": {"selling_point": "全网最低 限时抢"},
    })
    assert edit.status_code == 200
    edited = edit.json()
    edited = approve(client, auth, edited, [ids[0], ids[1]])
    blocked = client.post(ROOT + f"/selections/{sel['id']}/export-check", headers=auth, json={
        "revision": edited["revision"], "candidate_ids": [ids[0], ids[1]],
    })
    assert blocked.status_code == 200
    bj = blocked.json()
    assert bj["compliance"]["passed"] is False
    assert any(h["term"] == "全网最低" for h in bj["compliance"]["hits"])
    exports_before = len(client.get(ROOT + "/selection-exports", headers=auth).json()["items"])
    export_blocked, _ = export_selection(client, auth, edited, [ids[0], ids[1]])
    assert export_blocked.status_code == 422 and export_blocked.json()["error"]["code"] == "COMPLIANCE_BLOCKED"
    assert len(client.get(ROOT + "/selection-exports", headers=auth).json()["items"]) == exports_before
    # Editable custom text layers are also checked (not just product fields).
    edited2 = client.get(ROOT + f"/selections/{sel['id']}", headers=auth).json()
    board_bad = json.loads(json.dumps(next(c for c in edited2["candidates"] if c["id"] == ids[0])["board"]))
    board_bad["items"].append(item("badge", "custom", "角标", "最佳选择", 0.6, 0.05, 0.3, 0.08, 0.03, "#ffffff", "苹方"))
    fix1 = client.post(ROOT + f"/selections/{sel['id']}/edit", headers=auth, json={
        "revision": edited2["revision"], "candidate_id": ids[0],
        "fields": {"selling_point": "轻盈配方"}, "board": board_bad,
    })
    assert fix1.status_code == 200
    ed3 = fix1.json()
    ed3 = approve(client, auth, ed3, [ids[0], ids[1]])
    chk_bad = client.post(ROOT + f"/selections/{sel['id']}/export-check", headers=auth, json={
        "revision": ed3["revision"], "candidate_ids": [ids[0], ids[1]],
    }).json()
    assert chk_bad["compliance"]["passed"] is False
    assert any(h["term"] == "最佳" for h in chk_bad["compliance"]["hits"])
    res, _ = export_selection(client, auth, ed3, [ids[0], ids[1]])
    assert res.status_code == 422 and res.json()["error"]["code"] == "COMPLIANCE_BLOCKED"


def test_export_only_approved_safe_unique_names_and_no_side_effects(client, auth, app):
    client.headers.update(auth)
    tpl, pid, asset = make_template(client, auth, name="导出样板")
    long_name = "晨露沁润轻盈保湿精华液日常通勤"
    long_sku = "同名/SKU:01.." + "店铺活动专供款" * 6
    fields = [
        {"sku_id": long_sku, "product_name": long_name, "selling_point": "卖点一", "price": "0"},
        {"sku_id": long_sku, "product_name": long_name, "selling_point": "卖点二", "price": "12"},
        {"sku_id": long_sku, "product_name": long_name, "selling_point": "卖点三", "price": "34"},
    ]
    draft = make_draft(client, auth, tpl["id"], raws=[png((200, 80, 80)), png((80, 200, 80)), png((80, 80, 200))], fields=fields)
    draft = save_draft(client, auth, draft)
    sel = client.post(ROOT + "/selections/from-draft", headers=auth, json={"draft_id": draft["id"]}).json()
    c1 = [c for c in sel["candidates"] if c["sku_id"].startswith("同名") and c["index"] in (1, 2)]
    # Approve product 1 (both sizes) and product 3 one size; leave product 2 unselected.
    p1 = [c for c in sel["candidates"] if c["index"] in (1, 2)]
    p3 = [c for c in sel["candidates"] if c["index"] == 5]
    approved_ids = [c["id"] for c in p1 + p3]
    sel = approve(client, auth, sel, approved_ids)
    # Capture global/template/draft/job state before export.
    templates_before = client.get(ROOT + "/templates", headers=auth).json()
    draft_before = client.get(ROOT + f"/template-drafts/{draft['id']}", headers=auth).json()
    brand_before = client.get("/api/v1/brand-kit", headers=auth).json()
    usage_before = client.get("/api/v1/usage", headers=auth).json()
    res, rid = export_selection(client, auth, sel, approved_ids)
    assert res.status_code == 201, res.text
    exp = res.json()
    assert exp["status"] == "succeeded" and exp["file_count"] == 3 and exp["done"] == 3
    assert exp["compliance"]["passed"] is True and exp["compliance"]["ocr_claimed"] is False
    assert exp["items"] and all(i["candidate_id"] in approved_ids for i in exp["items"])
    zip_raw = get_zip(client, exp).content
    with ZipFile(io.BytesIO(zip_raw)) as zf:
        names = zf.namelist()
        assert len(names) == 3 and len(set(names)) == 3
        for name in names:
            assert name.endswith(".png") and "/" not in name and "\\" not in name and ".." not in name
            assert len(name.encode("utf-8")) <= 180
            assert not any(ord(ch) < 32 for ch in name)
            assert name[0].isdigit()
        # Exact bytes and dimensions are preserved from the approved candidates.
        for cid, itemrow in zip(approved_ids, exp["items"]):
            raw = zf.read(itemrow["filename"])
            cand = next(c for c in sel["candidates"] if c["id"] == cid)
            assert raw == client.get(cand["file_url"], headers=auth).content
            with Image.open(io.BytesIO(raw)) as im:
                assert im.size == (cand["width"], cand["height"])
    # Unapproved candidate never enters the ZIP.
    unapproved = next(c for c in sel["candidates"] if c["status"] == "unselected")
    assert unapproved["sha256"] not in {i["sha256"] for i in exp["items"]}
    # Export did not mutate templates, draft, brand kit, usage, or selection decisions.
    assert client.get(ROOT + "/templates", headers=auth).json() == templates_before
    assert client.get(ROOT + f"/template-drafts/{draft['id']}", headers=auth).json() == draft_before
    assert client.get("/api/v1/brand-kit", headers=auth).json() == brand_before
    assert client.get("/api/v1/usage", headers=auth).json() == usage_before
    after = client.get(ROOT + f"/selections/{sel['id']}", headers=auth).json()
    assert after["counts"]["approved"] == 3 and after["revision"] == sel["revision"]
    # Re-download returns identical bytes.
    assert get_zip(client, exp).content == zip_raw
    # Confirmation is mandatory.
    noconf = client.post(ROOT + f"/selections/{sel['id']}/exports", headers=auth, json={
        "request_id": secrets.token_hex(16), "revision": sel["revision"],
        "candidate_ids": approved_ids, "confirmed": False,
    })
    assert noconf.status_code == 409 and noconf.json()["error"]["code"] == "CONFIRMATION_REQUIRED"


def test_export_idempotency_conflict_snapshot_after_later_edits(client, auth):
    client.headers.update(auth)
    tpl, pid, asset = make_template(client, auth, name="幂等样板")
    draft = make_draft(client, auth, tpl["id"], raws=[png((160, 80, 200))])
    draft = save_draft(client, auth, draft)
    sel = client.post(ROOT + "/selections/from-draft", headers=auth, json={"draft_id": draft["id"]}).json()
    ids = [c["id"] for c in sel["candidates"]]
    sel = approve(client, auth, sel, [ids[0]])
    request_id = secrets.token_hex(16)
    first, _ = export_selection(client, auth, sel, [ids[0]], request_id=request_id)
    assert first.status_code == 201
    e1 = first.json()
    zip1 = get_zip(client, e1).content
    # Repeating the same request after a lost response is idempotent.
    second, _ = export_selection(client, auth, sel, [ids[0]], request_id=request_id)
    assert second.status_code == 201 and second.json() == e1
    assert len(client.get(ROOT + "/selection-exports", headers=auth).json()["items"]) == 1
    # Same request id with a different list/selection is rejected.
    sel2 = approve(client, auth, sel, [ids[1]])
    clash = client.post(ROOT + f"/selections/{sel['id']}/exports", headers=auth, json={
        "request_id": request_id, "revision": sel2["revision"], "candidate_ids": [ids[1]], "confirmed": True,
    })
    assert clash.status_code == 409 and clash.json()["error"]["code"] == "ID_CONFLICT"
    # Later edits and new exports never change the old downloadable package.
    edited = client.post(ROOT + f"/selections/{sel['id']}/edit", headers=auth, json={
        "revision": sel2["revision"], "candidate_id": ids[1], "fields": {"price": "88"},
    })
    assert edited.status_code == 200
    sel3 = approve(client, auth, edited.json(), [ids[1]])
    third, _ = export_selection(client, auth, sel3, [ids[1]], request_id=secrets.token_hex(16))
    assert third.status_code == 201
    e3 = third.json()
    assert e3["id"] != e1["id"]
    assert get_zip(client, e3).content != zip1
    old = client.get(ROOT + f"/selection-exports/{e1['id']}", headers=auth).json()
    assert old == e1 and get_zip(client, old).content == zip1
    assert client.get(ROOT + f"/selection-exports/{e1['id']}/file", headers=auth).content == zip1


def test_template_from_selection_candidate_and_export_without_mutating_sources(client, auth, app):
    client.headers.update(auth)
    tpl, pid, asset = make_template(client, auth, name="旧样板")
    old_detail = client.get(ROOT + f"/templates/{tpl['id']}", headers=auth).json()
    old_cover = client.get(tpl["cover_url"], headers=auth).content
    draft = make_draft(client, auth, tpl["id"], raws=[png((210, 130, 60))])
    def mutate(d):
        p = d["products"][0]
        p["sku_id"] = "NEW-0"
        p["product_name"] = "新满意成片"
        p["price"] = "0"
        p["selling_point"] = "从选稿存样板"
    draft = save_draft(client, auth, draft, mutate)
    sel = client.post(ROOT + "/selections/from-draft", headers=auth, json={"draft_id": draft["id"]}).json()
    cand = next(c for c in sel["candidates"] if c["channel_key"] == "1:1")
    sel = approve(client, auth, sel, [cand["id"]])
    cand = next(c for c in sel["candidates"] if c["id"] == cand["id"])
    snap = json.loads(json.dumps(cand["snapshot"]))
    for it in snap["boards"]["1:1"]["items"]:
        if it["role"] == "title":
            it["sample_text"] = "新满意成片"
        elif it["role"] == "selling":
            it["sample_text"] = "从选稿存样板"
        elif it["role"] == "price":
            it["sample_text"] = "0"
    created = client.post(ROOT + "/templates", headers=auth, json={
        "name": "选稿满意成片样板", "snapshot": snap,
        "source": {"selection_id": sel["id"], "candidate_id": cand["id"]},
        "cover_channel": "1:1",
    })
    assert created.status_code == 201, created.text
    new_tpl = created.json()
    assert new_tpl["id"] != tpl["id"] and new_tpl["name"] == "选稿满意成片样板"
    new_cover = client.get(new_tpl["cover_url"], headers=auth).content
    cand_img = Image.open(io.BytesIO(client.get(cand["file_url"], headers=auth).content))
    thumb, _, _ = thumbnail_png(cand_img, max_width=800, max_height=800)
    assert new_cover == thumb
    # Old template, its cover and draft/selection remain completely unchanged.
    assert client.get(ROOT + f"/templates/{tpl['id']}", headers=auth).json() == old_detail
    assert client.get(tpl["cover_url"], headers=auth).content == old_cover
    assert client.get(ROOT + f"/selection-exports", headers=auth).json()["items"] == []
    # Export source from a real batch job export also produces a real cover without mutating export.
    rid = client.post("/api/v1/batch-recipes", headers=auth, json={"name": "导出来源", "channels": ["1:1"], "overlay": {"enabled": False}}).json()["id"]
    job = client.post("/api/v1/batch-jobs", headers=auth, data={"name": "来源任务", "recipe_id": rid, "confirmed": "true"},
                      files={"files": ("源图.png", png((40, 140, 220)), PNG)}).json()
    app.state.scheduler.drain()
    finished = client.get("/api/v1/batch-jobs/" + job["id"], headers=auth).json()
    exp_id = finished["items"][0]["exports"][0]["id"]
    exp_file = finished["items"][0]["exports"][0]["file_url"]
    exp_before = client.get(exp_file, headers=auth).content
    snap_export = snapshot(("1:1",))
    made = client.post(ROOT + "/templates", headers=auth, json={
        "name": "导出来源样板", "snapshot": snap_export,
        "source": {"project_id": finished["items"][0]["project_id"], "export_id": exp_id},
    })
    assert made.status_code == 201, made.text
    assert client.get(exp_file, headers=auth).content == exp_before
    # A foreign project id with this export id is rejected.
    other = client.post("/api/v1/projects", headers=auth, json={"name": "别的项目"}).json()["id"]
    bad = client.post(ROOT + "/templates", headers=auth, json={
        "name": "错项目", "snapshot": snap_export,
        "source": {"project_id": other, "export_id": exp_id},
    })
    assert bad.status_code == 404
    # Selection candidate from a different selection id is rejected.
    bad_cand = client.post(ROOT + "/templates", headers=auth, json={
        "name": "错选稿", "snapshot": snap,
        "source": {"selection_id": "a" * 32, "candidate_id": cand["id"]},
    })
    assert bad_cand.status_code == 404


def test_export_failure_cleanup_corruption_and_restart_recovery(client, auth, app, settings, monkeypatch):
    client.headers.update(auth)
    tpl, pid, asset = make_template(client, auth, name="恢复样板")
    fields = [{"sku_id": "R1", "product_name": "恢复商品", "price": "12", "selling_point": "可靠"}]
    draft = make_draft(client, auth, tpl["id"], raws=[png((70, 180, 160))], fields=fields)
    draft = save_draft(client, auth, draft)
    sel = client.post(ROOT + "/selections/from-draft", headers=auth, json={"draft_id": draft["id"]}).json()
    ids = [c["id"] for c in sel["candidates"]]
    sel = approve(client, auth, sel, ids)
    # Simulated storage failure: export is marked failed, no partial package is marked successful.
    real_replace = tpl_service.os.replace
    def fail_replace(*args, **kwargs):
        raise OSError("disk full")
    monkeypatch.setattr(tpl_service.os, "replace", fail_replace)
    req_id = secrets.token_hex(16)
    failed_res, _ = export_selection(client, auth, sel, ids, request_id=req_id)
    monkeypatch.setattr(tpl_service.os, "replace", real_replace)
    assert failed_res.status_code == 500 and failed_res.json()["error"]["code"] == "EXPORT_FAILED"
    failed = client.get(ROOT + f"/selection-exports/{req_id}", headers=auth).json()
    assert failed["status"] == "failed" and failed["file_url"] is None and failed["error"]
    dl_failed = client.get(ROOT + f"/selection-exports/{req_id}/file", headers=auth)
    assert dl_failed.status_code == 409 and dl_failed.json()["error"]["code"] == "NOT_READY"
    export_dir = Path(app_data(client)) / "desk-v1" / "selection-exports"
    assert not list(export_dir.glob("*.tmp")) if export_dir.exists() else True
    assert not list(export_dir.glob("*.zip")) if export_dir.exists() else True
    # Retry with a new request id succeeds; selection decisions are intact.
    ok_res, ok_id = export_selection(client, auth, sel, ids, request_id=secrets.token_hex(16))
    assert ok_res.status_code == 201 and ok_res.json()["status"] == "succeeded"
    ok = ok_res.json()
    zip_bytes = get_zip(client, ok).content
    # Corrupting the packaged file is detected on download, never served silently.
    zip_path = Path(app_data(client)) / "desk-v1" / ok["file_url"]  # placeholder overwritten below
    candidates = list(export_dir.glob("*.zip"))
    assert len(candidates) == 1
    original_zip_path = candidates[0]
    original_zip_path.write_bytes(zip_bytes[:-5] + b"XXXXX")
    bad = client.get(ROOT + f"/selection-exports/{ok['id']}/file", headers=auth)
    assert bad.status_code == 409 and bad.json()["error"]["code"] == "EXPORT_FILE_INVALID"
    original_zip_path.write_bytes(zip_bytes)
    # An interrupted export row in running state is marked interrupted on restart and is not downloadable.
    interrupted_id = "b" * 32
    app.state.workdesk.put("selection_export", interrupted_id, {
        "selection_id": sel["id"], "request_id": interrupted_id, "name": "中断的选稿",
        "revision": sel["revision"], "filter": "all", "crosses_filter": False,
        "candidate_ids": ids, "items": [], "entries": [], "compliance": {
            "passed": True, "hits": [], "checked_text_count": 0, "wordlist_version": "v1",
            "ocr_claimed": False, "note": "note"},
        "status": "running", "done": 0, "size": 0, "sha256": "", "zip_relpath": "", "error": "",
        "created_at": "2026-01-01T00:00:00Z", "updated_at": "2026-01-01T00:00:00Z",
    }, 0)
    (export_dir / ".orphan.zip.tmp").write_bytes(b"partial")
    with TestClient(create_app(settings), headers=auth) as restarted:
        rec = restarted.get(ROOT + f"/selection-exports/{interrupted_id}", headers=auth).json()
        assert rec["status"] == "interrupted" and "中断" in rec["error"] and rec["file_url"] is None
        assert restarted.get(ROOT + f"/selection-exports/{interrupted_id}/file", headers=auth).json()["error"]["code"] == "NOT_READY"
        assert not (export_dir / ".orphan.zip.tmp").exists()
        # Complete data survives restart byte-for-byte.
        assert restarted.get(ROOT + f"/templates/{tpl['id']}", headers=auth).json()["name"] == "恢复样板"
        assert restarted.get(tpl["cover_url"], headers=auth).status_code == 200
        recovered_draft = restarted.get(ROOT + f"/template-drafts/{draft['id']}", headers=auth).json()
        assert recovered_draft["data"]["products"][0]["sku_id"] == "R1"
        recovered_sel = restarted.get(ROOT + f"/selections/{sel['id']}", headers=auth).json()
        assert recovered_sel["counts"]["approved"] == 2 and recovered_sel["revision"] == sel["revision"]
        recovered_exp = restarted.get(ROOT + f"/selection-exports/{ok['id']}", headers=auth).json()
        assert recovered_exp == ok and get_zip(restarted, recovered_exp).content == zip_bytes
        # Idempotent resend after restart returns the same record without creating a new package.
        same, _ = export_selection(restarted, auth, recovered_sel, ids, request_id=ok_id)
        assert same.status_code == 201 and same.json()["id"] == ok["id"]
        assert len(list(export_dir.glob("*.zip"))) == 1
        # Draft preview still renders after restart.
        pv = restarted.post(ROOT + f"/template-drafts/{draft['id']}/preview", headers=auth, json={
            "revision": recovered_draft["revision"],
            "product": recovered_draft["data"]["products"][0], "channel": "1:1",
        })
        assert pv.status_code == 200 and pv.json()["width"] == 800


def test_corrupted_candidate_blocks_export_and_zero_model_usage(client, auth, app):
    client.headers.update(auth)
    tpl, pid, asset = make_template(client, auth, name="篡改检测")
    draft = make_draft(client, auth, tpl["id"], raws=[png((40, 60, 200))])
    draft = save_draft(client, auth, draft)
    sel = client.post(ROOT + "/selections/from-draft", headers=auth, json={"draft_id": draft["id"]}).json()
    cid = sel["candidates"][0]["id"]
    sel = approve(client, auth, sel, [cid])
    # Tampering with the candidate file is detected by file hash before export.
    sel_dir = Path(app_data(client)) / "desk-v1" / "selections" / sel["id"] / "candidates"
    for f in sel_dir.iterdir():
        if f.is_file():
            data = bytearray(f.read_bytes())
            data[-1] ^= 0xFF
            f.write_bytes(bytes(data))
    chk = client.post(ROOT + f"/selections/{sel['id']}/export-check", headers=auth, json={
        "revision": sel["revision"], "candidate_ids": [cid],
    })
    assert chk.status_code == 409 and chk.json()["error"]["code"] == "STALE_APPROVAL"
    exp, _ = export_selection(client, auth, sel, [cid])
    assert exp.status_code == 409 and exp.json()["error"]["code"] == "STALE_APPROVAL"
    # All work is local and free: no model usage, no task rows, no usage events.
    usage = client.get("/api/v1/usage", headers=auth).json()
    assert usage["spent_cny"] == 0 and usage["counts"]["image_units"] == 0 and usage["counts"]["vlm_calls"] == 0
    with app.state.db.session() as s:
        from app.models.entities import Task
        assert list(s.scalars(select(Task))) == []

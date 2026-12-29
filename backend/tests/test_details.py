"""End-to-end checks for one editable product page, without any cloud models."""
from __future__ import annotations

import base64
import hashlib
import io
from uuid import uuid4
from zipfile import ZipFile

import pytest
from PIL import Image

from app.services import detail_pages as pages
from app.services.workdesk import Workdesk
from tests.test_stories import BASE, BRIEF, LISTING, finish, publish, put, quote, store, story  # noqa: F401

PAGES = BASE+"pages"
HISTORY = BASE+"page-exports"
OPTS = dict(revision=1, mode="both", format="png", cut=0)


def block(kind="hero", **values):
    defaults = dict(id=uuid4().hex, kind=kind, title="云间", height=61, layout="type")
    return {**defaults, **values}


@pytest.fixture
def case(client, auth):
    source = store(client, auth, "cover.png", "blue")
    ref = dict(key=source["key"], name=source["name"])
    photo = ref["key"]
    sections = [
        block(layout="poster", photo=photo, fit="fill", height=109, price=True, tag="CLOUD"),
        block("benefits", layout="right", photo=photo, body="雾面色彩\n弧形把手\n随行杯", title="轻松出行"),
        block("detail", layout="left", photo=photo, zoom=189, x=10, y=25, title="圆形杯盖"),
        block("scene", layout="stack", photo=photo, fit="fill", title="午后片刻", body="随行杯相伴"),
        block("specs", title="规格", body="品名｜随行杯\n容量：300 ml\n颜色|蓝色"),
        block("scene", layout="photo", hidden=True),
    ]
    doc = dict(name="杯子详情", sku="A1", width=750, theme="glacier", font="song",
               price="129", blocks=sections, photos=[ref])
    return PAGES+"/"+uuid4().hex, doc


def save(client, auth, case, revision=0):
    result = client.put(case[0], headers=auth, json=dict(page=case[1], revision=revision))
    assert result.status_code == 200, result.text
    return result.json()


def order(client, auth, case, **overrides):
    req = dict(OPTS, request_id=uuid4().hex, confirmed=True)
    req.update(overrides)
    plan = {k: req[k] for k in OPTS}
    planned = client.post(case[0]+"/check", headers=auth, json=plan)
    assert planned.status_code == 200, planned.text
    res = client.post(case[0]+"/exports", headers=auth, json=req)
    assert res.status_code == 202, res.text
    task = HISTORY+"/"+res.json()["id"]
    record = client.get(task, headers=auth).json()
    info = record["data"]
    assert info["status"] == "succeeded", info["error"]
    assert info["done"] == planned.json()["count"] and info["estimate"] == planned.json()
    download = client.get(task+"/file", headers=auth)
    assert download.status_code == 200 and len(download.content) == info["size"]
    assert download.headers["cache-control"] == "no-store"
    return req, record, download


@pytest.mark.parametrize("cut", [0, 714])
def test_whole_and_slices_identical_and_immutable(client, auth, case, cut):
    saved = save(client, auth, case)
    doc = saved["data"]
    summary = client.get(PAGES, headers=auth).json()["items"][0]
    assert summary["count"] == 5 and summary["width"] == 750
    req, record, result = order(client, auth, case, cut=cut)
    with ZipFile(io.BytesIO(result.content)) as archive:
        files = archive.namelist()
        assert len(files) == record["data"]["estimate"]["files"]
        whole = Image.open(io.BytesIO(archive.read(files[0])))
        assert whole.size == (750, summary["height"]) and whole.info.get("icc_profile")
        pieces = [Image.open(io.BytesIO(archive.read(name))) for name in files[1:]]
        if not cut:
            assert [p.height for p in pieces] == [818, 458, 458, 458, 458]
        else:
            assert all(p.height == cut for p in pieces[:-1])
        assert whole.tobytes() == b"".join(p.tobytes() for p in pieces)
    case[1]["price"] = "99"
    save(client, auth, case, 1)
    _, _, png = order(client, auth, case, revision=2, mode="long")
    changed = Image.open(io.BytesIO(png.content))
    assert whole.tobytes() != changed.tobytes()
    assert whole.tobytes()[750*818*3:] == changed.tobytes()[750*818*3:]
    # A lost response can be queried by its request id, even after later edits.
    repeat = client.post(case[0]+"/exports", headers=auth, json=req)
    assert repeat.status_code == 202 and repeat.json() == record
    old = HISTORY+"/"+req["request_id"]
    assert client.get(old+"/file", headers=auth).content == result.content
    assert client.get(old+"/snapshot", headers=auth).json() == doc
    assert len(client.get(HISTORY, headers=auth).json()["items"]) == 2
    assert client.post(case[0]+"/exports", headers=auth, json=dict(req, format="jpg")).status_code == 409
    key = doc["photos"][0]["key"]
    data = client.get(BASE+"sources/"+key, headers=auth).content
    assert hashlib.sha256(data).hexdigest() == key


def test_preview_and_jpeg_match_real_size(client, auth, case):
    _, doc = case
    doc.update(width=970, theme="ink", font="modern")
    doc["blocks"] = [block(layout="photo", photo=doc["photos"][0]["key"], height=130, fit="fill", zoom=120)]
    save(client, auth, case)
    preview = client.post(PAGES+"/preview", headers=auth, json=dict(
        width=970, theme="ink", font="modern", block=doc["blocks"][0]))
    info = preview.json()
    image = Image.open(io.BytesIO(base64.b64decode(info["jpeg"])))
    assert image.size == (900, 1170) and info["height"] == 1261
    _, _, file = order(client, auth, case, mode="long", format="jpg")
    assert file.headers["content-type"] == "image/jpeg"
    raw = Image.open(io.BytesIO(file.content))
    assert raw.size == (970, 1261) and raw.format == "JPEG" and raw.info.get("icc_profile")
    _, _, sliced = order(client, auth, case, mode="sections", format="jpg")
    with ZipFile(io.BytesIO(sliced.content)) as archive:
        assert len(archive.namelist()) == 1 and archive.read(archive.namelist()[0]) == file.content


@pytest.mark.parametrize("changes,code", [
    ({"title": "最好"}, "COMPLIANCE_BLOCKED"),
    ({"kind": "specs", "body": ""}, "MISSING_SPECS"),
    ({"title": "  "}, "MISSING_TEXT"),
    ({"body": "超长段落\n"*80}, "DETAIL_TEXT_LONG"),
    ({"hidden": True}, "EMPTY_PAGE"),
    ({"price": True}, "MISSING_PRICE"),
    ({"layout": "right"}, "MISSING_PHOTO"),
])
def test_incomplete_drafts_saved_but_not_printed(client, auth, case, changes, code):
    path, doc = case
    doc.update(price="", blocks=[block(**changes)])
    save(client, auth, case)
    for sub, req in [("check", OPTS), ("exports", dict(OPTS, confirmed=True, request_id=uuid4().hex))]:
        r = client.post(path+"/"+sub, headers=auth, json=req)
        assert r.status_code == 422 and r.json()["error"]["code"] == code, r.text
    assert not client.get(HISTORY, headers=auth).json()["items"]


def test_permissions_revision_and_limits(client, auth, case):
    path, doc = case
    assert client.get(PAGES).status_code == 401
    assert client.get(HISTORY).status_code == 401
    assert client.post(path+"/check", headers=auth, json=OPTS).status_code == 404
    saved = save(client, auth, case)
    assert save(client, auth, case) == saved
    req = dict(OPTS, request_id=uuid4().hex, confirmed=False)
    assert client.post(path+"/exports", json=req, headers=auth).status_code == 409
    for invalid in [dict(cut=1), dict(cut=320, mode="long"), dict(format="svg"), dict(revision="1")]:
        assert client.post(path+"/check", headers=auth, json={**OPTS, **invalid}).status_code == 422
    for change in [dict(photos=[]), dict(blocks=[block(photo="../bad")]), dict(blocks=[block()]*2),
                   dict(blocks=[block() for _ in range(13)]), dict(filename="test"), dict(width=4096)]:
        value = dict(page={**doc, **change}, revision=1)
        assert client.put(path, headers=auth, json=value).status_code == 422
    doc.update(width=1440, blocks=[block(height=145) for _ in range(12)])
    assert client.put(path, headers=auth, json=dict(page=doc, revision=0)).status_code == 409
    assert client.get(path, headers=auth).json() == saved
    save(client, auth, case, 1)
    assert client.post(path+"/check", headers=auth, json=OPTS).status_code == 409
    r = client.post(path+"/check", headers=auth, json=dict(OPTS, revision=2))
    assert r.json()["error"]["code"] == "PAGE_TOO_LARGE"


def test_reopening_interruption_failure_recovery(client, auth, case, app, settings):
    saved = save(client, auth, case)
    desk = app.state.workdesk
    req = pages.Publish(**OPTS, request_id=uuid4().hex, confirmed=True)
    row, created = pages.enqueue(desk, saved["id"], req)
    assert created and row["data"]["status"] == "queued"
    req.request_id = uuid4().hex
    assert pages.enqueue(desk, saved["id"], req) == (row, False)
    reopened = Workdesk(settings)
    assert reopened.get("detail", saved["id"]) == saved
    assert reopened.get("detail_export", row["id"])["data"]["status"] == "interrupted"
    assert client.get(HISTORY+"/"+row["id"]+"/file", headers=auth).status_code == 409
    row, _ = pages.enqueue(desk, saved["id"], req)
    key = saved["data"]["photos"][0]["key"]
    asset = desk.source_path(key)
    original = asset.read_bytes()
    asset.chmod(0o600)
    asset.write_bytes(b"changed")
    pages.run(desk, row["id"])
    rec = client.get(HISTORY+"/"+row["id"], headers=auth).json()["data"]
    assert rec["status"] == "failed" and "已发生变化" in rec["error"]
    asset.write_bytes(original)
    _, ok, _ = order(client, auth, case)
    pages.location(desk, ok["id"], pages.Export.model_validate(ok["data"])).unlink()
    assert client.get(HISTORY+"/"+ok["id"]+"/file", headers=auth).status_code == 404
    asset.unlink()
    assert client.post(case[0]+"/check", headers=auth, json=OPTS).status_code == 404
    assert client.get(case[0], headers=auth).json() == saved


def test_from_job_only_one_product_approved_words_and_original_facts(client, auth, app, story):
    two = store(client, auth, "two.png", "orange")
    two.update(sku_id="B2", product_name="橙色杯", facts="杯高 12 cm")
    story[1]["rows"].append(two)
    put(client, auth, story)
    job = finish(client, auth, app, publish(client, auth, story, quote(client, auth, story, "all")[0]))
    assert not any(item["task_id"] for item in job["items"])

    def pick(sku):
        return client.post(PAGES+"/from-job", headers=auth, json={"job": job["id"], "sku": sku})

    assert pick("other").status_code == 404
    first = pick("A1")
    assert first.status_code == 200, first.text
    first, second = first.json(), pick("B2").json()
    assert first["facts"] == BRIEF["facts"] and first["listing"] == LISTING
    assert first["price"] == "79" and second["listing"] is None
    assert second["facts"] == "杯高 12 cm" and second["name"] == "橙色杯"
    assert [p["kind"] for p in first["photos"]] == ["hero", "spec"]
    assert not {p["key"] for p in first["photos"]} & {p["key"] for p in second["photos"]}
    assert not app.state.workdesk.recent("listing")


def test_keep_product_below_heading_in_poster_without_changing_full_bleed():
    from app.services import detail_render as renderer
    doc = pages.Design(theme="glacier", width=750, font="modern")
    section = pages.Block.model_validate(block(layout="poster", title="蓝色的清晨", body="保留瓶盖", height=108))
    photo = Image.new("RGBA", (400, 400), (227, 16, 89, 255))
    image = renderer.render(doc, section, photo)
    _, area = renderer.regions(doc, section)
    _, start, _, height = renderer.measure(doc, section, area)
    pixels = list(image.crop((375, 0, 376, image.height)).get_flattened_data())
    assert pixels.index((227, 16, 89)) > start + height
    assert (227, 16, 89) not in pixels[:start+height]
    section.fit = "fill"
    cover = renderer.render(doc, section, photo)
    assert cover.getpixel((0, image.height - 1)) == (227, 16, 89)
    assert cover.getpixel((0, 0)) != image.getpixel((0, 0))


def test_media_tray_uses_small_authenticated_previews(client, auth, case):
    ref = case[1]["photos"][0]
    path = PAGES+"/photos/"+ref["key"]
    assert client.get(path).status_code == 401
    result = client.get(path, headers=auth)
    assert result.status_code == 200
    assert result.headers["cache-control"] == "no-store"
    with Image.open(io.BytesIO(result.content)) as image:
        assert image.format == "PNG" and max(image.size) == 240
        assert image.mode == "RGBA"
    assert client.get(PAGES+"/photos/"+"0"*64, headers=auth).status_code == 404
    assert client.get(PAGES+"/photos/bad.png", headers=auth).status_code == 422

def test_export_srgb_is_reproducible_across_clock_ticks(monkeypatch):
    from PIL import ImageCms
    from app.services import images

    raw = ImageCms.ImageCmsProfile(ImageCms.createProfile("sRGB")).tobytes()
    assert raw[36:40] == b"acsp"
    stamp = bytearray(raw)
    original_profile = ImageCms.ImageCmsProfile

    class SimulatedProfile:
        def __init__(self, _profile):
            pass

        def tobytes(self):
            return bytes(stamp)

    monkeypatch.setattr(images.ImageCms, "ImageCmsProfile", SimulatedProfile)
    stamp[35] = 17
    first = images._srgb_icc_profile()
    stamp[35] = 18
    second = images._srgb_icc_profile()
    assert first and first == second
    assert first[:24] == raw[:24] and first[36:] == raw[36:]
    assert original_profile(io.BytesIO(first)).profile.xcolor_space.strip() == "RGB"
    stamp[84] = 1
    assert images._srgb_icc_profile() == bytes(stamp)

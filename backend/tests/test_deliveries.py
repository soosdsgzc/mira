"""Local delivery contract, actual images and ZIP contents. No network or account needed."""
from __future__ import annotations

import csv
import hashlib
import io
import json
import threading
from zipfile import ZipFile

import pytest
from PIL import Image
from pydantic import ValidationError

from app.core.timeutil import new_id
from app.services import deliveries as flow, delivery_layout as layout, delivery_packages as packs, templates
from app.services.delivery_types import DeliveryConfirm, DeliverySettings, NewDelivery
from app.services.workdesk import Workdesk

BASE = "/api/v1/studio-batch/"
JOBS = BASE + "deliveries"
A = {"name": "方形", "width": 200, "height": 200}
B = {"name": "竖版", "width": 150, "height": 200}


@pytest.fixture
def ui(client, auth):
    client.headers.update(auth)
    return client


def decide(c, sel, ids, status="approved"):
    return c.put(BASE + "selections/" + sel["id"] + "/decisions", json={
        "revision": sel["revision"], "decisions": [{"candidate_id": i, "status": status} for i in ids],
    }).raise_for_status().json()


def example(c, count=3):
    job = c.post(BASE + "campaigns", json={"request_id": new_id(), "name": "上新", "source": "example"}
                 ).raise_for_status().json()
    data = c.get(BASE+"campaigns/"+job["campaign_id"]).raise_for_status().json()
    sel = c.get(BASE+"selections/"+data["selection_id"]).raise_for_status().json()
    ids = [f["id"] for f in data["frames"]]
    return decide(c, sel, ids[:count]) if count else sel


def request(sel, **settings):
    return {"selection_id": sel["id"], "revision": sel["revision"], "request_id": new_id(),
            "candidate_ids": [c["id"] for c in sel["candidates"] if c["status"] == "approved"],
            "settings": {"targets": [A, B], **settings}}


def endpoint(rec):
    return JOBS + "/" + rec["id"]


def read(c, job):
    return c.get(endpoint(job)).raise_for_status().json()


def check(c, data, status="ready"):
    first = c.post(JOBS, json=data).raise_for_status().json()
    assert first["status"] == "queued"
    rec = read(c, first)
    assert rec["status"] == status, rec["error"]
    return rec


def sign(rec):
    return {"proof": rec["proof"], "confirmed": True, "accept_warnings": True}


def pack(c, rec):
    pending = c.post(endpoint(rec)+"/confirm", json=sign(rec)).raise_for_status().json()
    assert pending["status"] == "packing"
    result = read(c, rec)
    assert result["status"] == "succeeded", result["error"]
    return result


def verify_zip(c, meta, items):
    assert c.get(BASE + "delivery-files/" + meta["id"]).json() == meta
    res = c.get(meta["file_url"]).raise_for_status()
    assert res.headers["content-type"] == "application/zip"
    raw = res.content
    assert hashlib.sha256(raw).hexdigest() == meta["sha256"] and len(raw) == meta["size"]
    group = [i for i in items if not meta["product"] or meta["product"] == i["product"]]
    with ZipFile(io.BytesIO(raw)) as z:
        assert z.testzip() is None
        assert len(z.namelist()) == len(group) + 1 == meta["count"] + 1
        rows = list(csv.DictReader(io.StringIO(z.read(packs.MANIFEST).decode("utf-8-sig"))))
        assert len(rows) == len(group)
        for info, entry in zip(group, rows, strict=True):
            assert entry["文件路径"] == info["folder"] + "/" + info["filename"]
            content = z.read(entry["文件路径"])
            assert len(content) == int(entry["文件字节"]) == info["size"]
            assert entry["成片SHA256"] == hashlib.sha256(content).hexdigest() == info["sha256"]
            assert entry["原稿SHA256"] == info["source_sha256"]
            with Image.open(io.BytesIO(content)) as pic:
                pic.load()
                assert pic.size == (int(entry["宽"]), int(entry["高"])) == (info["width"], info["height"])
                assert pic.format == layout.FORMATS[entry["格式"].lower()]
    return raw


def test_happy_path_and_independent_downloads(ui):
    sel = example(ui)
    data = request(sel)
    rec = check(ui, data)
    assert rec["products"] == 3 and rec["total"] == rec["done"] == len(rec["items"]) == 6
    assert rec["compliance"]["passed"] and not rec["files"]
    assert not any("relpath" in s for s in (json.dumps(rec), ui.get(JOBS).text))
    assert ui.post(JOBS, json=data).json() == rec
    proof = ui.get(endpoint(rec)+"/images/2").raise_for_status().content
    assert ui.get(endpoint(rec)+"/images/7").status_code == 404
    done = pack(ui, rec)
    assert ui.post(endpoint(rec)+"/confirm", json=sign(rec)).json() == done
    assert ui.post(JOBS, json=data).json() == done and len(ui.get(JOBS).json()["items"]) == 1
    assert len(done["files"]) == 4
    for f in done["files"]:
        verify_zip(ui, f, done["items"])
    assert ui.get(endpoint(rec)+"/images/2").content == proof
    assert ui.get(BASE+"selections/"+sel["id"]).json() == sel
    assert ui.post(endpoint(rec)+"/cancel").json() == done
    assert ui.get(JOBS+"?limit=1&offset=1").json() == {"items": [], "more": False}
    assert ui.post(JOBS, json={**data, "candidate_ids": data["candidate_ids"][:1]}).status_code == 409


def test_all_delivery_routes_are_private(client):
    uid = new_id()
    for path, method in (("", "get"), ("", "post"), ("/"+uid, "get"), (f"/{uid}/images/1", "get"),
                         (f"/{uid}/confirm", "post"), (f"/{uid}/cancel", "post")):
        assert getattr(client, method)(JOBS + path).status_code == 401
    for suffix in ("", "/file"):
        assert client.get(BASE+"delivery-files/"+uid+suffix).status_code == 401


@pytest.mark.parametrize("settings", [
    {"format": "zip"}, {"format": "jpg", "transparent": True}, {"targets": []},
    {"targets": [A, {**A, "name": "重复"}]}, {"targets": [{**B, "name": "a/b"}]},
    {"targets": [{**A, "name": " "}]}, {"targets": [{**B, "width": 63}]},
    {"targets": [{**A, "height": 4097}]}, {"targets": [{**A, "height": True}]},
    {"x": -1}, {"y": 1.01}, {"x": float("nan")}, {"limit_kb": 20001},
    {"paper": "white"}, {"filename": "../wrong"}, {"quality": 59}, {"transparent": "false"},
])
def test_settings_fail_closed(settings):
    with pytest.raises(ValidationError):
        DeliverySettings.model_validate({"targets": [A], **settings})


def test_no_unreviewed_and_no_client_paths(ui):
    sel = example(ui, count=1)
    data = request(sel)
    extra = sel["candidates"][1]["id"]
    bad = [[extra], [*data["candidate_ids"], extra], [new_id()]]
    for ids in bad:
        assert ui.post(JOBS, json={**data, "candidate_ids": ids}).status_code == 409
    for patch in ({"request_id": "wrong"}, {"candidate_ids": []}, {"candidate_ids": data["candidate_ids"]*2},
                  {"file_url": "file:///tmp/target"}, {"relpath": "../../foo"}, {"revision": True}):
        assert ui.post(JOBS, json={**data, **patch}).status_code == 422
    assert ui.get(JOBS).json()["items"] == []
    assert ui.get(BASE + "delivery-files/"+new_id()+"/file").status_code == 404
    assert ui.get(BASE + "delivery-files/not-a-key/file").status_code == 422
    assert ui.get(JOBS+"/"+new_id()).status_code == 404
    assert ui.get(JOBS+"?offset=-1").status_code == 422
    assert ui.post(JOBS, json={**data, "selection_id": new_id()}).status_code == 404


def test_subset_does_not_relax_legacy_export_or_change_decisions(ui):
    sel = example(ui)
    data = request(sel, targets=[B], format="png", transparent=True)
    data["candidate_ids"] = data["candidate_ids"][1:2]
    old = {k: data[k] for k in ("candidate_ids", "revision")}
    assert ui.post(BASE+"selections/"+sel["id"]+"/export-check", json=old).status_code == 409
    rec = pack(ui, check(ui, data))
    assert rec["products"] == rec["total"] == len(rec["files"]) == 1
    assert rec["items"][0]["original_index"] == 2 and rec["items"][0]["sku"] == "EX-02"
    verify_zip(ui, rec["files"][0], rec["items"])
    assert ui.get(BASE+"selections/"+sel["id"]).json()["counts"]["approved"] == 3


def test_warn_before_crop_and_upscale(ui):
    record = check(ui, request(example(ui, 1), targets=[{**B, "width": 900}], fit="cover", x=.1))
    assert set(record["items"][0]["warnings"]) >= {"upscale", "crop"}
    url = endpoint(record)+"/confirm"
    for patch, code in [({"proof": "a"*64}, "PROOF_CHANGED"), ({"confirmed": False}, "CONFIRMATION_REQUIRED"),
                        ({"accept_warnings": False}, "WARNINGS_UNCONFIRMED")]:
        res = ui.post(url, json={**sign(record), **patch})
        assert res.status_code == 409 and res.json()["error"]["code"] == code
    assert ui.post(url, json={**sign(record), "confirmed": 1}).status_code == 422
    assert read(ui, record)["files"] == []
    pack(ui, record)


def test_approval_is_not_reused_when_changed(ui):
    sel = example(ui)
    data = request(sel)
    ready = check(ui, data)
    decide(ui, sel, [sel["candidates"][0]["id"]], "rejected")
    res = ui.post(endpoint(ready)+"/confirm", json=sign(ready))
    assert res.status_code == 409 and res.json()["error"]["code"] == "REVISION_CONFLICT"
    assert ui.post(JOBS, json={**data, "request_id": new_id()}).status_code == 409
    assert read(ui, ready)["files"] == []


@pytest.mark.parametrize("fmt", ["png", "webp", "jpg"])
def test_limit_blocks_instead_of_silent_downsize(ui, fmt):
    data = request(example(ui, 1), format=fmt, limit_kb=1, targets=[{**A, "width": 700, "height": 700}])
    job = check(ui, data, "blocked")
    item = job["items"][0]
    assert item["width"] == 700 and item["size"] > 1024 and item["error"]
    assert item["quality"] == (None if fmt == "png" else 60)
    assert job["blocked"] == 1 and not job["files"]
    response = ui.post(endpoint(job)+"/confirm", json=sign(job))
    assert response.status_code == 422 and response.json()["error"]["code"] == "DELIVERY_BLOCKED"
    data["settings"]["limit_kb"] = 2048
    job2 = check(ui, {**data, "request_id": new_id()})
    done = pack(ui, job2)
    verify_zip(ui, done["files"][0], done["items"])
    assert ui.get(JOBS+"?limit=1").json()["more"] and ui.get(JOBS+"?offset=1").json()["items"][0]["id"] == job["id"]


def test_actual_alpha_padding_crop_and_exact_png():
    src = Image.new("RGBA", (200, 100), (100, 66, 0, 170))
    src.paste((0, 150, 80, 255), (100, 0, 200, 100))
    src.putpixel((0, 0), (200, 20, 2, 0))

    def convert(spec=A, **params):
        s = DeliverySettings(targets=[spec], format="png", **params)
        return Image.open(io.BytesIO(layout.encode_target(src, s.targets[0], s)[0])).convert("RGBA")

    assert convert({**A, "height": 100}, transparent=True).tobytes() == src.tobytes()
    assert convert(transparent=True).getpixel((10, 20))[-1] == 0
    assert convert(paper="#009501").getpixel((10, 20)) == (0, 149, 1, 255)
    assert convert(fit="cover", x=1).getpixel((75, 80)) == (0, 150, 80, 255)
    assert convert(fit="cover", x=0).getpixel((75, 80)) != (0, 150, 80, 255)


@pytest.mark.parametrize("cell", ["+=x", "=-2", "  @X", "-A1", "\r\n=EXEC()", "\ufeff＋ABC", "　＠payload"])
def test_csv_neutralizes_formula_prefixes(cell):
    value = layout.csv_cell(cell)
    assert value.startswith("'") and "\r" not in value and "\n" not in value


def test_restart_during_check_while_ready_and_after_success(ui, app, settings):
    desk = app.state.workdesk
    data = request(example(ui, 1))
    queued, spawn = flow.enqueue(desk, NewDelivery.model_validate(data))
    assert spawn and queued.status == "queued"
    tmp = desk.sandbox.ensure_dir(packs.FOLDER) / f".{queued.id}-0.part"
    tmp.write_bytes(b"unfinished")
    other = tmp.with_name("unrelated.part")
    other.write_bytes(b"keep")
    reopened = Workdesk(settings)
    assert flow.detail(reopened, queued.id).status == "interrupted" and not tmp.exists() and other.is_file()
    flow.execute(desk, queued.id)
    assert flow.detail(desk, queued.id).status == "interrupted"
    ready = check(ui, {**data, "request_id": new_id()})
    assert flow.detail(Workdesk(settings), ready["id"]).proof == ready["proof"]
    done = pack(ui, ready)
    sample = verify_zip(ui, done["files"][0], done["items"])
    reopened = Workdesk(settings)
    assert flow.detail(reopened, ready["id"]).status == "succeeded"
    assert packs.download(reopened, done["files"][0]["id"])[1].read_bytes() == sample


def test_template_gallery_same_sku_and_csv_protection(ui, auth):
    from tests.test_templates_selection import make_selection, png
    fields = [
        dict(sku_id="　=ITEM", product_name="早春系列", price="0", selling_point="清淡"),
        dict(sku_id="=ITEM", product_name="初夏系列", price="49", selling_point="木香"),
    ]
    raw = [png((64, 40, 220)), png((40, 110, 60))]
    selection, *_ = make_selection(ui, auth, None, raws=raw, fields=fields)
    sel = decide(ui, selection, [c["id"] for c in selection["candidates"]])
    doc = check(ui, request(sel, targets=[A], format="webp"))
    assert doc["products"] == 1
    assert all("price" in i["warnings"] for i in doc["items"])
    files = pack(ui, doc)["files"]
    assert len(files) == 1
    raw_zip = verify_zip(ui, files[0], doc["items"])
    with ZipFile(io.BytesIO(raw_zip)) as z:
        rows = list(csv.DictReader(io.StringIO(z.read(packs.MANIFEST).decode("utf-8-sig"))))
        assert all(r["SKU"] == "'=ITEM" for r in rows)
        assert {r["价格"] for r in rows} == {"0", "49"}


def test_template_recheck_draft_revision_and_editable_copy(ui, auth):
    from tests.test_templates_selection import make_selection, save_draft
    selection, draft, *_ = make_selection(ui, auth, None, fields=[
        {"sku_id": "AX", "product_name": "香氛", "price": "29", "selling_point": "全网最低 限时抢"},
    ])
    sel = decide(ui, selection, [c["id"] for c in selection["candidates"]])
    data = request(sel, targets=[A])
    record = check(ui, data, status="blocked")
    assert not record["compliance"]["passed"] and record["compliance"]["ocr_claimed"] is False
    assert record["blocked"] == len(record["items"])
    assert any(h["term"] == "全网最低" for h in record["compliance"]["hits"])
    assert ui.post(endpoint(record)+"/confirm", json=sign(record)).status_code == 422
    save_draft(ui, auth, draft, lambda d: d["products"][0].update(price="30"))
    assert ui.post(JOBS, json={**data, "request_id": new_id()}).json()["error"]["code"] == "DRAFT_CHANGED"


def test_completed_batch_job_import_uses_existing_images(ui, app):
    from tests.test_templates_selection import png
    rid = ui.post("/api/v1/batch-recipes", json={
        "name": "历史批次", "channels": ["1:1", "3:4"], "overlay": {"enabled": False},
    }).json()["id"]
    job = ui.post("/api/v1/batch-jobs", data={
        "name": "旧任务", "recipe_id": rid, "confirmed": "true",
    }, files={"files": ("B001.png", png(), "image/png")}).raise_for_status().json()
    app.state.scheduler.drain()
    sel = ui.post(BASE+"selections/from-job", json={"job_id": job["id"]}).raise_for_status().json()
    assert sel["total"] == 2 and sel["source_kind"] == "batch_job"
    before = ui.get("/api/v1/batch-jobs/"+job["id"]).json()
    approved = decide(ui, sel, [sel["candidates"][1]["id"]])
    done = pack(ui, check(ui, request(approved, format="png")))
    verify_zip(ui, done["files"][0], done["items"])
    assert done["products"] == 1 and done["total"] == 2 and done["items"][0]["sku"] == "B001"
    assert ui.get("/api/v1/batch-jobs/"+job["id"]).json() == before


def test_duplicate_and_missing_sku_are_not_silently_merged(ui):
    from tests.test_campaign_edits import create, upload
    pic = Image.new("RGBA", (130, 190), (220, 80, 0, 150))
    ref = upload(ui, pic)
    event = create(ui, source="uploads", files=[ref, ref])
    sel = ui.get(BASE+"selections/"+event["selection_id"]).json()
    approved = decide(ui, sel, [f["id"] for f in event["frames"]])
    pre = check(ui, request(approved, targets=[A]))
    assert pre["products"] == 2
    assert all({"sku", "flatten"} <= set(i["warnings"]) for i in pre["items"])
    assert len({i["folder"] for i in pre["items"]}) == 2
    done = pack(ui, pre)
    verify_zip(ui, done["files"][0], done["items"])


def test_approval_recheck_does_not_trust_client_or_changed_files(ui, app):
    desk = app.state.workdesk
    sel = example(ui, 1)
    data = request(sel)
    ready = check(ui, data)
    source = desk.get("campaign_selection", sel["id"])["data"]["candidates"][0]["relpath"]
    path = templates._rel_path(desk, source)
    path.chmod(0o600)
    path.write_bytes(b"changed")
    response = ui.post(endpoint(ready)+"/confirm", json=sign(ready))
    assert response.status_code == 409 and response.json()["error"]["code"] == "STALE_APPROVAL"
    assert ui.get(endpoint(ready)+"/images/1").status_code == 409
    failed = check(ui, {**data, "request_id": new_id()}, "failed")
    assert failed["error_code"] == "STALE_APPROVAL" and not failed["files"]


def test_correct_snapshot_survives_later_repricing_and_tamper_detected(ui, app):
    from tests.test_campaign_edits import save
    approved = example(ui, 1)
    src = ui.get(BASE+"campaigns/"+approved["source_id"]).json()
    ready = check(ui, request(approved))
    done = pack(ui, ready)
    file = done["files"][0]
    raw = verify_zip(ui, file, done["items"])
    save(ui, src, dict(kind="batch", ids=ready["candidate_ids"], price_mode="set", value="83"))
    assert verify_zip(ui, file, done["items"]) == raw
    assert ui.get(endpoint(done)+"/images/1").is_success
    path = packs.archive(app.state.workdesk, file["id"])
    path.write_bytes(b"not a zip")
    assert ui.get(file["file_url"]).status_code == 409
    assert ui.get(endpoint(done)+"/images/1").status_code == 409
    path.unlink()
    assert ui.get(file["file_url"]).status_code == 404


def test_duplicate_confirm_under_contention(ui, app):
    from concurrent.futures import ThreadPoolExecutor
    job = check(ui, request(example(ui, 1)))
    desk = app.state.workdesk
    body = DeliveryConfirm.model_validate(sign(job))
    wait = threading.Barrier(3)

    def approve():
        wait.wait(timeout=5)
        return flow.confirm(desk, job["id"], body)[1]

    with ThreadPoolExecutor(max_workers=3) as pool:
        started = list(pool.map(lambda _: approve(), range(3)))
    assert sum(started) == 1
    flow.execute(desk, job["id"], packing=True)
    reread = read(ui, job)
    flow.execute(desk, job["id"], packing=True)
    assert read(ui, job) == reread and len(reread["files"]) == 1


@pytest.mark.parametrize("failure", ["changed", "cancel", "disk", "crash"])
def test_atomic_publish_or_no_packages(ui, app, monkeypatch, failure):
    desk = app.state.workdesk
    job = check(ui, request(example(ui, 2)))
    real = layout.encoded_match
    called = 0

    def fault(*args):
        nonlocal called
        called += 1
        if called == 3:
            if failure == "changed":
                return b"tampered"
            if failure == "cancel":
                flow.cancel(desk, job["id"])
            if failure == "disk":
                raise OSError(28, "test")
            if failure == "crash":
                raise RuntimeError("secret must not be exposed")
        return real(*args)
    monkeypatch.setattr(layout, "encoded_match", fault)
    ui.post(endpoint(job)+"/confirm", json=sign(job)).raise_for_status()
    result = read(ui, job)
    assert result["status"] == ("cancelled" if failure == "cancel" else "failed")
    assert "secret" not in result["error"]
    assert not result["files"] and not desk.recent("delivery_file")
    assert list((desk.root / "delivery-zips").iterdir()) == []


def test_cancelled_queue_cannot_resume_without_new_request(ui, app):
    desk = app.state.workdesk
    data = request(example(ui, 1))
    first, _ = flow.enqueue(desk, NewDelivery.model_validate(data))
    cancelled = ui.post(endpoint({"id": first.id})+"/cancel").json()
    assert cancelled["status"] == "cancelled"
    flow.execute(desk, first.id)
    assert ui.post(JOBS, json=data).json() == cancelled
    assert ui.get(endpoint(cancelled)+"/images/1").status_code == 409
    assert ui.post(endpoint(cancelled)+"/confirm", json={
        "proof": "0"*64, "confirmed": True,
    }).status_code == 409


def test_orphan_recovery_needs_both_hardlink_and_missing_db_reference(ui, app, settings):
    desk = app.state.workdesk
    done = pack(ui, check(ui, request(example(ui, 2))))
    directory = desk.root / "delivery-zips"
    assert not list(directory.glob(".*.part"))
    committed = done["files"][0]["id"]
    package = packs.archive(desk, committed)
    witness = directory / f".{done['id']}-0-{committed}.part"
    witness.hardlink_to(package)
    uncommitted, other = new_id(), new_id()
    abandoned = directory / f".{new_id()}-1-{uncommitted}.part"
    abandoned.write_bytes(b"incomplete")
    orphan = packs.archive(desk, uncommitted)
    orphan.hardlink_to(abandoned)
    decoy = directory / f".{new_id()}-2-{other}.part"
    decoy.write_bytes(b"other")
    independent = packs.archive(desk, other)
    independent.write_bytes(b"do not touch")
    reopened = Workdesk(settings)
    assert not any(p.exists() for p in (abandoned, witness, decoy, orphan))
    assert independent.read_bytes() == b"do not touch"
    assert packs.download(reopened, committed)[1] == package
    verify_zip(ui, done["files"][0], done["items"])


def test_partial_publish_rolled_back_on_write_failure(ui, app, monkeypatch):
    desk = app.state.workdesk
    ready = check(ui, request(example(ui, 2)))
    original = desk.put

    def fail(kind, *args, **kwargs):
        if kind == "delivery_file":
            raise OSError("injected")
        return original(kind, *args, **kwargs)

    with monkeypatch.context() as patch:
        patch.setattr(desk, "put", fail)
        flow.confirm(desk, ready["id"], DeliveryConfirm(proof=ready["proof"], confirmed=True, accept_warnings=True))
        flow.execute(desk, ready["id"], packing=True)
    failed = flow.detail(desk, ready["id"])
    assert failed.status == "failed" and not failed.files and "injected" not in failed.error
    assert not list((desk.root / "delivery-zips").iterdir())

"""Regression checks for the 0.4.4 independent review rework (templates, selection, export)."""
from __future__ import annotations

import contextlib
import hashlib
import io
import json
import secrets
import threading
import time
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from zipfile import ZipFile

import pytest
from fastapi.testclient import TestClient
from PIL import Image, ImageDraw

from app.core.errors import AppError
from app.core.timeutil import new_id
from app.main import create_app
from app.services import templates as tpl_service
from app.services.template_models import (
    DecisionsUpdate,
    SelectionEdit,
    SelectionExportRequest,
    SelectionFromDraft,
    SelectionFromJob,
    TemplateItem,
)
from app.services.template_render import (
    _layout_item,
    render_board,
    role_for_name,
)
from tests.test_templates_selection import (
    ROOT,
    approve,
    board,
    export_selection,
    get_zip,
    item,
    make_draft,
    make_selection,
    make_template,
    png,
    save_draft,
    snapshot,
    stage,
    upload_project_asset,
)


def data_dir(client) -> Path:
    return Path(client.app.state.settings.data_dir)


def make_job(client, auth, app, channels=("1:1",), files=1):
    rid = client.post("/api/v1/batch-recipes", headers=auth, json={
        "name": "批量选稿回归", "channels": list(channels), "overlay": {"enabled": False},
    }).json()["id"]
    payload = [
        ("files", (f"SKU0{i+1}.png", png((40 + i * 30, 120, 190 - i * 20)), "image/png"))
        for i in range(files)
    ]
    job = client.post("/api/v1/batch-jobs", headers=auth, data={
        "name": "回归批次", "recipe_id": rid, "confirmed": "true",
    }, files=payload).json()
    app.state.scheduler.drain()
    return client.get("/api/v1/batch-jobs/" + job["id"], headers=auth).json()


def test_job_selection_is_locked_original_noop_keeps_bytes_and_real_edit_is_refused(client, auth, app):
    client.headers.update(auth)
    job = make_job(client, auth, app, channels=("1:1", "3:4"), files=1)
    finished_exports = job["items"][0]["exports"]
    assert len(finished_exports) == 2
    sel = client.post(ROOT + "/selections/from-job", headers=auth, json={"job_id": job["id"]}).json()
    assert sel["total"] == 2
    ids = [c["id"] for c in sel["candidates"]]
    exports_by_channel = {e["channel_key"]: e for e in finished_exports}
    for candidate in sel["candidates"]:
        assert candidate["editable"] is False
        assert "锁定原片" in candidate["locked_reason"]
        assert candidate["board"]["items"] == []
        original = client.get(
            exports_by_channel[candidate["channel_key"]]["file_url"], headers=auth
        ).content
        assert client.get(candidate["file_url"], headers=auth).content == original
    approved = approve(client, auth, sel, ids)
    revision = approved["revision"]
    files_dir = data_dir(client) / "desk-v1" / "selections" / sel["id"] / "candidates"
    before = {p.name: hashlib.sha256(p.read_bytes()).hexdigest() for p in files_dir.iterdir() if p.is_file()}
    # No-op edit with the same/empty price must not redraw, reset, or change revision.
    same = client.post(ROOT + f"/selections/{sel['id']}/edit", headers=auth, json={
        "revision": revision, "candidate_id": ids[0], "fields": {"price": ""},
    })
    assert same.status_code == 200, same.text
    assert same.json()["revision"] == revision
    assert same.json()["counts"]["approved"] == 2
    after = {p.name: hashlib.sha256(p.read_bytes()).hexdigest() for p in files_dir.iterdir() if p.is_file()}
    assert after == before
    # A real edit on a locked original is refused with honest explanation, never a generic re-layout.
    for body in (
        {"fields": {"price": "¥19"}},
        {"fields": {"product_name": "改个名"}},
        {"media_key": stage(client, auth, png((9, 99, 199)), "new.png")["key"], "media_name": "new.png"},
    ):
        res = client.post(ROOT + f"/selections/{sel['id']}/edit", headers=auth, json={
            "revision": revision, "candidate_id": ids[0], **body,
        })
        assert res.status_code == 422 and res.json()["error"]["code"] == "NOT_EDITABLE"
        assert "锁定原片" in res.json()["error"]["message"]
        assert "原批次" in res.json()["error"]["message"]
    current = client.get(ROOT + f"/selections/{sel['id']}", headers=auth).json()
    assert current["revision"] == revision and current["counts"]["approved"] == 2
    # Locked originals still export byte-identical originals.
    exp_res, _ = export_selection(client, auth, current, ids)
    assert exp_res.status_code == 201, exp_res.text
    exp = exp_res.json()
    assert exp["file_count"] == 2
    with ZipFile(io.BytesIO(get_zip(client, exp).content)) as zf:
        names = zf.namelist()
        assert len(names) == 2
        expected = {hashlib.sha256(
            client.get(e["file_url"], headers=auth).content
        ).hexdigest() for e in finished_exports}
        assert {hashlib.sha256(zf.read(n)).hexdigest() for n in names} == expected


def test_template_noop_edit_keeps_all_approvals_and_removed_candidates_excluded(client, auth):
    client.headers.update(auth)
    tpl, pid, asset = make_template(client, auth, name="空操作样板")
    fields = [
        {"sku_id": "N1", "product_name": "一件", "selling_point": "卖点", "price": "19"},
        {"sku_id": "N2", "product_name": "二件", "selling_point": "卖点2", "price": "29"},
        {"sku_id": "N3", "product_name": "三件", "selling_point": "卖点3", "price": "39"},
    ]
    draft = make_draft(client, auth, tpl["id"], raws=[png((200, 80, 80)), png((80, 200, 80)), png((80, 80, 200))], fields=fields)
    draft = save_draft(client, auth, draft)
    sel = client.post(ROOT + "/selections/from-draft", headers=auth, json={"draft_id": draft["id"]}).json()
    ids = [c["id"] for c in sel["candidates"]]
    sel = approve(client, auth, sel, ids[:4])  # products 1 & 2, both sizes
    revision = sel["revision"]
    first = sel["candidates"][0]
    # fields={} / same price / same board are no-ops and must not reset approvals.
    noop_bodies = [
        {"fields": {}},
        {"fields": {"price": first["price"]}},
        {"fields": {"sku_id": first["sku_id"], "product_name": first["product_name"],
                    "selling_point": first["selling_point"], "price": first["price"]}},
        {"board": first["board"]},
    ]
    for body in noop_bodies:
        res = client.post(ROOT + f"/selections/{sel['id']}/edit", headers=auth, json={
            "revision": revision, "candidate_id": first["id"], **body,
        })
        assert res.status_code == 200, res.text
        current = res.json()
        assert current["revision"] == revision
        assert current["counts"] == sel["counts"]
        assert all(c["status"] == "approved" for c in current["candidates"] if c["id"] in ids[:4])
    # Board-only change resets only that channel of that product; other channel stays approved.
    changed = json.loads(json.dumps(first["board"]))
    changed["zoom"] = 1.35
    res = client.post(ROOT + f"/selections/{sel['id']}/edit", headers=auth, json={
        "revision": revision, "candidate_id": first["id"], "fields": {"price": first["price"]}, "board": changed,
    })
    assert res.status_code == 200, res.text
    after = res.json()
    by_id = {c["id"]: c for c in after["candidates"]}
    assert by_id[first["id"]]["status"] == "unselected"
    assert by_id[ids[1]]["status"] == "approved"
    assert by_id[ids[2]]["status"] == "approved" and by_id[ids[3]]["status"] == "approved"
    assert after["counts"]["approved"] == 3
    # Remove one product from the draft: 4 active candidates remain, 2 are moved to removed items only.
    latest_draft = client.get(ROOT + f"/template-drafts/{draft['id']}", headers=auth).json()
    d = json.loads(json.dumps(latest_draft["data"]))
    d["products"].pop(0)
    updated = save_draft(client, auth, latest_draft, lambda x: x.update(d))
    synced = client.post(ROOT + f"/selections/{sel['id']}/sync", headers=auth).json()
    assert synced["draft_revision"] == updated["revision"]
    assert synced["total"] == 4 and synced["removed_count"] == 2
    # Product 1's two channels are removed; product 2's two approvals stay, product 3 stays unselected.
    assert synced["counts"] == {"unselected": 2, "approved": 2, "needs_revision": 0, "rejected": 0}
    active_ids = {c["id"] for c in synced["candidates"] if c["available"]}
    removed = [c for c in synced["candidates"] if not c["available"]]
    assert len(removed) == 2 and all(c["id"] not in active_ids for c in removed)
    assert all(c["status"] == "unselected" for c in removed)
    # Removed items are visible in the candidate list for an explicit history view but cannot be approved.
    res = client.put(ROOT + f"/selections/{sel['id']}/decisions", headers=auth, json={
        "revision": synced["revision"],
        "decisions": [{"candidate_id": removed[0]["id"], "status": "approved", "note": ""}],
    })
    assert res.status_code == 422 and res.json()["error"]["code"] == "CANDIDATE_UNAVAILABLE"


def test_empty_channels_rejected_but_omitted_channels_uses_template_sizes(client, auth):
    client.headers.update(auth)
    tpl, pid, asset = make_template(client, auth, name="尺寸校验")
    media = stage(client, auth, png((30, 120, 200)), "x.png")
    product = {"media_key": media["key"], "media_name": "x.png"}
    empty = client.post(ROOT + "/template-drafts", headers=auth, json={
        "template_id": tpl["id"], "channels": [], "products": [product],
    })
    assert empty.status_code == 422
    omitted = client.post(ROOT + "/template-drafts", headers=auth, json={
        "template_id": tpl["id"], "products": [product],
    })
    assert omitted.status_code == 201 and omitted.json()["data"]["channels"] == ["1:1", "3:4"]
    subset = client.post(ROOT + "/template-drafts", headers=auth, json={
        "template_id": tpl["id"], "channels": ["1:1"], "products": [product],
    })
    assert subset.status_code == 201 and subset.json()["data"]["channels"] == ["1:1"]


def test_job_missing_or_corrupt_files_recover_on_sync_or_become_explicitly_unavailable(client, auth, app, monkeypatch):
    client.headers.update(auth)
    job = make_job(client, auth, app, channels=("1:1", "3:4"), files=1)
    exports_by_channel = {e["channel_key"]: e for e in job["items"][0]["exports"]}
    sel = client.post(ROOT + "/selections/from-job", headers=auth, json={"job_id": job["id"]}).json()
    ids = [c["id"] for c in sel["candidates"]]
    sel = approve(client, auth, sel, ids)
    exp0, _ = export_selection(client, auth, sel, ids)
    assert exp0.status_code == 201
    old_zip = get_zip(client, exp0.json()).content
    # Corrupt one candidate file and delete the other.
    row = app.state.workdesk.get("selection", sel["id"])
    by_id = {c["id"]: c for c in row["data"]["candidates"]}
    c1_path = app.state.workdesk.sandbox.resolve_rel("desk-v1/" + by_id[ids[0]]["relpath"])
    c2_path = app.state.workdesk.sandbox.resolve_rel("desk-v1/" + by_id[ids[1]]["relpath"])
    c1_path.write_bytes(c1_path.read_bytes()[:-3] + b"BAD")
    c2_path.unlink()
    synced = client.post(ROOT + f"/selections/{sel['id']}/sync", headers=auth).json()
    assert synced["counts"]["approved"] == 0 and synced["counts"]["unselected"] == 2
    for cid in ids:
        c = next(x for x in synced["candidates"] if x["id"] == cid)
        assert c["available"] is True and c["status"] == "unselected"
        assert "重新核对" in c["update_note"]
        channel = c["channel_key"]
        restored = client.get(c["file_url"], headers=auth)
        assert restored.status_code == 200
        assert restored.content == client.get(
            exports_by_channel[channel]["file_url"], headers=auth
        ).content
    # Re-approve, then make the original export file unavailable: sync must mark it missing, never approved.
    again = approve(client, auth, synced, ids)
    real_get_export = tpl_service.get_export_file

    def missing_export(db, settings, project_id, export_id):
        raise AppError(404, "FILE_MISSING", "原导出文件不存在")

    row = app.state.workdesk.get("selection", sel["id"])
    by_id = {c["id"]: c for c in row["data"]["candidates"]}
    app.state.workdesk.sandbox.resolve_rel("desk-v1/" + by_id[ids[0]]["relpath"]).unlink()
    monkeypatch.setattr(tpl_service, "get_export_file", missing_export)
    degraded = client.post(ROOT + f"/selections/{sel['id']}/sync", headers=auth).json()
    monkeypatch.setattr(tpl_service, "get_export_file", real_get_export)
    c = next(x for x in degraded["candidates"] if x["id"] == ids[0])
    assert c["available"] is False and c["status"] == "unselected"
    assert "无法从原导出恢复" in c["update_note"]
    assert degraded["counts"]["approved"] == 1  # only the intact second candidate remains approved
    # The old export record remains downloadable byte-for-byte after source files changed.
    old = client.get(ROOT + "/selection-exports/" + exp0.json()["id"], headers=auth).json()
    assert get_zip(client, old).content == old_zip
    # Approving the unavailable item is refused; exporting only the valid approved one still works.
    bad = client.put(ROOT + f"/selections/{sel['id']}/decisions", headers=auth, json={
        "revision": degraded["revision"],
        "decisions": [{"candidate_id": ids[0], "status": "approved", "note": ""}],
    })
    assert bad.status_code == 422
    valid_id = next(x["id"] for x in degraded["candidates"] if x["available"])
    res2, _ = export_selection(client, auth, degraded, [valid_id])
    assert res2.status_code == 201 and res2.json()["file_count"] == 1


def test_template_missing_file_recovers_on_sync_and_resets_approval(client, auth, app):
    client.headers.update(auth)
    tpl, pid, asset = make_template(client, auth, name="缺件恢复样板")
    draft = make_draft(client, auth, tpl["id"], raws=[png((20, 190, 110))])
    draft = save_draft(client, auth, draft)
    sel = client.post(ROOT + "/selections/from-draft", headers=auth, json={"draft_id": draft["id"]}).json()
    ids = [c["id"] for c in sel["candidates"]]
    approved = approve(client, auth, sel, ids)
    row = app.state.workdesk.get("selection", sel["id"])
    by_id = {c["id"]: c for c in row["data"]["candidates"]}
    path = app.state.workdesk.sandbox.resolve_rel("desk-v1/" + by_id[ids[0]]["relpath"])
    path.unlink()
    synced = client.post(ROOT + f"/selections/{sel['id']}/sync", headers=auth).json()
    recovered = next(c for c in synced["candidates"] if c["id"] == ids[0])
    assert recovered["status"] == "unselected" and recovered["available"] is True
    assert "已从可用源重新生成" in recovered["update_note"]
    restored = client.get(recovered["file_url"], headers=auth)
    assert restored.status_code == 200
    assert hashlib.sha256(restored.content).hexdigest() == recovered["sha256"]
    other = next(c for c in synced["candidates"] if c["id"] == ids[1])
    assert other["status"] == "approved"  # unaffected channel remains approved
    assert approved["counts"]["approved"] == 2


def test_concurrent_initial_selection_is_atomically_deduped_without_file_leaks(client, auth, app, monkeypatch):
    client.headers.update(auth)
    tpl, pid, asset = make_template(client, auth, name="并发样板")
    draft = make_draft(client, auth, tpl["id"], raws=[png((30, 80, 200))])
    draft = save_draft(client, auth, draft)
    desk, db = app.state.workdesk, app.state.db
    # Remove the process-local lock so the SQLite write transaction itself must dedupe.
    monkeypatch.setattr(tpl_service, "_source_lock", lambda *_: contextlib.nullcontext())
    barrier = threading.Barrier(3)

    def create_draft_selection():
        barrier.wait(timeout=5)
        return tpl_service.selection_from_draft(desk, SelectionFromDraft(draft_id=draft["id"]))["id"]

    with ThreadPoolExecutor(max_workers=3) as pool:
        results = [f.result(timeout=20) for f in [pool.submit(create_draft_selection) for _ in range(3)]]
    assert len(set(results)) == 1
    selection_id = results[0]
    files = [p for p in (data_dir(client) / "desk-v1" / "selections").rglob("*.png")]
    assert len(files) == 2  # one product × two channels, not 3 × 2 leaked files
    listed = client.get(ROOT + "/selections", headers=auth).json()["items"]
    assert sum(1 for s in listed if s["source_id"] == draft["id"]) == 1

    job = make_job(client, auth, app, channels=("1:1",), files=1)
    barrier2 = threading.Barrier(3)

    def create_job_selection():
        barrier2.wait(timeout=5)
        return tpl_service.selection_from_job(desk, db, SelectionFromJob(job_id=job["id"]))["id"]

    with ThreadPoolExecutor(max_workers=3) as pool:
        job_results = [f.result(timeout=20) for f in [pool.submit(create_job_selection) for _ in range(3)]]
    assert len(set(job_results)) == 1
    listed = client.get(ROOT + "/selections", headers=auth).json()["items"]
    assert sum(1 for s in listed if s["source_id"] == job["id"]) == 1
    # All candidates still resolve to existing files.
    sel = client.get(ROOT + f"/selections/{job_results[0]}", headers=auth).json()
    assert all(client.get(c["file_url"], headers=auth).status_code == 200 for c in sel["candidates"])


def test_concurrent_edit_same_target_keeps_winner_file_and_conflict_cleans_only_own_file(
    client, auth, app, monkeypatch
):
    client.headers.update(auth)
    tpl, pid, asset = make_template(client, auth, name="并发编辑样板")
    draft = make_draft(client, auth, tpl["id"], raws=[png((30, 190, 120))], channels=["1:1"])
    draft = save_draft(client, auth, draft)
    sel = client.post(ROOT + "/selections/from-draft", headers=auth, json={"draft_id": draft["id"]}).json()
    cid = sel["candidates"][0]["id"]
    desk, db = app.state.workdesk, app.state.db
    original = tpl_service._render_candidate_record
    barrier = threading.Barrier(2)
    count_lock = threading.Lock()
    seen: list[int] = []

    def wrapped(*args, **kwargs):
        result = original(*args, **kwargs)
        with count_lock:
            idx = len(seen)
            seen.append(idx)
        barrier.wait(timeout=8)
        if idx == 0:
            time.sleep(0.35)
        return result

    monkeypatch.setattr(tpl_service, "_render_candidate_record", wrapped)
    req = SelectionEdit(revision=sel["revision"], candidate_id=cid, fields={"price": "48"})

    def run():
        try:
            return tpl_service.edit_selection_candidate(desk, db, sel["id"], req), None
        except Exception as exc:  # noqa: BLE001
            return None, exc

    with ThreadPoolExecutor(max_workers=2) as pool:
        outcomes = [f.result(timeout=20) for f in [pool.submit(run) for _ in range(2)]]
    successes = [o[0] for o in outcomes if o[0] is not None]
    errors = [o[1] for o in outcomes if o[1] is not None]
    assert len(successes) == 1 and len(errors) == 1
    assert isinstance(errors[0], AppError) and errors[0].code == "REVISION_CONFLICT"
    final = client.get(ROOT + f"/selections/{sel['id']}", headers=auth).json()
    candidate = next(c for c in final["candidates"] if c["id"] == cid)
    assert candidate["price"] == "48" and candidate["status"] == "unselected"
    file_res = client.get(candidate["file_url"], headers=auth)
    assert file_res.status_code == 200
    assert hashlib.sha256(file_res.content).hexdigest() == candidate["sha256"]
    folder = data_dir(client) / "desk-v1" / "selections" / sel["id"] / "candidates"
    files = [p for p in folder.iterdir() if p.is_file()]
    assert len(files) == 2  # initial + winner; losing request removed only its own file
    assert any(hashlib.sha256(p.read_bytes()).hexdigest() == candidate["sha256"] for p in files)


def test_concurrent_sync_from_draft_keeps_winner_file_and_conflict_cleans_only_own_file(
    client, auth, app, monkeypatch
):
    client.headers.update(auth)
    tpl, pid, asset = make_template(client, auth, name="并发同步样板")
    draft = make_draft(client, auth, tpl["id"], raws=[png((120, 80, 200))])
    draft = save_draft(client, auth, draft)
    sel = client.post(ROOT + "/selections/from-draft", headers=auth, json={"draft_id": draft["id"]}).json()
    d = json.loads(json.dumps(draft["data"]))
    d["products"][0]["price"] = "48"
    updated = save_draft(client, auth, draft, lambda x: x.update(d))
    selection_row = app.state.workdesk.get("selection", sel["id"])
    draft_row = app.state.workdesk.get("template_draft", draft["id"])
    assert draft_row["revision"] == updated["revision"]
    original = tpl_service._render_candidate_record
    barrier = threading.Barrier(2)
    count_lock = threading.Lock()
    seen: list[int] = []

    def wrapped(*args, **kwargs):
        result = original(*args, **kwargs)
        with count_lock:
            idx = len(seen)
            seen.append(idx)
        barrier.wait(timeout=8)
        if idx == 0:
            time.sleep(0.35)
        return result

    monkeypatch.setattr(tpl_service, "_render_candidate_record", wrapped)

    def run():
        try:
            return tpl_service._sync_selection_with_draft(app.state.workdesk, selection_row, draft_row), None
        except Exception as exc:  # noqa: BLE001
            return None, exc

    with ThreadPoolExecutor(max_workers=2) as pool:
        outcomes = [f.result(timeout=20) for f in [pool.submit(run) for _ in range(2)]]
    successes = [o[0] for o in outcomes if o[0] is not None]
    errors = [o[1] for o in outcomes if o[1] is not None]
    assert len(successes) == 1 and len(errors) == 1
    assert isinstance(errors[0], AppError) and errors[0].code == "REVISION_CONFLICT"
    final = client.get(ROOT + f"/selections/{sel['id']}", headers=auth).json()
    for candidate in final["candidates"]:
        assert candidate["price"] == "48"
        res = client.get(candidate["file_url"], headers=auth)
        assert res.status_code == 200
        assert hashlib.sha256(res.content).hexdigest() == candidate["sha256"]
    folder = data_dir(client) / "desk-v1" / "selections" / sel["id"] / "candidates"
    # initial 2 + winner 2; loser 2 cleaned up
    assert len([p for p in folder.iterdir() if p.is_file()]) == 4


def test_export_transaction_serializes_with_concurrent_rejudge_and_idempotency_contract(
    client, auth, app, monkeypatch
):
    client.headers.update(auth)
    tpl, pid, asset = make_template(client, auth, name="导出竞态样板")
    fields = [
        {"sku_id": "E1", "product_name": "导出商品", "selling_point": "卖点", "price": "59"},
    ]
    draft = make_draft(client, auth, tpl["id"], raws=[png((40, 140, 220))], fields=fields)
    draft = save_draft(client, auth, draft)
    sel = client.post(ROOT + "/selections/from-draft", headers=auth, json={"draft_id": draft["id"]}).json()
    ids = [c["id"] for c in sel["candidates"]]
    sel = approve(client, auth, sel, ids)
    desk, db = app.state.workdesk, app.state.db
    validated = threading.Event()
    release = threading.Event()
    original_validate = tpl_service._validate_export

    def slow_validate(desk_, selection_id, revision, candidate_ids, filter_key, con=None):
        result = original_validate(desk_, selection_id, revision, candidate_ids, filter_key, con=con)
        validated.set()
        release.wait(8)
        return result

    monkeypatch.setattr(tpl_service, "_validate_export", slow_validate)
    request_id = secrets.token_hex(16)
    export_req = SelectionExportRequest(
        request_id=request_id, revision=sel["revision"], candidate_ids=ids, filter="all", confirmed=True
    )
    outcome: dict = {}

    def do_export():
        try:
            outcome["record"] = tpl_service.create_selection_export(desk, sel["id"], export_req)
        except Exception as exc:  # noqa: BLE001
            outcome["error"] = exc

    export_thread = threading.Thread(target=do_export)
    export_thread.start()
    assert validated.wait(8), "export validation did not reach transaction barrier"
    decision_outcome: dict = {}

    def do_reject():
        try:
            decision_outcome["record"] = tpl_service.update_decisions(
                desk, sel["id"], DecisionsUpdate(
                    revision=sel["revision"],
                    decisions=[{"candidate_id": ids[0], "status": "rejected", "note": "并发改判"}],
                )
            )
        except Exception as exc:  # noqa: BLE001
            decision_outcome["error"] = exc

    decision_thread = threading.Thread(target=do_reject)
    decision_thread.start()
    time.sleep(0.25)
    assert decision_thread.is_alive(), "decision update must wait for the export snapshot transaction"
    release.set()
    export_thread.join(timeout=15)
    decision_thread.join(timeout=15)
    monkeypatch.setattr(tpl_service, "_validate_export", original_validate)
    assert "error" not in outcome and outcome["record"]["status"] == "succeeded"
    exported = outcome["record"]
    assert exported["file_count"] == 2  # snapshot as of the confirmed revision, never a half-new set
    assert "error" not in decision_outcome
    assert decision_outcome["record"]["revision"] == sel["revision"] + 1
    assert decision_outcome["record"]["counts"]["rejected"] == 1
    with ZipFile(io.BytesIO(get_zip(client, exported).content)) as zf:
        assert len(zf.namelist()) == 2
    # Stale revision after the rejudge is rejected rather than reading the new draft/selection state.
    stale = client.post(ROOT + f"/selections/{sel['id']}/exports", headers=auth, json={
        "request_id": secrets.token_hex(16), "revision": sel["revision"],
        "candidate_ids": ids, "filter": "all", "confirmed": True,
    })
    assert stale.status_code == 409 and stale.json()["error"]["code"] == "REVISION_CONFLICT"
    # Re-approve after changing price 59 -> 9: same request id with new revision/ids must conflict.
    fixed = client.post(ROOT + f"/selections/{sel['id']}/edit", headers=auth, json={
        "revision": decision_outcome["record"]["revision"], "candidate_id": ids[0],
        "fields": {"price": "9"},
    }).json()
    fixed = approve(client, auth, fixed, ids)
    conflict_rev = client.post(ROOT + f"/selections/{sel['id']}/exports", headers=auth, json={
        "request_id": request_id, "revision": fixed["revision"],
        "candidate_ids": ids, "filter": "all", "confirmed": True,
    })
    assert conflict_rev.status_code == 409 and conflict_rev.json()["error"]["code"] == "ID_CONFLICT"
    conflict_filter = client.post(ROOT + f"/selections/{sel['id']}/exports", headers=auth, json={
        "request_id": request_id, "revision": sel["revision"],
        "candidate_ids": ids, "filter": "approved", "confirmed": True,
    })
    assert conflict_filter.status_code == 409 and conflict_filter.json()["error"]["code"] == "ID_CONFLICT"
    conflict_set = client.post(ROOT + f"/selections/{sel['id']}/exports", headers=auth, json={
        "request_id": request_id, "revision": sel["revision"],
        "candidate_ids": [ids[0]], "filter": "all", "confirmed": True,
    })
    assert conflict_set.status_code == 409 and conflict_set.json()["error"]["code"] == "ID_CONFLICT"
    # Exact same parameters resend returns original record/package.
    retry = client.post(ROOT + f"/selections/{sel['id']}/exports", headers=auth, json={
        "request_id": request_id, "revision": sel["revision"],
        "candidate_ids": ids, "filter": "all", "confirmed": True,
    })
    assert retry.status_code == 201 and retry.json()["id"] == exported["id"]
    assert retry.json()["sha256"] == exported["sha256"]


def test_large_batch_360_candidates_decisions_check_and_export(client, auth, app):
    client.headers.update(auth)
    sid = new_id()
    raw = png((90, 140, 200))
    sha = hashlib.sha256(raw).hexdigest()
    rel = tpl_service._write_new_file(desk := app.state.workdesk, f"selections/{sid}/candidates/base.png", raw)
    locked_board = tpl_service._locked_board().model_dump(mode="json")
    candidates = []
    index = 0
    for sku in range(30):
        for style in range(3):
            for channel, (w, h) in (("1:1", (800, 800)), ("3:4", (1080, 1440)), ("9:16", (1080, 1920)), ("16:9", (1920, 1080))):
                index += 1
                candidates.append({
                    "id": new_id(),
                    "index": index,
                    "product_id": f"prod-{sku}",
                    "product_group": f"prod-{sku}:{style}",
                    "job_item_id": f"prod-{sku}",
                    "source_export_id": new_id(),
                    "source_kind": "batch_job",
                    "project_id": new_id(),
                    "version_id": None,
                    "sku_id": f"SKU-{sku:02d}",
                    "product_name": f"批量商品 {sku + 1}",
                    "selling_point": "批量卖点",
                    "price": "19",
                    "shot": f"风格{style + 1}",
                    "channel_key": channel,
                    "width": w,
                    "height": h,
                    "sha256": sha,
                    "render_hash": "",
                    "relpath": rel,
                    "status": "unselected",
                    "note": "",
                    "update_note": "",
                    "available": True,
                    "editable": False,
                    "locked_reason": tpl_service.LOCKED_JOB_REASON,
                    "media_key": "",
                    "media_name": f"SKU-{sku:02d}.png",
                    "board": json.loads(json.dumps(locked_board)),
                    "brand": None,
                    "updated_at": "2026-12-27T00:00:00Z",
                    "origin": {"project_id": new_id(), "project_name": "批量项目", "source_type": "batch_job", "source_id": "x"},
                })
    assert len(candidates) == 360
    data = {
        "name": "360 张批量选稿", "source_kind": "batch_job", "source_id": new_id(),
        "draft_id": None, "job_id": new_id(), "draft_revision": None,
        "template_name": "", "candidates": candidates,
        "created_at": "2026-12-27T00:00:00Z", "updated_at": "2026-12-27T00:00:00Z",
    }
    desk.put("selection", sid, data, 0)
    ids = [c["id"] for c in candidates]
    response = client.put(ROOT + f"/selections/{sid}/decisions", headers=auth, json={
        "revision": 1,
        "decisions": [{"candidate_id": cid, "status": "approved", "note": ""} for cid in ids],
    })
    assert response.status_code == 200, response.text[:300]
    marked = response.json()
    assert marked["total"] == 360 and marked["counts"]["approved"] == 360
    check = client.post(ROOT + f"/selections/{sid}/export-check", headers=auth, json={
        "revision": marked["revision"], "candidate_ids": ids, "filter": "all",
    })
    assert check.status_code == 200, check.text[:300]
    assert check.json()["file_count"] == 360 and len(check.json()["items"]) == 360
    exported = client.post(ROOT + f"/selections/{sid}/exports", headers=auth, json={
        "request_id": secrets.token_hex(16), "revision": marked["revision"],
        "candidate_ids": ids, "filter": "all", "confirmed": True,
    })
    assert exported.status_code == 201, exported.text[:300]
    record = exported.json()
    assert record["status"] == "succeeded" and record["file_count"] == 360 and record["done"] == 360
    with ZipFile(io.BytesIO(get_zip(client, record).content)) as zf:
        names = zf.namelist()
        assert len(names) == 360 and len(set(names)) == 360
        assert all(n.endswith(".png") and "/" not in n and ".." not in n for n in names)
    # Requests above the legal bound remain a clear validation error.
    too_many = client.put(ROOT + f"/selections/{sid}/decisions", headers=auth, json={
        "revision": marked["revision"],
        "decisions": [{"candidate_id": new_id(), "status": "approved", "note": ""} for _ in range(2001)],
    })
    assert too_many.status_code == 422


def test_history_lookup_not_limited_to_recent_500_and_lists_not_silently_truncated(client, auth, app):
    client.headers.update(auth)
    tpl, pid, asset = make_template(client, auth, name="历史恢复样板")
    draft = make_draft(client, auth, tpl["id"], raws=[png((100, 120, 220))])
    draft = save_draft(client, auth, draft)
    sel = client.post(ROOT + "/selections/from-draft", headers=auth, json={"draft_id": draft["id"]}).json()
    desk = app.state.workdesk
    # Add 510 newer unrelated selections directly: the original source lookup must not use recent-500 only.
    for i in range(510):
        sid = new_id()
        desk.put("selection", sid, {
            "name": f"历史选稿 {i}", "source_kind": "batch_job", "source_id": new_id(),
            "draft_id": None, "job_id": new_id(), "draft_revision": None, "template_name": "",
            "candidates": [], "created_at": "2026-12-27T00:00:00Z", "updated_at": "2026-12-27T00:00:00Z",
        }, 0)
    again = client.post(ROOT + "/selections/from-draft", headers=auth, json={"draft_id": draft["id"]})
    assert again.status_code == 200 and again.json()["id"] == sel["id"]
    listed = client.get(ROOT + "/selections", headers=auth).json()["items"]
    assert len(listed) == 511
    assert any(i["id"] == sel["id"] for i in listed)
    # Drafts >100 and exports >80 are all returned (no silent slice at backend).
    for i in range(105):
        did = new_id()
        d = json.loads(json.dumps(draft["data"]))
        d["name"] = f"历史草稿 {i}"
        desk.put("template_draft", did, d, 0)
    drafts = client.get(ROOT + "/template-drafts", headers=auth).json()["items"]
    assert len(drafts) >= 106
    for i in range(85):
        eid = new_id()
        desk.put("selection_export", eid, {
            "selection_id": sel["id"], "request_id": eid, "name": f"历史导出 {i}",
            "revision": 1, "filter": "all", "crosses_filter": False, "candidate_ids": [],
            "items": [], "entries": [], "compliance": {
                "passed": True, "hits": [], "checked_text_count": 0, "wordlist_version": "v1",
                "ocr_claimed": False, "note": "n",
            },
            "status": "failed", "done": 0, "size": 0, "sha256": "", "zip_relpath": "",
            "error": "interrupted", "created_at": "2026-12-27T00:00:00Z",
            "updated_at": "2026-12-27T00:00:00Z",
        }, 0)
    exports = client.get(ROOT + "/selection-exports", headers=auth).json()["items"]
    assert len(exports) == 85


def test_text_bounds_bold_role_priority_context_and_dangerous_image(client, auth):
    base = Image.new("RGB", (240, 240), (232, 236, 240))
    ImageDraw.Draw(base).rectangle((60, 40, 180, 210), fill=(80, 140, 210))
    board_items = [
        TemplateItem(id="t", role="title", name="标题", sample_text="", x=0.88, y=0.26,
                     w=0.48, h=0.12, size=0.075, color="#1b2f45", font="宋体")
    ]
    b = tpl_service.TemplateBoard(x=0.5, y=0.5, zoom=1.0, fill="extend", paper="#ffffff",
                                  veil="none", items=board_items)
    # 1) Box clipped by canvas: complete text fits (wrapped/shrunk) or raises clear overflow; never partial.
    try:
        layout = _layout_item(board_items[0], "品牌主图", 800, 800, 0.7, "商品「测试」· 规格 1:1 · ")
        assert "".join(layout["lines"]) == "品牌主图"
        render_board(base, b, "1:1", context="测试", fields={"product_name": "品牌主图", "selling_point": "", "price": ""})
    except AppError as exc:
        assert exc.code == "TEXT_OVERFLOW" and "标题" in exc.message
    # 2) Completely outside the canvas must not silently render blank.
    outside = board_items[0].model_copy(update={"x": 1.1})
    with pytest.raises(AppError) as err:
        render_board(base, b.model_copy(update={"items": [outside]}), "1:1",
                     fields={"product_name": "品牌主图", "selling_point": "", "price": ""})
    assert err.value.code == "TEXT_OVERFLOW" and "标题" in err.value.message
    # 3) Tracking overflow is measured with tracking; complete text or explicit overflow.
    tracked_item = TemplateItem(id="tr", role="title", name="标题", sample_text="", x=0.68, y=0.26,
                                w=0.32, h=0.12, size=0.075, color="#1b2f45", font="宋体", tracking=1.0)
    try:
        layout = _layout_item(tracked_item, "品牌主图", 800, 800, 0.7, "测试")
        assert "".join(layout["lines"]) == "品牌主图"
        assert layout["tracking"] == 1.0
        render_board(base, b.model_copy(update={"items": [tracked_item]}), "1:1",
                     fields={"product_name": "品牌主图", "selling_point": "", "price": ""})
    except AppError as exc:
        assert exc.code == "TEXT_OVERFLOW"
    # 4) Rotation/stroke/shadow near an edge is checked by actual geometry.
    rotated = TemplateItem(id="rot", role="title", name="标题", sample_text="", x=0.85, y=0.0,
                           w=0.14, h=0.2, size=0.1, color="#1b2f45", font="宋体", angle=90,
                           outline=True, shadow=True)
    with pytest.raises(AppError) as err:
        render_board(base, b.model_copy(update={"items": [rotated]}), "1:1",
                     fields={"product_name": "品牌主图", "selling_point": "", "price": ""})
    assert err.value.code == "TEXT_OVERFLOW"
    # 5) Legal x=0,y=0 is not falsely rejected.
    origin_item = TemplateItem(id="o", role="title", name="标题", sample_text="", x=0.0, y=0.0,
                               w=0.6, h=0.16, size=0.07, color="#1b2f45", font="苹方")
    layout = _layout_item(origin_item, "主标题", 800, 800, 0.7, "测试")
    assert "".join(layout["lines"]) == "主标题"
    render_board(base, b.model_copy(update={"items": [origin_item]}), "1:1",
                 fields={"product_name": "主标题", "selling_point": "", "price": ""})
    # 6) Bold switch must actually alter pixels.
    plain = TemplateItem(id="b1", role="title", name="标题", sample_text="", x=0.1, y=0.1,
                         w=0.8, h=0.2, size=0.09, color="#1b2f45", font="宋体", bold=False)
    bold = plain.model_copy(update={"bold": True})
    img_plain = render_board(base, b.model_copy(update={"items": [plain]}), "1:1", fields={"product_name": "粗体测试", "selling_point": "", "price": ""})
    img_bold = render_board(base, b.model_copy(update={"items": [bold]}), "1:1", fields={"product_name": "粗体测试", "selling_point": "", "price": ""})
    assert img_plain.tobytes() != img_bold.tobytes()
    # 7) Dangerous cover zoom=4 with extreme aspect ratio is cropped before allocation and succeeds safely.
    tall = Image.new("RGB", (2, 12000), (90, 150, 210))
    cover = tpl_service.TemplateBoard(x=0.5, y=0.5, zoom=4.0, fill="cover", paper="#ffffff",
                                      veil="none", items=[])
    out = render_board(tall, cover, "1:1")
    assert out.size == (800, 800)
    assert out.getpixel((400, 400))[2] > 150
    # 8) Transparent source extension never mirrors another product copy into the paper gap.
    transparent = Image.new("RGBA", (100, 200), (0, 0, 0, 0))
    ImageDraw.Draw(transparent).rectangle((25, 60, 75, 90), fill=(210, 40, 40, 255))
    ext = tpl_service.TemplateBoard(x=0.5, y=0.5, zoom=0.5, fill="extend", paper="#f4f2ed",
                                    veil="none", items=[])
    ext_out = render_board(transparent, ext, "1:1").convert("RGB")
    assert ext_out.getpixel((400, 100)) == (244, 242, 237) or ext_out.getpixel((400, 100)) == (244, 242, 238)
    assert ext_out.getpixel((400, 100))[0] < 245
    # 9) Role priority: subtitle/副标题 stay selling, 新品价/分隔线 are not old price.
    assert role_for_name("副标题") == "selling"
    assert role_for_name("subtitle") == "selling"
    assert role_for_name("主标题") == "title"
    assert role_for_name("价格") == "price"
    assert role_for_name("新品价") == "custom" and role_for_name("分隔线") == "custom"
    # 10) Overflow error surfaced through preview includes product, channel and layer name.
    client.headers.update(auth)
    tpl, pid, asset = make_template(client, auth, name="边界上下文样板")
    draft = make_draft(client, auth, tpl["id"], raws=[png((90, 90, 200))],
                       fields=[{"product_name": "超长标题" * 40, "price": "0", "selling_point": "卖点"}])
    pv = client.post(ROOT + f"/template-drafts/{draft['id']}/preview", headers=auth, json={
        "revision": draft["revision"], "product": draft["data"]["products"][0], "channel": "1:1",
    })
    assert pv.status_code == 422 and pv.json()["error"]["code"] == "TEXT_OVERFLOW"
    message = pv.json()["error"]["message"]
    assert "超长标题" in message and "1:1" in message and "标题" in message


def test_edit_preview_uses_same_render_without_mutating_and_reports_overflow(client, auth):
    client.headers.update(auth)
    tpl, pid, asset = make_template(client, auth, name="编辑预览样板")
    fields = [{"sku_id": "P1", "product_name": "预览商品", "selling_point": "预览卖点", "price": "59"}]
    draft = make_draft(client, auth, tpl["id"], raws=[png((50, 160, 220))], fields=fields)
    draft = save_draft(client, auth, draft)
    sel = client.post(ROOT + "/selections/from-draft", headers=auth, json={"draft_id": draft["id"]}).json()
    cand = sel["candidates"][0]
    before = client.get(ROOT + f"/selections/{sel['id']}", headers=auth).json()
    res = client.post(ROOT + f"/selections/{sel['id']}/edit-preview", headers=auth, json={
        "candidate_id": cand["id"], "fields": {"price": "9"},
    })
    assert res.status_code == 200, res.text
    pv = res.json()
    assert pv["candidate_id"] == cand["id"] and pv["width"] == 800 and pv["height"] == 800
    assert pv["render_hash"] != before["candidates"][0]["render_hash"]
    after = client.get(ROOT + f"/selections/{sel['id']}", headers=auth).json()
    assert after["revision"] == before["revision"]
    assert after["candidates"][0]["price"] == "59"
    assert after["candidates"][0]["sha256"] == cand["sha256"]
    # Preview output equals what saving the same change produces.
    saved = client.post(ROOT + f"/selections/{sel['id']}/edit", headers=auth, json={
        "revision": sel["revision"], "candidate_id": cand["id"], "fields": {"price": "9"},
    })
    assert saved.status_code == 200
    new_cand = next(c for c in saved.json()["candidates"] if c["id"] == cand["id"])
    assert new_cand["render_hash"] == pv["render_hash"]
    exported_png = Image.open(io.BytesIO(client.get(new_cand["file_url"], headers=auth).content))
    from app.services.template_render import thumbnail_png
    thumb, _, _ = thumbnail_png(exported_png)
    import base64
    assert base64.b64decode(pv["image"]) == thumb
    # Overflow preview shows clear Chinese error and does not mutate.
    bad = client.post(ROOT + f"/selections/{sel['id']}/edit-preview", headers=auth, json={
        "candidate_id": cand["id"], "fields": {"product_name": "超长标题" * 40},
    })
    assert bad.status_code == 422 and bad.json()["error"]["code"] == "TEXT_OVERFLOW"
    assert "预览商品" in bad.json()["error"]["message"] or "超长标题" in bad.json()["error"]["message"]


def test_example_assets_builtin_covers_and_library_thumbnails(client, auth, app):
    client.headers.update(auth)
    res = client.post(ROOT + "/templates/example-assets", headers=auth, json={})
    assert res.status_code == 200, res.text
    assets = res.json()["items"]
    assert len(assets) == 3
    assert len({a["key"] for a in assets}) == 3 and len({a["name"] for a in assets}) == 3
    assert all(a["product_name"] and a["price"] and a["selling_point"] for a in assets)
    assert {a["price"] for a in assets} == {"¥199", "¥159", "¥229"}
    for asset in assets:
        assert client.get(f"/api/v1/studio-batch/sources/{asset['key']}", headers=auth).content
    # Example assets alone never create a draft or project.
    assert client.get(ROOT + "/template-drafts", headers=auth).json()["items"] == []
    templates = client.get(ROOT + "/templates", headers=auth).json()["items"]
    builtins = [t for t in templates if t["builtin"]]
    assert len(builtins) == 3
    for t in builtins:
        cover = client.get(t["cover_url"], headers=auth)
        assert cover.status_code == 200
        with Image.open(io.BytesIO(cover.content)) as image:
            assert image.size == (800, 800)
            # A single-product layout has substantial non-flat photographic content, not a collage placeholder.
            assert any(hi - lo > 80 for lo, hi in image.convert("RGB").getextrema())
        assert [i["role"] for i in t["params"][0]["items"]][:3] == ["title", "selling", "price"]
    # Library version naming is understandable Chinese type/time, and thumbnails are small on demand.
    p1, a1 = client.headers, None
    project = client.post("/api/v1/projects", headers=auth, json={"name": "素材项目"}).json()
    pid = project["id"]
    asset = client.post(f"/api/v1/projects/{pid}/assets", headers=auth,
                        files={"file": ("原图.png", png((200, 120, 90)), "image/png")}).json()
    ref = client.post(f"/api/v1/projects/{pid}/assets", headers=auth,
                      files={"file": ("参考.png", png((90, 160, 210)), "image/png")}).json()
    for asset_row in (asset, ref):
        path = client.get(asset_row["preview_url"], headers=auth).content
    target = Image.open(io.BytesIO(client.get(asset["preview_url"], headers=auth).content)).convert("RGB")
    ImageDraw.Draw(target).rectangle((10, 10, 40, 40), fill=(0, 0, 0))
    buf = io.BytesIO(); target.save(buf, "PNG")
    tasset = client.post(f"/api/v1/projects/{pid}/assets", headers=auth,
                         files={"file": ("待修.png", buf.getvalue(), "image/png")}).json()
    rect = {"x": 10 / 240, "y": 10 / 240, "w": 30 / 240, "h": 30 / 240}
    for rect in (
        {"x": 10 / 240, "y": 10 / 240, "w": 30 / 240, "h": 30 / 240},
        {"x": 20 / 240, "y": 20 / 240, "w": 30 / 240, "h": 30 / 240},
    ):
        prev = client.post(f"/api/v1/projects/{pid}/repairs/preview", headers=auth, json={
            "target_asset_id": tasset["id"], "reference_asset_id": ref["id"],
            "target": rect, "source": rect, "align": "manual", "feather_px": 0,
        }).json()
        applied = client.post(f"/api/v1/projects/{pid}/repairs", headers=auth, json={
            "preview_id": prev["preview_id"], "request_id": secrets.token_hex(16),
            "params_hash": prev["params_hash"],
        })
        assert applied.status_code in {200, 201}, applied.text
    lib = client.get(ROOT + "/templates/library", headers=auth).json()
    versions = [i for i in lib["items"] if i["source_type"] == "version"]
    assert len(versions) == 2, lib["items"]
    titles = {v["title"] for v in versions}
    codes = {v["version_code"] for v in versions}
    assert codes == {"V01", "V02"} and len(titles) == 2
    assert all(v["title"].startswith("原图修复 · V0") and "待修" in v["title"] for v in versions)
    assert all(v["subtitle"].startswith("素材项目 · ") for v in versions)
    assert all("原图修复成片" not in v["name"] for v in versions)
    thumb = client.get(versions[0]["thumbnail_url"], headers=auth)
    assert thumb.status_code == 200 and thumb.headers["content-type"].startswith("image/png")
    with Image.open(io.BytesIO(thumb.content)) as image:
        assert image.width <= 240 and image.height <= 240
    assets_lib = [i for i in lib["items"] if i["source_type"] == "asset"]
    assert assets_lib and all(i["title"] == i["name"] and " · " in i["subtitle"] for i in assets_lib)


def test_brand_fallback_text_is_checked_and_global_brand_is_never_rewritten(client, auth):
    client.headers.update(auth)
    kit = client.put("/api/v1/brand-kit", headers=auth, json={
        "brand_name": "全网最低品牌", "slogan": "顶级好物", "primary_color": "#336699",
        "text_color": "#ffffff", "price_prefix": "¥", "font_family": "pingfang",
    })
    assert kit.status_code == 200
    global_after = kit.json()
    pid, asset = upload_project_asset(client, auth, png((100, 150, 210)))
    brand_snap = snapshot()
    for b in brand_snap["boards"].values():
        b["items"].append(item("brand", "brand", "品牌", "旧品牌", 0.06, 0.04, 0.4, 0.06, 0.034, "#ffffff", "苹方"))
    tpl = client.post(ROOT + "/templates", headers=auth, json={
        "name": "品牌合规样板", "snapshot": brand_snap,
        "source": {"project_id": pid, "asset_id": asset["id"]},
        "include_brand": True, "cover_channel": "1:1",
    }).json()
    assert tpl["snapshot"]["brand"]["brand_name"] == "全网最低品牌"
    draft = make_draft(client, auth, tpl["id"], raws=[png((100, 150, 210))],
                       fields=[{"product_name": "测试商品", "selling_point": "正常卖点", "price": "19"}])
    data = json.loads(json.dumps(draft["data"]))
    for b in data["products"][0]["boards"].values():
        for layer in b["items"]:
            if layer["role"] in {"brand", "custom"}:
                layer["sample_text"] = ""
    draft = save_draft(client, auth, draft, lambda x: x.update(data))
    sel = client.post(ROOT + "/selections/from-draft", headers=auth, json={"draft_id": draft["id"]}).json()
    ids = [c["id"] for c in sel["candidates"]]
    sel = approve(client, auth, sel, ids)
    chk = client.post(ROOT + f"/selections/{sel['id']}/export-check", headers=auth, json={
        "revision": sel["revision"], "candidate_ids": ids, "filter": "all",
    })
    assert chk.status_code == 200, chk.text
    result = chk.json()
    assert result["compliance"]["passed"] is False
    terms = {h["term"] for h in result["compliance"]["hits"]}
    assert "全网最低" in terms
    blocked, _ = export_selection(client, auth, sel, ids)
    assert blocked.status_code == 422 and blocked.json()["error"]["code"] == "COMPLIANCE_BLOCKED"
    # Applying a brand snapshot in a draft never rewrites the global brand kit.
    brand_after = client.get("/api/v1/brand-kit", headers=auth).json()
    assert brand_after == global_after


def test_draft_brand_backup_persists_and_preview_still_renders(client, auth, app):
    client.headers.update(auth)
    tpl, pid, asset = make_template(client, auth, name="品牌备份样板")
    draft = make_draft(client, auth, tpl["id"], raws=[png((120, 150, 200))])
    data = json.loads(json.dumps(draft["data"]))
    product = data["products"][0]
    original_paper = product["boards"]["1:1"]["paper"]
    # Simulate a real channel add after a 1:1 brand apply: backup keeps only the original channel.
    product["brand_backup"] = {"1:1": json.loads(json.dumps(product["boards"]["1:1"]))}
    product["boards"]["1:1"]["paper"] = "#336699"
    saved = save_draft(client, auth, draft, lambda x: x.update(data))
    fetched = client.get(ROOT + f"/template-drafts/{saved['id']}", headers=auth).json()
    kept = fetched["data"]["products"][0]["brand_backup"]
    assert set(kept) == {"1:1"}
    assert kept["1:1"]["paper"] == original_paper
    assert set(fetched["data"]["products"][0]["boards"]) == {"1:1", "3:4"}
    assert fetched["data"]["products"][0]["boards"]["1:1"]["paper"] == "#336699"
    for channel in ("1:1", "3:4"):
        pv = client.post(ROOT + f"/template-drafts/{saved['id']}/preview", headers=auth, json={
            "revision": saved["revision"], "product": fetched["data"]["products"][0], "channel": channel,
        })
        assert pv.status_code == 200, pv.text


def test_example_batch_contract_selection_export_and_all_builtin_channels(client, auth):
    import base64
    import copy
    client.headers.update(auth)
    assets = client.post(ROOT + "/templates/example-assets", headers=auth, json={}).json()["items"]
    mapping = {"冰蓝香氛": "builtin-editorial", "暖光白瓶": "builtin-linen", "水影白瓶": "builtin-glacier"}
    details = {}
    for tid in mapping.values():
        r = client.get(ROOT + f"/templates/{tid}", headers=auth)
        assert r.status_code == 200
        details[tid] = r.json()
    # 1) Strict DraftProductInput payload only (no id/boards/template_id/media_width/media_height).
    input_products = [
        {
            "media_key": a["key"], "media_name": a["name"], "sku_id": a["sku_id"],
            "product_name": a["product_name"], "selling_point": a["selling_point"],
            "price": a["price"],
            "origin": {"source_type": "upload", "original_name": a["origin_label"]},
        }
        for a in assets
    ]
    assert all(set(p) == {"media_key", "media_name", "sku_id", "product_name", "selling_point", "price", "origin"} for p in input_products)
    created = client.post(ROOT + "/template-drafts", headers=auth, json={
        "template_id": mapping["冰蓝香氛"], "name": "三款新品 · 主图试排",
        "channels": ["1:1"], "products": input_products,
    })
    assert created.status_code == 201, created.text
    base = created.json()
    assert base["data"]["name"] == "三款新品 · 主图试排"
    assert [p["price"] for p in base["data"]["products"]] == ["¥199", "¥159", "¥229"]
    # 2) Apply the existing one-product-one-template draft contract with 3 matched snapshots, shared 1:1.
    draft_data = copy.deepcopy(base["data"])
    draft_data["templates"] = {
        tid: {"template_id": tid, "name": details[tid]["name"], "snapshot": details[tid]["snapshot"]}
        for tid in mapping.values()
    }
    for product, asset in zip(draft_data["products"], assets):
        tid = mapping[asset["product_name"]]
        board = copy.deepcopy(details[tid]["snapshot"]["boards"]["1:1"])
        for item in board["items"]:
            if item["role"] in {"title", "selling", "price", "brand", "custom"}:
                item["sample_text"] = ""
        product["template_id"] = tid
        product["boards"] = {"1:1": board}
    saved = client.put(ROOT + f"/template-drafts/{base['id']}", headers=auth, json={
        "revision": base["revision"], "draft": draft_data,
    })
    assert saved.status_code == 200, saved.text
    record = saved.json()
    assert record["revision"] == base["revision"] + 1
    assert [p["template_id"] for p in record["data"]["products"]] == [
        mapping[assets[0]["product_name"]], mapping[assets[1]["product_name"]], mapping[assets[2]["product_name"]]
    ]
    for product in record["data"]["products"]:
        pv = client.post(ROOT + f"/template-drafts/{record['id']}/preview", headers=auth, json={
            "revision": record["revision"], "product": product, "channel": "1:1",
        })
        assert pv.status_code == 200, pv.text
        body = pv.json()
        assert (body["width"], body["height"]) == (800, 800)
        with Image.open(io.BytesIO(base64.b64decode(body["image"]))) as preview_img:
            assert max(preview_img.size) <= 780
    # 3) Full chain: selection -> approve -> export 3 approved PNGs.
    sel = client.post(ROOT + "/selections/from-draft", headers=auth, json={"draft_id": record["id"]})
    assert sel.status_code == 200, sel.text
    selection = sel.json()
    assert selection["total"] == 3 and len(selection["candidates"]) == 3
    ids = [c["id"] for c in selection["candidates"]]
    selection = approve(client, auth, selection, ids)
    for candidate in selection["candidates"]:
        thumb = client.get(candidate["thumbnail_url"], headers=auth)
        assert thumb.status_code == 200 and thumb.headers["content-type"].startswith("image/png")
        with Image.open(io.BytesIO(thumb.content)) as image:
            assert image.width <= 240 and image.height <= 240
        full = client.get(candidate["file_url"], headers=auth)
        assert full.status_code == 200
        with Image.open(io.BytesIO(full.content)) as image:
            assert image.size == (800, 800)
    bad_thumb = client.get(
        ROOT + f"/selections/{selection['id']}/candidates/{'f'*32}/thumbnail", headers=auth
    )
    assert bad_thumb.status_code == 404
    res, _ = export_selection(client, auth, selection, ids)
    assert res.status_code == 201, res.text
    exported = res.json()
    assert exported["status"] == "succeeded" and exported["file_count"] == 3
    with ZipFile(io.BytesIO(get_zip(client, exported).content)) as zf:
        assert len(zf.namelist()) == 3 and len(set(zf.namelist())) == 3
    # 4) All 3 built-in layouts × all their channels × all 3 built-in example products render.
    from app.services.templates import BUILTIN_TEMPLATES, EXAMPLE_ASSETS
    from app.services.template_render import open_image, render_board
    root = Path(__file__).resolve().parents[1] / "app" / "knowledge" / "studio"
    for spec in BUILTIN_TEMPLATES.values():
        for channel, board in spec["snapshot"].boards.items():
            for example in EXAMPLE_ASSETS:
                img = open_image((root / example["file"]).read_bytes())
                out = render_board(
                    img, board, channel,
                    fields={
                        "product_name": example["product_name"],
                        "selling_point": example["selling_point"],
                        "price": example["price"],
                    },
                    context=f"样板「{spec['name']}」· 商品「{example['product_name']}」· ",
                )
                assert out.size == {"1:1": (800, 800), "3:4": (1080, 1440), "9:16": (1080, 1920), "16:9": (1920, 1080)}[channel]


def test_price_edge_ink_alignment_and_normal_prices_do_not_overflow(client, auth):
    from app.services.template_render import _layout_item
    from app.services.templates import BUILTIN_TEMPLATES
    white = Image.new("RGBA", (800, 800), (255, 255, 255, 255))
    for price in ("229", "339", "599"):
        counts = []
        for x in (0.0, 0.1):
            item = TemplateItem(
                id="p", role="price", name="价格", sample_text="", x=x, y=0.32,
                w=0.5, h=0.23, size=0.14, color="#1b2f45", font="Bodoni 72", align="left",
            )
            board = tpl_service.TemplateBoard(
                x=0.5, y=0.5, zoom=1.0, fill="solid", paper="#ffffff", veil="none", items=[item]
            )
            out = render_board(
                white, board, "1:1",
                fields={"price": price, "product_name": "", "selling_point": ""},
            )
            assert out.getpixel((0, 0)) == (255, 255, 255)
            counts.append(sum(1 for px in out.getdata() if px != (255, 255, 255)))
        assert counts[0] == counts[1], (price, counts)
        assert counts[0] > 1000
    # True out-of-canvas text still raises.
    outside = TemplateItem(
        id="p", role="price", name="价格", sample_text="", x=1.1, y=0.32,
        w=0.5, h=0.23, size=0.14, color="#1b2f45", font="Bodoni 72", align="left",
    )
    with pytest.raises(AppError) as err:
        render_board(white, tpl_service.TemplateBoard(
            x=0.5, y=0.5, zoom=1.0, fill="solid", paper="#ffffff", veil="none", items=[outside]
        ), "1:1", fields={"price": "229", "product_name": "", "selling_point": ""})
    assert err.value.code == "TEXT_OVERFLOW"
    # Normal prices and built-in price boxes: every template × channel layout fits or is not falsely clipped.
    for spec in BUILTIN_TEMPLATES.values():
        for channel, board in spec["snapshot"].boards.items():
            dims = {"1:1": (800, 800), "3:4": (1080, 1440), "9:16": (1080, 1920), "16:9": (1920, 1080)}[channel]
            for item in board.items:
                if item.role != "price":
                    continue
                for price in ("229", "329", "529", "2", "20", "28.50", "¥229", "0"):
                    layout = _layout_item(item, price, dims[0], dims[1], 0.7, "测试")
                    assert "".join(layout["lines"]) == price


def test_export_filenames_collapse_description_runs_and_reserve_suffix(client, auth, app):
    from app.services.templates import _safe_export_filename, _zip_download_name
    # Real selection export regression: " · " became "___"; collapse description separators only.
    name = _safe_export_filename(
        1, {"sku_id": "EX-02", "shot": "暖阳石台 · 场景主图", "channel_key": "1:1"}, 800, 800, set()
    )
    assert name == "01-EX-02-暖阳石台_场景主图-1x1-800x800.png"
    assert "___" not in name
    # SKU-legal double hyphen/underscore are preserved; description punctuation is collapsed.
    sku_name = _safe_export_filename(
        1, {"sku_id": "A--B__C", "shot": "新品 · 体验", "channel_key": "1:1"}, 800, 800, set()
    )
    assert sku_name == "01-A--B__C-新品_体验-1x1-800x800.png"
    assert "--" in sku_name and "__" in sku_name
    # Long Chinese SKU + shot must keep the spec/pixel suffix, within the byte cap and no path pieces.
    long_name = _safe_export_filename(
        333,
        {"sku_id": "冬日限定" * 8, "shot": "新品体验" * 6, "channel_key": "9:16"},
        1080,
        1920,
        set(),
    )
    assert long_name.startswith("333-")
    assert long_name.endswith("-9x16-1080x1920.png")
    assert len(long_name.encode("utf-8")) <= 180
    assert all(ch not in long_name for ch in "/\\\x00")
    assert ".." not in long_name and "___" not in long_name
    # Dedup suffix must not truncate the resolution segment either.
    used: set[str] = set()
    first = _safe_export_filename(
        333, {"sku_id": "冬日限定" * 8, "shot": "新品体验" * 6, "channel_key": "9:16"}, 1080, 1920, used
    )
    second = _safe_export_filename(
        333, {"sku_id": "冬日限定" * 8, "shot": "新品体验" * 6, "channel_key": "9:16"}, 1080, 1920, used
    )
    assert second != first and second.endswith("-9x16-1080x1920-2.png")
    assert len(second.encode("utf-8")) <= 180
    # Path-like / control input stays sanitized.
    dirty = _safe_export_filename(
        1, {"sku_id": "../坏/名", "shot": "a\x00b\\c", "channel_key": "4:5"}, 800, 800, set()
    )
    assert "/" not in dirty and "\\" not in dirty and ".." not in dirty and "\x00" not in dirty
    assert dirty.endswith("-4x5-800x800.png")
    # Outer ZIP download name also collapses repeated description separators (old package bytes untouched).
    assert _zip_download_name("三款新品 · 演练", "a" * 32) == "选稿-三款新品_演练-aaaaaaaa.zip"


def test_compliance_dedupes_bound_layers_and_reports_candidate_locations(client, auth):
    client.headers.update(auth)
    # Built-in template binds title/selling/price fields to 3 layers: one banned field must count once.
    media = stage(client, auth, png((120, 160, 210)), "合规示例.png")
    created = client.post(ROOT + "/template-drafts", headers=auth, json={
        "template_id": "builtin-editorial", "channels": ["1:1"],
        "products": [{
            "media_key": media["key"], "media_name": "合规示例.png",
            "sku_id": "SKU-9", "product_name": "测试商品", "selling_point": "全网最低",
            "price": "¥199",
        }],
    })
    assert created.status_code == 201, created.text
    draft = created.json()
    sel = client.post(ROOT + "/selections/from-draft", headers=auth, json={"draft_id": draft["id"]}).json()
    ids = [c["id"] for c in sel["candidates"]]
    sel = approve(client, auth, sel, ids)
    chk = client.post(ROOT + f"/selections/{sel['id']}/export-check", headers=auth, json={
        "revision": sel["revision"], "candidate_ids": ids, "filter": "all",
    })
    assert chk.status_code == 200, chk.text
    comp = chk.json()["compliance"]
    assert comp["passed"] is False
    assert comp["checked_text_count"] == 3  # 商品名/卖点/价格，绑定图层不再重复计数
    banned = [h for h in comp["hits"] if h["term"] == "全网最低"]
    assert len(banned) == 1
    hit = banned[0]
    assert hit["candidate_id"] == ids[0]
    assert hit["index"] == 1
    assert hit["product_name"] == "测试商品" and hit["sku_id"] == "SKU-9"
    assert hit["channel_key"] == "1:1"
    assert "全网最低" in hit["suggestion"]
    # Deeper layer locations are not exposed in hit payloads (only term/suggestion/location metadata).
    assert "text" not in hit and "content" not in hit
    # Two specs of the same product: 3 unique fields, one hit per affected candidate/spec (groupable).
    created2 = client.post(ROOT + "/template-drafts", headers=auth, json={
        "template_id": "builtin-editorial", "channels": ["1:1", "3:4"],
        "products": [{
            "media_key": media["key"], "media_name": "合规示例.png",
            "sku_id": "SKU-9", "product_name": "测试商品", "selling_point": "全网最低",
            "price": "¥199",
        }],
    })
    d2 = created2.json()
    sel2 = client.post(ROOT + "/selections/from-draft", headers=auth, json={"draft_id": d2["id"]}).json()
    ids2 = [c["id"] for c in sel2["candidates"]]
    sel2 = approve(client, auth, sel2, ids2)
    chk2 = client.post(ROOT + f"/selections/{sel2['id']}/export-check", headers=auth, json={
        "revision": sel2["revision"], "candidate_ids": ids2, "filter": "all",
    }).json()
    comp2 = chk2["compliance"]
    assert comp2["checked_text_count"] == 6  # 每张稿内去重为 3 项；两张规格共 6 次稿内检查
    banned2 = [h for h in comp2["hits"] if h["term"] == "全网最低"]
    assert len(banned2) == 2
    assert {h["candidate_id"] for h in banned2} == set(ids2)
    assert {h["index"] for h in banned2} == {1, 2}
    assert all(h["product_name"] == "测试商品" and h["sku_id"] == "SKU-9" for h in banned2)
    # Ordinary batch fields are still checked even when the locked board has no text layers.
    from app.services.templates import _candidate_texts, _compliance, _locked_board
    locked = {
        "sku_id": "BATCH-1", "product_name": "批量商品", "selling_point": "全网最低",
        "price": "29", "board": _locked_board().model_dump(mode="json"), "brand": None,
    }
    texts = _candidate_texts(locked)
    assert texts == ["批量商品", "全网最低", "29"]
    custom_hit = _compliance(
        ["品牌好物", "全网最低"],
        {1: [{"candidate_id": "c1", "index": 3, "product_name": "商品", "sku_id": "S1", "channel_key": "16:9"}]},
    )
    assert custom_hit.passed is False and custom_hit.hits[0]["index"] == 3
    assert custom_hit.hits[0]["candidate_id"] == "c1"


def test_builtin_cover_params_fully_cover_and_match_real_preview(client, auth):
    from app.services.templates import BUILTIN_TEMPLATES, EXAMPLE_ASSETS
    from app.services.template_render import open_image, render_board
    root = Path(__file__).resolve().parents[1] / "app" / "knowledge" / "studio"
    expected_params = {
        "builtin-glacier": (0.53, 0.52, 1.06),
        "builtin-linen": (0.54, 0.53, 1.08),
    }
    for tid, (x, y, zoom) in expected_params.items():
        spec = BUILTIN_TEMPLATES[tid]
        for channel, board in spec["snapshot"].boards.items():
            assert (board.x, board.y, board.zoom) == (x, y, zoom)
            # Square source with fill=cover must fully cover every target channel without an edge gap.
            W, H = {"1:1": (800, 800), "3:4": (1080, 1440), "9:16": (1080, 1920), "16:9": (1920, 1080)}[channel]
            ratio = max(W / 887, H / 887) * zoom
            rw, rh = max(1, int(round(887 * ratio))), max(1, int(round(887 * ratio)))
            x0, y0 = int(round(W * x - rw / 2)), int(round(H * y - rh / 2))
            assert x0 <= 0 and y0 <= 0 and x0 + rw >= W and y0 + rh >= H, (tid, channel, x0, y0, rw, rh)
    # Covers are generated from the same local example asset + snapshot, so preview and card cover match.
    source_by_template = {
        "builtin-editorial": "example-fragrance.png",
        "builtin-glacier": "example-water.png",
        "builtin-linen": "example-warm.png",
    }
    for tid, spec in BUILTIN_TEMPLATES.items():
        raw = (root / source_by_template[tid]).read_bytes()
        img = open_image(raw, role="内置商品示例图")
        rendered = render_board(
            img, spec["snapshot"].boards[spec["cover_channel"]], spec["cover_channel"],
            use_sample=True, context="内置样板封面 · ",
        ).convert("RGB")
        with Image.open(root / spec["cover"]) as cover:
            assert cover.size == (800, 800)
            assert cover.convert("RGB").tobytes() == rendered.tobytes()
        # No flat margin line on the left edge of the two adjusted covers.
        if tid in expected_params:
            with Image.open(root / spec["cover"]) as cover:
                rgb = cover.convert("RGB")
                col = [rgb.getpixel((0, yy)) for yy in range(0, 800, 40)]
                assert len(set(col)) > 3


def test_openapi_preserves_legacy_draft_summary_component_key():
    import json
    docs_path = Path(__file__).resolve().parents[2] / "docs" / "openapi.json"
    data = json.loads(docs_path.read_text(encoding="utf-8"))
    schemas = data["components"]["schemas"]
    # The old workdesk DraftSummary keeps its direct component key for the existing operations.
    assert "app__api__workdesk_schema__DraftSummary" not in schemas
    legacy = schemas["DraftSummary"]
    assert legacy["title"] == "DraftSummary"
    assert set(legacy["properties"]) == {"id", "updated", "revision", "name", "count", "suite"}
    item_schema = schemas["Items_DraftSummary_"]
    assert item_schema["properties"]["items"]["items"]["$ref"] == "#/components/schemas/DraftSummary"
    # The new stage 3-14 summary uses its own non-colliding class/component name.
    assert "app__services__template_models__DraftSummary" not in schemas
    new_summary = schemas["TemplateDraftSummary"]
    assert new_summary["title"] == "TemplateDraftSummary"
    assert set(new_summary["properties"]) == {
        "id", "revision", "updated", "name", "template_id", "template_name",
        "channels", "product_count", "output_count", "preview_key",
    }
    list_schema = schemas["DraftListOut"]
    assert list_schema["properties"]["items"]["items"]["$ref"] == "#/components/schemas/TemplateDraftSummary"

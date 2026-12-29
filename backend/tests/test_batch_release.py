"""Regression checks for file identity and the handoff from batch import to the queue."""
from __future__ import annotations

import sqlite3

import pytest

from app.core.errors import AppError
from app.services import batch, tasks


def recipe_for(client, auth):
    response = client.post("/api/v1/batch-recipes", headers=auth, json={
        "name": "橱窗陈列", "channels": ["1:1"], "mode": "draft", "overlay": {"enabled": False},
    })
    assert response.status_code == 201
    return response.json()["id"]


def submit(client, auth, png_bytes, count=2):
    return client.post(
        "/api/v1/batch-jobs", headers=auth, data={
            "name": "测试试拍", "recipe_id": recipe_for(client, auth), "confirmed": "true",
        },
        files=[("files", (f"正面 ({i}).png", png_bytes((40, 70, 90 + i)), "image/png"))
               for i in range(count)],
    )


def test_scheduler_only_sees_the_complete_batch(client, auth, settings, png_bytes, app, monkeypatch):
    observed = []
    original = tasks.create_task

    def interleave(*args, **kwargs):
        task = original(*args, **kwargs)
        # A second connection sees exactly what the background scheduler could claim now.
        with sqlite3.connect(settings.db_path) as db:
            observed.append(tuple(db.execute(f"select count(*) from {name}").fetchone()[0]
                                  for name in ("batch_jobs", "batch_items", "tasks")))
        return task

    monkeypatch.setattr(tasks, "create_task", interleave)
    result = submit(client, auth, png_bytes)
    assert result.status_code == 201, result.text
    assert observed == [(0, 0, 0), (0, 0, 0)]
    initial = result.json()
    assert all(i["task_id"] and i["status"] == "queued" for i in initial["items"])
    app.state.scheduler.drain()
    finished = client.get("/api/v1/batch-jobs/" + initial["id"], headers=auth).json()
    assert finished["counts"]["succeeded"] == 2


def test_no_orphan_task_if_second_registration_fails(client, auth, png_bytes, settings, monkeypatch):
    real = tasks.create_task
    calls = []

    def fail_during_publication(*args, **kwargs):
        task = real(*args, **kwargs)
        calls.append(task.id)
        if len(calls) == 2:
            raise AppError(422, "VALIDATION_ERROR", "导入参数错误")
        return task

    monkeypatch.setattr(tasks, "create_task", fail_during_publication)
    result = submit(client, auth, png_bytes)
    assert result.status_code == 422
    with sqlite3.connect(settings.db_path) as db:
        for name in ("batch_jobs", "batch_items", "tasks", "task_steps"):
            assert db.execute(f"select count(*) from {name}").fetchone()[0] == 0


def test_sanitized_collision_must_prefer_exact_raw_filename(png_bytes):
    first = png_bytes((7, 10, 5))
    second = png_bytes((45, 34, 23))
    matched = batch._prepare_items(
        [("主 图.png", first), ("主_图.png", second)],
        "filename,sku_id\n主_图.png,SKU1\n主 图.png,SKU2\n".encode(),
    )
    assert [row[2] for row in matched] == [second, first]


def test_unicode_normalization_and_path_in_csv(png_bytes):
    matched = batch._prepare_items(
        [("Café (1).png", png_bytes())],
        "filename,sku_id\nC:\\test\\Cafe\u0301 (1).png,product\n".encode(),
    )
    assert matched[0][0]["sku_id"] == "product"


def test_long_duplicate_skus_reserve_the_whole_suffix(png_bytes):
    files = [("a" * 70 + str(i % 2) + ".png", png_bytes()) for i in range(13)]
    rows = batch._prepare_items(files, None)
    assert len({row["sku_id"] for row, _, _ in rows}) == len(files)
    assert rows[0][0]["sku_id"] == "a" * 64
    assert rows[12][0]["sku_id"] == "a" * 61 + "_13"
    assert all(len(row["sku_id"]) <= 64 for row, _, _ in rows)


def test_partial_sheet_keeps_explicit_skus_and_disambiguates_leftovers(png_bytes):
    files = [("主图.png", png_bytes()), ("商品.png", png_bytes()), ("主图.png", png_bytes())]
    rows = batch._prepare_items(files, "filename,sku_id\n商品.png,主图\n".encode())
    assert [row["sku_id"] for row, _, _ in rows] == ["主图", "主图_2", "主图_3"]
    with pytest.raises(AppError) as error:
        batch._prepare_items(files, "filename,sku_id\n商品.png,AB\n主图.png,ab\n".encode())
    assert error.value.code == "DUPLICATE_SKU"



def test_rejects_bad_text_before_any_model_work(client, auth, app, png_bytes, settings):
    recipe = client.post("/api/v1/batch-recipes", headers=auth, json={
        "name": "提前核对", "channels": ["3:4"],
        "texts": {"headline": "{product_name}", "selling_point": "{selling_point}"},
    }).json()["id"]
    csv = "sku_id,filename,product_name,selling_point\nA,A.png,香氛,最佳选择\nB,B.png,晨雾,柔和留香\n"
    result = client.post("/api/v1/batch-jobs", headers=auth,
        data={"name": "文案预检", "recipe_id": recipe, "confirmed": "true"},
        files=[("files", (key+".png", png_bytes(), "image/png")) for key in ("A", "B")] +
              [("csv_file", ("list.csv", csv.encode(), "text/csv"))])
    assert result.status_code == 201, result.text
    job = result.json()
    blocked, ok = job["items"]
    assert blocked["status"] == "failed" and blocked["error_code"] == "COMPLIANCE_BLOCKED"
    assert blocked["task_id"] is None and "未调用模型" in blocked["error_message"]
    assert ok["task_id"] and ok["status"] == "queued"
    app.state.scheduler.drain()
    retried = client.post(f"/api/v1/batch-jobs/{job['id']}/retry-failed", headers=auth).json()
    assert retried["status"] == "partially_succeeded"
    assert retried["items"][0]["task_id"] is None
    with sqlite3.connect(settings.db_path) as db:
        assert db.execute("select count(*) from tasks").fetchone()[0] == 1
        assert db.execute("select count(*) from exports").fetchone()[0] == 1


def test_export_retry_uses_the_task_output_after_a_canvas_change(client, auth, app, settings, png_bytes):
    job = submit(client, auth, png_bytes, count=1).json()
    app.state.scheduler.drain()
    path = "/api/v1/batch-jobs/" + job["id"]
    item = client.get(path, headers=auth).json()["items"][0]
    version = item["version_id"]
    assert version and item["status"] == "succeeded"
    with sqlite3.connect(settings.db_path) as db:
        alternate = db.execute("select id from versions where project_id=? and id<>? limit 1",
                               (item["project_id"], version)).fetchone()[0]
        db.execute("update projects set current_version_id=? where id=?", (alternate, item["project_id"]))
        db.execute("update batch_items set status='failed',error_code='EXPORT_FAILED',version_id=NULL,"
                   "exports='[]' where id=?", (item["id"],))
        db.execute("update batch_jobs set status='failed' where id=?", (job["id"],))
    retry = client.post(path+"/retry-failed", headers=auth).json()["items"][0]
    assert retry["status"] == "succeeded" and retry["task_id"] == item["task_id"]
    assert retry["exports"][0]["version_id"] == version
    assert client.get("/api/v1/projects/" + item["project_id"], headers=auth).json()["current_version_id"] == alternate


def test_margin_extension_does_not_tile_the_product_or_reset_zeroes():
    from PIL import Image
    from app.services.batch_render import layout_board

    source = Image.new("RGB", (100, 100), "white")
    source.paste((255, 0, 0), (20, 20, 80, 80))
    board = layout_board(source, 300, 100, {"fill": "extend"})
    assert board.getpixel((150, 50)) == (255, 0, 0)
    assert board.getpixel((50, 50)) == board.getpixel((250, 50)) == (255, 255, 255)
    for fill in ("solid", "extend"):
        board = layout_board(source, 100, 100, {"fill": fill, "x": 0, "y": 0})
        assert board.getpixel((2, 2)) == (255, 0, 0)
        assert board.getpixel((50, 50)) != (255, 0, 0)


def test_logo_can_be_used_alone_without_dimming(tmp_path):
    from PIL import Image
    from app.services.batch_render import render_batch_export

    src, logo, dest = (tmp_path / name for name in ("src.png", "logo.png", "result.png"))
    Image.new("RGB", (200, 200), "white").save(src)
    Image.new("RGBA", (22, 15), "red").save(logo)
    for enabled in (True, False):
        render_batch_export(src, dest, 200, 200, logo=logo, overlay={"enabled": enabled, "veil": .5})
        with Image.open(dest) as out:
            assert out.getpixel((180, 16)) == ((255, 0, 0) if enabled else (255, 255, 255))
            assert out.getpixel((100, 100)) == (255, 255, 255)


def test_implicit_titles_and_blank_or_already_prefixed_prices_do_not_print():
    from types import SimpleNamespace
    item = SimpleNamespace(price="", original_filename="d0d0.png", product_name="d0d0",
                           sku_id="001", selling_point="")
    cfg = {"texts": {"headline": "{product_name}", "price": "¥{price}"}}
    assert batch._render_obj("{product_name}", batch._variables(item), "asset") == ""
    assert batch._overlay_texts(cfg, item) == {}
    item.price = "￥98"
    assert batch._overlay_texts(cfg, item) == {"price": "￥98"}



def test_mock_reframes_subject_for_every_extended_board(client, auth, app):
    import io
    from PIL import Image

    image = Image.new("RGB", (240, 360), "white")
    image.paste((205, 38, 40), (81, 32, 151, 311))
    buf = io.BytesIO()
    image.save(buf, format="PNG")
    channels = ["16:9", "9:16"]
    recipe = client.post("/api/v1/batch-recipes", headers=auth, json={
        "name": "画幅延展", "scene_description": "纯白背景",
        "channels": channels, "boards": {k: {"fill": "extend"} for k in channels},
        "overlay": {"enabled": False},
    }).json()["id"]
    result = client.post("/api/v1/batch-jobs", headers=auth,
        data={"name": "横竖适配", "recipe_id": recipe, "confirmed": "true"},
        files={"files": ("bottle.png", buf.getvalue(), "image/png")})
    job = result.json()
    app.state.scheduler.drain()
    item = client.get("/api/v1/batch-jobs/" + job["id"], headers=auth).json()["items"][0]
    assert item["status"] == "succeeded", item["error_message"]
    assert len(item["exports"]) == 2
    for record in item["exports"]:
        raw = client.get(record["file_url"], headers=auth).content
        with Image.open(io.BytesIO(raw)) as frame:
            assert frame.getpixel((frame.width//2, frame.height//2))[1] < 80
            assert frame.getpixel((frame.width//2, int(.04*frame.height)))[1] > 230
            assert frame.getpixel((frame.width//2, int(.9*frame.height)))[1] > 230
            # A stamped square expanded after composition would drag the watermark into the border.
            assert frame.crop((0, 0, 80, 80)).getextrema()[0][0] > 235
            assert (30, 40, 57) in {color for _, color in frame.crop((
                frame.width-155, frame.height-98, frame.width, frame.height,
            )).getcolors(16000)}



def test_local_portrait_leaves_space_for_copy_but_respects_manual_placement(tmp_path):
    from PIL import Image
    from app.services.batch_render import render_batch_export
    from app.services.studio import LocalSet

    cut = Image.new("RGBA", (120, 320), (16, 32, 64, 255))
    local = LocalSet(cut, "white", "left", 0)
    dest = tmp_path/"portrait.png"
    opts = dict(mock=True, local_set=local, headline="清晨", selling_point="淡香",
                overlay={"top": .09, "headline_size": 6.4, "selling_point_size": 3.6})
    render_batch_export(tmp_path/"source.png", dest, 540, 960, board={"fill": "extend"}, **opts)
    with Image.open(dest) as im:
        assert im.getpixel((270, 167))[0] > 245
        assert im.getpixel((270, 290))[0] < 60
    render_batch_export(tmp_path/"source.png", dest, 540, 960,
                        board={"fill": "extend", "y": .49}, **opts)
    with Image.open(dest) as im:
        assert im.getpixel((270, 167))[0] < 60



def test_text_shadows_are_composited_instead_of_solid_black(tmp_path):
    from PIL import Image
    from app.services.batch_render import render_batch_export

    source, dest = tmp_path/"paper.png", tmp_path/"caption.png"
    Image.new("RGB", (400, 400), "white").save(source)
    render_batch_export(source, dest, 400, 400, headline="Mira", price="299",
                        overlay={"ink": "#ffffff", "veil": 0})
    with Image.open(dest) as image:
        minimum, maximum = image.getextrema()[0]
        assert 125 <= minimum <= 165 and maximum == 255

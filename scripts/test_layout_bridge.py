"""Integration checks for the studio-side renderer extension, using disposable mock data."""
import io
import json
import secrets

import pytest
from fastapi.testclient import TestClient
from PIL import Image

from smoke import Settings, create_app, _make_product_image
from layout_bridge import install_layout_route

ROOT = '/api/v1/projects'


def canvas():
    out = io.BytesIO()
    image = Image.new('RGB', (800, 800), (127, 145, 159))
    image.putpixel((2, 17), (24, 0, 255))
    image.save(out, format='PNG')
    return out.getvalue()


@pytest.fixture()
def layout(tmp_path):
    token = secrets.token_hex(32)
    settings = Settings.from_env(data_dir=tmp_path, auth_token=token, model_mode='mock',
                                 scheduler_enabled=False)
    app = install_layout_route(create_app(settings))
    with TestClient(app, headers={'Authorization': 'Bearer ' + token}) as client:
        root = ROOT + '/' + client.post(ROOT, json={'name': '画板'}).json()['id']
        asset = client.post(root + '/assets', files={'file': ('test.png', _make_product_image(), 'image/png')})
        aid = asset.json()['id']

        def submit(raw=None, file='board.png', mime='image/png', path=root, **kwargs):
            spec = {'asset_id': aid, 'channel_key': '1:1', 'confirmed': True, **kwargs}
            return client.post(path + '/layout-exports', files={'file': (file, raw or canvas(), mime)},
                               data={'spec': json.dumps(spec)})

        yield client, root, submit


def test_restore_and_pixels(layout):
    client, root, submit = layout
    result = submit()
    assert result.status_code == 201, result.text
    exported = client.get(result.json()['file_url'])
    with Image.open(io.BytesIO(exported.content)) as saved:
        assert saved.size == (800, 800)
        assert saved.convert('RGB').tobytes() == Image.open(io.BytesIO(canvas())).tobytes()
    assert client.get(root).json()['current_version_id'] is None
    assert submit().status_code == 409
    assert len(client.get(root+'/versions').json()['items']) == 1
    assert submit(confirm_overwrite=True).status_code == 201


@pytest.mark.parametrize('options,code', [
    ({'raw': b'not png'}, 'INVALID_CANVAS'),
    ({'file': '../board.png'}, 'INVALID_FORMAT'),
    ({'mime': 'image/jpeg'}, 'INVALID_FORMAT'),
    ({'channel_key': '16:9'}, 'INVALID_CANVAS'),
    ({'confirmed': False}, 'CONFIRMATION_REQUIRED'),
    ({'confirmed': 'true'}, 'VALIDATION_ERROR'),
    ({'texts': ['最佳']}, 'COMPLIANCE_BLOCKED'),
    ({'asset_id': None}, 'SOURCE_REQUIRED'),
    ({'version_id': 'other'}, 'SOURCE_REQUIRED'),
])
def test_rejection_never_adds_version(layout, options, code):
    client, root, submit = layout
    res = submit(**options)
    assert res.status_code in (409, 422)
    assert res.json()['error']['code'] == code
    assert not client.get(root+'/versions').json()['items']
    assert not client.get(root+'/exports').json()['items']


def test_project_ownership_and_auth(layout):
    client, _, submit = layout
    other = ROOT + '/' + client.post(ROOT, json={'name': '另一个项目'}).json()['id']
    assert submit(path=other).status_code == 404
    del client.headers['Authorization']
    assert submit().status_code in (401, 403)


def test_batch_input_order_and_no_write(layout):
    client, _, _ = layout
    base = '/api/v1/studio-batch'
    assert client.get(base+'/quote/2').json() == {'count': 2, 'cost': 0, 'mode': 'mock', 'remaining': None}
    assert client.get(base+'/quote/31').status_code == 200
    assert client.get(base+'/quote/90').status_code == 200
    assert client.get(base+'/quote/91').status_code == 422
    assert client.get(base+'/quote/1', headers={'Authorization': ''}).status_code == 401
    files = [('files', (key+'.png', _make_product_image(), 'image/png')) for key in ['A', 'B']]
    csv = 'SKU编号,文件名,商品名,卖点,价格\n42,B.png,晨光,柔光,79'
    for encoding in ['utf-8-sig', 'gb18030']:
        result = client.post(base+'/inspect', files=files+[('csv_file', ('data.csv', csv.encode(encoding)))])
        rows = result.json()['items']
        assert [r['index'] for r in rows] == [1, 0]
        assert rows[0]['sku_id'] == '42' and rows[0]['selling_point'] == '柔光'
        assert rows[1]['product_name'] == 'A'
    for value in [b'sku_id\nC', b'sku_id,filename\nA,A.png\nA,B.png']:
        assert client.post(base+'/inspect', files=files+[('csv_file', ('data.csv', value))]).status_code == 422
    assert client.get('/api/v1/batch-jobs').json()['items'] == []
    assert client.get(base+'/archive/nonexistent').status_code == 404


def test_batch_archive_only_contains_job_exports(layout):
    from zipfile import ZipFile
    client, _, _ = layout
    base = '/api/v1/studio-batch/archive/'
    rid = client.post('/api/v1/batch-recipes', json={'name': '双图', 'channels': ['1:1']}).json()['id']
    files = [('files', (key+'.png', _make_product_image(), 'image/png')) for key in ['A', 'B']]
    job = client.post('/api/v1/batch-jobs', files=files,
                      data={'name': '双图', 'confirmed': 'true', 'recipe_id': rid}).json()
    assert client.get(base+job['id']).status_code == 409
    client.app.state.scheduler.drain()
    job = client.get('/api/v1/batch-jobs/'+job['id']).json()
    assert client.get(base+job['id'], headers={'Authorization': ''}).status_code == 401
    with ZipFile(io.BytesIO(client.get(base+job['id']).content)) as archive:
        assert archive.namelist() == ['01-A/800x800.png', '02-B/800x800.png']
        for item, name in zip(job['items'], archive.namelist()):
            assert archive.read(name) == client.get(item['exports'][0]['file_url']).content


def test_suite_archive_groups_by_shot(layout):
    from zipfile import ZipFile
    client, _, _ = layout
    job = client.post(
        '/api/v1/batch-jobs',
        files=[('files', ('A.png', _make_product_image(), 'image/png'))],
        data={'name': '套图归档', 'confirmed': 'true', 'suite_id': 'basic_suite'},
    ).json()
    assert job['workflow_id'] == 'basic_suite'
    client.app.state.scheduler.drain()
    job = client.get('/api/v1/batch-jobs/' + job['id']).json()
    archive = client.get('/api/v1/studio-batch/archive/' + job['id'])
    assert archive.status_code == 200
    with ZipFile(io.BytesIO(archive.content)) as bundle:
        names = bundle.namelist()
        assert len(names) == 12 and len(set(names)) == 12
        assert names[0].startswith('01-A-主图/800x800.png')
        assert names[4].startswith('02-A-场景图/800x800.png')
        assert names[8].startswith('03-A-细节图/800x800.png')
        assert all(name.endswith('.png') for name in names)
    # 2 个 SKU × 3 镜头 = 6 项，报价接口可接受 6 及更大的套图项数
    assert client.get('/api/v1/studio-batch/quote/6').json()['count'] == 6


def test_fixed_ui_batch_checks_before_execution():
    import asyncio
    import httpx
    from fastapi import Request
    from frontend_batch_smoke import NAME, CSV, PICTURES, approved

    async def validate(pictures=PICTURES, table=CSV, rid='fixture'):
        files = [('files', (name, data, 'image/png')) for name, data in pictures]
        files.append(('csv_file', ('products.csv', table, 'text/csv')))
        post = httpx.Request('POST', 'http://testserver', files=files,
                             data={'name': NAME, 'recipe_id': rid, 'confirmed': 'true'})

        async def receive():
            return {'type': 'http.request', 'body': post.read(), 'more_body': False}

        request = Request({'type': 'http', 'headers': [(k.lower(), v) for k, v in post.headers.raw]}, receive)
        return await approved(request, 'fixture')

    assert asyncio.run(validate())
    assert not asyncio.run(validate(pictures=PICTURES[::-1]))
    assert not asyncio.run(validate(table=CSV+b' '))
    assert not asyncio.run(validate(rid='other'))


def trial_save(client, root, *, aid=None, raw=None, name="trial.png", **extra):
    asset_id = aid or client.get(root + "/assets").json()["items"][0]["id"]
    spec = {"asset_id": asset_id, "scene": "ice", "channel_key": "1:1", "scale": .9,
            "x": .61, "y": .78, "shadow": True, "keep": False, **extra}
    return client.post(root + "/trial-versions",
                       files={"file": (name, raw if raw is not None else canvas(), "image/png")},
                       data={"spec": json.dumps(spec)})


def test_trial_auth_and_isolation(layout):
    client, root, _ = layout
    other = ROOT + "/" + client.post(ROOT, json={"name": "独立项目"}).json()["id"]
    aid = client.get(root + "/assets").json()["items"][0]["id"]
    assert trial_save(client, other, aid=aid).status_code == 404
    assert not client.get(other + "/versions").json()["items"]
    assert not client.get(root + "/versions").json()["items"]
    assert client.get("/api/v1/studio-trial/sets").content.startswith(b"\x89PNG")
    del client.headers["Authorization"]
    assert trial_save(client, root, aid=aid).status_code == 401
    assert client.get("/api/v1/studio-trial/sets").status_code == 401
    assert client.post("/api/v1/studio-trial/subject", files={"file": ("img.png", canvas(), "image/png")}).status_code == 401


def test_trial_matte_preserves_labels_and_protects_transparency(layout):
    import base64
    client, root, _ = layout
    url = "/api/v1/studio-trial/subject"

    def matte(image, mime="image/png"):
        raw = io.BytesIO()
        image.save(raw, format="PNG")
        return client.post(url, files={"file": ("photo.png", raw.getvalue(), mime)})

    image = Image.new("RGB", (200, 250), "white")
    image.paste((18, 42, 65), (60, 40, 140, 210))
    image.paste("white", (70, 120, 126, 140))
    result = matte(image).raise_for_status().json()
    assert result["method"] == "solid"
    with Image.open(io.BytesIO(base64.b64decode(result["mask"]))) as separated:
        alpha = separated.getchannel("A")
        assert alpha.getpixel((0, 0)) == 0 and alpha.getpixel((100, 130)) == 255
    assert matte(image, "image/jpeg").status_code == 415
    image = Image.new("RGBA", (200, 250), (0, 0, 0, 0))
    assert matte(image).json()["error"]["code"] == "EMPTY_SUBJECT"
    image.paste((40, 30, 25, 175), (60, 40, 140, 210))
    assert matte(image).json() == {"method": "alpha", "bounds": [.30, .16, .70, .84], "mask": None}
    image = Image.new("RGB", (100, 100), "black")
    image.paste("white", (0, 0, 50, 100))
    assert matte(image).json() == {"method": "whole", "bounds": [0, 0, 1, 1], "mask": None}
    assert not client.get(root + "/versions").json()["items"]
    assert len(client.get(root + "/assets").json()["items"]) == 1


def test_trial_creates_separate_recoverable_versions_without_tasks_or_exports(layout):
    client, root, _ = layout
    source = client.get(root + "/assets").json()["items"][0]
    original = client.get(source["preview_url"]).content
    before = client.get("/api/v1/usage").json()
    a = trial_save(client, root).raise_for_status().json()
    b = trial_save(client, root, scene="rouge", scale=1.2).raise_for_status().json()
    assert a["id"] != b["id"]
    assert b["meta"]["adapter"] == "local_studio"
    assert b["meta"]["source_asset_id"] == source["id"]
    assert b["meta"]["trial"]["scene"] == "rouge" and b["meta"]["trial"]["scale"] == 1.2
    assert {row["id"] for row in client.get(root+"/versions").json()["items"]} == {a["id"], b["id"]}
    with Image.open(io.BytesIO(client.get(a["file_url"]).content)) as saved:
        assert saved.size == (800, 800) and saved.getpixel((2, 17)) == (24, 0, 255)
    assert client.get(source["preview_url"]).content == original
    assert client.get(root + "/tasks").json()["items"] == []
    assert client.get(root + "/exports").json()["items"] == []
    assert before == client.get("/api/v1/usage").json()


@pytest.mark.parametrize("options,code", [
    ({"raw": b"not png"}, "INVALID_CANVAS"),
    ({"name": "../trial.png"}, "INVALID_FORMAT"),
    ({"scene": "unregistered"}, "VALIDATION_ERROR"),
    ({"x": -1}, "VALIDATION_ERROR"),
    ({"scale": 2}, "VALIDATION_ERROR"),
    ({"keep": "true"}, "VALIDATION_ERROR"),
    ({"channel_key": "16:9"}, "INVALID_CANVAS"),
    ({"prompt": "extra"}, "VALIDATION_ERROR"),
])
def test_invalid_trial_is_never_saved(layout, options, code):
    client, root, _ = layout
    result = trial_save(client, root, **options)
    assert result.status_code in (415, 422) and result.json()["error"]["code"] == code
    assert not client.get(root + "/versions").json()["items"]



def test_batch_preview_highlights_bad_rows_without_submitting(layout):
    client, _, _ = layout
    url = "/api/v1/studio-batch/inspect"
    files = [("files", (k + ".png", _make_product_image(), "image/png")) for k in ("aa", "bb")]
    rows = "sku_id,filename,selling_point\nL.0,bb.png,留香\nL.1,aa.png,最佳效果\n"
    files.append(("csv_file", ("test.csv", rows.encode("utf-8"), "text/csv")))
    styles = [None, {"selling_point": "{selling_point}"}]
    check = client.post(url, files=files, data={"proof": json.dumps(styles)})
    assert check.status_code == 422
    message = check.json()["error"]
    assert message["code"] == "COPY_BLOCKED"
    assert "第 2 行" in message["message"] and "最佳" in message["message"]
    assert "第 1 行" not in message["message"]
    assert client.post(url, files=files, data={"proof": "[null]"}).status_code == 200
    assert client.post(url, files=files, data={"proof": "not an array"}).status_code == 422
    assert not client.get("/api/v1/batch-recipes").json()["items"]
    assert not client.get("/api/v1/batch-jobs").json()["items"]
    assert len(client.get(ROOT).json()["items"]) == 1

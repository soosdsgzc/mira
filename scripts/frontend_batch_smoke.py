"""Isolated 3-4 UI verification. Default is mock. Only the fixed two-image batch can run."""
import argparse
import io
import logging
import secrets
import tempfile
import threading
import time
from datetime import datetime, timezone
from pathlib import Path
from zipfile import ZipFile

import uvicorn
from fastapi import Request
from fastapi.responses import JSONResponse
from fastapi.staticfiles import StaticFiles
from fastapi.testclient import TestClient
from PIL import Image

from batch_smoke import _product_png
from smoke import PRODUCT_ROOT, Settings, _write_record, create_app
from layout_bridge import install_layout_route
from app.services.batch import _estimated_cost

STAGE = '阶段3-4'
MARK = PRODUCT_ROOT / 'data' / 'frontend-3-4-once'
RECORD = PRODUCT_ROOT / 'docs' / 'evidence' / STAGE / '冒烟记录.md'
NAME = '双瓶系列 · 验收'
SIZES = {'1:1': (800, 800), '3:4': (1080, 1440), '9:16': (1080, 1920), '16:9': (1920, 1080)}
PICTURES = [('SKU01.png', _product_png(0)), ('SKU02.png', _product_png(1))]
CSV = ('sku_id,filename,product_name,selling_point,price\r\n'
       '"SKU01","SKU01.png","琥珀瓶","柔光系列","129"\r\n'
       '"SKU02","SKU02.png","海蓝瓶","清透系列","159"').encode()
RECIPE = {
    'name': '双瓶 · 柔光测试', 'channels': list(SIZES),
    'scene_description': '极简浅色台面，柔和窗光，电商主图',
    'mode': 'draft', 'relight_direction': 'top-left', 'relight_intensity': .6,
    'upscale_target': '2K',
    'texts': {'brand': 'LUNE', 'headline': '{product_name}',
              'selling_point': '{selling_point}', 'price': '¥{price}'},
    'overlay': {'veil': .2, 'headline_size': 6.4, 'price_size': 6},
    'state': {'studio': {'asset': '__ASSET__', 'selected': 'a', 'ratio': '1:1'}},
}


def restrict_cost(app, settings):
    # Fixed 512px fixtures, short prompt, 2 analyses, 10 single-image edits at most.
    if (settings.api_vlm_model != 'deepseek-flash' or
            settings.api_image_model != 'qwen-image-2.1-pro' or
            any(m and m != settings.api_image_model for m in (
                settings.api_mask_model, settings.api_relight_model, settings.api_upscale_model)) or
            not 0 < settings.cost_per_image_cny <= .25 or
            not 0 < settings.cost_per_1k_input_tokens_cny <= .01 or
            not 0 < settings.cost_per_1k_output_tokens_cny <= .02 or
            not 0 < _estimated_cost(settings, 2) <= 3):
        raise RuntimeError('模型或单价变化，停止联调')
    adapter = app.state.adapter
    original = adapter._request_json
    remaining = {'image': 10, 'vlm': 2}
    lock = threading.Lock()

    def bounded(method, **kwargs):
        kind = 'image' if kwargs.get('files') else 'vlm'
        with lock:
            if not MARK.exists() or remaining[kind] <= 0:
                raise RuntimeError('本次联调已达调用上限')
            remaining[kind] -= 1
        if kind == 'image':
            if str(kwargs['data']['n']) != '1':
                raise RuntimeError('每步仅允许一张图片')
        else:
            kwargs['json_body']['max_tokens'] = 4096
        return original(method, **kwargs)

    adapter._request_json = bounded


async def approved(request, recipe_id):
    # Parse a copy and leave the cached body intact for FastAPI's form validation.
    raw = await request.body()

    async def receive():
        return {'type': 'http.request', 'body': raw, 'more_body': False}

    async with Request(request.scope, receive).form(max_files=3, max_fields=3) as form:
        files = [(part.filename, await part.read()) for part in form.getlist('files')]
        csv = form.get('csv_file')
        return (len(form.multi_items()) == 6 and files == PICTURES and csv is not None and
                await csv.read() == CSV and form['name'] == NAME and
                form['recipe_id'] == recipe_id and form['confirmed'] == 'true')


def monitor(client, job_id, start, model, real):
    passed, retries, counts = False, 0, {}
    summary = '批量前端验证未通过'
    try:
        last = None
        while time.monotonic()-start < 900:
            job = client.get('/api/v1/batch-jobs/'+job_id).raise_for_status().json()
            state = [item['status'] for item in job['items']]
            if state != last:
                print('SKU 进度', state, flush=True)
                last = state
            if job['status'] not in ('queued', 'running'):
                break
            time.sleep(1.5)
        usage = client.get('/api/v1/usage').json()
        counts = usage['counts']
        print('估算用量', usage['spent_cny'], '元', counts, flush=True)
        verified = []
        for item in job['items']:
            if not all((item.get(field) or '').strip() for field in ('auto_prompt', 'auto_prompt_en')):
                return
            root = '/api/v1/projects/'+item['project_id']
            audit = client.get(root+'/audit', params={'limit': 500}).json()['items']
            retries += sum(e['event_type'] == 'model_call' and e['decision'] == 'failed' for e in audit)
            versions = client.get(root+'/versions').json()['items']
            if real and not any((v.get('meta') or {}).get('adapter') == 'cloud_api' for v in versions):
                return
            if {out['channel_key'] for out in item['exports']} != set(SIZES):
                return
            for out in item['exports']:
                raw = client.get(out['file_url']).raise_for_status().content
                with Image.open(io.BytesIO(raw)) as image:
                    if image.format != 'PNG' or image.size != SIZES[out['channel_key']]:
                        return
                    image.verify()
                verified.append(raw)
        archive = client.get('/api/v1/studio-batch/archive/'+job_id).raise_for_status().content
        with ZipFile(io.BytesIO(archive)) as bundle:
            if sorted(verified) != sorted(bundle.read(n) for n in bundle.namelist()):
                return
        if (job['status'] == 'succeeded' and job['counts']['succeeded'] == 2 and len(verified) == 8
                and (not real or (counts['vlm_calls'] == 2 and 1 <= counts['image_units'] <= 10
                                   and 0 < usage['spent_cny'] <= 3))):
            passed = True
            summary = f"2/2 SKU 双语提示词、8/8 PNG 尺寸和 ZIP 一致，估算 ¥{usage['spent_cny']}"
    finally:
        elapsed = round(time.monotonic()-start, 2)
        if real:
            _write_record(STAGE, model, {
                'time': datetime.now(timezone.utc).strftime('%Y-%m-%d %H:%M:%S'),
                'chain': '前端批量确认→合成图与固定 CSV→真实生成→四渠道→下载', 'req': job_id,
                'in_tok': str(counts.get('prompt_tokens', '-')),
                'out_tok': str(counts.get('completion_tokens', '-')), 'first': '-',
                'total': f'{elapsed}s', 'schema': summary, 'retry': str(retries),
                'result': '通过' if passed else '失败'})
        print('真实' if real else '模拟', summary, elapsed, flush=True)


def run(tmp, real):
    logging.getLogger('httpx').setLevel(logging.WARNING)
    port = 4198 if real else 4197
    host = f'127.0.0.1:{port}'
    token = secrets.token_hex(32)
    if real and (MARK.exists() or (RECORD.exists() and '前端批量确认' in RECORD.read_text())):
        raise RuntimeError('本阶段前端批量联调已执行')
    settings = Settings.from_env(data_dir=tmp, auth_token=token, scheduler_enabled=True,
                                 model_mode='api' if real else 'mock')
    settings.monthly_budget_cny = 3
    app = install_layout_route(create_app(settings))
    claimed = False

    def deny():
        return JSONResponse({'error': {'code': 'SMOKE_ONLY', 'message': '限预设双图、表格、配方和批次名'}}, 403)

    @app.middleware('http')
    async def limited(request: Request, call_next):
        nonlocal claimed
        path = request.url.path
        if request.headers.get('host') == 'testserver':
            if request.headers.get('authorization') != 'Bearer '+token:
                return deny()
            return await call_next(request)
        if request.headers.get('host') != host:
            return deny()
        if not path.startswith('/api/'):
            return await call_next(request)
        if (request.headers.get('x-studio') != '1' or
                request.headers.get('origin', 'http://'+host) != 'http://'+host):
            return deny()
        submit = request.method == 'POST' and path == '/api/v1/batch-jobs'
        if submit:
            if not await approved(request, recipe_id) or claimed:
                return deny()
            if real:
                MARK.parent.mkdir(exist_ok=True)
                MARK.touch(exist_ok=False)
            claimed = True
        elif request.method != 'GET' and not (
                request.method == 'POST' and path == '/api/v1/studio-batch/inspect'):
            return deny()
        headers = [(k, v) for k, v in request.scope['headers'] if k != b'authorization']
        request.scope['headers'] = headers + [(b'authorization', ('Bearer '+token).encode())]
        start = time.monotonic()
        response = await call_next(request)
        if submit and response.status_code == 201:
            job = client.get('/api/v1/batch-jobs').json()['items'][0]
            threading.Thread(target=monitor, args=(client, job['id'], start, model, real),
                             daemon=False).start()
        return response

    client = TestClient(app, headers={'Authorization': 'Bearer '+token})
    status = client.get('/api/v1/models').json()
    if real:
        if status['mode'] != 'api' or not status['ready']:
            raise RuntimeError('云端模型未就绪')
        restrict_cost(app, settings)
    model = f"DeepSeek {settings.api_vlm_model} + AIHubMix {settings.api_image_model}"
    recipe_id = client.post('/api/v1/batch-recipes', json=RECIPE).raise_for_status().json()['id']
    app.mount('/', StaticFiles(directory=PRODUCT_ROOT/'frontend'/'dist', html=True))
    print('双图固定联调，等待页面确认 http://'+host, flush=True)
    uvicorn.run(app, host='127.0.0.1', port=port, access_log=False, log_level='warning')


if __name__ == '__main__':
    parser = argparse.ArgumentParser()
    flags = parser.add_mutually_exclusive_group()
    flags.add_argument('--fixtures', type=Path)
    flags.add_argument('--authorized-once', action='store_true')
    args = parser.parse_args()
    if args.fixtures:
        args.fixtures.mkdir(parents=True, exist_ok=False)
        for name, data in PICTURES+[('products.csv', CSV)]:
            (args.fixtures/name).write_bytes(data)
    else:
        with tempfile.TemporaryDirectory(prefix='studio-ui-batch-') as directory:
            run(Path(directory), args.authorized_once)

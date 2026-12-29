"""Reopen a temporary project with the packaged service. No model calls or user data."""
import json
import os
import secrets
import socket
import subprocess
import sys
import tempfile
import time
from contextlib import contextmanager
from pathlib import Path

import httpx
from workdesk_check import save_desk, verify_desk
from trial_check import save_trial, verify_trial
from repair_check import save_repair, verify_repair
from template_check import save_template, verify_template
from campaign_check import save_campaign, verify_campaign
from delivery_check import save_delivery, verify_delivery
from catalog_check import save_catalog, verify_catalog
from pricing_check import save_pricing, verify_pricing
from finals_check import save_finals, verify_finals
from launch_check import save_launch, verify_launch
from event_check import write_event, verify_event
from series_check import write_series, verify_series


@contextmanager
def service(exe, data):
    secret = secrets.token_urlsafe(32)
    with socket.socket() as sock:
        sock.bind(('127.0.0.1', 0))
        port = sock.getsockname()[1]
    proc = subprocess.Popen(
        [exe, '--host', '127.0.0.1', '--port', str(port), '--data-dir', data],
        cwd=exe.parent, env={**os.environ, 'APP_MODEL_MODE': 'mock', 'APP_AUTH_TOKEN': secret},
        stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    try:
        with httpx.Client(base_url=f'http://127.0.0.1:{port}/api/v1/', trust_env=False,
                          headers={'Authorization': 'Bearer ' + secret}) as client:
            for _ in range(200):
                if proc.poll() is not None:
                    raise RuntimeError('安装副本服务提前退出')
                try:
                    if client.get('health').is_success:
                        break
                except httpx.ConnectError:
                    pass
                time.sleep(.1)
            assert client.get('models').json()['mode'] == 'mock'
            yield client, proc.pid
    finally:
        proc.terminate()
        proc.wait(timeout=12)


def check(exe, tmp):
    from PIL import Image
    from io import BytesIO

    evidence = Path(__file__).resolve().parents[1] / 'docs/evidence'
    source = (evidence / '阶段3-1/实际导出-1x1.png').read_bytes()
    board = (evidence / '阶段3-2/原图排版-16x9.png').read_bytes()
    with service(exe, tmp) as (client, first):
        project = client.post('projects', json={'name': '临时恢复检查'}).raise_for_status().json()
        root = 'projects/' + project['id']
        asset = client.post(root+'/assets', files={'file': ('bottle.png', source, 'image/png')})
        aid = asset.raise_for_status().json()['id']
        saved_trial = save_trial(client, root, aid)
        saved_desk = save_desk(client)
        saved_repair = save_repair(client)
        saved_template = save_template(client)
        saved_campaign = save_campaign(client)
        saved_delivery = save_delivery(client)
        saved_catalog = save_catalog(client)
        saved_pricing = save_pricing(client)
        saved_finals = save_finals(client)
        saved_launch = save_launch(client)
        saved_series = write_series(client)
        saved_event = write_event(client)
        state = {'studio': {'asset': aid, 'selected': 'a', 'ratio': '16:9', 'editions': {aid: {
            'boards': {'16:9': {'x': .60, 'caption': '琥珀晨光', 'tone': {'high': -15},
                     'items': [{'id': 'cost', 'name': '价格', 'text': '¥299', 'size': .1,
                                'x': .1, 'y': .5, 'w': .25, 'h': .13, 'color': '#eeeeee'}]}},
            'scene': 'water',
            'zones': [{'id': 'cap', 'name': '瓶盖', 'x': .4, 'y': .2,
                       'w': .2, 'h': .06, 'checked': True}],
            'strokes': [{'tool': 'keep', 'size': .04, 'points': [.5, .51]}]}}}}
        client.put(root+'/canvas', json={'base_revision': 0, 'state': state}).raise_for_status()
        export = client.post(root+'/layout-exports', files={'file': ('board.png', board, 'image/png')},
                             data={'spec': json.dumps({'asset_id': aid, 'channel_key': '16:9',
                                                       'texts': ['琥珀晨光'], 'confirmed': True})})
        url = export.raise_for_status().json()['file_url']
        assert client.get('studio-batch/quote/1').json()['cost'] == 0
        rid = client.post('batch-recipes', json={'name': '安装包恢复', 'channels': ['1:1']}).json()['id']
        batch = client.post('batch-jobs', files={'files': ('SKU.png', source, 'image/png')},
                            data={'name': '跨进程批次', 'recipe_id': rid, 'confirmed': 'true'})
        job = batch.raise_for_status().json()
        batch_url = 'batch-jobs/'+job['id']
    with service(exe, tmp) as (client, second):
        assert first != second
        verify_trial(client, root, saved_trial)
        verify_desk(client, saved_desk)
        verify_repair(client, saved_repair)
        print('安装副本恢复通过：试拍场景、商品位置、原图关联、像素与零模型任务')
        verify_template(client, saved_template)
        verify_campaign(client, saved_campaign)
        verify_delivery(client, saved_delivery)
        verify_catalog(client, saved_catalog)
        verify_pricing(client, saved_pricing)
        verify_finals(client, saved_finals)
        verify_launch(client, saved_launch)
        verify_series(client, saved_series)
        verify_event(client,saved_event)
        assert client.get('batch-recipes/'+rid).json()['name'] == '安装包恢复'
        for _ in range(150):
            restored = client.get(batch_url).raise_for_status().json()
            if restored['status'] == 'succeeded':
                break
            time.sleep(.1)
        assert restored['status'] == 'succeeded' and restored['counts']['succeeded'] == 1, restored['status']
        assert restored['items'][0]['project_id'] == job['items'][0]['project_id']
        assert client.get('studio-batch/archive/'+job['id']).raise_for_status().content.startswith(b'PK')
        print('安装副本恢复通过：配方、批次、商品项目、后台执行和 ZIP')
        assert client.get(root+'/canvas').raise_for_status().json()['state'] == state
        assert client.get(root+'/assets').json()['items'][0]['id'] == aid
        assert client.get(root+'/exports').json()['items'][0]['file_url'] == url
        pixels = client.get(url.removeprefix('/api/v1/')).raise_for_status().content
        with Image.open(BytesIO(pixels)) as out, Image.open(BytesIO(board)) as ref:
            assert out.size == ref.size == (1920, 1080)
            assert out.convert('RGB').tobytes() == ref.convert('RGB').tobytes()
        print('安装副本恢复通过', first, '→', second, '素材、笔触、调光、核对区域、价格、文案、画板位置与导出 PNG 像素一致')


if __name__ == '__main__':
    with tempfile.TemporaryDirectory(prefix='studio-package-check-') as temp:
        check(Path(sys.argv[1]).resolve() / 'Contents/Resources/runtime/studio-api', temp)

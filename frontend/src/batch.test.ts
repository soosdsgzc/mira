// @vitest-environment jsdom
import { afterEach, describe, it, expect, vi } from 'vitest'
import {
  affordable,
  appendRows,
  batchApi,
  csvFor,
  defaults,
  formFor,
  prepareRecipe,
  renderCopy,
  template,
  validateRows,
  working,
  type Job,
  type Quote,
} from './batch'
import { readState } from './document'
import { defaultBoard } from './recipe'
import { initialLayers } from './layout'

const file = new File(['image'], 'a.png', { type: 'image/png' })
const row = {
  file,
  index: 0,
  filename: file.name,
  sku_id: 'SKU1',
  product_name: '原图, "样品"',
  selling_point: '柔光',
  price: '123',
}
const quote: Quote = { count: 1, mode: 'api', cost: 1.262, remaining: 3 }
const recipe = { ...defaults, id: 'rid' }
afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})
describe('批量工作台', () => {
  it('配方与副本只提交场景描述，不携带旧版手动提示词', async () => {
    expect(defaults).not.toHaveProperty('prompt')
    const legacy = { ...defaults, scene_description: '窗边柔光', prompt: '遗留值' }
    const network = vi
      .fn()
      .mockResolvedValue(Response.json({ ...recipe, scene_description: '窗边柔光' }))
    vi.stubGlobal('fetch', network)
    const saved = await batchApi.save(legacy)
    expect(saved.scene_description).toBe('窗边柔光')
    expect(saved).not.toHaveProperty('prompt')
    expect(prepareRecipe({ ...legacy, id: 'old' })).not.toHaveProperty('prompt')
    const [url, options] = network.mock.calls[0]
    expect(url).toBe('/api/v1/batch-recipes')
    const body = JSON.parse(options.body)
    expect(body).toMatchObject({ scene_description: '窗边柔光', channels: defaults.channels })
    expect(Object.keys(body).filter((k) => k.includes('prompt'))).toEqual([])
  })
  it('兼容缺少自动提示词字段的旧任务，并保留中英文响应', async () => {
    const item = {
      sku_id: 'S',
      id: 'i',
      status: 'queued',
      original_filename: 'a.png',
      project_id: 'p',
      exports: [],
    }
    const response = {
      id: 'a',
      name: '测试',
      recipe_id: 'r',
      recipe_name: '配方',
      status: 'running',
      channels: ['1:1'],
      created_at: '2026-12-24',
      estimated_cost_cny: 0,
      total_items: 3,
      counts: { queued: 1, running: 1, paused: 0, succeeded: 1, failed: 0, canceled: 0 },
      items: [
        item,
        { ...item, id: 'j', auto_prompt: null, auto_prompt_en: null },
        { ...item, id: 'k', auto_prompt: '左上方窗光', auto_prompt_en: 'Window light' },
      ],
    }
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(Response.json(response)))
    const result = await batchApi.job('a')
    expect(result.items[0].auto_prompt).toBeUndefined()
    expect(result.items[1].auto_prompt).toBeNull()
    expect(result.items[2]).toMatchObject({
      auto_prompt: '左上方窗光',
      auto_prompt_en: 'Window light',
    })
  })
  it('禁止重复 SKU 和空行', () => {
    expect(() => validateRows([row, { ...row, sku_id: ' sku1 ' }])).toThrow('重复')
    expect(() => validateRows([{ ...row, product_name: ' ' }])).toThrow('补全')
  })
  it('不提交空文件、多于 30 张的批次或非表格附件', () => {
    expect(() => formFor([])).toThrow()
    expect(() => formFor(new Array(31).fill(file))).toThrow()
    expect(() => formFor([file], file)).toThrow()
    expect(() => formFor([new File([], 'empty.png')])).toThrow()
    expect(formFor([file, file]).getAll('files')).toHaveLength(2)
  })
  it('保留引号、逗号和换行，变量值不递归替换', async () => {
    const csv = csvFor([{ ...row, selling_point: '一\n二' }])
    const text = await new Promise<string>((resolve) => {
      const r = new FileReader()
      r.onload = () => resolve(String(r.result))
      r.readAsText(csv)
    })
    expect(text).toContain('"原图, ""样品""","一\n二","123"')
    expect(renderCopy('{product_name} · {price}', { ...row, product_name: '{price}' })).toBe(
      '{price} · 123',
    )
  })
  it('只携带画板布局，按新资产绑定文字和规格', () => {
    const boards = template({ '9:16': { ...defaultBoard, items: initialLayers(false) } })
    const state = prepareRecipe({ ...defaults, state: { studio: { batchBoards: boards } } }).state
    const raw = JSON.parse(
      JSON.stringify(state).replaceAll('__ASSET__', 'fresh').replaceAll('{price}', '¥99'),
    ).studio
    const doc = readState(raw)
    expect(doc.ratio).toBe('9:16')
    expect(doc.editions.fresh.boards['9:16'].items.find((x) => x.name === '价格')?.text).toBe('¥99')
    expect(doc.editions.fresh.strokes).toEqual([])
  })
  it('纯图不传文案', () =>
    expect(
      prepareRecipe({ ...defaults, overlay: { ...defaults.overlay, enabled: false } }).texts,
    ).toBeNull())
  it('运行与排队中轮询，其他状态停止', () => {
    for (const status of [
      'queued',
      'running',
      'failed',
      'partially_succeeded',
      'succeeded',
      'paused',
      'canceled',
    ])
      expect(working({ status } as Job)).toBe(['queued', 'running'].includes(status))
  })
  it('同额可提交，无额度上限可提交，余额不足拦截', () => {
    expect(affordable({ ...quote, remaining: 1.262 })).toBe(true)
    expect(affordable({ ...quote, remaining: null })).toBe(true)
    expect(affordable({ ...quote, remaining: 1.26 })).toBe(false)
  })
  it.each([{ mode: 'mock' as const }, { cost: 1.3 }, { count: 2 }, { remaining: 0 }])(
    '重新报价变化时禁止创建 %o',
    async (patch) => {
      vi.spyOn(batchApi, 'quote').mockResolvedValue({ ...quote, ...patch })
      const network = vi.fn()
      vi.stubGlobal('fetch', network)
      await expect(batchApi.submit('test', recipe, [row], quote)).rejects.toThrow('核对')
      expect(network).not.toHaveBeenCalled()
    },
  )
  it('超时后不重发批量 POST', async () => {
    vi.spyOn(batchApi, 'quote').mockResolvedValue(quote)
    const network = vi.fn().mockRejectedValue(Error('timeout'))
    vi.stubGlobal('fetch', network)
    await expect(batchApi.submit('test', recipe, [row], quote)).rejects.toThrow('无法连接')
    expect(network).toHaveBeenCalledTimes(1)
    const [url, options] = network.mock.calls[0]
    expect(url).toBe('/api/v1/batch-jobs')
    expect(options.body.get('confirmed')).toBe('true')
    expect(options.body.get('recipe_id')).toBe(recipe.id)
    expect(options.body.get('csv_file').name).toBe('products.csv')
  })
  it('提交按渠道画板适配与固定 seed，过滤未选渠道的 boards', () => {
    const body = prepareRecipe({
      ...defaults,
      channels: ['1:1', '16:9'],
      seed: 20261224,
      boards: {
        '16:9': { fill: 'extend', x: 0.5, y: 0.4, zoom: 1.05, paper: '#e8e4dc' },
        '9:16': { fill: 'solid', x: 0.5, y: 0.5, zoom: 1, paper: '#112233' },
      },
    })
    expect(body.seed).toBe(20261224)
    expect(Object.keys(body.boards)).toEqual(['16:9'])
    expect(body.boards['16:9'].fill).toBe('extend')
  })
  it('多风格提交重复 recipe_ids，并携带一致性与风格字段', async () => {
    const second = { ...recipe, id: 'rid2', name: '水影风格' }
    vi.spyOn(batchApi, 'quote').mockResolvedValue({ ...quote, count: 2, cost: 2.5 })
    const network = vi.fn().mockResolvedValue(
      Response.json({
        id: 'job1',
        name: 'test',
        recipe_id: 'rid',
        recipe_name: '柔光 · 商品主图 / 水影风格',
        status: 'queued',
        channels: ['1:1'],
        styles: [
          { key: 'style1', recipe_id: 'rid', recipe_name: '柔光 · 商品主图' },
          { key: 'style2', recipe_id: 'rid2', recipe_name: '水影风格' },
        ],
        created_at: '2026-12-24',
        estimated_cost_cny: 2.5,
        total_items: 2,
        counts: { queued: 2, running: 0, paused: 0, succeeded: 0, failed: 0, canceled: 0 },
        items: [
          {
            ...row,
            id: 'i1',
            status: 'queued',
            original_filename: 'a.png',
            project_id: 'p1',
            exports: [],
            style_key: 'style1',
            style_name: '柔光 · 商品主图',
          },
        ],
      }),
    )
    vi.stubGlobal('fetch', network)
    const created = await batchApi.submit(
      'test',
      recipe,
      [row],
      { ...quote, count: 2, cost: 2.5 },
      [recipe, second],
    )
    expect(batchApi.quote).toHaveBeenCalledWith(2)
    const [url, options] = network.mock.calls[0]
    expect(url).toBe('/api/v1/batch-jobs')
    expect(options.body.getAll('recipe_id')).toEqual([recipe.id])
    expect(options.body.getAll('recipe_ids')).toEqual([recipe.id, second.id])
    expect(created.styles.map((s: { key: string }) => s.key)).toEqual(['style1', 'style2'])
    expect(created.items[0].style_name).toBe('柔光 · 商品主图')
  })
  it('一致性报告按风格请求，路径守卫允许 style_key 查询', async () => {
    const network = vi.fn().mockResolvedValue(
      Response.json({
        job_id: 'job1',
        style_key: 'style2',
        method: 'rgb_histogram_similarity',
        sku_count: 2,
        image_count: 2,
        score: 0.82,
        shared_seed: 20261224,
        shared_layout: true,
        note: '辅助指标',
      }),
    )
    vi.stubGlobal('fetch', network)
    const report = await batchApi.consistency('job1', 'style2')
    expect(report.score).toBe(0.82)
    expect(network.mock.calls[0][0]).toBe('/api/v1/batch-jobs/job1/consistency?style_key=style2')
  })
})

describe('v1.9 批量模板与本机品牌', () => {
  const suite = {
    ...defaults,
    id: 'basic_suite',
    name: '基础套图',
    description: '商品三镜头',
    overlay: { ...defaults.overlay, ink: undefined },
    shots: ['hero', 'scene', 'white_detail'].map((key, i) => ({
      key,
      name: ['主图', '场景', '特写'][i],
      scene_description: '柔光',
    })),
  }
  const kit = {
    brand_name: 'LUNE',
    slogan: null,
    font_family: 'pingfang' as const,
    primary_color: '#a8cff4',
    text_color: '#FFFFFF',
    price_prefix: '',
    updated_at: null,
    logo_url: null,
  }
  const price = { ...quote, mode: 'mock' as const, cost: 0, count: 6 }
  it('读取场景与未指定文字色的套图，保留每个镜头和画幅', async () => {
    const scene = {
      id: 'cool-float',
      name: '冷调悬浮',
      category: '数码',
      description: '侧光',
      scene_description: '悬浮石台',
      accent: '#aaccee',
    }
    const fetcher = vi
      .fn()
      .mockResolvedValueOnce(Response.json({ items: [scene] }))
      .mockResolvedValueOnce(Response.json({ items: [suite] }))
    vi.stubGlobal('fetch', fetcher)
    expect(await batchApi.sceneTemplates()).toEqual([scene])
    const [plan] = await batchApi.suiteTemplates()
    expect(plan.shots).toEqual(suite.shots)
    expect(plan.channels).toHaveLength(4)
    expect(plan.overlay.ink).toBeUndefined()
    expect(fetcher.mock.calls.map(([path]) => path)).toEqual([
      '/api/v1/scene-templates',
      '/api/v1/suite-templates',
    ])
  })
  it('两商品三镜头按六次报价，提交仅携带 suite_id，并保留工作流和镜头', async () => {
    const job = {
      id: 'job',
      name: '套图',
      workflow_id: suite.id,
      workflow_name: suite.name,
      recipe_id: 'suite:basic_suite',
      recipe_name: suite.name,
      status: 'queued',
      created_at: '2026-12-24',
      channels: suite.channels,
      total_items: 6,
      estimated_cost_cny: 0,
      counts: { queued: 6, running: 0, failed: 0, canceled: 0, succeeded: 0, paused: 0 },
      styles: suite.shots.map((s) => ({
        key: s.key,
        recipe_id: 'suite:basic_suite',
        recipe_name: s.name,
      })),
      items: [
        {
          id: 'first',
          sku_id: 'SKU1',
          project_id: 'p',
          original_filename: 'a.png',
          style_key: 'hero',
          style_name: '主图',
          status: 'queued',
          exports: [],
        },
      ],
    }
    const network = vi
      .fn()
      .mockResolvedValueOnce(Response.json(price))
      .mockResolvedValueOnce(Response.json(job))
    vi.stubGlobal('fetch', network)
    const created = await batchApi.submit(' 套图 ', suite, [row, { ...row, sku_id: 'SKU2' }], price)
    expect(network.mock.calls[0][0]).toBe('/api/v1/studio-batch/quote/6')
    const [url, { body, method }] = network.mock.calls[1]
    expect([url, method]).toEqual(['/api/v1/batch-jobs', 'POST'])
    expect([body.get('name'), body.get('suite_id'), body.get('confirmed')]).toEqual([
      '套图',
      'basic_suite',
      'true',
    ])
    expect(body.has('recipe_id') || body.has('recipe_ids')).toBe(false)
    expect(body.getAll('files')).toHaveLength(2)
    expect(body.get('csv_file').name).toBe('products.csv')
    expect(created).toMatchObject({
      workflow_id: 'basic_suite',
      workflow_name: '基础套图',
      styles: job.styles,
    })
    expect(created.items[0].style_key).toBe('hero')
  })
  it('拒绝套图混合配方、重复镜头及与商品数不匹配的报价', async () => {
    const network = vi.fn()
    vi.stubGlobal('fetch', network)
    const ask = vi.spyOn(batchApi, 'quote').mockResolvedValue(price)
    await expect(batchApi.submit('套图', suite, [row], price, [recipe])).rejects.toThrow('不能')
    await expect(
      batchApi.submit('套图', { ...suite, shots: [suite.shots[0], suite.shots[0]] }, [row], price),
    ).rejects.toThrow()
    expect(ask).not.toHaveBeenCalled()
    await expect(batchApi.submit('套图', suite, [row], price)).rejects.toThrow('核对')
    expect(ask).toHaveBeenCalledWith(3)
    expect(network).not.toHaveBeenCalled()
  })
  it('30 件套图复核 90 次报价，费用变动后不创建', async () => {
    const network = vi.fn()
    vi.stubGlobal('fetch', network)
    const ask = vi
      .spyOn(batchApi, 'quote')
      .mockResolvedValue({ ...quote, count: 90, cost: 110, remaining: 150 })
    const products = Array.from({ length: 30 }, (_, i) => ({ ...row, sku_id: 'A' + i }))
    await expect(
      batchApi.submit('套图', suite, products, { ...quote, count: 90, cost: 109, remaining: 150 }),
    ).rejects.toThrow('核对')
    expect(ask).toHaveBeenCalledWith(90)
    expect(network).not.toHaveBeenCalled()
  })
  it('品牌整体保存剔除只读字段，可清空价格前缀，非法颜色不会写入', async () => {
    const net = vi
      .fn()
      .mockResolvedValueOnce(Response.json(kit))
      .mockResolvedValueOnce(Response.json(kit))
    vi.stubGlobal('fetch', net)
    const initial = await batchApi.brandKit()
    await batchApi.saveBrandKit(initial)
    expect(net.mock.calls[1][0]).toBe('/api/v1/brand-kit')
    expect(net.mock.calls[1][1].method).toBe('PUT')
    const body = JSON.parse(net.mock.calls[1][1].body)
    expect(body.price_prefix).toBe('')
    expect(body).not.toHaveProperty('updated_at')
    expect(body).not.toHaveProperty('logo_url')
    expect(() => batchApi.saveBrandKit({ ...kit, text_color: 'blue' })).toThrow()
    expect(net).toHaveBeenCalledTimes(2)
  })
  it('Logo 上传、带鉴权标记取回 PNG 与移除使用同一固定路径', async () => {
    const path = '/api/v1/brand-kit/logo'
    const decode = vi.fn().mockResolvedValue({ close: vi.fn() })
    vi.stubGlobal('createImageBitmap', decode)
    const net = vi
      .fn()
      .mockResolvedValueOnce(Response.json({ ...kit, logo_url: path }))
      .mockResolvedValueOnce(new Response('image bytes'))
      .mockResolvedValueOnce(Response.json(kit))
    vi.stubGlobal('fetch', net)
    await expect(
      batchApi.uploadBrandLogo(
        new File([new Uint8Array(5242881)], 'big.png', { type: 'image/png' }),
      ),
    ).rejects.toThrow('5 MB')
    await expect(
      batchApi.uploadBrandLogo(new File(['x'], 'fake.html', { type: 'image/png' })),
    ).rejects.toThrow('PNG')
    expect(net).not.toHaveBeenCalled()
    expect((await batchApi.uploadBrandLogo(file)).logo_url).toBe(path)
    expect(net.mock.calls[0][1].body.get('file').name).toBe('a.png')
    expect((await batchApi.logoBlob()).type).toBe('image/png')
    expect((await batchApi.deleteBrandLogo()).logo_url).toBeNull()
    expect(
      net.mock.calls.map(([url, opts]) => [url, opts.method, opts.headers['X-Studio']]),
    ).toEqual(['POST', 'GET', 'DELETE'].map((method) => [path, method, '1']))
  })
  it('一致性允许模板镜头下划线，拒绝夹带其他查询参数', async () => {
    const net = vi.fn().mockResolvedValue(
      Response.json({
        job_id: 'j',
        style_key: 'white_detail',
        method: 'rgb',
        sku_count: 2,
        image_count: 2,
        score: 0.8,
        shared_layout: true,
        note: '仅供参考',
      }),
    )
    vi.stubGlobal('fetch', net)
    expect((await batchApi.consistency('j', 'white_detail')).style_key).toBe('white_detail')
    expect(net.mock.calls[0][0]).toBe('/api/v1/batch-jobs/j/consistency?style_key=white_detail')
    await expect(batchApi.consistency('j', 'hero&x=1')).rejects.toThrow('地址')
    expect(net).toHaveBeenCalledTimes(1)
  })
})

describe('追加商品保留已有表格', () => {
  it('保留已有用户输入，只给新加入的冲突 SKU 编号，忽略大小写并连续重排索引', () => {
    const previous = { ...row, sku_id: '改过', index: 5, price: '99' }
    const all = appendRows([previous, { ...row, sku_id: 'sku1' }], [row, row])
    expect(all.map((r) => r.sku_id)).toEqual(['改过', 'sku1', 'SKU1_2', 'SKU1_3'])
    expect(all[0]).toMatchObject({ ...previous, index: 0 })
    expect(all.map((r) => r.index)).toEqual([0, 1, 2, 3])
    expect(previous.index).toBe(5)
  })
  it('长编号为后缀留足位置，合并总量不能超过 30 张', () => {
    const long = { ...row, sku_id: '图'.repeat(64) }
    expect(appendRows([long], [long])[1].sku_id).toBe('图'.repeat(62) + '_2')
    expect(() => appendRows(Array(30).fill(row), [row])).toThrow('30')
  })
})

describe('批量成图与预览保持一致', () => {
  it('隐藏文件名标题，仍允许明确选择 SKU，并处理价格前缀', () => {
    const auto = { ...row, product_name: 'a' }
    expect(renderCopy('{product_name}', auto)).toBe('')
    expect(renderCopy('{sku_id}', auto)).toBe('SKU1')
    expect(renderCopy('¥{price}', { ...row, price: '' }, true, '¥')).toBe('')
    expect(renderCopy('¥{price}', { ...row, price: '￥123' }, true, '¥')).toBe('￥123')
    expect(renderCopy('USD{price}', { ...row, price: 'USD129' }, true, 'USD')).toBe('USD129')
  })
  it('匹配表使用原始名称而非上传后的安全名', async () => {
    const original = new File(['pic'], '主 图 (2).png', { type: 'image/png' })
    const csv = csvFor([{ ...row, filename: '主_图__2_.png', file: original }])
    const data = await new Promise<string>((resolve) => {
      const reader = new FileReader()
      reader.onload = () => resolve(String(reader.result))
      reader.readAsText(csv)
    })
    expect(data).toContain('"主 图 (2).png"')
    expect(data).not.toContain('主_图__2_.png')
  })
})

it('新批次默认完整构图，复用旧配方不会改变原来的居中裁切', () => {
  expect(defaults.channels.map((k) => defaults.boards[k]?.fill)).toEqual([
    'extend',
    'extend',
    'extend',
    'extend',
  ])
  const legacy = prepareRecipe({ ...defaults, id: 'old', boards: {} })
  expect(legacy.boards).toEqual({})
})

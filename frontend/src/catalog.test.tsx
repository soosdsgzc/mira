// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { getBlob, pathGuard, StudioError } from './api'
import { deliveryApi } from './delivery'
import type { DeskProps } from './DeskWindows'
import CatalogWorkspace from './CatalogWorkspace'
import {
  catalogApi,
  changePick,
  homeSearch,
  initialPosition,
  photo,
  price,
  prices,
  same,
  stamp,
  type Cart,
  type Detail,
  type HistoryItem,
  type Page,
  type Product,
  type Receipt,
  type Shot,
} from './catalog'

vi.mock('./api', async (origin) => ({
  ...(await origin<typeof import('./api')>()),
  getBlob: vi.fn(),
}))
const id = (n: number) => n.toString(16).padStart(32, '0')
const updated = '2026-12-27T08:20:00Z'
function makeShot(i: number, unit = 1): Shot {
  const ref = {
    selection_id: id(100 + i),
    candidate_id: id(42),
    revision: 3,
    sha256: id(22 + i).repeat(2),
  }
  return {
    ref,
    unit: id(unit),
    name: unit === 1 ? '蓝瓶香氛' : '草木洗手液',
    sku: 'S-' + unit,
    price: i === 1 ? '0' : '¥129',
    source: 'campaign',
    source_id: id(200 + i),
    batch: '批次 ' + i,
    updated,
    width: 800,
    height: 800,
    shot: '方图',
    language: i === 1 ? '英语' : '',
    color: '',
    note: '',
    editable: true,
  }
}
const a = makeShot(1),
  b = makeShot(2),
  c = makeShot(3, 2)
const product = (...shots: Shot[]): Product => ({
  id: shots[0].unit,
  name: shots[0].name,
  names: [shots[0].name],
  skus: [shots[0].sku],
  prices: shots.map((s) => s.price),
  updated,
  approved: shots.length,
  batches: shots.length,
  delivered: 0,
  aliases: 1,
  similar: 0,
  cover: shots[0],
  latest: null,
})
const first = product(a, b),
  second = product(c)
const page = (...items: Product[]): Page => ({
  items,
  total: items.length,
  offset: 0,
  focus: null,
  revision: 0,
  counts: {
    all: items.length,
    approved: items.filter((p) => p.approved).length,
    delivered: items.filter((p) => p.delivered).length,
    prices: items.filter((p) => p.prices.length > 1).length,
    names: 0,
    grouped: 0,
    archived: 0,
  },
})
const detail = (item: Product = first, shots = [a, b]): Detail => ({
  item,
  shots,
  deliveries: [],
  matches: [],
  members: [],
  revision: 0,
})
const cart = (...shots: Shot[]): Cart => ({
  limit: 360,
  revision: shots.length ? 4 : 0,
  lines: shots.map((item) => ({ item, ref: item.ref, valid: true })),
})
const archive: HistoryItem = {
  id: id(55),
  name: '旧版',
  count: 2,
  updated,
  number: 1,
  format: 'jpg',
  targets: [{ width: 800, height: 800, name: '方图' }],
  skus: ['S-1'],
  prices: ['159'],
  files: [
    {
      id: id(69),
      download_name: '原有成片.zip',
      file_url: '/api/v1/studio-batch/delivery-files/' + id(69) + '/file',
      size: 2495,
      status: 'succeeded',
      product: 0,
      sha256: id(12).repeat(2),
      count: 2,
    },
  ],
}
const archived: Product = {
  ...first,
  approved: 0,
  prices: [],
  batches: 0,
  cover: null,
  delivered: 1,
  latest: archive,
}
const receipt = (action: Receipt['action'] = 'delivery'): Receipt => ({
  id: id(456),
  action,
  count: 1,
  name: '已选',
  campaign_id: action === 'campaign' ? id(77) : null,
})
const button = (name: string | RegExp) => screen.getByRole('button', { name })
const click = (name: string | RegExp) => fireEvent.click(button(name))
const ready = (name: string | RegExp) => screen.findByRole('button', { name }, { timeout: 3500 })
const check = (name: string | RegExp) => fireEvent.click(screen.getByRole('checkbox', { name }))
const search = (value: string) =>
  fireEvent.change(screen.getByLabelText('搜索 SKU 或商品名'), { target: { value } })
const offline = () => new StudioError('OFFLINE', '暂时断线')
const key = 'mira.catalog.pending.1'
const props = (win: Partial<DeskProps['win']> = {}) => {
  const showWork = vi.fn(),
    close = vi.fn()
  const values = {
    win: { view: 'catalog' as const, ...win },
    close,
    canvas: vi.fn(),
    s: { showWork } as unknown as DeskProps['s'],
  }
  return { ...render(<CatalogWorkspace {...values} />), showWork, close }
}
beforeEach(() => {
  HTMLDialogElement.prototype.showModal ??= function () {
    this.open = true
  }
  HTMLDialogElement.prototype.close ??= function () {
    this.open = false
  }
  URL.createObjectURL = vi.fn(() => 'blob:test')
  URL.revokeObjectURL = vi.fn()
  vi.mocked(getBlob).mockResolvedValue(new Blob(['test'], { type: 'image/png' }))
  vi.spyOn(catalogApi, 'cart').mockResolvedValue(cart())
  vi.spyOn(catalogApi, 'search').mockResolvedValue(page(first, second))
  vi.spyOn(catalogApi, 'product').mockImplementation(async (id) =>
    id === first.id ? detail() : detail(second, [c]),
  )
})
afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  vi.clearAllMocks()
  sessionStorage.removeItem(key)
  history.replaceState(null, '', '/')
})

describe('商品中心 · 搜索与核对', () => {
  it('精确引用含批次与审核版本，重选只换该行，保留勾选顺序与零价', () => {
    const next = { ...a, ref: { ...a.ref, revision: 4 } }
    expect(same(next.ref, a.ref)).toBe(false)
    expect(same(b.ref, a.ref)).toBe(false)
    expect(changePick([a.ref, b.ref], [next, c], true)).toEqual([next.ref, b.ref, c.ref])
    expect(changePick([next.ref, b.ref, c.ref], [a], false)).toEqual([b.ref, c.ref])
    expect(price('0')).toBe('¥0')
    expect(prices(['99.50', '¥0'])).toBe('¥99.50 / ¥0')
    expect(price('USD 12.5')).toBe('USD 12.5')
    expect(prices([])).toBe('未标价')
    expect(stamp('bad date')).toBe('时间未知')
    expect(photo(a, true)).toContain(
      '/' + a.ref.selection_id + '/3/' + a.ref.candidate_id + '/' + a.ref.sha256 + '/file',
    )
    expect(() => photo({ ...a, ref: { ...a.ref, candidate_id: '../foo' } })).toThrow()
    const route =
      '/api/v1/studio-batch/catalog/products/' + a.unit + '?shots=36&deliveries=0&matches=0'
    expect(pathGuard(route)).toBe(route)
    for (const suffix of ['&q=文案', '#x', '11111111', '/file', '?', '%00'])
      expect(() => pathGuard(route + suffix)).toThrow()
  })
  it('没有通过稿时可安全去选稿，示例不会自动创建', async () => {
    vi.mocked(catalogApi.search).mockResolvedValue(page())
    const { showWork } = props()
    await ready('用示例选稿')
    expect(showWork).not.toHaveBeenCalled()
    click('查看选稿批次')
    expect(showWork).toHaveBeenCalledWith(
      expect.objectContaining({ view: 'delivery', fromCatalog: true }),
    )
  })
  it('清空筛选能回到商品列表，检索文案不出现在地址中', async () => {
    vi.mocked(catalogApi.search)
      .mockResolvedValueOnce(page(first, second))
      .mockResolvedValueOnce(page())
    props()
    await ready('查看 蓝瓶香氛 S-1')
    search('PRIVATE-PRICE')
    await ready('显示全部商品')
    expect(location.href).not.toContain('PRIVATE')
    expect(catalogApi.search).toHaveBeenLastCalledWith({ ...homeSearch, query: 'PRIVATE-PRICE' })
    click('显示全部商品')
    await ready('查看 蓝瓶香氛 S-1')
    expect(catalogApi.search).toHaveBeenLastCalledWith(homeSearch)
  })
  it('慢请求晚到不能覆盖最新搜索', async () => {
    let finish!: (page: Page) => void
    vi.mocked(catalogApi.search)
      .mockImplementationOnce(
        () =>
          new Promise((ok) => {
            finish = ok
          }),
      )
      .mockResolvedValue(page(second))
    props()
    await waitFor(() => expect(finish).toBeDefined())
    search('草木')
    await ready('放大第 1 张 批次 3')
    await act(async () => finish(page(first)))
    expect(button('放大第 1 张 批次 3')).toBeTruthy()
    expect(screen.queryByText('蓝瓶香氛')).toBeNull()
  })
  it('点更多、排序和翻页会重置旧焦点，选择不变', async () => {
    vi.mocked(catalogApi.cart).mockResolvedValue(cart(b))
    vi.mocked(catalogApi.search).mockResolvedValue({ ...page(first, second), total: 55 })
    props({ catalogId: first.id })
    await ready('商品下一页')
    click('商品下一页')
    await waitFor(() =>
      expect(catalogApi.search).toHaveBeenLastCalledWith({ ...homeSearch, offset: 24 }),
    )
    fireEvent.change(screen.getByLabelText('更多筛选'), { target: { value: 'grouped' } })
    await waitFor(() =>
      expect(catalogApi.search).toHaveBeenLastCalledWith({ ...homeSearch, filter: 'grouped' }),
    )
    fireEvent.change(screen.getByLabelText('商品排序'), { target: { value: 'count' } })
    await waitFor(() =>
      expect(catalogApi.search).toHaveBeenLastCalledWith({
        ...homeSearch,
        filter: 'grouped',
        sort: 'count',
      }),
    )
    expect(button('已选 1 张，查看清单')).toBeTruthy()
  })
  it('从选稿跳到对应商品的第 2 页，不误取相同编号的其他批次', async () => {
    vi.mocked(catalogApi.search).mockResolvedValue({
      ...page(first, second),
      focus: first.id,
      focus_index: 46,
    })
    props({ selectionId: a.ref.selection_id, focusId: a.ref.candidate_id })
    await ready('全选通过稿')
    expect(catalogApi.search).toHaveBeenCalledWith({
      ...homeSearch,
      focus: { selection_id: a.ref.selection_id, candidate_id: a.ref.candidate_id },
    })
    expect(catalogApi.product).toHaveBeenCalledWith(first.id, { ...initialPosition, shots: 36 })
    expect(document.querySelectorAll('.mc-shot[data-highlight=true]')).toHaveLength(1)
  })
  it('单品大图并排对照，方向键切换后只选当前稿', async () => {
    vi.mocked(catalogApi.search).mockResolvedValue(page(first))
    const save = vi.spyOn(catalogApi, 'save').mockResolvedValue(cart(b))
    props()
    fireEvent.click(await ready('放大第 1 张 批次 1'))
    const preview = within(screen.getByRole('dialog', { name: '查看通过稿' }))
    fireEvent.keyDown(preview.getByRole('button', { name: '关闭预览' }), { key: 'ArrowRight' })
    expect(preview.getByText('批次 2')).toBeTruthy()
    fireEvent.click(preview.getByRole('button', { name: '加入已选' }))
    await waitFor(() => expect(save).toHaveBeenCalledWith(0, [b.ref]))
    click('关闭预览')
    expect(screen.getByRole('checkbox', { name: /勾选第 2/ }).getAttribute('aria-checked')).toBe(
      'true',
    )
  })
  it('只剩交付记录的商品直接进入历史，支持重新下载且无法再送去改图', async () => {
    vi.mocked(catalogApi.search).mockResolvedValue({
      ...page(archived),
      focus: first.id,
      focus_index: 37,
    })
    vi.mocked(catalogApi.product).mockResolvedValue({
      ...detail(archived, []),
      deliveries: [archive],
    })
    const save = vi.spyOn(deliveryApi, 'save').mockResolvedValue('测试下载')
    const from = { delivery_id: archive.id, product: 1 }
    props({ catalogProof: from })
    fireEvent.click(await ready('下载 原有成片.zip'))
    expect(catalogApi.search).toHaveBeenCalledWith({ ...homeSearch, focus: from })
    expect(catalogApi.product).toHaveBeenCalledWith(first.id, {
      ...initialPosition,
      deliveries: 36,
    })
    expect(await screen.findByText('测试下载')).toBeTruthy()
    expect(save).toHaveBeenCalledWith(archive.files[0])
    expect(screen.queryByRole('checkbox')).toBeNull()
    expect((button('批量改图') as HTMLButtonElement).disabled).toBe(true)
  })
})

describe('跨批次清单 · 保存和重复点击', () => {
  it('卡片只选封面，换商品再选，提交时仅携带清单版本', async () => {
    const save = vi
      .spyOn(catalogApi, 'save')
      .mockResolvedValueOnce(cart(a))
      .mockResolvedValueOnce({ ...cart(a, c), revision: 5 })
    const go = vi.spyOn(catalogApi, 'start').mockResolvedValue({ ...receipt(), count: 2 })
    const { showWork } = props()
    await ready('全选通过稿')
    check('封面通过稿 蓝瓶香氛 S-1')
    await ready('已选 1 张，查看清单')
    expect(save).toHaveBeenCalledWith(0, [a.ref])
    click('查看 草木洗手液 S-2')
    await ready('放大查看 批次 3 方图')
    click('全选通过稿')
    await ready('已选 2 张，查看清单')
    expect(save).toHaveBeenLastCalledWith(4, [a.ref, c.ref])
    click('上架交付')
    await waitFor(() => expect(showWork).toHaveBeenCalledTimes(1))
    expect(go.mock.calls[0][0]).toEqual({
      request_id: expect.stringMatching(/^[0-9a-f]{32}$/),
      revision: 5,
      action: 'delivery',
    })
    expect(showWork).toHaveBeenCalledWith(
      expect.objectContaining({
        view: 'delivery',
        fromCatalog: true,
        selectionId: receipt().id,
        sourceRevision: 1,
      }),
    )
  })
  it('已选项部分失效会阻止提交，移除失效项不会丢掉其余选择', async () => {
    const stale = cart(a, b)
    stale.lines[1].valid = false
    vi.mocked(catalogApi.cart).mockResolvedValue(stale)
    const save = vi.spyOn(catalogApi, 'save').mockResolvedValue(cart(a))
    const go = vi.spyOn(catalogApi, 'start').mockResolvedValue(receipt())
    props()
    await ready('已选 2 张，查看清单')
    click('上架交付')
    click('批量改图')
    expect(go).not.toHaveBeenCalled()
    click('已选 2 张，查看清单')
    click('移除失效项')
    await waitFor(() => expect(save).toHaveBeenCalledWith(4, [a.ref]))
    click('返回商品中心')
    expect((button('上架交付') as HTMLButtonElement).disabled).toBe(false)
  })
  it('清空必须单独确认，取消无写入，后续可逐张移除', async () => {
    vi.mocked(catalogApi.cart).mockResolvedValue(cart(a, b))
    const save = vi
      .spyOn(catalogApi, 'save')
      .mockResolvedValueOnce(cart(b))
      .mockResolvedValueOnce(cart())
    props()
    fireEvent.click(await ready('已选 2 张，查看清单'))
    click('清空已选')
    click('取消')
    expect(save).not.toHaveBeenCalled()
    click(/移除第 1 张/)
    await waitFor(() => expect(save).toHaveBeenCalledWith(4, [b.ref]))
    click('清空已选')
    click('确认清空')
    await waitFor(() => expect(save).toHaveBeenLastCalledWith(4, []))
    click('返回商品中心')
    expect((button('已选 0 张，查看清单') as HTMLButtonElement).disabled).toBe(true)
  })
  it('超限勾选不写入，已选顺序不变', async () => {
    vi.mocked(catalogApi.cart).mockResolvedValue({ ...cart(c), limit: 2 })
    const save = vi.spyOn(catalogApi, 'save')
    props()
    fireEvent.click(await ready('全选通过稿'))
    expect(screen.getByText(/本次最多可选 2/)).toBeTruthy()
    expect(save).not.toHaveBeenCalled()
    click('知道了')
    expect(button('已选 1 张，查看清单')).toBeTruthy()
  })
  it('其他窗口写入后需显式读取新清单，不自动覆盖', async () => {
    vi.mocked(catalogApi.cart).mockResolvedValueOnce(cart(a)).mockResolvedValue(cart(c))
    const save = vi
      .spyOn(catalogApi, 'save')
      .mockRejectedValueOnce(new StudioError('CART_CHANGED', '需要刷新', 409))
    props()
    await ready('全选通过稿')
    check('封面通过稿 草木洗手液 S-2')
    fireEvent.click(await ready('读取最新选择'))
    await waitFor(() =>
      expect(
        screen
          .getByRole('checkbox', { name: '封面通过稿 草木洗手液 S-2' })
          .getAttribute('aria-checked'),
      ).toBe('true'),
    )
    expect(
      screen
        .getByRole('checkbox', { name: '封面通过稿 蓝瓶香氛 S-1' })
        .getAttribute('aria-checked'),
    ).toBe('false')
    expect(save).toHaveBeenCalledTimes(1)
  })
  it('保存响应丢失会先比对完整清单，已写入则停止', async () => {
    vi.mocked(catalogApi.cart).mockResolvedValueOnce(cart()).mockResolvedValueOnce(cart(a))
    const save = vi.spyOn(catalogApi, 'save').mockRejectedValue(offline())
    props()
    await ready('全选通过稿')
    check('封面通过稿 蓝瓶香氛 S-1')
    await ready('已选 1 张，查看清单')
    expect(save).toHaveBeenCalledTimes(1)
    expect(screen.queryByText('重试保存')).toBeNull()
  })
  it('未确认的保存允许重试同一版本，错误期间禁用提交', async () => {
    const save = vi
      .spyOn(catalogApi, 'save')
      .mockRejectedValueOnce(offline())
      .mockResolvedValueOnce(cart(a, b))
    props()
    fireEvent.click(await ready('全选通过稿'))
    await ready('重试保存')
    expect((button('批量改图') as HTMLButtonElement).disabled).toBe(true)
    click('重试保存')
    await ready('已选 2 张，查看清单')
    expect(save.mock.calls[0]).toEqual(save.mock.calls[1])
  })
  it('刷新后从回执找回改图任务，不自动重新提交', async () => {
    vi.mocked(catalogApi.cart).mockResolvedValue(cart(a))
    const go = vi.spyOn(catalogApi, 'start').mockRejectedValueOnce(offline())
    const read = vi.spyOn(catalogApi, 'receipt').mockResolvedValue(receipt('campaign'))
    const entry = props()
    await ready('已选 1 张，查看清单')
    click('批量改图')
    await ready('重新查询')
    const pending = JSON.parse(sessionStorage.getItem(key)!)
    expect(pending).toEqual(go.mock.calls[0][0])
    entry.unmount()
    const fresh = props()
    await ready('重新查询')
    expect(go).toHaveBeenCalledTimes(1)
    click('重新查询')
    await waitFor(() =>
      expect(fresh.showWork).toHaveBeenCalledWith(
        expect.objectContaining({ view: 'campaign', catalogJobId: id(456), fromCatalog: true }),
      ),
    )
    expect(read).toHaveBeenCalledWith(pending.request_id)
    expect(go).toHaveBeenCalledTimes(1)
    expect(sessionStorage.getItem(key)).toBeNull()
  })
  it('只有用户继续且原回执尚未建立时，才会重发原编号', async () => {
    vi.mocked(catalogApi.cart).mockResolvedValue(cart(a))
    const req = { request_id: id(800), revision: 4, action: 'delivery' }
    sessionStorage.setItem(key, JSON.stringify(req))
    const go = vi.spyOn(catalogApi, 'start').mockResolvedValue(receipt())
    vi.spyOn(catalogApi, 'receipt').mockRejectedValue(
      new StudioError('ACTION_MISSING', '未找到记录', 404),
    )
    const { showWork } = props()
    await ready('已选 1 张，查看清单')
    click('重新查询')
    await screen.findByText('未找到记录')
    expect(go).not.toHaveBeenCalled()
    click('继续这次操作')
    await waitFor(() => expect(showWork).toHaveBeenCalledTimes(1))
    expect(go).toHaveBeenCalledWith(req)
    expect(sessionStorage.getItem(key)).toBeNull()
  })
  it('过期回执禁止错认任务类型，明确拒绝后允许重新读取', async () => {
    const req = { request_id: id(801), revision: 4, action: 'campaign' }
    sessionStorage.setItem(key, JSON.stringify(req))
    vi.spyOn(catalogApi, 'receipt')
      .mockResolvedValueOnce(receipt())
      .mockRejectedValue(new StudioError('CATALOG_STALE', '稿件已变化', 409))
    const { showWork } = props()
    await ready('继续这次操作')
    click('继续这次操作')
    await screen.findByText('返回的操作不一致，请重新读取')
    expect(showWork).not.toHaveBeenCalled()
    click('继续这次操作')
    await ready('读取最新选择')
    expect(sessionStorage.getItem(key)).toBeNull()
  })
  it('双击时只有一个提交，副本已经排队时不能离开', async () => {
    let finish!: (value: Receipt) => void
    vi.mocked(catalogApi.cart).mockResolvedValue(cart(a))
    const go = vi.spyOn(catalogApi, 'start').mockImplementation(
      () =>
        new Promise((ok) => {
          finish = ok
        }),
    )
    const { showWork, close } = props()
    await ready('已选 1 张，查看清单')
    const el = button('批量改图')
    fireEvent.click(el)
    fireEvent.click(el)
    click('关闭商品中心')
    expect(go).toHaveBeenCalledTimes(1)
    expect(close).not.toHaveBeenCalled()
    await act(async () => finish(receipt('campaign')))
    expect(showWork).toHaveBeenCalledTimes(1)
  })
})

describe('人工归组与错误恢复', () => {
  const left = { ...first, similar: 1 }
  const right = { ...second, name: first.name, names: first.names, similar: 1 }
  it('同名商品只在复核后发起归组，丢失确认响应时重用原操作编号', async () => {
    vi.mocked(catalogApi.search).mockResolvedValue(page(left, right))
    vi.mocked(catalogApi.product).mockResolvedValue({
      ...detail(left),
      revision: 7,
      matches: [right],
    })
    const group = vi
      .spyOn(catalogApi, 'group')
      .mockRejectedValueOnce(offline())
      .mockResolvedValueOnce({ id: left.id, revision: 8 })
    props()
    await ready('全选通过稿')
    click(/核对归组/)
    click('归为同款')
    const modal = within(screen.getByRole('dialog', { name: '同名商品归组' }))
    expect(modal.getByText('S-1')).toBeTruthy()
    expect(modal.getByText('S-2')).toBeTruthy()
    expect(group).not.toHaveBeenCalled()
    click('确认归组')
    await modal.findByText('暂时断线')
    click('确认归组')
    await waitFor(() =>
      expect(catalogApi.search).toHaveBeenLastCalledWith({ ...homeSearch, focus: first.id }),
    )
    expect(group.mock.calls[0]).toEqual([
      expect.stringMatching(/^[0-9a-f]{32}$/),
      7,
      left.id,
      right.id,
    ])
    expect(group.mock.calls[1]).toEqual(group.mock.calls[0])
  })
  it('拆分也需确认，保留原清单', async () => {
    const item = { ...first, aliases: 2 }
    vi.mocked(catalogApi.search).mockResolvedValue(page(item, second))
    vi.mocked(catalogApi.product).mockResolvedValue({
      ...detail(item),
      revision: 9,
      members: [left, right],
    })
    vi.mocked(catalogApi.cart).mockResolvedValue(cart(b))
    const save = vi.spyOn(catalogApi, 'save')
    const group = vi.spyOn(catalogApi, 'group').mockResolvedValueOnce({ id: left.id, revision: 10 })
    props()
    await ready('全选通过稿')
    click('归组')
    click('拆分')
    click('取消')
    expect(group).not.toHaveBeenCalled()
    click('拆分')
    click('确认拆分')
    await waitFor(() =>
      expect(group).toHaveBeenCalledWith(expect.any(String), 9, item.id, undefined),
    )
    expect(save).not.toHaveBeenCalled()
    expect(button('已选 1 张，查看清单')).toBeTruthy()
  })
  it('请求失败时分开恢复清单、列表与详情，不写入空数据', async () => {
    const save = vi.spyOn(catalogApi, 'save')
    vi.mocked(catalogApi.search).mockRejectedValueOnce(new StudioError('OFFLINE', '列表暂不可用'))
    vi.mocked(catalogApi.cart)
      .mockRejectedValueOnce(new StudioError('OFFLINE', '清单暂不可用'))
      .mockResolvedValueOnce(cart(a))
    vi.mocked(catalogApi.product).mockRejectedValueOnce(new StudioError('OFFLINE', '详情暂不可用'))
    props()
    await screen.findByText('列表暂不可用')
    click('读取最新选择')
    await screen.findByText('详情暂不可用')
    click('重新读取')
    await ready('全选通过稿')
    expect(save).not.toHaveBeenCalled()
    expect(button('已选 1 张，查看清单')).toBeTruthy()
  })
  it('原商品撤回后不自动展示无关商品的详情', async () => {
    vi.mocked(catalogApi.search).mockResolvedValue(page(second))
    props({ catalogId: first.id })
    await screen.findByText(/原商品已变更/)
    expect(catalogApi.product).not.toHaveBeenCalled()
    click('查看 草木洗手液 S-2')
    await ready('全选通过稿')
    expect(catalogApi.product).toHaveBeenCalledWith(second.id, initialPosition)
  })
  it('原选稿入口带回精确的批次与成片', async () => {
    const { showWork } = props()
    await ready('全选通过稿')
    fireEvent.click(screen.getAllByRole('button', { name: '原选稿' })[1])
    expect(showWork).toHaveBeenCalledWith(
      expect.objectContaining({
        selectionId: b.ref.selection_id,
        focusId: b.ref.candidate_id,
        fromCatalog: true,
        catalogId: first.id,
      }),
    )
  })
})

describe('商品中心 · 定稿入口', () => {
  it('单个 SKU 进入时带上准确的货号编号和当前商品', async () => {
    const { showWork } = props()
    await ready('选主图')
    click('选主图')
    expect(showWork).toHaveBeenCalledWith({
      view: 'finals', finalUnit: a.unit, catalogId: first.id,
    })
  })
  it('已固定的封面有定稿标记，顶部入口和单品入口都能找回', async () => {
    const saved = { ...first, pinned: true, cover: b }
    vi.mocked(catalogApi.search).mockResolvedValue(page(saved, second))
    vi.mocked(catalogApi.product).mockResolvedValue(detail(saved))
    const { showWork } = props()
    await ready('查看定稿')
    expect(screen.getByText('定稿主图')).toBeTruthy()
    click('商品定稿')
    expect(showWork).toHaveBeenCalledWith(expect.objectContaining({view:'finals',finalUnit:b.unit}))
  })
})

describe('商品中心 · 建档时可用', () => {
  it('按货号找回未出图新品，打开准确的方案档案，不把参考图当成通过稿', async () => {
    const card = {...archived, delivered:0, latest:null, has_profile:true, reference:id(43).repeat(2)}
    vi.mocked(catalogApi.search).mockResolvedValue(page(card))
    vi.mocked(catalogApi.product).mockResolvedValue(detail(card, []))
    const { showWork } = props()
    await ready('打开商品档案')
    expect(screen.queryByRole('checkbox',{name:/封面通过稿/})).toBeNull()
    expect(screen.getByText('参考图')).toBeTruthy()
    click('打开商品档案')
    expect(showWork).toHaveBeenCalledWith({
      view:'launch',launchPane:'product',launchUnit:card.id,fromCatalog:true,catalogId:card.id,
    })
  })
  it('支持带档案的新版查询和旧版分页，拒绝额外参数', () => {
    const url = '/api/v1/studio-batch/catalog/products/'+a.unit+'?include_profiles=true&shots=0&deliveries=0&matches=0'
    expect(pathGuard(url)).toBe(url)
    expect(()=>pathGuard(url+'&more=true')).toThrow()
    expect(()=>pathGuard(url.replace('true','xxx'))).toThrow()
  })
})

describe('商品中心 · 跨检索已选范围与窗口内提示', () => {
  it('检索后顶栏明确用已选范围，列表外已选可查看移除且不改用当前商品', async () => {
    vi.mocked(catalogApi.cart).mockResolvedValue(cart(c))
    const save = vi.spyOn(catalogApi, 'save').mockResolvedValue(cart())
    vi.mocked(catalogApi.search).mockImplementation(async (q) =>
      q.query === 'S-1' ? page(first) : page(first, second),
    )
    const { showWork } = props()
    await ready('查看 蓝瓶香氛 S-1')
    expect(screen.getAllByRole('button', { name: '用已选 1 张搭棚' })).toHaveLength(2)
    expect(button('用已选 1 张做活动')).toBeTruthy()
    search('S-1')
    await waitFor(() =>
      expect(catalogApi.search).toHaveBeenLastCalledWith({ ...homeSearch, query: 'S-1' }),
    )
    expect(screen.queryByRole('button', { name: /查看 草木洗手液/ })).toBeNull()
    expect(screen.getByText('当前列表外 1 张 · 查看或移除')).toBeTruthy()
    expect(screen.getAllByRole('button', { name: '用已选 1 张搭棚' })).toHaveLength(2)
    fireEvent.click(screen.getAllByRole('button', { name: '用已选 1 张搭棚' })[0])
    expect(showWork).toHaveBeenCalledWith(
      expect.objectContaining({
        view: 'loft',
        loftIntake: {
          kind: 'catalog',
          items: [expect.objectContaining({ sku: 'S-2', unit: c.unit })],
        },
      }),
    )
    showWork.mockClear()
    click('用已选 1 张做活动')
    expect(showWork).toHaveBeenCalledWith(
      expect.objectContaining({
        view: 'event',
        fromCatalog: true,
        eventUnits: [c.unit],
      }),
    )
    showWork.mockClear()
    fireEvent.click(screen.getByRole('button', { name: /当前列表外 1 张/ }))
    const basket = within(screen.getByRole('dialog', { name: '已选通过稿' }))
    expect(basket.getByText('草木洗手液')).toBeTruthy()
    expect(basket.getByText(/其中 1 张不在当前列表/)).toBeTruthy()
    fireEvent.click(basket.getByRole('button', { name: /移除第 1 张/ }))
    await waitFor(() => expect(save).toHaveBeenCalledWith(4, []))
    fireEvent.click(basket.getByRole('button', { name: '关闭已选清单' }))
    await waitFor(() => expect(button('用当前商品搭棚')).toBeTruthy())
    fireEvent.click(button('用当前商品搭棚'))
    expect(showWork).toHaveBeenCalledWith(
      expect.objectContaining({
        view: 'loft',
        loftIntake: {
          kind: 'catalog',
          items: [expect.objectContaining({ unit: first.id })],
        },
      }),
    )
  })
  it('已选含失效项时在窗口内提示，不改用当前商品', async () => {
    const stale = cart(c)
    stale.lines[0].valid = false
    vi.mocked(catalogApi.cart).mockResolvedValue(stale)
    const { showWork } = props()
    await ready('查看 蓝瓶香氛 S-1')
    fireEvent.click(screen.getAllByRole('button', { name: '用已选 1 张搭棚' })[0])
    const dialog = screen.getByRole('dialog', { name: '商品中心' })
    expect(within(dialog).getByText(/失效通过稿/)).toBeTruthy()
    expect(showWork).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: '用已选 1 张做活动' }))
    expect(within(dialog).getByText(/不会改用当前商品/)).toBeTruthy()
    expect(showWork).not.toHaveBeenCalled()
    expect(
      (screen.getAllByRole('button', { name: '用已选 1 张搭棚' })[1] as HTMLButtonElement).disabled,
    ).toBe(true)
  })
  it('超过 20 款时错误留在商品中心窗口内，不依赖被遮挡的全局提示', async () => {
    const many = Array.from({ length: 21 }, (_, i) => makeShot(i + 10, 20 + i))
    vi.mocked(catalogApi.cart).mockResolvedValue(cart(...many))
    const { showWork } = props()
    await screen.findAllByRole('button', { name: '用已选 21 张搭棚' })
    fireEvent.click(screen.getAllByRole('button', { name: '用已选 21 张搭棚' })[0])
    const dialog = screen.getByRole('dialog', { name: '商品中心' })
    expect(within(dialog).getByText(/最多 20 款/)).toBeTruthy()
    expect(showWork).not.toHaveBeenCalled()
  })
  it('无勾选时当前商品和仅有档案商品仍可搭棚与做活动', async () => {
    const card = {
      ...archived,
      delivered: 0,
      latest: null,
      has_profile: true,
      reference: id(43).repeat(2),
    }
    vi.mocked(catalogApi.search).mockResolvedValue(page(card))
    vi.mocked(catalogApi.product).mockResolvedValue(detail(card, []))
    const { showWork } = props()
    await ready('打开商品档案')
    click('用当前商品搭棚')
    expect(showWork).toHaveBeenCalledWith(
      expect.objectContaining({
        view: 'loft',
        loftIntake: {
          kind: 'catalog',
          items: [expect.objectContaining({ unit: card.id, sku: card.skus[0], name: card.name })],
        },
      }),
    )
    showWork.mockClear()
    click('用当前商品做活动')
    expect(showWork).toHaveBeenCalledWith(
      expect.objectContaining({
        view: 'event',
        fromCatalog: true,
        eventUnits: [card.id],
      }),
    )
  })
})

// @vitest-environment jsdom
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { download, getBlob, StudioError } from './api'
import { catalogApi, type Shot, type Receipt } from './catalog'
import type { DeskProps } from './DeskWindows'
import {
  pricingApi,
  worksheet,
  emptySearch,
  type PricePicks,
  type PricePage,
  type PriceRow,
  type PricePreview,
} from './pricing'
import { priceCheck } from './priceCheck'
import PricingWorkspace from './PricingWorkspace'

vi.mock('./api', async (original) => ({
  ...(await original<typeof import('./api')>()),
  getBlob: vi.fn(),
  download: vi.fn(),
}))
const id = (n: number) => n.toString(16).padStart(32, '0')
const hash = (n: number) => id(n).repeat(2)
const stamp = '2026-12-27T08:01:16Z'
function shot(n: number, sku = 'EX-01', amount = '¥199'): Shot {
  return {
    ref: { candidate_id: id(n), selection_id: id(20 + n), sha256: hash(n), revision: 3 },
    unit: id(1),
    name: '冰蓝香氛',
    sku,
    price: amount,
    source: 'campaign',
    source_id: id(31),
    batch: '入库 ' + n,
    updated: stamp,
    width: 800,
    height: 800,
    shot: '主图',
    language: n === 1 ? '英语' : '',
    color: '',
    note: '',
    editable: true,
  }
}
function make(n: number, state: PriceRow['check']['state'] = 'change', sku = 'EX-01'): PriceRow {
  const item = shot(n, sku, state === 'matched' ? '159' : state === 'manual' ? '' : '¥199')
  return {
    name: item.name,
    sku,
    shot: state === 'archived' ? null : item,
    editable_target: !!sku,
    check: {
      current: state === 'archived' ? '' : item.price,
      target: state === 'unset' ? '' : '¥159',
      state,
      difference: state === 'change' ? '−¥40' : '',
      reason: state === 'manual' ? '没有可编辑价格层' : '',
    },
  }
}
const first = make(1),
  second = make(2, 'change', 'EX-02'),
  third = make(3, 'matched'),
  manual = make(4, 'manual'),
  other = make(5, 'unset', 'EX-03')
const page = (
  items: PriceRow[] = [first, second, third, manual, other],
  revision = 2,
): PricePage => {
  const counts = { all: items.length, change: 0, manual: 0, matched: 0, unset: 0, archived: 0 }
  items.forEach((i) => counts[i.check.state]++)
  return {
    revision,
    updated: stamp,
    items,
    total: items.length,
    counts,
    targets: new Set(items.filter((i) => i.check.target).map((i) => i.sku)).size,
  }
}
function picks(rows: PriceRow[] = [], patch: Partial<PricePicks> = {}): PricePicks {
  return {
    revision: rows.length ? 4 : 0,
    price_revision: 2,
    limit: 360,
    proof: hash(33 + rows.length),
    lines: rows.map((r) => ({ ref: r.shot!.ref, item: r.shot!, check: r.check, valid: true })),
    ...patch,
  }
}
const preview = (after = '¥139', revision = 2): PricePreview => ({
  revision,
  proof: hash(44),
  changed: 1,
  items: [
    { sku: 'EX-01', name: '冰蓝香氛', approved: 3, before: '¥159', after, changes: 2, manual: 1 },
  ],
})
const receipt: Receipt = {
  id: id(88),
  name: '改价副本',
  count: 1,
  action: 'campaign',
  campaign_id: id(90),
}
const key = 'mira.pricing.copy.1'
const cssText = readFileSync(resolve(process.cwd(), 'src/pricing.css'), 'utf8')
function start(win: Partial<DeskProps['win']> = {}) {
  const showWork = vi.fn()
  const props = {
    win: { view: 'pricing' as const, ...win },
    s: { showWork } as unknown as DeskProps['s'],
    close: vi.fn(),
    canvas: vi.fn(),
  }
  return { ...render(<PricingWorkspace {...props} />), showWork }
}
const btn = (name: string | RegExp) => screen.findByRole('button', { name }, { timeout: 2400 })
const click = async (name: string | RegExp) => fireEvent.click(await btn(name))
const fill = (label: string, value: string) =>
  fireEvent.change(screen.getByLabelText(label), { target: { value } })
const checked = (name: string | RegExp) => screen.findByRole('checkbox', { name })
const disconnect = () => new StudioError('OFFLINE', '连接中断')
beforeEach(() => {
  HTMLDialogElement.prototype.showModal ??= function () {
    this.open = true
  }
  HTMLDialogElement.prototype.close ??= function () {
    this.open = false
  }
  URL.createObjectURL = vi.fn(() => 'blob:photo')
  URL.revokeObjectURL = vi.fn()
  vi.mocked(getBlob).mockResolvedValue(new Blob(['photo'], { type: 'image/png' }))
  vi.spyOn(pricingApi, 'query').mockResolvedValue(page())
  vi.spyOn(pricingApi, 'picks').mockResolvedValue(picks())
  vi.spyOn(pricingApi, 'preview').mockResolvedValue(preview())
  vi.spyOn(pricingApi, 'save').mockResolvedValue({ changed: 1, revision: 3 })
  vi.spyOn(pricingApi, 'select').mockResolvedValue(picks([first]))
  vi.spyOn(pricingApi, 'copy').mockResolvedValue(receipt)
})
afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  vi.clearAllMocks()
  history.replaceState(null, '', '/')
  sessionStorage.removeItem(key)
})
describe('按 SKU 查价', () => {
  it('没有稿件时保留商品中心入口，关闭直达页移除地址中的入口参数', async () => {
    vi.mocked(pricingApi.query).mockResolvedValue(page([]))
    const ui = start()
    await click('去商品中心选稿')
    expect(ui.showWork).toHaveBeenCalledWith({ view: 'catalog' })
    expect(location.search).toBe('?home=pricing')
    ui.unmount()
    expect(location.search).toBe('?home=')
  })
  it('差额列按钮的无障碍名包含对应商品与真实差额或已一致状态，且不改变视觉、tab 顺序和选行', async () => {
    const { container } = start()
    await btn('待改价 2')
    const rows = Array.from(container.querySelectorAll<HTMLElement>('.pr-row:not(.pr-th)'))
    const diffs = rows.map((row) => row.querySelector<HTMLButtonElement>('.pr-difference')!)
    expect(diffs).toHaveLength(5)
    expect(diffs.every(Boolean)).toBe(true)
    expect(diffs.map((b) => b.getAttribute('aria-label'))).toEqual([
      '差额 −¥40 冰蓝香氛 EX-01 入库 1',
      '差额 −¥40 冰蓝香氛 EX-02 入库 2',
      '差额 已一致 冰蓝香氛 EX-01 入库 3',
      '差额 — 冰蓝香氛 EX-01 入库 4',
      '差额 — 冰蓝香氛 EX-03 入库 5',
    ])
    expect(new Set(diffs.map((b) => b.getAttribute('aria-label'))).size).toBe(diffs.length)
    expect(diffs[0].getAttribute('aria-label')).not.toBe(
      rows[0].querySelector('.pr-status')?.getAttribute('aria-label'),
    )
    expect(diffs[0].textContent).toContain('−¥40')
    expect(diffs[2].querySelector('svg')).toBeTruthy()
    expect(diffs[2].textContent?.trim()).toBe('')
    expect(diffs.every((b) => b.tabIndex === -1)).toBe(true)
    fireEvent.click(screen.getByRole('button', { name: '差额 已一致 冰蓝香氛 EX-01 入库 3' }))
    await waitFor(() => expect(rows[2].getAttribute('data-active')).toBe('true'))
    expect(rows[0].getAttribute('data-active')).toBe('false')
  })
  it('窄窗顶栏图文联动改稿保留图标、文字、可点尺寸与原可访问名，宽屏样式不受影响', async () => {
    const ui = start()
    await btn('待改价 2')
    const launch = screen.getByRole('button', { name: '图文联动改稿' }) as HTMLButtonElement
    expect(launch.getAttribute('aria-label')).toBe('图文联动改稿')
    expect(launch.getAttribute('title')).toBe('打开批量上新，核对这件商品在文案、详情页和图上的价格')
    expect(launch.querySelector('svg')).toBeTruthy()
    expect(launch.querySelector('span')?.textContent).toBe('图文联动改稿')
    expect(launch.classList.contains('pr-launch')).toBe(true)

    const base = cssText.split('@media (max-width: 1040px)')[0]
    expect(base).not.toContain('.pr-launch')
    expect(cssText).toContain('@media (max-width: 1040px)')
    expect(cssText).toMatch(
      /\.pr-work\.mc-work \.md-header > button\.md-soft\.pr-launch\s*\{[^}]*min-width:\s*36px[^}]*min-height:\s*34px/,
    )
    expect(cssText).toMatch(
      /\.pr-work\.mc-work \.md-header > button\.md-soft\.pr-launch > svg\s*\{[^}]*display:\s*block/,
    )
    expect(cssText).toMatch(
      /\.pr-work\.mc-work \.md-header > button\.md-soft\.pr-launch > span\s*\{[^}]*display:\s*inline/,
    )

    fireEvent.click(launch)
    expect(ui.showWork).toHaveBeenCalledWith(
      expect.objectContaining({ view: 'launch', fromPricing: true }),
    )
  })
  it('搜索不写入地址，旧响应不能改写新的搜索或筛选', async () => {
    let release!: (p: PricePage) => void
    vi.mocked(pricingApi.query)
      .mockImplementationOnce(
        () =>
          new Promise((r) => {
            release = r
          }),
      )
      .mockResolvedValue(page([second]))
    start()
    await waitFor(() => expect(pricingApi.query).toHaveBeenCalled())
    fill('搜索 SKU、商品或批次', 'EX-02')
    await btn(/查看 冰蓝香氛 EX-02/)
    release(page([first]))
    expect(location.href).not.toContain('EX-02')
    await click('待改价 1')
    await waitFor(() =>
      expect(pricingApi.query).toHaveBeenLastCalledWith({
        query: 'EX-02',
        filter: 'change',
        offset: 0,
      }),
    )
    expect(screen.queryByRole('button', { name: /查看 冰蓝香氛 EX-01/ })).toBeNull()
    await click('清除搜索')
    await waitFor(() =>
      expect(pricingApi.query).toHaveBeenLastCalledWith({ ...emptySearch, filter: 'change' }),
    )
  })
  it('从交付核价再返回同一份交付单，从原选稿保留货号', async () => {
    const ui = start({ priceQuery: 'EX-01', deliveryId: id(12) })
    await click('原选稿')
    expect(ui.showWork).toHaveBeenCalledWith(
      expect.objectContaining({
        view: 'selection',
        fromPricing: true,
        priceQuery: 'EX-01',
        deliveryId: id(12),
        focusId: first.shot?.ref.candidate_id,
      }),
    )
    await click('关闭商品核价')
    expect(ui.showWork).toHaveBeenLastCalledWith(
      expect.objectContaining({ view: 'delivery', deliveryId: id(12) }),
    )
  })
  it('大图可切换原稿，无价层显示原因，只有待改价稿可选', async () => {
    start()
    await click('放大查看原稿')
    const zoom = within(screen.getByRole('dialog', { name: '放大核对价格' }))
    fireEvent.click(zoom.getByRole('button', { name: '下一张通过稿' }))
    expect(zoom.getByText(/EX-02/)).toBeTruthy()
    await click('关闭大图')
    await click('查看 冰蓝香氛 EX-01 入库 4')
    expect(screen.getByText('没有可编辑价格层')).toBeTruthy()
    expect(screen.getAllByRole('checkbox', { name: /勾选/ })).toHaveLength(2)
    expect(screen.queryByRole('checkbox', { name: /入库 4/ })).toBeNull()
  })
  it('失去通过稿的目标价可清除，没有 SKU 的通过稿不可设价', async () => {
    vi.mocked(pricingApi.query).mockResolvedValue(
      page([make(8, 'archived'), make(7, 'manual', '')]),
    )
    start()
    await btn('仅目标价 1')
    expect(screen.getAllByText('暂无有效通过稿').length).toBeGreaterThan(0)
    await click('修改目标价')
    await click('取消')
    await click(/查看 冰蓝香氛.*入库 7/)
    expect(screen.queryByRole('button', { name: '修改目标价' })).toBeNull()
  })
  it('重读失败不伪造空数据，连接恢复后继续', async () => {
    vi.mocked(pricingApi.query).mockRejectedValueOnce(disconnect())
    start()
    await click('重新读取')
    expect(await btn('待改价 2')).toBeTruthy()
  })
  it('分页时全选只作用于本页，之前勾选的其他页也保留', async () => {
    const firstPage = page([first, third])
    firstPage.total = 41
    firstPage.counts.all = 41
    firstPage.counts.change = 40
    vi.mocked(pricingApi.query).mockResolvedValue(firstPage)
    vi.mocked(pricingApi.picks).mockResolvedValue(picks([second]))
    vi.mocked(pricingApi.select).mockResolvedValue(picks([second, first]))
    start()
    await btn('待改价 40')
    fireEvent.click(await checked('全选本页待改价稿件'))
    await btn('已选 2 张')
    expect(pricingApi.select).toHaveBeenCalledWith({
      revision: 4,
      price_revision: 2,
      items: [second.shot?.ref, first.shot?.ref],
    })
    await click('核价下一页')
    await waitFor(() =>
      expect(pricingApi.query).toHaveBeenLastCalledWith({ ...emptySearch, offset: 40 }),
    )
  })
})

describe('只在本机保存目标价', () => {
  it('一条 SKU 保留一行，价格表空白不等于零，模板防止表格公式', () => {
    const b = worksheet([first, third, other])
    expect(b.count).toBe(2)
    expect(b.csv()).toBe('\ufeffSKU,价格\r\n"EX-01","¥159"\r\n"EX-03",""\r\n')
    expect(worksheet([make(4, 'unset', '@sum')]).csv).toThrow('表格指令')
    expect(worksheet([{ ...first, check: { ...first.check, target: '¥0' } }]).csv()).toContain(
      '"¥0"',
    )
    expect(worksheet([{ ...other, editable_target: false }]).count).toBe(0)
  })
  it('手填零元先预览，再显式确认，重试复用原操作编号', async () => {
    vi.mocked(pricingApi.preview).mockResolvedValue(preview('¥0'))
    vi.mocked(pricingApi.save).mockRejectedValueOnce(disconnect())
    start()
    await click('修改目标价')
    fill('目标单价', '0')
    await click('预览变更')
    await btn('确认保存')
    expect(pricingApi.preview).toHaveBeenCalledWith({
      revision: 2,
      entry: { sku: 'EX-01', price: '0' },
    })
    expect(pricingApi.save).not.toHaveBeenCalled()
    expect(screen.getByText('¥0')).toBeTruthy()
    await click('确认保存')
    expect((await screen.findByRole('alert')).textContent).toContain('连接中断')
    await click('确认保存')
    await screen.findByText('已保存 EX-01 的目标价')
    const calls = vi.mocked(pricingApi.save).mock.calls
    expect(calls[0][0]).toEqual({
      revision: 2,
      entry: { sku: 'EX-01', price: '0' },
      proof: hash(44),
      request_id: expect.stringMatching(/^[a-f0-9]{32}$/),
      confirmed: true,
    })
    expect(calls[1]).toEqual(calls[0])
  })
  it('清除必须明确确认，关闭预览不提交', async () => {
    vi.mocked(pricingApi.preview).mockResolvedValue(preview(''))
    start()
    await click('修改目标价')
    await click('清除目标价')
    await btn('确认清除')
    expect(pricingApi.preview).toHaveBeenCalledWith({
      revision: 2,
      entry: { sku: 'EX-01', price: null },
    })
    await click('关闭编辑')
    expect(pricingApi.save).not.toHaveBeenCalled()
  })
  it('保存响应丢失后关闭编辑器会重新读取目标价与改价清单', async () => {
    vi.mocked(pricingApi.save).mockRejectedValueOnce(disconnect())
    start()
    await click('修改目标价')
    fill('目标单价', '139')
    await click('预览变更')
    await click('确认保存')
    await screen.findByText(/连接中断/)
    const queries = vi.mocked(pricingApi.query).mock.calls.length
    const picks = vi.mocked(pricingApi.picks).mock.calls.length
    await click('关闭编辑')
    await waitFor(() =>
      expect(vi.mocked(pricingApi.query).mock.calls.length).toBeGreaterThan(queries),
    )
    await waitFor(() =>
      expect(vi.mocked(pricingApi.picks).mock.calls.length).toBeGreaterThan(picks),
    )
  })
  it('CSV 解析失败保留草稿，修正后只在确认时提交', async () => {
    vi.mocked(pricingApi.preview).mockRejectedValueOnce(
      new StudioError('DUPLICATE_SKU', '第 3 行货号重复', 422),
    )
    start()
    await btn('待改价 2')
    await click('导入价格表')
    const sheet = 'SKU,价格\nEX-01,139'
    fill('价格表内容', sheet + '\nEX-01,119')
    await click('预览变更')
    expect((await screen.findByRole('alert')).textContent).toContain('重复')
    expect((screen.getByLabelText('价格表内容') as HTMLTextAreaElement).value).toContain('119')
    expect(pricingApi.save).not.toHaveBeenCalled()
    fill('价格表内容', sheet)
    await click('预览变更')
    await click('确认保存')
    await screen.findByText('已更新 1 个 SKU 的目标价')
    expect(pricingApi.save).toHaveBeenCalledWith(
      expect.objectContaining({ revision: 2, sheet, confirmed: true, proof: hash(44) }),
    )
    expect(location.href).not.toContain('EX-01')
  })
  it('上传只接受一份 UTF-8 CSV，替换失败会清空旧内容，模板来自当前页', async () => {
    vi.mocked(download).mockResolvedValue('模板已下载')
    start()
    await btn('待改价 2')
    await click('导入价格表')
    await click('下载本页模板 · 3')
    await screen.findByText('模板已下载')
    expect(download).toHaveBeenCalledWith(expect.any(Blob), '映造-商品价格表.csv')
    const node = screen.getByLabelText('选择 CSV 文件')
    const sheet = 'SKU,价格\nEX-01,139'
    const file = {
      name: '本地修改.csv',
      size: 28,
      arrayBuffer: async () => new TextEncoder().encode(sheet).buffer,
    }
    fireEvent.change(node, { target: { files: [file] } })
    expect(await screen.findByText(file.name)).toBeTruthy()
    fireEvent.change(node, { target: { files: [{ ...file, name: 'b.xlsx' }] } })
    expect((await screen.findByRole('alert')).textContent).toContain('192 KB')
    expect((screen.getByLabelText('价格表内容') as HTMLTextAreaElement).value).toBe('')
    fireEvent.change(node, {
      target: {
        files: [{ ...file, arrayBuffer: async () => Uint8Array.from([0xff, 0x83]).buffer }],
      },
    })
    await screen.findByText(/无法读取此文件/)
    fireEvent.change(node, { target: { files: [file, file] } })
    await screen.findByText('请一次选择一份 CSV 价格表')
    expect(pricingApi.preview).not.toHaveBeenCalled()
  })
  it('另一窗口更新后不会覆盖，重新预览保留手填值', async () => {
    vi.mocked(pricingApi.save).mockRejectedValueOnce(
      new StudioError('PRICES_CHANGED', '目标价已更新', 409),
    )
    start()
    await click('修改目标价')
    fill('目标单价', '139')
    await click('预览变更')
    await click('确认保存')
    await btn('重新预览')
    const p = preview('¥139', 3)
    p.items[0].before = '¥147'
    vi.mocked(pricingApi.query).mockResolvedValue(page([first], 3))
    vi.mocked(pricingApi.preview).mockResolvedValue(p)
    await click('重新预览')
    await screen.findByText('¥147')
    expect(pricingApi.preview).toHaveBeenLastCalledWith({
      revision: 3,
      entry: { sku: 'EX-01', price: '139' },
    })
    expect(pricingApi.save).toHaveBeenCalledTimes(1)
    await click('确认保存')
    await screen.findByText('已保存 EX-01 的目标价')
    expect(pricingApi.save).toHaveBeenLastCalledWith(expect.objectContaining({ revision: 3 }))
  })
  it('输入与已有目标价一致时禁止再次提交', async () => {
    const p = preview('¥159')
    vi.mocked(pricingApi.preview).mockResolvedValue({ ...p, changed: 0 })
    start()
    await click('修改目标价')
    await click('预览变更')
    await screen.findByText('目标价没有变化')
    expect((await btn('确认保存')).hasAttribute('disabled')).toBe(true)
  })
})

describe('选稿、冲突和副本恢复', () => {
  it('锁住旧价格清单，刷新价格后再选择，绝不跨版写入', async () => {
    vi.mocked(pricingApi.picks).mockResolvedValueOnce(picks([], { price_revision: 3 }))
    start()
    await screen.findByText(/另一窗口/)
    const control = await checked(/勾选.*入库 1/)
    expect(control.hasAttribute('disabled')).toBe(true)
    fireEvent.click(control)
    expect(pricingApi.select).not.toHaveBeenCalled()
    await click('重新读取')
    await waitFor(() =>
      expect(screen.getByRole('checkbox', { name: /勾选.*入库 1/ }).hasAttribute('disabled')).toBe(
        false,
      ),
    )
  })
  it('原稿或目标价变化后须移除失效项，不能默默把旧选择改成新价格', async () => {
    const list = picks([first, second])
    list.lines[1].valid = false
    vi.mocked(pricingApi.picks).mockResolvedValue(list)
    start()
    await btn('已选 2 张')
    fireEvent.click(await checked(/勾选.*入库 2/))
    await screen.findByText(/先在核对改价中移除/)
    expect(pricingApi.select).not.toHaveBeenCalled()
    await click('关闭提示')
    await click('核对改价 · 2')
    expect((await btn('生成改价副本')).hasAttribute('disabled')).toBe(true)
    await click('移除失效项')
    await waitFor(() =>
      expect(screen.getByRole('button', { name: '生成改价副本' }).hasAttribute('disabled')).toBe(
        false,
      ),
    )
    expect(pricingApi.select).toHaveBeenLastCalledWith({
      revision: 4,
      price_revision: 2,
      items: [first.shot?.ref],
    })
    expect(pricingApi.copy).not.toHaveBeenCalled()
  })
  it('保存勾选时丢失响应，读取一致的服务端清单后恢复', async () => {
    vi.mocked(pricingApi.select).mockRejectedValueOnce(disconnect())
    vi.mocked(pricingApi.picks)
      .mockResolvedValueOnce(picks())
      .mockResolvedValue(picks([first]))
    start()
    fireEvent.click(await checked(/勾选.*入库 1/))
    await btn('核对改价 · 1')
    expect(pricingApi.select).toHaveBeenCalledOnce()
    expect(screen.queryByRole('alert')).toBeNull()
  })
  it('断线时保留勾选请求，只用原版号重试', async () => {
    vi.mocked(pricingApi.select).mockRejectedValueOnce(disconnect())
    start()
    fireEvent.click(await checked(/勾选.*入库 1/))
    await click('重试保存')
    await btn('已选 1 张')
    const calls = vi.mocked(pricingApi.select).mock.calls
    expect(calls).toHaveLength(2)
    expect(calls[1]).toEqual(calls[0])
  })
  it('并发覆盖被拒后阻止继续，更新清单保留另一窗口的修改', async () => {
    vi.mocked(pricingApi.select).mockRejectedValueOnce(
      new StudioError('PICKS_CHANGED', '另一窗口已改清单', 409),
    )
    start()
    fireEvent.click(await checked(/勾选.*入库 1/))
    await screen.findByText('另一窗口已改清单')
    vi.mocked(pricingApi.picks).mockResolvedValue(picks([second]))
    await click('重新读取')
    await btn('已选 1 张')
    expect((await checked(/勾选.*入库 2/)).getAttribute('aria-checked')).toBe('true')
  })
  it('只在确认清单后生成独立副本，快速双击只发送一次', async () => {
    const ui = start()
    fireEvent.click(await checked(/勾选.*入库 1/))
    await click('已选 1 张')
    const create = await btn('生成改价副本')
    expect(pricingApi.copy).not.toHaveBeenCalled()
    fireEvent.click(create)
    fireEvent.click(create)
    await waitFor(() =>
      expect(ui.showWork).toHaveBeenCalledWith(
        expect.objectContaining({ view: 'campaign', catalogJobId: receipt.id, fromPricing: true }),
      ),
    )
    expect(pricingApi.copy).toHaveBeenCalledOnce()
    expect(pricingApi.copy).toHaveBeenCalledWith(
      expect.objectContaining({ confirmed: true, proof: picks([first]).proof }),
    )
    expect(sessionStorage.getItem(key)).toBeNull()
  })
  it('副本提交后断线，重新打开先按原请求号找回已创建任务', async () => {
    vi.mocked(pricingApi.picks).mockResolvedValue(picks([first]))
    vi.mocked(pricingApi.copy).mockRejectedValueOnce(disconnect())
    const receiptCall = vi.spyOn(catalogApi, 'receipt').mockResolvedValue(receipt)
    const original = start()
    await click('核对改价 · 1')
    await click('生成改价副本')
    await btn('找回改价副本')
    const request = JSON.parse(sessionStorage.getItem(key)!)
    expect(Object.keys(request).sort()).toEqual(['confirmed', 'proof', 'request_id'])
    original.unmount()
    const reopened = start()
    await click('找回改价副本')
    await waitFor(() => expect(reopened.showWork).toHaveBeenCalled())
    expect(receiptCall).toHaveBeenCalledWith(request.request_id)
    expect(pricingApi.copy).toHaveBeenCalledOnce()
    expect(sessionStorage.getItem(key)).toBeNull()
  })
  it('本机未找到记录时，只在本人重新点击后用同一编号续交', async () => {
    const chosen = picks([first])
    vi.mocked(pricingApi.picks).mockResolvedValue(chosen)
    const req = { request_id: id(221), proof: chosen.proof, confirmed: true }
    sessionStorage.setItem(key, JSON.stringify(req))
    vi.spyOn(catalogApi, 'receipt').mockRejectedValue(
      new StudioError('ACTION_PENDING', '仍未入队', 409),
    )
    start()
    await btn('已选 1 张')
    expect(pricingApi.copy).not.toHaveBeenCalled()
    await click('找回改价副本')
    await waitFor(() => expect(pricingApi.copy).toHaveBeenCalledWith(req))
  })
  it('已生成的清单重新打开只进入原任务，不会静默再生成', async () => {
    const list = picks([first])
    list.latest = {
      id: receipt.id,
      name: '改价副本',
      updated: stamp,
      status: 'succeeded',
      proof: list.proof,
    }
    vi.mocked(pricingApi.picks).mockResolvedValue(list)
    const ui = start()
    await click('已选 1 张')
    expect(await btn('再生成一份')).toBeTruthy()
    await click('打开已有副本')
    expect(pricingApi.copy).not.toHaveBeenCalled()
    expect(ui.showWork).toHaveBeenCalledWith(
      expect.objectContaining({ view: 'campaign', catalogJobId: receipt.id }),
    )
  })
  it('正在运行的任务可找回，清单没有变化时不重复提交', async () => {
    const list = picks([first])
    list.latest = {
      id: receipt.id,
      name: '改价副本',
      updated: stamp,
      status: 'queued',
      proof: list.proof,
    }
    vi.mocked(pricingApi.picks).mockResolvedValue(list)
    start()
    await click('已选 1 张')
    expect((await btn('生成改价副本')).hasAttribute('disabled')).toBe(true)
    expect(await btn('查看任务')).toBeTruthy()
  })
  it('核价状态拒绝不能自洽的金额或异常类型', () => {
    expect(priceCheck.safeParse({ ...first.check, difference: '' }).success).toBe(false)
    expect(priceCheck.safeParse({ ...first.check, state: 'matched' }).success).toBe(false)
    expect(priceCheck.safeParse({ ...first.check, state: 'invalid' }).success).toBe(false)
    expect(priceCheck.safeParse({ ...manual.check, reason: '' }).success).toBe(false)
    expect(priceCheck.safeParse({ ...manual.check, state: 'unset' }).success).toBe(false)
  })
})

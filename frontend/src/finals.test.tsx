// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { getBlob, pathGuard, StudioError } from './api'
import type { DeskProps } from './DeskWindows'
import { catalogApi, type Shot } from './catalog'
import { ordered } from './finalOrder'
import {
  finalApi,
  fromChoice,
  homeFinal,
  matches,
  moveLine,
  placeLine,
  type FinalChoice,
  type FinalDetail,
  type FinalSummary,
  type FinalLine,
  type FinalPage,
} from './finals'
import FinalWorkspace from './FinalWorkspace'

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

const raw = [makeShot(1), makeShot(2), makeShot(3)]
const other = makeShot(4, 2)
const choice = (shot: Shot): FinalChoice => ({
  shot,
  check: { current: shot.price, target: '', state: 'unset', reason: '', difference: '' },
  available: true,
})
const line = (s: Shot) => fromChoice(choice(s))
const base = raw.map(line)
function detail(
  order: FinalLine[] = [],
  shots = raw,
  revision = order.length ? 1 : 0,
): FinalDetail {
  const s = shots[0] || order[0].shot
  const issues = order.filter((l) => l.issue).length
  return {
    item: {
      id: s.unit,
      sku: s.sku,
      name: s.name,
      updated,
      count: order.length,
      approved: shots.length,
      revision,
      target: '',
      saved_target: '',
      cover: order[0]?.issue ? null : order[0]?.shot || s,
      issues,
      state: issues ? 'review' : order.length ? 'ready' : 'open',
    },
    lines: order,
    choices: shots.map(choice),
    limit: 360,
    offset: 0,
  }
}
function page(items: FinalSummary[], q = homeFinal): FinalPage {
  const matches = items.filter((s) => s.sku.includes(q.query) || s.name.includes(q.query))
  const visible = matches.filter((s) => q.filter === 'all' || q.filter === s.state)
  const counts = { all: matches.length, open: 0, ready: 0, review: 0 }
  matches.forEach((m) => counts[m.state]++)
  return {
    items: visible,
    offset: 0,
    total: visible.length,
    limit: 360,
    focus: visible.find((s) => s.id === q.focus)?.id || null,
    counts,
  }
}
const btn = (name: string | RegExp) => screen.getByRole('button', { name }) as HTMLButtonElement
const click = (name: string | RegExp) => fireEvent.click(btn(name))
const ready = (name: string | RegExp) => screen.findByRole('button', { name }, { timeout: 2500 })
const tick = (name: string) => fireEvent.click(screen.getByRole('checkbox', { name }))
const pending = 'mira.finals.handoff.1'
const receipt = {
  id: id(403),
  count: 3,
  name: '定稿交付',
  action: 'delivery' as const,
  campaign_id: null,
}
const strip = () =>
  within(screen.getByRole('list', { name: '主图与副图' }))
    .queryAllByRole('button')
    .map((el) => el.getAttribute('aria-label'))
function setup(items: FinalDetail[] = [detail()], finalUnit?: string) {
  const showWork = vi.fn()
  const props: DeskProps = {
    win: { view: 'finals', finalUnit },
    close: vi.fn(),
    canvas: vi.fn(),
    s: { showWork } as unknown as DeskProps['s'],
  }
  vi.spyOn(finalApi, 'search').mockImplementation(async (q) =>
    page(
      items.map((d) => d.item),
      q,
    ),
  )
  vi.spyOn(finalApi, 'detail').mockImplementation(async (unit) =>
    items.find((d) => d.item.id === unit)!,
  )
  vi.spyOn(finalApi, 'save').mockImplementation(async (s, rows, clear) => {
    const i = items.findIndex((d) => d.item.id === s.id)
    items[i] = detail(
      clear ? [] : rows,
      items[i].choices.map((c) => c.shot),
      s.revision + 1,
    )
    return items[i]
  })
  vi.spyOn(finalApi, 'start').mockResolvedValue(receipt)
  return { ...render(<FinalWorkspace {...props} />), showWork }
}
beforeEach(() => {
  HTMLDialogElement.prototype.showModal ??= function () {
    this.open = true
  }
  HTMLDialogElement.prototype.close ??= function () {
    this.open = false
  }
  URL.createObjectURL = vi.fn(() => 'blob:finals')
  URL.revokeObjectURL = vi.fn()
  vi.mocked(getBlob).mockResolvedValue(new Blob(['test'], { type: 'image/png' }))
})
afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  vi.clearAllMocks()
  vi.unstubAllGlobals()
  sessionStorage.removeItem(pending)
  history.replaceState(null, '', '/')
})

describe('商品定稿 · 文件和顺序契约', () => {
  it('只接受指定货号和受限的定稿分页地址', async () => {
    const d = detail(base)
    const path = '/api/v1/studio-batch/catalog/finals/' + d.item.id + '?offset=40&limit=40'
    const fetcher = vi.fn(async () =>
      Response.json({ ...d, offset: 40, choices: [], item: { ...d.item, approved: 40 } }),
    )
    vi.stubGlobal('fetch', fetcher)
    expect((await finalApi.detail(d.item.id, 40)).offset).toBe(40)
    expect(fetcher).toHaveBeenCalledWith(path, expect.objectContaining({ method: 'GET' }))
    for (const bad of [
      path + '&id=S-0',
      path + '#aaa',
      path + '0',
      path.replace('=40&', '=100000000&'),
      path.replace(d.item.id, '../' + id(1)),
    ])
      expect(() => pathGuard(bad)).toThrow()
  })
  it('拒绝混用货号、顺序重复、状态和主图不一致的返回', async () => {
    const d = detail(base)
    for (const bad of [
      { ...d, lines: [base[1], base[0], base[2]] },
      { ...d, lines: [base[0], base[1], base[1]] },
      { ...d, choices: [choice(other)] },
      { ...d, item: { ...d.item, state: 'review' } },
      { ...d, item: { ...d.item, id: id(89) } },
      { ...d, lines: [base[0], base[1], { ...base[2], current: null }] },
    ]) {
      vi.stubGlobal(
        'fetch',
        vi.fn(async () => Response.json(bad)),
      )
      await expect(finalApi.detail(d.item.id)).rejects.toThrow('不完整')
    }
  })
  it('提交只含引用、已核对目标价和版本，图片路径和名称留在本机', async () => {
    const d = detail(base)
    const fetcher = vi
      .fn<(url: string, init: RequestInit) => Promise<Response>>()
      .mockResolvedValue(Response.json(d))
    vi.stubGlobal('fetch', fetcher)
    await expect(finalApi.save({ ...d.item, revision: 0 }, base)).resolves.toEqual(d)
    const body = JSON.parse(fetcher.mock.calls[0][1].body as string)
    expect(body).toEqual({
      revision: 0,
      items: raw.map((s) => s.ref),
      target: '',
      confirmed: true,
      clear: false,
    })
  })
  it('副图提到首位，原主图后移，顺序可还原，越界和缺失文件不生效', () => {
    const next = moveLine(base, 2, 0)
    expect(next).toEqual([base[2], base[0], base[1]])
    expect(matches(moveLine(next, 0, 2), base)).toBe(true)
    expect(moveLine(base, 0, -1)).toBe(base)
    expect(moveLine(base, 2, 3)).toBe(base)
    expect(placeLine(base, choice(raw[2]), true, 3)).toEqual(next)
    expect(placeLine(base, choice(other), false, 3)).toBe(base)
    expect(placeLine(base, { ...choice(other), available: false }, true, 4)).toBe(base)
  })
  it('跨 SKU 重新编号，禁止同一货号散落、漏号、重复、空货号和不合法顺序', () => {
    expect(ordered(['010', '010', '10', 'a', 'A'], [1, 2, 1, 1, 1])).toBe(true)
    expect(ordered(['01', '02', '01'], [1, 1, 1])).toBe(false)
    expect(ordered(['01', '01'], [1, 3])).toBe(false)
    expect(ordered(['01', '01'], [1, 1])).toBe(false)
    expect(ordered([' '], [1])).toBe(false)
    expect(ordered(['a'], [])).toBe(false)
    expect(ordered([], [])).toBe(false)
  })
})
describe('商品定稿 · 操作', () => {
  it('无商品时不创建示例，返回商品中心', async () => {
    const { showWork } = setup([])
    await screen.findByText('没有带 SKU 的通过稿')
    expect(btn('按定稿交付').disabled).toBe(true)
    click('返回商品中心')
    expect(showWork).toHaveBeenCalledWith(expect.objectContaining({ view: 'catalog' }))
    expect(finalApi.save).not.toHaveBeenCalled()
  })
  it('主图、副图、前后移动、移出、撤销和重做按画面顺序保存', async () => {
    setup()
    await ready('设为主图')
    click('设为主图')
    click('将通过稿 2 加入副图')
    click('将通过稿 3 加入副图')
    click('前移')
    expect(strip()).toEqual(['主图 · 批次 1', '副图 01 · 批次 3', '副图 02 · 批次 2'])
    click('后移')
    click('设为主图')
    click('移出')
    expect(strip()).toEqual(['主图 · 批次 1', '副图 01 · 批次 2'])
    click('撤销')
    click('重做')
    click('撤销')
    expect(strip()).toEqual(['主图 · 批次 3', '副图 01 · 批次 1', '副图 02 · 批次 2'])
    expect(btn('按定稿交付').disabled).toBe(true)
    click('保存定稿')
    await screen.findByText('定稿已保存')
    expect(btn('按定稿交付').disabled).toBe(false)
    expect(finalApi.save).toHaveBeenCalledWith(
      expect.objectContaining({ revision: 0 }),
      [base[2], base[0], base[1]],
      false,
    )
  })
  it('拖动和键盘移动的对象一致，多次撤销不会污染原始值', async () => {
    setup([detail(base)])
    const last = await ready('副图 02 · 批次 3')
    const target = btn('主图 · 批次 1').closest('li')!
    const dataTransfer = { setData: vi.fn(), effectAllowed: '', dropEffect: '' }
    fireEvent.dragStart(last, { dataTransfer })
    fireEvent.dragOver(target, { dataTransfer })
    fireEvent.drop(target, { dataTransfer })
    expect(strip()[0]).toBe('主图 · 批次 3')
    fireEvent.keyDown(btn('主图 · 批次 3'), { key: 'ArrowRight', altKey: true })
    expect(strip()[1]).toBe('副图 01 · 批次 3')
    click('撤销')
    click('撤销')
    expect(strip()[2]).toBe('副图 02 · 批次 3')
    expect(btn('保存定稿').disabled).toBe(true)
  })
  it('未保存时切换、关闭、刷新都要确认，取消保留当前顺序', async () => {
    const { showWork } = setup([detail(base), detail([], [other])])
    await ready('后移')
    click('后移')
    for (const name of ['关闭商品定稿', '刷新定稿', '查看 S-2 草木洗手液']) {
      click(name)
      await ready('放弃调整')
      click('取消')
      expect(strip()[0]).toBe('主图 · 批次 2')
    }
    expect(showWork).not.toHaveBeenCalled()
    click('查看 S-2 草木洗手液')
    click('放弃调整')
    await ready('设为主图')
    expect(strip()).toHaveLength(0)
    expect(finalApi.save).not.toHaveBeenCalled()
  })
  it('清空编辑不等于解除，保留独立确认', async () => {
    setup([detail([base[0]])])
    await ready('移出')
    click('移出')
    expect(btn('保存定稿').disabled).toBe(true)
    click('解除定稿')
    click('取消')
    expect(finalApi.save).not.toHaveBeenCalled()
    click('解除定稿')
    const dialog = screen.getByRole('dialog', { name: '解除这套定稿？' })
    fireEvent.click(within(dialog).getByRole('button', { name: '解除定稿' }))
    await screen.findByText(/已解除定稿/)
    expect(finalApi.save).toHaveBeenCalledWith(expect.objectContaining({ count: 1 }), [], true)
  })
  it('选稿更新需要明确采用，撤回或文件缺失可移出，绝不默默替换', async () => {
    const old = { ...raw[0], ref: { ...raw[0].ref, revision: 1 } }
    const stale: FinalLine = { shot: old, current: choice(raw[0]), issue: 'changed' }
    const gone: FinalLine = { shot: raw[1], current: null, issue: 'withdrawn' }
    const lost: FinalLine = {
      shot: raw[2],
      current: { ...choice(raw[2]), available: false },
      issue: 'missing',
    }
    setup([detail([stale, gone, lost])])
    await ready('采用当前稿')
    expect(btn('复核并保存').disabled).toBe(true)
    click('采用当前稿')
    click('定位')
    click('移出')
    click('移出')
    expect(strip()).toEqual(['主图 · 批次 1'])
    expect(btn('按定稿交付').disabled).toBe(true)
    click('复核并保存')
    await screen.findByText('定稿已保存')
    expect(finalApi.save).toHaveBeenCalledWith(expect.anything(), [base[0]], false)
  })
  it('变为零元需重新确认，没有编辑也允许复核并保存', async () => {
    const d = detail(base)
    d.item = { ...d.item, target: '¥0', saved_target: '¥129', state: 'review' }
    setup([d])
    await screen.findByText(/目标价从 ¥129 变为 ¥0/)
    expect(btn('按定稿交付').disabled).toBe(true)
    click('复核并保存')
    await screen.findByText('定稿已保存')
    expect(finalApi.save).toHaveBeenCalledWith(
      expect.objectContaining({ target: '¥0' }),
      base,
      false,
    )
  })
  it('切回窗口时提醒资料变化，不覆盖本页未保存的排列', async () => {
    setup([detail(base)])
    await ready('后移')
    click('后移')
    vi.mocked(finalApi.detail).mockResolvedValue(detail([base[2]], raw, 2))
    const mode = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible')
    fireEvent(document, new Event('visibilitychange'))
    await screen.findByText(/商品资料已变动/)
    expect(strip()[0]).toBe('主图 · 批次 2')
    expect(btn('保存定稿').disabled).toBe(true)
    expect(finalApi.save).not.toHaveBeenCalled()
    mode.mockRestore()
  })
  it('另一窗口修改时留住未保存编辑，重新读取要再次确认', async () => {
    setup([detail(base)])
    vi.mocked(finalApi.save).mockRejectedValueOnce(new StudioError('FINAL_CHANGED', '已有新定稿'))
    await ready('后移')
    click('后移')
    click('保存定稿')
    await screen.findByText('已有新定稿')
    expect(strip()[0]).toBe('主图 · 批次 2')
    expect(btn('保存定稿').disabled).toBe(true)
    click('刷新核对')
    click('放弃调整')
    await ready('主图 · 批次 1')
    expect(btn('保存定稿').disabled).toBe(true)
  })
  it('搜索过滤不清空草稿或跨页勾选，按指定 SKU 进入', async () => {
    setup([detail(base), detail([line(other)], [other])], other.unit)
    await ready('主图 · 批次 4')
    tick('选入交付 S-2')
    fireEvent.change(screen.getByLabelText('搜索 SKU、商品名'), { target: { value: 'S-1' } })
    await ready('主图 · 批次 1')
    expect(location.href).not.toContain('S-1')
    expect(screen.getByText(/已选 1 件/)).toBeTruthy()
    click('后移')
    fireEvent.change(screen.getByLabelText('搜索 SKU、商品名'), { target: { value: '查询不到' } })
    await screen.findByText('没有符合条件的商品')
    expect(strip()[0]).toBe('主图 · 批次 2')
  })
  it('跨货号按勾选顺序发起，只传定稿编号与版本，不覆盖普通清单', async () => {
    const { showWork } = setup([detail(base), detail([line(other)], [other])])
    const cart = vi.spyOn(catalogApi, 'save')
    await ready('主图 · 批次 1')
    tick('选入交付 S-2')
    tick('选入交付 S-1')
    click(/已选 2 件/)
    click('返回定稿')
    click('交付所选')
    await waitFor(() =>
      expect(showWork).toHaveBeenCalledWith(
        expect.objectContaining({
          view: 'delivery',
          selectionId: receipt.id,
          fromFinals: true,
          finalUnit: other.unit,
        }),
      ),
    )
    expect(finalApi.start).toHaveBeenCalledWith({
      request_id: expect.stringMatching(/^[a-f0-9]{32}$/),
      plans: [
        { id: other.unit, revision: 1 },
        { id: raw[0].unit, revision: 1 },
      ],
    })
    expect(cart).not.toHaveBeenCalled()
    expect(sessionStorage.getItem(pending)).toBeNull()
  })
  it('交付响应中断后查原回执，不重复生成', async () => {
    const { showWork } = setup([detail(base)])
    vi.mocked(finalApi.start).mockRejectedValueOnce(new StudioError('OFFLINE', '本机服务未响应'))
    const check = vi.spyOn(catalogApi, 'receipt').mockResolvedValue(receipt)
    await ready('主图 · 批次 1')
    click('按定稿交付')
    await ready('继续交付')
    const req = JSON.parse(sessionStorage.getItem(pending)!)
    click('继续交付')
    await waitFor(() => expect(showWork).toHaveBeenCalled())
    expect(check).toHaveBeenCalledWith(req.request_id)
    expect(finalApi.start).toHaveBeenCalledTimes(1)
    expect(sessionStorage.getItem(pending)).toBeNull()
  })
  it('定稿失效不打开交付页，刷新前不会再次提交', async () => {
    const { showWork } = setup([detail(base)])
    vi.mocked(finalApi.start).mockRejectedValueOnce(new StudioError('FINAL_STALE', '原稿有变化'))
    await ready('主图 · 批次 1')
    click('按定稿交付')
    await ready('刷新核对')
    expect(btn('按定稿交付').disabled).toBe(true)
    expect(showWork).not.toHaveBeenCalled()
    expect(sessionStorage.getItem(pending)).toBeNull()
  })
  it('从预览进入原选稿，返回时携带当前商品定位', async () => {
    const { showWork } = setup([detail(base)])
    await ready('主图 · 批次 1')
    click('批次 1')
    expect(showWork).toHaveBeenCalledWith(
      expect.objectContaining({
        view: 'selection',
        selectionId: raw[0].ref.selection_id,
        fromFinals: true,
        finalUnit: raw[0].unit,
      }),
    )
  })
})

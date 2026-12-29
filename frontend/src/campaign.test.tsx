// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { StudioError } from './api'
import { CampaignEditor } from './CampaignEditor'
import CampaignWorkspace from './CampaignWorkspace'
import type { DeskProps } from './DeskWindows'
import {
  campaignApi,
  frameImage,
  type Campaign,
  type Frame,
  type Tool,
  type Quote,
  type Translation,
} from './campaign'
import {
  nextScope,
  newWorkspace,
  readWorkspace,
  localKey,
  changeFocus,
  affected,
  fromLine,
  patchFor,
  frameLabel,
  phrases,
  mergeText,
  written,
  priceCsv,
  readPrices,
  region,
  requestFor,
  full,
} from './campaignDraft'

vi.mock('./api', async (importOriginal) => {
  const api = await importOriginal<typeof import('./api')>()
  return {
    ...api,
    getBlob: vi.fn(async () => new Blob([new Uint8Array([137, 80, 78, 71])], { type: 'image/png' })),
  }
})
const id = (n: number) => n.toString(16).padStart(32, '0')
const updated = '2026-12-25T11:00:00Z'
function frame(i: number, partial: Partial<Frame> = {}): Frame {
  return {
    id: id(i),
    name: '香氛' + i,
    label: '主图',
    width: 1000,
    height: 1000,
    sku: 'sku-' + i,
    channel: '1:1',
    fields: { title: '香氛' + i, price: '¥' + i },
    sha256: id(i).repeat(2),
    editable: true,
    texts: ['夏天', '香氛' + i],
    stamp: null,
    patches: [],
    locale: null,
    color: null,
    ...partial,
  }
}
function campaign(frames = [frame(1), frame(2)]): Campaign {
  return {
    id: id(100),
    selection_id: id(101),
    updated,
    name: '新活动',
    count: frames.length,
    revision: 1,
    cover: frames[0].id,
    cover_sha256: frames[0].sha256,
    frames,
    history: [{ id: id(102), revision: 1, title: '导入', updated, count: frames.length }],
  }
}
const line = { box: { x: 0.81, y: 0.91, w: 0.19, h: 0.09 }, text: '¥59.80', confidence: 0.92 }
const demo = campaign()
const quote: Quote = {
  available: true,
  reason: '',
  estimate: 0.012,
  model: 'test',
  digest: '1'.repeat(64),
  offline: ['Summer', ''],
}
const click = (name: string | RegExp) => fireEvent.click(screen.getByRole('button', { name }))
const input = (name: string, value: string) =>
  fireEvent.change(screen.getByLabelText(name), { target: { value } })
const button = (name: string | RegExp) => screen.findByRole('button', { name }, { timeout: 2700 })
const view = (tool: Tool = 'batch', item = demo) => {
  const save = vi.fn(),
    selection = vi.fn(),
    refresh = vi.fn()
  const ui = render(
    <CampaignEditor
      item={item}
      busy={false}
      issue=""
      tool={tool}
      library={vi.fn()}
      clear={vi.fn()}
      selection={selection}
      save={save}
      close={vi.fn()}
      refresh={refresh}
    />,
  )
  return { save, selection, refresh, ...ui }
}

beforeEach(() => {
  HTMLDialogElement.prototype.showModal ??= function () {
    this.open = true
  }
  HTMLDialogElement.prototype.close ??= function () {
    this.open = false
  }
  HTMLElement.prototype.scrollIntoView ??= vi.fn()
  URL.createObjectURL = vi.fn(() => 'blob:preview')
  URL.revokeObjectURL = vi.fn()
  vi.spyOn(campaignApi, 'compare').mockImplementation(async (item, change, focus) => ({
    image: 'AAAA',
    width: 1000,
    height: 1000,
    match_pixels: null,
    total: item.count,
    target: focus,
    impact: ('ids' in change ? change.ids : [focus]).map((k) => ({
      id: k,
      name: '香氛',
      changes: ['修改'],
    })),
    skipped: [],
  }))
  vi.spyOn(campaignApi, 'proofs').mockResolvedValue({
    total: 1,
    offset: 0,
    items: [
      {
        name: '一号香氛',
        image: 'AAAA',
        source: id(1),
        changes: ['¥1 → ¥0'],
        error: '',
      },
    ],
  })
  vi.spyOn(campaignApi, 'quote').mockResolvedValue(quote)
})
afterEach(() => {
  cleanup()
  localStorage.removeItem(localKey(demo))
  vi.restoreAllMocks()
})
describe('批量改图的范围、暂存与版本', () => {
  it('单张预览不改变勾选，营销、OCR 与换色范围独立', () => {
    const w = newWorkspace(demo)
    w.selected = [id(1)]
    const next = changeFocus(w, id(2))
    expect(affected(next, demo)).toEqual([demo.frames[0]])
    for (const tool of ['variant', 'retouch'] as const)
      expect(affected({ ...next, tool }, demo)).toEqual([demo.frames[1]])
    next.tool = 'translate'
    next.scan.regions = [patchFor(full, '新货')]
    expect(affected(next, demo)).toEqual([demo.frames[1]])
  })
  it('从一张图切换到另一张再重开，选区、识字框和保护区均独立', () => {
    const w = newWorkspace(demo, id(1), 'retouch')
    w.patch = patchFor(line.box, '一号')
    w.tint.protect = [line.box]
    w.scan = { ...w.scan, lines: [line], completed: true }
    const next = changeFocus(w, id(2))
    expect(next.patch).toBeNull()
    expect(next.tint.protect).toEqual([])
    next.patch = patchFor(full, '二号')
    localStorage.setItem(localKey(demo), JSON.stringify(next))
    const one = readWorkspace(demo, id(1))
    expect(one.patch).toEqual(w.patch)
    expect(one.scan).toEqual(w.scan)
    expect(one.tint.protect).toEqual([line.box])
    expect(changeFocus(one, id(2)).patch?.text).toBe('二号')
    expect(readWorkspace({ ...demo, revision: 2 }).patch).toBeNull()
  })
  it('损坏的缓存、越界的色款和过期的勾选不会进入请求', () => {
    const w = newWorkspace(demo)
    for (const data of [
      '{',
      JSON.stringify({ ...w, selected: [id(55)] }),
      JSON.stringify({ ...w, tint: { ...w.tint, active: 3 } }),
    ]) {
      localStorage.setItem(localKey(demo), data)
      expect(readWorkspace(demo)).toEqual(w)
    }
  })
  it('语言副本只选新增图，原地编辑保留之前范围', () => {
    const next = campaign([frame(1), frame(3, { locale: 'en' }), frame(2), frame(4, { locale: 'en' })])
    const req = {
      kind: 'translate' as const,
      locale: 'en' as const,
      ids: [id(1), id(2)],
      pairs: [],
      overlays: [],
      duplicate: true,
    }
    expect(nextScope(demo, next, req, id(2))).toEqual({ focus: id(4), scope: [id(3), id(4)] })
    expect(nextScope(demo, next, { ...req, duplicate: false, ids: [id(1)] }, id(1)).scope).toEqual([id(1)])
    expect(nextScope(next, demo, { kind: 'restore', version: id(102) }, id(4)).focus).toBe(id(1))
  })
  it('原图和色款可以按语言与颜色区分，预览资源跟随内容版本', () => {
    const selected = frame(4, { locale: 'ja', color: { name: '海蓝', color: '#123456' } })
    expect(frameLabel(selected)).toBe('海蓝 · 日语')
    expect(frameImage(demo.id, selected, true)).toContain(selected.sha256 + '/thumbnail')
    expect(frameImage(demo.id, selected)).toContain(selected.sha256 + '/image')
  })
  it('反向框选也限制在图内，价格仅自动绑定一次', () => {
    expect(region({ x: 0.9, y: 0.9 }, { x: 0.2, y: 0.3 })).toEqual({ x: 0.2, y: 0.3, w: 0.7, h: 0.6 })
    const p = fromLine(line, frame(5, { fields: {} }))
    expect(p.role).toBe('price')
    expect(p.box.x + p.box.w).toBeLessThanOrEqual(1)
    expect(p.box.y + p.box.h).toBeLessThanOrEqual(1)
    expect(fromLine(line, frame(5)).role).toBe('custom')
  })
})
describe('活动表格和多语言', () => {
  it('价格表导出保留 0，转义双引号并对不同色款去重', () => {
    expect(
      priceCsv([frame(1, { sku: '货,"名"', fields: { price: '¥0' } }), frame(2, { sku: '货,"名"' })]),
    ).toBe('\ufeffSKU,价格\r\n"货,""名""","¥0"\r\n')
    for (const sku of ['', '   ', '=SUM(A1)', '@a', '\tx', ' ＋y', '-10'])
      expect(() => priceCsv([frame(1, { sku })])).toThrow()
  })
  it('拒收无效编码、空表、扩展名错误和大文件', async () => {
    const f = {
      name: '新品.csv',
      size: 42,
      arrayBuffer: async () => new TextEncoder().encode('SKU,价格\r\nA,0').buffer,
    }
    expect(await readPrices(f as File)).toContain('A,0')
    for (const change of [
      { size: 0 },
      { size: 192001 },
      { name: '文档.xlsx' },
      { arrayBuffer: async () => Uint8Array.of(255).buffer },
    ])
      await expect(readPrices({ ...f, ...change } as File)).rejects.toThrow()
  })
  it('仅传当前启用的改价模式，零售价与清空文案均有效', () => {
    const w = newWorkspace(demo)
    w.sale.amount = '0'
    w.sale.sheet = 'legacy'
    expect(requestFor(w, demo.frames)).toBeUndefined()
    w.sale.price_mode = 'set'
    w.sale.title = ''
    expect(requestFor(w, demo.frames)).toMatchObject({
      sheet: '',
      value: '0',
      title: '',
      selling: null,
      stamp: null,
    })
    expect(requestFor(w, [])).toBeUndefined()
  })
  it('翻译按原文精确匹配，省略未选内容和未变化的值', () => {
    const rows = phrases(demo.frames, [patchFor(full, '夏天')])
    expect(rows).toEqual(['夏天', '香氛1', '香氛2'])
    const values = mergeText([['夏天', 'Summer']], rows, ['', 'One', '香氛2'])
    expect(written({ ...newWorkspace(demo).translate, values, omit: ['香氛1'] }, rows)).toEqual([
      { original: '夏天', text: 'Summer' },
    ])
  })
})

describe('操作确认与失败恢复', () => {
  it('从编辑进入选稿时定位当前图片，重新打开保留勾选', async () => {
    const x = view()
    click('仅当前')
    click(/查看 香氛2/)
    click(/进入选稿/)
    expect(x.selection).toHaveBeenCalledWith(id(2))
    x.unmount()
    view()
    expect((screen.getByRole('checkbox', { name: /选择商品图 香氛2/ }) as HTMLInputElement).checked).toBe(
      false,
    )
    expect(
      screen.getByRole('button', { name: /查看 香氛2/ }).parentElement?.getAttribute('aria-current'),
    ).toBe('true')
  })
  it('有未应用改价时进入选稿先确认；返回保留，确认只查看已保存版本不写入', async () => {
    const x = view()
    click('仅当前')
    click('统一价')
    input('统一售价', '175.50')
    fireEvent.click(await button('核对并应用到 1 张'))
    await screen.findByText('一号香氛')
    click('继续调整')
    click('进入选稿')
    expect(x.selection).not.toHaveBeenCalled()
    let popup = within(screen.getByRole('dialog', { name: '有未应用的修改' }))
    expect(popup.getByText(/暂存修改不会进入选稿/)).toBeTruthy()
    fireEvent.click(popup.getByRole('button', { name: '返回继续改' }))
    expect(screen.queryByRole('dialog', { name: '有未应用的修改' })).toBeNull()
    expect((screen.getByLabelText('统一售价') as HTMLInputElement).value).toBe('175.50')
    click('进入选稿')
    popup = within(screen.getByRole('dialog', { name: '有未应用的修改' }))
    fireEvent.click(popup.getByRole('button', { name: '仍看已保存的 V1' }))
    expect(x.selection).toHaveBeenCalledWith(id(1))
    expect(x.save).not.toHaveBeenCalled()
  })
  it('零元要经过核对，取消不写入，改价格后旧预览立即失效', async () => {
    const x = view()
    click('仅当前')
    click('统一价')
    input('统一售价', '0')
    fireEvent.click(await button('核对并应用到 1 张'))
    await screen.findByText('一号香氛')
    expect(x.save).not.toHaveBeenCalled()
    click('继续调整')
    input('统一售价', '2')
    expect(screen.queryByText('核对并应用到 1 张')).toBeNull()
    fireEvent.click(await button('核对并应用到 1 张'))
    await screen.findByText('一号香氛')
    click('确认应用到 1 张')
    expect(x.save).toHaveBeenCalledWith(
      expect.objectContaining({ ids: [id(1)], kind: 'batch', value: '2' }),
      id(1),
      'batch',
    )
  })
  it('有排版失败项不可确认保存', async () => {
    vi.mocked(campaignApi.proofs).mockResolvedValue({
      total: 1,
      offset: 0,
      items: [
        {
          name: '旧图',
          image: null,
          source: id(1),
          changes: [],
          error: '文字超过可容纳行数',
        },
      ],
    })
    const x = view()
    click('仅当前')
    click('打折')
    input('折扣', '8.5')
    fireEvent.click(await button('核对并应用到 1 张'))
    await screen.findByText('文字超过可容纳行数')
    const ok = await button('确认应用到 1 张')
    expect((ok as HTMLButtonElement).disabled).toBe(true)
    fireEvent.click(ok)
    expect(x.save).not.toHaveBeenCalled()
  })
  it('旧版本受保护，读到冲突时只能重新获取', async () => {
    vi.mocked(campaignApi.compare).mockRejectedValueOnce(
      new StudioError('REVISION_CONFLICT', '另一窗口已更新', 409),
    )
    const x = view()
    click('统一价')
    input('统一售价', '99')
    fireEvent.click(await button('载入最新版'))
    expect(x.refresh).toHaveBeenCalledOnce()
    expect(x.save).not.toHaveBeenCalled()
  })
  it('识字仅传当前图编号和语言，改字预览只应用到当前图片', async () => {
    const scan = vi.spyOn(campaignApi, 'ocr').mockResolvedValue({ engine: 'Vision', lines: [line] })
    view('retouch')
    click('本机识别文字')
    fireEvent.click(await button('图上选择 ¥59.80'))
    input('替换文字', '¥29.90')
    await button('核对并应用到 1 张')
    expect(scan).toHaveBeenCalledWith(demo, demo.frames[0], 'zh')
    expect(campaignApi.compare).toHaveBeenLastCalledWith(
      demo,
      expect.objectContaining({
        kind: 'retouch',
        frame_id: id(1),
        patch: expect.objectContaining({ text: '¥29.90' }),
      }),
      id(1),
      0,
    )
  })
  it('识字在途时锁定图片语言，旧语言结果不会落到新语言', async () => {
    let finish!: (result: Awaited<ReturnType<typeof campaignApi.ocr>>) => void
    const scan = vi.spyOn(campaignApi, 'ocr').mockImplementation(
      () =>
        new Promise((resolve) => {
          finish = resolve
        }),
    )
    view('retouch')
    const select = screen.getByLabelText('图片语言') as HTMLSelectElement
    click('本机识别文字')
    expect(select.disabled).toBe(true)
    fireEvent.change(select, { target: { value: 'en' } })
    expect(select.value).toBe('zh')
    finish({ engine: 'Vision', lines: [line] })
    expect(await button('图上选择 ¥59.80')).toBeTruthy()
    expect(scan).toHaveBeenCalledWith(demo, demo.frames[0], 'zh')
    expect(select.disabled).toBe(false)
    expect(select.value).toBe('zh')
  })
  it('平面图翻译允许先校对 OCR 原文，规格和价格保留在图上', async () => {
    vi.spyOn(campaignApi, 'ocr').mockResolvedValue({
      engine: 'Vision',
      lines: [{ ...line, text: 'Everyaay' }, { ...line, text: '50ml' }, line],
    })
    view('translate', campaign([frame(1, { fields: {}, texts: [] })]))
    click('本机识别文字')
    fireEvent.click(await button('图上选择 Everyaay'))
    expect(screen.queryByRole('button', { name: '图上选择 50ml' })).toBeNull()
    expect(screen.queryByRole('button', { name: '图上选择 ¥59.80' })).toBeNull()
    click('校对识别行 1')
    input('识别原文', 'Everyday')
    click('保存校对')
    await screen.findByRole('checkbox', { name: 'Everyday' })
    await button('AI 翻译 · 1')
    expect(campaignApi.quote).toHaveBeenLastCalledWith({ locale: 'en', texts: ['Everyday'] })
  })
  it('词表与手填译文不创建付费任务', async () => {
    const send = vi.spyOn(campaignApi, 'translate')
    const x = view('translate', campaign([frame(1)]))
    fireEvent.click(await button('本机词表 · 1'))
    expect((screen.getByLabelText('第 1 条译文') as HTMLTextAreaElement).value).toBe('Summer')
    input('第 2 条译文', 'Fragrance 1')
    await button(/核对并应用/)
    expect(send).not.toHaveBeenCalled()
    expect(x.save).not.toHaveBeenCalled()
  })
  it('只发送未手填且勾选的文字，丢失回应按原编号查询，不重发', async () => {
    const send = vi
      .spyOn(campaignApi, 'translate')
      .mockRejectedValue(new StudioError('OFFLINE', '发送时断开连接'))
    const fetch = vi.spyOn(campaignApi, 'result').mockImplementation(
      async (key) =>
        ({
          id: key,
          updated,
          model: quote.model,
          digest: quote.digest,
          brief: { texts: ['香氛1'], locale: 'en' },
          status: 'succeeded',
          error: '',
          cost: 0.001,
          translations: ['Fresh fragrance 1'],
        }) as Translation,
    )
    const x = view('translate', campaign([frame(1)]))
    input('第 1 条译文', 'Summer')
    fireEvent.click(await button('AI 翻译 · 1'))
    await screen.findByText('费用估算 ¥0.0120')
    expect(send).not.toHaveBeenCalled()
    click('取消')
    click('AI 翻译 · 1')
    click('确认发送并翻译')
    fireEvent.click(await button('重新查询'))
    await screen.findByDisplayValue('Fresh fragrance 1')
    expect(send).toHaveBeenCalledOnce()
    const [key, brief] = send.mock.calls[0]
    expect(brief).toEqual({ locale: 'en', texts: ['香氛1'] })
    expect(fetch).toHaveBeenCalledWith(key)
    expect(x.save).not.toHaveBeenCalled()
  })
  it('翻译报价过期时解除等待，可改为手填', async () => {
    const send = vi
      .spyOn(campaignApi, 'translate')
      .mockRejectedValue(new StudioError('QUOTE_CHANGED', '翻译费用已变', 409))
    const fetch = vi.spyOn(campaignApi, 'result')
    view('translate', campaign([frame(1)]))
    fireEvent.click(await button('AI 翻译 · 2'))
    click('确认发送并翻译')
    await screen.findByText('翻译费用已变')
    expect(send).toHaveBeenCalledOnce()
    expect(fetch).not.toHaveBeenCalled()
    expect((screen.getByLabelText('第 1 条译文') as HTMLTextAreaElement).matches(':disabled')).toBe(false)
  })
  it('打开已有活动会查询而不是重建，进入选稿带上焦点', async () => {
    const showWork = vi.fn()
    const create = vi.spyOn(campaignApi, 'create')
    vi.spyOn(campaignApi, 'jobs').mockResolvedValue([])
    vi.spyOn(campaignApi, 'get').mockResolvedValue(demo)
    const props = {
      win: { view: 'campaign', campaignId: demo.id, focusId: id(2) },
      s: { showWork },
      close: vi.fn(),
    } as unknown as DeskProps
    render(<CampaignWorkspace {...props} />)
    fireEvent.click(await button('进入选稿'))
    expect(showWork).toHaveBeenCalledWith({
      view: 'selection',
      selectionId: demo.selection_id,
      focusId: id(2),
    })
    expect(create).not.toHaveBeenCalled()
  })
  it('从核价或定稿进入的改图保留来源，进入选稿携带返回链路', async () => {
    const showWork = vi.fn()
    vi.spyOn(campaignApi, 'jobs').mockResolvedValue([])
    vi.spyOn(campaignApi, 'get').mockResolvedValue(demo)
    const props = {
      win: {
        view: 'campaign',
        campaignId: demo.id,
        focusId: id(2),
        fromCatalog: true,
        fromPricing: true,
        fromFinals: true,
        catalogId: id(91),
        priceQuery: 'SKU-2',
        deliveryId: id(92),
        finalUnit: id(93),
      },
      s: { showWork },
      close: vi.fn(),
    } as unknown as DeskProps
    render(<CampaignWorkspace {...props} />)
    fireEvent.click(await button('进入选稿'))
    expect(showWork).toHaveBeenCalledWith({
      view: 'selection',
      selectionId: demo.selection_id,
      focusId: id(2),
      fromCatalog: true,
      fromPricing: true,
      fromFinals: true,
      catalogId: id(91),
      priceQuery: 'SKU-2',
      deliveryId: id(92),
      finalUnit: id(93),
    })
  })
})

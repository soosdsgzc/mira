// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { StudioError, api, download, getBlob } from './api'
import { batchApi, defaults } from './batch'
import { draftApi, stage } from './desk'
import type { Studio } from './studio'
import type { DeskProps } from './DeskWindows'
import { BatchStudio } from './BatchStudio'
import { Home } from './Home'
import SelectionWorkspace from './SelectionWorkspace'
import TemplatesWorkspace from './TemplatesWorkspace'
import SaveTemplateDialog from './SaveTemplateDialog'
import { ApiImage } from './TemplateMedia'
import {
  SelectionWriter,
  TemplateDraftWriter,
  approvedCandidates,
  canvasLayerChoices,
  cloneBoard,
  cloneDraft,
  countStatuses,
  crossesFilter,
  filterCandidates,
  initialBoardFromTemplate,
  ratioSizes,
  roleForName,
  saveSelectionExport,
  snapshotFromBoard,
  snapshotFromEdition,
  statusLabels,
  templateApi,
  templateDraftSchema,
  type DraftProduct,
  type ExportCheck,
  type SelectionCandidate,
  type SelectionDetail,
  type SelectionExport,
  type TemplateBoard,
  type TemplateDetail,
  type TemplateDraft,
  type TemplateItem,
  type TemplateSnapshot,
  type TemplateSummary,
} from './templates'

vi.mock('./desk', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./desk')>()
  return { ...actual, stage: vi.fn() }
})
vi.mock('./api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./api')>()
  return {
    ...actual,
    getBlob: vi.fn(async () => new Blob([new Uint8Array([137, 80, 78, 71, 1, 2, 3])], { type: 'image/png' })),
    download: vi.fn(async (_blob: Blob, name: string) => '已开始下载 · ' + name),
  }
})

const hex = (c: string) => c.repeat(64).slice(0, 64)
const uid = (n: number) => n.toString(16).padStart(32, '0')
const channelDims = (ch: string) => ratioSizes[ch as keyof typeof ratioSizes]

function tItem(over: Partial<TemplateItem> = {}): TemplateItem {
  return {
    id: 'item-1',
    role: 'title',
    name: '标题',
    sample_text: '',
    x: 0.08,
    y: 0.08,
    w: 0.84,
    h: 0.16,
    size: 0.08,
    angle: 0,
    color: '#1b2f45',
    font: '宋体',
    align: 'left',
    tracking: 0,
    leading: 1.1,
    bold: false,
    shadow: false,
    outline: false,
    hidden: false,
    ...over,
  }
}

function tBoard(items: TemplateItem[] = [tItem()], over: Partial<TemplateBoard> = {}): TemplateBoard {
  return {
    x: 0.5,
    y: 0.5,
    zoom: 1.04,
    fill: 'extend',
    paper: '#f4f2ed',
    veil: 'none',
    transparent: false,
    items,
    ...over,
  }
}

function defaultItems(): TemplateItem[] {
  return [
    tItem({ id: 'title', role: 'title', name: '标题', sample_text: '' }),
    tItem({
      id: 'selling',
      role: 'selling',
      name: '卖点',
      sample_text: '',
      y: 0.26,
      h: 0.08,
      size: 0.038,
      color: '#486074',
      font: '苹方',
    }),
    tItem({
      id: 'price',
      role: 'price',
      name: '价格',
      sample_text: '',
      y: 0.8,
      w: 0.5,
      h: 0.12,
      size: 0.072,
      color: '#1b2f45',
      font: 'Bodoni 72',
    }),
  ]
}

function tSnap(channels: ('1:1' | '3:4' | '9:16' | '16:9')[] = ['1:1', '3:4']): TemplateSnapshot {
  return {
    version: 1,
    channels,
    boards: Object.fromEntries(channels.map((ch) => [ch, tBoard(defaultItems())])),
    brand: null,
  }
}

function tSummary(over: Partial<TemplateSummary> = {}): TemplateSummary {
  const base: TemplateSummary = {
    id: uid(1),
    name: '晨雾白底样板',
    builtin: false,
    archived: false,
    editable: true,
    revision: 1,
    created_at: '2026-12-27T00:00:00Z',
    updated_at: '2026-12-27T00:00:00Z',
    cover_url: '/api/v1/studio-batch/templates/' + uid(1) + '/cover',
    cover_channel: '1:1',
    cover_width: 800,
    cover_height: 800,
    sizes: ['1:1', '3:4'],
    brand_included: false,
    params: [
      {
        channel: '1:1',
        x: 0.5,
        y: 0.5,
        zoom: 1.04,
        fill: 'extend',
        paper: '#f4f2ed',
        veil: 'none',
        transparent: false,
        item_count: 3,
        items: defaultItems().map((it) => ({
          role: it.role,
          name: it.name,
          color: it.color,
          x: it.x,
          y: it.y,
          w: it.w,
          h: it.h,
          size: it.size,
          font: it.font,
          align: it.align,
        })),
      },
    ],
  }
  return { ...base, ...over }
}

function builtins(): TemplateSummary[] {
  return [
    tSummary({
      id: 'builtin-editorial',
      name: '留白标题 · 活动主图',
      builtin: true,
      editable: false,
      cover_url: '/api/v1/studio-batch/templates/builtin/builtin-editorial/cover',
      sizes: ['1:1', '3:4'],
    }),
    tSummary({
      id: 'builtin-glacier',
      name: '冰蓝大促 · 多规格',
      builtin: true,
      editable: false,
      cover_url: '/api/v1/studio-batch/templates/builtin/builtin-glacier/cover',
      sizes: ['1:1', '3:4', '9:16', '16:9'],
    }),
    tSummary({
      id: 'builtin-linen',
      name: '暖阳石台 · 场景主图',
      builtin: true,
      editable: false,
      cover_url: '/api/v1/studio-batch/templates/builtin/builtin-linen/cover',
      sizes: ['1:1', '3:4', '16:9'],
    }),
  ]
}

function tDetail(summary: TemplateSummary = tSummary(), snapshot = tSnap()): TemplateDetail {
  return { ...summary, snapshot }
}

function product(n: number, over: Partial<DraftProduct> = {}): DraftProduct {
  const snap = tSnap()
  const base: DraftProduct = {
    id: uid(100 + n),
    sku_id: `SKU-${n}`,
    product_name: `商品${n}`,
    selling_point: `卖点${n}`,
    price: String(10 * n),
    media_key: hex(String(n)),
    media_name: `新品-${n}.png`,
    media_width: 300,
    media_height: 300,
    origin: { source_type: 'upload', original_name: `新品-${n}.png` },
    template_id: tSummary().id,
    boards: Object.fromEntries(snap.channels.map((ch) => [ch, initialBoardFromTemplate(snap, ch)])),
  }
  return { ...base, ...over }
}

function makeDraftRecord(products: DraftProduct[], over: Partial<TemplateDraft> = {}) {
  const tpl = tSummary()
  const snap = tSnap(products.length ? (Object.keys(products[0].boards) as ('1:1' | '3:4')[]) : ['1:1', '3:4'])
  const draft: TemplateDraft = {
    name: '活动主图 · 换商品',
    channels: Object.keys(products[0]?.boards ?? { '1:1': tBoard(), '3:4': tBoard() }) as (
      | '1:1'
      | '3:4'
      | '9:16'
      | '16:9'
    )[],
    products,
    templates: { [tpl.id]: { template_id: tpl.id, name: tpl.name, snapshot: snap } },
    ...over,
  }
  return { id: uid(50), revision: 1, updated: '2026-12-27T00:00:00Z', data: templateDraftSchema.parse(draft) }
}

function candidate(n: number, selId: string, over: Partial<SelectionCandidate> = {}): SelectionCandidate {
  const ch = over.channel_key ?? (n % 2 ? '1:1' : '3:4')
  const dims = channelDims(ch)
  const board = tBoard(defaultItems())
  const snapshot: TemplateSnapshot = {
    version: 1,
    channels: [ch as '1:1' | '3:4'],
    boards: { [ch]: cloneBoard(board) },
    brand: null,
  }
  const id = over.id ?? uid(200 + n)
  return {
    id,
    index: n,
    product_id: uid(300 + n),
    sku_id: `SKU-${n}`,
    product_name: `活动商品${n}`,
    selling_point: `卖点${n}`,
    price: String(n * 10),
    shot: '活动主图样板',
    channel_key: ch,
    width: dims[0],
    height: dims[1],
    file_url: `/api/v1/studio-batch/selections/${selId}/candidates/${id}/file`,
    thumbnail_url: `/api/v1/studio-batch/selections/${selId}/candidates/${id}/thumbnail`,
    sha256: 's'.repeat(64),
    render_hash: 'r'.repeat(64),
    status: 'unselected',
    note: '',
    update_note: '',
    available: true,
    editable: true,
    locked_reason: '',
    media_name: `新品-${n}.png`,
    board,
    snapshot,
    ...over,
  }
}

function makeSelection(over: Partial<SelectionDetail> = {}): SelectionDetail {
  const id = over.id ?? uid(60)
  const candidates = over.candidates ?? [candidate(1, id), candidate(2, id), candidate(3, id)]
  const counts = countStatuses(candidates)
  return {
    id,
    revision: 1,
    updated: '2026-12-27T00:00:00Z',
    name: '活动主图 · 选稿',
    source_kind: 'batch_job',
    source_id: uid(70),
    draft_id: null,
    job_id: uid(70),
    draft_revision: null,
    template_name: '',
    created_at: '2026-12-27T00:00:00Z',
    total: candidates.filter((c) => c.available).length,
    removed_count: candidates.filter((c) => !c.available).length,
    counts: { ...counts },
    candidates,
    ...over,
  }
}

function makeExportCheck(over: Partial<ExportCheck> = {}): ExportCheck {
  return {
    selection_id: uid(60),
    revision: 1,
    filter: 'all',
    crosses_filter: false,
    approved_count: 1,
    file_count: 1,
    items: [
      {
        candidate_id: uid(201),
        index: 1,
        sku_id: 'SKU-1',
        product_name: '活动商品1',
        shot: '活动主图样板',
        channel_key: '1:1',
        width: 800,
        height: 800,
        filename: '01-SKU-1-活动主图样板-1x1-800x800.png',
        sha256: 'x'.repeat(64),
      },
    ],
    compliance: {
      passed: true,
      hits: [],
      checked_text_count: 4,
      wordlist_version: 'v1.0-demo',
      ocr_claimed: false,
      note: '仅检查可编辑文字（商品名、卖点、价格与可编辑文字层），未对图片像素做 OCR 识别',
    },
    ...over,
  }
}

function makeExportRecord(over: Partial<SelectionExport> = {}): SelectionExport {
  return {
    id: uid(400),
    selection_id: uid(60),
    name: '活动主图 · 选稿',
    status: 'succeeded',
    revision: 1,
    filter: 'all',
    crosses_filter: false,
    file_count: 1,
    done: 1,
    size: 12345,
    sha256: 'z'.repeat(64),
    error: '',
    created_at: '2026-12-27T00:00:00Z',
    updated_at: '2026-12-27T00:00:00Z',
    file_url: '/api/v1/studio-batch/selection-exports/' + uid(400) + '/file',
    download_name: '选稿-活动主图-00000400.zip',
    compliance: makeExportCheck().compliance,
    items: [
      {
        candidate_id: uid(201),
        sku_id: 'SKU-1',
        product_name: '活动商品1',
        shot: '活动主图样板',
        channel_key: '1:1',
        filename: '01-SKU-1-活动主图样板-1x1-800x800.png',
        width: 800,
        height: 800,
        size: 12345,
        sha256: 'x'.repeat(64),
      },
    ],
    ...over,
  }
}

function fakeStudio(over: Record<string, unknown> = {}) {
  const board = tBoard(defaultItems().map((it) => ({ ...it, sample_text: it.name === '标题' ? '晨露沁润' : it.sample_text })))
  const edition = {
    boards: { '1:1': board, '3:4': board },
    items: [],
  }
  const selected = { id: uid(9), name: '成片', version: { id: uid(8) } }
  return {
    id: uid(7),
    demo: false,
    selected,
    doc: { ratio: '1:1', asset: uid(9) },
    writer: { current: { editions: { [uid(9)]: edition } } },
    data: { info: { name: '我的项目' } },
    service: { model: { mode: 'mock', ready: true }, channels: [] },
    showWork: vi.fn(),
    setPage: vi.fn(),
    toastFor: vi.fn(),
    refresh: vi.fn(async () => undefined),
    act: (fn: () => Promise<void>) => fn(),
    ...over,
  } as unknown as Studio
}

function props(s: Studio, win: DeskProps['win'], close = vi.fn()): DeskProps {
  return { s, win, close, canvas: vi.fn(async () => undefined) } as unknown as DeskProps
}

function installDialogPolyfills() {
  HTMLDialogElement.prototype.showModal ??= function () {
    this.open = true
  }
  HTMLDialogElement.prototype.close ??= function () {
    this.open = false
  }
}

beforeEach(() => {
  installDialogPolyfills()
  URL.createObjectURL = vi.fn(() => 'blob:mock')
  URL.revokeObjectURL = vi.fn()
  vi.mocked(getBlob).mockResolvedValue(new Blob([new Uint8Array([1, 2, 3])], { type: 'image/png' }))
  vi.mocked(download).mockResolvedValue('已开始下载')
  vi.mocked(stage).mockImplementation(async (file: File) => ({
    key: hex(String(Math.abs(file.name.split('').reduce((a, c) => a + c.charCodeAt(0), 0) + 1))),
    width: 300,
    height: 300,
    size: file.size || 12,
    mime: 'image/png' as const,
  }))
  vi.stubGlobal(
    'createImageBitmap',
    vi.fn(async () => ({ width: 300, height: 300, close: vi.fn() })),
  )
  vi.spyOn(batchApi, 'brandKit').mockResolvedValue({
    brand_name: '青屿',
    slogan: '自然之选',
    primary_color: '#336699',
    text_color: '#ffffff',
    price_prefix: '¥',
    font_family: 'pingfang',
    logo_url: null,
    updated_at: '2026-12-27T00:00:00Z',
  })
  vi.spyOn(batchApi, 'sceneTemplates').mockResolvedValue([])
  vi.spyOn(batchApi, 'suiteTemplates').mockResolvedValue([])
  vi.spyOn(draftApi, 'list').mockResolvedValue([])
  vi.spyOn(templateApi, 'templates').mockResolvedValue([...builtins(), tSummary()])
  vi.spyOn(templateApi, 'drafts').mockResolvedValue([])
  vi.spyOn(templateApi, 'selections').mockResolvedValue([])
  vi.spyOn(templateApi, 'exports').mockResolvedValue([])
  vi.spyOn(templateApi, 'template').mockImplementation(async (id: string) => {
    const found = [...builtins(), tSummary()].find((t) => t.id === id) ?? tSummary({ id })
    return tDetail(found, tSnap(found.sizes))
  })
  vi.stubGlobal(
    'IntersectionObserver',
    class {
      observe() {}
      disconnect() {}
      unobserve() {}
    },
  )
})
afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  vi.useRealTimers()
  vi.unstubAllGlobals()
  localStorage.clear()
  history.replaceState({}, '', '/')
})

describe('样板快照与选稿工具', () => {
  it('从真实画板复制图片位置、缩放、填充、底色与标题/卖点/价格角色，不带蒙版和旧数据', () => {
    const layoutBoard = {
      x: 0.62,
      y: 0.48,
      zoom: 1.22,
      fill: 'cover',
      paper: '#f0f2f4',
      veil: 'blue',
      transparent: false,
      items: [
        {
          id: 't',
          name: '主标题',
          text: '旧标题',
          x: 0.08,
          y: 0.08,
          w: 0.84,
          h: 0.16,
          size: 0.08,
          angle: 0,
          color: '#1b2f45',
          font: '宋体',
          align: 'left',
          tracking: 0,
          leading: 1.1,
          bold: false,
          shadow: false,
          outline: false,
          hidden: false,
        },
        {
          id: 's1',
          name: '卖点',
          text: '旧卖点',
          x: 0.1,
          y: 0.3,
          w: 0.6,
          h: 0.08,
          size: 0.04,
          angle: 0,
          color: '#486074',
          font: '苹方',
          align: 'left',
          tracking: 0,
          leading: 1.1,
          bold: false,
          shadow: false,
          outline: false,
          group: '',
          locked: false,
          hidden: false,
        },
        {
          id: 'p1',
          name: '价格',
          text: '¥199',
          x: 0.1,
          y: 0.8,
          w: 0.4,
          h: 0.1,
          size: 0.07,
          angle: 0,
          color: '#1b2f45',
          font: 'Bodoni 72',
          align: 'left',
          tracking: 0,
          leading: 1.1,
          bold: false,
          shadow: false,
          outline: false,
          group: '',
          locked: false,
          hidden: false,
        },
      ],
      tone: { high: -20 },
      backdrop: 'water',
    }
    const edition = {
      boards: { '1:1': layoutBoard },
      zones: [{ id: 'z', name: '品牌', x: 0, y: 0, w: 0.1, h: 0.1 }],
      strokes: [{ tool: 'paint', size: 0.1, points: [0.1, 0.2] }],
      candidate: 'old-candidate',
      baseMask: 'mask-id',
      protect: true,
    } as unknown as Parameters<typeof snapshotFromEdition>[0]
    const snap = snapshotFromEdition(edition, ['1:1', '3:4'], '1:1')
    expect(snap.channels).toEqual(['1:1', '3:4'])
    expect(Object.keys(snap.boards['1:1'])).toEqual([
      'x',
      'y',
      'zoom',
      'fill',
      'paper',
      'veil',
      'transparent',
      'items',
    ])
    const b = snap.boards['1:1']
    expect(b.x).toBe(0.62)
    expect(b.zoom).toBe(1.22)
    expect(b.fill).toBe('cover')
    expect(b.paper).toBe('#f0f2f4')
    expect(b.veil).toBe('blue')
    expect(b.items.map((i) => i.role)).toEqual(['title', 'selling', 'price'])
    expect(b.items.map((i) => i.name)).toEqual(['主标题', '卖点', '价格'])
    expect(b.items[0].sample_text).toBe('旧标题')
    expect(b.items[2].font).toBe('Bodoni 72')
    expect(JSON.stringify(snap)).not.toContain('zones')
    expect(JSON.stringify(snap)).not.toContain('mask-id')
    expect(JSON.stringify(snap)).not.toContain('old-candidate')
    expect(JSON.stringify(snap)).not.toContain('backdrop')
    // Other selected size falls back to the current board layout.
    expect(snap.boards['3:4'].x).toBe(0.62)
    // Textless plain board is valid and can receive layers later.
    const empty = snapshotFromEdition(
      { boards: { '1:1': { ...layoutBoard, items: [] } } } as unknown as Parameters<
        typeof snapshotFromEdition
      >[0],
      ['1:1'],
      '1:1',
    )
    expect(empty.boards['1:1'].items).toEqual([])
  })

  it('套用样板时清空旧商品文案，带入品牌文字但不改样板快照，普通无字画板可加文字', () => {
    const snap = tSnap()
    snap.boards['1:1'].items[0].sample_text = '旧商品名'
    snap.boards['1:1'].items[1].sample_text = '旧卖点'
    snap.boards['1:1'].items[2].sample_text = '¥199'
    snap.boards['1:1'].items.push(tItem({ id: 'brand', role: 'brand', name: '品牌', sample_text: '旧品牌' }))
    snap.boards['1:1'].items.push(tItem({ id: 'tag', role: 'custom', name: '角标', sample_text: '旧角标' }))
    snap.brand = {
      brand_name: '青屿',
      slogan: null,
      primary_color: '#336699',
      text_color: '#ffffff',
      price_prefix: '¥',
      font_family: 'pingfang',
    }
    const board = initialBoardFromTemplate(snap, '1:1')
    expect(board.items.find((i) => i.role === 'title')!.sample_text).toBe('')
    expect(board.items.find((i) => i.role === 'selling')!.sample_text).toBe('')
    expect(board.items.find((i) => i.role === 'price')!.sample_text).toBe('')
    expect(board.items.find((i) => i.role === 'brand')!.sample_text).toBe('青屿')
    expect(board.items.find((i) => i.role === 'custom')!.sample_text).toBe('')
    expect(board.items.find((i) => i.role === 'title')!.x).toBe(0.08)
    // The stored template snapshot remains unchanged.
    expect(snap.boards['1:1'].items[0].sample_text).toBe('旧商品名')
    const emptySnap = { ...snap, boards: { '1:1': tBoard([]) } }
    expect(initialBoardFromTemplate(emptySnap, '1:1').items).toEqual([])
    const candidateSnap = snapshotFromBoard(tBoard(defaultItems()), ['1:1', '16:9'], null)
    expect(candidateSnap.channels).toEqual(['1:1', '16:9'])
    expect(candidateSnap.boards['16:9']).toEqual(candidateSnap.boards['1:1'])
  })

  it('选稿本地未保存标记写入器可备份并在同修订重开时恢复', () => {
    const phases: string[] = []
    const writer = new SelectionWriter((p) => phases.push(p))
    const id = uid(60)
    writer.adopt(id, 4)
    writer.queue([{ candidate_id: uid(201), status: 'approved', note: '' }])
    expect(localStorage.getItem('mira.selectionPending.' + id)).toContain('approved')
    writer.adopt(id, 4)
    expect(writer.restorePending(4)).toEqual([
      { candidate_id: uid(201), status: 'approved', note: '' },
    ])
    expect(writer.restorePending(5)).toEqual([])
    localStorage.setItem('mira.selectionPending.' + id, '{bad')
    expect(writer.restorePending(4)).toEqual([])
    expect(phases.at(-1)).toBe('saved')
  })

  it('状态计数、筛选、通过稿集合与跨筛选判断只包含可用且明确通过的成片', () => {
    const id = uid(60)
    const list = [
      candidate(1, id, { status: 'approved' }),
      candidate(2, id, { status: 'approved', available: false }),
      candidate(3, id, { status: 'needs_revision', note: '改价' }),
      candidate(4, id, { status: 'rejected' }),
      candidate(5, id, { status: 'unselected' }),
    ]
    expect(countStatuses(list)).toEqual({
      unselected: 1,
      approved: 2,
      needs_revision: 1,
      rejected: 1,
    })
    expect(filterCandidates(list, 'all')).toHaveLength(5)
    expect(filterCandidates(list, 'approved')).toHaveLength(2)
    expect(filterCandidates(list, 'needs_revision')[0].note).toBe('改价')
    expect(approvedCandidates(list).map((c) => c.index)).toEqual([1])
    expect(crossesFilter('needs_revision', 1)).toBe(true)
    expect(crossesFilter('rejected', 1)).toBe(true)
    expect(crossesFilter('approved', 1)).toBe(false)
    expect(crossesFilter('all', 1)).toBe(false)
    expect(crossesFilter('needs_revision', 0)).toBe(false)
    expect(statusLabels.unselected).toBe('未选稿')
  })

  it('草稿写入合并快速修改，临时失败保留并可重试，冲突不覆盖服务器且保留本地备份', async () => {
    vi.useFakeTimers()
    const phases: string[] = []
    const writer = new TemplateDraftWriter((phase) => phases.push(phase))
    const record = makeDraftRecord([product(1)])
    writer.adopt(record.id, 1, record.data)
    const save = vi
      .spyOn(templateApi, 'saveDraft')
      .mockImplementation(async (id, revision, draft) => ({
        id,
        revision: revision + 1,
        updated: 'now',
        data: draft,
      }))
    const edited = (price: string) => {
      const next = JSON.parse(JSON.stringify(record.data)) as TemplateDraft
      next.products[0].price = price
      return next
    }
    writer.queue(edited('1'))
    writer.queue(edited('0'))
    await act(async () => {
      await vi.advanceTimersByTimeAsync(400)
    })
    expect(save).toHaveBeenCalledTimes(1)
    expect(save.mock.calls[0][1]).toBe(1)
    expect(save.mock.calls[0][2].products[0].price).toBe('0')
    expect(writer.revision).toBe(2)
    // Temporary failure keeps pending and local backup; retry sends the same revision.
    save.mockRejectedValueOnce(new Error('离线'))
    writer.queue(edited('29'))
    await act(async () => {
      await vi.advanceTimersByTimeAsync(400)
    })
    expect(phases.at(-1)).toBe('failed')
    expect(writer.dirty).toBe(true)
    expect(localStorage.getItem('mira.templateDraft.' + record.id)).toContain('"29"')
    save.mockResolvedValueOnce({ id: record.id, revision: 3, updated: 'now', data: edited('29') })
    const retry = writer.flush()
    await act(async () => {
      await retry
    })
    expect(save).toHaveBeenCalledTimes(3)
    expect(save.mock.calls.at(-1)![1]).toBe(2)
    expect(writer.revision).toBe(3)
    // Revision conflict does not silently overwrite: pending stays and status is conflict.
    save.mockRejectedValueOnce(new StudioError('REVISION_CONFLICT', '另一窗口已更新'))
    writer.queue(edited('77'))
    await act(async () => {
      await vi.advanceTimersByTimeAsync(400)
    })
    expect(phases.at(-1)).toBe('conflict')
    expect(writer.dirty).toBe(true)
    expect(writer.isConflict).toBe(true)
    await expect(writer.flush()).rejects.toThrow('冲突')
    expect(localStorage.getItem('mira.templateDraft.' + record.id)).toContain('"77"')
    // Explicitly adopting latest server version clears conflict and pending.
    const latest = { id: record.id, revision: 9, updated: 'now', data: edited('15') }
    writer.adoptLatest(latest)
    expect(writer.isConflict).toBe(false)
    expect(writer.revision).toBe(9)
    expect(writer.dirty).toBe(false)
  })

  it('选稿写入串行合并快速连点，临时失败重试，冲突不覆盖且保留未保存修改', async () => {
    vi.useFakeTimers()
    const phases: string[] = []
    const saved: SelectionDetail[] = []
    const writer = new SelectionWriter(
      (p) => phases.push(p),
      (rec) => saved.push(rec),
    )
    const id = uid(60)
    writer.adopt(id, 1)
    const save = vi
      .spyOn(templateApi, 'saveDecisions')
      .mockImplementation(async (_id, revision, decisions) => {
        const base = makeSelection({ id, revision: revision + 1 })
        const map = new Map(decisions.map((d) => [d.candidate_id, d]))
        base.candidates = base.candidates.map((c) => {
          const d = map.get(c.id)
          return d ? { ...c, status: d.status, note: d.note } : c
        })
        base.counts = countStatuses(base.candidates)
        return base
      })
    writer.queue([{ candidate_id: uid(201), status: 'approved', note: '' }])
    writer.queue([{ candidate_id: uid(201), status: 'rejected', note: '不要' }])
    writer.queue([{ candidate_id: uid(202), status: 'approved', note: '' }])
    await act(async () => {
      await vi.advanceTimersByTimeAsync(220)
    })
    expect(save).toHaveBeenCalledTimes(1)
    expect(save.mock.calls[0][1]).toBe(1)
    const sent = save.mock.calls[0][2]
    expect(sent).toEqual([
      { candidate_id: uid(201), status: 'rejected', note: '不要' },
      { candidate_id: uid(202), status: 'approved', note: '' },
    ])
    expect(writer.revision).toBe(2)
    expect(saved.at(-1)?.revision).toBe(2)
    // Failure keeps pending; retry uses the same revision.
    save.mockRejectedValueOnce(new Error('离线'))
    writer.queue([{ candidate_id: uid(203), status: 'needs_revision', note: '改价' }])
    await act(async () => {
      await vi.advanceTimersByTimeAsync(220)
    })
    expect(phases.at(-1)).toBe('failed')
    expect(writer.dirty).toBe(true)
    const retry = writer.retry()
    await act(async () => {
      await retry
    })
    expect(save).toHaveBeenCalledTimes(3)
    expect(save.mock.calls.at(-1)![1]).toBe(2)
    expect(writer.revision).toBe(3)
    // Conflict stops writes and preserves pending decision for explicit reload.
    save.mockRejectedValueOnce(new StudioError('REVISION_CONFLICT', '另一窗口已更新'))
    writer.queue([{ candidate_id: uid(201), status: 'approved', note: '' }])
    await act(async () => {
      await vi.advanceTimersByTimeAsync(220)
    })
    expect(phases.at(-1)).toBe('conflict')
    expect(writer.isConflict).toBe(true)
    expect(writer.dirty).toBe(true)
    await expect(writer.retry()).rejects.toThrow('最新')
    writer.resetRevision(7)
    expect(writer.isConflict).toBe(false)
    expect(writer.dirty).toBe(false)
    expect(writer.revision).toBe(7)
  })
})

describe('从当前画板存为样板', () => {
  it('给出名称、预览、可复用参数和所含尺寸，保存携带真实画板快照与品牌快照', async () => {
    const preview = vi.spyOn(templateApi, 'previewTemplate').mockResolvedValue({
      image: 'iVBORw0KGgo=',
      width: 800,
      height: 800,
      preview_width: 780,
      preview_height: 780,
      cover_channel: '1:1',
    })
    const created = tDetail(tSummary({ name: '晨露样例' }))
    const create = vi.spyOn(templateApi, 'createTemplate').mockResolvedValue(created)
    const update = vi.spyOn(templateApi, 'updateTemplate')
    const onUse = vi.fn()
    const close = vi.fn()
    render(<SaveTemplateDialog s={fakeStudio()} close={close} onUse={onUse} />)
    await waitFor(() => expect(preview).toHaveBeenCalled(), { timeout: 1200 })
    const callBody = preview.mock.calls[0][0] as {
      snapshot: TemplateSnapshot
      source: { project_id: string; asset_id?: string; version_id?: string }
      cover_channel: string
    }
    expect(callBody.source).toEqual({ project_id: uid(7), version_id: uid(8) })
    expect(callBody.snapshot.channels).toEqual(['1:1'])
    expect(callBody.snapshot.boards['1:1'].x).toBe(0.5)
    expect(callBody.snapshot.boards['1:1'].zoom).toBe(1.04)
    expect(callBody.snapshot.boards['1:1'].items.map((i) => i.role)).toEqual([
      'title',
      'selling',
      'price',
    ])
    expect(screen.getByRole('img', { name: '样板预览' }).getAttribute('src')).toContain(
      'data:image/png;base64,',
    )
    expect(screen.getByText(/图片位置 50%/)).toBeTruthy()
    expect(screen.getByText(/可编辑文字层 3 个/)).toBeTruthy()
    expect(screen.getByText(/不会带走/)).toBeTruthy()
    // Select a second size and bring the existing brand kit as a snapshot.
    fireEvent.click(screen.getByLabelText(/3:4 小红书/))
    fireEvent.click(screen.getByLabelText(/带入当前本机品牌色和品牌文字/))
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 420))
    })
    const latestBody = preview.mock.calls.at(-1)![0] as {
      snapshot: TemplateSnapshot
      cover_channel: string
    }
    expect(latestBody.snapshot.channels).toEqual(['1:1', '3:4'])
    expect(latestBody.snapshot.brand?.brand_name).toBe('青屿')
    fireEvent.change(screen.getByLabelText('样板名称'), { target: { value: '  晨露样例  ' } })
    fireEvent.click(screen.getByRole('button', { name: /保存样板/ }))
    await waitFor(() => expect(create).toHaveBeenCalledTimes(1))
    const body = create.mock.calls[0][0] as {
      name: string
      include_brand: boolean
      cover_channel: string
      source: unknown
      snapshot: TemplateSnapshot
    }
    expect(body.name).toBe('晨露样例')
    expect(body.include_brand).toBe(true)
    expect(body.cover_channel).toBe('1:1')
    expect(body.snapshot.channels).toEqual(['1:1', '3:4'])
    expect(body.snapshot.brand?.primary_color).toBe('#336699')
    expect(update).not.toHaveBeenCalled()
    expect(await screen.findByText(/已存为样板「晨露样例」/)).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: '立即换商品' }))
    expect(onUse).toHaveBeenCalledWith(created)
    expect(close).not.toHaveBeenCalled()
  })

  it('从选稿成片存为新样板时使用选稿来源和当前成片快照，不修改旧样板', async () => {
    const preview = vi.spyOn(templateApi, 'previewTemplate').mockResolvedValue({
      image: 'iVBORw0KGgo=',
      width: 800,
      height: 800,
      preview_width: 780,
      preview_height: 780,
      cover_channel: '1:1',
    })
    const create = vi.spyOn(templateApi, 'createTemplate').mockResolvedValue(tDetail(tSummary({ id: uid(90), name: '满意成片样板' }), tSnap()))
    const update = vi.spyOn(templateApi, 'updateTemplate')
    const sel = makeSelection()
    const cand = candidate(1, sel.id, { product_name: '新满意商品', price: '0', selling_point: '新卖点' })
    render(
      <SaveTemplateDialog
        s={fakeStudio()}
        close={vi.fn()}
        selectionId={sel.id}
        candidate={cand}
      />,
    )
    await waitFor(() => expect(preview).toHaveBeenCalled())
    const body = preview.mock.calls[0][0] as {
      source: unknown
      snapshot: TemplateSnapshot
    }
    expect(body.source).toEqual({ selection_id: sel.id, candidate_id: cand.id })
    expect(body.snapshot.boards['1:1'].items.find((i) => i.role === 'title')!.sample_text).toBe('新满意商品')
    expect(body.snapshot.boards['1:1'].items.find((i) => i.role === 'price')!.sample_text).toBe('0')
    expect(screen.getByText(/旧样板保持不变/)).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: /保存样板/ }))
    await waitFor(() => expect(create).toHaveBeenCalled())
    const savedBody = create.mock.calls[0][0] as { source: unknown; name: string }
    expect(savedBody.source).toEqual({ selection_id: sel.id, candidate_id: cand.id })
    expect(savedBody.name).toContain('新满意商品')
    expect(update).not.toHaveBeenCalled()
  })

  it('预览文字超界时给出明确中文提示，空名称或未选尺寸不能保存', async () => {
    vi.spyOn(templateApi, 'previewTemplate').mockRejectedValue(
      new StudioError('TEXT_OVERFLOW', '「标题」文字超出文本框，请缩短文案、增大文本框或减小字号'),
    )
    const create = vi.spyOn(templateApi, 'createTemplate')
    render(<SaveTemplateDialog s={fakeStudio()} close={vi.fn()} />)
    expect((await screen.findByRole('alert', {}, { timeout: 1200 })).textContent).toContain('超出文本框')
    fireEvent.change(screen.getByLabelText('样板名称'), { target: { value: '   ' } })
    expect((screen.getByRole('button', { name: /保存样板/ }) as HTMLButtonElement).disabled).toBe(true)
    fireEvent.change(screen.getByLabelText('样板名称'), { target: { value: '有效名称' } })
    fireEvent.click(screen.getByLabelText(/1:1 主图/))
    expect((screen.getByRole('button', { name: /保存样板/ }) as HTMLButtonElement).disabled).toBe(true)
    expect(create).not.toHaveBeenCalled()
  })

  it('缺少项目或成片来源时说明原因并禁用保存', async () => {
    const studio = fakeStudio({ demo: true, id: '' })
    render(<SaveTemplateDialog s={studio} close={vi.fn()} />)
    expect(await screen.findByText(/当前画板没有可用的成片或素材/)).toBeTruthy()
    expect((screen.getByRole('button', { name: /保存样板/ }) as HTMLButtonElement).disabled).toBe(true)
  })
  it('保存样板请求在途时 Esc 不关闭对话框，完成后可正常关闭', async () => {
    const preview = vi.spyOn(templateApi, 'previewTemplate').mockResolvedValue({
      image: 'iVBORw0KGgo=',
      width: 800,
      height: 800,
      preview_width: 780,
      preview_height: 780,
      cover_channel: '1:1',
    })
    let finish!: (value: TemplateDetail) => void
    const create = vi.spyOn(templateApi, 'createTemplate').mockReturnValue(
      new Promise<TemplateDetail>((resolve) => {
        finish = resolve
      }),
    )
    const close = vi.fn()
    const onCreated = vi.fn()
    render(<SaveTemplateDialog s={fakeStudio()} close={close} onCreated={onCreated} />)
    await waitFor(() => expect(preview).toHaveBeenCalled())
    fireEvent.click(screen.getByRole('button', { name: /保存样板/ }))
    await waitFor(() => expect(create).toHaveBeenCalled())
    const dialog = screen.getByRole('dialog', { name: '存为样板' })
    expect((screen.getByRole('button', { name: /正在保存样板/ }) as HTMLButtonElement).disabled).toBe(true)
    fireEvent(dialog, new Event('cancel', { bubbles: true, cancelable: true }))
    expect(close).not.toHaveBeenCalled()
    expect(screen.getByRole('dialog', { name: '存为样板' })).toBeTruthy()
    finish(tDetail(tSummary({ name: '晨露样例' })))
    expect(await screen.findByText(/已存为样板「晨露样例」/)).toBeTruthy()
    expect(onCreated).toHaveBeenCalledTimes(1)
    fireEvent(dialog, new Event('cancel', { bubbles: true, cancelable: true }))
    expect(close).toHaveBeenCalledTimes(1)
    // 完成后点“完成”只关闭并保留 onCreated 的一次调用，不重复触发
    fireEvent.click(screen.getByRole('button', { name: '完成' }))
    expect(close).toHaveBeenCalledTimes(2)
    expect(onCreated).toHaveBeenCalledTimes(1)
  })
})

describe('店铺样板库与换商品工作区', () => {
  function previewFor(_draftId: string, draft: TemplateDraft) {
    const p = draft.products[0]
    const ch = draft.channels[0]
    return {
      image: 'iVBORw0KGgo=',
      width: channelDims(ch)[0],
      height: channelDims(ch)[1],
      preview_width: 600,
      preview_height: 600,
      revision: 1,
      channel: ch,
      product_id: p.id,
      text_items: 3,
      render_hash: 'r'.repeat(64),
    }
  }

  it('样板库显示真实缩略图、内置版式与我的样板，可搜索、切换归档、继续最近选稿与下载导出', async () => {
    const active = tSummary({ id: uid(1), name: '晨雾白底样板' })
    const archived = tSummary({
      id: uid(2),
      name: '归档样板',
      archived: true,
      revision: 4,
      cover_url: '/api/v1/studio-batch/templates/' + uid(2) + '/cover',
    })
    vi.spyOn(templateApi, 'templates').mockResolvedValue([...builtins(), active, archived])
    const selId = uid(60)
    const sel = makeSelection({
      id: selId,
      name: '活动主图选稿',
      candidates: [
        candidate(1, selId, { status: 'approved' }),
        candidate(2, selId, { status: 'needs_revision' }),
        candidate(3, selId, { status: 'rejected' }),
      ],
    })
    vi.spyOn(templateApi, 'selections').mockResolvedValue([
      {
        id: sel.id,
        revision: 3,
        updated: '2026-12-27',
        name: sel.name,
        source_kind: 'template_draft',
        source_id: uid(50),
        draft_id: uid(50),
        job_id: null,
        total: 3,
        removed_count: 0,
        counts: sel.counts,
      },
    ])
    const exportRow = makeExportRecord()
    vi.spyOn(templateApi, 'exports').mockResolvedValue([exportRow])
    const s = fakeStudio()
    render(<TemplatesWorkspace {...props(s, { view: 'templates' })} />)
    expect(await screen.findByText('内置版式 · 内置商品示例图')).toBeTruthy()
    expect(await screen.findByRole('img', { name: '留白标题 · 活动主图 样板封面' })).toBeTruthy()
    expect(await screen.findByRole('img', { name: '晨雾白底样板 样板封面' })).toBeTruthy()
    expect(screen.getByText('晨雾白底样板')).toBeTruthy()
    expect(screen.queryByText('归档样板')).toBeNull()
    // Search filters builtins and my templates.
    fireEvent.change(screen.getByLabelText('搜索我的样板'), { target: { value: '晨雾' } })
    expect(screen.queryByText('留白标题 · 活动主图')).toBeNull()
    expect(screen.getByText('晨雾白底样板')).toBeTruthy()
    fireEvent.change(screen.getByLabelText('搜索我的样板'), { target: { value: '' } })
    // Archived templates are shown only when explicitly requested.
    fireEvent.click(screen.getByRole('button', { name: /查看归档 \(1\)/ }))
    expect(await screen.findByText('归档样板')).toBeTruthy()
    expect(screen.queryByText('内置版式 · 内置商品示例图')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: '查看使用中的样板' }))
    expect(screen.queryByText('归档样板')).toBeNull()
    // Recent selection keeps counts and continues to selection workspace.
    expect(screen.getByText(/通过 1/)).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: '继续选稿' }))
    expect(s.showWork).toHaveBeenCalledWith({ view: 'selection', selectionId: sel.id })
    // Past export package can be re-downloaded from the library.
    fireEvent.click(screen.getByRole('button', { name: /下载/ }))
    await waitFor(() =>
      expect(getBlob).toHaveBeenCalledWith(
        '/api/v1/studio-batch/selection-exports/' + exportRow.id + '/file',
      ),
    )
    expect(download).toHaveBeenCalledWith(expect.any(Blob), exportRow.download_name)
    expect(screen.queryByLabelText('搜索素材库')).toBeNull()
  })

  it('我的样板可复制、改名、归档与恢复，操作带修订号且刷新列表', async () => {
    const active = tSummary({ id: uid(1), name: '原名样板', revision: 1 })
    vi.spyOn(templateApi, 'templates').mockResolvedValue([active])
    const copy = vi.spyOn(templateApi, 'copyTemplate').mockResolvedValue(
      tDetail(tSummary({ id: uid(3), name: '原名样板 · 副本', revision: 1 }), tSnap()),
    )
    const update = vi.spyOn(templateApi, 'updateTemplate').mockImplementation(async (id, body) => {
      const anyBody = body as { revision: number; name?: string; archived?: boolean }
      return tDetail(
        tSummary({
          ...active,
          id,
          name: anyBody.name ?? active.name,
          archived: anyBody.archived ?? false,
          revision: anyBody.revision + 1,
        }),
        tSnap(),
      )
    })
    render(<TemplatesWorkspace {...props(fakeStudio(), { view: 'templates' })} />)
    const card = (await screen.findByText('原名样板')).closest('article')!
    fireEvent.click(within(card).getByRole('button', { name: /复制/ }))
    await waitFor(() => expect(copy).toHaveBeenCalledWith(uid(1)))
    const card2 = (await screen.findByText('原名样板')).closest('article')!
    fireEvent.click(within(card2).getByRole('button', { name: /改名/ }))
    const input = await screen.findByLabelText('样板新名称')
    const renameCard = input.closest('article')!
    fireEvent.change(input, { target: { value: ' 新名字 ' } })
    fireEvent.click(within(renameCard).getByRole('button', { name: '保存' }))
    await waitFor(() =>
      expect(update).toHaveBeenCalledWith(uid(1), { revision: 1, name: '新名字' }),
    )
    const card3 = (await screen.findByText('原名样板')).closest('article')!
    fireEvent.click(within(card3).getByRole('button', { name: /归档/ }))
    await waitFor(() =>
      expect(update).toHaveBeenCalledWith(uid(1), { revision: 1, archived: true }),
    )
    // Restoring an archived template uses its current revision.
    vi.spyOn(templateApi, 'templates').mockResolvedValue([
      tSummary({ ...active, archived: true, revision: 5 }),
    ])
    fireEvent.click(screen.getByLabelText('刷新样板与选稿'))
    await waitFor(() => expect(screen.getByText('原名样板')).toBeTruthy())
    fireEvent.click(screen.getByRole('button', { name: /查看归档/ }))
    const archivedCard = (await screen.findByText('原名样板')).closest('article')!
    fireEvent.click(within(archivedCard).getByRole('button', { name: /恢复/ }))
    await waitFor(() =>
      expect(update).toHaveBeenCalledWith(uid(1), { revision: 5, archived: false }),
    )
  })

  it('点击换商品进入草稿并带入首页已选图片，缺失字段留空不沿用旧文案', async () => {
    const created = makeDraftRecord([product(1, { product_name: '', selling_point: '', price: '', sku_id: '' })])
    const createDraft = vi.spyOn(templateApi, 'createDraft').mockResolvedValue(created)
    vi.spyOn(templateApi, 'previewDraft').mockResolvedValue(previewFor(created.id, created.data))
    const saveDraft = vi.spyOn(templateApi, 'saveDraft').mockImplementation(async (id, revision, draft) => ({
      id,
      revision: revision + 1,
      updated: 'now',
      data: draft,
    }))
    const file = new File(['abc'], '首页选图.png', { type: 'image/png' })
    const s = fakeStudio()
    render(
      <TemplatesWorkspace
        {...props(s, {
          view: 'templates',
          templateId: 'builtin-editorial',
          seed: { files: [file], prompt: '', ratio: '1:1' },
        })}
      />,
    )
    await waitFor(() => expect(createDraft).toHaveBeenCalled())
    const body = createDraft.mock.calls[0][0] as {
      template_id: string
      channels: string[]
      products: { media_key: string; product_name: string; price: string; selling_point: string }[]
    }
    expect(body.template_id).toBe('builtin-editorial')
    expect(body.channels).toEqual(['1:1', '3:4'])
    expect(body.products).toHaveLength(1)
    expect(body.products[0].media_key).toMatch(/^[a-f0-9]{64}$/)
    expect(body.products[0].product_name).toBe('')
    expect(body.products[0].selling_point).toBe('')
    expect(body.products[0].price).toBe('')
    // Draft edits are saved with stable revision after the debounce.
    const nameInput = (await screen.findByLabelText('商品名称')) as HTMLInputElement
    expect(nameInput.value).toBe('')
    fireEvent.change(nameInput, { target: { value: '新款蓝瓶' } })
    fireEvent.change(screen.getByLabelText('卖点'), { target: { value: '清爽保湿' } })
    fireEvent.change(screen.getByLabelText('价格'), { target: { value: '0' } })
    await waitFor(() => expect(saveDraft).toHaveBeenCalled(), { timeout: 1600 })
    const saved = saveDraft.mock.calls.at(-1)![2]
    expect(saved.products[0]).toMatchObject({
      product_name: '新款蓝瓶',
      selling_point: '清爽保湿',
      price: '0',
    })
    expect(saved.products[0].boards['1:1'].items.find((i) => i.role === 'title')!.sample_text).toBe('')
    await waitFor(() => expect(templateApi.previewDraft).toHaveBeenCalled(), { timeout: 1000 })
    const pvBody = vi.mocked(templateApi.previewDraft).mock.calls.at(-1)![1] as {
      product: DraftProduct
      channel: string
    }
    expect(pvBody.product.price).toBe('0')
    expect(pvBody.product.product_name).toBe('新款蓝瓶')
  })

  it('草稿支持多选图片加入（每批最多 30 张）、替换当前商品图片和独立改价不影响其他商品', async () => {
    const record = makeDraftRecord([product(1), product(2)])
    vi.spyOn(templateApi, 'draft').mockResolvedValue(record)
    vi.spyOn(templateApi, 'previewDraft').mockResolvedValue(previewFor(record.id, record.data))
    const saveDraft = vi.spyOn(templateApi, 'saveDraft').mockImplementation(async (id, revision, draft) => ({
      id,
      revision: revision + 1,
      updated: 'now',
      data: draft,
    }))
    render(<TemplatesWorkspace {...props(fakeStudio(), { view: 'templates', draftId: record.id })} />)
    const price = (await screen.findByLabelText('价格')) as HTMLInputElement
    expect(price.value).toBe('10')
    // Replace the current (first) product's image; its fields/board stay, the second is untouched.
    const replaceFile = new File(['r'], '替换图片.png', { type: 'image/png' })
    fireEvent.change(screen.getByLabelText('替换当前商品图片'), { target: { files: [replaceFile] } })
    await waitFor(() => expect(saveDraft).toHaveBeenCalled(), { timeout: 1600 })
    const afterReplace = saveDraft.mock.calls.at(-1)![2]
    expect(afterReplace.products[0].media_name).toBe('替换图片.png')
    expect(afterReplace.products[0].product_name).toBe('商品1')
    expect(afterReplace.products[0].price).toBe('10')
    expect(afterReplace.products[1].media_key).toBe(hex('2'))
    // Change price to zero on product 1 only.
    fireEvent.change(screen.getByLabelText('价格'), { target: { value: '0' } })
    await waitFor(() => expect(saveDraft.mock.calls.at(-1)![2].products[0].price).toBe('0'), {
      timeout: 1600,
    })
    expect(saveDraft.mock.calls.at(-1)![2].products[1].price).toBe('20')
    // Add two new products from the multi-file input.
    const more = [
      new File(['a'], '甲.png', { type: 'image/png' }),
      new File(['b'], '乙.png', { type: 'image/png' }),
    ]
    fireEvent.change(screen.getByLabelText('导入新品图片'), { target: { files: more } })
    await waitFor(() => expect(saveDraft.mock.calls.at(-1)![2].products).toHaveLength(4), {
      timeout: 1600,
    })
    const added = saveDraft.mock.calls.at(-1)![2]
    expect(added.products.slice(2).map((p) => p.product_name)).toEqual(['', ''])
    expect(added.products.slice(2).map((p) => p.price)).toEqual(['', ''])
    expect(added.products.slice(2).map((p) => p.media_name)).toEqual(['甲.png', '乙.png'])
    expect(screen.getByText(/图片数/).textContent).toContain('4')
    expect(screen.getByText(/实际成片/).textContent).toContain('8')
    // Too many images are rejected with a Chinese error and no save.
    const calls = saveDraft.mock.calls.length
    const tooMany = await Promise.all(
      Array.from({ length: 27 }, (_, i) => Promise.resolve(new File(['x'], `多-${i}.png`, { type: 'image/png' }))),
    )
    fireEvent.change(screen.getByLabelText('导入新品图片'), { target: { files: tooMany } })
    expect(await screen.findByText(/每批最多 30 张新商品原图/)).toBeTruthy()
    expect(saveDraft.mock.calls.length).toBe(calls)
  })

  it('恢复样板构图和更换样板只影响当前商品，未污染其他商品与原样板', async () => {
    const record = makeDraftRecord([product(1), product(2)])
    vi.spyOn(templateApi, 'draft').mockResolvedValue(record)
    vi.spyOn(templateApi, 'previewDraft').mockResolvedValue(previewFor(record.id, record.data))
    const saveDraft = vi.spyOn(templateApi, 'saveDraft').mockImplementation(async (id, revision, draft) => ({
      id,
      revision: revision + 1,
      updated: 'now',
      data: draft,
    }))
    const updateTemplate = vi.spyOn(templateApi, 'updateTemplate')
    const newSnap = tSnap(['1:1', '3:4'])
    newSnap.boards['1:1'].zoom = 1.3
    newSnap.boards['1:1'].x = 0.42
    vi.spyOn(templateApi, 'template').mockResolvedValue(
      tDetail(
        tSummary({
          id: 'builtin-glacier',
          name: '冰蓝大促 · 多规格',
          builtin: true,
          editable: false,
          sizes: ['1:1', '3:4'],
          cover_url: '/api/v1/studio-batch/templates/builtin/builtin-glacier/cover',
        }),
        newSnap,
      ),
    )
    render(<TemplatesWorkspace {...props(fakeStudio(), { view: 'templates', draftId: record.id })} />)
    const zoom = (await screen.findByLabelText('缩放')) as HTMLInputElement
    fireEvent.change(zoom, { target: { value: '180' } })
    await waitFor(() => expect(saveDraft.mock.calls.at(-1)?.[2].products[0].boards['1:1'].zoom).toBe(1.8), { timeout: 1600 })
    const otherBoardBefore = JSON.stringify(saveDraft.mock.calls.at(-1)![2].products[1].boards['1:1'])
    expect(saveDraft.mock.calls.at(-1)![2].products[1].boards['1:1'].zoom).toBe(1.04)
    // Restore composition only for the current product after confirmation.
    fireEvent.click(screen.getByRole('button', { name: /恢复样板构图/ }))
    const confirm = screen.getByRole('alertdialog')
    fireEvent.click(within(confirm).getByRole('button', { name: '确认' }))
    await waitFor(() => expect(saveDraft.mock.calls.at(-1)![2].products[0].boards['1:1'].zoom).toBe(1.04), { timeout: 1600 })
    expect(JSON.stringify(saveDraft.mock.calls.at(-1)![2].products[1].boards['1:1'])).toBe(otherBoardBefore)
    // Reselect template only for the current product.
    const oldTemplateId = saveDraft.mock.calls.at(-1)![2].products[0].template_id
    fireEvent.change(screen.getByLabelText('更换当前商品样板'), {
      target: { value: 'builtin-glacier' },
    })
    const confirm2 = screen.getByRole('alertdialog')
    fireEvent.click(within(confirm2).getByRole('button', { name: '确认' }))
    await waitFor(
      () => expect(saveDraft.mock.calls.at(-1)?.[2].products[0].template_id).toBe('builtin-glacier'),
      { timeout: 1600 },
    )
    const last = saveDraft.mock.calls.at(-1)![2]
    expect(last.products[0].boards['1:1'].x).toBe(0.42)
    expect(last.products[1].template_id).toBe(oldTemplateId)
    expect(last.products[1].boards['1:1'].x).toBe(0.5)
    expect(last.templates['builtin-glacier'].snapshot.boards['1:1'].zoom).toBe(1.3)
    expect(updateTemplate).not.toHaveBeenCalled()
  })

  it('移除当前商品需确认且只删当前件；草稿冲突载入最新不覆盖服务器并保留本地备份', async () => {
    const record = makeDraftRecord([product(1), product(2)])
    vi.spyOn(templateApi, 'draft').mockResolvedValue(record)
    vi.spyOn(templateApi, 'previewDraft').mockResolvedValue(previewFor(record.id, record.data))
    const saveDraft = vi.spyOn(templateApi, 'saveDraft').mockImplementation(async (id, revision, draft) => ({
      id,
      revision: revision + 1,
      updated: 'now',
      data: draft,
    }))
    render(<TemplatesWorkspace {...props(fakeStudio(), { view: 'templates', draftId: record.id })} />)
    await screen.findByLabelText('商品名称')
    fireEvent.click(screen.getByRole('button', { name: /移除当前商品/ }))
    fireEvent.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: '确认' }))
    await waitFor(() => expect(saveDraft.mock.calls.at(-1)?.[2].products).toHaveLength(1), { timeout: 1600 })
    expect(saveDraft.mock.calls.at(-1)![2].products[0].sku_id).toBe('SKU-2')
    // Conflict blocks overwriting and keeps local backup; reload latest is explicit.
    saveDraft.mockRejectedValueOnce(new StudioError('REVISION_CONFLICT', '另一窗口已保存新草稿'))
    fireEvent.change(screen.getByLabelText('商品名称'), { target: { value: '本窗口修改' } })
    expect(await screen.findByText(/另一窗口已保存了更新的草稿/)).toBeTruthy()
    expect(screen.getByText('草稿冲突')).toBeTruthy()
    const backup = JSON.parse(localStorage.getItem('mira.templateDraft.' + record.id)!) as {
      draft: TemplateDraft
    }
    expect(backup.draft.products[0].product_name).toBe('本窗口修改')
    const latest = makeDraftRecord([product(2, { product_name: '服务器最新' })])
    latest.revision = 7
    vi.spyOn(templateApi, 'draft').mockResolvedValue({ ...latest, id: record.id })
    const calls = saveDraft.mock.calls.length
    fireEvent.click(screen.getByRole('button', { name: '载入最新草稿' }))
    const confirmReloadDialog = await screen.findByRole('alertdialog', {
      name: '载入最新草稿会丢弃本地修改',
    })
    expect(within(confirmReloadDialog).getByText(/商品名称/)).toBeTruthy()
    expect(within(confirmReloadDialog).queryByRole('button', { name: /保存并继续/ })).toBeNull()
    fireEvent.click(within(confirmReloadDialog).getByRole('button', { name: '放弃本地修改并载入' }))
    await waitFor(() =>
      expect((screen.getByLabelText('商品名称') as HTMLInputElement).value).toBe('服务器最新'),
    )
    expect(await screen.findByText(/已载入最新草稿/)).toBeTruthy()
    expect(saveDraft.mock.calls.length).toBe(calls)
  })

  it('重开草稿时恢复未保存的本地备份并自动重存，保留零值', async () => {
    const record = makeDraftRecord([product(1)])
    vi.spyOn(templateApi, 'draft').mockResolvedValue(record)
    vi.spyOn(templateApi, 'previewDraft').mockResolvedValue(previewFor(record.id, record.data))
    const saveDraft = vi.spyOn(templateApi, 'saveDraft').mockImplementation(async (id, revision, draft) => ({
      id,
      revision: revision + 1,
      updated: 'now',
      data: draft,
    }))
    const restored = JSON.parse(JSON.stringify(record.data)) as TemplateDraft
    restored.products[0].price = '0'
    restored.products[0].product_name = '本地恢复草稿'
    localStorage.setItem(
      `mira.templateDraft.${record.id}`,
      JSON.stringify({ base: 1, draft: restored }),
    )
    render(<TemplatesWorkspace {...props(fakeStudio(), { view: 'templates', draftId: record.id })} />)
    expect(await screen.findByText(/已恢复上次未保存的本地草稿修改/)).toBeTruthy()
    expect((screen.getByLabelText('商品名称') as HTMLInputElement).value).toBe('本地恢复草稿')
    expect((screen.getByLabelText('价格') as HTMLInputElement).value).toBe('0')
    await waitFor(
      () => {
        const last = saveDraft.mock.calls.at(-1)
        expect(last).toBeTruthy()
        expect(last![2].products[0].price).toBe('0')
        expect(last![2].products[0].product_name).toBe('本地恢复草稿')
      },
      { timeout: 1600 },
    )
    expect(saveDraft.mock.calls.at(-1)![1]).toBe(1)
  })

  it('空草稿不能进入批量选稿', async () => {
    const empty = makeDraftRecord([])
    vi.spyOn(templateApi, 'draft').mockResolvedValue(empty)
    render(<TemplatesWorkspace {...props(fakeStudio(), { view: 'templates', draftId: empty.id })} />)
    expect(
      (await screen.findByRole('button', { name: /进入批量选稿/ }) as HTMLButtonElement).disabled,
    ).toBe(true)
  })

  it('从草稿进入批量选稿前先保存草稿并打开同一选稿批次', async () => {
    const record = makeDraftRecord([product(1)])
    vi.spyOn(templateApi, 'draft').mockResolvedValue(record)
    vi.spyOn(templateApi, 'previewDraft').mockResolvedValue(previewFor(record.id, record.data))
    const saveDraft = vi.spyOn(templateApi, 'saveDraft').mockImplementation(async (id, revision, draft) => ({
      id,
      revision: revision + 1,
      updated: 'now',
      data: draft,
    }))
    const sel = makeSelection({ source_kind: 'template_draft', draft_id: record.id, job_id: null, candidates: [candidate(1, uid(60))] })
    const selectionFromDraft = vi.spyOn(templateApi, 'selectionFromDraft').mockResolvedValue(sel)
    const s2 = fakeStudio()
    render(<TemplatesWorkspace {...props(s2, { view: 'templates', draftId: record.id })} />)
    await screen.findByLabelText('价格')
    fireEvent.change(screen.getByLabelText('价格'), { target: { value: '0' } })
    fireEvent.click(screen.getByRole('button', { name: /进入批量选稿/ }))
    await waitFor(() => expect(saveDraft).toHaveBeenCalled())
    await waitFor(() =>
      expect(s2.showWork).toHaveBeenCalledWith({ view: 'selection', selectionId: sel.id }),
    )
    expect(selectionFromDraft).toHaveBeenCalledWith(record.id)
  })

  it('从项目素材库追加商品与替换当前图片，按项目+素材编号取图且不收路径', async () => {
    const record = makeDraftRecord([product(1)])
    vi.spyOn(templateApi, 'draft').mockResolvedValue(record)
    vi.spyOn(templateApi, 'previewDraft').mockResolvedValue(previewFor(record.id, record.data))
    const saveDraft = vi.spyOn(templateApi, 'saveDraft').mockImplementation(async (id, revision, draft) => ({
      id,
      revision: revision + 1,
      updated: 'now',
      data: draft,
    }))
    const libItem = {
      project_id: uid(77),
      project_name: '另一个项目',
      source_type: 'asset' as const,
      source_id: uid(78),
      kind: 'asset',
      name: '别项目原图.png',
      title: '别项目原图.png',
      subtitle: '另一个项目 · 12-27 10:00',
      version_code: '',
      width: 400,
      height: 400,
      created_at: '2026-12-27',
      preview_url: '/api/v1/projects/' + uid(77) + '/assets/' + uid(78) + '/file',
      thumbnail_url: '/api/v1/studio-batch/templates/library/thumbnail/asset/' + uid(77) + '/' + uid(78),
    }
    vi.spyOn(templateApi, 'library').mockResolvedValue({ items: [libItem], total: 1 })
    const importLibrary = vi.spyOn(templateApi, 'importLibrary').mockResolvedValue({
      key: hex('9'),
      name: '别项目成片.png',
      width: 400,
      height: 400,
      size: 1200,
      mime: 'image/png',
      project_id: uid(77),
      project_name: '另一个项目',
      source_type: 'version',
      source_id: uid(79),
    })
    render(<TemplatesWorkspace {...props(fakeStudio(), { view: 'templates', draftId: record.id })} />)
    await screen.findByLabelText('价格')
    fireEvent.click(screen.getByRole('button', { name: '素材库' }))
    const overlay = await screen.findByRole('dialog', { name: /从项目素材库添加新品图片/ })
    expect(await within(overlay).findByText('别项目原图.png')).toBeTruthy()
    fireEvent.change(within(overlay).getByLabelText('搜索素材库'), { target: { value: '别项目' } })
    fireEvent.click(within(overlay).getByLabelText(/选择 另一个项目 别项目原图\.png/))
    fireEvent.click(within(overlay).getByRole('button', { name: /加入当前草稿/ }))
    await waitFor(() => expect(importLibrary).toHaveBeenCalled())
    expect(importLibrary.mock.calls[0][0]).toEqual({
      project_id: uid(77),
      source_type: 'asset',
      source_id: uid(78),
    })
    expect(Object.keys(importLibrary.mock.calls[0][0])).not.toContain('path')
    await waitFor(() => expect(saveDraft.mock.calls.at(-1)?.[2].products).toHaveLength(2), { timeout: 1600 })
    const added = saveDraft.mock.calls.at(-1)![2].products[1]
    expect(added.media_key).toBe(hex('9'))
    expect(added.sku_id).toBe('')
    expect(added.price).toBe('')
    expect(added.origin?.project_id).toBe(uid(77))
    // Select the first product, then replace its image from the library; its own fields stay.
    fireEvent.click(screen.getByRole('button', { name: /选择商品 1/ }))
    const replaceBtn = screen.getByRole('button', { name: /从素材库替换图片/ })
    fireEvent.click(replaceBtn)
    const overlay2 = await screen.findByRole('dialog', { name: /从项目素材库替换当前商品图片/ })
    fireEvent.click(within(overlay2).getByLabelText(/选择 另一个项目 别项目原图\.png/))
    fireEvent.click(within(overlay2).getByRole('button', { name: /替换当前商品图片/ }))
    await waitFor(() => expect(saveDraft.mock.calls.at(-1)?.[2].products[0].media_key).toBe(hex('9')), { timeout: 1600 })
    expect(saveDraft.mock.calls.at(-1)![2].products[0].product_name).toBe('商品1')
    expect(saveDraft.mock.calls.at(-1)![2].products[0].price).toBe('10')
  })

  it('跨项目选图入口可将所选素材复制进当前项目，或用所选图片和样板新建换商品草稿', async () => {
    const libItem = {
      project_id: uid(77),
      project_name: '项目二',
      source_type: 'version' as const,
      source_id: uid(79),
      kind: 'repair',
      name: '成片.png',
      title: '原图修复 · V01',
      subtitle: '项目二 · 12-27 10:00',
      version_code: 'V01',
      width: 500,
      height: 500,
      created_at: '2026-12-27',
      preview_url: '/api/v1/projects/' + uid(77) + '/versions/' + uid(79) + '/file',
      thumbnail_url: '/api/v1/studio-batch/templates/library/thumbnail/version/' + uid(77) + '/' + uid(79),
    }
    vi.spyOn(templateApi, 'library').mockResolvedValue({ items: [libItem], total: 1 })
    const upload = vi.spyOn(api, 'upload').mockResolvedValue({ id: uid(88) } as never)
    const s = fakeStudio()
    const view = render(<TemplatesWorkspace {...props(s, { view: 'templates', cross: true })} />)
    const overlay = await screen.findByRole('dialog', { name: '跨项目选图' })
    expect(await within(overlay).findByText('原图修复 · V01')).toBeTruthy()
    fireEvent.click(within(overlay).getByLabelText(/选择 项目二 原图修复 · V01/))
    // Selecting the template option lists all active templates and is read from snapshot.
    const picker = within(overlay).getByLabelText('选择用于这批图片的样板') as HTMLSelectElement
    expect(Array.from(picker.options).map((o) => o.value)).toContain('builtin-editorial')
    fireEvent.click(within(overlay).getByRole('button', { name: '导入到当前项目素材' }))
    await waitFor(() => expect(upload).toHaveBeenCalled())
    expect(upload.mock.calls[0][0]).toBe(uid(7))
    expect(upload.mock.calls[0][1]).toBeInstanceOf(File)
    await waitFor(() => expect(screen.queryByRole('dialog', { name: '跨项目选图' })).toBeNull())
    view.unmount()
    // Cross-project template draft path imports by IDs and creates a draft without touching source.
    const created = makeDraftRecord([product(1, { media_name: '成片.png' })])
    const createDraft = vi.spyOn(templateApi, 'createDraft').mockResolvedValue(created)
    vi.spyOn(templateApi, 'previewDraft').mockResolvedValue(previewFor(created.id, created.data))
    vi.spyOn(templateApi, 'importLibrary').mockResolvedValue({
      key: hex('5'),
      name: '成片.png',
      width: 500,
      height: 500,
      size: 900,
      mime: 'image/png',
      project_id: uid(77),
      project_name: '项目二',
      source_type: 'version',
      source_id: uid(79),
    })
    const s2 = fakeStudio()
    render(<TemplatesWorkspace {...props(s2, { view: 'templates', cross: true })} />)
    const overlay2 = await screen.findByRole('dialog', { name: '跨项目选图' })
    await within(overlay2).findByText('原图修复 · V01')
    await waitFor(() =>
      expect((within(overlay2).getByLabelText('选择用于这批图片的样板') as HTMLSelectElement).value).not.toBe(''),
    )
    fireEvent.change(within(overlay2).getByLabelText('选择用于这批图片的样板'), {
      target: { value: 'builtin-editorial' },
    })
    fireEvent.click(within(overlay2).getByLabelText(/选择 项目二 原图修复 · V01/))
    fireEvent.click(within(overlay2).getByRole('button', { name: '用所选图片换商品' }))
    await waitFor(() => expect(createDraft).toHaveBeenCalled())
    const body = createDraft.mock.calls[0][0] as {
      template_id: string
      products: { media_key: string; product_name: string }[]
    }
    expect(body.template_id).toBe('builtin-editorial')
    expect(body.products[0].media_key).toBe(hex('5'))
    expect(body.products[0].product_name).toBe('')
  })
})

describe('批量选稿工作区', () => {
  function mockDecisions(sel: SelectionDetail) {
    return vi.spyOn(templateApi, 'saveDecisions').mockImplementation(async (_id, revision, decisions) => {
      const map = new Map(decisions.map((d) => [d.candidate_id, d]))
      const candidates = sel.candidates.map((c) => {
        const d = map.get(c.id)
        return d ? { ...c, status: d.status, note: d.note } : c
      })
      return { ...sel, revision: revision + 1, candidates, counts: countStatuses(candidates) }
    })
  }
  function setup(over: Partial<SelectionDetail> = {}, win?: DeskProps['win']) {
    vi.spyOn(templateApi, 'editPreview').mockResolvedValue({
      image: 'iVBORw0KGgo=',
      width: 800,
      height: 800,
      preview_width: 600,
      preview_height: 600,
      channel: '1:1',
      candidate_id: uid(201),
      text_items: 3,
      render_hash: 'previewhash',
    })
    const sel = makeSelection(over)
    const sync = vi.spyOn(templateApi, 'syncSelection').mockResolvedValue(sel)
    const get = vi.spyOn(templateApi, 'selection').mockResolvedValue(sel)
    const fromJob = vi.spyOn(templateApi, 'selectionFromJob').mockResolvedValue(sel)
    const save = mockDecisions(sel)
    vi.spyOn(templateApi, 'exports').mockResolvedValue([])
    const s = fakeStudio()
    render(
      <SelectionWorkspace
        {...props(s, win ?? { view: 'selection', selectionId: sel.id })}
      />,
    )
    return { sel, sync, get, fromJob, save, s }
  }

  it('从原批次打开选稿，保留 SKU、镜头、规格，展示计数、筛选与大图，恢复已保存决定', async () => {
    const id = uid(60)
    const candidates = [
      candidate(1, id, { status: 'approved', sku_id: 'SKU-1', shot: '主图' }),
      candidate(2, id, { status: 'needs_revision', note: '把价格改成 0', sku_id: 'SKU-2', shot: '场景图' }),
      candidate(3, id, { status: 'rejected', sku_id: 'SKU-3', shot: '细节图' }),
    ]
    const sel = makeSelection({ id, candidates })
    vi.spyOn(templateApi, 'selectionFromJob').mockResolvedValue(sel)
    vi.spyOn(templateApi, 'exports').mockResolvedValue([])
    const s = fakeStudio()
    render(<SelectionWorkspace {...props(s, { view: 'selection', jobId: uid(70) })} />)
    expect(await screen.findByRole('heading', { name: '活动主图 · 选稿' })).toBeTruthy()
    expect(templateApi.selectionFromJob).toHaveBeenCalledWith(uid(70))
    expect(screen.getByRole('button', { name: '全部 3' })).toBeTruthy()
    expect(screen.getByRole('button', { name: '未选稿 0' })).toBeTruthy()
    expect(screen.getByRole('button', { name: '通过 1' })).toBeTruthy()
    expect(screen.getByRole('button', { name: '待修改 1' })).toBeTruthy()
    expect(screen.getByRole('button', { name: '淘汰 1' })).toBeTruthy()
    // Default current candidate is the first visible; its metadata and saved note are shown.
    expect(screen.getByRole('button', { name: /查看第 1 张/ })).toBeTruthy()
    expect(screen.getByRole('button', { name: /查看第 2 张/ })).toBeTruthy()
    expect(screen.getAllByText(/活动商品2/).length).toBeGreaterThan(0)
    // Filtering to needs_revision shows only that candidate and its note.
    fireEvent.click(screen.getByRole('button', { name: '待修改 1' }))
    expect(screen.queryByRole('button', { name: /查看第 1 张/ })).toBeNull()
    expect(screen.getByRole('button', { name: /查看第 2 张/ })).toBeTruthy()
    expect((screen.getByLabelText('改稿意见') as HTMLTextAreaElement).value).toBe('把价格改成 0')
    expect(screen.getByText('待修改后怎么改、怎样回到选稿')).toBeTruthy()
    // The original batch can be returned to.
    fireEvent.click(screen.getByRole('button', { name: '返回原批次' }))
    expect(s.showWork).toHaveBeenCalledWith(undefined)
    expect(s.setPage).toHaveBeenCalledWith('batch')
  })

  it('快捷键 1/2/3 与左右翻阅立即反馈并持久化，输入框和放大检查时不误触', async () => {
    const { sel, save } = setup()
    await screen.findByRole('heading', { name: '活动主图 · 选稿' })
    expect(screen.getByRole('button', { name: '通过 0' })).toBeTruthy()
    fireEvent.keyDown(window, { key: '1' })
    expect(screen.getByRole('button', { name: '通过 1' })).toBeTruthy()
    await waitFor(() => expect(save).toHaveBeenCalledTimes(1), { timeout: 1000 })
    expect(save.mock.calls[0][1]).toBe(1)
    expect(save.mock.calls[0][2]).toEqual([
      { candidate_id: sel.candidates[0].id, status: 'approved', note: '' },
    ])
    // Right arrow moves to candidate 2, left returns, without saving.
    fireEvent.keyDown(window, { key: 'ArrowRight' })
    expect(screen.getAllByText(/2\. 活动商品2/).length).toBeGreaterThan(0)
    fireEvent.keyDown(window, { key: 'ArrowLeft' })
    expect(within(screen.getByLabelText('选稿与编辑')).getByText('活动商品1')).toBeTruthy()
    expect(save).toHaveBeenCalledTimes(1)
    // Typing in the note textarea must not trigger status shortcuts.
    const note = screen.getByLabelText('改稿意见')
    note.focus()
    fireEvent.keyDown(note, { key: '3' })
    expect(screen.getByRole('button', { name: '通过 1' })).toBeTruthy()
    expect(screen.getByRole('button', { name: '淘汰 0' })).toBeTruthy()
    // HTML/DOM popup (lightbox) blocks shortcuts; Escape closes it first.
    fireEvent.click(screen.getByRole('button', { name: '放大检查' }))
    expect(screen.getByRole('dialog', { name: '大图检查' })).toBeTruthy()
    fireEvent.keyDown(window, { key: '3' })
    expect(screen.getByRole('button', { name: '淘汰 0' })).toBeTruthy()
    fireEvent.keyDown(window, { key: 'Escape' })
    expect(screen.queryByRole('dialog', { name: '大图检查' })).toBeNull()
    // Zoom controls and mobile panel tabs.
    fireEvent.click(screen.getByRole('button', { name: '放大' }))
    expect(screen.getByText('125%')).toBeTruthy()
    fireEvent.click(screen.getByRole('tab', { name: '成片列表' }))
    expect(screen.getByRole('tab', { name: '成片列表' }).getAttribute('aria-selected')).toBe('true')
  })

  it('支持多选一起标记、待修改记录意见并保留未保存修改的重试入口', async () => {
    const { sel, save } = setup()
    await screen.findByRole('heading', { name: '活动主图 · 选稿' })
    fireEvent.click(screen.getByLabelText('多选第 1 张'))
    fireEvent.click(screen.getByLabelText('多选第 2 张'))
    expect(screen.getByText(/已选 2 张成片/)).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: '待修改' }))
    await waitFor(() => expect(save).toHaveBeenCalledTimes(1), { timeout: 1000 })
    expect(save.mock.calls[0][2]).toHaveLength(2)
    expect(save.mock.calls[0][2].every((d: { status: string }) => d.status === 'needs_revision')).toBe(true)
    expect(screen.getByRole('button', { name: '待修改 2' })).toBeTruthy()
    // Temporary failure keeps local state and exposes a retry that resends the same revision.
    save.mockRejectedValueOnce(new Error('本机服务暂时无法连接'))
    const note = screen.getByLabelText('改稿意见')
    fireEvent.change(note, { target: { value: '第二件改成 ¥0' } })
    await waitFor(() => expect(screen.getByText(/本窗口修改仍保留/)).toBeTruthy(), {
      timeout: 1200,
    })
    expect((screen.getByLabelText('改稿意见') as HTMLTextAreaElement).value).toBe('第二件改成 ¥0')
    const revision = save.mock.calls.at(-1)![1]
    fireEvent.click(screen.getByRole('button', { name: '重试保存' }))
    await waitFor(() => expect(save.mock.calls.length).toBeGreaterThanOrEqual(3), { timeout: 1000 })
    expect(save.mock.calls.at(-1)![1]).toBe(revision)
    await waitFor(() => expect(screen.queryByText(/本窗口修改仍保留/)).toBeNull())
    expect(sel.id).toBeTruthy()
  })

  it('多窗口并发冲突不覆盖服务器结论，显式载入最新选稿', async () => {
    const { sel, save, get } = setup()
    await screen.findByRole('heading', { name: '活动主图 · 选稿' })
    save.mockRejectedValueOnce(new StudioError('REVISION_CONFLICT', '选稿结论已在另一窗口更新'))
    fireEvent.click(screen.getByRole('button', { name: '通过' }))
    expect(await screen.findByText(/另一窗口已更新选稿结论/)).toBeTruthy()
    expect(screen.getByRole('button', { name: '通过 1' })).toBeTruthy()
    const latest = makeSelection({
      id: sel.id,
      revision: 8,
      candidates: sel.candidates.map((c, i) => ({ ...c, status: i === 1 ? 'approved' : 'unselected' })),
    })
    latest.counts = countStatuses(latest.candidates)
    get.mockResolvedValue(latest)
    fireEvent.click(screen.getByRole('button', { name: '载入最新选稿' }))
    const confirmDialog = await screen.findByRole('alertdialog', {
      name: '载入最新会丢弃本地修改',
    })
    expect(within(confirmDialog).getByText(/尚未保存成功的选稿判定\/意见/)).toBeTruthy()
    fireEvent.click(within(confirmDialog).getByRole('button', { name: '放弃本地修改并载入' }))
    await waitFor(() => expect(get).toHaveBeenCalledWith(sel.id))
    await waitFor(() => expect(screen.getByRole('button', { name: '通过 1' })).toBeTruthy())
    expect(screen.queryByText(/另一窗口已更新选稿结论/)).toBeNull()
    expect(screen.getAllByText(/活动商品2/).length).toBeGreaterThan(0)
    // No further overwrite was attempted after conflict.
    expect(save).toHaveBeenCalledTimes(1)
  })

  it('编辑已通过成片：只提交改动字段，相关成片退回未选稿，保存后需重新核对', async () => {
    const id = uid(60)
    const candidates = [
      candidate(1, id, { status: 'approved', product_name: '活动商品1', price: '10' }),
      candidate(2, id, { status: 'approved', product_name: '活动商品1', price: '10', channel_key: '3:4' }),
      candidate(3, id, { status: 'approved', product_name: '另一商品', price: '30' }),
    ]
    const sel = makeSelection({ id, candidates })
    const { save } = setup({ id, candidates })
    const editMock = vi.spyOn(templateApi, 'editSelection').mockImplementation(async (_id, body) => {
      const anyBody = body as {
        revision: number
        candidate_id: string
        fields?: Partial<Pick<SelectionCandidate, 'price'>>
      }
      const updated = sel.candidates.map((c) => {
        if (c.id === anyBody.candidate_id || c.product_name === '活动商品1') {
          if (anyBody.candidate_id === c.id || anyBody.fields) {
            return {
              ...c,
              ...(anyBody.fields ?? {}),
              status: 'unselected' as const,
              update_note: '成片已更新，请重新核对',
            }
          }
        }
        return c
      })
      return {
        ...sel,
        revision: anyBody.revision + 1,
        candidates: updated,
        counts: countStatuses(updated),
      }
    })
    await screen.findByRole('heading', { name: '活动主图 · 选稿' })
    fireEvent.click(screen.getByRole('tab', { name: '编辑' }))
    fireEvent.change(screen.getByLabelText('编辑价格'), { target: { value: '0' } })
    fireEvent.click(screen.getByRole('button', { name: /保存修改并回到选稿/ }))
    await waitFor(() => expect(editMock).toHaveBeenCalled())
    const body = editMock.mock.calls[0][1] as {
      revision: number
      candidate_id: string
      fields: Record<string, string>
      board?: unknown
    }
    expect(body.revision).toBe(1)
    expect(body.candidate_id).toBe(sel.candidates[0].id)
    expect(body.fields).toEqual({ price: '0' })
    expect(body.board).toBeUndefined()
    expect(await screen.findByText(/已保存修改/)).toBeTruthy()
    expect(screen.getByRole('button', { name: '通过 1' })).toBeTruthy()
    expect(screen.getByRole('button', { name: '未选稿 2' })).toBeTruthy()
    expect(screen.getByText(/成片已更新，请重新核对/)).toBeTruthy()
    // After the edit, the next decision uses the new revision from the edit response.
    fireEvent.click(screen.getByRole('button', { name: '通过' }))
    await waitFor(() => expect(save).toHaveBeenCalled(), { timeout: 1000 })
    expect(save.mock.calls.at(-1)![1]).toBe(2)
  })

  it('仅改构图只提交当前规格画板；替换图片提交图片标识；没有修改时不发请求', async () => {
    const id = uid(60)
    const candidates = [candidate(1, id, { status: 'approved' })]
    const sel = makeSelection({ id, candidates })
    setup({ id, candidates })
    const editMock = vi.spyOn(templateApi, 'editSelection').mockImplementation(async (_id, body) => {
      const anyBody = body as { revision: number; candidate_id: string; board?: TemplateBoard; media_key?: string }
      const updated = sel.candidates.map((c) =>
        c.id === anyBody.candidate_id
          ? {
              ...c,
              ...(anyBody.board ? { board: anyBody.board } : {}),
              ...(anyBody.media_key ? { media_key: anyBody.media_key } : {}),
              status: 'unselected' as const,
              update_note: '成片已更新，请重新核对',
            }
          : c,
      )
      return { ...sel, revision: anyBody.revision + 1, candidates: updated, counts: countStatuses(updated) }
    })
    await screen.findByRole('heading', { name: '活动主图 · 选稿' })
    fireEvent.click(screen.getByRole('tab', { name: '编辑' }))
    // No changes -> no request.
    fireEvent.click(screen.getByRole('button', { name: /保存修改并回到选稿/ }))
    expect(await screen.findByText('没有需要保存的修改')).toBeTruthy()
    expect(editMock).not.toHaveBeenCalled()
    // Board-only change sends board but not fields.
    fireEvent.change(screen.getByLabelText('编辑缩放'), { target: { value: '150' } })
    fireEvent.click(screen.getByRole('button', { name: /保存修改并回到选稿/ }))
    await waitFor(() => expect(editMock).toHaveBeenCalled())
    const body = editMock.mock.calls[0][1] as {
      fields?: unknown
      board?: TemplateBoard
      media_key?: string
    }
    expect(body.fields).toBeUndefined()
    expect(body.board?.zoom).toBe(1.5)
    expect(body.media_key).toBeUndefined()
    // Replace image: stage returns a media key, save sends key + name alongside current fields if untouched.
    fireEvent.click(screen.getByRole('tab', { name: '编辑' }))
    const file = new File(['img'], '替换新品.png', { type: 'image/png' })
    fireEvent.change(screen.getByLabelText('替换选稿成片图片'), { target: { files: [file] } })
    expect(await screen.findByText(/将替换为：替换新品\.png/)).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: /保存修改并回到选稿/ }))
    await waitFor(() => expect(editMock).toHaveBeenCalledTimes(2))
    const body2 = editMock.mock.calls[1][1] as {
      fields?: unknown
      board?: unknown
      media_key?: string
      media_name?: string
    }
    expect(body2.fields).toBeUndefined()
    expect(body2.board).toBeUndefined()
    expect(body2.media_key).toMatch(/^[a-f0-9]{64}$/)
    expect(body2.media_name).toBe('替换新品.png')
    expect(vi.mocked(stage)).toHaveBeenCalled()
  })

  it('编辑失败保留表单并显示超界提示，不丢失输入', async () => {
    const id = uid(60)
    const candidates = [candidate(1, id, { status: 'approved' })]
    setup({ id, candidates })
    const editMock = vi
      .spyOn(templateApi, 'editSelection')
      .mockRejectedValue(new StudioError('TEXT_OVERFLOW', '「标题」文字超出文本框，请缩短文案、增大文本框或减小字号'))
    await screen.findByRole('heading', { name: '活动主图 · 选稿' })
    fireEvent.click(screen.getByRole('tab', { name: '编辑' }))
    fireEvent.change(screen.getByLabelText('编辑商品名称'), { target: { value: '很长的新名称' } })
    fireEvent.click(screen.getByRole('button', { name: /保存修改并回到选稿/ }))
    await waitFor(() => expect(editMock).toHaveBeenCalled())
    expect(await screen.findByRole('alert')).toBeTruthy()
    expect(screen.getByText(/超出文本框/)).toBeTruthy()
    expect((screen.getByLabelText('编辑商品名称') as HTMLInputElement).value).toBe('很长的新名称')
    expect(screen.getByRole('tab', { name: '编辑' }).getAttribute('aria-selected')).toBe('true')
  })

  it('零通过时导出按钮禁用且不调用导出检查', async () => {
    const id = uid(60)
    setup({ id, candidates: [candidate(1, id)] })
    const check = vi.spyOn(templateApi, 'exportCheck')
    await screen.findByRole('heading', { name: '活动主图 · 选稿' })
    const button = screen.getByRole('button', { name: '导出通过稿' }) as HTMLButtonElement
    expect(button.disabled).toBe(true)
    fireEvent.click(button)
    expect(check).not.toHaveBeenCalled()
  })

  it('导出清单、跨筛选提示、文案检查、二次确认、成功下载与失败同编号重试', async () => {
    const id = uid(60)
    const approvedOne = candidate(1, id, { status: 'approved' })
    const sel = makeSelection({ id, candidates: [approvedOne, candidate(2, id, { status: 'needs_revision' })] })
    const save = mockDecisions(sel)
    vi.spyOn(templateApi, 'syncSelection').mockResolvedValue(sel)
    vi.spyOn(templateApi, 'selection').mockResolvedValue(sel)
    vi.spyOn(templateApi, 'exports').mockResolvedValue([])
    const checkMock = vi.spyOn(templateApi, 'exportCheck').mockResolvedValue(
      makeExportCheck({
        selection_id: id,
        revision: 1,
        filter: 'needs_revision',
        crosses_filter: true,
        approved_count: 1,
        file_count: 1,
        items: [
          {
            candidate_id: approvedOne.id,
            index: 1,
            sku_id: approvedOne.sku_id,
            product_name: approvedOne.product_name,
            shot: approvedOne.shot,
            channel_key: '1:1',
            width: 800,
            height: 800,
            filename: '01-SKU-1-活动主图样板-1x1-800x800.png',
            sha256: 'x'.repeat(64),
          },
        ],
      }),
    )
    const record = makeExportRecord({ selection_id: id })
    const exportMock = vi.spyOn(templateApi, 'exportSelection')
    const s2 = fakeStudio()
    render(<SelectionWorkspace {...props(s2, { view: 'selection', selectionId: id })} />)
    await screen.findByRole('heading', { name: '活动主图 · 选稿' })
    // Filter by needs_revision so the approved item is outside the current filter.
    fireEvent.click(screen.getByRole('button', { name: '待修改 1' }))
    fireEvent.click(screen.getByRole('button', { name: '导出通过稿' }))
    await waitFor(() => expect(checkMock).toHaveBeenCalled())
    expect(checkMock.mock.calls[0][1]).toMatchObject({
      revision: 1,
      candidate_ids: [approvedOne.id],
      filter: 'needs_revision',
    })
    const dialog = await screen.findByRole('dialog', { name: '导出核对与确认' })
    expect(within(dialog).getByText(/待导出清单：/).textContent).toContain('1 张')
    expect(within(dialog).getByText(/跨筛选导出/)).toBeTruthy()
    expect(within(dialog).getByText(/文案检查通过/)).toBeTruthy()
    expect(within(dialog).getByText(/未对图片像素做 OCR 识别/)).toBeTruthy()
    const checkbox = within(dialog).getByLabelText('确认导出清单') as HTMLInputElement
    const confirmBtn = within(dialog).getByRole('button', { name: /确认导出 ZIP（1 张）/ }) as HTMLButtonElement
    expect(confirmBtn.disabled).toBe(true)
    fireEvent.click(checkbox)
    expect(confirmBtn.disabled).toBe(false)
    // First export attempt loses connection; retry uses exactly the same request id.
    exportMock.mockRejectedValueOnce(new Error('本机服务暂时无法连接'))
    fireEvent.click(confirmBtn)
    expect(await within(dialog).findByRole('button', { name: /重试导出/ })).toBeTruthy()
    exportMock.mockResolvedValueOnce(record)
    fireEvent.click(within(dialog).getByRole('button', { name: /重试导出/ }))
    await waitFor(() => expect(exportMock).toHaveBeenCalledTimes(2))
    expect((exportMock.mock.calls[0][1] as { request_id: string }).request_id).toBe(
      (exportMock.mock.calls[1][1] as { request_id: string }).request_id,
    )
    expect(exportMock.mock.calls[0][1] as Record<string, unknown>).toMatchObject({
      confirmed: true,
      revision: 1,
      candidate_ids: [approvedOne.id],
      filter: 'needs_revision',
    })
    expect(await within(dialog).findByText(/已生成 ZIP：1 张成片/)).toBeTruthy()
    fireEvent.click(within(dialog).getByRole('button', { name: /下载 ZIP/ }))
    await waitFor(() =>
      expect(getBlob).toHaveBeenCalledWith(
        '/api/v1/studio-batch/selection-exports/' + record.id + '/file',
      ),
    )
    expect(download).toHaveBeenCalledWith(expect.any(Blob), record.download_name)
    expect(save).not.toHaveBeenCalled()
  })

  it('文案命中禁用词时导出清单明确拦截并禁用二次确认', async () => {
    const id = uid(60)
    const approved = candidate(1, id, { status: 'approved', selling_point: '全网最低' })
    const sel = makeSelection({ id, candidates: [approved] })
    mockDecisions(sel)
    vi.spyOn(templateApi, 'syncSelection').mockResolvedValue(sel)
    vi.spyOn(templateApi, 'selection').mockResolvedValue(sel)
    vi.spyOn(templateApi, 'exports').mockResolvedValue([])
    vi.spyOn(templateApi, 'exportCheck').mockResolvedValue(
      makeExportCheck({
        selection_id: id,
        compliance: {
          passed: false,
          hits: [{ term: '全网最低', suggestion: '删除“全网最低”', text_index: 1 }],
          checked_text_count: 6,
          wordlist_version: 'v1.0-demo',
          ocr_claimed: false,
          note: '仅检查可编辑文字（商品名、卖点、价格与可编辑文字层），未对图片像素做 OCR 识别',
        },
      }),
    )
    const exportMock = vi.spyOn(templateApi, 'exportSelection')
    const s = fakeStudio()
    render(<SelectionWorkspace {...props(s, { view: 'selection', selectionId: id })} />)
    await screen.findByRole('heading', { name: '活动主图 · 选稿' })
    fireEvent.click(screen.getByRole('button', { name: '导出通过稿' }))
    const dialog = await screen.findByRole('dialog', { name: '导出核对与确认' })
    expect(within(dialog).getByText(/文案检查未通过/)).toBeTruthy()
    expect(within(dialog).getAllByText(/全网最低/).length).toBeGreaterThan(0)
    expect((within(dialog).getByLabelText('确认导出清单') as HTMLInputElement).disabled).toBe(true)
    expect(
      (within(dialog).getByRole('button', { name: /确认导出 ZIP/ }) as HTMLButtonElement).disabled,
    ).toBe(true)
    expect(exportMock).not.toHaveBeenCalled()
  })

  it('从选稿成片存为新样板时携带选稿批次和成片编号，旧样板不被修改', async () => {
    const id = uid(60)
    const approved = candidate(1, id, { status: 'approved', product_name: '满意商品' })
    const sel = makeSelection({ id, source_kind: 'template_draft', draft_id: uid(50), job_id: null, candidates: [approved] })
    const { s } = setup({ ...sel })
    vi.spyOn(templateApi, 'previewTemplate').mockResolvedValue({
      image: 'iVBORw0KGgo=',
      width: 800,
      height: 800,
      preview_width: 780,
      preview_height: 780,
      cover_channel: '1:1',
    })
    const create = vi.spyOn(templateApi, 'createTemplate').mockResolvedValue(
      tDetail(tSummary({ id: uid(91), name: '满意商品 · 样板' }), tSnap()),
    )
    const update = vi.spyOn(templateApi, 'updateTemplate')
    await screen.findByRole('heading', { name: '活动主图 · 选稿' })
    fireEvent.click(screen.getAllByRole('button', { name: /存为新样板/ })[0])
    await waitFor(() => expect(templateApi.previewTemplate).toHaveBeenCalled())
    fireEvent.click(screen.getByRole('button', { name: /保存样板/ }))
    await waitFor(() => expect(create).toHaveBeenCalled())
    const body = create.mock.calls[0][0] as { source: unknown; snapshot: TemplateSnapshot }
    expect(body.source).toEqual({ selection_id: id, candidate_id: approved.id })
    expect(body.snapshot.boards['1:1'].items.find((i) => i.role === 'title')!.sample_text).toBe(
      '满意商品',
    )
    expect(update).not.toHaveBeenCalled()
    expect(await screen.findByText(/已存为新样板/)).toBeTruthy()
    // Return to original template draft is explicit for template-sourced selections.
    fireEvent.click(screen.getByRole('button', { name: '返回样板草稿' }))
    expect(s.showWork).toHaveBeenCalledWith({ view: 'templates', draftId: uid(50) })
  })
})

describe('首页、侧栏与批量任务入口', () => {
  function homeStudio(over: Record<string, unknown> = {}) {
    return {
      home: 'start',
      page: 'home',
      service: { model: { mode: 'mock', ready: true }, channels: [] },
      projects: [],
      demo: true,
      create: vi.fn(),
      act: (action: () => Promise<void>) => action(),
      openBatch: vi.fn(),
      showWork: vi.fn(),
      showHome: vi.fn(),
      setPage: vi.fn(),
      design: { edition: { boards: {} } },
      busy: false,
      toastFor: vi.fn(),
      selected: undefined,
      ...over,
    } as unknown as Studio
  }

  it('首页侧栏、工具目录和 ?home=templates 直达都打开店铺样板', async () => {
    const s = homeStudio()
    const view = render(<Home s={s} />)
    const entries = screen.getAllByRole('button', { name: '店铺样板' })
    expect(entries.length).toBeGreaterThanOrEqual(2)
    fireEvent.click(entries[0])
    expect(s.showWork).toHaveBeenCalledWith(expect.objectContaining({ view: 'templates' }))
    view.unmount()
    vi.mocked(s.showWork).mockClear()
    history.replaceState({}, '', '/?home=templates')
    render(<Home s={s} />)
    await waitFor(() =>
      expect(s.showWork).toHaveBeenCalledWith(expect.objectContaining({ view: 'templates' })),
    )
  })

  it('批量工作台任务与结果提供批量选稿入口，直接打开当前批次成果', async () => {
    const job = {
      id: uid(70),
      name: '活动主图批次',
      recipe_id: 'r',
      recipe_name: '活动主图',
      status: 'succeeded',
      created_at: '2026-12-27',
      channels: ['1:1'],
      styles: [{ key: 'style1', recipe_id: 'r', recipe_name: '活动主图' }],
      estimated_cost_cny: 0,
      total_items: 1,
      counts: { queued: 0, running: 0, succeeded: 1, failed: 0, canceled: 0, paused: 0 },
      items: [
        {
          id: uid(71),
          sku_id: 'SKU-1',
          product_name: '商品一',
          original_filename: 'A01.png',
          style_key: 'style1',
          style_name: '活动主图',
          project_id: uid(72),
          status: 'succeeded',
          exports: [
            {
              id: uid(73),
              project_id: uid(72),
              version_id: uid(74),
              channel_key: '1:1',
              filename: 'A01.png',
              width: 800,
              height: 800,
              file_url: '/api/v1/projects/' + uid(72) + '/exports/' + uid(73) + '/file',
            },
          ],
        },
      ],
    }
    vi.spyOn(draftApi, 'list').mockResolvedValue([])
    vi.spyOn(batchApi, 'jobs').mockResolvedValue([job as never])
    vi.spyOn(batchApi, 'recipes').mockResolvedValue([{ ...defaults, id: 'r', scene_description: null }])
    vi.spyOn(batchApi, 'quote').mockResolvedValue({
      mode: 'mock',
      count: 1,
      cost: 0,
      remaining: null,
    })
    localStorage.setItem('studio.batch.last', job.id)
    const s = fakeStudio()
    render(<BatchStudio s={{ ...s, page: 'batch', batchStart: undefined } as unknown as Studio} />)
    const tab = await screen.findByRole('button', { name: '任务与结果' })
    fireEvent.click(tab)
    const selectBtn = await screen.findByRole('button', { name: /批量选稿/ })
    fireEvent.click(selectBtn)
    expect(s.showWork).toHaveBeenCalledWith({ view: 'selection', jobId: job.id })
    localStorage.removeItem('studio.batch.last')
  })
})

describe('审查返工：画板快照、图层角色、尺寸与品牌', () => {
  function recipeBoard(over: Record<string, unknown> = {}) {
    return {
      x: 0.71,
      y: 0.52,
      zoom: 0.67,
      fill: 'cover',
      paper: '#eff4fa',
      veil: 'none',
      size: 7,
      ink: '#0b1b2b',
      autoInk: false,
      tx: 0.08,
      ty: 0.82,
      caption: '仅用独立文案做卖点',
      items: [
        {
          id: 'title-1', name: '主标题', text: '旧主标题', x: 0.08, y: 0.08, w: 0.6, h: 0.14,
          size: 0.075, angle: 0, color: '#1b2f45', font: '宋体', align: 'left', tracking: 0,
          leading: 1.1, bold: false, shadow: false, outline: false, hidden: false,
        },
        {
          id: 'sub-1', name: '副标题', text: '旧副标题', x: 0.08, y: 0.24, w: 0.6, h: 0.08,
          size: 0.038, angle: 0, color: '#486074', font: '苹方', align: 'left', tracking: 0,
          leading: 1.1, bold: false, shadow: false, outline: false, hidden: false,
        },
        {
          id: 'price-1', name: '价格', text: '199', x: 0.08, y: 0.62, w: 0.4, h: 0.11,
          size: 0.07, angle: 0, color: '#1b2f45', font: 'Bodoni 72', align: 'left', tracking: 0,
          leading: 1.1, bold: false, shadow: false, outline: false, hidden: false,
        },
        {
          id: 'label-1', name: '新品价', text: '199', x: 0.08, y: 0.54, w: 0.3, h: 0.06,
          size: 0.032, angle: 0, color: '#486074', font: '苹方', align: 'left', tracking: 0,
          leading: 1.1, bold: false, shadow: false, outline: false, hidden: false,
        },
        {
          id: 'rule-1', name: '分隔线', text: '——', x: 0.08, y: 0.5, w: 0.35, h: 0.02,
          size: 0.02, angle: 0, color: '#9bb0c6', font: '苹方', align: 'left', tracking: 0,
          leading: 1.1, bold: false, shadow: false, outline: false, hidden: false,
        },
      ],
      ...over,
    }
  }
  function recipeEdition(board: unknown) {
    return { boards: { '1:1': board }, zones: [], strokes: [], ...{} } as unknown as Parameters<
      typeof snapshotFromEdition
    >[0]
  }

  it('角色匹配优先卖点/副标题，并区分主标题、价格组、独立文案与额外装饰层', () => {
    expect(roleForName('副标题')).toBe('selling')
    expect(roleForName('subtitle')).toBe('selling')
    expect(roleForName('主标题')).toBe('title')
    expect(roleForName('headline')).toBe('title')
    expect(roleForName('价格')).toBe('price')
    expect(roleForName('price')).toBe('price')
    expect(roleForName('新品价')).toBe('custom')
    expect(roleForName('分隔线')).toBe('custom')
    expect(roleForName('品牌')).toBe('brand')
    const choices = canvasLayerChoices(recipeEdition(recipeBoard()), '1:1')
    const byName = Object.fromEntries(choices.map((c) => [c.name, c]))
    expect(byName['主标题'].role).toBe('title')
    expect(byName['主标题'].ignored).toBe(false)
    expect(byName['副标题'].role).toBe('selling')
    expect(byName['价格'].role).toBe('price')
    expect(byName['新品价'].ignored).toBe(true)
    expect(byName['新品价'].role).toBe('custom')
    expect(byName['分隔线'].ignored).toBe(true)
    expect(byName['独立画板文案'].role).toBe('selling')
    expect(byName['独立画板文案'].ignored).toBe(false)
  })

  it('画板快照保留独立文案的位置、字色、字号与角色，不带分隔线和新品价旧标签', () => {
    const snap = snapshotFromEdition(
      recipeEdition(recipeBoard()),
      ['1:1'],
      '1:1',
      { choices: undefined },
    )
    const b = snap.boards['1:1']
    expect(b.x).toBe(0.71)
    expect(b.y).toBe(0.52)
    expect(b.zoom).toBe(0.67)
    expect(b.paper).toBe('#eff4fa')
    const roles = b.items.map((i) => i.role)
    expect(roles.filter((r) => r === 'title')).toHaveLength(1)
    expect(roles.filter((r) => r === 'selling')).toHaveLength(2) // 副标题 + 独立画板文案
    expect(roles.filter((r) => r === 'price')).toHaveLength(1)
    expect(b.items.some((i) => i.name === '新品价' || i.name === '分隔线')).toBe(false)
    const caption = b.items.find((i) => i.name === '独立画板文案')!
    expect(caption.role).toBe('selling')
    expect(caption.x).toBe(0.08)
    expect(caption.y).toBeGreaterThan(0.78)
    expect(caption.y + caption.h).toBeLessThanOrEqual(1.001)
    expect(caption.color).toBe('#0b1b2b')
    expect(caption.size).toBeCloseTo(0.07, 5)
    expect(caption.leading).toBeCloseTo(1.28, 5)
    expect(caption.sample_text).toBe('仅用独立文案做卖点')
    // Role override / ignore: caption can be ignored or turned into custom without carrying old copy.
    const ignored = snapshotFromEdition(recipeEdition(recipeBoard()), ['1:1'], '1:1', {
      choices: { '__caption__': 'ignore', 'label-1': 'ignore' },
    })
    expect(ignored.boards['1:1'].items.some((i) => i.name === '独立画板文案')).toBe(false)
    const optedIn = snapshotFromEdition(recipeEdition(recipeBoard()), ['1:1'], '1:1', {
      choices: { 'label-1': 'custom' },
    })
    const label = optedIn.boards['1:1'].items.find((i) => i.name === '新品价')!
    expect(label.role).toBe('custom')
    // autoInk heuristic keeps readable colour on a blue veil board.
    const auto = snapshotFromEdition(
      recipeEdition(recipeBoard({ autoInk: true, ink: '#ffffff', veil: 'blue' })),
      ['1:1'],
      '1:1',
    )
    expect(auto.boards['1:1'].items.find((i) => i.name === '独立画板文案')!.color).toBe('#ffffff')
  })

  it('存为样板对话框可调整图层角色或忽略，并注明封面来源；锁定原片诚实提示', async () => {
    const preview = vi.spyOn(templateApi, 'previewTemplate').mockResolvedValue({
      image: 'iVBORw0KGgo=',
      width: 800,
      height: 800,
      preview_width: 780,
      preview_height: 780,
      cover_channel: '1:1',
    })
    const studio = fakeStudio({
      writer: { current: { editions: { [uid(9)]: recipeEdition(recipeBoard()) } } },
      doc: { ratio: '1:1', asset: uid(9) },
    })
    render(<SaveTemplateDialog s={studio} close={vi.fn()} />)
    await waitFor(() => expect(preview).toHaveBeenCalled(), { timeout: 1200 })
    expect(screen.getByText(/封面来源：/).textContent).toContain('当前画板所选成片或素材')
    expect(screen.getByLabelText('图层角色 主标题')).toBeTruthy()
    expect((screen.getByLabelText('图层角色 新品价') as HTMLSelectElement).value).toBe('ignore')
    expect((screen.getByLabelText('图层角色 独立画板文案') as HTMLSelectElement).value).toBe('selling')
    fireEvent.change(screen.getByLabelText('图层角色 独立画板文案'), { target: { value: 'ignore' } })
    await waitFor(
      () => {
        const body = preview.mock.calls.at(-1)![0] as { snapshot: TemplateSnapshot }
        return !body.snapshot.boards['1:1'].items.some((i) => i.name === '独立画板文案')
      },
      { timeout: 1200 },
    )
    expect(screen.getByText(/忽略 3 个旧层|忽略 2 个旧层/)).toBeTruthy()
    cleanup()
    // Locked original candidate from a batch job: honest cover-only notice, save carries no fabricated text layers.
    preview.mockClear()
    const create = vi.spyOn(templateApi, 'createTemplate').mockResolvedValue(
      tDetail(tSummary({ id: uid(92), name: '锁定封面样板' }), tSnap(['1:1'])),
    )
    const sel = makeSelection({
      candidates: [candidate(1, uid(60), { editable: false, locked_reason: '锁定原片说明', board: tBoard([]) })],
    })
    const locked = candidate(1, sel.id, { editable: false, locked_reason: '锁定原片说明', board: tBoard([]) })
    render(
      <SaveTemplateDialog
        s={fakeStudio()}
        close={vi.fn()}
        selectionId={sel.id}
        candidate={locked}
      />,
    )
    expect(await screen.findByText(/原批量成片为锁定原片/)).toBeTruthy()
    expect(screen.getByText(/只保存封面参考与空白尺寸|只会复用尺寸与空白画布设置/)).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: /保存样板/ }))
    await waitFor(() => expect(create).toHaveBeenCalled())
    const body = create.mock.calls[0][0] as { snapshot: TemplateSnapshot }
    expect(body.snapshot.boards['1:1'].items).toEqual([])
  })

  it('主动点击“用示例试一批”按严格输入契约创建三件各自匹配版式的 1:1 示例草稿', async () => {
    const exampleAssets = vi.spyOn(templateApi, 'exampleAssets').mockResolvedValue({
      items: [
        {
          key: hex('1'), name: '示例-冰蓝香氛.png', width: 1086, height: 1448, size: 100,
          mime: 'image/png', sku_id: 'EX-01', product_name: '冰蓝香氛',
          selling_point: '清透留香 · 日常通勤', price: '¥199', origin_label: '内置商品示例图 · 透明蓝瓶香水',
        },
        {
          key: hex('2'), name: '示例-暖光白瓶.png', width: 887, height: 887, size: 100,
          mime: 'image/png', sku_id: 'EX-02', product_name: '暖光白瓶',
          selling_point: '温润光泽 · 柔和肌理', price: '¥159', origin_label: '内置商品示例图 · 暖光台面白瓶',
        },
        {
          key: hex('3'), name: '示例-水影白瓶.png', width: 887, height: 887, size: 100,
          mime: 'image/png', sku_id: 'EX-03', product_name: '水影白瓶',
          selling_point: '水感清透 · 轻盈日常', price: '¥229', origin_label: '内置商品示例图 · 水面倒影白瓶',
        },
      ],
    })
    const snapFor = (paper: string) => {
      const snap = tSnap(['1:1'])
      snap.boards['1:1'].paper = paper
      return snap
    }
    const details = {
      'builtin-editorial': tDetail(
        tSummary({ id: 'builtin-editorial', name: '留白标题 · 活动主图', builtin: true, sizes: ['1:1'] }),
        snapFor('#111111'),
      ),
      'builtin-linen': tDetail(
        tSummary({ id: 'builtin-linen', name: '暖阳石台 · 场景主图', builtin: true, sizes: ['1:1'] }),
        snapFor('#222222'),
      ),
      'builtin-glacier': tDetail(
        tSummary({ id: 'builtin-glacier', name: '冰蓝大促 · 多规格', builtin: true, sizes: ['1:1'] }),
        snapFor('#333333'),
      ),
    }
    vi.spyOn(templateApi, 'template').mockImplementation(async (id: string) => {
      if (id in details) return details[id as keyof typeof details]
      return tDetail(tSummary({ id }), tSnap(['1:1']))
    })
    const created = makeDraftRecord([
      product(1, { id: uid(101), media_key: hex('1'), media_name: '示例-冰蓝香氛.png', product_name: '冰蓝香氛', price: '¥199', sku_id: 'EX-01' }),
      product(2, { id: uid(102), media_key: hex('2'), media_name: '示例-暖光白瓶.png', product_name: '暖光白瓶', price: '¥159', sku_id: 'EX-02' }),
      product(3, { id: uid(103), media_key: hex('3'), media_name: '示例-水影白瓶.png', product_name: '水影白瓶', price: '¥229', sku_id: 'EX-03' }),
    ])
    // Simulate the create response with only the default template snapshot, like the real backend.
    created.data.channels = ['1:1']
    for (const p of created.data.products) {
      p.template_id = 'builtin-editorial'
      p.boards = { '1:1': initialBoardFromTemplate(details['builtin-editorial'].snapshot, '1:1') }
    }
    created.data.templates = {
      'builtin-editorial': {
        template_id: 'builtin-editorial',
        name: details['builtin-editorial'].name,
        snapshot: details['builtin-editorial'].snapshot,
      },
    }
    const createDraft = vi.spyOn(templateApi, 'createDraft').mockResolvedValue(created)
    const saveDraft = vi.spyOn(templateApi, 'saveDraft').mockImplementation(async (id, revision, draft) => ({
      id, revision: revision + 1, updated: 'now', data: draft,
    }))
    vi.spyOn(templateApi, 'previewDraft').mockResolvedValue({
      image: 'iVBORw0KGgo=', width: 800, height: 800, preview_width: 600, preview_height: 600,
      revision: 2, channel: '1:1', product_id: created.data.products[0].id, text_items: 3,
      render_hash: 'r',
    })
    render(<TemplatesWorkspace {...props(fakeStudio(), { view: 'templates' })} />)
    expect(await screen.findByText('内置版式 · 内置商品示例图')).toBeTruthy()
    expect(createDraft).not.toHaveBeenCalled()
    expect(exampleAssets).not.toHaveBeenCalled()
    const buttons = screen.getAllByRole('button', { name: /用示例试一批/ })
    fireEvent.click(buttons[0])
    await waitFor(() => expect(createDraft).toHaveBeenCalled())
    const body = createDraft.mock.calls[0][0] as {
      template_id: string
      name: string
      channels: string[]
      products: Record<string, unknown>[]
    }
    // Strict DraftProductInput shape: no generated ids, boards, template_id or media dimensions.
    expect(body.template_id).toBe('builtin-editorial')
    expect(body.name).toBe('三款新品 · 主图试排')
    expect(body.channels).toEqual(['1:1'])
    expect(body.products).toHaveLength(3)
    for (const p of body.products) {
      expect(Object.keys(p).sort()).toEqual(
        ['media_key', 'media_name', 'origin', 'price', 'product_name', 'selling_point', 'sku_id'].sort(),
      )
      expect(p).not.toHaveProperty('id')
      expect(p).not.toHaveProperty('boards')
      expect(p).not.toHaveProperty('template_id')
      expect(p).not.toHaveProperty('media_width')
      expect(p).not.toHaveProperty('media_height')
    }
    expect(new Set(body.products.map((p) => p.media_key as string)).size).toBe(3)
    expect(body.products.map((p) => p.product_name)).toEqual(['冰蓝香氛', '暖光白瓶', '水影白瓶'])
    expect(body.products.map((p) => p.price)).toEqual(['¥199', '¥159', '¥229'])
    await waitFor(() => expect(saveDraft).toHaveBeenCalled())
    const savedDraft = saveDraft.mock.calls[0][2]
    expect(savedDraft.name).toBe('三款新品 · 主图试排')
    expect(savedDraft.channels).toEqual(['1:1'])
    expect(savedDraft.products.map((p) => p.template_id)).toEqual([
      'builtin-editorial',
      'builtin-linen',
      'builtin-glacier',
    ])
    expect(savedDraft.products.map((p) => p.boards['1:1'].paper)).toEqual([
      '#111111',
      '#222222',
      '#333333',
    ])
    expect(Object.keys(savedDraft.templates).sort()).toEqual([
      'builtin-editorial',
      'builtin-glacier',
      'builtin-linen',
    ])
    expect(await screen.findByText(/已生成 3 张内置商品示例图成片/)).toBeTruthy()
  })

  it('取消输出尺寸前明确确认可取消，会话内重新勾选恢复已调好的位置缩放', async () => {
    vi.useFakeTimers()
    const record = makeDraftRecord([product(1)])
    vi.spyOn(templateApi, 'draft').mockResolvedValue(record)
    vi.spyOn(templateApi, 'previewDraft').mockResolvedValue({
      image: 'iVBORw0KGgo=', width: 800, height: 800, preview_width: 600, preview_height: 600,
      revision: 1, channel: '1:1', product_id: record.data.products[0].id, text_items: 3,
      render_hash: 'r',
    })
    const saveDraft = vi.spyOn(templateApi, 'saveDraft').mockImplementation(async (id, revision, draft) => ({
      id, revision: revision + 1, updated: 'now', data: draft,
    }))
    render(<TemplatesWorkspace {...props(fakeStudio(), { view: 'templates', draftId: record.id })} />)
    await act(async () => {
      await Promise.resolve()
      await Promise.resolve()
    })
    // Adjust the 3:4 board then try to deselect it.
    fireEvent.click(screen.getByRole('button', { name: /查看 3:4 小红书 预览/ }))
    fireEvent.change(screen.getByLabelText('缩放'), { target: { value: '150' } })
    fireEvent.change(screen.getByLabelText('水平位置'), { target: { value: '70' } })
    await act(async () => {
      await vi.advanceTimersByTimeAsync(420)
    })
    const zoomed = saveDraft.mock.calls.at(-1)![2].products[0].boards['3:4']
    expect(zoomed.zoom).toBe(1.5)
    fireEvent.click(screen.getByLabelText('选择输出尺寸 3:4 小红书'))
    const confirm = screen.getByRole('alertdialog', { name: '取消输出尺寸确认' })
    fireEvent.click(within(confirm).getByRole('button', { name: '保留此尺寸' }))
    expect((screen.getByLabelText('选择输出尺寸 3:4 小红书') as HTMLInputElement).checked).toBe(true)
    expect(saveDraft.mock.calls.at(-1)![2].channels).toEqual(['1:1', '3:4'])
    // Confirm removal: draft saves only 1:1.
    fireEvent.click(screen.getByLabelText('选择输出尺寸 3:4 小红书'))
    fireEvent.click(
      within(screen.getByRole('alertdialog', { name: '取消输出尺寸确认' })).getByRole('button', {
        name: '确认移除',
      }),
    )
    await act(async () => {
      await vi.advanceTimersByTimeAsync(420)
    })
    expect(saveDraft.mock.calls.at(-1)![2].channels).toEqual(['1:1'])
    expect(Object.keys(saveDraft.mock.calls.at(-1)![2].products[0].boards)).toEqual(['1:1'])
    // Re-checking restores the adjusted composition (not template defaults).
    fireEvent.click(screen.getByLabelText('选择输出尺寸 3:4 小红书'))
    await act(async () => {
      await vi.advanceTimersByTimeAsync(420)
    })
    const restored = saveDraft.mock.calls.at(-1)![2]
    expect(restored.channels).toEqual(['1:1', '3:4'])
    expect(restored.products[0].boards['3:4'].zoom).toBe(1.5)
    expect(restored.products[0].boards['3:4'].x).toBe(0.7)
  })

  it('应用品牌色/品牌文字真实作用到当前商品范围并可恢复，不改全局品牌设置', async () => {
    vi.useFakeTimers()
    const brand = {
      brand_name: '青屿', slogan: '自然之选', primary_color: '#336699',
      text_color: '#fefefe', price_prefix: '¥', font_family: 'pingfang' as const,
    }
    const snap = tSnap(['1:1', '3:4'])
    snap.brand = brand
    const tpl = tSummary({ id: uid(1), name: '品牌样板', brand_included: true })
    const record = makeDraftRecord([product(1)], {
      templates: { [tpl.id]: { template_id: tpl.id, name: tpl.name, snapshot: snap } },
    })
    vi.spyOn(templateApi, 'draft').mockResolvedValue(record)
    vi.spyOn(templateApi, 'templates').mockResolvedValue([tpl, ...builtins()])
    vi.spyOn(templateApi, 'template').mockResolvedValue({
      ...tpl, snapshot: snap,
      cover_url: '/cover',
    })
    vi.spyOn(templateApi, 'previewDraft').mockResolvedValue({
      image: 'iVBORw0KGgo=', width: 800, height: 800, preview_width: 600, preview_height: 600,
      revision: 1, channel: '1:1', product_id: record.data.products[0].id, text_items: 3,
      render_hash: 'r',
    })
    const saveDraft = vi.spyOn(templateApi, 'saveDraft').mockImplementation(async (id, revision, draft) => ({
      id, revision: revision + 1, updated: 'now', data: draft,
    }))
    const putBrand = vi.spyOn(api, 'upload')
    render(<TemplatesWorkspace {...props(fakeStudio(), { view: 'templates', draftId: record.id })} />)
    await act(async () => {
      await Promise.resolve()
      await Promise.resolve()
    })
    const originalPaper = record.data.products[0].boards['1:1'].paper
    const originalColor = record.data.products[0].boards['1:1'].items[0].color
    expect(screen.getByText(/品牌名：青屿/)).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: '应用品牌色' }))
    await act(async () => {
      await vi.advanceTimersByTimeAsync(420)
    })
    let saved = saveDraft.mock.calls.at(-1)![2].products[0]
    expect(saved.boards['1:1'].paper).toBe('#336699')
    expect(saved.boards['3:4'].paper).toBe('#336699')
    expect(saved.boards['1:1'].items.every((i) => i.color === '#fefefe')).toBe(true)
    expect(saved.brand_backup).toBeTruthy()
    expect(saved.brand_backup!['1:1'].paper).toBe(originalPaper)
    // Restore brand application.
    fireEvent.click(screen.getByRole('button', { name: '恢复品牌应用前' }))
    await act(async () => {
      await vi.advanceTimersByTimeAsync(420)
    })
    saved = saveDraft.mock.calls.at(-1)![2].products[0]
    expect(saved.boards['1:1'].paper).toBe(originalPaper)
    expect(saved.boards['1:1'].items[0].color).toBe(originalColor)
    expect(saved.brand_backup).toBeUndefined()
    // Apply brand text: brand name + slogan appear as editable layers.
    fireEvent.click(screen.getByRole('button', { name: '应用品牌文字' }))
    await act(async () => {
      await vi.advanceTimersByTimeAsync(420)
    })
    saved = saveDraft.mock.calls.at(-1)![2].products[0]
    const brandLayer = saved.boards['1:1'].items.find((i) => i.role === 'brand')!
    const sloganLayer = saved.boards['1:1'].items.find((i) => i.name === '品牌口号')!
    expect(brandLayer.sample_text).toBe('青屿')
    expect(sloganLayer.sample_text).toBe('自然之选')
    expect(sloganLayer.color).toBe('#fefefe')
    // Scope = current channel only affects 1:1.
    fireEvent.click(screen.getByRole('button', { name: '恢复品牌应用前' }))
    await act(async () => {
      await vi.advanceTimersByTimeAsync(420)
    })
    fireEvent.change(screen.getByLabelText('品牌应用范围'), { target: { value: 'channel' } })
    fireEvent.click(screen.getByRole('button', { name: '应用品牌色' }))
    await act(async () => {
      await vi.advanceTimersByTimeAsync(420)
    })
    saved = saveDraft.mock.calls.at(-1)![2].products[0]
    expect(saved.boards['1:1'].paper).toBe('#336699')
    expect(saved.boards['3:4'].paper).toBe(originalPaper)
    expect(putBrand).not.toHaveBeenCalled() // global brand kit never uploaded/rewritten
  })

  it('样板库首屏含最近制作侧栏，历史可展开全部并搜索；空草稿只保留一套导入入口', async () => {
    const selections = Array.from({ length: 10 }, (_, i) => ({
      id: uid(500 + i), revision: 1, updated: '2026-12-27',
      name: `历史选稿 ${i + 1}`, source_kind: 'batch_job' as const, source_id: uid(700 + i),
      draft_id: null, job_id: uid(700 + i), total: 2,
      removed_count: 0, counts: { unselected: 2, approved: 0, needs_revision: 0, rejected: 0 },
    }))
    const drafts = Array.from({ length: 6 }, (_, i) => ({
      id: uid(800 + i), revision: 1, updated: '2026-12-27', name: `历史草稿 ${i + 1}`,
      template_id: uid(1), template_name: '样板', channels: ['1:1' as const],
      product_count: 1, output_count: 1, preview_key: hex('1'),
    }))
    const exports = Array.from({ length: 7 }, (_, i) =>
      makeExportRecord({ id: uid(900 + i), name: `历史导出 ${i + 1}`, status: 'failed', file_url: null }),
    )
    vi.spyOn(templateApi, 'selections').mockResolvedValue(selections)
    vi.spyOn(templateApi, 'drafts').mockResolvedValue(drafts)
    vi.spyOn(templateApi, 'exports').mockResolvedValue(exports)
    render(<TemplatesWorkspace {...props(fakeStudio(), { view: 'templates' })} />)
    expect(await screen.findByText('最近选稿')).toBeTruthy()
    expect(screen.getByLabelText('继续制作')).toBeTruthy()
    expect(screen.getByText('历史选稿 1')).toBeTruthy()
    expect(screen.queryByText('历史选稿 10')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: '查看全部 (10)' }))
    expect(await screen.findByText('历史选稿 10')).toBeTruthy()
    fireEvent.change(screen.getByLabelText('搜索历史记录'), { target: { value: '历史选稿 10' } })
    expect(screen.getByText('历史选稿 10')).toBeTruthy()
    expect(screen.queryByText('历史选稿 1')).toBeNull()
    fireEvent.change(screen.getByLabelText('搜索历史记录'), { target: { value: '' } })
    fireEvent.click(screen.getByRole('button', { name: '查看全部 (6)' }))
    expect(await screen.findByText('历史草稿 6')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: '查看全部 (7)' }))
    expect(await screen.findByText('历史导出 7')).toBeTruthy()
    expect(screen.getAllByText('查看参数').length).toBeGreaterThan(0)
    // Empty draft has only one set of import controls.
    cleanup()
    const empty = makeDraftRecord([])
    vi.spyOn(templateApi, 'draft').mockResolvedValue(empty)
    render(<TemplatesWorkspace {...props(fakeStudio(), { view: 'templates', draftId: empty.id })} />)
    expect(await screen.findByText('用示例试一批')).toBeTruthy()
    expect(screen.getAllByRole('button', { name: /导入多张新品图片/ })).toHaveLength(1)
    expect(screen.getAllByRole('button', { name: /从项目素材库选择/ })).toHaveLength(1)
    expect(screen.getAllByRole('button', { name: /用示例试一批/ })).toHaveLength(1)
  })
})

function deferred<T>() {
  let resolve!: (v: T) => void
  let reject!: (e: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

describe('审查返工：选稿键盘、实时预览、编辑保护与分页', () => {
  function mountSelection(over: Partial<SelectionDetail> = {}, win?: DeskProps['win']) {
    const preview = vi.spyOn(templateApi, 'editPreview').mockResolvedValue({
      image: 'iVBORw0KGgo=',
      width: 800,
      height: 800,
      preview_width: 600,
      preview_height: 600,
      channel: '1:1',
      candidate_id: uid(201),
      text_items: 3,
      render_hash: 'previewhash',
    })
    const sel = makeSelection(over)
    const sync = vi.spyOn(templateApi, 'syncSelection').mockResolvedValue(sel)
    const get = vi.spyOn(templateApi, 'selection').mockResolvedValue(sel)
    const accumulated = new Map<string, { candidate_id: string; status: 'unselected' | 'approved' | 'needs_revision' | 'rejected'; note: string }>()
    const save = vi
      .spyOn(templateApi, 'saveDecisions')
      .mockImplementation(async (_id, revision, decisions) => {
        for (const d of decisions) accumulated.set(d.candidate_id, d)
        const candidates = sel.candidates.map((c) => {
          const d = accumulated.get(c.id)
          return d ? { ...c, status: d.status, note: d.note } : c
        })
        return { ...sel, revision: revision + 1, candidates, counts: countStatuses(candidates) }
      })
    vi.spyOn(templateApi, 'exports').mockResolvedValue([])
    const s = fakeStudio()
    render(
      <SelectionWorkspace
        {...props(s, win ?? { view: 'selection', selectionId: sel.id })}
      />,
    )
    return { sel, sync, get, save, s, preview }
  }

  it('真实弹窗内 capture 快捷键穿透 stopPropagation，输入/IME/编辑/弹窗不误触', async () => {
    const { sel, save } = mountSelection()
    await screen.findByRole('heading', { name: '活动主图 · 选稿' })
    const dialog = screen.getByRole('dialog', { name: '批量选稿' })
    fireEvent.keyDown(dialog, { key: '1' })
    expect(screen.getByRole('button', { name: '通过 1' })).toBeTruthy()
    await waitFor(() => expect(save).toHaveBeenCalledTimes(1), { timeout: 1000 })
    expect(save.mock.calls[0][2]).toEqual([
      { candidate_id: sel.candidates[0].id, status: 'approved', note: '' },
    ])
    // IME composition and text inputs are ignored.
    fireEvent.keyDown(dialog, { key: '2', isComposing: true })
    fireEvent.keyDown(screen.getByLabelText('改稿意见'), { key: '3' })
    expect(screen.getByRole('button', { name: '淘汰 0' })).toBeTruthy()
    expect(screen.getByRole('button', { name: '待修改 0' })).toBeTruthy()
    // Arrow keys work from the dialog; Escape closes lightbox first and never leaks.
    fireEvent.keyDown(dialog, { key: 'ArrowRight' })
    expect(screen.getAllByText(/2\. 活动商品2/).length).toBeGreaterThan(0)
    fireEvent.keyDown(dialog, { key: 'ArrowLeft' })
    expect(within(screen.getByLabelText('选稿与编辑')).getByText('活动商品1')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: '放大检查' }))
    const lightbox = screen.getByRole('dialog', { name: '大图检查' })
    fireEvent.keyDown(lightbox, { key: '3' })
    expect(screen.getByRole('button', { name: '淘汰 0' })).toBeTruthy()
    fireEvent.keyDown(lightbox, { key: 'Escape' })
    expect(screen.queryByRole('dialog', { name: '大图检查' })).toBeNull()
    // Edit tab disables status shortcuts.
    fireEvent.click(screen.getByRole('tab', { name: '编辑' }))
    fireEvent.keyDown(dialog, { key: '1' })
    expect(screen.getByRole('button', { name: '通过 1' })).toBeTruthy()
    // Nested save-template dialog blocks shortcuts in the selection workspace.
    fireEvent.click(screen.getByRole('tab', { name: '选稿' }))
    fireEvent.click(screen.getByRole('button', { name: /存为新样板/ }))
    const inner = await screen.findByRole('dialog', { name: '存为样板' })
    fireEvent.keyDown(inner, { key: '2' })
    expect(screen.getByRole('button', { name: '待修改 0' })).toBeTruthy()
  })

  it('编辑时调用后端实时预览，保存仍人工确认；旧响应不覆盖新预览', async () => {
    const id = uid(60)
    const candidates = [candidate(1, id, { status: 'unselected', price: '59' })]
    const previews: ReturnType<typeof deferred<Awaited<ReturnType<typeof templateApi.editPreview>>>>[] = []
    const preview = vi.spyOn(templateApi, 'editPreview').mockImplementation(() => {
      const d = deferred<Awaited<ReturnType<typeof templateApi.editPreview>>>()
      previews.push(d)
      return d.promise
    })
    const editMock = vi.spyOn(templateApi, 'editSelection').mockImplementation(async (_sid, body) => {
      const sel = makeSelection({
        id,
        revision: ((body as { revision: number }).revision) + 1,
        candidates: [
          {
            ...candidates[0],
            price: '9',
            status: 'unselected',
            update_note: '成片已更新，请重新核对',
            render_hash: 'new',
          },
        ],
      })
      return sel
    })
    const sel = makeSelection({ id, candidates })
    vi.spyOn(templateApi, 'syncSelection').mockResolvedValue(sel)
    vi.spyOn(templateApi, 'selection').mockResolvedValue(sel)
    vi.spyOn(templateApi, 'exports').mockResolvedValue([])
    render(<SelectionWorkspace {...props(fakeStudio(), { view: 'selection', selectionId: id })} />)
    await screen.findByRole('heading', { name: '活动主图 · 选稿' })
    fireEvent.click(screen.getByRole('tab', { name: '编辑' }))
    await waitFor(() => expect(preview).toHaveBeenCalledTimes(1), { timeout: 1200 })
    await act(async () => {
      previews[0].resolve({
        image: 'QUFB', width: 800, height: 800, preview_width: 600, preview_height: 600,
        channel: '1:1', candidate_id: candidates[0].id, text_items: 3, render_hash: 'h0',
      })
    })
    const img = await screen.findByRole('img', { name: '预览 · 未保存' })
    expect(img.getAttribute('src')).toContain('QUFB')
    expect(editMock).not.toHaveBeenCalled() // no autosave
    // Change price -> debounce -> preview call; then change again before first returns.
    fireEvent.change(screen.getByLabelText('编辑价格'), { target: { value: '9' } })
    await waitFor(() => expect(preview).toHaveBeenCalledTimes(2), { timeout: 1500 })
    fireEvent.change(screen.getByLabelText('编辑价格'), { target: { value: '8' } })
    await waitFor(() => expect(preview).toHaveBeenCalledTimes(3), { timeout: 1500 })
    expect((preview.mock.calls[2][1] as { fields?: { price?: string } }).fields?.price).toBe('8')
    // Latest response arrives first; stale second-call response arriving later must not overwrite it.
    await act(async () => {
      previews[2].resolve({
        image: 'RkFTVA==', width: 800, height: 800, preview_width: 600, preview_height: 600,
        channel: '1:1', candidate_id: candidates[0].id, text_items: 3, render_hash: 'h2',
      })
    })
    await waitFor(() =>
      expect(screen.getByRole('img', { name: '预览 · 未保存' }).getAttribute('src')).toContain('RkFTVA=='),
    )
    await act(async () => {
      previews[1].resolve({
        image: 'U0xPVw==', width: 800, height: 800, preview_width: 600, preview_height: 600,
        channel: '1:1', candidate_id: candidates[0].id, text_items: 3, render_hash: 'h1',
      })
    })
    await act(async () => {
      await Promise.resolve()
    })
    expect(screen.getByRole('img', { name: '预览 · 未保存' }).getAttribute('src')).toContain('RkFTVA==')
    // Save requires explicit confirmation and sends only the changed price field.
    fireEvent.click(screen.getByRole('button', { name: /保存修改并回到选稿/ }))
    await waitFor(() => expect(editMock).toHaveBeenCalledTimes(1))
    expect(editMock.mock.calls[0][1]).toMatchObject({
      revision: 1,
      candidate_id: candidates[0].id,
      fields: { price: '8' },
    })
    expect(await screen.findByText(/已保存修改/)).toBeTruthy()
  })

  it('编辑改动切图/筛选/返回前确认保存或放弃，并可从本地恢复未保存编辑草稿', async () => {
    const id = uid(60)
    const candidates = [
      candidate(1, id, { status: 'unselected', price: '59' }),
      candidate(2, id, { status: 'unselected', price: '69' }),
    ]
    const editMock = vi.spyOn(templateApi, 'editSelection').mockResolvedValue(
      makeSelection({
        id,
        revision: 2,
        candidates: candidates.map((c, i) =>
          i === 0 ? { ...c, price: '9', update_note: '成片已更新，请重新核对' } : c,
        ),
      }),
    )
    const { save, s } = mountSelection({ id, candidates })
    await screen.findByRole('heading', { name: '活动主图 · 选稿' })
    fireEvent.click(screen.getByRole('tab', { name: '编辑' }))
    fireEvent.change(screen.getByLabelText('编辑价格'), { target: { value: '9' } })
    // Switching candidate is guarded.
    fireEvent.click(screen.getByRole('button', { name: /查看第 2 张/ }))
    let confirm = await screen.findByRole('alertdialog', { name: '未保存的编辑修改' })
    expect(screen.getByRole('tab', { name: '编辑' }).getAttribute('aria-selected')).toBe('true')
    fireEvent.click(within(confirm).getByRole('button', { name: '继续编辑' }))
    expect(screen.queryByRole('alertdialog', { name: '未保存的编辑修改' })).toBeNull()
    expect((screen.getByLabelText('编辑价格') as HTMLInputElement).value).toBe('9')
    // Switching filter is guarded too; cancel keeps edit.
    fireEvent.click(screen.getByRole('button', { name: '通过 0' }))
    confirm = await screen.findByRole('alertdialog', { name: '未保存的编辑修改' })
    fireEvent.click(within(confirm).getByRole('button', { name: '继续编辑' }))
    expect(screen.getByRole('tab', { name: '编辑' }).getAttribute('aria-selected')).toBe('true')
    // Local edit draft exists for refresh recovery.
    const key = `mira.selectionEdit.${id}.${candidates[0].id}`
    expect(localStorage.getItem(key)).toContain('"9"')
    // Discard and continue switches candidate without saving.
    fireEvent.click(screen.getByRole('button', { name: /查看第 2 张/ }))
    confirm = await screen.findByRole('alertdialog', { name: '未保存的编辑修改' })
    fireEvent.click(within(confirm).getByRole('button', { name: '放弃修改并继续' }))
    expect(editMock).not.toHaveBeenCalled()
    expect(await within(screen.getByLabelText('选稿与编辑')).findByText('活动商品2')).toBeTruthy()
    expect(localStorage.getItem(key)).toBeNull()
    // Save-and-continue on back: saves edit then returns to original batch.
    fireEvent.click(screen.getByRole('tab', { name: '编辑' }))
    fireEvent.change(screen.getByLabelText('编辑价格'), { target: { value: '7' } })
    fireEvent.click(screen.getByRole('button', { name: '返回原批次' }))
    confirm = await screen.findByRole('alertdialog', { name: '未保存的编辑修改' })
    fireEvent.click(within(confirm).getByRole('button', { name: '保存并继续' }))
    await waitFor(() => expect(editMock).toHaveBeenCalledTimes(1))
    await waitFor(() => expect(s.setPage).toHaveBeenCalledWith('batch'))
    // Refresh recovery: dirty edit is saved locally and restored when opening the same candidate.
    cleanup()
    localStorage.setItem(
      key,
      JSON.stringify({
        sha: candidates[0].sha256,
        edit: {
          fields: { sku_id: candidates[0].sku_id, product_name: candidates[0].product_name, selling_point: candidates[0].selling_point, price: '66' },
          board: candidates[0].board,
        },
      }),
    )
    vi.spyOn(templateApi, 'editPreview').mockResolvedValue({
      image: 'iVBORw0KGgo=', width: 800, height: 800, preview_width: 600, preview_height: 600,
      channel: '1:1', candidate_id: candidates[0].id, text_items: 3, render_hash: 'h',
    })
    const sel = makeSelection({ id, candidates })
    vi.spyOn(templateApi, 'syncSelection').mockResolvedValue(sel)
    vi.spyOn(templateApi, 'selection').mockResolvedValue(sel)
    vi.spyOn(templateApi, 'exports').mockResolvedValue([])
    render(<SelectionWorkspace {...props(fakeStudio(), { view: 'selection', selectionId: id })} />)
    await screen.findByRole('heading', { name: '活动主图 · 选稿' })
    fireEvent.click(screen.getByRole('tab', { name: '编辑' }))
    expect((screen.getByLabelText('编辑价格') as HTMLInputElement).value).toBe('66')
    expect(await screen.findByText(/已恢复上次未保存的编辑草稿/)).toBeTruthy()
    expect(save).toBeTruthy()
  })

  it('切换筛选清空多选且只作用于可见范围；筛选清空显示空状态与返回全部入口', async () => {
    const id = uid(60)
    const candidates = [
      candidate(1, id, { status: 'unselected' }),
      candidate(2, id, { status: 'unselected' }),
      candidate(3, id, { status: 'approved' }),
      candidate(4, id, { status: 'needs_revision' }),
    ]
    const { save } = mountSelection({ id, candidates })
    await screen.findByRole('heading', { name: '活动主图 · 选稿' })
    fireEvent.click(screen.getByLabelText('多选第 2 张'))
    fireEvent.click(screen.getByLabelText('多选第 4 张'))
    expect(screen.getByText(/已选 2 张成片/)).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: '通过 1' }))
    expect(screen.queryByText(/已选 2 张成片/)).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: '淘汰' }))
    await waitFor(() => expect(save).toHaveBeenCalled(), { timeout: 1000 })
    expect(save.mock.calls[0][2]).toEqual([
      { candidate_id: candidates[2].id, status: 'rejected', note: '' },
    ])
    // Emptying the current filter shows an explicit empty state and hides marking actions.
    await waitFor(() => expect(screen.getAllByText(/当前筛选「通过」下没有成片/).length).toBeGreaterThan(0))
    expect(screen.getByRole('button', { name: '返回全部成片' })).toBeTruthy()
    expect(screen.queryByRole('button', { name: '淘汰' })).toBeNull()
    expect(screen.queryByRole('button', { name: '通过' })).toBeNull()
    expect(screen.queryByRole('button', { name: '待修改' })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: '返回全部成片' }))
    expect(await screen.findByRole('button', { name: '淘汰 1' })).toBeTruthy()
    // Filter to needs_revision (one item), approve it -> filter becomes empty again.
    fireEvent.click(screen.getByRole('button', { name: '待修改 1' }))
    fireEvent.click(screen.getByRole('button', { name: '通过' }))
    await waitFor(() => expect(screen.getAllByText(/当前筛选「待修改」下没有成片/).length).toBeGreaterThan(0))
    expect(save.mock.calls[1]?.[2] ?? save.mock.calls[0][2]).toBeTruthy()
    expect(screen.queryByRole('button', { name: '淘汰' })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: '返回全部成片' }))
    expect(await screen.findByRole('button', { name: '通过 1' })).toBeTruthy()
  })

  it('已移除成片单独查看且不计入筛选计数与标记；分页每页 60 张并清空多选', async () => {
    const id = uid(60)
    const candidates = [
      candidate(1, id),
      candidate(2, id, { status: 'approved' }),
      candidate(3, id, { available: false, update_note: '商品已移除' }),
    ]
    mountSelection({ id, candidates })
    await screen.findByRole('heading', { name: '活动主图 · 选稿' })
    expect(screen.getByText(/2 张有效成片 · 另有 1 张已移除/)).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: '已移除 1' }))
    expect(await screen.findByText('已移除的成片')).toBeTruthy()
    expect(screen.queryByRole('button', { name: '通过' })).toBeNull()
    expect(screen.queryByRole('button', { name: '淘汰' })).toBeNull()
    expect(screen.queryByRole('button', { name: '待修改' })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: '返回全部成片' }))
    expect(await screen.findByRole('button', { name: '全部 2' })).toBeTruthy()
    // Pagination with 65 candidates.
    cleanup()
    localStorage.clear()
    const many = Array.from({ length: 65 }, (_, i) => candidate(i + 1, uid(61)))
    mountSelection({ id: uid(61), candidates: many })
    await screen.findByRole('heading', { name: '活动主图 · 选稿' })
    expect(screen.getByText('第 1 / 2 页 · 共 65 张')).toBeTruthy()
    expect(screen.getAllByRole('button', { name: /查看第 \d+ 张/ })).toHaveLength(60)
    expect(screen.getByRole('button', { name: '全部 65' })).toBeTruthy()
    fireEvent.click(screen.getByLabelText('多选第 1 张'))
    expect(screen.getByText(/已选 1 张成片/)).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: '下一页' }))
    expect(await screen.findByText('第 2 / 2 页 · 共 65 张')).toBeTruthy()
    expect(screen.getAllByRole('button', { name: /查看第 \d+ 张/ })).toHaveLength(5)
    expect(screen.queryByText(/已选 1 张成片/)).toBeNull()
  })

  it('只保留一个“存为新样板”按钮', async () => {
    const id = uid(60)
    mountSelection({ id, candidates: [candidate(1, id)] })
    await screen.findByRole('heading', { name: '活动主图 · 选稿' })
    expect(screen.getAllByRole('button', { name: /存为新样板/ })).toHaveLength(1)
  })

  it('导出请求编号在失败后写入本地并在重新打开/刷新后复用，成功后清理', async () => {
    const id = uid(60)
    const approved = candidate(1, id, { status: 'approved' })
    const sel = makeSelection({ id, candidates: [approved] })
    const previewSpy = vi.spyOn(templateApi, 'editPreview').mockResolvedValue({
      image: 'iVBORw0KGgo=', width: 800, height: 800, preview_width: 600, preview_height: 600,
      channel: '1:1', candidate_id: approved.id, text_items: 3, render_hash: 'h',
    })
    vi.spyOn(templateApi, 'syncSelection').mockResolvedValue(sel)
    vi.spyOn(templateApi, 'selection').mockResolvedValue(sel)
    vi.spyOn(templateApi, 'exports').mockResolvedValue([])
    vi.spyOn(templateApi, 'exportCheck').mockResolvedValue(
      makeExportCheck({
        selection_id: id,
        revision: 1,
        items: [
          {
            candidate_id: approved.id, index: 1, sku_id: approved.sku_id,
            product_name: approved.product_name, shot: approved.shot, channel_key: '1:1',
            width: 800, height: 800, filename: '01-SKU-1-活动主图样板-1x1-800x800.png',
            sha256: 'x'.repeat(64),
          },
        ],
      }),
    )
    const exportMock = vi.spyOn(templateApi, 'exportSelection')
    exportMock.mockRejectedValueOnce(new Error('本机服务暂时无法连接'))
    const record = makeExportRecord({ selection_id: id })
    const first = render(<SelectionWorkspace {...props(fakeStudio(), { view: 'selection', selectionId: id })} />)
    await screen.findByRole('heading', { name: '活动主图 · 选稿' })
    fireEvent.click(screen.getByRole('button', { name: '导出通过稿' }))
    let dialog = await screen.findByRole('dialog', { name: '导出核对与确认' })
    fireEvent.click(within(dialog).getByLabelText('确认导出清单'))
    fireEvent.click(within(dialog).getByRole('button', { name: /确认导出 ZIP/ }))
    await waitFor(() => expect(exportMock).toHaveBeenCalledTimes(1))
    const firstRequestId = (exportMock.mock.calls[0][1] as { request_id: string }).request_id
    expect(localStorage.getItem(`mira.selectionExport.${id}`)).toContain(firstRequestId)
    fireEvent.click(within(dialog).getByLabelText('关闭导出核对'))
    // Simulate refresh: unmount and mount a new workspace; same draft/revision/filter reuses request id.
    first.unmount()
    exportMock.mockResolvedValueOnce(record)
    render(<SelectionWorkspace {...props(fakeStudio(), { view: 'selection', selectionId: id })} />)
    await screen.findByRole('heading', { name: '活动主图 · 选稿' })
    fireEvent.click(screen.getByRole('button', { name: '导出通过稿' }))
    dialog = await screen.findByRole('dialog', { name: '导出核对与确认' })
    fireEvent.click(within(dialog).getByLabelText('确认导出清单'))
    fireEvent.click(within(dialog).getByRole('button', { name: /确认导出 ZIP/ }))
    await waitFor(() => expect(exportMock).toHaveBeenCalledTimes(2))
    expect((exportMock.mock.calls[1][1] as { request_id: string }).request_id).toBe(firstRequestId)
    expect(await within(dialog).findByText(/已生成 ZIP：1 张成片/)).toBeTruthy()
    expect(localStorage.getItem(`mira.selectionExport.${id}`)).toBeNull()
    expect(previewSpy).toBeTruthy()
  })

  it('图片加载占位不误报失败，只有真正失败才显示失败文案', async () => {
    const pending = deferred<Blob>()
    vi.mocked(getBlob).mockImplementationOnce(() => pending.promise)
    const { container } = render(
      <ApiImage url="/api/v1/studio-batch/sources/abcdef" rev="r" alt="测试图" />,
    )
    expect(screen.queryByText('图片加载失败')).toBeNull()
    expect(container.querySelector('.tw-img-skeleton')).toBeTruthy()
    await act(async () => {
      pending.resolve(new Blob([new Uint8Array([1, 2, 3])], { type: 'image/png' }))
    })
    await waitFor(() => expect(screen.getByAltText('测试图')).toBeTruthy())
    expect(screen.queryByText('图片加载失败')).toBeNull()
    cleanup()
    vi.mocked(getBlob).mockRejectedValueOnce(new Error('读取失败'))
    render(<ApiImage url="/api/v1/studio-batch/sources/bad" rev="r" alt="坏图" />)
    expect(await screen.findByText('图片加载失败')).toBeTruthy()
  })

  it('素材库缩略图进入视口才懒加载小图，不请求大图', async () => {
    let observerCallback: ((entries: { isIntersecting: boolean }[]) => void) | undefined
    vi.stubGlobal(
      'IntersectionObserver',
      class {
        constructor(cb: (entries: { isIntersecting: boolean }[]) => void) {
          observerCallback = cb
        }
        observe() {}
        disconnect() {}
        unobserve() {}
      },
    )
    const item = {
      project_id: uid(77), project_name: '素材项目', source_type: 'asset' as const,
      source_id: uid(78), kind: 'asset', name: '懒加载图.png',
      title: '懒加载图.png', subtitle: '素材项目 · 12-27 10:00', version_code: '', width: 900, height: 900,
      created_at: '2026-12-27',
      preview_url: '/api/v1/projects/' + uid(77) + '/assets/' + uid(78) + '/file',
      thumbnail_url: '/api/v1/studio-batch/templates/library/thumbnail/asset/' + uid(77) + '/' + uid(78),
    }
    vi.spyOn(templateApi, 'library').mockResolvedValue({ items: [item], total: 1 })
    const s = fakeStudio()
    render(<TemplatesWorkspace {...props(s, { view: 'templates', cross: true })} />)
    const overlay = await screen.findByRole('dialog', { name: '跨项目选图' })
    await within(overlay).findByText('懒加载图.png')
    vi.mocked(getBlob).mockClear()
    expect(vi.mocked(getBlob).mock.calls.some((c) => c[0] === item.thumbnail_url)).toBe(false)
    expect(vi.mocked(getBlob).mock.calls.some((c) => c[0] === item.preview_url)).toBe(false)
    expect(overlay.querySelector('.tw-thumb-placeholder')).toBeTruthy()
    await act(async () => {
      observerCallback?.([{ isIntersecting: true }])
    })
    await waitFor(() => expect(vi.mocked(getBlob).mock.calls.some((c) => c[0] === item.thumbnail_url)).toBe(true))
    expect(vi.mocked(getBlob).mock.calls.some((c) => c[0] === item.preview_url)).toBe(false)
  })

  it('选稿写入在途也视为脏、成功后清理备份；过期本地备份不覆盖新 revision', async () => {
    vi.useFakeTimers()
    const writer = new SelectionWriter(() => {}, () => {})
    const id = uid(60)
    writer.adopt(id, 1)
    const pending = deferred<SelectionDetail>()
    vi.spyOn(templateApi, 'saveDecisions').mockImplementation(() => pending.promise)
    writer.queue([{ candidate_id: uid(201), status: 'approved', note: '' }])
    await act(async () => {
      await vi.advanceTimersByTimeAsync(220)
    })
    expect(writer.dirty).toBe(true)
    expect(localStorage.getItem('mira.selectionPending.' + id)).toBeTruthy()
    const saved = makeSelection({ id, revision: 2, candidates: [candidate(1, id, { status: 'approved' })] })
    await act(async () => {
      pending.resolve(saved)
      await Promise.resolve()
      await Promise.resolve()
    })
    expect(writer.dirty).toBe(false)
    expect(localStorage.getItem('mira.selectionPending.' + id)).toBeNull()
    // Stale backup from revision 1 must be discarded once server is at revision 2.
    localStorage.setItem(
      'mira.selectionPending.' + id,
      JSON.stringify({ base: 1, pending: [{ candidate_id: uid(201), status: 'rejected', note: '' }] }),
    )
    writer.adopt(id, 2)
    expect(writer.restorePending(2)).toEqual([])
    expect(localStorage.getItem('mira.selectionPending.' + id)).toBeNull()
  })

  it('样板草稿快速切换商品/尺寸时旧预览响应不覆盖最新预览', async () => {
    vi.useFakeTimers()
    const record = makeDraftRecord([product(1)])
    vi.spyOn(templateApi, 'draft').mockResolvedValue(record)
    const previews: ReturnType<typeof deferred<Awaited<ReturnType<typeof templateApi.previewDraft>>>>[] = []
    vi.spyOn(templateApi, 'previewDraft').mockImplementation(() => {
      const d = deferred<Awaited<ReturnType<typeof templateApi.previewDraft>>>()
      previews.push(d)
      return d.promise
    })
    vi.spyOn(templateApi, 'saveDraft').mockImplementation(async (id, revision, draft) => ({
      id, revision: revision + 1, updated: 'now', data: draft,
    }))
    render(<TemplatesWorkspace {...props(fakeStudio(), { view: 'templates', draftId: record.id })} />)
    await act(async () => {
      await Promise.resolve()
      await Promise.resolve()
    })
    await act(async () => {
      await vi.advanceTimersByTimeAsync(420)
    })
    expect(previews.length).toBeGreaterThanOrEqual(1)
    const first = previews[0]
    await act(async () => {
      first.resolve({
        image: 'SU5JVA==', width: 800, height: 800, preview_width: 600, preview_height: 600,
        revision: 1, channel: '1:1', product_id: record.data.products[0].id, text_items: 3,
        render_hash: 'init',
      })
    })
    await act(async () => {
      await Promise.resolve()
    })
    expect(screen.getByAltText(/1:1 主图 预览/)).toBeTruthy()
    // Switch to 3:4 (slow request A), then back to 1:1 (fast request B).
    fireEvent.click(screen.getByRole('button', { name: /查看 3:4 小红书 预览/ }))
    await act(async () => {
      await vi.advanceTimersByTimeAsync(420)
    })
    const callA = previews[previews.length - 1]
    fireEvent.click(screen.getByRole('button', { name: /查看 1:1 主图 预览/ }))
    await act(async () => {
      await vi.advanceTimersByTimeAsync(420)
    })
    const callB = previews[previews.length - 1]
    expect(callB).not.toBe(callA)
    await act(async () => {
      callB.resolve({
        image: 'QkJC', width: 800, height: 800, preview_width: 600, preview_height: 600,
        revision: 1, channel: '1:1', product_id: record.data.products[0].id, text_items: 3,
        render_hash: 'B',
      })
    })
    await act(async () => {
      await Promise.resolve()
    })
    expect(screen.getByAltText(/1:1 主图 预览/).getAttribute('src')).toContain('QkJC')
    await act(async () => {
      callA.resolve({
        image: 'QUFB', width: 800, height: 800, preview_width: 600, preview_height: 600,
        revision: 1, channel: '3:4', product_id: record.data.products[0].id, text_items: 3,
        render_hash: 'A',
      })
    })
    await act(async () => {
      await Promise.resolve()
    })
    expect((screen.getByAltText(/1:1 主图 预览/)).getAttribute('src')).toContain('QkJC')
  })
})

describe('审查返工：锁定原片交互', () => {
  it('锁定原片不进入改字表单，明确说明锁定原因并可回原批次或新建样板草稿', async () => {
    const id = uid(60)
    const locked = candidate(1, id, {
      editable: false,
      locked_reason: '来自批量任务的原片，按原样保留像素，不套用通用版式或叠加文字',
    })
    const sel = makeSelection({ id, source_kind: 'batch_job', job_id: uid(70), candidates: [locked] })
    vi.spyOn(templateApi, 'editPreview').mockResolvedValue({
      image: 'iVBORw0KGgo=', width: 800, height: 800, preview_width: 600, preview_height: 600,
      channel: '1:1', candidate_id: locked.id, text_items: 0, render_hash: 'h',
    })
    vi.spyOn(templateApi, 'syncSelection').mockResolvedValue(sel)
    vi.spyOn(templateApi, 'selection').mockResolvedValue(sel)
    vi.spyOn(templateApi, 'exports').mockResolvedValue([])
    const s = fakeStudio()
    render(<SelectionWorkspace {...props(s, { view: 'selection', selectionId: id })} />)
    await screen.findByRole('heading', { name: '活动主图 · 选稿' })
    expect(screen.getByText('锁定原片 · 保留原样与原像素')).toBeTruthy()
    expect(screen.getByText(/来自批量任务的原片/)).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: /查看锁定说明/ }))
    expect(screen.getByText('锁定原片，不提供改字或换图')).toBeTruthy()
    expect(screen.queryByLabelText('编辑价格')).toBeNull()
    expect(screen.queryByLabelText('替换选稿成片图片')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: '从项目素材库新建样板草稿' }))
    expect(s.showWork).toHaveBeenCalledWith({ view: 'templates', cross: true })
    fireEvent.click(screen.getByRole('tab', { name: '选稿' }))
    fireEvent.click(screen.getByRole('button', { name: '返回原批次修改' }))
    expect(s.showWork).toHaveBeenCalledWith(undefined)
    expect(s.setPage).toHaveBeenCalledWith('batch')
  })
})

describe('第三轮返工：写入器在途与基线', () => {
  const c1 = uid(201)
  const c2 = uid(202)
  const d1 = { candidate_id: c1, status: 'approved' as const, note: '' }
  const d2 = { candidate_id: c2, status: 'rejected' as const, note: '' }

  it('选稿在途+后点都写入本地备份；首笔成功更新余下修改基线，第二笔在途可按新版本恢复', async () => {
    vi.useFakeTimers()
    const id = uid(60)
    const writer = new SelectionWriter(() => {}, () => {})
    writer.adopt(id, 1)
    const first = deferred<SelectionDetail>()
    const second = deferred<SelectionDetail>()
    const calls: { rev: number; batch: unknown[] }[] = []
    vi.spyOn(templateApi, 'saveDecisions').mockImplementation((_sid, revision, decisions) => {
      calls.push({ rev: revision, batch: decisions })
      return calls.length === 1 ? first.promise : second.promise
    })
    writer.queue([d1])
    const flush = writer.flush()
    await Promise.resolve()
    await Promise.resolve()
    expect(calls.length).toBe(1)
    expect(calls[0].rev).toBe(1)
    // Second edit arrives while first request is still in flight.
    writer.queue([d2])
    let backup = JSON.parse(localStorage.getItem('mira.selectionPending.' + id)!) as {
      base: number
      pending: { candidate_id: string; status: string }[]
    }
    expect(backup.base).toBe(1)
    expect(backup.pending.map((d) => [d.candidate_id, d.status])).toEqual([
      [c1, 'approved'],
      [c2, 'rejected'],
    ])
    // Reopen at revision 1 while first is in flight: both decisions survive.
    const reopened1 = new SelectionWriter(() => {}, () => {})
    reopened1.adopt(id, 1)
    expect(reopened1.restorePending(1)).toEqual([d1, d2])
    // First succeeds at revision 2; second is sent at revision 2 and still in flight.
    first.resolve(makeSelection({ id, revision: 2 }))
    for (let i = 0; i < 6; i++) await Promise.resolve()
    expect(calls.length).toBe(2)
    expect(calls[1].rev).toBe(2)
    expect(calls[1].batch).toEqual([d2])
    backup = JSON.parse(localStorage.getItem('mira.selectionPending.' + id)!) as typeof backup
    expect(backup.base).toBe(2)
    expect(backup.pending).toEqual([d2])
    const reopened2 = new SelectionWriter(() => {}, () => {})
    reopened2.adopt(id, 2)
    expect(reopened2.restorePending(2)).toEqual([d2])
    // Stale base never overwrites a different server revision.
    const reopened3 = new SelectionWriter(() => {}, () => {})
    reopened3.adopt(id, 3)
    expect(reopened3.restorePending(3)).toEqual([])
    expect(localStorage.getItem('mira.selectionPending.' + id)).toBeNull()
    // Finish: all succeeded -> backup removed and dirty false.
    localStorage.setItem(
      'mira.selectionPending.' + id,
      JSON.stringify({ base: 2, pending: [d2] }),
    )
    second.resolve(makeSelection({ id, revision: 3 }))
    await flush
    expect(writer.revision).toBe(3)
    expect(writer.dirty).toBe(false)
    expect(localStorage.getItem('mira.selectionPending.' + id)).toBeNull()
  })

  it('模板草稿首笔成功后把在途/后点 89 的备份基线更新到 2，重开不被当旧状态丢弃', async () => {
    vi.useFakeTimers()
    const record = makeDraftRecord([product(1)])
    const draft77 = cloneDraft(record.data)
    draft77.products[0].price = '77'
    const draft89 = cloneDraft(record.data)
    draft89.products[0].price = '89'
    const writer = new TemplateDraftWriter(() => {})
    writer.adopt(record.id, 1, record.data)
    const first = deferred<Awaited<ReturnType<typeof templateApi.saveDraft>>>()
    const second = deferred<Awaited<ReturnType<typeof templateApi.saveDraft>>>()
    const calls: { rev: number; price: string }[] = []
    vi.spyOn(templateApi, 'saveDraft').mockImplementation((_id, revision, draft) => {
      calls.push({ rev: revision, price: draft.products[0].price })
      return calls.length === 1 ? first.promise : second.promise
    })
    writer.queue(draft77)
    const flush = writer.flush()
    await Promise.resolve()
    await Promise.resolve()
    expect(calls).toEqual([{ rev: 1, price: '77' }])
    // User edits 77 -> 89 while 77 is still in flight.
    writer.queue(draft89)
    let backup = JSON.parse(localStorage.getItem('mira.templateDraft.' + record.id)!) as {
      base: number
      draft: TemplateDraft
    }
    expect(backup.base).toBe(1)
    expect(backup.draft.products[0].price).toBe('89')
    first.resolve({ id: record.id, revision: 2, updated: 'now', data: draft77 })
    for (let i = 0; i < 6; i++) await Promise.resolve()
    expect(calls).toEqual([
      { rev: 1, price: '77' },
      { rev: 2, price: '89' },
    ])
    backup = JSON.parse(localStorage.getItem('mira.templateDraft.' + record.id)!) as typeof backup
    expect(backup.base).toBe(2)
    expect(backup.draft.products[0].price).toBe('89')
    // Reopening reads the local backup before adopting the server revision.
    const reader = new TemplateDraftWriter(() => {})
    const restored = reader.restoreBackup(record.id)
    expect(restored?.base).toBe(2)
    expect(restored?.draft.products[0].price).toBe('89')
    reader.adopt(record.id, 2, record.data)
    expect(localStorage.getItem('mira.templateDraft.' + record.id)).toBeNull()
    second.resolve({ id: record.id, revision: 3, updated: 'now', data: draft89 })
    await flush
    expect(writer.revision).toBe(3)
    expect(writer.dirty).toBe(false)
    expect(localStorage.getItem('mira.templateDraft.' + record.id)).toBeNull()
  })

  it('写入失败保留最新待存修改且重试使用原基线，冲突保留备份不覆盖', async () => {
    vi.useFakeTimers()
    const record = makeDraftRecord([product(1)])
    const draft77 = cloneDraft(record.data)
    draft77.products[0].price = '77'
    const draft89 = cloneDraft(record.data)
    draft89.products[0].price = '89'
    const writer = new TemplateDraftWriter(() => {})
    writer.adopt(record.id, 1, record.data)
    const first = deferred<Awaited<ReturnType<typeof templateApi.saveDraft>>>()
    const second = deferred<Awaited<ReturnType<typeof templateApi.saveDraft>>>()
    const save = vi
      .spyOn(templateApi, 'saveDraft')
      .mockImplementationOnce(() => first.promise)
      .mockImplementationOnce(() => second.promise)
    writer.queue(draft77)
    const flush = writer.flush().catch((e) => e)
    await Promise.resolve()
    writer.queue(draft89)
    first.reject(new Error('离线'))
    const err = await flush
    expect(String(err)).toContain('离线')
    expect(writer.dirty).toBe(true)
    const backup = JSON.parse(localStorage.getItem('mira.templateDraft.' + record.id)!) as {
      base: number
      draft: TemplateDraft
    }
    expect(backup.base).toBe(1)
    expect(backup.draft.products[0].price).toBe('89')
    // Retry sends latest draft at base 1; conflict keeps local backup.
    second.reject(new StudioError('REVISION_CONFLICT', '另一窗口更新'))
    await writer.flush().catch(() => {})
    expect(save).toHaveBeenCalledTimes(2)
    expect(save.mock.calls[1][1]).toBe(1)
    expect(save.mock.calls[1][2].products[0].price).toBe('89')
    expect(writer.isConflict).toBe(true)
    expect(localStorage.getItem('mira.templateDraft.' + record.id)).toContain('"89"')
  })
})

describe('第三轮返工：选稿翻页守卫与编辑预览', () => {
  function mount(over: Partial<SelectionDetail> = {}) {
    const preview = vi.spyOn(templateApi, 'editPreview').mockResolvedValue({
      image: 'iVBORw0KGgo=', width: 800, height: 800, preview_width: 600, preview_height: 600,
      channel: '1:1', candidate_id: uid(201), text_items: 3, render_hash: 'h',
    })
    const sel = makeSelection(over)
    const save = vi.spyOn(templateApi, 'saveDecisions').mockResolvedValue(sel)
    vi.spyOn(templateApi, 'syncSelection').mockResolvedValue(sel)
    vi.spyOn(templateApi, 'selection').mockResolvedValue(sel)
    vi.spyOn(templateApi, 'exports').mockResolvedValue([])
    const s = fakeStudio()
    render(<SelectionWorkspace {...props(s, { view: 'selection', selectionId: sel.id })} />)
    return { sel, save, s, preview }
  }

  it('编辑后点下一张：保存并继续只确认一次并跳到第 4 张；放弃也能继续', async () => {
    const id = uid(60)
    const candidates = [
      candidate(1, id),
      candidate(2, id),
      candidate(3, id, { status: 'needs_revision', price: '199' }),
      candidate(4, id),
    ]
    const sel = makeSelection({ id, candidates })
    const editMock = vi.spyOn(templateApi, 'editSelection').mockImplementation(async (_sid, body) => {
      const b = body as { revision: number; candidate_id: string; fields?: { price?: string } }
      const next = candidates.map((c) =>
        c.id === b.candidate_id
          ? { ...c, price: b.fields?.price ?? c.price, status: 'unselected' as const, update_note: '成片已更新，请重新核对' }
          : c,
      )
      return { ...sel, revision: b.revision + 1, candidates: next, counts: countStatuses(next) }
    })
    const { save } = mount({ id, candidates: sel.candidates })
    await screen.findByRole('heading', { name: '活动主图 · 选稿' })
    fireEvent.click(screen.getByRole('button', { name: /查看第 3 张/ }))
    expect(within(screen.getByLabelText('选稿与编辑')).getByText('活动商品3')).toBeTruthy()
    fireEvent.click(screen.getByRole('tab', { name: '编辑' }))
    fireEvent.change(screen.getByLabelText('编辑价格'), { target: { value: '188' } })
    fireEvent.click(screen.getByRole('button', { name: '下一张' }))
    let confirm = await screen.findByRole('alertdialog', { name: '未保存的编辑修改' })
    fireEvent.click(within(confirm).getByRole('button', { name: '保存并继续' }))
    await waitFor(() => expect(editMock).toHaveBeenCalledTimes(1))
    expect(editMock.mock.calls[0][1]).toMatchObject({
      revision: 1, candidate_id: candidates[2].id, fields: { price: '188' },
    })
    await waitFor(() => expect(screen.queryByRole('alertdialog', { name: '未保存的编辑修改' })).toBeNull())
    await waitFor(() =>
      expect(within(screen.getByLabelText('选稿与编辑')).getByText('活动商品4')).toBeTruthy(),
    )
    expect(screen.getByRole('tab', { name: '选稿' }).getAttribute('aria-selected')).toBe('true')
    // No recursion: confirm stays closed and only one save happened.
    expect(screen.queryByRole('alertdialog', { name: '未保存的编辑修改' })).toBeNull()
    expect(editMock).toHaveBeenCalledTimes(1)
    // Discard path: edit candidate 4, trigger next/guard, discard -> switch immediately without save.
    fireEvent.click(screen.getByRole('tab', { name: '编辑' }))
    fireEvent.change(screen.getByLabelText('编辑价格'), { target: { value: '77' } })
    fireEvent.keyDown(screen.getByRole('dialog', { name: '批量选稿' }), { key: 'ArrowLeft' })
    confirm = await screen.findByRole('alertdialog', { name: '未保存的编辑修改' })
    fireEvent.click(within(confirm).getByRole('button', { name: '放弃修改并继续' }))
    await waitFor(() =>
      expect(within(screen.getByLabelText('选稿与编辑')).getByText('活动商品3')).toBeTruthy(),
    )
    expect(editMock).toHaveBeenCalledTimes(1)
    expect(save).not.toHaveBeenCalled()
  })

  it('保存并继续失败时留在当前编辑页显示错误，不跳下一张', async () => {
    const id = uid(60)
    const candidates = [
      candidate(1, id),
      candidate(2, id, { status: 'needs_revision', price: '199' }),
      candidate(3, id),
    ]
    const editMock = vi
      .spyOn(templateApi, 'editSelection')
      .mockRejectedValue(new StudioError('TEXT_OVERFLOW', '文字超出文本框，请缩短文案'))
    mount({ id, candidates })
    await screen.findByRole('heading', { name: '活动主图 · 选稿' })
    fireEvent.click(screen.getByRole('button', { name: /查看第 2 张/ }))
    fireEvent.click(screen.getByRole('tab', { name: '编辑' }))
    fireEvent.change(screen.getByLabelText('编辑价格'), { target: { value: '188' } })
    fireEvent.click(screen.getByRole('button', { name: '下一张' }))
    const confirm = await screen.findByRole('alertdialog', { name: '未保存的编辑修改' })
    fireEvent.click(within(confirm).getByRole('button', { name: '保存并继续' }))
    await waitFor(() => expect(editMock).toHaveBeenCalled())
    expect(await screen.findByRole('alert')).toBeTruthy()
    expect(screen.getByText(/文字超出文本框/)).toBeTruthy()
    expect(screen.getByRole('tab', { name: '编辑' }).getAttribute('aria-selected')).toBe('true')
    expect((screen.getByLabelText('编辑价格') as HTMLInputElement).value).toBe('188')
    expect(screen.getAllByText(/2\. 活动商品2/).length).toBeGreaterThan(0)
  })

  it('未保存编辑时导出与存为新样板被拦截；中央显示未保存新预览并可对比原稿/报错', async () => {
    const id = uid(60)
    const approved = candidate(1, id, { status: 'approved', price: '199' })
    const editMock = vi.spyOn(templateApi, 'editSelection')
    const check = vi.spyOn(templateApi, 'exportCheck')
    const preview = vi
      .spyOn(templateApi, 'editPreview')
      .mockResolvedValueOnce({
        image: 'TkVX', width: 800, height: 800, preview_width: 600, preview_height: 600,
        channel: '1:1', candidate_id: approved.id, text_items: 3, render_hash: 'new',
      })
    const sel = makeSelection({ id, candidates: [approved] })
    vi.spyOn(templateApi, 'saveDecisions').mockResolvedValue(sel)
    vi.spyOn(templateApi, 'syncSelection').mockResolvedValue(sel)
    vi.spyOn(templateApi, 'selection').mockResolvedValue(sel)
    vi.spyOn(templateApi, 'exports').mockResolvedValue([])
    render(<SelectionWorkspace {...props(fakeStudio(), { view: 'selection', selectionId: id })} />)
    await screen.findByRole('heading', { name: '活动主图 · 选稿' })
    fireEvent.click(screen.getByRole('tab', { name: '编辑' }))
    await waitFor(() => expect(preview).toHaveBeenCalled(), { timeout: 1200 })
    const liveImg = await screen.findByRole('img', { name: '预览 · 未保存' })
    expect(liveImg.getAttribute('src')).toContain('TkVX')
    expect(screen.getAllByRole('img', { name: '预览 · 未保存' })).toHaveLength(1)
    // Compare original via click toggle.
    fireEvent.click(screen.getByRole('button', { name: '对比原稿' }))
    expect(await screen.findByRole('img', { name: '原稿成片' })).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: '看新预览' }))
    expect(await screen.findByRole('img', { name: '预览 · 未保存' })).toBeTruthy()
    // Unsaved edit disables stale export/save-as-template actions.
    fireEvent.change(screen.getByLabelText('编辑价格'), { target: { value: '219' } })
    const exportBtn = screen.getByRole('button', { name: '导出通过稿' }) as HTMLButtonElement
    const templateBtn = screen.getByRole('button', { name: /存为新样板/ }) as HTMLButtonElement
    expect(exportBtn.disabled).toBe(true)
    expect(templateBtn.disabled).toBe(true)
    fireEvent.click(exportBtn)
    fireEvent.click(templateBtn)
    expect(check).not.toHaveBeenCalled()
    expect(screen.queryByRole('dialog', { name: '导出核对与确认' })).toBeNull()
    expect(screen.queryByRole('dialog', { name: '存为样板' })).toBeNull()
    expect(editMock).not.toHaveBeenCalled()
    // Invalid edit shows a clear center error instead of stale/fake preview.
    preview.mockRejectedValueOnce(new StudioError('TEXT_OVERFLOW', '商品「活动商品1」标题超出文本框'))
    fireEvent.change(screen.getByLabelText('编辑价格'), { target: { value: '229' } })
    await waitFor(
      () => expect(screen.getByText('当前编辑无法生成预览')).toBeTruthy(),
      { timeout: 1500 },
    )
    expect(screen.getByText(/商品「活动商品1」标题超出文本框/)).toBeTruthy()
    expect(screen.queryByRole('img', { name: '预览 · 未保存' })).toBeNull()
  })
})

describe('第三轮返工：画板文案偏移、品牌恢复、草稿离开与流水', () => {
  const brand = {
    brand_name: '青屿', slogan: '自然之选', primary_color: '#336699',
    text_color: '#fefefe', price_prefix: '¥', font_family: 'pingfang' as const,
  }
  function localPreview(_draftId: string, draft: TemplateDraft) {
    const p = draft.products[0]
    const ch = draft.channels[0]
    return {
      image: 'iVBORw0KGgo=', width: channelDims(ch)[0], height: channelDims(ch)[1],
      preview_width: 600, preview_height: 600, revision: 1, channel: ch,
      product_id: p.id, text_items: 3, render_hash: 'r',
    }
  }
  function captionBoard(over: Record<string, unknown> = {}) {
    return {
      x: 0.5, y: 0.5, zoom: 1, fill: 'cover', paper: '#ffffff', veil: 'none',
      size: 6, ink: '#112233', autoInk: false, tx: 0.08, ty: 0.12,
      caption: '旧款独有规格',
      items: [
        {
          id: 'title-1', name: '主标题', text: '旧主标题', x: 0.08, y: 0.065, w: 0.7, h: 0.0782,
          size: 0.07, angle: 0, color: '#1b2f45', font: '宋体', align: 'left', tracking: 0,
          leading: 1.1, bold: false, shadow: false, outline: false, hidden: false,
        },
      ],
      ...over,
    }
  }
  function captionEdition(boards: Record<string, unknown>) {
    return { boards, zones: [], strokes: [] } as unknown as Parameters<typeof snapshotFromEdition>[0]
  }

  it('独立画板文案按项目文字行数/showText/换行/bottom 保留原行偏移，不带入旧项目文案；多尺寸各保留构图', () => {
    const snap1 = snapshotFromEdition(
      captionEdition({ '1:1': captionBoard() }),
      ['1:1'],
      '1:1',
      { projectTextLines: 1 },
    )
    const b = snap1.boards['1:1']
    const caption = b.items.find((it) => it.name === '独立画板文案')!
    // 800: font=48, lineH=61.44, one old project line before caption -> top 96 + 61.44
    expect(caption.y).toBeCloseTo((96 + 48 * 1.28) / 800, 4)
    expect(caption.y).toBeGreaterThan(0.19)
    expect(caption.x).toBe(0.08)
    expect(caption.size).toBeCloseTo(0.06, 4)
    expect(caption.color).toBe('#112233')
    expect(caption.role).toBe('selling')
    expect(caption.sample_text).toBe('旧款独有规格')
    expect(b.items.some((it) => it.sample_text.includes('项目旧文案'))).toBe(false)
    // Project text disabled or zero project lines: original ty is kept.
    const snap0 = snapshotFromEdition(
      captionEdition({ '1:1': captionBoard() }),
      ['1:1'],
      '1:1',
      { projectTextLines: 0 },
    )
    expect(snap0.boards['1:1'].items.find((it) => it.name === '独立画板文案')!.y).toBeCloseTo(0.12, 4)
    // Bottom constraint with multi-line caption + old project line shifts up so caption stays on canvas.
    const multi = snapshotFromEdition(
      captionEdition({ '1:1': captionBoard({ caption: '第一行旧规格\n第二行旧规格', ty: 0.9 }) }),
      ['1:1'],
      '1:1',
      { projectTextLines: 1 },
    )
    const mc = multi.boards['1:1'].items.find((it) => it.name === '独立画板文案')!
    expect(mc.y + mc.h).toBeLessThanOrEqual(1.001)
    expect(mc.y).toBeLessThan(0.9)
    // Multi-size keeps the same role and each board's own geometry/offset.
    const multiSize = snapshotFromEdition(
      captionEdition({
        '1:1': captionBoard(),
        '3:4': captionBoard({ size: 8, ty: 0.1, tx: 0.12 }),
      }),
      ['1:1', '3:4'],
      '1:1',
      { projectTextLines: 1 },
    )
    const c1 = multiSize.boards['1:1'].items.find((it) => it.name === '独立画板文案')!
    const c34 = multiSize.boards['3:4'].items.find((it) => it.name === '独立画板文案')!
    expect(c1.role).toBe('selling')
    expect(c34.role).toBe('selling')
    expect(c34.x).toBe(0.12)
    expect(c34.size).toBeCloseTo(0.08, 4)
    // 3:4 font = min(1080,1440)*.08=86.4, lineH=110.592, top=min(1440-221.184,144)=144
    expect(c34.y).toBeCloseTo((144 + 86.4 * 1.28) / 1440, 4)
    expect(c34.y).not.toBeCloseTo(c1.y, 4)
  })

  it('存为样板对话框按项目可见文字层计算偏移并提示旧文字未带入', async () => {
    const preview = vi.spyOn(templateApi, 'previewTemplate').mockResolvedValue({
      image: 'iVBORw0KGgo=', width: 800, height: 800, preview_width: 780, preview_height: 780,
      cover_channel: '1:1',
    })
    const base = fakeStudio()
    const studio = {
      ...base,
      data: {
        info: { name: '我的项目' },
        layers: [
          { visible: true, layer_type: 'text', text_content: '项目旧文案' },
          { visible: false, layer_type: 'text', text_content: '隐藏旧文案' },
          { visible: true, layer_type: 'text', text_content: '第二行项目文案' },
        ],
      },
      writer: {
        current: {
          editions: {
            [uid(9)]: {
              boards: { '1:1': captionBoard(), '3:4': captionBoard() },
              zones: [],
              strokes: [],
              showText: true,
            },
          },
        },
      },
    } as unknown as Studio
    render(<SaveTemplateDialog s={studio} close={vi.fn()} />)
    await waitFor(() => expect(preview).toHaveBeenCalled(), { timeout: 1500 })
    const body = preview.mock.calls.at(-1)![0] as { snapshot: TemplateSnapshot }
    const cap = body.snapshot.boards['1:1'].items.find((it) => it.name === '独立画板文案')!
    expect(cap.y).toBeCloseTo((96 + 2 * 48 * 1.28) / 800, 4)
    expect(screen.getByText(/检测到 2 行项目旧文字未带入新商品/)).toBeTruthy()
  })

  it('品牌恢复只还原颜色与未改动的品牌层，保留新增尺寸、后来调整的构图和自定义层', async () => {
    vi.useFakeTimers()
    const snap = tSnap(['1:1'])
    snap.brand = brand
    const tpl = tSummary({ id: uid(1), name: '品牌样板', brand_included: true })
    const original = initialBoardFromTemplate(snap, '1:1')
    const record = makeDraftRecord([product(1, { boards: { '1:1': original } })], {
      templates: { [tpl.id]: { template_id: tpl.id, name: tpl.name, snapshot: snap } },
    })
    vi.spyOn(templateApi, 'draft').mockResolvedValue(record)
    vi.spyOn(templateApi, 'templates').mockResolvedValue([tpl, ...builtins()])
    vi.spyOn(templateApi, 'template').mockResolvedValue({ ...tpl, snapshot: snap, cover_url: '/cover' })
    const previewDraft = vi.spyOn(templateApi, 'previewDraft').mockResolvedValue({
      image: 'iVBORw0KGgo=', width: 800, height: 800, preview_width: 600, preview_height: 600,
      revision: 1, channel: '1:1', product_id: record.data.products[0].id, text_items: 3,
      render_hash: 'r',
    })
    const saveDraft = vi.spyOn(templateApi, 'saveDraft').mockImplementation(async (id, revision, draft) => {
      templateDraftSchema.parse(draft)
      return { id, revision: revision + 1, updated: 'now', data: draft }
    })
    render(<TemplatesWorkspace {...props(fakeStudio(), { view: 'templates', draftId: record.id })} />)
    await act(async () => {
      await Promise.resolve()
      await Promise.resolve()
    })
    fireEvent.click(screen.getByRole('button', { name: '应用品牌色' }))
    await act(async () => {
      await vi.advanceTimersByTimeAsync(420)
    })
    let saved = saveDraft.mock.calls.at(-1)![2].products[0]
    expect(saved.boards['1:1'].paper).toBe('#336699')
    // User adjusts composition on 1:1 after brand apply.
    fireEvent.change(screen.getByLabelText('缩放'), { target: { value: '150' } })
    // Then adds a new channel (auto-switches preview) and a custom layer on 3:4.
    fireEvent.click(screen.getByLabelText('选择输出尺寸 3:4 小红书'))
    fireEvent.change(screen.getByLabelText('添加文字类型'), { target: { value: 'custom' } })
    fireEvent.click(screen.getByRole('button', { name: /添加文字层/ }))
    await act(async () => {
      await vi.advanceTimersByTimeAsync(420)
    })
    let savedDraft = saveDraft.mock.calls.at(-1)![2]
    saved = savedDraft.products[0]
    expect(savedDraft.channels).toEqual(['1:1', '3:4'])
    expect(saved.boards['1:1'].zoom).toBe(1.5)
    const itemsBefore34 = initialBoardFromTemplate(snap, '3:4').items.length
    expect(saved.boards['3:4'].items).toHaveLength(itemsBefore34 + 1)
    const customId = saved.boards['3:4'].items.at(-1)!.id
    // Restore brand: 1:1 colors restored, 1:1 geometry / new 3:4 channel / custom layer stay.
    fireEvent.click(screen.getByRole('button', { name: '恢复品牌应用前' }))
    await act(async () => {
      await vi.advanceTimersByTimeAsync(420)
    })
    savedDraft = saveDraft.mock.calls.at(-1)![2]
    saved = savedDraft.products[0]
    expect(saved.boards['1:1'].paper).toBe(original.paper)
    expect(saved.boards['1:1'].zoom).toBe(1.5)
    expect(saved.boards['3:4'].items).toHaveLength(itemsBefore34 + 1)
    expect(saved.boards['3:4'].items.find((it) => it.id === customId)).toBeTruthy()
    expect(saved.boards['3:4'].paper).not.toBe('#336699')
    expect(saved.brand_backup).toBeUndefined()
    expect(saved.product_name).toBe('商品1')
    expect(templateDraftSchema.parse(savedDraft).products[0].boards['3:4']).toBeTruthy()
    expect(screen.queryByText(/导入新品图片开始换商品/)).toBeNull()
    expect(screen.queryByRole('alert')).toBeNull()
    expect(previewDraft).toHaveBeenCalled()
  })

  it('空品牌不添加空文字层；文字层已满 40 时应用品牌文字被拒绝且原稿保持', async () => {
    vi.useFakeTimers()
    const emptyBrand = { ...brand, brand_name: '', slogan: '' }
    const snap = tSnap(['1:1'])
    snap.brand = emptyBrand
    const tpl = tSummary({ id: uid(1), name: '空品牌样板', brand_included: true })
    const record = makeDraftRecord([product(1, { boards: { '1:1': initialBoardFromTemplate(snap, '1:1') } })], {
      templates: { [tpl.id]: { template_id: tpl.id, name: tpl.name, snapshot: snap } },
    })
    vi.spyOn(templateApi, 'draft').mockResolvedValue(record)
    vi.spyOn(templateApi, 'previewDraft').mockResolvedValue({
      image: 'iVBORw0KGgo=', width: 800, height: 800, preview_width: 600, preview_height: 600,
      revision: 1, channel: '1:1', product_id: record.data.products[0].id, text_items: 3,
      render_hash: 'r',
    })
    const saveDraft = vi.spyOn(templateApi, 'saveDraft').mockImplementation(async (id, revision, draft) => ({
      id, revision: revision + 1, updated: 'now', data: draft,
    }))
    render(<TemplatesWorkspace {...props(fakeStudio(), { view: 'templates', draftId: record.id })} />)
    await act(async () => {
      await Promise.resolve()
      await Promise.resolve()
    })
    fireEvent.click(screen.getByRole('button', { name: '应用品牌文字' }))
    await act(async () => {
      await vi.advanceTimersByTimeAsync(420)
    })
    expect(saveDraft).not.toHaveBeenCalled()
    expect(screen.getByText(/未添加空文字层/)).toBeTruthy()
    cleanup()
    // Full 40 layers: apply brand text must refuse and keep the original draft untouched.
    const fullSnap = tSnap(['1:1'])
    fullSnap.brand = brand
    const fullTpl = tSummary({ id: uid(1), name: '满层样板', brand_included: true })
    const fullBoard = initialBoardFromTemplate(fullSnap, '1:1')
    fullBoard.items = Array.from({ length: 40 }, (_, i) => ({
      ...fullBoard.items[0],
      id: `layer-${i}`,
      role: 'custom' as const,
      name: `自定义层${i}`,
      sample_text: `旧文案${i}`,
    }))
    const fullRecord = makeDraftRecord([product(1, { boards: { '1:1': fullBoard } })], {
      templates: { [fullTpl.id]: { template_id: fullTpl.id, name: fullTpl.name, snapshot: fullSnap } },
    })
    vi.spyOn(templateApi, 'draft').mockResolvedValue(fullRecord)
    vi.spyOn(templateApi, 'previewDraft').mockResolvedValue({
      image: 'iVBORw0KGgo=', width: 800, height: 800, preview_width: 600, preview_height: 600,
      revision: 1, channel: '1:1', product_id: fullRecord.data.products[0].id, text_items: 40,
      render_hash: 'r',
    })
    const saveFull = vi.spyOn(templateApi, 'saveDraft').mockImplementation(async (id, revision, draft) => ({
      id, revision: revision + 1, updated: 'now', data: draft,
    }))
    render(<TemplatesWorkspace {...props(fakeStudio(), { view: 'templates', draftId: fullRecord.id })} />)
    await act(async () => {
      await Promise.resolve()
      await Promise.resolve()
    })
    fireEvent.click(screen.getByRole('button', { name: '应用品牌文字' }))
    await act(async () => {
      await vi.advanceTimersByTimeAsync(420)
    })
    expect(screen.getByText(/最多 40 个；原稿未改动/)).toBeTruthy()
    expect(saveFull).not.toHaveBeenCalled()
    // Original draft can still be saved unchanged except for a user field edit; no brand/slogan layer was added.
    fireEvent.change(screen.getByLabelText('商品名称'), { target: { value: '改名后保存' } })
    await act(async () => {
      await vi.advanceTimersByTimeAsync(420)
    })
    expect(saveFull).toHaveBeenCalled()
    const savedFull = saveFull.mock.calls.at(-1)![2].products[0]
    expect(savedFull.boards['1:1'].items).toHaveLength(40)
    expect(savedFull.boards['1:1'].items.some((it) => it.role === 'brand' || it.name === '品牌口号')).toBe(false)
    expect(savedFull.product_name).toBe('改名后保存')
  })

  it('草稿保存成功后自动刷新列表，返回/关闭等待在途保存；失败/冲突留在草稿并保留修改', async () => {
    vi.useRealTimers()
    let serverData = makeDraftRecord([product(1)]).data
    const record = makeDraftRecord([product(1)])
    let revision = 1
    const draftSummary = () => ({
      id: record.id, revision, updated: '2026-12-27', name: serverData.name,
      template_id: uid(1), template_name: '晨雾白底样板', channels: serverData.channels,
      product_count: serverData.products.length, output_count: 2, preview_key: hex('1'),
    })
    vi.spyOn(templateApi, 'draft').mockImplementation(async () => ({
      id: record.id, revision, updated: 'now', data: serverData,
    }))
    const draftList = vi.spyOn(templateApi, 'drafts').mockImplementation(async () => [draftSummary()])
    vi.spyOn(templateApi, 'previewDraft').mockResolvedValue({
      image: 'iVBORw0KGgo=', width: 800, height: 800, preview_width: 600, preview_height: 600,
      revision: 1, channel: '1:1', product_id: record.data.products[0].id, text_items: 3,
      render_hash: 'r',
    })
    const saveDraft = vi.spyOn(templateApi, 'saveDraft').mockImplementation(async (id, rev, draft) => {
      revision = rev + 1
      serverData = draft
      return { id, revision, updated: 'now', data: draft }
    })
    render(<TemplatesWorkspace {...props(fakeStudio(), { view: 'templates', draftId: record.id })} />)
    await screen.findByLabelText('商品名称')
    const draftsCallsBefore = draftList.mock.calls.length
    fireEvent.change(screen.getByLabelText('草稿名称'), { target: { value: '测试自动保存是否可见' } })
    await waitFor(() => expect(saveDraft).toHaveBeenCalled(), { timeout: 1600 })
    await waitFor(() => expect(draftList.mock.calls.length).toBeGreaterThan(draftsCallsBefore))
    fireEvent.click(screen.getByRole('button', { name: /样板库/ }))
    expect(await screen.findByText('测试自动保存是否可见')).toBeTruthy()
    expect(await screen.findByLabelText('搜索我的样板')).toBeTruthy()
    cleanup()
    // Close during in-flight save waits for flush, then refreshes and closes; nothing lost.
    const rec2 = makeDraftRecord([product(1)])
    vi.spyOn(templateApi, 'draft').mockResolvedValue(rec2)
    vi.spyOn(templateApi, 'previewDraft').mockResolvedValue(localPreview(rec2.id, rec2.data))
    const pendingSave = deferred<Awaited<ReturnType<typeof templateApi.saveDraft>>>()
    const save2 = vi
      .spyOn(templateApi, 'saveDraft')
      .mockImplementationOnce(() => pendingSave.promise)
    const close = vi.fn()
    render(<TemplatesWorkspace {...props(fakeStudio(), { view: 'templates', draftId: rec2.id }, close)} />)
    await screen.findByLabelText('商品名称')
    fireEvent.change(screen.getByLabelText('草稿名称'), { target: { value: '关闭前保存' } })
    await waitFor(() => expect(save2).toHaveBeenCalled(), { timeout: 1600 })
    fireEvent.click(screen.getByRole('button', { name: /样板库/ }))
    // Still in draft while in-flight request is unresolved.
    expect(screen.getByLabelText('草稿名称')).toBeTruthy()
    expect(close).not.toHaveBeenCalled()
    const draftArg = save2.mock.calls[0][2]
    await act(async () => {
      pendingSave.resolve({ id: rec2.id, revision: 2, updated: 'now', data: draftArg })
    })
    await waitFor(() => expect(screen.queryByLabelText('草稿名称')).toBeNull(), { timeout: 1500 })
    expect(await screen.findByLabelText('搜索我的样板')).toBeTruthy()
    cleanup()
    // Failed save blocks leaving and keeps the edited name for retry.
    const rec3 = makeDraftRecord([product(1)])
    vi.spyOn(templateApi, 'draft').mockResolvedValue(rec3)
    vi.spyOn(templateApi, 'previewDraft').mockResolvedValue(localPreview(rec3.id, rec3.data))
    const save3 = vi.spyOn(templateApi, 'saveDraft').mockRejectedValue(new Error('离线保存失败'))
    render(<TemplatesWorkspace {...props(fakeStudio(), { view: 'templates', draftId: rec3.id })} />)
    await screen.findByLabelText('商品名称')
    fireEvent.change(screen.getByLabelText('草稿名称'), { target: { value: '失败后仍保留' } })
    expect(await screen.findByText('保存失败', {}, { timeout: 1600 })).toBeTruthy()
    const callsBeforeLeave = save3.mock.calls.length
    fireEvent.click(screen.getByRole('button', { name: /样板库/ }))
    await waitFor(() => expect(save3.mock.calls.length).toBeGreaterThan(callsBeforeLeave), { timeout: 1000 })
    expect((screen.getByLabelText('草稿名称') as HTMLInputElement).value).toBe('失败后仍保留')
    expect(screen.getByText(/未离开本页|草稿未离开本页/)).toBeTruthy()
    cleanup()
    // Conflict blocks leaving without clearing the local backup.
    const rec4 = makeDraftRecord([product(1)])
    vi.spyOn(templateApi, 'draft').mockResolvedValue(rec4)
    vi.spyOn(templateApi, 'previewDraft').mockResolvedValue(localPreview(rec4.id, rec4.data))
    const save4 = vi
      .spyOn(templateApi, 'saveDraft')
      .mockRejectedValue(new StudioError('REVISION_CONFLICT', '另一窗口已保存新草稿'))
    render(<TemplatesWorkspace {...props(fakeStudio(), { view: 'templates', draftId: rec4.id })} />)
    await screen.findByLabelText('商品名称')
    fireEvent.change(screen.getByLabelText('草稿名称'), { target: { value: '冲突仍保留' } })
    expect(await screen.findByText('草稿冲突', {}, { timeout: 1600 })).toBeTruthy()
    const calls4 = save4.mock.calls.length
    fireEvent.click(screen.getByRole('button', { name: /样板库/ }))
    expect(await screen.findByText(/冲突.*未离开|先处理冲突/)).toBeTruthy()
    expect((screen.getByLabelText('草稿名称') as HTMLInputElement).value).toBe('冲突仍保留')
    expect(save4.mock.calls.length).toBe(calls4)
    expect(localStorage.getItem('mira.templateDraft.' + rec4.id)).toContain('冲突仍保留')
  })

  it('干净已存草稿重开不误报恢复、不写备份也不自增版本', async () => {
    const record = makeDraftRecord([product(1)])
    vi.spyOn(templateApi, 'draft').mockResolvedValue(record)
    vi.spyOn(templateApi, 'previewDraft').mockResolvedValue(localPreview(record.id, record.data))
    const saveDraft = vi.spyOn(templateApi, 'saveDraft')
    render(<TemplatesWorkspace {...props(fakeStudio(), { view: 'templates', draftId: record.id })} />)
    await screen.findByLabelText('商品名称')
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 480))
    })
    expect(screen.queryByText(/已恢复上次未保存/)).toBeNull()
    expect(saveDraft).not.toHaveBeenCalled()
    expect(localStorage.getItem('mira.templateDraft.' + record.id)).toBeNull()
  })
})

describe('第三轮返工：分页可见、懒缩略图、库命名与下载', () => {
  function mountSelection(over: Partial<SelectionDetail> = {}) {
    vi.spyOn(templateApi, 'editPreview').mockResolvedValue({
      image: 'iVBORw0KGgo=', width: 800, height: 800, preview_width: 600, preview_height: 600,
      channel: '1:1', candidate_id: uid(201), text_items: 3, render_hash: 'h',
    })
    const sel = makeSelection(over)
    vi.spyOn(templateApi, 'saveDecisions').mockResolvedValue(sel)
    vi.spyOn(templateApi, 'syncSelection').mockResolvedValue(sel)
    vi.spyOn(templateApi, 'selection').mockResolvedValue(sel)
    vi.spyOn(templateApi, 'exports').mockResolvedValue([])
    render(<SelectionWorkspace {...props(fakeStudio(), { view: 'selection', selectionId: sel.id })} />)
    return sel
  }

  it('分页常驻缩略栏顶部；键盘翻动时只滚左栏列表并高亮当前行，不滚整个弹窗', async () => {
    const id = uid(61)
    const many = Array.from({ length: 65 }, (_, i) =>
      candidate(i + 1, id, {
        product_name: '同款商品', shot: i % 2 ? '场景图' : '主图', channel_key: '1:1',
      }),
    )
    mountSelection({ id, candidates: many })
    await screen.findByRole('heading', { name: '活动主图 · 选稿' })
    const aside = screen.getByLabelText('成片缩略图')
    expect(aside.firstElementChild?.classList.contains('tw-pager')).toBe(true)
    const list = aside.querySelector('ol')!
    expect(list).toBeTruthy()
    // Mock layout geometry to verify manual scroll container adjustment.
    list.getBoundingClientRect = () =>
      ({ top: 0, bottom: 200, left: 0, right: 240, width: 240, height: 200, x: 0, y: 0, toJSON() {} }) as DOMRect
    const rows = list.querySelectorAll('li')
    rows[1].getBoundingClientRect = () =>
      ({ top: 220, bottom: 270, left: 0, right: 240, width: 240, height: 50, x: 0, y: 220, toJSON() {} }) as DOMRect
    const dialog = screen.getByRole('dialog', { name: '批量选稿' })
    fireEvent.keyDown(dialog, { key: 'ArrowRight' })
    await waitFor(() => expect(list.scrollTop).toBeGreaterThan(0))
    expect(aside.scrollTop).toBe(0)
    expect(screen.getAllByTitle(/同款商品/).length).toBeGreaterThan(0)
    // Card prioritises short channel + shot label, not a repeated product name.
    expect(within(screen.getByRole('button', { name: /查看第 2 张/ })).getByText('1:1 · 场景图')).toBeTruthy()
    // Next page pager remains at the top of the same aside and current row is still visible in list.
    fireEvent.click(screen.getByRole('button', { name: '下一页' }))
    expect(await screen.findByText('第 2 / 2 页 · 共 65 张')).toBeTruthy()
    expect(aside.firstElementChild?.classList.contains('tw-pager')).toBe(true)
    expect(screen.getAllByText(/61\. 同款商品/).length).toBeGreaterThan(0)
  })

  it('缩略图进入视口才请求小图接口，大图仍用完整成片文件；锁定提示为中性说明', async () => {
    const callbacks: ((entries: { isIntersecting: boolean }[]) => void)[] = []
    vi.stubGlobal(
      'IntersectionObserver',
      class {
        constructor(cb: (entries: { isIntersecting: boolean }[]) => void) {
          callbacks.push(cb)
        }
        observe() {}
        disconnect() {}
        unobserve() {}
      },
    )
    const id = uid(62)
    const candidates = [candidate(1, id), candidate(2, id)]
    const sel = makeSelection({ id, candidates })
    mountSelection({ id, candidates: sel.candidates })
    await screen.findByRole('heading', { name: '活动主图 · 选稿' })
    vi.mocked(getBlob).mockClear()
    // Before intersection: no candidate thumbnail URL is requested; placeholders are shown.
    expect(
      vi.mocked(getBlob).mock.calls.some((c) => String(c[0]).endsWith('/thumbnail')),
    ).toBe(false)
    expect(document.querySelectorAll('.tw-thumb-placeholder').length).toBe(2)
    await act(async () => {
      callbacks.forEach((cb) => cb([{ isIntersecting: true }]))
    })
    await waitFor(() =>
      expect(
        vi.mocked(getBlob).mock.calls.some((c) => c[0] === candidates[0].thumbnail_url),
      ).toBe(true),
    )
    const urls = vi.mocked(getBlob).mock.calls.map((c) => String(c[0]))
    expect(urls).toContain(candidates[0].thumbnail_url)
    expect(urls).toContain(candidates[1].thumbnail_url)
    // Second candidate's full file is never loaded for the thumbnail list.
    expect(urls).not.toContain(candidates[1].file_url)
    // Locked guide is neutral (role note, not red warn/alert), and edit tab repeats concisely.
    cleanup()
    localStorage.clear()
    const locked = candidate(1, uid(63), { editable: false, locked_reason: '来自批量任务的原片' })
    mountSelection({ id: uid(63), candidates: [locked] })
    await screen.findByRole('heading', { name: '活动主图 · 选稿' })
    const heading = screen.getByText('锁定原片 · 保留原样与原像素')
    const guide = heading.closest('.tw-guide')!
    expect(guide.getAttribute('role')).toBe('note')
    expect(guide.classList.contains('warn')).toBe(false)
    expect(screen.queryByRole('alert')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: /查看锁定说明/ }))
    const editGuide = screen.getByText('锁定原片，不提供改字或换图').closest('.tw-guide')!
    expect(editGuide.classList.contains('warn')).toBe(false)
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('跨项目素材库首行显示可区分的类型/版本与图名，第二行项目与时间，可搜索并带完整标题/aria', async () => {
    const pid = uid(77)
    const mk = (sid: string, code: string, title: string, subtitle: string) => ({
      project_id: pid, project_name: '冬季新品三款', source_type: 'version' as const,
      source_id: sid, kind: 'repair', name: title, title, subtitle, version_code: code,
      width: 800, height: 800, created_at: '2026-12-27',
      preview_url: `/api/v1/projects/${pid}/versions/${sid}/file`,
      thumbnail_url: `/api/v1/studio-batch/templates/library/thumbnail/version/${pid}/${sid}`,
    })
    const v2 = mk(uid(78), 'V02', '原图修复 · V02 · 多规格', '冬季新品三款 · 12-27 10:25')
    const v3 = mk(uid(79), 'V03', '光影融合 · V03 · 冰川水境', '冬季新品三款 · 12-27 10:25')
    const asset = {
      project_id: pid, project_name: '冬季新品三款', source_type: 'asset' as const,
      source_id: uid(80), kind: 'asset', name: '主图.png', title: '主图.png',
      subtitle: '冬季新品三款 · 12-27 10:20', version_code: '', width: 800, height: 800,
      created_at: '2026-12-27', preview_url: `/api/v1/projects/${pid}/assets/${uid(80)}/file`,
      thumbnail_url: `/api/v1/studio-batch/templates/library/thumbnail/asset/${pid}/${uid(80)}`,
    }
    vi.spyOn(templateApi, 'library').mockResolvedValue({ items: [asset, v2, v3], total: 3 })
    render(<TemplatesWorkspace {...props(fakeStudio(), { view: 'templates', cross: true })} />)
    const overlay = await screen.findByRole('dialog', { name: '跨项目选图' })
    expect(await within(overlay).findByText('原图修复 · V02 · 多规格')).toBeTruthy()
    expect(within(overlay).getByText('光影融合 · V03 · 冰川水境')).toBeTruthy()
    const cb2 = within(overlay).getByLabelText(/选择 冬季新品三款 原图修复 · V02 · 多规格 冬季新品三款 · 12-27 10:25/)
    const cb3 = within(overlay).getByLabelText(/选择 冬季新品三款 光影融合 · V03 · 冰川水境 冬季新品三款 · 12-27 10:25/)
    expect(cb2).not.toBe(cb3)
    expect((cb2 as HTMLInputElement).title).toContain('冬季新品三款 · 12-27 10:25')
    const strong = within(overlay).getByText('原图修复 · V02 · 多规格')
    expect(strong.getAttribute('title')).toContain('原图修复 · V02 · 多规格')
    expect(strong.getAttribute('title')).toContain('冬季新品三款 · 12-27 10:25')
    const sub = within(overlay).getAllByText('冬季新品三款 · 12-27 10:25')
    expect(sub.length).toBeGreaterThanOrEqual(2)
    fireEvent.change(within(overlay).getByLabelText('搜索素材库'), { target: { value: 'V03' } })
    expect(within(overlay).queryByText('原图修复 · V02 · 多规格')).toBeNull()
    expect(within(overlay).getByText('光影融合 · V03 · 冰川水境')).toBeTruthy()
  })

  it('样板库卡片尺寸徽章移到图下不压封面，不含重复“个尺寸”文案；空草稿载入示例沿用当前模板与尺寸', async () => {
    render(<TemplatesWorkspace {...props(fakeStudio(), { view: 'templates' })} />)
    expect(await screen.findByText('内置版式 · 内置商品示例图')).toBeTruthy()
    const cover = screen.getByRole('button', { name: /用「留白标题 · 活动主图」换商品/ })
    expect(within(cover).queryByText('1:1')).toBeNull()
    expect(cover.querySelector('.tw-card-sizes')).toBeNull()
    const card = cover.closest('article')!
    expect(within(card).getByText('1:1')).toBeTruthy()
    expect(within(card).getByText('3:4')).toBeTruthy()
    expect(screen.queryByText(/个尺寸/)).toBeNull()
    cleanup()
    // Explicit template draft: example load keeps the chosen template and its channel set.
    const tpl = tSummary({ id: 'builtin-linen', name: '暖阳石台 · 场景主图', builtin: true })
    const snap = tSnap(['1:1', '3:4'])
    const record = makeDraftRecord([], {
      templates: { [tpl.id]: { template_id: tpl.id, name: tpl.name, snapshot: snap } },
    })
    record.data.channels = ['1:1', '3:4']
    vi.spyOn(templateApi, 'draft').mockResolvedValue(record)
    vi.spyOn(templateApi, 'previewDraft').mockResolvedValue(localPreviewFor(record.id, record.data))
    vi.spyOn(templateApi, 'exampleAssets').mockResolvedValue({
      items: [
        {
          key: hex('1'), name: '示例-冰蓝香氛.png', width: 1086, height: 1448, size: 100,
          mime: 'image/png', sku_id: 'EX-01', product_name: '冰蓝香氛',
          selling_point: '清透留香 · 日常通勤', price: '¥199', origin_label: '内置商品示例图 · 透明蓝瓶香水',
        },
        {
          key: hex('2'), name: '示例-暖光白瓶.png', width: 887, height: 887, size: 100,
          mime: 'image/png', sku_id: 'EX-02', product_name: '暖光白瓶',
          selling_point: '温润光泽 · 柔和肌理', price: '¥159', origin_label: '内置商品示例图 · 暖光台面白瓶',
        },
        {
          key: hex('3'), name: '示例-水影白瓶.png', width: 887, height: 887, size: 100,
          mime: 'image/png', sku_id: 'EX-03', product_name: '水影白瓶',
          selling_point: '水感清透 · 轻盈日常', price: '¥229', origin_label: '内置商品示例图 · 水面倒影白瓶',
        },
      ],
    })
    const saveDraft = vi.spyOn(templateApi, 'saveDraft').mockImplementation(async (id, revision, draft) => ({
      id, revision: revision + 1, updated: 'now', data: draft,
    }))
    const createDraft = vi.spyOn(templateApi, 'createDraft')
    render(<TemplatesWorkspace {...props(fakeStudio(), { view: 'templates', draftId: record.id })} />)
    expect(await screen.findByText('用示例试一批')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: /用示例试一批/ }))
    await waitFor(() => expect(saveDraft).toHaveBeenCalled(), { timeout: 1600 })
    expect(createDraft).not.toHaveBeenCalled()
    const last = saveDraft.mock.calls.at(-1)![2]
    expect(last.channels).toEqual(['1:1', '3:4'])
    expect(last.products).toHaveLength(3)
    expect(last.products.every((p) => p.template_id === 'builtin-linen')).toBe(true)
    expect(last.products.map((p) => p.price)).toEqual(['¥199', '¥159', '¥229'])
  })

  it('导出下载桌面端走流式 Tauri 命令（不把整包读进 JS），非法编号直接拒绝', async () => {
    const win = window as unknown as { __TAURI_INTERNALS__?: unknown; isTauri?: boolean }
    const previous = win.__TAURI_INTERNALS__
    const invoke = vi.fn(async () => '选稿-示例-12345678.zip')
    win.__TAURI_INTERNALS__ = { invoke }
    vi.stubGlobal('isTauri', true)
    try {
      const id = uid(400)
      await expect(saveSelectionExport(id, '选稿-示例.zip')).resolves.toContain('选稿-示例-12345678.zip')
      expect(invoke).toHaveBeenCalledWith('download_selection_export', { exportId: id }, undefined)
      expect(vi.mocked(getBlob)).not.toHaveBeenCalledWith(
        '/api/v1/studio-batch/selection-exports/' + id + '/file',
      )
      await expect(saveSelectionExport('../bad', 'x.zip')).rejects.toThrow('导出编号无效')
      expect(invoke).toHaveBeenCalledTimes(1)
    } finally {
      delete win.__TAURI_INTERNALS__
      delete win.isTauri
      if (previous) win.__TAURI_INTERNALS__ = previous
    }
  })
})

function localPreviewFor(_draftId: string, draft: TemplateDraft) {
  const p = draft.products[0]
  const ch = draft.channels[0]
  return {
    image: 'iVBORw0KGgo=', width: channelDims(ch)[0], height: channelDims(ch)[1],
    preview_width: 600, preview_height: 600, revision: 1, channel: ch,
    product_id: p?.id ?? uid(101), text_items: 3, render_hash: 'r',
  }
}

describe('第四轮返工：冲突处理、筛选定位、异步保护、合规分组与固定底栏', () => {
  function mountSel(over: Partial<SelectionDetail> = {}, overrides?: {
    sync?: Promise<SelectionDetail>
    selection?: Promise<SelectionDetail>
  }) {
    const preview = vi.spyOn(templateApi, 'editPreview').mockResolvedValue({
      image: 'iVBORw0KGgo=', width: 800, height: 800, preview_width: 600, preview_height: 600,
      channel: '1:1', candidate_id: uid(201), text_items: 3, render_hash: 'h',
    })
    const sel = makeSelection(over)
    const save = vi.spyOn(templateApi, 'saveDecisions').mockResolvedValue(sel)
    const sync = vi.spyOn(templateApi, 'syncSelection').mockResolvedValue(sel)
    if (overrides?.sync) {
      sync.mockReset()
      sync.mockReturnValue(overrides.sync)
    }
    if (overrides?.sync === undefined && overrides?.selection) {
      // bulk override for simple tests
    }
    const get = vi.spyOn(templateApi, 'selection').mockResolvedValue(sel)
    if (overrides?.selection) {
      get.mockReset()
      get.mockReturnValue(overrides.selection)
    }
    vi.spyOn(templateApi, 'exports').mockResolvedValue([])
    const s = fakeStudio()
    render(<SelectionWorkspace {...props(s, { view: 'selection', selectionId: sel.id })} />)
    return { sel, save, sync, get, s, preview }
  }

  it('双窗导出冲突：显示可用的载入最新选稿，不按旧编号自动重试，载入后按最新结论禁用导出', async () => {
    const id = uid(60)
    const approved = candidate(1, id, { status: 'approved' })
    const sel = makeSelection({ id, candidates: [approved] })
    const latest = makeSelection({
      id,
      revision: 2,
      candidates: [{ ...approved, status: 'rejected' }],
    })
    const { get, s } = mountSel({ ...sel }, { selection: Promise.resolve(latest) })
    const check = vi.spyOn(templateApi, 'exportCheck').mockResolvedValue(
      makeExportCheck({
        selection_id: id,
        revision: 1,
        approved_count: 1,
        file_count: 1,
        items: [
          {
            candidate_id: approved.id, index: 1, sku_id: approved.sku_id,
            product_name: approved.product_name, shot: approved.shot, channel_key: '1:1',
            width: 800, height: 800, filename: '01-SKU-1-活动主图样板-1x1-800x800.png',
            sha256: 'x'.repeat(64),
          },
        ],
      }),
    )
    const exportMock = vi
      .spyOn(templateApi, 'exportSelection')
      .mockRejectedValue(new StudioError('REVISION_CONFLICT', '选稿结论已更新，请重新核对待导出清单'))
    await screen.findByRole('heading', { name: '活动主图 · 选稿' })
    fireEvent.click(screen.getByRole('button', { name: '导出通过稿' }))
    const dialog = await screen.findByRole('dialog', { name: '导出核对与确认' })
    fireEvent.click(within(dialog).getByLabelText('确认导出清单'))
    fireEvent.click(within(dialog).getByRole('button', { name: /确认导出 ZIP/ }))
    await waitFor(() => expect(exportMock).toHaveBeenCalledTimes(1))
    expect(check).toHaveBeenCalledTimes(1)
    // No dead same-id retry and no misleading network-retry copy on version conflict.
    expect(within(dialog).queryByRole('button', { name: /重试导出/ })).toBeNull()
    expect(within(dialog).queryByText(/若网络中断/)).toBeNull()
    expect(within(dialog).getByText(/请重新核对待导出清单/)).toBeTruthy()
    expect(within(dialog).getByText(/请点击「载入最新选稿」/)).toBeTruthy()
    expect(localStorage.getItem('mira.selectionExport.' + id)).toBeNull()
    const reload = within(dialog).getByRole('button', { name: '载入最新选稿' })
    fireEvent.click(reload)
    await waitFor(() => expect(get).toHaveBeenCalledWith(id))
    await waitFor(() => expect(screen.queryByRole('dialog', { name: '导出核对与确认' })).toBeNull())
    await waitFor(() => expect(screen.getByRole('button', { name: '淘汰 1' })).toBeTruthy())
    expect(screen.getByRole('button', { name: '通过 0' })).toBeTruthy()
    expect((screen.getByRole('button', { name: '导出通过稿' }) as HTMLButtonElement).disabled).toBe(true)
    expect(screen.queryByText(/不会自动覆盖或重试/)).toBeNull()
    expect(exportMock).toHaveBeenCalledTimes(1)
    expect(s.setPage).not.toHaveBeenCalled()
  })

  it('编辑保存遇到版本冲突：错误区提供载入最新选稿，点击后放弃过期编辑并载入最新结论，不自动重试保存', async () => {
    const id = uid(60)
    const cand = candidate(1, id, { price: '19', status: 'unselected' })
    const sel = makeSelection({ id, candidates: [cand] })
    const latest = makeSelection({
      id,
      revision: 2,
      candidates: [{ ...cand, price: '55', status: 'unselected' }],
    })
    const { get } = mountSel({ ...sel }, { selection: Promise.resolve(latest) })
    const editMock = vi
      .spyOn(templateApi, 'editSelection')
      .mockRejectedValue(new StudioError('REVISION_CONFLICT', '选稿结论已在另一窗口更新，请重新载入后再编辑'))
    await screen.findByRole('heading', { name: '活动主图 · 选稿' })
    fireEvent.click(screen.getByRole('tab', { name: '编辑' }))
    fireEvent.change(screen.getByLabelText('编辑价格'), { target: { value: '99' } })
    fireEvent.click(screen.getByRole('button', { name: /保存修改并回到选稿/ }))
    await waitFor(() => expect(editMock).toHaveBeenCalledTimes(1))
    const alert = await screen.findByRole('alert')
    expect(within(alert).getByText(/另一窗口更新/)).toBeTruthy()
    const action = within(alert).getByRole('button', { name: '载入最新选稿' })
    fireEvent.click(action)
    const confirmDialog = await screen.findByRole('alertdialog', {
      name: '载入最新会丢弃本地修改',
    })
    expect(within(confirmDialog).getByText(/未保存编辑/)).toBeTruthy()
    expect(within(confirmDialog).queryByRole('button', { name: /保存并继续/ })).toBeNull()
    fireEvent.click(within(confirmDialog).getByRole('button', { name: '放弃本地修改并载入' }))
    await waitFor(() => expect(get).toHaveBeenCalledWith(id))
    await waitFor(() => expect(screen.queryByLabelText('编辑价格')).toBeNull())
    expect(screen.getByRole('tab', { name: '选稿' }).getAttribute('aria-selected')).toBe('true')
    fireEvent.click(screen.getByRole('tab', { name: '编辑' }))
    expect((screen.getByLabelText('编辑价格') as HTMLInputElement).value).toBe('55')
    expect(screen.queryByText(/不会自动覆盖或重试/)).toBeNull()
    expect(editMock).toHaveBeenCalledTimes(1)
  })

  it('草稿版本变化导致的导出冲突提供“回到最新草稿”并跳转到该草稿，不自动重试', async () => {
    const id = uid(60)
    const draftId = uid(50)
    const cand = candidate(1, id, { status: 'approved' })
    const sel = makeSelection({
      id, source_kind: 'template_draft', draft_id: draftId, job_id: null, candidates: [cand],
    })
    const s = fakeStudio()
    vi.spyOn(templateApi, 'editPreview').mockResolvedValue({
      image: 'iVBORw0KGgo=', width: 800, height: 800, preview_width: 600, preview_height: 600,
      channel: '1:1', candidate_id: cand.id, text_items: 3, render_hash: 'h',
    })
    vi.spyOn(templateApi, 'saveDecisions').mockResolvedValue(sel)
    vi.spyOn(templateApi, 'syncSelection').mockResolvedValue(sel)
    vi.spyOn(templateApi, 'selection').mockResolvedValue(sel)
    const draftRecord = makeDraftRecord([product(1)])
    draftRecord.id = draftId
    const getDraft = vi.spyOn(templateApi, 'draft').mockResolvedValue(draftRecord)
    vi.spyOn(templateApi, 'exports').mockResolvedValue([])
    vi.spyOn(templateApi, 'exportCheck').mockResolvedValue(
      makeExportCheck({
        selection_id: id, revision: 1, approved_count: 1, file_count: 1,
        items: [{
          candidate_id: cand.id, index: 1, sku_id: cand.sku_id, product_name: cand.product_name,
          shot: cand.shot, channel_key: '1:1', width: 800, height: 800,
          filename: '01-SKU-1-活动主图样板-1x1-800x800.png', sha256: 'x'.repeat(64),
        }],
      }),
    )
    const exportMock = vi
      .spyOn(templateApi, 'exportSelection')
      .mockRejectedValue(new StudioError('DRAFT_CHANGED', '样板草稿或成片已更新，请先同步选稿并重新核对后再导出'))
    render(<SelectionWorkspace {...props(s, { view: 'selection', selectionId: id })} />)
    await screen.findByRole('heading', { name: '活动主图 · 选稿' })
    fireEvent.click(screen.getByRole('button', { name: '导出通过稿' }))
    const dialog = await screen.findByRole('dialog', { name: '导出核对与确认' })
    fireEvent.click(within(dialog).getByLabelText('确认导出清单'))
    fireEvent.click(within(dialog).getByRole('button', { name: /确认导出 ZIP/ }))
    await waitFor(() => expect(exportMock).toHaveBeenCalledTimes(1))
    const back = await within(dialog).findByRole('button', { name: '回到最新草稿' })
    fireEvent.click(back)
    await waitFor(() => expect(getDraft).toHaveBeenCalledWith(draftId))
    await waitFor(() => expect(s.showWork).toHaveBeenCalledWith({ view: 'templates', draftId }))
    expect(exportMock).toHaveBeenCalledTimes(1)
    await waitFor(() =>
      expect(screen.queryByRole('dialog', { name: '导出核对与确认' })).toBeNull(),
    )
  })

  it('初始同步遇到版本冲突也展示载入最新选稿操作，不静默丢失冲突', async () => {
    const id = uid(60)
    const latest = makeSelection({
      id, revision: 2, candidates: [candidate(1, id, { status: 'approved' })],
    })
    const sync = vi
      .spyOn(templateApi, 'syncSelection')
      .mockRejectedValue(new StudioError('REVISION_CONFLICT', '选稿结论已在另一窗口更新'))
    const get = vi.spyOn(templateApi, 'selection').mockResolvedValue(latest)
    vi.spyOn(templateApi, 'saveDecisions').mockResolvedValue(latest)
    vi.spyOn(templateApi, 'editPreview').mockResolvedValue({
      image: 'iVBORw0KGgo=', width: 800, height: 800, preview_width: 600, preview_height: 600,
      channel: '1:1', candidate_id: uid(201), text_items: 3, render_hash: 'h',
    })
    vi.spyOn(templateApi, 'exports').mockResolvedValue([])
    render(<SelectionWorkspace {...props(fakeStudio(), { view: 'selection', selectionId: id })} />)
    await screen.findByRole('heading', { name: '活动主图 · 选稿' })
    expect(sync).toHaveBeenCalledWith(id)
    expect(await screen.findByText(/请点击「载入最新选稿」/)).toBeTruthy()
    const reload = screen.getByRole('button', { name: '载入最新选稿' })
    fireEvent.click(reload)
    await waitFor(() => expect(get.mock.calls.length).toBeGreaterThanOrEqual(2))
    await waitFor(() => expect(screen.queryByText(/请点击「载入最新选稿」/)).toBeNull())
    expect(screen.getByRole('button', { name: '通过 1' })).toBeTruthy()
  })

  it('普通保存把当前候选定位在可见筛选（全部/未选稿）并清空多选，不悄悄换成别的待修改成片', async () => {
    type Scenario = {
      label: string
      statuses: Record<number, SelectionCandidate['status']>
      total: number
      filterName: string
      targetIndex: number
      expectedFilter: string
      expectedTargetVisibleText?: string
    }
    const scenarios: Scenario[] = [
      { label: '待修改-非最后一张', statuses: { 1: 'approved', 2: 'needs_revision', 3: 'rejected', 4: 'needs_revision', 5: 'unselected' }, total: 5, filterName: '待修改 2', targetIndex: 4, expectedFilter: '未选稿' },
      { label: '待修改-最后一张', statuses: { 2: 'needs_revision', 5: 'unselected' }, total: 5, filterName: '待修改 1', targetIndex: 2, expectedFilter: '未选稿' },
      { label: '通过', statuses: { 1: 'approved', 5: 'unselected' }, total: 5, filterName: '通过 1', targetIndex: 1, expectedFilter: '未选稿' },
      { label: '淘汰', statuses: { 3: 'rejected', 5: 'unselected' }, total: 5, filterName: '淘汰 1', targetIndex: 3, expectedFilter: '未选稿' },
      { label: '全部', statuses: { 1: 'approved', 5: 'unselected' }, total: 5, filterName: '全部 2', targetIndex: 1, expectedFilter: '全部' },
      { label: '未选稿', statuses: { 1: 'approved', 5: 'unselected' }, total: 5, filterName: '未选稿 1', targetIndex: 5, expectedFilter: '未选稿' },
    ]
    for (const [idx, sc] of scenarios.entries()) {
      cleanup()
      localStorage.clear()
      const id = uid(120 + idx)
      const candidates: SelectionCandidate[] = []
      for (let n = 1; n <= sc.total; n++) {
        if (sc.statuses[n]) candidates.push(candidate(n, id, { status: sc.statuses[n] }))
      }
      const sel = makeSelection({ id, candidates })
      const editMock = vi.spyOn(templateApi, 'editSelection').mockImplementation(async (_sid, body) => {
        const b = body as { revision: number; candidate_id: string; fields?: { price?: string } }
        const next = sel.candidates.map((c) =>
          c.id === b.candidate_id
            ? { ...c, price: b.fields?.price ?? c.price, status: 'unselected' as const, update_note: '成片已更新，请重新核对' }
            : c,
        )
        return { ...sel, revision: b.revision + 1, candidates: next, counts: countStatuses(next) }
      })
      vi.spyOn(templateApi, 'editPreview').mockResolvedValue({
        image: 'iVBORw0KGgo=', width: 800, height: 800, preview_width: 600, preview_height: 600,
        channel: '1:1', candidate_id: candidates[0].id, text_items: 3, render_hash: 'h',
      })
      vi.spyOn(templateApi, 'saveDecisions').mockResolvedValue(sel)
      vi.spyOn(templateApi, 'syncSelection').mockResolvedValue(sel)
      vi.spyOn(templateApi, 'selection').mockResolvedValue(sel)
      vi.spyOn(templateApi, 'exports').mockResolvedValue([])
      render(<SelectionWorkspace {...props(fakeStudio(), { view: 'selection', selectionId: id })} />)
      await screen.findByRole('heading', { name: '活动主图 · 选稿' })
      fireEvent.click(screen.getByRole('button', { name: sc.filterName }))
      fireEvent.click(screen.getByRole('button', { name: new RegExp(`查看第 ${sc.targetIndex} 张`) }))
      // Select in multi mode before editing; save must clear multi.
      fireEvent.click(screen.getByLabelText(`多选第 ${sc.targetIndex} 张`))
      fireEvent.click(screen.getByRole('tab', { name: '编辑' }))
      fireEvent.change(screen.getByLabelText('编辑价格'), { target: { value: '99' } })
      fireEvent.click(screen.getByRole('button', { name: /保存修改并回到选稿/ }))
      await waitFor(() => expect(editMock).toHaveBeenCalled(), { timeout: 1200 })
      await waitFor(() =>
        expect(screen.getByRole('tab', { name: '选稿' }).getAttribute('aria-selected')).toBe('true'),
      )
      await waitFor(() =>
        expect(
          screen
            .getByRole('button', { name: new RegExp(`查看第 ${sc.targetIndex} 张`) })
            .getAttribute('aria-pressed'),
        ).toBe('true'),
      )
      const filterRow = screen.getByRole('group', { name: '按状态筛选' })
      const pressed = Array.from(filterRow.querySelectorAll('button[aria-pressed="true"]'))
      expect(pressed.length, sc.label).toBe(1)
      expect(pressed[0].textContent, sc.label).toContain(sc.expectedFilter)
      expect(screen.queryByText(/已选 \d+ 张成片/), sc.label).toBeNull()
      const checks = screen.queryAllByRole('checkbox', { name: /多选第/ })
      expect(checks.every((el) => !(el as HTMLInputElement).checked), sc.label).toBe(true)
      // Current candidate remains the edited one, never silently another 待修改 item.
      expect(screen.getAllByText(new RegExp(`${sc.targetIndex}\\. 活动商品${sc.targetIndex}`)).length).toBeGreaterThan(0)
      // Saved output is the same candidate and only that one received the new price field.
      expect(editMock.mock.calls.at(-1)![1]).toMatchObject({
        candidate_id: candidates.find((c) => c.index === sc.targetIndex)!.id,
        fields: { price: '99' },
      })
    }
  })

  it('替换图片上传中锁定编辑输入，迟到结果不会绑定到切换后的另一个商品；完成后新选图正常生效', async () => {
    const id = uid(67)
    const candidates = [candidate(1, id), candidate(2, id)]
    const sel = makeSelection({ id, candidates })
    vi.spyOn(templateApi, 'editPreview').mockResolvedValue({
      image: 'iVBORw0KGgo=', width: 800, height: 800, preview_width: 600, preview_height: 600,
      channel: '1:1', candidate_id: candidates[0].id, text_items: 3, render_hash: 'h',
    })
    vi.spyOn(templateApi, 'saveDecisions').mockResolvedValue(sel)
    vi.spyOn(templateApi, 'syncSelection').mockResolvedValue(sel)
    vi.spyOn(templateApi, 'selection').mockResolvedValue(sel)
    vi.spyOn(templateApi, 'exports').mockResolvedValue([])
    render(<SelectionWorkspace {...props(fakeStudio(), { view: 'selection', selectionId: id })} />)
    await screen.findByRole('heading', { name: '活动主图 · 选稿' })
    fireEvent.click(screen.getByRole('tab', { name: '编辑' }))
    const stageMock = vi.mocked(stage)
    const firstStage = deferred<{ key: string; width: number; height: number; size: number; mime: 'image/png' }>()
    stageMock.mockImplementationOnce(() => firstStage.promise)
    const fileInput = screen.getByLabelText('替换选稿成片图片') as HTMLInputElement
    fireEvent.change(fileInput, {
      target: { files: [new File(['a'], 'first.png', { type: 'image/png' })] },
    })
    await waitFor(() => expect(stageMock).toHaveBeenCalledTimes(1))
    expect((screen.getByRole('button', { name: /替换当前图片/ }) as HTMLButtonElement).disabled).toBe(true)
    expect((screen.getByLabelText('替换选稿成片图片') as HTMLInputElement).disabled).toBe(true)
    expect((screen.getByLabelText('编辑价格') as HTMLInputElement).disabled).toBe(true)
    expect(screen.getByText(/正在处理替换图片/)).toBeTruthy()
    // A second pick while the first is pending is ignored (no concurrent out-of-order uploads).
    fireEvent.change(fileInput, {
      target: { files: [new File(['b'], 'second.png', { type: 'image/png' })] },
    })
    expect(stageMock).toHaveBeenCalledTimes(1)
    // Switch to candidate 2 while candidate 1's upload is still pending, then enter edit on 2.
    fireEvent.click(screen.getByRole('button', { name: /查看第 2 张/ }))
    fireEvent.click(screen.getByRole('tab', { name: '编辑' }))
    await act(async () => {
      firstStage.resolve({ key: hex('aa'), width: 300, height: 300, size: 12, mime: 'image/png' })
    })
    await act(async () => {
      await Promise.resolve()
    })
    expect(within(screen.getByLabelText('选稿与编辑')).queryByText(/将替换为/)).toBeNull()
    expect(screen.queryByText(/first\.png/)).toBeNull()
    // Candidate 2 can still pick its own image and shows only its own replacement.
    const secondStage = deferred<{ key: string; width: number; height: number; size: number; mime: 'image/png' }>()
    stageMock.mockImplementationOnce(() => secondStage.promise)
    fireEvent.change(screen.getByLabelText('替换选稿成片图片'), {
      target: { files: [new File(['c'], 'second.png', { type: 'image/png' })] },
    })
    await waitFor(() => expect(stageMock).toHaveBeenCalledTimes(2))
    await act(async () => {
      secondStage.resolve({ key: hex('bb'), width: 300, height: 300, size: 12, mime: 'image/png' })
    })
    await waitFor(() => expect(screen.getByText(/将替换为：second\.png/)).toBeTruthy())
    expect(screen.queryByText(/first\.png/)).toBeNull()
  })

  it('保存修改在途时编辑控件锁定，输入不会丢失或在返回后覆盖已保存结果', async () => {
    const id = uid(68)
    const cand = candidate(1, id, { price: '19' })
    const sel = makeSelection({ id, candidates: [cand] })
    const pending = deferred<SelectionDetail>()
    const editMock = vi.spyOn(templateApi, 'editSelection').mockImplementation(() => pending.promise)
    vi.spyOn(templateApi, 'editPreview').mockResolvedValue({
      image: 'iVBORw0KGgo=', width: 800, height: 800, preview_width: 600, preview_height: 600,
      channel: '1:1', candidate_id: cand.id, text_items: 3, render_hash: 'h',
    })
    vi.spyOn(templateApi, 'saveDecisions').mockResolvedValue(sel)
    vi.spyOn(templateApi, 'syncSelection').mockResolvedValue(sel)
    vi.spyOn(templateApi, 'selection').mockResolvedValue(sel)
    vi.spyOn(templateApi, 'exports').mockResolvedValue([])
    render(<SelectionWorkspace {...props(fakeStudio(), { view: 'selection', selectionId: id })} />)
    await screen.findByRole('heading', { name: '活动主图 · 选稿' })
    fireEvent.click(screen.getByRole('tab', { name: '编辑' }))
    const priceInput = screen.getByLabelText('编辑价格') as HTMLInputElement
    fireEvent.change(priceInput, { target: { value: '108' } })
    fireEvent.click(screen.getByRole('button', { name: /保存修改并回到选稿/ }))
    await waitFor(() => expect(editMock).toHaveBeenCalledTimes(1))
    expect(editMock.mock.calls[0][1]).toMatchObject({ fields: { price: '108' } })
    expect((screen.getByLabelText('编辑价格') as HTMLInputElement).disabled).toBe(true)
    expect((screen.getByLabelText('编辑商品名称') as HTMLInputElement).disabled).toBe(true)
    expect((screen.getByLabelText('编辑缩放') as HTMLInputElement).disabled).toBe(true)
    // Attempting to type during save must not change values or leak into the saved/resulting state.
    fireEvent.change(screen.getByLabelText('编辑价格'), { target: { value: '128' } })
    fireEvent.change(screen.getByLabelText('编辑商品名称'), { target: { value: '迟到名称' } })
    expect((screen.getByLabelText('编辑价格') as HTMLInputElement).value).toBe('108')
    const saved = makeSelection({
      id,
      revision: 2,
      candidates: [{ ...cand, price: '108', selling_point: cand.selling_point, product_name: cand.product_name, status: 'unselected' }],
    })
    await act(async () => {
      pending.resolve(saved)
    })
    await waitFor(() =>
      expect(screen.getByRole('tab', { name: '选稿' }).getAttribute('aria-selected')).toBe('true'),
    )
    expect(screen.queryByLabelText('编辑价格')).toBeNull()
    expect(screen.queryByText(/128/)).toBeNull()
    expect(screen.queryByText(/迟到名称/)).toBeNull()
    // Reopening edit shows the saved value, never the late 128/name typed during save.
    fireEvent.click(screen.getByRole('tab', { name: '编辑' }))
    expect((screen.getByLabelText('编辑价格') as HTMLInputElement).value).toBe('108')
    expect((screen.getByLabelText('编辑商品名称') as HTMLInputElement).value).toBe(cand.product_name)
    expect(editMock).toHaveBeenCalledTimes(1)
  })

  it('合规命中按词条分组显示受影响编号/商品/SKU与数量，不重复条目、不暴露全文且计数为去重字段数', async () => {
    const id = uid(69)
    const c1 = candidate(1, id, { status: 'approved', product_name: '同款商品', sku_id: 'SKU-1' })
    const c2 = candidate(2, id, { status: 'approved', product_name: '同款商品', sku_id: 'SKU-1', channel_key: '3:4' })
    const sel = makeSelection({ id, candidates: [c1, c2] })
    vi.spyOn(templateApi, 'editPreview').mockResolvedValue({
      image: 'iVBORw0KGgo=', width: 800, height: 800, preview_width: 600, preview_height: 600,
      channel: '1:1', candidate_id: c1.id, text_items: 3, render_hash: 'h',
    })
    vi.spyOn(templateApi, 'saveDecisions').mockResolvedValue(sel)
    vi.spyOn(templateApi, 'syncSelection').mockResolvedValue(sel)
    vi.spyOn(templateApi, 'selection').mockResolvedValue(sel)
    vi.spyOn(templateApi, 'exports').mockResolvedValue([])
    vi.spyOn(templateApi, 'exportCheck').mockResolvedValue(
      makeExportCheck({
        selection_id: id,
        revision: 1,
        approved_count: 2,
        file_count: 2,
        items: [
          {
            candidate_id: c1.id, index: 1, sku_id: 'SKU-1', product_name: '同款商品',
            shot: c1.shot, channel_key: '1:1', width: 800, height: 800,
            filename: '01-SKU-1-同款商品-1x1-800x800.png', sha256: 'a'.repeat(64),
          },
          {
            candidate_id: c2.id, index: 2, sku_id: 'SKU-1', product_name: '同款商品',
            shot: c2.shot, channel_key: '3:4', width: 1080, height: 1440,
            filename: '02-SKU-1-同款商品-3x4-1080x1440.png', sha256: 'b'.repeat(64),
          },
        ],
        compliance: {
          passed: false,
          hits: [
            {
              term: '全网最低', suggestion: '删除“全网最低”', text_index: 1,
              candidate_id: c1.id, index: 1, product_name: '同款商品', sku_id: 'SKU-1',
              channel_key: '1:1', shot: c1.shot,
            },
            {
              term: '全网最低', suggestion: '删除“全网最低”', text_index: 1,
              candidate_id: c2.id, index: 2, product_name: '同款商品', sku_id: 'SKU-1',
              channel_key: '3:4', shot: c2.shot,
            },
          ],
          checked_text_count: 6,
          wordlist_version: 'v1.0-demo',
          ocr_claimed: false,
          note: '仅检查可编辑文字（商品名、卖点、价格与可编辑文字层），未对图片像素做 OCR 识别',
        },
      }),
    )
    render(<SelectionWorkspace {...props(fakeStudio(), { view: 'selection', selectionId: id })} />)
    await screen.findByRole('heading', { name: '活动主图 · 选稿' })
    fireEvent.click(screen.getByRole('button', { name: '导出通过稿' }))
    const dialog = await screen.findByRole('dialog', { name: '导出核对与确认' })
    const termNodes = within(dialog).getAllByText('「全网最低」')
    expect(termNodes).toHaveLength(1)
    const list = termNodes[0].closest('.tw-hit-list') as HTMLElement
    expect(list).toBeTruthy()
    expect(list.querySelectorAll('li')).toHaveLength(1)
    expect(within(list).getByText(/影响 2 张/)).toBeTruthy()
    const locationText = list.textContent || ''
    expect(locationText).toContain('第 1 张')
    expect(locationText).toContain('第 2 张')
    expect(locationText).toContain('同款商品')
    expect(locationText).toContain('SKU SKU-1')
    // Suggestion appears once (grouped), no duplicated "全网最低 — 建议" rows.
    expect(within(list).getAllByText(/删除“全网最低”/)).toHaveLength(1)
    expect(within(dialog).getByText(/每张稿内重复字段\/绑定文字层已去重/)).toBeTruthy()
    expect(within(dialog).queryByText(/已检查 6/)).toBeNull()
    expect(within(dialog).queryByText(/未对图片像素做 OCR 识别/)).toBeTruthy()
    expect((within(dialog).getByLabelText('确认导出清单') as HTMLInputElement).disabled).toBe(true)
  })

  it('存为样板主操作位于固定底栏，不随内容区滚动消失；底栏含取消与保存样板', async () => {
    const preview = vi.spyOn(templateApi, 'previewTemplate').mockResolvedValue({
      image: 'iVBORw0KGgo=', width: 800, height: 800, preview_width: 780, preview_height: 780,
      cover_channel: '1:1',
    })
    render(<SaveTemplateDialog s={fakeStudio()} close={vi.fn()} />)
    await waitFor(() => expect(preview).toHaveBeenCalled(), { timeout: 1200 })
    const dialog = await screen.findByRole('dialog', { name: '存为样板' })
    const footer = dialog.querySelector('.tw-save-footer')!
    const body = dialog.querySelector('.tw-save-body')!
    expect(footer).toBeTruthy()
    expect(body.contains(footer)).toBe(false)
    expect(within(footer as HTMLElement).getByRole('button', { name: /保存样板/ })).toBeTruthy()
    expect(within(footer as HTMLElement).getByRole('button', { name: '取消' })).toBeTruthy()
    expect(within(body as HTMLElement).queryByRole('button', { name: /保存样板/ })).toBeNull()
  })
})

describe('第五轮返工：冲突先确认且读取成功才丢弃、草稿异步合并与进度保护', () => {
  it('选稿编辑冲突：载入最新先确认并说明将丢失的价格；取消/Esc 保留 98 与备份；读取失败不丢；读取成功确认后才清理', async () => {
    const id = uid(60)
    const c1 = candidate(1, id, { price: '199', status: 'unselected' })
    const c2 = candidate(2, id, { status: 'unselected' })
    const sel = makeSelection({ id, candidates: [c1, c2] })
    const latest = makeSelection({
      id,
      revision: 2,
      candidates: [c1, { ...c2, status: 'approved' }],
    })
    vi.spyOn(templateApi, 'editPreview').mockResolvedValue({
      image: 'iVBORw0KGgo=', width: 800, height: 800, preview_width: 600, preview_height: 600,
      channel: '1:1', candidate_id: c1.id, text_items: 3, render_hash: 'h',
    })
    const save = vi.spyOn(templateApi, 'saveDecisions').mockResolvedValue(sel)
    vi.spyOn(templateApi, 'syncSelection').mockResolvedValue(sel)
    const get = vi
      .spyOn(templateApi, 'selection')
      .mockRejectedValueOnce(new Error('离线'))
      .mockResolvedValue(latest)
    vi.spyOn(templateApi, 'exports').mockResolvedValue([])
    const editMock = vi
      .spyOn(templateApi, 'editSelection')
      .mockRejectedValue(new StudioError('REVISION_CONFLICT', '选稿结论已在另一窗口更新'))
    render(<SelectionWorkspace {...props(fakeStudio(), { view: 'selection', selectionId: id })} />)
    await screen.findByRole('heading', { name: '活动主图 · 选稿' })
    fireEvent.click(screen.getByRole('tab', { name: '编辑' }))
    fireEvent.change(screen.getByLabelText('编辑价格'), { target: { value: '98' } })
    const editKey = `mira.selectionEdit.${id}.${c1.id}`
    await waitFor(() => expect(localStorage.getItem(editKey)).toContain('98'))
    fireEvent.click(screen.getByRole('button', { name: /保存修改并回到选稿/ }))
    await waitFor(() => expect(editMock).toHaveBeenCalledTimes(1))
    expect((screen.getByLabelText('编辑价格') as HTMLInputElement).value).toBe('98')
    const action = await within(await screen.findByRole('alert')).findByRole('button', {
      name: '载入最新选稿',
    })
    fireEvent.click(action)
    let confirm = await screen.findByRole('alertdialog', { name: '载入最新会丢弃本地修改' })
    expect(confirm.textContent).toContain('价格「199」→「98」')
    expect(confirm.textContent).toContain('成片第 1 张')
    expect(within(confirm).queryByRole('button', { name: /保存并继续/ })).toBeNull()
    expect(get).not.toHaveBeenCalled()
    // Cancel keeps input and backup without fetching.
    fireEvent.click(within(confirm).getByRole('button', { name: '继续编辑（保留本地修改）' }))
    expect(screen.queryByRole('alertdialog', { name: '载入最新会丢弃本地修改' })).toBeNull()
    expect((screen.getByLabelText('编辑价格') as HTMLInputElement).value).toBe('98')
    expect(localStorage.getItem(editKey)).toContain('98')
    expect(get).not.toHaveBeenCalled()
    // Esc also keeps everything.
    fireEvent.click(screen.getByRole('button', { name: '载入最新选稿' }))
    confirm = await screen.findByRole('alertdialog', { name: '载入最新会丢弃本地修改' })
    fireEvent.keyDown(window, { key: 'Escape' })
    await waitFor(() =>
      expect(screen.queryByRole('alertdialog', { name: '载入最新会丢弃本地修改' })).toBeNull(),
    )
    expect((screen.getByLabelText('编辑价格') as HTMLInputElement).value).toBe('98')
    expect(localStorage.getItem(editKey)).toContain('98')
    expect(get).not.toHaveBeenCalled()
    // Confirmed fetch failure keeps edit input + backup, reports error, does not navigate.
    fireEvent.click(screen.getByRole('button', { name: '载入最新选稿' }))
    confirm = await screen.findByRole('alertdialog', { name: '载入最新会丢弃本地修改' })
    fireEvent.click(within(confirm).getByRole('button', { name: '放弃本地修改并载入' }))
    await waitFor(() => expect(get).toHaveBeenCalledTimes(1))
    expect(await screen.findByText(/读取最新选稿失败.*本地修改与备份仍保留/)).toBeTruthy()
    expect((screen.getByLabelText('编辑价格') as HTMLInputElement).value).toBe('98')
    expect(localStorage.getItem(editKey)).toContain('98')
    expect(screen.getByRole('tab', { name: '编辑' }).getAttribute('aria-selected')).toBe('true')
    // Retry with a successful fetch: only now clear edit/backup and show latest conclusion.
    fireEvent.click(screen.getByRole('button', { name: '载入最新选稿' }))
    confirm = await screen.findByRole('alertdialog', { name: '载入最新会丢弃本地修改' })
    fireEvent.click(within(confirm).getByRole('button', { name: '放弃本地修改并载入' }))
    await waitFor(() => expect(get).toHaveBeenCalledTimes(2))
    await waitFor(() => expect(screen.queryByLabelText('编辑价格')).toBeNull())
    expect(await screen.findByRole('button', { name: '通过 1' })).toBeTruthy()
    expect(localStorage.getItem(editKey)).toBeNull()
    expect(editMock).toHaveBeenCalledTimes(1)
    expect(save).not.toHaveBeenCalled()
  })

  it('选稿草稿已变入口：未保存名称先确认，取消保留；读取草稿失败不跳转；成功后清除本地备份并回到最新草稿', async () => {
    const id = uid(61)
    const draftId = uid(51)
    const c1 = candidate(1, id, { product_name: '旧名称', status: 'unselected' })
    const sel = makeSelection({
      id, source_kind: 'template_draft', draft_id: draftId, job_id: null, candidates: [c1],
    })
    vi.spyOn(templateApi, 'editPreview').mockResolvedValue({
      image: 'iVBORw0KGgo=', width: 800, height: 800, preview_width: 600, preview_height: 600,
      channel: '1:1', candidate_id: c1.id, text_items: 3, render_hash: 'h',
    })
    vi.spyOn(templateApi, 'saveDecisions').mockResolvedValue(sel)
    vi.spyOn(templateApi, 'syncSelection').mockResolvedValue(sel)
    vi.spyOn(templateApi, 'selection').mockResolvedValue(sel)
    const draftRecord = makeDraftRecord([product(1)])
    draftRecord.id = draftId
    const getDraft = vi
      .spyOn(templateApi, 'draft')
      .mockRejectedValueOnce(new Error('离线'))
      .mockResolvedValue(draftRecord)
    vi.spyOn(templateApi, 'exports').mockResolvedValue([])
    const editMock = vi
      .spyOn(templateApi, 'editSelection')
      .mockRejectedValue(new StudioError('DRAFT_CHANGED', '样板草稿或成片已更新，请先同步选稿后再操作'))
    const s = fakeStudio()
    render(<SelectionWorkspace {...props(s, { view: 'selection', selectionId: id })} />)
    await screen.findByRole('heading', { name: '活动主图 · 选稿' })
    fireEvent.click(screen.getByRole('tab', { name: '编辑' }))
    fireEvent.change(screen.getByLabelText('编辑商品名称'), { target: { value: '本窗口新名称' } })
    const editKey = `mira.selectionEdit.${id}.${c1.id}`
    await waitFor(() => expect(localStorage.getItem(editKey)).toContain('本窗口新名称'))
    fireEvent.click(screen.getByRole('button', { name: /保存修改并回到选稿/ }))
    await waitFor(() => expect(editMock).toHaveBeenCalledTimes(1))
    const backButton = await screen.findByRole('button', { name: '回到最新草稿' })
    fireEvent.click(backButton)
    let confirm = await screen.findByRole('alertdialog', { name: '载入最新会丢弃本地修改' })
    expect(confirm.textContent).toContain('商品名称')
    expect(confirm.textContent).toContain('成片第 1 张')
    fireEvent.click(within(confirm).getByRole('button', { name: '继续编辑（保留本地修改）' }))
    expect((screen.getByLabelText('编辑商品名称') as HTMLInputElement).value).toBe('本窗口新名称')
    expect(getDraft).not.toHaveBeenCalled()
    expect(s.showWork).not.toHaveBeenCalled()
    // Confirm -> draft read fails -> stay on edit page, keep input/backup.
    fireEvent.click(screen.getByRole('button', { name: '回到最新草稿' }))
    confirm = await screen.findByRole('alertdialog', { name: '载入最新会丢弃本地修改' })
    fireEvent.click(within(confirm).getByRole('button', { name: '放弃本地修改并载入' }))
    await waitFor(() => expect(getDraft).toHaveBeenCalledTimes(1))
    expect(await screen.findByText(/读取最新草稿失败.*本地修改与备份仍保留/)).toBeTruthy()
    expect((screen.getByLabelText('编辑商品名称') as HTMLInputElement).value).toBe('本窗口新名称')
    expect(localStorage.getItem(editKey)).toContain('本窗口新名称')
    expect(s.showWork).not.toHaveBeenCalled()
    // Retry succeeds -> only now clear local edit backup and navigate.
    fireEvent.click(screen.getByRole('button', { name: '回到最新草稿' }))
    confirm = await screen.findByRole('alertdialog', { name: '载入最新会丢弃本地修改' })
    fireEvent.click(within(confirm).getByRole('button', { name: '放弃本地修改并载入' }))
    await waitFor(() => expect(s.showWork).toHaveBeenCalledWith({ view: 'templates', draftId }))
    await waitFor(() => expect(localStorage.getItem(editKey)).toBeNull())
    expect(getDraft).toHaveBeenCalledTimes(2)
    expect(editMock).toHaveBeenCalledTimes(1)
  })

  it('草稿冲突：载入最新草稿先确认并列出本地修改；取消/Esc 保留；读取失败不丢输入和备份；成功后才替换', async () => {
    const record = makeDraftRecord([product(1)])
    vi.spyOn(templateApi, 'draft').mockResolvedValue(record)
    vi.spyOn(templateApi, 'previewDraft').mockResolvedValue(localPreviewFor(record.id, record.data))
    const saveDraft = vi
      .spyOn(templateApi, 'saveDraft')
      .mockRejectedValueOnce(new StudioError('REVISION_CONFLICT', '另一窗口已保存新草稿'))
    const s = fakeStudio()
    const { unmount } = render(
      <TemplatesWorkspace {...props(s, { view: 'templates', draftId: record.id })} />,
    )
    await screen.findByLabelText('商品名称')
    fireEvent.change(screen.getByLabelText('草稿名称'), { target: { value: '本窗口未保存名称' } })
    fireEvent.change(screen.getByLabelText('价格'), { target: { value: '118' } })
    expect(await screen.findByText('草稿冲突', {}, { timeout: 1600 })).toBeTruthy()
    const backupKey = 'mira.templateDraft.' + record.id
    expect(localStorage.getItem(backupKey)).toContain('本窗口未保存名称')
    expect(localStorage.getItem(backupKey)).toContain('118')
    const getDraft = vi.mocked(templateApi.draft)
    const draftCalls = getDraft.mock.calls.length
    const saveCalls = saveDraft.mock.calls.length
    fireEvent.click(screen.getByRole('button', { name: '载入最新草稿' }))
    let confirm = await screen.findByRole('alertdialog', { name: '载入最新草稿会丢弃本地修改' })
    expect(confirm.textContent).toContain('本窗口未保存名称')
    expect(confirm.textContent).toContain('第 1 件商品价格「118」')
    expect(within(confirm).queryByRole('button', { name: /保存并继续/ })).toBeNull()
    expect(getDraft.mock.calls.length).toBe(draftCalls)
    fireEvent.click(within(confirm).getByRole('button', { name: '继续编辑（保留本地修改）' }))
    expect((screen.getByLabelText('草稿名称') as HTMLInputElement).value).toBe('本窗口未保存名称')
    expect((screen.getByLabelText('价格') as HTMLInputElement).value).toBe('118')
    expect(localStorage.getItem(backupKey)).toContain('本窗口未保存名称')
    expect(getDraft.mock.calls.length).toBe(draftCalls)
    // Esc cancels too.
    fireEvent.click(screen.getByRole('button', { name: '载入最新草稿' }))
    await screen.findByRole('alertdialog', { name: '载入最新草稿会丢弃本地修改' })
    fireEvent.keyDown(window, { key: 'Escape' })
    await waitFor(() =>
      expect(screen.queryByRole('alertdialog', { name: '载入最新草稿会丢弃本地修改' })).toBeNull(),
    )
    expect((screen.getByLabelText('草稿名称') as HTMLInputElement).value).toBe('本窗口未保存名称')
    expect(getDraft.mock.calls.length).toBe(draftCalls)
    // Fetch failure keeps input/backup and stays in the same draft.
    getDraft.mockRejectedValueOnce(new Error('离线'))
    fireEvent.click(screen.getByRole('button', { name: '载入最新草稿' }))
    confirm = await screen.findByRole('alertdialog', { name: '载入最新草稿会丢弃本地修改' })
    fireEvent.click(within(confirm).getByRole('button', { name: '放弃本地修改并载入' }))
    await waitFor(() => expect(getDraft.mock.calls.length).toBe(draftCalls + 1))
    expect(await screen.findByText(/读取最新草稿失败.*本地修改与备份仍保留/)).toBeTruthy()
    expect((screen.getByLabelText('草稿名称') as HTMLInputElement).value).toBe('本窗口未保存名称')
    expect((screen.getByLabelText('价格') as HTMLInputElement).value).toBe('118')
    expect(localStorage.getItem(backupKey)).toContain('本窗口未保存名称')
    // Retry with latest: only after successful read confirm replaces page and clears backup.
    const latest = makeDraftRecord([product(1, { product_name: '服务器最新', price: '228' })])
    latest.id = record.id
    latest.revision = 7
    getDraft.mockResolvedValue(latest)
    fireEvent.click(screen.getByRole('button', { name: '载入最新草稿' }))
    confirm = await screen.findByRole('alertdialog', { name: '载入最新草稿会丢弃本地修改' })
    fireEvent.click(within(confirm).getByRole('button', { name: '放弃本地修改并载入' }))
    await waitFor(() =>
      expect((screen.getByLabelText('商品名称') as HTMLInputElement).value).toBe('服务器最新'),
    )
    expect((screen.getByLabelText('价格') as HTMLInputElement).value).toBe('228')
    expect(await screen.findByText(/已载入最新草稿/)).toBeTruthy()
    expect(localStorage.getItem(backupKey)).toBeNull()
    expect(saveDraft.mock.calls.length).toBe(saveCalls)
    unmount()
  })

  it('草稿替换图片在途：显示进度并保护离开/继续上传，期间改价 118 在迟到图片落地后仍保存', async () => {
    const record = makeDraftRecord([product(1), product(2)])
    vi.spyOn(templateApi, 'draft').mockResolvedValue(record)
    vi.spyOn(templateApi, 'previewDraft').mockResolvedValue(localPreviewFor(record.id, record.data))
    const saveDraft = vi.spyOn(templateApi, 'saveDraft').mockImplementation(async (id, revision, draft) => ({
      id,
      revision: revision + 1,
      updated: 'now',
      data: draft,
    }))
    render(<TemplatesWorkspace {...props(fakeStudio(), { view: 'templates', draftId: record.id })} />)
    await screen.findByLabelText('商品名称')
    const slow = deferred<{ key: string; width: number; height: number; size: number; mime: 'image/png' }>()
    vi.mocked(stage).mockImplementationOnce(() => slow.promise)
    const replaceInput = screen.getByLabelText('替换当前商品图片') as HTMLInputElement
    fireEvent.change(replaceInput, {
      target: { files: [new File(['r'], '慢替换.png', { type: 'image/png' })] },
    })
    await waitFor(() => expect(vi.mocked(stage)).toHaveBeenCalledTimes(1))
    expect(await screen.findByText(/正在替换当前商品图片/)).toBeTruthy()
    expect((screen.getByLabelText('替换当前商品图片') as HTMLInputElement).disabled).toBe(true)
    expect((screen.getByLabelText('导入新品图片') as HTMLInputElement).disabled).toBe(true)
    expect((screen.getByRole('button', { name: /进入批量选稿/ }) as HTMLButtonElement).disabled).toBe(true)
    expect((screen.getByRole('button', { name: /样板库/ }) as HTMLButtonElement).disabled).toBe(true)
    const priceInput = screen.getByLabelText('价格') as HTMLInputElement
    expect(priceInput.disabled).toBe(false)
    fireEvent.change(priceInput, { target: { value: '118' } })
    expect(priceInput.value).toBe('118')
    await act(async () => {
      slow.resolve({ key: hex('ee'), width: 300, height: 300, size: 12, mime: 'image/png' })
    })
    await waitFor(
      () => {
        const last = saveDraft.mock.calls.at(-1)![2]
        expect(last.products[0].price).toBe('118')
        expect(last.products[0].media_name).toBe('慢替换.png')
        expect(last.products[0].media_key).toBe(hex('ee'))
      },
      { timeout: 2000 },
    )
    const saved = saveDraft.mock.calls.at(-1)![2]
    expect(saved.products[1].price).toBe('20')
    expect(saved.products[1].media_key).toBe(hex('2'))
    await waitFor(() =>
      expect((screen.getByLabelText('替换当前商品图片') as HTMLInputElement).disabled).toBe(false),
    )
    expect(screen.queryByText(/正在替换当前商品图片/)).toBeNull()
    // After completion another replacement works normally and keeps the 118 price.
    vi.mocked(stage).mockImplementationOnce(async () => ({
      key: hex('ad'), width: 300, height: 300, size: 12, mime: 'image/png',
    }))
    fireEvent.change(screen.getByLabelText('替换当前商品图片'), {
      target: { files: [new File(['s'], '第二次替换.png', { type: 'image/png' })] },
    })
    await waitFor(
      () => {
        const last = saveDraft.mock.calls.at(-1)![2]
        expect(last.products[0].media_name).toBe('第二次替换.png')
        expect(last.products[0].price).toBe('118')
      },
      { timeout: 2000 },
    )
  })

  it('草稿导入新品在途：进度提示可用，期间改价 118 与保留的其他商品不丢，完成后可继续上传', async () => {
    const record = makeDraftRecord([product(1), product(2)])
    vi.spyOn(templateApi, 'draft').mockResolvedValue(record)
    vi.spyOn(templateApi, 'previewDraft').mockResolvedValue(localPreviewFor(record.id, record.data))
    const saveDraft = vi.spyOn(templateApi, 'saveDraft').mockImplementation(async (id, revision, draft) => ({
      id,
      revision: revision + 1,
      updated: 'now',
      data: draft,
    }))
    render(<TemplatesWorkspace {...props(fakeStudio(), { view: 'templates', draftId: record.id })} />)
    await screen.findByLabelText('商品名称')
    const slow = deferred<{ key: string; width: number; height: number; size: number; mime: 'image/png' }>()
    vi.mocked(stage).mockImplementationOnce(() => slow.promise)
    fireEvent.change(screen.getByLabelText('导入新品图片'), {
      target: { files: [new File(['a'], '新导入.png', { type: 'image/png' })] },
    })
    await waitFor(() => expect(vi.mocked(stage)).toHaveBeenCalledTimes(1))
    expect(await screen.findByText(/正在导入 1 张商品图片/)).toBeTruthy()
    expect((screen.getByLabelText('导入新品图片') as HTMLInputElement).disabled).toBe(true)
    const priceInput = screen.getByLabelText('价格') as HTMLInputElement
    expect(priceInput.disabled).toBe(false)
    fireEvent.change(priceInput, { target: { value: '118' } })
    await act(async () => {
      slow.resolve({ key: hex('fe'), width: 300, height: 300, size: 12, mime: 'image/png' })
    })
    await waitFor(
      () => {
        const last = saveDraft.mock.calls.at(-1)![2]
        expect(last.products).toHaveLength(3)
        expect(last.products[0].price).toBe('118')
        expect(last.products[1].price).toBe('20')
        expect(last.products[2].media_name).toBe('新导入.png')
      },
      { timeout: 2000 },
    )
    await waitFor(() =>
      expect((screen.getByLabelText('导入新品图片') as HTMLInputElement).disabled).toBe(false),
    )
    // Price edit survives any later save too.
    const after = saveDraft.mock.calls.at(-1)![2]
    expect(after.products[0].boards['1:1'].items.length).toBe(record.data.products[0].boards['1:1'].items.length)
    expect(after.channels).toEqual(record.data.channels)
  })

  it('草稿异步切换样板构图：期间改价 118 不因迟到样板响应丢失，其他商品不受影响', async () => {
    const record = makeDraftRecord([product(1), product(2)])
    vi.spyOn(templateApi, 'draft').mockResolvedValue(record)
    vi.spyOn(templateApi, 'previewDraft').mockResolvedValue(localPreviewFor(record.id, record.data))
    const saveDraft = vi.spyOn(templateApi, 'saveDraft').mockImplementation(async (id, revision, draft) => ({
      id,
      revision: revision + 1,
      updated: 'now',
      data: draft,
    }))
    const slowTpl = deferred<TemplateDetail>()
    const tplSpy = vi.spyOn(templateApi, 'template').mockImplementation(async (id: string) => {
      if (id === 'builtin-linen') return slowTpl.promise
      const found = [...builtins(), tSummary()].find((t) => t.id === id) ?? tSummary({ id })
      return tDetail(found, tSnap(found.sizes))
    })
    render(<TemplatesWorkspace {...props(fakeStudio(), { view: 'templates', draftId: record.id })} />)
    await screen.findByLabelText('商品名称')
    const linen = builtins().find((t) => t.id === 'builtin-linen')!
    fireEvent.change(screen.getByLabelText('更换当前商品样板'), {
      target: { value: 'builtin-linen' },
    })
    fireEvent.click(within(screen.getByRole('alertdialog', { name: '确认操作' })).getByRole('button', { name: '确认' }))
    await waitFor(() =>
      expect(tplSpy.mock.calls.some(([id]) => id === 'builtin-linen')).toBe(true),
    )
    expect(await screen.findByText(/正在切换当前商品的样板构图/)).toBeTruthy()
    fireEvent.change(screen.getByLabelText('价格'), { target: { value: '118' } })
    await act(async () => {
      slowTpl.resolve(tDetail(linen, tSnap(linen.sizes)))
    })
    await waitFor(
      () => {
        const last = saveDraft.mock.calls.at(-1)![2]
        expect(last.products[0].template_id).toBe('builtin-linen')
        expect(last.products[0].price).toBe('118')
        expect(last.products[1].template_id).toBe(record.data.products[1].template_id)
        expect(last.products[1].price).toBe('20')
      },
      { timeout: 2000 },
    )
  })
})

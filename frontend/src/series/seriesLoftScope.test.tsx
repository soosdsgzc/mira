// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { useAction } from '../DeskUI'
import { api, type Board, type Plan, type Product, type Row } from '../launch/api'
import { ALL, medium, type Ui } from '../launch/model'
import type { Panel } from '../launch/model'
import { entry } from '../launch/Workspace'
import { returnWindow } from '../desk'
import {
  series,
  type Frame,
  type Line,
  type Project,
  type Style,
  type Summary,
  type Trial,
} from './api'
import { defaultStyle } from './shared'
import Workspace from './Workspace'

vi.mock('../TemplateMedia', () => ({
  useBlobImage: (key?: string) => (key ? { url: 'blob:local' } : undefined),
}))

const uid = (n: number) => n.toString(16).padStart(32, '0')
const hash = (n: number) => uid(n).repeat(2)
const now = '2026-12-27T12:23:34Z'
let serial = 1000
const next = () => ++serial

function makePlan(): Plan {
  return {
    id: uid(next()),
    revision: 1,
    scheme: {
      name: '系列测试',
      language: '简体中文',
      style: '',
      mode: 'sections',
      slots: [
        { key: 'main', kind: 'hero', label: '主图', scene: '' },
        { key: 'scene', kind: 'scene', label: '场景图', scene: '' },
      ],
      sections: ['hero', 'specs'],
      copy_required: true,
      sizes: {
        targets: [{ name: '方形', width: 800, height: 800 }],
        fit: 'contain',
        format: 'jpg',
        quality: 92,
        limit_kb: 0,
        paper: '#ffffff',
        x: 0.5,
        y: 0.5,
        transparent: false,
      },
    },
  }
}

function makeRow(n: number, sku = String(n).padStart(3, '0'), name = '商品' + n): Row {
  return {
    unit: uid(next()),
    stamp: hash(next()),
    sku,
    name,
    target: '',
    price: '¥58',
    saved: true,
    approved: 1,
    revision: 1,
    cover: {
      ref: null,
      media: hash(5000 + n),
      mark: null,
      edits: {},
    },
    source_photo: hash(6000 + n),
    cells: [],
    state: 'ready',
    notices: [],
    previous: null,
    updated: now,
  }
}

function makeFrame(): Frame {
  return {
    key: 'scene',
    label: '场景图',
    format: '800x800',
    width: 800,
    height: 800,
    digest: hash(700),
    flags: [],
    thumb: hash(701),
    words: '',
    editable: true,
  }
}

function makeLine(row: Row): Line {
  return {
    unit: row.unit,
    stamp: row.stamp,
    sku: row.sku,
    name: row.name,
    changes: [{ key: 'scene', label: '场景图', status: 'make', source: hash(702), note: '' }],
    fields: { title: row.name },
    status: 'ready',
    version: 1,
    error: '',
    frames: [makeFrame()],
    notes: [],
    reason: '首次制作',
    affected: [],
    stale: false,
  }
}

function makeProject(plan: Plan, rows: Row[], name = '暖砂系列'): Project {
  const lines = rows.map(makeLine)
  return {
    id: uid(next()),
    revision: 2,
    plan: plan.id,
    updated: now,
    name,
    status: 'open',
    total: lines.length,
    made: lines.length,
    approved: 0,
    notes: 0,
    error: '',
    style: defaultStyle,
    config: plan,
    lines,
    ticket: null,
  }
}

function makeSummary(project: Project): Summary {
  return {
    id: project.id,
    revision: project.revision,
    updated: project.updated,
    name: project.name,
    plan: project.plan,
    status: project.status,
    total: project.total,
    made: project.made,
    approved: project.approved,
    notes: project.notes,
    error: project.error,
  }
}

function makeBoard(plan: Plan, rows: Row[], selected = rows): Board {
  return {
    plan,
    rows,
    selected,
    total: rows.length,
    offset: 0,
    focus: null,
    counts: { all: rows.length, ready: rows.length, missing: 0, review: 0 },
  } as Board
}

function makeProduct(plan: Plan, row: Row): Product {
  return {
    plan,
    row,
    profile: {
      id: uid(next()),
      revision: 1,
      card: {
        sku: row.sku,
        name: row.name,
        selling: '果茶',
        facts: '50ml',
        photos: [{ key: hash(710), name: 'a.png' }],
      },
    },
    edition: {
      title: '系列 · 微光',
      selling: '柑橘',
      price: '¥58',
      images: { main: medium(hash(711)) },
      page: null,
      listing: null,
    },
    choices: [],
    pages: [],
    copies: [],
    versions: [],
    baseline: [],
    pending: [],
  }
}

function makeProof(): Trial {
  return {
    source: { key: hash(720), name: '产品原图' },
    subject: { x: 0, y: 0, w: 1, h: 1 },
    colors: ['#ffffff', '#eeeeee'],
    variants: (
      [
        defaultStyle,
        { ...defaultStyle, set: 'stage' } as Style,
        { ...defaultStyle, set: 'arch' } as Style,
      ] as Style[]
    ).map((style) => ({
      style,
      method: 'alpha' as const,
      picture: { width: 800, height: 800, issues: [], jpeg: 'AAAA', layers: {} },
      warnings: [],
    })),
  }
}

function Harness({
  plan,
  initial,
  onOpen,
}: {
  plan: Plan
  initial: Extract<Panel, { type: 'series' }>
  onOpen: (win: Parameters<Ui['open']>[0]) => void
}) {
  const action = useAction()
  const ui: Ui = {
    ...action,
    plan,
    go: vi.fn(),
    guard: (run) => run(),
    back: vi.fn(),
    setDirty: vi.fn(),
    refresh: vi.fn(),
    jump: vi.fn(),
    open: (win) => onOpen(win),
  }
  return <Workspace ui={ui} initial={initial} />
}

beforeEach(() => {
  HTMLDialogElement.prototype.showModal = function (this: HTMLDialogElement) {
    this.setAttribute('open', '')
  }
  HTMLDialogElement.prototype.close = function (this: HTMLDialogElement) {
    this.removeAttribute('open')
  }
  localStorage.clear()
  sessionStorage.clear()
  history.replaceState(null, '', '/')
})

afterEach(() => {
  cleanup()
  localStorage.clear()
  sessionStorage.clear()
  history.replaceState(null, '', '/')
  vi.restoreAllMocks()
  vi.clearAllMocks()
})

describe('系列审稿范围搭摄影棚', () => {
  it('20 款审稿只带当前 20 款，保持原序、已通过主图和原图，并带回原系列项目', async () => {
    const plan = makePlan()
    const rows = Array.from({ length: 20 }, (_, i) => makeRow(i + 1))
    const project = makeProject(plan, rows, '20 款暖砂系列')
    const trialRow = makeRow(99, '099', '旧试样')
    vi.spyOn(series, 'get').mockResolvedValue(project)
    const boardSpy = vi.spyOn(api, 'board').mockResolvedValue(makeBoard(plan, rows))
    const open = vi.fn()
    render(
      <Harness
        plan={plan}
        initial={{ type: 'series', project: project.id, seed: [trialRow] }}
        onOpen={open}
      />,
    )
    await screen.findByRole('heading', { name: project.name })
    const button = screen.getByRole('button', { name: '用已选商品搭摄影棚' })
    expect(button.textContent).toContain('搭摄影棚 · 20 款')
    expect(button.getAttribute('title')).toContain('当前审稿范围的 20 款')
    fireEvent.click(button)
    await waitFor(() => expect(open).toHaveBeenCalledOnce())
    expect(boardSpy).toHaveBeenCalledWith(
      plan.id,
      ALL,
      rows.map((r) => r.unit),
    )
    const win = open.mock.calls[0][0]
    expect(win).toMatchObject({
      view: 'loft',
      fromSeries: true,
      launchPlan: plan.id,
      launchPane: 'series',
      seriesProject: project.id,
      loftIntake: { kind: 'series' },
    })
    const items = (win as { loftIntake: { items: Record<string, unknown>[] } }).loftIntake.items
    expect(items).toHaveLength(20)
    expect(items).toEqual(
      rows.map((row) => ({
        unit: row.unit,
        sku: row.sku,
        name: row.name,
        source_photo: row.source_photo,
        media: row.cover?.media,
        ref: null,
      })),
    )
    expect(items.some((item) => item.unit === trialRow.unit)).toBe(false)
    // 关闭摄影棚回到原系列项目审稿，不用旧试样
    expect(
      returnWindow({
        view: 'loft',
        fromSeries: true,
        launchPlan: plan.id,
        launchPane: 'series',
        seriesProject: project.id,
      }),
    ).toMatchObject({
      view: 'launch',
      launchPlan: plan.id,
      launchPane: 'series',
      seriesProject: project.id,
    })
  })

  it('显式勾选与筛选一致，没勾选只带当前可见；筛选无结果时禁用保护', async () => {
    const plan = makePlan()
    const r1 = makeRow(1, '001', '甲商品')
    const r2 = makeRow(2, '002', '乙商品')
    const r3 = makeRow(3, '003', '丙商品')
    const rows = [r1, r2, r3]
    const project = makeProject(plan, rows)
    vi.spyOn(series, 'get').mockResolvedValue(project)
    const boardSpy = vi
      .spyOn(api, 'board')
      .mockResolvedValueOnce(makeBoard(plan, rows, [r1, r3]))
      .mockResolvedValueOnce(makeBoard(plan, rows, [r3]))
    const open = vi.fn()
    render(
      <Harness plan={plan} initial={{ type: 'series', project: project.id }} onOpen={open} />,
    )
    await screen.findByRole('heading', { name: project.name })
    fireEvent.click(screen.getByLabelText('选择 001'))
    fireEvent.click(screen.getByLabelText('选择 003'))
    await waitFor(() =>
      expect(
        screen.getByRole('button', { name: '用已选商品搭摄影棚' }).textContent,
      ).toContain('搭摄影棚 · 2 款'),
    )
    fireEvent.click(screen.getByRole('button', { name: '用已选商品搭摄影棚' }))
    await waitFor(() => expect(open).toHaveBeenCalledOnce())
    expect(boardSpy).toHaveBeenLastCalledWith(plan.id, ALL, [r1.unit, r3.unit])
    const firstItems = (open.mock.calls[0][0] as { loftIntake: { items: { unit: string }[] } })
      .loftIntake.items
    expect(firstItems.map((i) => i.unit)).toEqual([r1.unit, r3.unit])

    fireEvent.change(screen.getByLabelText('搜索成片'), { target: { value: '丙' } })
    await waitFor(() =>
      expect(
        screen.getByRole('button', { name: '用已选商品搭摄影棚' }).textContent,
      ).toContain('搭摄影棚 · 1 款'),
    )
    fireEvent.click(screen.getByRole('button', { name: '用已选商品搭摄影棚' }))
    await waitFor(() => expect(open).toHaveBeenCalledTimes(2))
    expect(boardSpy).toHaveBeenLastCalledWith(plan.id, ALL, [r3.unit])
    const secondItems = (open.mock.calls[1][0] as { loftIntake: { items: { unit: string }[] } })
      .loftIntake.items
    expect(secondItems.map((i) => i.unit)).toEqual([r3.unit])

    fireEvent.change(screen.getByLabelText('搜索成片'), { target: { value: '没有这款' } })
    await waitFor(() =>
      expect(
        screen.getByRole('button', { name: '用已选商品搭摄影棚' }).getAttribute('title'),
      ).toContain('当前筛选或勾选没有可带入摄影棚的商品'),
    )
    const blocked = screen.getByRole('button', { name: '用已选商品搭摄影棚' }) as HTMLButtonElement
    expect(blocked.disabled).toBe(true)
    fireEvent.click(blocked)
    expect(open).toHaveBeenCalledTimes(2)
    expect(boardSpy).toHaveBeenCalledTimes(2)
  })

  it('审稿加载中或读取失败时禁用搭棚，不沿用旧试样', async () => {
    const plan = makePlan()
    const trialRow = makeRow(99, '099', '旧试样')
    let resolveGet!: (p: Project) => void
    const pending = new Promise<Project>((done) => {
      resolveGet = done
    })
    vi.spyOn(series, 'get').mockReturnValueOnce(pending)
    const open = vi.fn()
    const boardSpy = vi.spyOn(api, 'board')
    const first = render(
      <Harness
        plan={plan}
        initial={{ type: 'series', project: uid(next()), seed: [trialRow] }}
        onOpen={open}
      />,
    )
    const loadingButton = screen.getByRole('button', { name: '用已选商品搭摄影棚' })
    expect((loadingButton as HTMLButtonElement).disabled).toBe(true)
    expect(loadingButton.getAttribute('title')).toContain('正在读取当前审稿范围')
    fireEvent.click(loadingButton)
    expect(open).not.toHaveBeenCalled()
    expect(boardSpy).not.toHaveBeenCalled()
    first.unmount()
    resolveGet(makeProject(plan, [makeRow(1)]))
    cleanup()

    vi.mocked(series.get).mockReset()
    vi.mocked(series.get).mockRejectedValue(new Error('批次读取失败'))
    render(
      <Harness
        plan={plan}
        initial={{ type: 'series', project: uid(next()) }}
        onOpen={open}
      />,
    )
    await screen.findByText(/批次读取失败/)
    const failed = screen.getByRole('button', { name: '用已选商品搭摄影棚' }) as HTMLButtonElement
    expect(failed.disabled).toBe(true)
    await waitFor(() => expect(failed.getAttribute('title')).toContain('审稿范围未就绪'))
    fireEvent.click(failed)
    expect(open).not.toHaveBeenCalled()
  })

  it('超过 20 款时明确提示且不截断、不调用 board', async () => {
    const plan = makePlan()
    const rows = Array.from({ length: 21 }, (_, i) => makeRow(i + 1))
    const project = makeProject(plan, rows)
    vi.spyOn(series, 'get').mockResolvedValue(project)
    const boardSpy = vi.spyOn(api, 'board')
    const open = vi.fn()
    render(
      <Harness plan={plan} initial={{ type: 'series', project: project.id }} onOpen={open} />,
    )
    await screen.findByRole('heading', { name: project.name })
    const button = screen.getByRole('button', { name: '用已选商品搭摄影棚' })
    expect(button.textContent).toContain('搭摄影棚 · 21 款')
    expect(button.getAttribute('title')).toContain('最多 20 款')
    fireEvent.click(button)
    expect(await screen.findByText(/当前审稿范围减少选择（当前 21 款）/)).toBeTruthy()
    expect(boardSpy).not.toHaveBeenCalled()
    expect(open).not.toHaveBeenCalled()
  })

  it('board 读取异常、丢行、改序或用错货号时不打开摄影棚', async () => {
    const plan = makePlan()
    const r1 = makeRow(1, '001', '甲商品')
    const r2 = makeRow(2, '002', '乙商品')
    const r3 = makeRow(3, '003', '丙商品')
    const rows = [r1, r2, r3]
    const project = makeProject(plan, rows)
    vi.spyOn(series, 'get').mockResolvedValue(project)
    const wrongSku = { ...r1, sku: '999' }
    vi.spyOn(api, 'board')
      .mockRejectedValueOnce(new Error('批次商品读取失败'))
      .mockResolvedValueOnce(makeBoard(plan, rows, [r1, r2]))
      .mockResolvedValueOnce(makeBoard(plan, rows, [r2, r1, r3]))
      .mockResolvedValueOnce(makeBoard(plan, rows, [wrongSku, r2, r3]))
    const open = vi.fn()
    render(
      <Harness plan={plan} initial={{ type: 'series', project: project.id }} onOpen={open} />,
    )
    await screen.findByRole('heading', { name: project.name })
    const button = screen.getByRole('button', { name: '用已选商品搭摄影棚' })
    fireEvent.click(button)
    expect(await screen.findByText(/批次商品读取失败/)).toBeTruthy()
    expect(open).not.toHaveBeenCalled()
    fireEvent.click(button)
    const missingAlert = await screen.findByText(/部分审稿商品已不在当前方案中/)
    expect(missingAlert.textContent).toContain('003')
    expect(missingAlert.textContent).toContain('仍有效的商品')
    expect(open).not.toHaveBeenCalled()
    fireEvent.click(button)
    expect(await screen.findByText(/当前审稿商品已变化或部分商品缺失/)).toBeTruthy()
    expect(open).not.toHaveBeenCalled()
    fireEvent.click(button)
    await waitFor(() => expect(api.board).toHaveBeenCalledTimes(4))
    expect(open).not.toHaveBeenCalled()
  })

  it('试样有未保存调整时先走离开确认，取消不丢，确认后才按原试样搭棚', async () => {
    const plan = makePlan()
    const trial = makeRow(1, '001', '参考试样')
    vi.spyOn(api, 'read').mockResolvedValue(makeProduct(plan, trial))
    vi.spyOn(series, 'proof').mockResolvedValue(makeProof())
    const boardSpy = vi.spyOn(api, 'board')
    const open = vi.fn()
    render(
      <Harness
        plan={plan}
        initial={{ type: 'series', mode: 'studio', seed: [trial] }}
        onOpen={open}
      />,
    )
    fireEvent.click(await screen.findByRole('button', { name: '选择第 2 版' }))
    const loft = screen.getByRole('button', { name: '用已选商品搭摄影棚' })
    fireEvent.click(loft)
    expect(await screen.findByRole('dialog', { name: '离开当前编辑？' })).toBeTruthy()
    expect(open).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: '继续编辑' }))
    await waitFor(() =>
      expect(screen.queryByRole('dialog', { name: '离开当前编辑？' })).toBeNull(),
    )
    expect(open).not.toHaveBeenCalled()
    expect(screen.getByRole('button', { name: '选择第 2 版' })).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: '用已选商品搭摄影棚' }))
    fireEvent.click(await screen.findByRole('button', { name: '放弃未保存调整' }))
    await waitFor(() => expect(open).toHaveBeenCalledOnce())
    expect(boardSpy).not.toHaveBeenCalled()
    expect(open.mock.calls[0][0]).toMatchObject({
      view: 'loft',
      fromSeries: true,
      launchPlan: plan.id,
      launchPane: 'series',
      loftIntake: {
        kind: 'series',
        items: [expect.objectContaining({ unit: trial.unit, sku: trial.sku })],
      },
    })
    expect((open.mock.calls[0][0] as { seriesProject?: string }).seriesProject).toBeUndefined()
  })
  it('勾选 2/20 搭棚返回仍保留 2 款显式勾选与布局，不扩大成 20 款', async () => {
    const plan = makePlan()
    const rows = Array.from({ length: 20 }, (_, i) =>
      makeRow(i + 1, 'LFT-' + String(i + 1).padStart(2, '0')),
    )
    const project = makeProject(plan, rows, '20 款系列')
    const r2 = rows[1]
    const r3 = rows[2]
    vi.spyOn(series, 'get').mockResolvedValue(project)
    const boardSpy = vi.spyOn(api, 'board').mockResolvedValue(makeBoard(plan, rows, [r2, r3]))
    const open = vi.fn()
    const first = render(
      <Harness plan={plan} initial={{ type: 'series', project: project.id }} onOpen={open} />,
    )
    await screen.findByRole('heading', { name: project.name })
    fireEvent.click(screen.getByRole('button', { name: /按图位/ }))
    fireEvent.click(screen.getByLabelText('选择 LFT-02'))
    fireEvent.click(screen.getByLabelText('选择 LFT-03'))
    await waitFor(() =>
      expect(
        screen.getByRole('button', { name: '用已选商品搭摄影棚' }).textContent,
      ).toContain('搭摄影棚 · 2 款'),
    )
    expect(screen.getByText('已选 2 款')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: '用已选商品搭摄影棚' }))
    await waitFor(() => expect(open).toHaveBeenCalledOnce())
    const loftWin = open.mock.calls[0][0]
    expect(loftWin).toMatchObject({
      seriesProject: project.id,
      seriesChecks: [r2.unit, r3.unit],
      loftIntake: {
        kind: 'series',
        items: [expect.objectContaining({ unit: r2.unit }), expect.objectContaining({ unit: r3.unit })],
      },
    })
    first.unmount()

    const back = returnWindow(loftWin)!
    expect(back).toMatchObject({
      seriesProject: project.id,
      seriesChecks: [r2.unit, r3.unit],
    })
    const panel = entry(back).panel as Extract<Panel, { type: 'series' }>
    expect(panel).toMatchObject({
      type: 'series',
      project: project.id,
      checks: [r2.unit, r3.unit],
    })
    const open2 = vi.fn()
    render(<Harness plan={plan} initial={panel} onOpen={open2} />)
    await screen.findByRole('heading', { name: project.name })
    expect(
      screen.getByRole('button', { name: '用已选商品搭摄影棚' }).textContent,
    ).toContain('搭摄影棚 · 2 款')
    expect((screen.getByLabelText('选择 LFT-02') as HTMLInputElement).checked).toBe(true)
    expect((screen.getByLabelText('选择 LFT-03') as HTMLInputElement).checked).toBe(true)
    expect((screen.getByLabelText('选择 LFT-01') as HTMLInputElement).checked).toBe(false)
    expect(screen.getByText('已选 2 款')).toBeTruthy()
    expect(screen.getByRole('button', { name: /按图位/ }).getAttribute('aria-pressed')).toBe('true')
    fireEvent.click(screen.getByRole('button', { name: '用已选商品搭摄影棚' }))
    await waitFor(() => expect(open2).toHaveBeenCalledOnce())
    expect(open2.mock.calls[0][0]).toMatchObject({
      seriesChecks: [r2.unit, r3.unit],
      loftIntake: {
        kind: 'series',
        items: [expect.objectContaining({ unit: r2.unit }), expect.objectContaining({ unit: r3.unit })],
      },
    })
    expect(boardSpy).toHaveBeenCalledTimes(2)
  })

  it('没有显式勾选时往返仍按当前可见 20 款，不把整批变成显式勾选', async () => {
    const plan = makePlan()
    const rows = Array.from({ length: 20 }, (_, i) =>
      makeRow(i + 1, 'LFT-' + String(i + 1).padStart(2, '0')),
    )
    const project = makeProject(plan, rows, '20 款未勾选')
    vi.spyOn(series, 'get').mockResolvedValue(project)
    vi.spyOn(api, 'board').mockResolvedValue(makeBoard(plan, rows))
    const open = vi.fn()
    const first = render(
      <Harness plan={plan} initial={{ type: 'series', project: project.id }} onOpen={open} />,
    )
    await screen.findByRole('heading', { name: project.name })
    fireEvent.click(screen.getByRole('button', { name: '用已选商品搭摄影棚' }))
    await waitFor(() => expect(open).toHaveBeenCalledOnce())
    const loftWin = open.mock.calls[0][0] as { seriesChecks?: string[] }
    expect(loftWin.seriesChecks).toBeUndefined()
    first.unmount()
    const panel = entry(returnWindow(open.mock.calls[0][0])!).panel as Extract<
      Panel,
      { type: 'series' }
    >
    expect(panel.checks).toBeUndefined()
    const open2 = vi.fn()
    render(<Harness plan={plan} initial={panel} onOpen={open2} />)
    await screen.findByRole('heading', { name: project.name })
    expect(
      screen.getByRole('button', { name: '用已选商品搭摄影棚' }).textContent,
    ).toContain('搭摄影棚 · 20 款')
    expect((screen.getByLabelText('选择 LFT-01') as HTMLInputElement).checked).toBe(false)
    expect(screen.getByText('当前 20 款')).toBeTruthy()
    expect(screen.queryByText('已选 20 款')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: '用已选商品搭摄影棚' }))
    await waitFor(() => expect(open2).toHaveBeenCalledOnce())
    expect((open2.mock.calls[0][0] as { seriesChecks?: string[] }).seriesChecks).toBeUndefined()
  })

  it('返回的勾选记录失效时不默默扩大到整批，并提示重新选择', async () => {
    const plan = makePlan()
    const rows = [makeRow(1, 'LFT-01'), makeRow(2, 'LFT-02'), makeRow(3, 'LFT-03')]
    const project = makeProject(plan, rows, '失效勾选测试')
    vi.spyOn(series, 'get').mockResolvedValue(project)
    const boardSpy = vi.spyOn(api, 'board')
    const open = vi.fn()
    const stale = uid(next())
    const first = render(
      <Harness
        plan={plan}
        initial={{ type: 'series', project: project.id, checks: [stale] }}
        onOpen={open}
      />,
    )
    await screen.findByRole('heading', { name: project.name })
    const blocked = screen.getByRole('button', { name: '用已选商品搭摄影棚' }) as HTMLButtonElement
    expect(blocked.disabled).toBe(true)
    expect(blocked.getAttribute('title')).toContain('没有可带入摄影棚的商品')
    expect((screen.getByLabelText('选择 LFT-01') as HTMLInputElement).checked).toBe(false)
    expect(screen.getByText('已选 0 款')).toBeTruthy()
    expect(await screen.findByText(/原勾选商品已变化，未自动扩大审稿范围/)).toBeTruthy()
    fireEvent.click(blocked)
    expect(boardSpy).not.toHaveBeenCalled()
    expect(open).not.toHaveBeenCalled()
    first.unmount()
    cleanup()

    const partial = render(
      <Harness
        plan={plan}
        initial={{ type: 'series', project: project.id, checks: [rows[0].unit, stale] }}
        onOpen={open}
      />,
    )
    await screen.findByRole('heading', { name: project.name })
    expect((screen.getByLabelText('选择 LFT-01') as HTMLInputElement).checked).toBe(true)
    expect(
      screen.getByRole('button', { name: '用已选商品搭摄影棚' }).textContent,
    ).toContain('搭摄影棚 · 1 款')
    expect(await screen.findByText(/部分原勾选商品已失效，已保留仍有效的 1 款勾选/)).toBeTruthy()
    partial.unmount()
  })

  it('其他项目与重新打开记录不沿用返回的显式勾选', async () => {
    const plan = makePlan()
    const rowsA = [makeRow(1, 'LFT-01'), makeRow(2, 'LFT-02'), makeRow(3, 'LFT-03')]
    const rowsB = [makeRow(4, 'LFT-04'), makeRow(5, 'LFT-05'), makeRow(6, 'LFT-06')]
    const projectA = makeProject(plan, rowsA, '项目 A 系列')
    const projectB = makeProject(plan, rowsB, '项目 B 系列')
    vi.spyOn(series, 'histories').mockResolvedValue([makeSummary(projectA), makeSummary(projectB)])
    vi.spyOn(series, 'get').mockImplementation(async (uid) =>
      uid === projectA.id ? projectA : projectB,
    )
    const open = vi.fn()
    render(
      <Harness
        plan={plan}
        initial={{ type: 'series', project: projectA.id, checks: [rowsA[0].unit, rowsA[1].unit] }}
        onOpen={open}
      />,
    )
    await screen.findByRole('heading', { name: projectA.name })
    expect(
      screen.getByRole('button', { name: '用已选商品搭摄影棚' }).textContent,
    ).toContain('搭摄影棚 · 2 款')
    fireEvent.click(screen.getByRole('button', { name: '制作记录' }))
    fireEvent.click(await screen.findByRole('button', { name: new RegExp(projectB.name) }))
    await screen.findByRole('heading', { name: projectB.name })
    expect(
      screen.getByRole('button', { name: '用已选商品搭摄影棚' }).textContent,
    ).toContain('搭摄影棚 · 3 款')
    expect((screen.getByLabelText('选择 LFT-04') as HTMLInputElement).checked).toBe(false)
    expect(screen.getByText('当前 3 款')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: '制作记录' }))
    fireEvent.click(await screen.findByRole('button', { name: new RegExp(projectA.name) }))
    await screen.findByRole('heading', { name: projectA.name })
    expect(
      screen.getByRole('button', { name: '用已选商品搭摄影棚' }).textContent,
    ).toContain('搭摄影棚 · 3 款')
    expect((screen.getByLabelText('选择 LFT-01') as HTMLInputElement).checked).toBe(false)
    expect(screen.getByText('当前 3 款')).toBeTruthy()
  })
  it('已知资料已变更时点名货号并给出可执行路径，取消该货号后按有效范围继续', async () => {
    const plan = makePlan()
    const rows = [makeRow(1, 'LFT-01'), makeRow(2, 'LFT-02'), makeRow(3, 'LFT-03')]
    const project = makeProject(plan, rows, 'stale 勾选测试')
    project.lines = project.lines.map((line) =>
      line.unit === rows[2].unit ? { ...line, stale: true } : line,
    )
    vi.spyOn(series, 'get').mockResolvedValue(project)
    const boardSpy = vi
      .spyOn(api, 'board')
      .mockResolvedValue(makeBoard(plan, rows, [rows[1]]))
    const open = vi.fn()
    render(
      <Harness plan={plan} initial={{ type: 'series', project: project.id }} onOpen={open} />,
    )
    await screen.findByRole('heading', { name: project.name })
    fireEvent.click(screen.getByLabelText('选择 LFT-02'))
    fireEvent.click(screen.getByLabelText('选择 LFT-03'))
    await waitFor(() =>
      expect(
        screen.getByRole('button', { name: '用已选商品搭摄影棚' }).textContent,
      ).toContain('搭摄影棚 · 2 款'),
    )
    fireEvent.click(screen.getByRole('button', { name: '用已选商品搭摄影棚' }))
    const alert = await screen.findByRole('alert')
    expect(alert.textContent).toContain('当前审稿商品已变化或部分商品缺失，未打开实景摄影棚')
    expect(alert.textContent).toContain('LFT-03 资料已变更')
    expect(alert.textContent).toContain('查看方案')
    expect(alert.textContent).toContain('只勾选资料未变的商品再搭棚')
    expect(alert.textContent).not.toContain('LFT-02 资料已变更')
    expect(boardSpy).not.toHaveBeenCalled()
    expect(open).not.toHaveBeenCalled()

    fireEvent.click(screen.getByLabelText('选择 LFT-03'))
    await waitFor(() =>
      expect(
        screen.getByRole('button', { name: '用已选商品搭摄影棚' }).textContent,
      ).toContain('搭摄影棚 · 1 款'),
    )
    fireEvent.click(screen.getByRole('button', { name: '用已选商品搭摄影棚' }))
    await waitFor(() => expect(open).toHaveBeenCalledOnce())
    expect(boardSpy).toHaveBeenCalledWith(plan.id, ALL, [rows[1].unit])
    expect(open.mock.calls[0][0]).toMatchObject({
      loftIntake: { items: [expect.objectContaining({ sku: 'LFT-02' })] },
    })
    await waitFor(() => expect(screen.queryByText(/LFT-03 资料已变更/)).toBeNull())
  })

  it('后台资料变化后 board 校验点名受影响货号，改选有效商品后继续且不残留旧错误', async () => {
    const plan = makePlan()
    const rows = [makeRow(1, 'LFT-01'), makeRow(2, 'LFT-02'), makeRow(3, 'LFT-03')]
    const project = makeProject(plan, rows, '后台变更测试')
    const changed = { ...rows[2], stamp: hash(next()) }
    vi.spyOn(series, 'get').mockResolvedValue(project)
    const boardSpy = vi
      .spyOn(api, 'board')
      .mockResolvedValueOnce(makeBoard(plan, rows, [rows[1], changed]))
      .mockResolvedValueOnce(makeBoard(plan, rows, [rows[1]]))
    const open = vi.fn()
    render(
      <Harness plan={plan} initial={{ type: 'series', project: project.id }} onOpen={open} />,
    )
    await screen.findByRole('heading', { name: project.name })
    fireEvent.click(screen.getByLabelText('选择 LFT-02'))
    fireEvent.click(screen.getByLabelText('选择 LFT-03'))
    await waitFor(() =>
      expect(
        screen.getByRole('button', { name: '用已选商品搭摄影棚' }).textContent,
      ).toContain('搭摄影棚 · 2 款'),
    )
    fireEvent.click(screen.getByRole('button', { name: '用已选商品搭摄影棚' }))
    const alert = await screen.findByRole('alert')
    expect(alert.textContent).toContain('当前审稿商品已变化或部分商品缺失，未打开实景摄影棚')
    expect(alert.textContent).toContain('LFT-03 资料已变更')
    expect(alert.textContent).toContain('查看方案')
    expect(alert.textContent).toContain('只勾选资料未变的商品再搭棚')
    expect(boardSpy).toHaveBeenCalledWith(plan.id, ALL, [rows[1].unit, rows[2].unit])
    expect(open).not.toHaveBeenCalled()

    fireEvent.click(screen.getByLabelText('选择 LFT-03'))
    await waitFor(() =>
      expect(
        screen.getByRole('button', { name: '用已选商品搭摄影棚' }).textContent,
      ).toContain('搭摄影棚 · 1 款'),
    )
    fireEvent.click(screen.getByRole('button', { name: '用已选商品搭摄影棚' }))
    await waitFor(() => expect(open).toHaveBeenCalledOnce())
    expect(boardSpy).toHaveBeenLastCalledWith(plan.id, ALL, [rows[1].unit])
    expect(open.mock.calls[0][0]).toMatchObject({
      loftIntake: { items: [expect.objectContaining({ sku: 'LFT-02' })] },
    })
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('多条资料变化最多列出三条货号并说明总数', async () => {
    const plan = makePlan()
    const rows = Array.from({ length: 5 }, (_, i) => makeRow(i + 1, 'LFT-0' + (i + 1)))
    const project = makeProject(plan, rows, '多条 stale 测试')
    project.lines = project.lines.map((line, index) =>
      index < 4 ? { ...line, stale: true } : line,
    )
    vi.spyOn(series, 'get').mockResolvedValue(project)
    const boardSpy = vi.spyOn(api, 'board')
    const open = vi.fn()
    render(
      <Harness plan={plan} initial={{ type: 'series', project: project.id }} onOpen={open} />,
    )
    await screen.findByRole('heading', { name: project.name })
    for (const sku of ['LFT-01', 'LFT-02', 'LFT-03', 'LFT-04']) {
      fireEvent.click(screen.getByLabelText('选择 ' + sku))
    }
    await waitFor(() =>
      expect(
        screen.getByRole('button', { name: '用已选商品搭摄影棚' }).textContent,
      ).toContain('搭摄影棚 · 4 款'),
    )
    fireEvent.click(screen.getByRole('button', { name: '用已选商品搭摄影棚' }))
    const alert = await screen.findByRole('alert')
    expect(alert.textContent).toContain('LFT-01、LFT-02、LFT-03 等共 4 款')
    expect(alert.textContent).not.toContain('LFT-04')
    expect(alert.textContent).toContain('查看方案')
    expect(alert.textContent).toContain('只勾选资料未变的商品再搭棚')
    expect(boardSpy).not.toHaveBeenCalled()
    expect(open).not.toHaveBeenCalled()
  })
})

describe('系列项目返回参数', () => {
  it('launch 优先读取 win.seriesProject，也保留 URL series 直达', () => {
    const plan = makePlan()
    const project = uid(next())
    const checks = [uid(next()), uid(next())]
    history.replaceState(null, '', '/')
    expect(
      entry({
        view: 'launch',
        launchPlan: plan.id,
        launchPane: 'series',
        seriesProject: project,
        seriesChecks: checks,
      }),
    ).toMatchObject({
      plan: plan.id,
      panel: { type: 'series', mode: 'studio', project, checks },
    })
    expect(
      returnWindow({
        view: 'loft',
        fromSeries: true,
        launchPlan: plan.id,
        launchPane: 'series',
        seriesProject: project,
        seriesChecks: checks,
      }),
    ).toMatchObject({ seriesProject: project, seriesChecks: checks })
    history.replaceState(null, '', '/?series=' + project)
    const viaUrl = entry({ view: 'launch', launchPlan: plan.id })
    expect(viaUrl).toMatchObject({
      plan: plan.id,
      panel: { type: 'series', mode: 'studio', project },
    })
    expect((viaUrl.panel as Extract<Panel, { type: 'series' }>).checks).toBeUndefined()
    const noProject = entry({
      view: 'launch',
      launchPlan: plan.id,
      launchPane: 'series',
      seriesChecks: checks,
    })
    expect((noProject.panel as Extract<Panel, { type: 'series' }>).checks).toBeUndefined()
  })
})

// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { StudioError, getBlob } from './api'
import type { DeskProps } from './DeskWindows'
import SelectionWorkspace from './SelectionWorkspace'
import {
  countStatuses,
  templateApi,
  type SelectionCandidate,
  type SelectionDetail,
  type Status,
} from './templates'

vi.mock('./api', async (origin) => ({
  ...(await origin<typeof import('./api')>()),
  getBlob: vi.fn(async () => new Blob([new Uint8Array([137, 80, 78, 71])], { type: 'image/png' })),
}))

const uid = (n: number) => n.toString(16).padStart(32, '0')
const candidate = (n: number, id: string): SelectionCandidate =>
  ({
    id,
    index: n,
    product_id: uid(300 + n),
    sku_id: `SKU-${n}`,
    product_name: `活动商品${n}`,
    selling_point: `卖点${n}`,
    price: String(n * 10),
    shot: '活动主图样板',
    channel_key: '1:1',
    width: 800,
    height: 800,
    file_url: `/api/v1/studio-batch/selections/${id}/candidates/${id}/file`,
    thumbnail_url: `/api/v1/studio-batch/selections/${id}/candidates/${id}/thumbnail`,
    sha256: 'a'.repeat(64),
    render_hash: 'b'.repeat(64),
    status: 'unselected',
    note: '',
    update_note: '',
    available: true,
    editable: true,
    locked_reason: '',
    media_name: `新品-${n}.png`,
    board: { x: 0, y: 0, zoom: 1, fill: 'extend', paper: '#fff', veil: 'none', transparent: false, items: [] },
    snapshot: { version: 1, channels: ['1:1'], boards: {}, brand: null },
  }) as unknown as SelectionCandidate

function makeSelection(
  over: Partial<SelectionDetail> = {},
  candidates?: SelectionCandidate[],
): SelectionDetail {
  const id = over.id ?? uid(60)
  const list = candidates ?? [candidate(1, uid(201)), candidate(2, uid(202))]
  const counts = countStatuses(list)
  return {
    id,
    revision: 1,
    updated: '2026-12-27T00:00:00Z',
    name: '活动主图 · 选稿',
    source_kind: 'template_draft',
    source_id: uid(70),
    draft_id: uid(50),
    job_id: null,
    draft_revision: 1,
    template_name: '',
    created_at: '2026-12-27T00:00:00Z',
    total: list.filter((c) => c.available).length,
    removed_count: 0,
    counts: { ...counts },
    candidates: list,
    ...over,
  } as SelectionDetail
}

function mount(sel: SelectionDetail, win?: DeskProps['win']) {
  const showWork = vi.fn()
  const setPage = vi.fn()
  const props: DeskProps = {
    s: { showWork, setPage } as unknown as DeskProps['s'],
    win: win ?? { view: 'selection', selectionId: sel.id },
    close: vi.fn(),
    canvas: vi.fn(),
  }
  render(<SelectionWorkspace {...props} />)
  return { showWork, setPage }
}

function deferred<T>() {
  let resolve!: (v: T) => void
  let reject!: (e: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

beforeEach(() => {
  HTMLDialogElement.prototype.showModal ??= function () {
    this.open = true
  }
  HTMLDialogElement.prototype.close ??= function () {
    this.open = false
  }
  URL.createObjectURL = vi.fn(() => 'blob:selection')
  URL.revokeObjectURL = vi.fn()
  vi.mocked(getBlob).mockResolvedValue(
    new Blob([new Uint8Array([137, 80, 78, 71])], { type: 'image/png' }),
  )
})
afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  vi.clearAllMocks()
  localStorage.clear()
  sessionStorage.clear()
  history.replaceState(null, '', '/')
})

describe('选稿离开前的未落盘标记', () => {
  it('样板选稿点通过后立即返回会先保存，失败留在本页并可用原备份重试', async () => {
    vi.useRealTimers()
    const sel = makeSelection()
    vi.spyOn(templateApi, 'syncSelection').mockResolvedValue(sel)
    vi.spyOn(templateApi, 'selection').mockResolvedValue(sel)
    vi.spyOn(templateApi, 'exports').mockResolvedValue([])
    const first = deferred<SelectionDetail>()
    const save = vi
      .spyOn(templateApi, 'saveDecisions')
      .mockImplementationOnce(() => first.promise)
      .mockImplementation(async (_id, revision, decisions) => {
        const candidates = sel.candidates.map((c) => {
          const d = decisions.find((row) => row.candidate_id === c.id)
          return d ? { ...c, status: d.status as Status, note: d.note } : c
        })
        return { ...sel, revision: revision + 1, candidates, counts: countStatuses(candidates) }
      })
    const { showWork } = mount(sel)
    await screen.findByRole('heading', { name: '活动主图 · 选稿' })
    fireEvent.keyDown(screen.getByRole('dialog', { name: '批量选稿' }), { key: '1' })
    expect(screen.getByRole('button', { name: '通过 1' })).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: '返回样板草稿' }))
    await waitFor(() => expect(save).toHaveBeenCalledTimes(1))
    expect(save.mock.calls[0][1]).toBe(1)
    expect(save.mock.calls[0][2]).toEqual([
      { candidate_id: sel.candidates[0].id, status: 'approved', note: '' },
    ])
    expect(showWork).not.toHaveBeenCalled()
    await act(async () => {
      first.reject(new Error('离线保存失败'))
      await Promise.resolve()
    })
    await waitFor(() => expect(screen.getAllByText(/离线保存失败/).length).toBeGreaterThan(0))
    expect(showWork).not.toHaveBeenCalled()
    expect(localStorage.getItem('mira.selectionPending.' + sel.id)).toContain('approved')
    fireEvent.click(screen.getByRole('button', { name: '重试保存' }))
    await waitFor(() => expect(save).toHaveBeenCalledTimes(2))
    await waitFor(() => expect(localStorage.getItem('mira.selectionPending.' + sel.id)).toBeNull())
    fireEvent.click(screen.getByRole('button', { name: '返回样板草稿' }))
    await waitFor(() =>
      expect(showWork).toHaveBeenCalledWith({ view: 'templates', draftId: uid(50) }),
    )
  })

  it('多窗口冲突时留在本页保留本地标记与备份，不静默离开', async () => {
    const sel = makeSelection()
    vi.spyOn(templateApi, 'syncSelection').mockResolvedValue(sel)
    vi.spyOn(templateApi, 'selection').mockResolvedValue(sel)
    vi.spyOn(templateApi, 'exports').mockResolvedValue([])
    vi.spyOn(templateApi, 'saveDecisions').mockRejectedValueOnce(
      new StudioError('REVISION_CONFLICT', '选稿结论已在另一窗口更新', 409),
    )
    const { showWork } = mount(sel)
    await screen.findByRole('heading', { name: '活动主图 · 选稿' })
    fireEvent.keyDown(screen.getByRole('dialog', { name: '批量选稿' }), { key: '1' })
    fireEvent.click(screen.getByRole('button', { name: '返回样板草稿' }))
    await waitFor(() => expect(screen.getAllByText(/另一窗口已更新选稿结论/).length).toBeGreaterThan(0))
    expect(showWork).not.toHaveBeenCalled()
    expect(screen.getByRole('button', { name: '通过 1' })).toBeTruthy()
    expect(localStorage.getItem('mira.selectionPending.' + sel.id)).toContain('approved')
  })

  it('从核价进入的批量选稿，侧栏回到批量改图并定位当前图，顶部仍回核价', async () => {
    const locked = { ...candidate(1, uid(201)), editable: false }
    const sel = makeSelection(
      { source_kind: 'campaign', source_id: uid(31), draft_id: null, job_id: null },
      [locked],
    )
    vi.spyOn(templateApi, 'syncSelection').mockResolvedValue(sel)
    vi.spyOn(templateApi, 'selection').mockResolvedValue(sel)
    vi.spyOn(templateApi, 'exports').mockResolvedValue([])
    const { showWork } = mount(sel, {
      view: 'selection',
      selectionId: sel.id,
      fromCatalog: true,
      fromPricing: true,
      priceQuery: 'SKU-1',
      catalogId: uid(77),
    })
    await screen.findByRole('heading', { name: '活动主图 · 选稿' })
    fireEvent.click(screen.getByRole('button', { name: '回到批量改图' }))
    await waitFor(() =>
      expect(showWork).toHaveBeenCalledWith(
        expect.objectContaining({
          view: 'campaign',
          campaignId: uid(31),
          focusId: uid(201),
          fromCatalog: true,
          fromPricing: true,
          catalogId: uid(77),
          priceQuery: 'SKU-1',
        }),
      ),
    )
    showWork.mockClear()
    fireEvent.click(screen.getByRole('button', { name: '返回商品核价' }))
    await waitFor(() =>
      expect(showWork).toHaveBeenCalledWith(
        expect.objectContaining({ view: 'pricing', catalogId: uid(77) }),
      ),
    )
  })

  it('非批量改图来源不显示回到批量改图文案，侧栏返回仍回到原来源', async () => {
    const locked = { ...candidate(1, uid(201)), editable: false }
    const sel = makeSelection({}, [locked])
    vi.spyOn(templateApi, 'syncSelection').mockResolvedValue(sel)
    vi.spyOn(templateApi, 'selection').mockResolvedValue(sel)
    vi.spyOn(templateApi, 'exports').mockResolvedValue([])
    const { showWork } = mount(sel, {
      view: 'selection',
      selectionId: sel.id,
      fromCatalog: true,
      fromPricing: true,
      priceQuery: 'SKU-1',
      catalogId: uid(77),
    })
    await screen.findByRole('heading', { name: '活动主图 · 选稿' })
    expect(screen.queryByRole('button', { name: /回到批量改图/ })).toBeNull()
    expect(screen.queryByText(/在批量改图中编辑/)).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: '返回原批次修改' }))
    await waitFor(() =>
      expect(showWork).toHaveBeenCalledWith(
        expect.objectContaining({ view: 'pricing', catalogId: uid(77) }),
      ),
    )
  })

  it('导出成功后下载失败会在对话框内提示，并可再次下载', async () => {
    const approved = { ...candidate(1, uid(201)), status: 'approved' as const }
    const sel = makeSelection({}, [approved])
    vi.spyOn(templateApi, 'syncSelection').mockResolvedValue(sel)
    vi.spyOn(templateApi, 'selection').mockResolvedValue(sel)
    vi.spyOn(templateApi, 'exports').mockResolvedValue([])
    const compliance = {
      passed: true,
      hits: [],
      checked_text_count: 1,
      wordlist_version: 'test',
      ocr_claimed: false,
      note: '',
    }
    vi.spyOn(templateApi, 'exportCheck').mockResolvedValue({
      selection_id: sel.id,
      revision: 1,
      filter: 'all',
      crosses_filter: false,
      approved_count: 1,
      file_count: 1,
      items: [
        {
          candidate_id: approved.id,
          index: 1,
          sku_id: approved.sku_id,
          product_name: approved.product_name,
          shot: approved.shot,
          channel_key: '1:1',
          width: 800,
          height: 800,
          filename: 'a.png',
          sha256: 'a'.repeat(64),
        },
      ],
      compliance,
    } as never)
    const record = {
      id: uid(900),
      selection_id: sel.id,
      name: '导出',
      status: 'succeeded',
      revision: 1,
      filter: 'all',
      crosses_filter: false,
      file_count: 1,
      done: 1,
      size: 123,
      sha256: 'c'.repeat(64),
      error: '',
      created_at: '2026-12-27T00:00:00Z',
      updated_at: '2026-12-27T00:00:00Z',
      file_url: '/api/v1/studio-batch/selection-exports/' + uid(900) + '/file',
      download_name: 'a.zip',
      compliance,
      items: [
        {
          candidate_id: approved.id,
          sku_id: approved.sku_id,
          product_name: approved.product_name,
          shot: approved.shot,
          channel_key: '1:1',
          filename: 'a.png',
          width: 800,
          height: 800,
          size: 123,
          sha256: 'a'.repeat(64),
        },
      ],
    }
    vi.spyOn(templateApi, 'exportSelection').mockResolvedValue(record as never)
    mount(sel)
    await screen.findByRole('heading', { name: '活动主图 · 选稿' })
    fireEvent.click(screen.getByRole('button', { name: /导出通过稿/ }))
    const dialog = await screen.findByRole('dialog', { name: '导出核对与确认' })
    fireEvent.click(within(dialog).getByLabelText('确认导出清单'))
    fireEvent.click(within(dialog).getByRole('button', { name: /确认导出 ZIP/ }))
    expect(await within(dialog).findByText('已生成 ZIP：1 张成片')).toBeTruthy()
    vi.mocked(getBlob).mockRejectedValueOnce(new Error('本机文件暂时无法读取'))
    fireEvent.click(within(dialog).getByRole('button', { name: /下载 ZIP/ }))
    expect(await within(dialog).findByText(/本机文件暂时无法读取/)).toBeTruthy()
    expect((within(dialog).getByRole('button', { name: /下载 ZIP/ }) as HTMLButtonElement).disabled).toBe(false)
  })

  it('批量任务选稿返回原批次前同样等待保存完成', async () => {
    const sel = makeSelection({ source_kind: 'batch_job', draft_id: null, job_id: uid(70) })
    vi.spyOn(templateApi, 'syncSelection').mockResolvedValue(sel)
    vi.spyOn(templateApi, 'selection').mockResolvedValue(sel)
    vi.spyOn(templateApi, 'exports').mockResolvedValue([])
    const done = deferred<SelectionDetail>()
    const save = vi.spyOn(templateApi, 'saveDecisions').mockImplementationOnce(() => done.promise)
    const { showWork, setPage } = mount(sel)
    await screen.findByRole('heading', { name: '活动主图 · 选稿' })
    fireEvent.keyDown(screen.getByRole('dialog', { name: '批量选稿' }), { key: '2' })
    fireEvent.click(screen.getByRole('button', { name: '返回原批次' }))
    await waitFor(() => expect(save).toHaveBeenCalledTimes(1))
    expect(showWork).not.toHaveBeenCalled()
    expect(setPage).not.toHaveBeenCalled()
    const candidates = sel.candidates.map((c, i) =>
      i === 0 ? { ...c, status: 'needs_revision' as const } : c,
    )
    await act(async () => {
      done.resolve({ ...sel, revision: 2, candidates, counts: countStatuses(candidates) })
      await Promise.resolve()
    })
    await waitFor(() => expect(showWork).toHaveBeenCalledWith(undefined))
    expect(setPage).toHaveBeenCalledWith('batch')
  })
})

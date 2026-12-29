// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { getBlob } from './api'
import type { DeskProps } from './DeskWindows'
import SelectionWorkspace from './SelectionWorkspace'
import {
  countStatuses,
  formatBytes,
  templateApi,
  type SelectionCandidate,
  type SelectionDetail,
  type SelectionExport,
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

function makeSelection(selId = uid(60)): SelectionDetail {
  const id = selId
  const approved = { ...candidate(1, uid(201)), status: 'approved' as const }
  const list = [approved]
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
    total: 1,
    removed_count: 0,
    counts: { ...counts },
    candidates: list,
  } as SelectionDetail
}

const compliance = {
  passed: true,
  hits: [],
  checked_text_count: 3,
  wordlist_version: 'test',
  ocr_claimed: false,
  note: '',
}
const SIZE = 1_698_693

function exportRecord(
  selId: string,
  n: number,
  over: Partial<SelectionExport> = {},
): SelectionExport {
  return {
    id: uid(900 + n),
    selection_id: selId,
    name: `历史导出 ${n}`,
    status: 'succeeded',
    revision: 1,
    filter: 'all',
    crosses_filter: false,
    file_count: 3,
    done: 3,
    size: SIZE,
    sha256: 'c'.repeat(64),
    error: '',
    created_at: '2026-12-27T12:23:34Z',
    updated_at: '2026-12-27T12:23:34Z',
    file_url: '/api/v1/studio-batch/selection-exports/' + uid(900 + n) + '/file',
    download_name: `选稿-${n}.zip`,
    compliance,
    items: [],
    ...over,
  } as SelectionExport
}

function localTime(value: string) {
  const when = new Date(value)
  const pad = (n: number) => String(n).padStart(2, '0')
  return (
    when.getFullYear() +
    '-' +
    pad(when.getMonth() + 1) +
    '-' +
    pad(when.getDate()) +
    ' ' +
    pad(when.getHours()) +
    ':' +
    pad(when.getMinutes()) +
    ':' +
    pad(when.getSeconds())
  )
}

function mountSelection(sel: SelectionDetail) {
  const props: DeskProps = {
    s: { showWork: vi.fn(), setPage: vi.fn() } as unknown as DeskProps['s'],
    win: { view: 'selection', selectionId: sel.id },
    close: vi.fn(),
    canvas: vi.fn(),
  }
  render(<SelectionWorkspace {...props} />)
}

beforeEach(() => {
  HTMLDialogElement.prototype.showModal = function (this: HTMLDialogElement) {
    this.setAttribute('open', '')
  }
  HTMLDialogElement.prototype.close = function (this: HTMLDialogElement) {
    this.removeAttribute('open')
  }
  URL.createObjectURL = vi.fn(() => 'blob:selection-export')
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

describe('批量选稿当前批历史导出', () => {
  it('默认 4 条在 390/1280 均可读可点，同秒同版有独立序号/文件名/aria-label 且可展开已加载历史', async () => {
    const sel = makeSelection()
    const exportsList = [
      exportRecord(sel.id, 1, { created_at: '2026-12-27T12:23:34Z' }),
      exportRecord(sel.id, 2, {
        created_at: '2026-12-27T12:23:35Z',
        filter: 'approved',
        crosses_filter: true,
      }),
      exportRecord(sel.id, 3, {
        created_at: '2026-12-27T12:23:35Z',
        filter: 'approved',
        crosses_filter: true,
      }),
      exportRecord(sel.id, 4, { created_at: '2026-12-26T09:08:07Z' }),
      exportRecord(sel.id, 5, {
        created_at: '2026-12-25T08:00:00Z',
        status: 'failed',
        file_url: null,
        error: '旧记录失败',
      }),
      exportRecord(sel.id, 6, { created_at: '2026-12-24T07:06:05Z' }),
    ]
    const exportsSpy = vi.spyOn(templateApi, 'exports').mockResolvedValue(exportsList)
    vi.spyOn(templateApi, 'syncSelection').mockResolvedValue(sel)
    vi.spyOn(templateApi, 'selection').mockResolvedValue(sel)
    vi.spyOn(templateApi, 'exportCheck').mockResolvedValue({
      selection_id: sel.id,
      revision: 1,
      filter: 'all',
      crosses_filter: false,
      approved_count: 1,
      file_count: 1,
      items: [],
      compliance,
    } as never)
    mountSelection(sel)
    await screen.findByRole('heading', { name: '活动主图 · 选稿' })
    fireEvent.click(screen.getByRole('button', { name: /导出通过稿/ }))
    const dialog = await screen.findByRole('dialog', { name: '导出核对与确认' })
    const history = dialog.querySelector('.tw-export-history') as HTMLElement
    expect(history).toBeTruthy()
    await waitFor(() =>
      expect(within(history).getAllByRole('listitem')).toHaveLength(4),
    )
    const initialExportCalls = exportsSpy.mock.calls.length
    const rows = within(history).getAllByRole('listitem')
    expect(rows[0].textContent).toContain(localTime(exportsList[0].created_at))
    expect(rows[0].textContent).toContain('选稿 v1')
    expect(rows[0].textContent).toContain('范围 全部')
    expect(rows[0].textContent).toContain('3 张')
    expect(rows[0].textContent).toContain(formatBytes(SIZE))
    expect(rows[0].textContent).toContain('已完成')
    expect(rows[0].getAttribute('title')).toBe('选稿-1.zip')
    expect(rows[1].getAttribute('title')).toBe('选稿-2.zip')
    expect(rows[2].getAttribute('title')).toBe('选稿-3.zip')
    expect(rows[1].textContent).toContain(localTime(exportsList[1].created_at))
    expect(rows[2].textContent).toContain(localTime(exportsList[2].created_at))
    expect(rows[1].textContent).toContain('范围 通过 · 跨筛选')
    expect(rows[2].textContent).toContain('范围 通过 · 跨筛选')
    expect(rows[1].textContent).toContain(formatBytes(SIZE))
    expect(rows[2].textContent).toContain(formatBytes(SIZE))
    expect(rows[0].textContent).not.toContain(localTime(exportsList[1].created_at))
    expect(rows[1].textContent).toContain(localTime(exportsList[1].created_at))
    expect(rows[2].textContent).toContain(localTime(exportsList[2].created_at))
    expect(rows[1].textContent?.match(/\d{2}:\d{2}:\d{2}/)?.[0]).toBe(
      rows[2].textContent?.match(/\d{2}:\d{2}:\d{2}/)?.[0],
    )
    const downloadButtons = within(history).getAllByRole('button', { name: /^下载第 / })
    expect(downloadButtons).toHaveLength(4)
    const names = downloadButtons.map((button) => button.getAttribute('aria-label'))
    expect(new Set(names).size).toBe(4)
    expect(names[0]).toContain('下载第 1 条历史导出')
    expect(names[0]).toContain('选稿-1.zip')
    expect(names[1]).toContain('下载第 2 条历史导出')
    expect(names[1]).toContain('选稿-2.zip')
    expect(names[2]).toContain('下载第 3 条历史导出')
    expect(names[2]).toContain('选稿-3.zip')
    for (const button of downloadButtons) {
      expect(button.textContent).toContain('下载')
      expect(button.textContent).not.toContain('选稿-')
    }
    expect(within(history).getByRole('button', { name: '展开已加载历史（6 条）' })).toBeTruthy()

    fireEvent.click(within(history).getByRole('button', { name: '展开已加载历史（6 条）' }))
    await waitFor(() => expect(within(history).getAllByRole('listitem')).toHaveLength(6))
    expect(within(history).getByRole('button', { name: '收起，只看最近 4 条' })).toBeTruthy()
    expect(within(history).getByTitle('选稿-5.zip').textContent).toContain('失败')
    expect(
      within(within(history).getByTitle('选稿-5.zip')).queryByRole('button'),
    ).toBeNull()
    expect(exportsSpy).toHaveBeenCalledTimes(initialExportCalls)
    fireEvent.click(within(history).getByRole('button', { name: '收起，只看最近 4 条' }))
    await waitFor(() => expect(within(history).getAllByRole('listitem')).toHaveLength(4))
    expect(exportsSpy).toHaveBeenCalledTimes(initialExportCalls)
  })

  it('点击同秒/不同时刻的记录会下载对应的原始导出快照', async () => {
    const sel = makeSelection()
    const first = exportRecord(sel.id, 1, { created_at: '2026-12-27T12:23:34Z' })
    const second = exportRecord(sel.id, 2, {
      created_at: '2026-12-27T12:23:35Z',
      download_name: '选稿-同秒A.zip',
    })
    const third = exportRecord(sel.id, 3, {
      created_at: '2026-12-27T12:23:35Z',
      download_name: '选稿-同秒B.zip',
    })
    vi.spyOn(templateApi, 'exports').mockResolvedValue([first, second, third])
    vi.spyOn(templateApi, 'syncSelection').mockResolvedValue(sel)
    vi.spyOn(templateApi, 'selection').mockResolvedValue(sel)
    vi.spyOn(templateApi, 'exportCheck').mockResolvedValue({
      selection_id: sel.id,
      revision: 1,
      filter: 'all',
      crosses_filter: false,
      approved_count: 1,
      file_count: 1,
      items: [],
      compliance,
    } as never)
    const clicks: string[] = []
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (
      this: HTMLAnchorElement,
    ) {
      clicks.push(this.download)
    })
    mountSelection(sel)
    await screen.findByRole('heading', { name: '活动主图 · 选稿' })
    fireEvent.click(screen.getByRole('button', { name: /导出通过稿/ }))
    const dialog = await screen.findByRole('dialog', { name: '导出核对与确认' })
    const history = dialog.querySelector('.tw-export-history') as HTMLElement
    await waitFor(() => expect(within(history).getAllByRole('listitem')).toHaveLength(3))

    const clickRecord = async (record: SelectionExport) => {
      const row = within(history).getByTitle(record.download_name)
      const button = within(row).getByRole('button', { name: new RegExp('下载第 ') })
      vi.mocked(getBlob).mockClear()
      clicks.length = 0
      fireEvent.click(button)
      await waitFor(() =>
        expect(vi.mocked(getBlob)).toHaveBeenCalledWith(
          '/api/v1/studio-batch/selection-exports/' + record.id + '/file',
        ),
      )
      expect(clicks).toEqual([record.download_name])
      await waitFor(() =>
        expect((within(row).getByRole('button') as HTMLButtonElement).disabled).toBe(false),
      )
    }
    await clickRecord(first)
    await clickRecord(second)
    await clickRecord(third)
  })
})

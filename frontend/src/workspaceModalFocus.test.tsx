// @vitest-environment jsdom
import { useRef, useState } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, configure, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { getBlob } from './api'
import type { DeskProps } from './DeskWindows'
import SelectionWorkspace, { useModalFocus } from './SelectionWorkspace'
import TemplatesWorkspace from './TemplatesWorkspace'
import {
  countStatuses,
  templateApi,
  type SelectionCandidate,
  type SelectionDetail,
} from './templates'

configure({ asyncUtilTimeout: 4000 })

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

function mountSelection(sel: SelectionDetail) {
  const showWork = vi.fn()
  const setPage = vi.fn()
  const props: DeskProps = {
    s: { showWork, setPage } as unknown as DeskProps['s'],
    win: { view: 'selection', selectionId: sel.id },
    close: vi.fn(),
    canvas: vi.fn(),
  }
  render(<SelectionWorkspace {...props} />)
  return { showWork, setPage }
}

beforeEach(() => {
  HTMLDialogElement.prototype.showModal = function (this: HTMLDialogElement) {
    this.setAttribute('open', '')
  }
  HTMLDialogElement.prototype.close = function (this: HTMLDialogElement) {
    this.removeAttribute('open')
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

describe('批量选稿自定义弹窗焦点', () => {
  it('大图检查打开时聚焦关闭按钮，Tab 不离开弹窗，Esc 关闭后回到放大检查', async () => {
    const sel = makeSelection()
    vi.spyOn(templateApi, 'syncSelection').mockResolvedValue(sel)
    vi.spyOn(templateApi, 'selection').mockResolvedValue(sel)
    vi.spyOn(templateApi, 'exports').mockResolvedValue([])
    mountSelection(sel)
    await screen.findByRole('heading', { name: '活动主图 · 选稿' })
    const trigger = screen.getByRole('button', { name: '放大检查' })
    trigger.focus()
    fireEvent.click(trigger)
    const dialog = await screen.findByRole('dialog', { name: '大图检查' })
    const close = within(dialog).getByRole('button', { name: '关闭大图检查' })
    expect(document.activeElement).toBe(close)
    fireEvent.keyDown(document.activeElement!, { key: 'Tab' })
    expect(document.activeElement).toBe(close)
    expect(dialog.contains(document.activeElement)).toBe(true)
    fireEvent.keyDown(document.activeElement!, { key: 'Escape' })
    await waitFor(() => expect(screen.queryByRole('dialog', { name: '大图检查' })).toBeNull())
    expect(document.activeElement).toBe(trigger)
  })

  it.each(['放大检查', '放大'])('首次载入后立即点一次「%s」，初始化不会覆盖操作', async (label) => {
    const sel = makeSelection()
    let resolveLoad!: (record: SelectionDetail) => void
    const load = new Promise<SelectionDetail>((resolve) => {
      resolveLoad = resolve
    })
    vi.spyOn(templateApi, 'syncSelection').mockReturnValue(load)
    vi.spyOn(templateApi, 'selection').mockResolvedValue(sel)
    vi.spyOn(templateApi, 'exports').mockResolvedValue([])
    mountSelection(sel)

    // Click at the first DOM commit, before a passive candidate reset could run.
    // The image below is published by a later effect, after the initial reset.
    let clicks = 0
    const observer = new MutationObserver(() => {
      const trigger = document.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`)
      if (!trigger || trigger.disabled) return
      observer.disconnect()
      trigger.focus()
      clicks++
      trigger.click()
    })
    observer.observe(document.body, { childList: true, subtree: true })
    try {
      resolveLoad(sel)
      await screen.findByAltText(/^活动商品1 .* 成片$/)
      expect(clicks).toBe(1)
      if (label === '放大') {
        expect(screen.getByText('125%')).toBeTruthy()
        return
      }
      const dialog = screen.getByRole('dialog', { name: '大图检查' })
      expect(within(dialog).getByRole('button', { name: '关闭大图检查' })).toBe(
        document.activeElement,
      )
      fireEvent.keyDown(document.activeElement!, { key: 'Escape' })
      expect(screen.queryByRole('dialog', { name: '大图检查' })).toBeNull()
      expect(document.activeElement).toBe(screen.getByRole('button', { name: '放大检查' }))
    } finally {
      observer.disconnect()
    }
  })

  it('先看整图，原始尺寸可居中滚动，收起和重开清零滚动位置', async () => {
    const sel = makeSelection()
    vi.spyOn(templateApi, 'syncSelection').mockResolvedValue(sel)
    vi.spyOn(templateApi, 'exports').mockResolvedValue([])
    mountSelection(sel)
    const trigger = await screen.findByRole('button', { name: '放大检查' })
    trigger.focus()
    fireEvent.click(trigger)
    const dialog = await screen.findByRole('dialog', { name: '大图检查' })
    const photo = await within(dialog).findByAltText('活动商品1 大图检查')
    const area = photo.parentElement!
    const close = within(dialog).getByRole('button', { name: '关闭大图检查' })
    expect(area.dataset.scale).toBe('fit')
    expect(within(dialog).queryByRole('button', { name: '原始尺寸' })).toBeNull()
    Object.defineProperties(photo, { naturalWidth: { value: 800 }, naturalHeight: { value: 800 } })
    Object.defineProperties(area, {
      clientWidth: { value: 600 }, clientHeight: { value: 500 },
      scrollWidth: { value: 800 }, scrollHeight: { value: 800 },
    })
    fireEvent.load(photo)
    expect(document.activeElement).toBe(close)
    fireEvent.keyDown(close, { key: 'Escape', isComposing: true })
    expect(dialog.isConnected).toBe(true)
    fireEvent.keyDown(close, { key: 'Tab', shiftKey: true })
    const enlarge = within(dialog).getByRole('button', { name: '原始尺寸' })
    expect(document.activeElement).toBe(enlarge)
    fireEvent.click(enlarge)
    expect(area.dataset.scale).toBe('original')
    expect(within(dialog).getByRole('region', { name: /使用方向键/ })).toBe(area)
    expect([area.scrollLeft, area.scrollTop]).toEqual([100, 150])
    fireEvent.keyDown(enlarge, { key: 'Tab' })
    expect(document.activeElement).toBe(close)
    fireEvent.keyDown(close, { key: 'Tab' })
    expect(document.activeElement).toBe(area)
    fireEvent.keyDown(area, { key: 'ArrowRight' })
    expect(within(dialog).getByAltText('活动商品1 大图检查')).toBe(photo)
    fireEvent.click(within(dialog).getByRole('button', { name: '适应窗口' }))
    expect([area.scrollLeft, area.scrollTop]).toEqual([0, 0])
    expect(area.dataset.scale).toBe('fit')
    fireEvent.click(enlarge)
    fireEvent.click(close)
    expect(document.activeElement).toBe(trigger)
    fireEvent.click(trigger)
    const again = screen.getByRole('dialog', { name: '大图检查' })
    expect((await within(again).findByAltText('活动商品1 大图检查')).parentElement!.dataset.scale).toBe('fit')
  })

  it('原图能够直接放下时不显示无效切换，窗口放大后自动回到整图', async () => {
    let resized!: ResizeObserverCallback
    const stop = vi.fn()
    vi.stubGlobal('ResizeObserver', class {
      constructor(callback: ResizeObserverCallback) { resized = callback }
      observe() {}
      disconnect() { stop() }
    })
    try {
      const sel = makeSelection()
      vi.spyOn(templateApi, 'syncSelection').mockResolvedValue(sel)
      vi.spyOn(templateApi, 'exports').mockResolvedValue([])
      mountSelection(sel)
      fireEvent.click(await screen.findByRole('button', { name: '放大检查' }))
      const dialog = screen.getByRole('dialog', { name: '大图检查' })
      const photo = await within(dialog).findByAltText('活动商品1 大图检查')
      const area = photo.parentElement!
      let height = 900
      Object.defineProperties(photo, { naturalWidth: { value: 800 }, naturalHeight: { value: 800 } })
      Object.defineProperties(area, { clientWidth: { value: 900 }, clientHeight: { get: () => height } })
      fireEvent.load(photo)
      expect(within(dialog).queryByRole('button', { name: '原始尺寸' })).toBeNull()
      height = 720
      act(() => resized([], {} as ResizeObserver))
      fireEvent.click(within(dialog).getByRole('button', { name: '原始尺寸' }))
      expect(area.dataset.scale).toBe('original')
      height = 920
      act(() => resized([], {} as ResizeObserver))
      expect(area.dataset.scale).toBe('fit')
      expect(within(dialog).queryByRole('button', { name: '适应窗口' })).toBeNull()
      fireEvent.click(within(dialog).getByRole('button', { name: '关闭大图检查' }))
      expect(stop).toHaveBeenCalledOnce()
    } finally {
      vi.unstubAllGlobals()
    }
  })

  it('用户切换候选后仍同步重置缩放并正常打开大图检查，关闭后焦点回到来源', async () => {
    const sel = makeSelection()
    vi.spyOn(templateApi, 'syncSelection').mockResolvedValue(sel)
    vi.spyOn(templateApi, 'selection').mockResolvedValue(sel)
    vi.spyOn(templateApi, 'exports').mockResolvedValue([])
    mountSelection(sel)
    await screen.findByRole('heading', { name: '活动主图 · 选稿' })
    fireEvent.click(screen.getByRole('button', { name: '放大' }))
    expect(screen.getByText('125%')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: '下一张' }))
    await waitFor(() => expect(screen.getByText('100%')).toBeTruthy())
    const trigger = screen.getByRole('button', { name: '放大检查' })
    trigger.focus()
    fireEvent.click(trigger)
    const dialog = await screen.findByRole('dialog', { name: '大图检查' })
    const close = within(dialog).getByRole('button', { name: '关闭大图检查' })
    expect(document.activeElement).toBe(close)
    fireEvent.keyDown(close, { key: 'Escape' })
    await waitFor(() => expect(screen.queryByRole('dialog', { name: '大图检查' })).toBeNull())
    expect(document.activeElement).toBe(trigger)
  })

  it('导出成功替换按钮后焦点仍在顶层，Tab 双向可到下载 ZIP，完成后回到来源', async () => {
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
    vi.spyOn(templateApi, 'exportSelection').mockResolvedValue({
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
    } as never)

    mountSelection(sel)
    await screen.findByRole('heading', { name: '活动主图 · 选稿' })
    const trigger = screen.getByRole('button', { name: /导出通过稿/ })
    trigger.focus()
    fireEvent.click(trigger)
    const dialog = await screen.findByRole('dialog', { name: '导出核对与确认' })
    expect(dialog.contains(document.activeElement)).toBe(true)
    expect(document.activeElement).toBe(
      within(dialog).getByRole('button', { name: '关闭导出核对' }),
    )
    fireEvent.click(within(dialog).getByLabelText('确认导出清单'))
    const confirm = within(dialog).getByRole('button', { name: /确认导出 ZIP/ })
    confirm.focus()
    fireEvent.click(confirm)
    expect(await within(dialog).findByText('已生成 ZIP：1 张成片')).toBeTruthy()
    await waitFor(() => expect(dialog.contains(document.activeElement)).toBe(true))
    expect(document.activeElement).not.toBe(document.body)

    const seen: string[] = []
    for (let i = 0; i < 5; i++) {
      fireEvent.keyDown(document.activeElement!, { key: 'Tab' })
      expect(dialog.contains(document.activeElement)).toBe(true)
      seen.push(document.activeElement?.textContent || '')
    }
    expect(seen.join(' ')).toContain('下载 ZIP')
    const close = within(dialog).getByRole('button', { name: '关闭导出核对' })
    close.focus()
    fireEvent.keyDown(close, { key: 'Tab', shiftKey: true })
    expect(document.activeElement).toBe(within(dialog).getByRole('button', { name: /下载 ZIP/ }))

    fireEvent.click(within(dialog).getByRole('button', { name: '完成' }))
    await waitFor(() =>
      expect(screen.queryByRole('dialog', { name: '导出核对与确认' })).toBeNull(),
    )
    expect(document.activeElement).toBe(trigger)
  })
  it('样板素材库浮层聚焦关闭控件，Tab 不离开且 Esc 关闭后回到跨项目选图', async () => {
    vi.spyOn(templateApi, 'templates').mockResolvedValue([])
    vi.spyOn(templateApi, 'drafts').mockResolvedValue([])
    vi.spyOn(templateApi, 'selections').mockResolvedValue([])
    vi.spyOn(templateApi, 'exports').mockResolvedValue([])
    vi.spyOn(templateApi, 'library').mockResolvedValue({ items: [] } as never)
    const props: DeskProps = {
      s: { id: uid(1), showWork: vi.fn(), setPage: vi.fn() } as unknown as DeskProps['s'],
      win: { view: 'templates' },
      close: vi.fn(),
      canvas: vi.fn(),
    }
    render(<TemplatesWorkspace {...props} />)
    const trigger = await screen.findByRole('button', { name: /跨项目选图/ })
    trigger.focus()
    fireEvent.click(trigger)
    const dialog = await screen.findByRole('dialog', { name: '跨项目选图' })
    const close = within(dialog).getByRole('button', { name: '关闭素材库' })
    expect(document.activeElement).toBe(close)
    fireEvent.keyDown(close, { key: 'Tab' })
    expect(dialog.contains(document.activeElement)).toBe(true)
    fireEvent.keyDown(document.activeElement!, { key: 'Escape' })
    await waitFor(() => expect(screen.queryByRole('dialog', { name: '跨项目选图' })).toBeNull())
    expect(document.activeElement).toBe(trigger)
  })
  it('两层同级原生 dialog 下导出成功/嵌套弹窗/关闭全程焦点不穿透背景', async () => {
    const batch = document.createElement('dialog')
    batch.setAttribute('open', '')
    batch.setAttribute('aria-label', '批量工作台背景')
    const backgroundButtons = ['上架交付', '商品中心', '全部', '未选稿', '通过'].map((label) => {
      const button = document.createElement('button')
      button.textContent = label
      button.setAttribute('data-background', 'batch')
      batch.appendChild(button)
      return button
    })
    document.body.appendChild(batch)
    try {
      const sel = prepareExportApproved()
      mountSelection(sel)
      await screen.findByRole('heading', { name: '活动主图 · 选稿' })
      const selectionDialog = document.querySelector('dialog.tw-dialog') as HTMLDialogElement
      expect(selectionDialog).toBeTruthy()
      expect(selectionDialog.open || selectionDialog.hasAttribute('open')).toBe(true)
      const trigger = screen.getByRole('button', { name: /导出通过稿/ })
      trigger.focus()
      fireEvent.click(trigger)
      const dialog = await screen.findByRole('dialog', { name: '导出核对与确认' })
      expect(dialog.contains(document.activeElement)).toBe(true)
      expect(backgroundButtons).not.toContain(document.activeElement)
      for (let i = 0; i < 5; i++) {
        fireEvent.keyDown(document.activeElement!, { key: 'Tab' })
        expect(dialog.contains(document.activeElement)).toBe(true)
        expect(backgroundButtons).not.toContain(document.activeElement)
      }
      fireEvent.click(within(dialog).getByLabelText('确认导出清单'))
      const confirm = within(dialog).getByRole('button', { name: /确认导出 ZIP/ })
      confirm.focus()
      fireEvent.click(confirm)
      expect(await within(dialog).findByText('已生成 ZIP：1 张成片')).toBeTruthy()
      await waitFor(() => expect(dialog.contains(document.activeElement)).toBe(true))

      const nested = document.createElement('dialog')
      nested.setAttribute('open', '')
      nested.setAttribute('aria-label', '上层嵌套原生弹窗')
      const nestedButton = document.createElement('button')
      nestedButton.textContent = '嵌套原生按钮'
      nested.appendChild(nestedButton)
      document.body.appendChild(nested)
      nestedButton.focus()
      expect(document.activeElement).toBe(nestedButton)
      const nestedTab = new KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true })
      nestedButton.dispatchEvent(nestedTab)
      expect(nestedTab.defaultPrevented).toBe(false)
      expect(document.activeElement).toBe(nestedButton)
      nested.remove()
      nestedButton.remove()
      await waitFor(() => expect(dialog.contains(document.activeElement)).toBe(true))
      const seen: string[] = []
      for (let i = 0; i < 4; i++) {
        fireEvent.keyDown(document.activeElement!, { key: 'Tab' })
        expect(dialog.contains(document.activeElement)).toBe(true)
        expect(backgroundButtons).not.toContain(document.activeElement)
        seen.push(document.activeElement?.textContent || '')
      }
      expect(seen.join(' ')).toContain('下载 ZIP')
      const close = within(dialog).getByRole('button', { name: '关闭导出核对' })
      close.focus()
      fireEvent.keyDown(close, { key: 'Tab', shiftKey: true })
      expect(document.activeElement).toBe(within(dialog).getByRole('button', { name: /下载 ZIP/ }))
      fireEvent.click(within(dialog).getByRole('button', { name: '完成' }))
      await waitFor(() =>
        expect(screen.queryByRole('dialog', { name: '导出核对与确认' })).toBeNull(),
      )
      expect(document.activeElement).toBe(trigger)
    } finally {
      batch.remove()
    }
  })
})

function prepareExportApproved() {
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
  vi.spyOn(templateApi, 'exportSelection').mockResolvedValue({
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
  } as never)
  return sel
}

function FocusHarness({
  open,
  initial,
  replaced,
}: {
  open: boolean
  initial?: boolean
  replaced?: boolean
}) {
  const ref = useRef<HTMLDivElement>(null)
  useModalFocus(ref, open)
  return (
    <>
      <button onClick={() => undefined}>背景按钮</button>
      {open && (
        <div ref={ref} role="dialog" aria-modal="true" aria-label="测试弹层" tabIndex={-1}>
          {replaced ? (
            <button>继续编辑（保留）</button>
          ) : (
            <button autoFocus={initial}>放弃修改</button>
          )}
          <button>保存并继续</button>
          <input aria-label="弹层输入" defaultValue="" />
        </div>
      )}
    </>
  )
}

describe('useModalFocus 通用行为', () => {
  it('打开聚焦首个可用控件，Tab/Shift+Tab 双向循环且忽略 Ctrl/Alt/Meta/输入法', () => {
    render(<FocusHarness open />)
    const dialog = screen.getByRole('dialog', { name: '测试弹层' })
    expect(document.activeElement).toBe(screen.getByRole('button', { name: '放弃修改' }))
    fireEvent.keyDown(document.activeElement!, { key: 'Tab' })
    expect(document.activeElement).toBe(screen.getByRole('button', { name: '保存并继续' }))
    fireEvent.keyDown(document.activeElement!, { key: 'Tab' })
    expect(document.activeElement).toBe(screen.getByLabelText('弹层输入'))
    fireEvent.keyDown(document.activeElement!, { key: 'Tab', shiftKey: true })
    expect(document.activeElement).toBe(screen.getByRole('button', { name: '保存并继续' }))
    expect(dialog.contains(document.activeElement)).toBe(true)
    const active = document.activeElement
    for (const options of [
      { key: 'Tab', ctrlKey: true },
      { key: 'Tab', altKey: true },
      { key: 'Tab', metaKey: true },
      { key: 'Tab', isComposing: true },
    ]) {
      const event = new KeyboardEvent('keydown', { ...options, bubbles: true, cancelable: true })
      active!.dispatchEvent(event)
      expect(event.defaultPrevented).toBe(false)
      expect(document.activeElement).toBe(active)
    }
  })

  it('异步替换/卸载原聚焦按钮后自动收回焦点，输入框聚焦时不被抢走', async () => {
    const view = render(<FocusHarness open />)
    const old = screen.getByRole('button', { name: '放弃修改' })
    old.focus()
    view.rerender(<FocusHarness open replaced />)
    await waitFor(() =>
      expect(screen.getByRole('dialog', { name: '测试弹层' }).contains(document.activeElement)).toBe(
        true,
      ),
    )
    expect(document.activeElement).toBe(
      screen.getByRole('button', { name: '继续编辑（保留）' }),
    )
    const input = screen.getByLabelText('弹层输入')
    input.focus()
    view.rerender(<FocusHarness open replaced />)
    expect(document.activeElement).toBe(input)
  })

  it('存在顶层原生 dialog 时不抢焦点也不拦截其 Tab，关闭后恢复', async () => {
    const view = render(<FocusHarness open />)
    expect(screen.getByRole('dialog', { name: '测试弹层' }).contains(document.activeElement)).toBe(
      true,
    )
    const native = document.createElement('dialog')
    native.setAttribute('open', '')
    native.setAttribute('aria-label', '嵌套原生弹窗')
    const nativeButton = document.createElement('button')
    nativeButton.textContent = '原生弹窗按钮'
    native.appendChild(nativeButton)
    document.body.appendChild(native)
    nativeButton.focus()
    try {
      expect(document.activeElement).toBe(nativeButton)
      const event = new KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true })
      nativeButton.dispatchEvent(event)
      expect(event.defaultPrevented).toBe(false)
      expect(document.activeElement).toBe(nativeButton)
    } finally {
      native.remove()
      nativeButton.remove()
    }
    view.rerender(<FocusHarness open replaced />)
    await waitFor(() =>
      expect(screen.getByRole('dialog', { name: '测试弹层' }).contains(document.activeElement)).toBe(
        true,
      ),
    )
  })

  it('上层原生 dialog 新增时不抢焦点，关闭后自动收回并恢复 Tab 双向', async () => {
    render(<FocusHarness open />)
    const dialog = screen.getByRole('dialog', { name: '测试弹层' })
    expect(dialog.contains(document.activeElement)).toBe(true)
    const native = document.createElement('dialog')
    native.setAttribute('open', '')
    native.setAttribute('aria-label', '上层原生弹窗')
    const nativeButton = document.createElement('button')
    nativeButton.textContent = '原生按钮'
    native.appendChild(nativeButton)
    document.body.appendChild(native)
    try {
      nativeButton.focus()
      expect(document.activeElement).toBe(nativeButton)
      const tab = new KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true })
      nativeButton.dispatchEvent(tab)
      expect(tab.defaultPrevented).toBe(false)
      expect(document.activeElement).toBe(nativeButton)
    } finally {
      native.remove()
      nativeButton.remove()
    }
    await waitFor(() => expect(dialog.contains(document.activeElement)).toBe(true))
    const active = document.activeElement as HTMLElement
    const tab = new KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true })
    active.dispatchEvent(tab)
    expect(tab.defaultPrevented).toBe(true)
    expect(dialog.contains(document.activeElement)).toBe(true)
  })

  it('关闭后焦点返回触发按钮；点击未聚焦时也用点击来源恢复', async () => {
    function Cycle() {
      const [open, setOpen] = useState(false)
      const ref = useRef<HTMLDivElement>(null)
      useModalFocus(ref, open)
      return (
        <>
          <button onClick={() => setOpen(true)}>触发浮层</button>
          {open && (
            <div ref={ref} role="dialog" aria-modal="true" aria-label="来源测试">
              <button onClick={() => setOpen(false)}>继续编辑</button>
              <button>危险操作</button>
            </div>
          )}
        </>
      )
    }
    render(<Cycle />)
    const trigger = screen.getByRole('button', { name: '触发浮层' })
    // fireEvent.click alone does not focus in jsdom; pointer/click capture must remember the source.
    fireEvent.click(trigger)
    const dialog = await screen.findByRole('dialog', { name: '来源测试' })
    expect(document.activeElement).toBe(within(dialog).getByRole('button', { name: '继续编辑' }))
    fireEvent.click(within(dialog).getByRole('button', { name: '继续编辑' }))
    await waitFor(() => expect(screen.queryByRole('dialog', { name: '来源测试' })).toBeNull())
    expect(document.activeElement).toBe(trigger)
  })
})

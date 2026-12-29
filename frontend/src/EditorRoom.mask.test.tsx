// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { EditorRoom } from './EditorRoom'
import { readState, samples } from './document'
import { blank, defaultBoard } from './recipe'
import type { Studio } from './studio'

const artState = vi.hoisted(() => ({
  merged: true,
  maskSource: 'trial-alpha',
  strokes: [] as { tool: string; size: number; points: number[] }[],
}))

vi.mock('./Artwork', async () => {
  const { blank: base, defaultBoard: board } = await import('./recipe')
  const boards = { '1:1': board, '3:4': board }
  return {
    useArtwork: () => ({
      merged: artState.merged,
      recipe: {
        ...base,
        baseMask: 'auto',
        boards,
        strokes: artState.strokes,
      },
      base: null,
      masks: null,
      original: null,
      source: { id: 'asset-a' },
      layer: null,
      reference: null,
      candidates: [],
      style: { texts: [] },
      hideLight: false,
      maskSource: artState.maskSource,
    }),
    useImage: () => ({ image: null }),
    Print: () => null,
    Pixels: () => null,
    boardPixels: () => ({}),
    renderPNG: async () => new Blob(),
  }
})

const channels = [
  { key: '1:1', label: '主图', width: 800, height: 800 },
  { key: '3:4', label: '小红书', width: 1080, height: 1440 },
]

function make(page: 'mask' | 'paint') {
  const doc = readState({ selected: 'a', ratio: '3:4', ratios: { a: '3:4', b: '1:1' } })
  return {
    page,
    doc,
    selected: samples[0],
    focusId: '',
    history: [],
    data: { assets: [], layers: [], versions: [], exports: [] },
    writer: { current: doc },
    service: { channels },
    busy: false,
    offline: false,
    running: undefined,
    canUndo: false,
    canRedo: false,
    undo: vi.fn(),
    edit: vi.fn(),
    close: vi.fn(),
    toastFor: vi.fn(),
    setPage: vi.fn(),
    setView: vi.fn(),
    startRepair: vi.fn(),
    act: vi.fn(),
    generatePatch: vi.fn(),
    design: {
      side: 'a',
      ratio: '3:4',
      channel: channels[1],
      edition: blank,
      board: defaultBoard,
      setRatio: vi.fn(),
    },
  } as unknown as Studio
}

beforeEach(() => {
  if (typeof HTMLDialogElement !== 'undefined') {
    HTMLDialogElement.prototype.showModal = function (this: HTMLDialogElement) {
      this.setAttribute('open', '')
    }
    HTMLDialogElement.prototype.close = function (this: HTMLDialogElement) {
      this.removeAttribute('open')
    }
  }
  artState.merged = true
  artState.maskSource = 'trial-alpha'
  artState.strokes = []
})

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

describe('主体修边面板标题与来源布局', () => {
  it('主体蒙版标题与蒙版来源同一行，两个操作按钮另起一行且来源文案正确', () => {
    const s = make('mask')
    render(<EditorRoom s={s} />)
    const heading = screen.getByRole('heading', { name: '主体蒙版' })
    const head = heading.parentElement!
    expect(head.classList.contains('mask-head')).toBe(true)
    expect(head.classList.contains('row')).toBe(true)
    expect(heading.className).not.toContain('mask-head')
    const select = screen.getByLabelText('蒙版来源')
    const selectBox = select.closest('.select')!
    expect(selectBox.parentElement).toBe(head)
    expect(head.contains(selectBox)).toBe(true)
    expect(select).toHaveProperty('value', 'auto')
    expect(within(select).getByRole('option', { name: '原图透明轮廓' })).toBeTruthy()
    expect(within(select).getByRole('option', { name: '空白蒙版' })).toBeTruthy()
    // 两个操作按钮在独立的下一行，不挤占标题和下拉
    const actions = document.querySelector('.edit-inspector .mask-actions')!
    expect(actions).not.toBeNull()
    expect(actions.classList.contains('row')).toBe(true)
    expect(actions.contains(selectBox)).toBe(false)
    const proof = within(actions as HTMLElement).getByRole('button', { name: '细节核对' })
    const repair = within(actions as HTMLElement).getByRole('button', { name: '用原图修复' })
    expect(proof.classList.contains('compact')).toBe(true)
    expect(repair.classList.contains('compact')).toBe(true)
    fireEvent.click(proof)
    expect(s.setView).toHaveBeenCalledWith('proof')
    fireEvent.click(repair)
    expect(s.startRepair).toHaveBeenCalledTimes(1)
    // 同面板其他标题结构不受局部样式影响
    const other = screen.getByRole('heading', { name: '修正轮廓' })
    expect(other.parentElement?.classList.contains('row')).toBe(true)
    expect(other.parentElement?.classList.contains('mask-head')).toBe(false)
  })

  it('局部重绘既有提示没有被标题布局改动影响', () => {
    artState.maskSource = 'edge'
    artState.strokes = [{ tool: 'paint', size: 0.04, points: [0.2, 0.2, 0.4, 0.4] }]
    render(<EditorRoom s={make('paint')} />)
    const input = screen.getByLabelText('重绘提示词')
    fireEvent.change(input, { target: { value: '' } })
    const hint = document.querySelector('.edit-inspector p[role="status"]')
    expect(hint?.textContent).toContain('请先填写重绘提示词')
  })
})

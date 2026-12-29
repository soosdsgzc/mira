// @vitest-environment jsdom
import { useState } from 'react'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  initialPage,
  setup,
  slots,
  type Art,
  type Design,
  type LoftKit,
  type Product,
  type State,
} from './api'
import { makeScene } from '../loft/model'
import { Editor } from './Editor'

const mocks = vi.hoisted(() => ({
  save: vi.fn(),
  load: vi.fn(),
  list: vi.fn(),
  version: vi.fn(),
}))

vi.mock('./api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./api')>()
  return {
    ...actual,
    events: { ...actual.events, save: mocks.save },
    load: mocks.load,
    loft: { list: mocks.list, version: mocks.version },
  }
})

vi.mock('./render', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./render')>()
  return {
    ...actual,
    paint: vi.fn(() => ({
      p1: { x: 10, y: 10, w: 100, h: 200 },
      p2: { x: 120, y: 10, w: 100, h: 200 },
      title: { x: 20, y: 20, w: 120, h: 30 },
      price: { x: 20, y: 60, w: 80, h: 30 },
    })),
  }
})

vi.mock('./Parts', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./Parts')>()
  return {
    ...actual,
    Pic: () => <span data-testid="pic" />,
  }
})

const BG = 'd'.repeat(64)
const products: Product[] = ['山雾', '栖木'].map((name, i) => ({
  name,
  sku: '0' + i,
  price: 5000,
  role: i ? '搭配' : '主推',
  unit: null,
  original: String(i + 1).repeat(64),
  image: String(i + 1).repeat(64),
  stamp: '',
  sub: '',
}))

const kit: LoftKit = {
  id: 'a'.repeat(32),
  revision: 2,
  updated: '2026-12-29T00:00:00Z',
  name: '窗边石台',
  scene: makeScene(BG, null),
}

function design(withLoft: boolean): Design {
  const d = setup(products, true)
  d.phases[1].price = 29900
  d.pages['100'] = {
    ...initialPage(),
    title: '手改主标题',
    locked: ['price'],
    moves: {
      title: { x: 0.02, y: -0.01, s: 1, shadow: 1 },
      p1: { x: 0.015, y: 0, s: 1.07, shadow: 0.85 },
    },
    ...(withLoft
      ? {
          loft: {
            id: kit.id,
            revision: 1,
            name: kit.name,
            scene: kit.scene,
          },
        }
      : {}),
  }
  return d
}

function stateFor(d: Design, revision = 1): State {
  const keys = slots(d)
  return {
    id: 'f'.repeat(32),
    revision,
    updated: '2026-12-29T00:00:00Z',
    design: d,
    signatures: Object.fromEntries(keys.map((k) => [k, 'a'.repeat(64)])),
    approved: {},
    notes: {},
    last: null,
    changed: [],
    removed: [],
    expired: false,
    warnings: [],
  }
}

beforeAll(() => {
  if (!HTMLDialogElement.prototype.showModal) {
    HTMLDialogElement.prototype.showModal = function showModal() {
      this.setAttribute('open', '')
    }
    HTMLDialogElement.prototype.close = function close() {
      this.removeAttribute('open')
    }
  }
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      disconnect() {}
      unobserve() {}
    },
  )
})

beforeEach(() => {
  mocks.list.mockResolvedValue([kit])
  mocks.version.mockImplementation(async (_id: string, revision: number) => ({
    ...kit,
    revision,
    scene: { ...kit.scene, light: revision === 1 ? -0.5 : 0.6 },
  }))
  mocks.load.mockImplementation(async (_d: Design, prev: Art = {}) => ({ ...prev, loaded: true }))
  mocks.save.mockImplementation(async (next: Design, prior?: State) =>
    stateFor(next, (prior?.revision ?? 0) + 1),
  )
})

afterEach(() => {
  cleanup()
  vi.clearAllMocks()
})

function renderEditor(d: Design) {
  const pending: Promise<void>[] = []
  const run = (fn: () => Promise<void>) => {
    pending.push(fn())
  }
  const flush = () =>
    act(async () => {
      while (pending.length) {
        const batch = pending.splice(0)
        await Promise.all(batch)
        await Promise.resolve()
      }
    })
  const setSpy = vi.fn()
  function Harness() {
    const [s, setState] = useState<State>(() => stateFor(d))
    return (
      <Editor
        s={s}
        set={(next) => {
          setSpy(next)
          setState(next)
        }}
        art={{}}
        images={vi.fn()}
        kits={[]}
        options={[]}
        run={run}
        reload={vi.fn(async () => {})}
        exit={vi.fn()}
        create={vi.fn(async () => {})}
      />
    )
  }
  render(<Harness />)
  return { flush, set: setSpy }
}

describe('活动编辑器接入摄影棚版本', () => {
  it('清晰显示当前摄影棚版本并可移除，保留标价、标题和手调位置', async () => {
    const source = design(true)
    const { flush, set } = renderEditor(source)
    expect(screen.getAllByText(/摄影棚 窗边石台 · V1/).length).toBeGreaterThan(0)
    const remove = screen.getByRole('button', { name: '移除摄影棚' })
    fireEvent.click(remove)
    await flush()
    expect(screen.getByText('移除摄影棚 窗边石台 · V1')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: '确认应用' }))
    await flush()
    expect(mocks.save).toHaveBeenCalledTimes(1)
    const savedDesign = mocks.save.mock.calls[0][0] as Design
    expect(savedDesign.pages['100'].loft).toBeUndefined()
    expect(savedDesign.pages['100'].title).toBe('手改主标题')
    expect(savedDesign.pages['100'].locked).toEqual(['price'])
    expect(savedDesign.pages['100'].moves).toEqual(source.pages['100'].moves)
    expect(savedDesign.phases[1].price).toBe(29900)
    expect(set).toHaveBeenCalledTimes(1)
    await waitFor(() => expect(screen.queryAllByText(/摄影棚 窗边石台 · V1/).length).toBe(0))
  })

  it('从编辑器选择摄影棚版本，确认后只用在当前稿并保留原有排版', async () => {
    const source = design(false)
    const { flush, set } = renderEditor(source)
    fireEvent.click(screen.getByRole('button', { name: '选用摄影棚场景' }))
    await flush()
    const kitButton = await screen.findByRole('button', { name: /窗边石台 · V2/ })
    fireEvent.click(kitButton)
    await flush()
    expect(screen.getByText(/已载入 窗边石台 · V2/)).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: '确认用于当前稿' }))
    await flush()
    expect(mocks.save).toHaveBeenCalledTimes(1)
    const savedDesign = mocks.save.mock.calls[0][0] as Design
    expect(savedDesign.pages['100'].loft?.revision).toBe(2)
    expect(savedDesign.pages['100'].loft?.scene.light).toBe(0.6)
    expect(savedDesign.pages['100'].moves).toEqual(source.pages['100'].moves)
    expect(savedDesign.pages['100'].title).toBe('手改主标题')
    expect(savedDesign.phases[1].price).toBe(29900)
    expect(set).toHaveBeenCalledTimes(1)
    await waitFor(() => expect(screen.getAllByText(/摄影棚 窗边石台 · V2/).length).toBeGreaterThan(0))
  })

  it('同画面改名升版保存后仍显示新版本，且提示无需重新复审', async () => {
    const source = design(true)
    const samePixels = {
      ...kit,
      revision: 2,
      name: '窗边石台新版',
      scene: structuredClone(source.pages['100'].loft!.scene),
    }
    mocks.list.mockResolvedValue([samePixels])
    mocks.version.mockResolvedValue(samePixels)
    const { flush, set } = renderEditor(source)
    fireEvent.click(screen.getByRole('button', { name: '更换摄影棚版本' }))
    await flush()
    fireEvent.click(await screen.findByRole('button', { name: /窗边石台新版 · V2/ }))
    await flush()
    expect(
      screen.getByText('画面内容与当前稿相同，只更新摄影棚版本记录，无需重新复审'),
    ).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: '确认用于当前稿' }))
    await flush()
    const savedDesign = mocks.save.mock.calls[0][0] as Design
    expect(savedDesign.pages['100'].loft?.revision).toBe(2)
    expect(savedDesign.pages['100'].loft?.name).toBe('窗边石台新版')
    expect(savedDesign.pages['100'].moves).toEqual(source.pages['100'].moves)
    expect(savedDesign.phases[1].price).toBe(29900)
    expect(set).toHaveBeenCalledTimes(1)
    await waitFor(() =>
      expect(screen.getAllByText(/摄影棚 窗边石台新版 · V2/).length).toBeGreaterThan(0),
    )
    expect(screen.getByText('已保存 · 画面与审批保持原样，无需重新复审')).toBeTruthy()
  })
})

describe('活动编辑器键盘边界', () => {
  function appendElement<K extends keyof HTMLElementTagNameMap>(
    tag: K,
    attrs: Record<string, string> = {},
  ) {
    const editor = document.querySelector('.editor') as HTMLElement
    const node = document.createElement(tag)
    for (const [k, v] of Object.entries(attrs)) {
      if (k === 'contentEditable') node.contentEditable = v
      else node.setAttribute(k, v)
    }
    editor.appendChild(node)
    return node
  }

  it('textarea、可编辑内容与中文输入法不会触发方向键或撤销快捷键', async () => {
    const { flush } = renderEditor(design(false))
    const layer = screen.getByRole('button', { name: '选择主标题图层' })
    fireEvent.click(layer)
    const editor = document.querySelector('.editor') as HTMLElement
    const textarea = appendElement('textarea')
    textarea.focus()
    const arrow = new KeyboardEvent('keydown', {
      key: 'ArrowRight',
      bubbles: true,
      cancelable: true,
    })
    textarea.dispatchEvent(arrow)
    await flush()
    expect(arrow.defaultPrevented).toBe(false)
    expect(mocks.save).not.toHaveBeenCalled()

    const editable = appendElement('div', { contentEditable: 'true' })
    editable.focus()
    const undo = new KeyboardEvent('keydown', {
      key: 'z',
      ctrlKey: true,
      bubbles: true,
      cancelable: true,
    })
    editable.dispatchEvent(undo)
    await flush()
    expect(undo.defaultPrevented).toBe(false)
    expect(mocks.save).not.toHaveBeenCalled()

    // 中文输入法组合期间：即使焦点不在输入框，也不触发撤销/方向键。
    layer.focus()
    const composingUndo = new KeyboardEvent('keydown', {
      key: 'z',
      ctrlKey: true,
      bubbles: true,
      cancelable: true,
    })
    Object.defineProperty(composingUndo, 'isComposing', { value: true })
    layer.dispatchEvent(composingUndo)
    const composingArrow = new KeyboardEvent('keydown', {
      key: 'ArrowRight',
      bubbles: true,
      cancelable: true,
    })
    Object.defineProperty(composingArrow, 'isComposing', { value: true })
    layer.dispatchEvent(composingArrow)
    await flush()
    expect(composingUndo.defaultPrevented).toBe(false)
    expect(composingArrow.defaultPrevented).toBe(false)
    expect(mocks.save).not.toHaveBeenCalled()

    // 可编辑 textarea 内的 Esc 不会收起主编辑区或改写选择。
    const escape = new KeyboardEvent('keydown', {
      key: 'Escape',
      bubbles: true,
      cancelable: true,
    })
    textarea.dispatchEvent(escape)
    expect(escape.defaultPrevented).toBe(false)
    expect(document.querySelector('.editor')).toBeTruthy()
    expect(editor.contains(textarea)).toBe(true)
  })

  it('Dialog 打开时主编辑快捷键不执行，关闭弹窗后恢复', async () => {
    const { flush } = renderEditor(design(false))
    const layer = screen.getByRole('button', { name: '选择主标题图层' })
    fireEvent.click(layer)
    const project = document.querySelector('.editor .project') as HTMLButtonElement
    fireEvent.click(project)
    const dialog = await screen.findByRole('dialog', { name: '活动清单' })
    expect(dialog).toBeTruthy()
    const dialogButton = dialog.querySelector('button') as HTMLButtonElement
    dialogButton.focus()
    const arrow = new KeyboardEvent('keydown', {
      key: 'ArrowRight',
      bubbles: true,
      cancelable: true,
    })
    dialogButton.dispatchEvent(arrow)
    const undo = new KeyboardEvent('keydown', {
      key: 'z',
      ctrlKey: true,
      bubbles: true,
      cancelable: true,
    })
    dialogButton.dispatchEvent(undo)
    await flush()
    expect(arrow.defaultPrevented).toBe(false)
    expect(undo.defaultPrevented).toBe(false)
    expect(mocks.save).not.toHaveBeenCalled()

    // 关闭弹窗后主编辑快捷键恢复。
    fireEvent.click(screen.getByRole('button', { name: '取消' }))
    await waitFor(() => expect(screen.queryByRole('dialog', { name: '活动清单' })).toBeNull())
    const editor = document.querySelector('.editor') as HTMLElement
    const resume = new KeyboardEvent('keydown', {
      key: 'ArrowRight',
      bubbles: true,
      cancelable: true,
    })
    editor.dispatchEvent(resume)
    await flush()
    expect(mocks.save).toHaveBeenCalledTimes(1)
  })
})


describe('活动编辑器的既有主要交互', () => {
  function editableDesign() {
    const d = design(false)
    const p = d.pages['100']
    d.pages['100'] = { ...p, locked: [], moves: {}, title: '手改主标题' }
    return d
  }

  it('改价预览确认后只更新开售组合价', async () => {
    const { flush } = renderEditor(editableDesign())
    fireEvent.click(screen.getByRole('button', { name: '试改 ¥279' }))
    const dialog = await screen.findByRole('dialog', { name: '预览改价范围' })
    const input = screen.getByLabelText('新的组合价') as HTMLInputElement
    fireEvent.change(input, { target: { value: '279' } })
    fireEvent.click(screen.getByRole('button', { name: /确认修改/ }))
    await flush()
    expect(dialog).toBeTruthy()
    const saved = mocks.save.mock.calls.at(-1)?.[0] as Design
    expect(saved.phases[1].price).toBe(27900)
    expect(saved.pages['100']?.title).toBe('手改主标题')
  })

  it('三种创意构图均可切换并保留标题', async () => {
    const { flush } = renderEditor(editableDesign())
    const variants = Array.from(document.querySelectorAll<HTMLButtonElement>('#variants .variant'))
    expect(variants).toHaveLength(3)
    expect(variants[0].getAttribute('aria-pressed')).toBe('true')
    for (const index of [1, 2, 0]) {
      fireEvent.click(variants[index])
      await flush()
      const saved = mocks.save.mock.calls.at(-1)?.[0] as Design
      expect(saved.pages['100']?.layout).toBe(index)
      expect(saved.pages['100']?.title).toBe('手改主标题')
      expect(variants[index].getAttribute('aria-pressed')).toBe('true')
    }
  })

  it('多品图层可选、滑块使用自有样式变量并提交缩放', async () => {
    const { flush } = renderEditor(editableDesign())
    expect(screen.getByRole('button', { name: '选择山雾图层' })).toBeTruthy()
    const second = screen.getByRole('button', { name: '选择栖木图层' })
    expect(second).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: '选择山雾图层' }))
    const ranges = screen.getAllByRole('slider') as HTMLInputElement[]
    expect(ranges.length).toBeGreaterThan(0)
    const range = ranges[0]
    expect(range.style.getPropertyValue('--range-fill')).toMatch(/%$/)
    const inspector = document.getElementById('inspector')!
    expect(inspector.textContent).toContain('山雾')
    fireEvent.change(range, { target: { value: '120' } })
    fireEvent.blur(range)
    await flush()
    const saved = mocks.save.mock.calls.at(-1)?.[0] as Design
    expect(saved.pages['100']?.moves.p1?.s).toBe(1.2)
    fireEvent.click(second)
    expect(inspector.textContent).toContain('栖木')
    expect(screen.getAllByRole('slider').length).toBeGreaterThan(0)
  })
})

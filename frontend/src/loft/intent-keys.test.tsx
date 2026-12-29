// @vitest-environment jsdom
import { useEffect, useState } from 'react'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { activeSlots, type Design, type IntentQuote } from './api'
import { Sheet } from './bits'
import { IntentBox } from './IntentBox'
import { parseLocalIntent } from './intent'
import { practiceScene } from './practice'
import type { Scope } from './state'
import type { LoftController } from './useLoft'

const uid = (n: number) => n.toString(16).padStart(32, '0')
const hash = (c: string) => c.repeat(64).slice(0, 64)
const PRACTICE = '7a' + '0'.repeat(30)
const PHRASE = '光从右边来，方图居中，竖版上方留标题。'
const design: Design = {
  name: '窗边石台 · 试用',
  scene: practiceScene(hash('a'), null),
  products: [
    {
      id: uid(1),
      sku: 'LFT-01',
      name: '山雾香氛',
      image: hash('b'),
      original: hash('b'),
      shape: 'tall',
      unit: null,
      stamp: '练习素材',
      protect: null,
    },
    {
      id: uid(2),
      sku: 'LFT-02',
      name: '栖木面霜',
      image: hash('c'),
      original: hash('c'),
      shape: 'jar',
      unit: null,
      stamp: '练习素材',
      protect: null,
    },
  ],
  overrides: {},
  samples: [uid(1), uid(2)],
  expanded: false,
  libraryId: null,
  libraryRevision: 0,
}

function WindowShortcuts({
  save,
  undo,
  redo,
}: {
  save: () => void
  undo: () => void
  redo: () => void
}) {
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.isComposing) return
      const target = event.target as HTMLElement | null
      const typing =
        !!target &&
        (target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.tagName === 'SELECT' ||
          target.isContentEditable)
      const mod = event.metaKey || event.ctrlKey
      const key = event.key.toLowerCase()
      if (mod && key === 's') {
        event.preventDefault()
        save()
        return
      }
      if (mod && key === 'z' && !typing) {
        event.preventDefault()
        if (event.shiftKey) redo()
        else undo()
        return
      }
      if (mod && key === 'y' && !typing) {
        event.preventDefault()
        redo()
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [save, undo, redo])
  return null
}

function TopSheet({ onClose }: { onClose: () => void }) {
  const [open, setOpen] = useState(true)
  return open ? (
    <Sheet
      title="上层提示"
      close={() => {
        setOpen(false)
        onClose()
      }}
    >
      <p>上层 Sheet</p>
    </Sheet>
  ) : null
}

function renderIntent(opts: {
  save?: () => void
  undo?: () => void
  redo?: () => void
  quote?: (text: string) => Promise<IntentQuote | null>
  submit?: (text: string, quote: IntentQuote, requestId: string) => Promise<unknown>
  query?: (id: string) => Promise<unknown>
  canvasKey?: (key: string) => void
  onScope?: (scope: Scope) => void
} = {}) {
  const save = opts.save ?? vi.fn()
  const undo = opts.undo ?? vi.fn()
  const redo = opts.redo ?? vi.fn()
  const quote =
    opts.quote ??
    vi.fn(async () => null)
  const submit = opts.submit ?? vi.fn(async () => null)
  const query = opts.query ?? vi.fn(async () => null)
  const onScope = opts.onScope ?? vi.fn()
  function Harness() {
    const [scope, set] = useState<Scope>('slot')
    const c = {
      uid: PRACTICE,
      design,
      currentView: activeSlots(design)[0],
      scope,
      setScope: (next: Scope) => {
        set(next)
        onScope(next)
      },
      busy: false,
      reportError: vi.fn(),
      quoteIntent: quote,
      submitIntent: submit,
      queryIntent: query,
      applyIntentPlan: vi.fn(),
    } as unknown as LoftController
    return (
      <>
        <IntentBox c={c} />
        <WindowShortcuts save={save} undo={undo} redo={redo} />
        <canvas
          tabIndex={0}
          data-testid="other-canvas"
          onKeyDown={(event) => opts.canvasKey?.(event.key)}
        />
      </>
    )
  }
  return {
    ...render(<Harness />),
    spies: { save, undo, redo, quote, submit, query, onScope },
  }
}

async function openPreview(text = PHRASE) {
  const intent = screen.getByLabelText('摆放指令') as HTMLTextAreaElement
  fireEvent.change(intent, { target: { value: text } })
  fireEvent.click(screen.getByRole('button', { name: '本机解析' }))
  const preview = await screen.findByRole('region', { name: '指令建议预览' })
  return { intent, preview }
}

beforeEach(() => {
  localStorage.clear()
  sessionStorage.clear()
  history.replaceState(null, '', '/')
})
afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  vi.clearAllMocks()
  localStorage.clear()
  sessionStorage.clear()
})

describe('指令预览快捷键与 Esc 范围恢复', () => {
  it('切换整套场景后焦点落 body，预览打开时拦截全局保存/撤销/重做，Esc 等同不应用并恢复原范围与原文', async () => {
    const { spies } = renderIntent()
    const { intent, preview } = await openPreview()
    const scope = screen.getByRole('group', { name: '修改范围' })
    expect(within(scope).getByRole('button', { name: '只改这张' }).getAttribute('aria-pressed')).toBe('true')
    fireEvent.click(
      within(preview).getByRole('button', { name: /切换到「整套场景」并重新计算/ }),
    )
    await waitFor(() =>
      expect(within(scope).getByRole('button', { name: '整套场景' }).getAttribute('aria-pressed')).toBe(
        'true',
      ),
    )
    ;(document.activeElement as HTMLElement | null)?.blur?.()
    expect(document.activeElement).toBe(document.body)

    fireEvent.keyDown(window, { key: 'z', metaKey: true })
    fireEvent.keyDown(window, { key: 'z', metaKey: true, shiftKey: true })
    fireEvent.keyDown(window, { key: 'y', ctrlKey: true })
    fireEvent.keyDown(window, { key: 's', metaKey: true })
    expect(spies.undo).not.toHaveBeenCalled()
    expect(spies.redo).not.toHaveBeenCalled()
    expect(spies.save).not.toHaveBeenCalled()
    expect(screen.getByRole('region', { name: '指令建议预览' })).toBeTruthy()
    expect(intent.value).toBe(PHRASE)
    expect(within(scope).getByRole('button', { name: '整套场景' }).getAttribute('aria-pressed')).toBe(
      'true',
    )

    fireEvent.keyDown(window, { key: 'Escape' })
    await waitFor(() => expect(screen.queryByRole('region', { name: '指令建议预览' })).toBeNull())
    expect(within(scope).getByRole('button', { name: '只改这张' }).getAttribute('aria-pressed')).toBe(
      'true',
    )
    expect(within(scope).getByRole('button', { name: '整套场景' }).getAttribute('aria-pressed')).toBe(
      'false',
    )
    expect(intent.value).toBe(PHRASE)
    expect(document.activeElement).toBe(intent)
    expect(spies.save).not.toHaveBeenCalled()
    expect(spies.undo).not.toHaveBeenCalled()

    // 关闭预览后快捷键恢复原有全局行为。
    intent.blur()
    fireEvent.keyDown(window, { key: 'z', metaKey: true })
    expect(spies.undo).toHaveBeenCalledTimes(1)
  })

  it('指令输入框保留原生撤销与 IME，Cmd/Ctrl+S 不穿透保存；预览打开仍可编辑文字', async () => {
    const { spies } = renderIntent()
    const { intent, preview } = await openPreview()
    intent.focus()
    const undoKey = new KeyboardEvent('keydown', {
      key: 'z',
      metaKey: true,
      bubbles: true,
      cancelable: true,
    })
    intent.dispatchEvent(undoKey)
    expect(undoKey.defaultPrevented).toBe(false)
    expect(spies.undo).not.toHaveBeenCalled()

    // 即使事件被派发到 window，也不能因焦点在输入框而误撤销底稿。
    const windowUndo = new KeyboardEvent('keydown', {
      key: 'z',
      ctrlKey: true,
      bubbles: true,
      cancelable: true,
    })
    window.dispatchEvent(windowUndo)
    expect(windowUndo.defaultPrevented).toBe(false)
    expect(spies.undo).not.toHaveBeenCalled()

    const saveKey = new KeyboardEvent('keydown', {
      key: 's',
      metaKey: true,
      bubbles: true,
      cancelable: true,
    })
    intent.dispatchEvent(saveKey)
    expect(saveKey.defaultPrevented).toBe(true)
    expect(spies.save).not.toHaveBeenCalled()

    // IME 组合中的 Esc 不关闭预览。
    const imeEscape = new KeyboardEvent('keydown', {
      key: 'Escape',
      bubbles: true,
      cancelable: true,
    })
    Object.defineProperty(imeEscape, 'isComposing', { value: true })
    window.dispatchEvent(imeEscape)
    expect(screen.getByRole('region', { name: '指令建议预览' })).toBeTruthy()

    fireEvent.change(intent, { target: { value: '方图居中' } })
    expect(intent.value).toBe('方图居中')
    expect(within(preview).getByText(/文字已修改/)).toBeTruthy()

    fireEvent.keyDown(intent, { key: 'Escape' })
    await waitFor(() => expect(screen.queryByRole('region', { name: '指令建议预览' })).toBeNull())
    expect(intent.value).toBe('方图居中')
    expect(document.activeElement).toBe(intent)
  })

  it('从预览内按 Esc 也恢复原范围；显式聚焦其他画布时不篡改其自身按键', async () => {
    const { spies } = renderIntent({ canvasKey: vi.fn() })
    const { preview } = await openPreview()
    const scope = screen.getByRole('group', { name: '修改范围' })
    fireEvent.click(
      within(preview).getByRole('button', { name: /切换到「整套场景」并重新计算/ }),
    )
    await waitFor(() =>
      expect(within(scope).getByRole('button', { name: '整套场景' }).getAttribute('aria-pressed')).toBe(
        'true',
      ),
    )
    const lightning = within(preview).getByLabelText('建议光向') as HTMLSelectElement
    lightning.focus()
    fireEvent.keyDown(lightning, { key: 'Escape' })
    await waitFor(() => expect(screen.queryByRole('region', { name: '指令建议预览' })).toBeNull())
    expect(within(scope).getByRole('button', { name: '只改这张' }).getAttribute('aria-pressed')).toBe(
      'true',
    )

    // 再开预览，显式点击/聚焦另一块画布；画布快捷键与全局撤销应恢复原功能。
    const again = await openPreview()
    const canvas = screen.getByTestId('other-canvas') as HTMLCanvasElement
    fireEvent.click(canvas)
    fireEvent.keyDown(window, { key: 'Escape' })
    expect(again.preview).toBeTruthy()
    expect(screen.getByRole('region', { name: '指令建议预览' })).toBeTruthy()
    fireEvent.keyDown(window, { key: 'z', metaKey: true })
    expect(spies.undo).toHaveBeenCalledTimes(1)
    canvas.focus()
    fireEvent.keyDown(canvas, { key: 'Escape' })
    expect(again.preview).toBeTruthy()
    expect(screen.getByRole('region', { name: '指令建议预览' })).toBeTruthy()
  })

  it('在线确认 Sheet 与上层 Sheet 只操作最上层，不发送、不误关预览', async () => {
    const quote = {
      available: true,
      estimate: 0.01,
      model: '测试模型',
      reason: '',
      digest: 'd'.repeat(64),
      local: parseLocalIntent(PHRASE).suggestion,
    }
    const submit = vi.fn(async () => null)
    const { spies } = renderIntent({ quote: async () => quote, submit })
    const { preview, intent } = await openPreview()
    fireEvent.click(
      await within(preview).findByRole('button', { name: '在线解析（需确认）' }),
    )
    await screen.findByRole('dialog', { name: '确认使用在线解析' })
    const closedTop = vi.fn()
    render(<TopSheet onClose={closedTop} />)
    await screen.findByRole('dialog', { name: '上层提示' })

    fireEvent.keyDown(window, { key: 'Escape' })
    await waitFor(() => expect(screen.queryByRole('dialog', { name: '上层提示' })).toBeNull())
    expect(closedTop).toHaveBeenCalledTimes(1)
    expect(screen.getByRole('dialog', { name: '确认使用在线解析' })).toBeTruthy()
    expect(screen.getByRole('region', { name: '指令建议预览' })).toBeTruthy()
    expect(submit).not.toHaveBeenCalled()
    expect(spies.undo).not.toHaveBeenCalled()

    fireEvent.keyDown(window, { key: 'z', metaKey: true })
    expect(spies.undo).not.toHaveBeenCalled()
    fireEvent.keyDown(window, { key: 'Escape' })
    await waitFor(() => expect(screen.queryByRole('dialog', { name: '确认使用在线解析' })).toBeNull())
    expect(screen.getByRole('region', { name: '指令建议预览' })).toBeTruthy()
    expect(submit).not.toHaveBeenCalled()
    expect(intent.value).toBe(PHRASE)

    // 最上层 Sheet 已关闭，此刻 Esc 才关闭预览本身。
    fireEvent.keyDown(window, { key: 'Escape' })
    await waitFor(() => expect(screen.queryByRole('region', { name: '指令建议预览' })).toBeNull())
    expect(submit).not.toHaveBeenCalled()
    expect(intent.value).toBe(PHRASE)
  })

  it('在线发送中 Esc 关闭预览仍保留查询恢复入口与防重复保护', async () => {
    const quote = {
      available: true,
      estimate: 0.01,
      model: '测试模型',
      reason: '',
      digest: 'e'.repeat(64),
      local: parseLocalIntent(PHRASE).suggestion,
    }
    let finish!: (value: null) => void
    const submit = vi.fn(
      () =>
        new Promise<null>((resolve) => {
          finish = resolve
        }),
    )
    const query = vi.fn(async () => ({
      id: 'f'.repeat(32),
      status: 'running' as const,
      digest: quote.digest,
      suggestion: null,
      error: '',
      cost: null,
    }))
    const { spies } = renderIntent({ quote: async () => quote, submit, query })
    const { preview, intent } = await openPreview()
    fireEvent.click(
      await within(preview).findByRole('button', { name: '在线解析（需确认）' }),
    )
    const sheet = await screen.findByRole('dialog', { name: '确认使用在线解析' })
    fireEvent.click(
      within(sheet).getByRole('button', { name: /确认发送并解析/ }),
    )
    await waitFor(() => expect(submit).toHaveBeenCalledTimes(1))
    await waitFor(() =>
      expect(screen.queryByRole('dialog', { name: '确认使用在线解析' })).toBeNull(),
    )
    expect(screen.getByText(/正在确认提交/)).toBeTruthy()

    fireEvent.keyDown(window, { key: 'Escape' })
    await waitFor(() => expect(screen.queryByRole('region', { name: '指令建议预览' })).toBeNull())
    expect(screen.getByText(/上次在线解析任务/)).toBeTruthy()
    expect(screen.getByRole('button', { name: '查询原任务' })).toBeTruthy()
    expect(intent.value).toBe(PHRASE)
    expect(submit).toHaveBeenCalledTimes(1)
    expect(spies.save).not.toHaveBeenCalled()

    fireEvent.click(screen.getByRole('button', { name: '查询原任务' }))
    await waitFor(() => expect(query).toHaveBeenCalledTimes(1))
    expect(submit).toHaveBeenCalledTimes(1)
    await act(async () => finish(null))
    expect(submit).toHaveBeenCalledTimes(1)
  })
})

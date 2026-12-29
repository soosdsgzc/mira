// @vitest-environment jsdom
import { useState } from 'react'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import type { DeskProps } from '../DeskWindows'
import Workspace from './Workspace'

const mocks = vi.hoisted(() => ({
  list: vi.fn(),
  options: vi.fn(),
  kits: vi.fn(),
  load: vi.fn(),
}))
vi.mock('./api', async (origin) => {
  const actual = await origin<typeof import('./api')>()
  return {
    ...actual,
    load: mocks.load,
    events: {
      ...actual.events,
      list: mocks.list,
      options: mocks.options,
      kits: mocks.kits,
    },
  }
})

beforeAll(() => {
  if (!HTMLDialogElement.prototype.showModal) {
    HTMLDialogElement.prototype.showModal = function showModal() {
      this.setAttribute('open', '')
      const target = this.querySelector<HTMLElement>(
        'button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])',
      )
      if (target) target.focus()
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
  mocks.list.mockResolvedValue([])
  mocks.options.mockResolvedValue([])
  mocks.kits.mockResolvedValue([])
  mocks.load.mockResolvedValue({})
})

afterEach(() => {
  cleanup()
  vi.clearAllMocks()
})

function renderWorkspace(close = vi.fn()) {
  function Harness() {
    const [open, setOpen] = useState(false)
    return (
      <>
        <div>
          <button type="button">创作首页</button>
          <button type="button">固定侧栏</button>
          <button type="button">新建项目</button>
          <button type="button" onClick={() => setOpen(true)}>
            活动入口
          </button>
          <button type="button">首页</button>
        </div>
        {open && (
          <Workspace
            s={{} as DeskProps['s']}
            win={{ view: 'event' } as DeskProps['win']}
            close={() => {
              close()
              setOpen(false)
            }}
            canvas={async () => {}}
          />
        )}
      </>
    )
  }
  return { ...render(<Harness />), close }
}

async function openEvent() {
  const result = renderWorkspace()
  const trigger = screen.getByRole('button', { name: '活动入口' })
  trigger.focus()
  fireEvent.click(trigger)
  await waitFor(() => expect(document.querySelector('[data-event-workspace]')).toBeTruthy())
  const root = document.querySelector('[data-event-workspace]') as HTMLDivElement
  const shadow = root.shadowRoot!
  await waitFor(() => expect(shadow.querySelector('#app')).toBeTruthy())
  return { ...result, trigger, root, shadow }
}

function backgroundOf(node: HTMLElement) {
  let bg = node
  while (bg.parentElement && bg.parentElement !== document.body) bg = bg.parentElement
  return bg
}

describe('活动创作台焦点与背景隔离', () => {
  it('打开活动时背景 inert，焦点进入活动内，Tab 只在活动可见区域循环，关闭恢复来源', async () => {
    const { trigger, root, shadow, close } = await openEvent()
    const bg = backgroundOf(trigger)
    expect(bg.hasAttribute('inert')).toBe(true)
    expect(bg.getAttribute('aria-hidden')).toBe('true')
    expect(root.hasAttribute('inert')).toBe(false)
    const app = shadow.querySelector<HTMLElement>('#app')!
    await waitFor(() => expect(shadow.activeElement).toBe(app))
    expect(document.activeElement).toBe(root)

    const seen: HTMLElement[] = []
    for (let i = 0; i < 12; i++) {
      const active = shadow.activeElement as HTMLElement | null
      expect(active).toBeTruthy()
      expect(app.contains(active!)).toBe(true)
      seen.push(active!)
      fireEvent.keyDown(active!, { key: 'Tab', bubbles: true, cancelable: true, composed: true })
    }
    expect(new Set(seen).size).toBeGreaterThan(2)
    for (const el of seen) {
      expect(['创作首页', '固定侧栏', '新建项目', '活动入口', '首页']).not.toContain(
        el.textContent?.trim(),
      )
    }
    // Shift+Tab 从当前处继续在活动内循环。
    const beforeShift = shadow.activeElement as HTMLElement
    fireEvent.keyDown(beforeShift, {
      key: 'Tab',
      shiftKey: true,
      bubbles: true,
      cancelable: true,
      composed: true,
    })
    expect(app.contains(shadow.activeElement as HTMLElement)).toBe(true)

    // 鼠标点击返回并关闭，背景恢复、焦点回到来源按钮。
    const back = shadow.querySelector<HTMLButtonElement>('.evTop button.project')!
    fireEvent.click(back)
    await waitFor(() => expect(document.querySelector('[data-event-workspace]')).toBeNull())
    expect(close).toHaveBeenCalledTimes(1)
    expect(bg.hasAttribute('inert')).toBe(false)
    expect(bg.hasAttribute('aria-hidden')).toBe(false)
    expect(document.activeElement).toBe(trigger)
  })

  it('鼠标打开时即使触发按钮未获得焦点，关闭也恢复到触发按钮', async () => {
    renderWorkspace()
    const trigger = screen.getByRole('button', { name: '活动入口' })
    expect(document.activeElement).not.toBe(trigger)
    fireEvent.pointerDown(trigger)
    fireEvent.click(trigger)
    await waitFor(() => expect(document.querySelector('[data-event-workspace]')).toBeTruthy())
    const root = document.querySelector('[data-event-workspace]') as HTMLDivElement
    const shadow = root.shadowRoot!
    await waitFor(() => expect(shadow.querySelector('.evTop button.project')).toBeTruthy())
    fireEvent.click(shadow.querySelector('.evTop button.project')!)
    await waitFor(() => expect(document.querySelector('[data-event-workspace]')).toBeNull())
    expect(document.activeElement).toBe(trigger)
  })

  it('嵌套 dialog 存在时 Tab 只在前台最上层 dialog 内循环，Esc 不被工作台劫持', async () => {
    const { root, shadow } = await openEvent()
    const app = shadow.querySelector<HTMLElement>('#app')!
    const lower = document.createElement('dialog')
    lower.setAttribute('open', '')
    lower.innerHTML = '<button type="button">下层按钮</button>'
    const upper = document.createElement('dialog')
    upper.setAttribute('open', '')
    upper.innerHTML =
      '<button type="button">上层按钮A</button><button type="button">上层按钮B</button>'
    app.append(lower, upper)
    const a = upper.querySelectorAll('button')[0]
    const b = upper.querySelectorAll('button')[1]
    a.focus()
    fireEvent.keyDown(a, { key: 'Tab', bubbles: true, cancelable: true, composed: true })
    expect(shadow.activeElement).toBe(b)
    fireEvent.keyDown(b, { key: 'Tab', bubbles: true, cancelable: true, composed: true })
    expect(shadow.activeElement).toBe(a)
    fireEvent.keyDown(a, {
      key: 'Tab',
      shiftKey: true,
      bubbles: true,
      cancelable: true,
      composed: true,
    })
    expect(shadow.activeElement).toBe(b)

    const escape = new KeyboardEvent('keydown', {
      key: 'Escape',
      bubbles: true,
      cancelable: true,
      composed: true,
    })
    a.dispatchEvent(escape)
    expect(escape.defaultPrevented).toBe(false)
    expect(root.isConnected).toBe(true)
    expect(shadow.querySelectorAll('dialog[open]')).toHaveLength(2)

    // 移除上层后，Tab 回到剩余 dialog 内。
    upper.remove()
    const lowerButton = lower.querySelector('button')!
    lowerButton.focus()
    fireEvent.keyDown(lowerButton, { key: 'Tab', bubbles: true, cancelable: true, composed: true })
    expect(shadow.activeElement).toBe(lowerButton)
    expect(lower.contains(shadow.activeElement)).toBe(true)
  })

  it('焦点被移出活动区域时会被拉回当前上层区域', async () => {
    const { trigger, root, shadow } = await openEvent()
    const bgButton = backgroundOf(trigger).querySelector('button')!
    bgButton.focus()
    expect(bgButton.contains(document.activeElement)).toBe(false)
    expect(root.contains(document.activeElement) || document.activeElement === root).toBe(true)
    expect(shadow.activeElement).toBeTruthy()
    expect(shadow.querySelector('#app')!.contains(shadow.activeElement!)).toBe(true)
    expect(trigger).toBeTruthy()
  })

  it('请求忙碌弹窗打开时 Tab 留在忙碌弹窗内且不会误关闭', async () => {
    let resolveReload: (() => void) | undefined
    mocks.list.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveReload = () => resolve([])
        }),
    )
    const { root, shadow } = await openEvent()
    await waitFor(() => {
      const dialog = shadow.querySelector<HTMLDialogElement>('dialog[open]')
      expect(dialog).toBeTruthy()
    })
    const dialog = shadow.querySelector<HTMLDialogElement>('dialog[open]')!
    const active = shadow.activeElement
    expect(dialog.contains(active)).toBe(true)
    const next = fireEvent.keyDown(active!, {
      key: 'Tab',
      bubbles: true,
      cancelable: true,
      composed: true,
    })
    expect(next).toBe(false)
    expect(dialog.contains(shadow.activeElement)).toBe(true)
    expect(root.isConnected).toBe(true)
    resolveReload?.()
    await waitFor(() => expect(shadow.querySelector('dialog[open]')).toBeNull())
  })
})

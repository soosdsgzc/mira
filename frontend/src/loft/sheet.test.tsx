// @vitest-environment jsdom
import { useState } from 'react'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { Sheet } from './bits'

afterEach(() => {
  cleanup()
  window.getSelection()?.removeAllRanges()
})

describe('Sheet 统一焦点、堆叠与快捷键边界', () => {
  it('只在打开时聚焦一次，close 回调变化重渲染不抢焦点，Esc 调用最新回调', () => {
    const close = vi.fn()
    const { rerender } = render(
      <Sheet
        title="重渲染测试"
        close={close}
        footer={<button type="button">底部操作</button>}
      >
        <input aria-label="弹窗输入" />
        <button type="button">内容按钮</button>
      </Sheet>,
    )
    const dialog = screen.getByRole('dialog', { name: '重渲染测试' })
    expect(document.activeElement).toBe(dialog)
    const input = screen.getByLabelText('弹窗输入')
    input.focus()
    expect(document.activeElement).toBe(input)
    const nextClose = vi.fn()
    rerender(
      <Sheet
        title="重渲染测试"
        close={nextClose}
        footer={<button type="button">底部操作</button>}
      >
        <input aria-label="弹窗输入" />
        <button type="button">内容按钮</button>
      </Sheet>,
    )
    expect(document.activeElement).toBe(input)
    expect(close).not.toHaveBeenCalled()
    fireEvent.keyDown(window, { key: 'Escape' })
    expect(nextClose).toHaveBeenCalledTimes(1)
    expect(close).not.toHaveBeenCalled()
  })

  it('Tab 和 Shift+Tab 在弹窗内循环，不会把焦点移到遮罩外', () => {
    render(
      <>
        <button type="button">遮罩外按钮</button>
        <Sheet title="循环测试" close={() => {}} footer={<button type="button">底部</button>}>
          <input aria-label="弹窗输入" />
          <button type="button">内容按钮</button>
        </Sheet>
      </>,
    )
    const dialog = screen.getByRole('dialog', { name: '循环测试' })
    const closeBtn = screen.getByRole('button', { name: '关闭对话框' })
    const input = screen.getByLabelText('弹窗输入')
    const content = screen.getByRole('button', { name: '内容按钮' })
    const footer = screen.getByRole('button', { name: '底部' })

    dialog.focus()
    fireEvent.keyDown(dialog, { key: 'Tab' })
    expect(document.activeElement).toBe(closeBtn)
    fireEvent.keyDown(closeBtn, { key: 'Tab' })
    expect(document.activeElement).toBe(input)
    fireEvent.keyDown(input, { key: 'Tab' })
    expect(document.activeElement).toBe(content)
    fireEvent.keyDown(content, { key: 'Tab' })
    expect(document.activeElement).toBe(footer)
    fireEvent.keyDown(footer, { key: 'Tab' })
    expect(document.activeElement).toBe(closeBtn)
    fireEvent.keyDown(closeBtn, { key: 'Tab', shiftKey: true })
    expect(document.activeElement).toBe(footer)
    // 焦点跑到遮罩外时，Tab 仍拉回弹窗内。
    const outside = screen.getByRole('button', { name: '遮罩外按钮' })
    outside.focus()
    expect(document.activeElement).toBe(outside)
    fireEvent.keyDown(outside, { key: 'Tab' })
    expect(document.activeElement).toBe(closeBtn)
    outside.focus()
    fireEvent.keyDown(outside, { key: 'Tab', shiftKey: true })
    expect(document.activeElement).toBe(footer)
  })

  it('嵌套 Sheet 只由最上层处理 Esc，关闭后把焦点还给打开来源', async () => {
    function Nested() {
      const [outer, openOuter] = useState(false)
      const [inner, openInner] = useState(false)
      return (
        <>
          <button type="button" onClick={() => openOuter(true)}>
            打开外层
          </button>
          {outer && (
            <Sheet title="外层弹窗" close={() => openOuter(false)}>
              <button type="button" onClick={() => openInner(true)}>
                打开内层
              </button>
            </Sheet>
          )}
          {inner && (
            <Sheet title="内层弹窗" close={() => openInner(false)}>
              <button type="button">内层按钮</button>
            </Sheet>
          )}
        </>
      )
    }
    render(<Nested />)
    const trigger = screen.getByRole('button', { name: '打开外层' })
    trigger.focus()
    fireEvent.click(trigger)
    expect(await screen.findByRole('dialog', { name: '外层弹窗' })).toBeTruthy()
    const innerTrigger = screen.getByRole('button', { name: '打开内层' })
    innerTrigger.focus()
    fireEvent.click(innerTrigger)
    expect(await screen.findByRole('dialog', { name: '内层弹窗' })).toBeTruthy()
    expect(document.activeElement).toBe(screen.getByRole('dialog', { name: '内层弹窗' }))

    fireEvent.keyDown(window, { key: 'Escape' })
    await waitFor(() => expect(screen.queryByRole('dialog', { name: '内层弹窗' })).toBeNull())
    expect(screen.getByRole('dialog', { name: '外层弹窗' })).toBeTruthy()
    expect(document.activeElement).toBe(innerTrigger)

    fireEvent.keyDown(window, { key: 'Escape' })
    await waitFor(() => expect(screen.queryByRole('dialog', { name: '外层弹窗' })).toBeNull())
    expect(document.activeElement).toBe(trigger)
  })

  it('弹窗内阻止保存和底稿撤销穿透，输入框内保留原生编辑撤销，中文输入法 Esc 不误关', () => {
    const close = vi.fn()
    render(
      <Sheet title="快捷键测试" close={close}>
        <input aria-label="快捷键输入" />
        <button type="button">非输入按钮</button>
      </Sheet>,
    )
    const bubble = vi.fn()
    window.addEventListener('keydown', bubble)
    try {
      const button = screen.getByRole('button', { name: '非输入按钮' })
      const undo = new KeyboardEvent('keydown', {
        key: 'z',
        ctrlKey: true,
        bubbles: true,
        cancelable: true,
      })
      button.dispatchEvent(undo)
      expect(undo.defaultPrevented).toBe(true)
      expect(bubble).not.toHaveBeenCalled()

      const save = new KeyboardEvent('keydown', {
        key: 's',
        metaKey: true,
        shiftKey: true,
        bubbles: true,
        cancelable: true,
      })
      window.dispatchEvent(save)
      expect(save.defaultPrevented).toBe(true)
      expect(close).not.toHaveBeenCalled()

      const input = screen.getByLabelText('快捷键输入')
      input.focus()
      const typingUndo = new KeyboardEvent('keydown', {
        key: 'z',
        ctrlKey: true,
        bubbles: true,
        cancelable: true,
      })
      input.dispatchEvent(typingUndo)
      expect(typingUndo.defaultPrevented).toBe(false)

      const windowUndo = new KeyboardEvent('keydown', {
        key: 'z',
        ctrlKey: true,
        bubbles: true,
        cancelable: true,
      })
      window.dispatchEvent(windowUndo)
      expect(windowUndo.defaultPrevented).toBe(false)
      expect(bubble).toHaveBeenCalledTimes(1)

      const composingEscape = new KeyboardEvent('keydown', {
        key: 'Escape',
        bubbles: true,
        cancelable: true,
      })
      Object.defineProperty(composingEscape, 'isComposing', { value: true })
      input.dispatchEvent(composingEscape)
      expect(composingEscape.defaultPrevented).toBe(false)
      expect(close).not.toHaveBeenCalled()
    } finally {
      window.removeEventListener('keydown', bubble)
    }
  })

  it('不可 Esc 关闭的弹窗仍拦截 Esc 且保留焦点循环', () => {
    const close = vi.fn()
    render(
      <Sheet title="不可关闭" close={close} dismissable={false}>
        <button type="button">唯一按钮</button>
      </Sheet>,
    )
    fireEvent.keyDown(window, { key: 'Escape' })
    expect(close).not.toHaveBeenCalled()
    expect(screen.getByRole('dialog', { name: '不可关闭' })).toBeTruthy()
  })
})

describe('Sheet 鼠标遮罩行为', () => {
  it('点击遮罩关闭，点击弹窗内容不关闭', () => {
    const close = vi.fn()
    render(
      <Sheet title="鼠标测试" close={close}>
        <button type="button">内容按钮</button>
      </Sheet>,
    )
    const dialog = screen.getByRole('dialog', { name: '鼠标测试' })
    fireEvent.mouseDown(dialog)
    fireEvent.mouseDown(screen.getByRole('button', { name: '内容按钮' }))
    expect(close).not.toHaveBeenCalled()
    fireEvent.mouseDown(dialog.parentElement!)
    expect(close).toHaveBeenCalledTimes(1)
  })

  it('鼠标点击打开时即使触发按钮未获焦点，关闭后仍返回来源按钮', async () => {
    function PointerOpen() {
      const [open, setOpen] = useState(false)
      return (
        <>
          <button type="button" onClick={() => setOpen(true)}>
            鼠标打开
          </button>
          {open && (
            <Sheet title="鼠标来源" close={() => setOpen(false)}>
              <button type="button">弹窗内按钮</button>
            </Sheet>
          )}
        </>
      )
    }
    render(<PointerOpen />)
    const trigger = screen.getByRole('button', { name: '鼠标打开' })
    expect(document.activeElement).not.toBe(trigger)
    fireEvent.pointerDown(trigger)
    fireEvent.click(trigger)
    expect(await screen.findByRole('dialog', { name: '鼠标来源' })).toBeTruthy()
    fireEvent.keyDown(window, { key: 'Escape' })
    await waitFor(() => expect(screen.queryByRole('dialog', { name: '鼠标来源' })).toBeNull())
    expect(document.activeElement).toBe(trigger)
  })

  it('父子 Sheet 在同一轮渲染时 Esc 也优先关闭内层', async () => {
    function NestedRender() {
      const [inner, closeInner] = useState(true)
      const [outer, closeOuter] = useState(true)
      return (
        <>
          {outer && (
            <Sheet title="同轮父层" close={() => closeOuter(false)}>
              <button type="button">父层按钮</button>
              {inner && (
                <Sheet title="同轮内层" close={() => closeInner(false)}>
                  <button type="button">内层按钮</button>
                </Sheet>
              )}
            </Sheet>
          )}
        </>
      )
    }
    render(<NestedRender />)
    expect(screen.getByRole('dialog', { name: '同轮内层' })).toBeTruthy()
    fireEvent.keyDown(window, { key: 'Escape' })
    await waitFor(() => expect(screen.queryByRole('dialog', { name: '同轮内层' })).toBeNull())
    expect(screen.getByRole('dialog', { name: '同轮父层' })).toBeTruthy()
  })
})

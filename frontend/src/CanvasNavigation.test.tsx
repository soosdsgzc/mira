// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { Gallery } from './Gallery'
import { Canvas, Rulers } from './Canvas'
import { readState, samples } from './document'
import { blank, defaultBoard } from './recipe'
import type { Studio } from './studio'
import type { Task } from './api'

const inspector = vi.hoisted(() => vi.fn(() => null))
vi.mock('./Inspector', () => ({ Inspector: inspector }))
vi.mock('./Artwork', () => ({
  useArtwork: () => ({ merged: true, recipe: blank }),
  Print: ({ channel }: { channel: { key: string } }) => (
    <div data-testid="proof">{channel.key}</div>
  ),
}))
afterEach(() => {
  cleanup()
  vi.clearAllMocks()
  vi.useRealTimers()
})
const channels = [
  { key: '1:1', label: '主图', width: 800, height: 800 },
  { key: '9:16', label: '竖图', width: 1080, height: 1920 },
  { key: '3:4', label: '小红书', width: 1080, height: 1440 },
]
function setup() {
  const doc = readState({ selected: 'a', ratio: '9:16', ratios: { a: '9:16', b: '1:1' } })
  return {
    selected: samples[0],
    tasks: [],
    demo: false,
    doc,
    inspector: true,
    writer: { current: doc },
    service: { channels },
    edit: vi.fn(),
    close: vi.fn(),
    toastFor: vi.fn(),
    inspect: vi.fn(),
    design: {
      side: 'a',
      ratio: '9:16',
      channel: channels[1],
      edition: blank,
      board: defaultBoard,
      finish: vi.fn(),
    },
  } as unknown as Studio
}
describe('沉浸选稿', () => {
  it('以当前画板比例预览和应用，未选中的画板不变', () => {
    const s = setup()
    render(<Gallery s={s} />)
    expect((screen.getByLabelText('当前规格') as HTMLSelectElement).value).toBe('9:16')
    expect(screen.getAllByText('9:16')).toHaveLength(3)
    fireEvent.click(screen.getByRole('button', { name: '采用 B' }))
    expect(s.edit).toHaveBeenCalledWith(
      expect.objectContaining({ ratio: '9:16', ratios: { a: '9:16', b: '1:1' } }),
    )
  })
  it('规格改变后预览同步，点击采用才修改画布', () => {
    const s = setup()
    render(<Gallery s={s} />)
    fireEvent.change(screen.getByLabelText('当前规格'), { target: { value: '3:4' } })
    expect(screen.getAllByText('3:4')).toHaveLength(3)
    expect(s.edit).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: '采用 B' }))
    expect(s.edit).toHaveBeenCalledWith(expect.objectContaining({ ratio: '3:4' }))
  })
  it('识图完成自动刷新默认文案，保留已经手动改过的标题', () => {
    const s = setup()
    const analysis = (category: string): Task[] => [
      {
        id: 'job',
        created_at: '2026-12-24',
        type: 'pipeline',
        progress: 1,
        pause_requested: false,
        status: 'succeeded',
        payload: { asset_id: s.selected!.id },
        steps: [{ tool_name: 'analyze_product_image', status: 'succeeded', output: { category } }],
      },
    ]
    const view = render(<Gallery s={s} />)
    const title = screen.getByLabelText('方案标题') as HTMLInputElement
    expect(title.value).toBe('产品名称')
    view.rerender(<Gallery s={{ ...s, tasks: analysis('护肤品') }} />)
    expect(title.value).toBe('护肤品')
    fireEvent.change(title, { target: { value: '晨露' } })
    view.rerender(<Gallery s={{ ...s, tasks: analysis('精华液') }} />)
    expect(title.value).toBe('晨露')
  })
})
describe('画布视图', () => {
  it('15% 缩放下主刻度间距 75 px，平移后原点和标签对齐', () => {
    const view = render(<Rulers zoom={0.15} pan={{ x: 90, y: 0 }} />)
    const ticks = view.container.querySelectorAll<HTMLElement>('.ruler-x span')
    expect(ticks.length).toBe(Math.ceil(innerWidth / 75) + 2)
    const zero = [...ticks].find((n) => n.textContent === '0')!
    expect(zero.style.left).toBe('90px')
    expect(ticks[1].textContent).toBe('-500')
    expect(parseFloat(ticks[1].style.left) - parseFloat(ticks[0].style.left)).toBe(75)
  })
  it('连续滚轮只预览几何变化，检查器不重绘，停下后只提交一次', () => {
    vi.useFakeTimers()
    const s = setup()
    const view = render(<Canvas s={s} />)
    const workspace = view.container.querySelector('.canvas')!
    for (let i = 0; i < 10; i++) fireEvent.wheel(workspace, { deltaX: 2, deltaY: 3 })
    act(() => vi.advanceTimersByTime(30))
    expect(s.edit).not.toHaveBeenCalled()
    expect(inspector).toHaveBeenCalledOnce()
    act(() => vi.advanceTimersByTime(110))
    expect(s.edit).toHaveBeenCalledOnce()
    expect(s.edit).toHaveBeenCalledWith({ pan: { x: -20, y: -30 } }, 'wheel')
  })
  it('滚轮还未停时页面隐藏也立即提交最新比例', () => {
    const s = setup()
    const view = render(<Canvas s={s} />)
    fireEvent.wheel(view.container.querySelector('.canvas')!, { altKey: true, deltaY: 500 })
    act(() => {
      window.dispatchEvent(new Event('pagehide'))
    })
    expect(s.edit).toHaveBeenCalledWith({ zoom: 0.15 }, 'wheel')
  })
})

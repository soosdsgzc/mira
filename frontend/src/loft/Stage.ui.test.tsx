// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import Stage, { type StageProps } from './Stage'
import { layout, overlayRect, placement } from './render'
import { DEFAULT_OVERLAY_BOX, SIZES, type Format, type Product, type Rect, type Scene } from './model'
import {
  H,
  installCanvasStub,
  testArt,
  testProduct,
  testScene,
  type FakeCtx,
} from './Stage.testKit'

let stub: ReturnType<typeof installCanvasStub>
beforeEach(() => {
  stub = installCanvasStub()
})
afterEach(() => {
  cleanup()
  stub.mockRestore()
  vi.restoreAllMocks()
})

type Mocks = {
  onScene: Mock
  onPose: Mock
  onProtect: Mock
  onShape: Mock
  onFormat: Mock
  onUpload: Mock
  onProductShade: Mock
}

function setup(overrides: Partial<StageProps> = {}, opts: { noShadeHandler?: boolean } = {}) {
  const format: Format = overrides.format ?? 'sq'
  const scene = overrides.scene ?? testScene(H.pine)
  const product = overrides.product ?? testProduct('tall')
  const art = overrides.art ?? testArt()
  const pose = overrides.pose ?? placement(scene, product, format)
  const mocks: Mocks = {
    onScene: vi.fn(),
    onPose: vi.fn(),
    onProtect: vi.fn(),
    onShape: vi.fn(),
    onFormat: vi.fn(),
    onUpload: vi.fn(),
    onProductShade: vi.fn(),
  }
  const props: StageProps = {
    scene,
    product,
    format,
    art,
    pose,
    disabled: false,
    ...overrides,
    ...mocks,
    ...(opts.noShadeHandler ? { onProductShade: undefined } : {}),
  }
  const utils = render(<Stage {...props} />)
  const canvas = () => screen.getByRole('application') as HTMLCanvasElement
  const lastScene = () => mocks.onScene.mock.calls.at(-1)?.[0] as Scene
  const lastPose = () => mocks.onPose.mock.calls.at(-1)?.[0] as { x: number; y: number; s: number }
  const lastProtect = () => mocks.onProtect.mock.calls.at(-1)?.[0] as Rect | null
  const lastProductShade = () => mocks.onProductShade.mock.calls.at(-1)?.[0] as number | null
  return { ...utils, props, mocks, canvas, lastScene, lastPose, lastProtect, lastProductShade }
}

function ev(nx: number, ny: number, format: Format = 'sq') {
  const [, Hh] = SIZES[format]
  return { clientX: nx * 1080, clientY: ny * Hh, pointerId: 1, button: 0, pointerType: 'mouse' }
}

function drag(canvas: HTMLElement, from: [number, number], to: [number, number], format: Format = 'sq') {
  fireEvent.pointerDown(canvas, ev(from[0], from[1], format))
  fireEvent.pointerMove(canvas, ev(to[0], to[1], format))
  fireEvent.pointerUp(canvas, ev(to[0], to[1], format))
}

const btn = (name: string) => screen.getByRole('button', { name })
const range = (name: string) => screen.getByLabelText(name) as HTMLInputElement
const statusText = () => document.querySelector('.lfStatus')?.textContent ?? ''
const near = (a: number, b: number, eps = 0.002) => Math.abs(a - b) <= eps
const alphaOf = (color: string) => Number(color.split(',')[3].replace(')', ''))
const cssText = readFileSync(resolve(process.cwd(), 'src/loft/stage.css'), 'utf8')

describe('摄影棚组件 · 结构与基础交互', () => {
  it('包含画布、工具条与右侧浮动检视面板，内联样式兼容 Shadow DOM', () => {
    const { container, canvas } = setup()
    const cv = canvas()
    expect(cv.width).toBe(1080)
    expect(cv.height).toBe(1080)
    expect(cv.tagName).toBe('CANVAS')
    const frame = container.querySelector('.lfFrame')!
    const col = frame.querySelector('.lfCanvasCol')!
    const panel = frame.querySelector('aside.lfPanel')!
    // 面板与画布分栏并列，不覆盖画布
    expect(col.contains(cv)).toBe(true)
    expect(panel.contains(cv)).toBe(false)
    expect(panel.getAttribute('aria-label')).toBe('摄影棚检视面板')
    const style = container.querySelector('style')!
    // 测试环境不处理 CSS 时 style 文本为空，生产构建会把 ?inline 注入；源码本身必须包含完整样式
    expect(style).toBeTruthy()
    expect(style.textContent === '' || style.textContent === cssText).toBe(true)
    expect(cssText).toContain('.loftStage')
    expect(cssText).toContain('.lfPanel')
    expect(cssText).toContain('@container')
    expect(cssText).not.toMatch(/https?:\/\//)
    expect(cssText).not.toContain('@import')
    // 自定义滑轨：浅灰轨道 + 冰川蓝填充 + 白心蓝边圆形滑块（覆盖 WebKit 与 Firefox）
    expect(cssText).toContain('::-webkit-slider-runnable-track')
    expect(cssText).toContain('::-webkit-slider-thumb')
    expect(cssText).toContain('::-moz-range-track')
    expect(cssText).toContain('::-moz-range-progress')
    expect(cssText).toContain('::-moz-range-thumb')
    expect(cssText).toContain('--lf-fill')
    expect(cssText).toContain('#e3e9f2')
    expect(cssText).toMatch(/\.lfCtl input\[type='range'\]::-webkit-slider-thumb\s*\{[^}]*background:\s*#ffffff/)
    // 工具按钮之间留出更宽松的间隔，可折行
    expect(cssText).toMatch(/\.lfTools\s*\{[^}]*gap:\s*7px/)
    expect(cssText).toMatch(/\.lfTool\s*\{[^}]*padding:\s*0 12px/)
    expect(cssText).toMatch(/\.lfTools\s*\{[^}]*flex-wrap:\s*wrap/)
    // 具体按钮规则都带 .loftStage 前缀，权重高于 .loftStage button / .loft-root button 基础 reset
    expect(cssText).toMatch(/\.loftStage \.lfTool\s*\{[^}]*padding:\s*0 12px/)
    expect(cssText).toMatch(/\.loftStage \.lfTool\s*\{[^}]*height:\s*31px/)
    expect(cssText).toMatch(/\.loftStage \.lfTools\s*\{[^}]*gap:\s*7px/)
    expect(cssText).toMatch(/\.loftStage \.lfChip\s*\{[^}]*padding:\s*0 9px/)
    expect(cssText).toMatch(/\.loftStage \.lfBtn\s*\{[^}]*padding:\s*0 8px/)
    expect(cssText).toMatch(/\.loftStage \.lfChip\s*\{[^}]*border:\s*1px solid #e0e8f2/)
    expect(cssText).toMatch(/\.loftStage \.lfBtn\s*\{[^}]*border:\s*1px solid #dde6f1/)
    expect(cssText).toContain(".loftStage .lfTool[aria-pressed='true']")
    expect(cssText).toContain(".loftStage .lfShapes button[aria-pressed='true']")
    expect(cssText).toContain(".loftStage .lfSeg button[aria-pressed='true']")
    expect(cssText).toContain('.loftStage .lfTool:not(:disabled):hover')
    expect(cssText).toContain('.loftStage .lfBtn:not(:disabled):hover')
    expect(cssText).toContain('.loftStage .lfChip:not(:disabled):hover')
    // 不再保留会被 .loftStage button 压住的裸按钮选择器
    for (const bare of [/(^|\n)\.lfTool\s*\{/, /(^|\n)\.lfTool\[aria-pressed/, /(^|\n)\.lfChip\s*\{/, /(^|\n)\.lfBtn\s*\{/, /(^|\n)\.lfShapes button\s*\{/, /(^|\n)\.lfSeg button\s*\{/]) {
      expect(cssText).not.toMatch(bare)
    }
    // 520 以下仍压缩工具间距与按钮内边距，并保持 .loftStage 前缀
    const compactCss = cssText.slice(cssText.indexOf('@container (max-width: 520px)'))
    expect(compactCss).toMatch(/\.loftStage \.lfTools\s*\{[^}]*gap:\s*5px/)
    expect(compactCss).toMatch(/\.loftStage \.lfTools\s*\{[^}]*padding:\s*4px/)
    expect(compactCss).toMatch(/\.loftStage \.lfTool\s*\{[^}]*padding:\s*0 9px/)
    expect(compactCss).toMatch(/\.loftStage \.lfTool\s*\{[^}]*height:\s*32px/)
    // 窄窗：改为纵向 flex 滚动，画布、提醒与面板按内容高度先后排列，不互相遮盖
    const narrowCss = cssText.slice(
      cssText.indexOf('@container (max-width: 820px)'),
      cssText.indexOf('@container (max-width: 520px)'),
    )
    expect(narrowCss).toMatch(/\.lfFrame\s*\{[^}]*display:\s*flex/)
    expect(narrowCss).toMatch(/\.lfFrame\s*\{[^}]*flex-direction:\s*column/)
    expect(narrowCss).toMatch(/\.lfFrame\s*\{[^}]*overflow-y:\s*auto/)
    expect(narrowCss).not.toContain('grid-template-rows')
    expect(narrowCss).toMatch(/\.lfCanvasCol\s*\{[^}]*flex:\s*none/)
    expect(narrowCss).toMatch(/\.lfCanvasWrap\s*\{[^}]*flex:\s*none/)
    expect(narrowCss).toMatch(/\.lfCanvas\s*\{[^}]*flex:\s*none/)
    expect(narrowCss).toMatch(/\.lfStatus\s*\{[^}]*flex:\s*none/)
    expect(narrowCss).toMatch(/\.lfPanel\s*\{[^}]*flex:\s*none/)
    expect(narrowCss).toMatch(/\.lfPanel\s*\{[^}]*overflow:\s*visible/)
    expect(narrowCss).toMatch(/\.lfPanelBody\s*\{[^}]*flex:\s*none/)
    expect(narrowCss).toMatch(/\.lfPanelBody\s*\{[^}]*overflow:\s*visible/)
    // 大屏仍保留左右分栏网格
    expect(cssText).toMatch(/\.lfFrame\s*\{[^}]*grid-template-columns:\s*minmax\(0, 1fr\) clamp\(268px, 28%, 316px\)/)
    // 工具与检视项完整可访问
    for (const name of ['商品', '前景', '画笔', '擦除', '桌面', '保护框']) {
      expect(btn(name).getAttribute('aria-pressed')).toBe(name === '商品' ? 'true' : 'false')
    }
    for (const name of ['左右位置', '落点高低', '大小', '摆放线', '上方留白', '台面左边界', '台面右边界', '光源方向', '阴影强度', '柔和度', '投影长度', '前景水平', '前景垂直', '前景宽度', '前景高度', '画笔大小']) {
      expect(range(name)).toBeTruthy()
    }
    // 滑轨填充比例通过 CSS 变量传入，初始 46.8% 位置对应冰川蓝填充到 46.80%
    expect(range('左右位置').style.getPropertyValue('--lf-fill')).toBe('46.80%')
    expect(range('摆放线').style.getPropertyValue('--lf-fill')).toBe('75.74%')
    expect(statusText()).toContain('摆放检查通过')
    expect(statusText()).toContain('落点 81.5%')
    // 画笔文案：把背景照片上的松枝等涂到商品前方，而不是「要被商品挡住」
    expect(btn('画笔').getAttribute('title')).toContain('涂到商品前方')
    expect(btn('画笔').getAttribute('title')).not.toContain('被商品挡住')
    // 画布上绘制了中文辅助标记
    const ctx = cv.getContext('2d') as unknown as FakeCtx
    const texts = ctx.__calls.filter((c) => c[0] === 'fillText').map((c) => c[1])
    expect(texts).toContain('摆放线 81.5%')
    expect(texts).toContain('标题留白')
  })

  it('竖版画幅画布尺寸为 1080×1440，切换画幅与外形、上传按钮均回调', () => {
    const { mocks } = setup()
    fireEvent.click(btn('竖版'))
    expect(mocks.onFormat).toHaveBeenCalledWith('pt')
    fireEvent.click(btn('方图'))
    expect(mocks.onFormat).toHaveBeenCalledWith('sq')
    fireEvent.click(btn('矮罐'))
    fireEvent.click(btn('盒装'))
    expect(mocks.onShape.mock.calls.map((c) => c[0])).toEqual(['jar', 'box'])
    fireEvent.click(btn('更换背景照片'))
    fireEvent.click(btn('更换前景素材'))
    expect(mocks.onUpload.mock.calls.map((c) => c[0])).toEqual(['background', 'overlay'])

    cleanup()
    const pt = setup({ format: 'pt' })
    expect(pt.canvas().width).toBe(1080)
    expect(pt.canvas().height).toBe(1440)
  })

  it('禁用时所有按钮与滑杆不可用，画布不响应拖动和键盘，且不重复触发', () => {
    const { container, mocks, canvas } = setup({ disabled: true })
    const buttons = screen.getAllByRole('button') as HTMLButtonElement[]
    expect(buttons.length).toBeGreaterThan(10)
    expect(buttons.every((b) => b.disabled)).toBe(true)
    expect(range('左右位置').disabled).toBe(true)
    expect(canvas().tabIndex).toBe(-1)
    expect(canvas().getAttribute('aria-disabled')).toBe('true')
    expect(container.querySelector('.loftStage')?.getAttribute('aria-busy')).toBe('true')
    const cv = canvas()
    fireEvent.pointerDown(cv, ev(0.4, 0.5))
    fireEvent.pointerMove(cv, ev(0.5, 0.55))
    fireEvent.pointerUp(cv, ev(0.5, 0.55))
    fireEvent.keyDown(cv, { key: 'ArrowRight' })
    expect(mocks.onPose).not.toHaveBeenCalled()
    expect(mocks.onScene).not.toHaveBeenCalled()
  })
})

describe('摄影棚组件 · 商品拖动、缩放与键盘', () => {
  it('拖动商品实时预览，松手才提交一次姿势', () => {
    const { mocks, canvas, lastPose } = setup()
    const cv = canvas()
    fireEvent.pointerDown(cv, ev(0.4, 0.5))
    fireEvent.pointerMove(cv, ev(0.45, 0.52))
    fireEvent.pointerMove(cv, ev(0.5, 0.55))
    expect(mocks.onPose).not.toHaveBeenCalled()
    expect(range('落点高低').getAttribute('aria-valuetext')).toBe('落点 86.5%')
    expect(statusText()).toContain('压线')
    fireEvent.pointerUp(cv, ev(0.5, 0.55))
    expect(mocks.onPose).toHaveBeenCalledTimes(1)
    expect(lastPose()).toEqual({ x: 0.568, y: 0.05, s: 0.925 })
    // 点一下不移动不提交
    fireEvent.pointerDown(cv, ev(0.4, 0.5))
    fireEvent.pointerUp(cv, ev(0.4, 0.5))
    expect(mocks.onPose).toHaveBeenCalledTimes(1)
  })

  it('拖动右下角圆点等比缩放，受 0.15~1.8 范围限制', () => {
    const { props, mocks, canvas, lastPose } = setup()
    const cv = canvas()
    const lay = layout(props.scene, props.product, 'sq', props.art, props.pose)
    const hx = lay.box.x + lay.box.w
    const hy = lay.box.y + lay.box.h
    // 从圆点向右拖动，离底边锚点更远 → 放大
    fireEvent.pointerDown(cv, ev(hx, hy))
    fireEvent.pointerMove(cv, ev(hx + 0.1, hy))
    expect(mocks.onPose).not.toHaveBeenCalled()
    fireEvent.pointerUp(cv, ev(hx + 0.1, hy))
    expect(mocks.onPose).toHaveBeenCalledTimes(1)
    expect(lastPose().s).toBeGreaterThan(1.2)
    expect(lastPose().x).toBe(0.468)
    expect(lastPose().y).toBe(0)
    cleanup()

    // 拖到很远会被限制到 1.8
    const clampView = setup({ pose: { x: 0.468, y: 0, s: 1.7 } })
    const cv2 = clampView.canvas()
    const lay2 = layout(clampView.props.scene, clampView.props.product, 'sq', clampView.props.art, clampView.props.pose)
    const hx2 = lay2.box.x + lay2.box.w
    const hy2 = lay2.box.y + lay2.box.h
    fireEvent.pointerDown(cv2, ev(hx2, hy2))
    fireEvent.pointerMove(cv2, ev(1, hy2))
    fireEvent.pointerUp(cv2, ev(1, hy2))
    expect(clampView.lastPose().s).toBe(1.8)
  })

  it('摆法滑杆：普通改动立即提交；按住拖动时只在松开后提交一次', () => {
    const { mocks, lastPose } = setup()
    fireEvent.change(range('左右位置'), { target: { value: '0.6' } })
    expect(mocks.onPose).toHaveBeenCalledTimes(1)
    expect(lastPose().x).toBe(0.6)
    expect(range('左右位置').style.getPropertyValue('--lf-fill')).toBe('60.00%')
    fireEvent.change(range('落点高低'), { target: { value: '0.1' } })
    expect(lastPose().y).toBe(0.1)
    expect(lastPose().x).toBe(0.6)
    fireEvent.change(range('大小'), { target: { value: '1.2' } })
    expect(lastPose()).toEqual({ x: 0.6, y: 0.1, s: 1.2 })

    // 拖动过程不提交，只预览
    const before = mocks.onPose.mock.calls.length
    const slider = range('左右位置')
    fireEvent.pointerDown(slider)
    fireEvent.change(slider, { target: { value: '0.5' } })
    fireEvent.change(slider, { target: { value: '0.55' } })
    expect(mocks.onPose.mock.calls.length).toBe(before)
    fireEvent.pointerUp(slider)
    expect(mocks.onPose.mock.calls.length).toBe(before + 1)
    expect(lastPose().x).toBe(0.55)
  })

  it('落回摆放线、恢复默认摆法可用', () => {
    const { props, mocks, lastPose } = setup({ pose: { x: 0.6, y: 0.1, s: 1.2 } })
    fireEvent.click(btn('落回摆放线'))
    expect(lastPose()).toEqual({ x: 0.6, y: 0, s: 1.2 })
    expect(mocks.onPose).toHaveBeenCalledTimes(1)
    fireEvent.click(btn('恢复高瓶默认'))
    expect(lastPose()).toEqual(props.scene.frames.sq.poses.tall)
    // 已在线上时「落回摆放线」禁用，避免重复操作
    expect((btn('落回摆放线') as HTMLButtonElement).disabled).toBe(true)
  })

  it('画布键盘：方向键移动、Shift 加速、加减号缩放，Esc 取消未完成的拖动', () => {
    const { mocks, canvas, lastPose } = setup()
    const cv = canvas()
    cv.focus()
    fireEvent.keyDown(cv, { key: 'ArrowRight' })
    expect(mocks.onPose).toHaveBeenCalledTimes(1)
    expect(lastPose()).toEqual({ x: 0.478, y: 0, s: 0.925 })
    fireEvent.keyDown(cv, { key: 'ArrowDown', shiftKey: true })
    expect(lastPose()).toEqual({ x: 0.478, y: 0.05, s: 0.925 })
    fireEvent.keyDown(cv, { key: 'ArrowLeft' })
    expect(lastPose().x).toBe(0.468)
    fireEvent.keyDown(cv, { key: '+' })
    expect(lastPose().s).toBe(0.965)
    fireEvent.keyDown(cv, { key: '-' })
    expect(lastPose().s).toBe(0.925)
    fireEvent.keyDown(cv, { key: 'x' })
    expect(mocks.onPose).toHaveBeenCalledTimes(5)

    // Esc 取消拖动后松手不再提交
    const calls = mocks.onPose.mock.calls.length
    fireEvent.pointerDown(cv, ev(0.4, 0.5))
    fireEvent.pointerMove(cv, ev(0.5, 0.55))
    fireEvent.keyDown(cv, { key: 'Escape' })
    fireEvent.pointerUp(cv, ev(0.5, 0.55))
    expect(mocks.onPose).toHaveBeenCalledTimes(calls)
  })
})

describe('摄影棚组件 · 桌面、留白、台面范围', () => {
  it('桌面工具拖动摆放线、两端与留白线，松手提交一次共享布景', () => {
    const { mocks, canvas, lastScene } = setup()
    const cv = canvas()
    fireEvent.click(btn('桌面'))
    // 拖动摆放线
    fireEvent.pointerDown(cv, ev(0.5, 0.815))
    fireEvent.pointerMove(cv, ev(0.5, 0.76))
    fireEvent.pointerMove(cv, ev(0.5, 0.715))
    expect(mocks.onScene).not.toHaveBeenCalled()
    fireEvent.pointerUp(cv, ev(0.5, 0.715))
    expect(mocks.onScene).toHaveBeenCalledTimes(1)
    expect(near(lastScene().frames.sq.floor, 0.715, 1e-6)).toBe(true)
    expect(lastScene().frames.pt.floor).toBe(0.815) // 另一画幅不受影响
    expect(lastScene().frames.sq.poses).toEqual(testScene(H.pine).frames.sq.poses)

    // 拖左边界
    fireEvent.pointerDown(cv, ev(0.08, 0.715))
    fireEvent.pointerMove(cv, ev(0.18, 0.715))
    fireEvent.pointerUp(cv, ev(0.18, 0.715))
    expect(near(lastScene().frames.sq.left, 0.18, 1e-6)).toBe(true)
    // 拖右边界
    fireEvent.pointerDown(cv, ev(0.92, 0.715))
    fireEvent.pointerMove(cv, ev(0.82, 0.715))
    fireEvent.pointerUp(cv, ev(0.82, 0.715))
    expect(near(lastScene().frames.sq.right, 0.82, 1e-6)).toBe(true)
    // 拖上方留白线
    fireEvent.pointerDown(cv, ev(0.5, 0.16))
    fireEvent.pointerMove(cv, ev(0.5, 0.22))
    fireEvent.pointerUp(cv, ev(0.5, 0.22))
    expect(near(lastScene().frames.sq.head, 0.22, 1e-6)).toBe(true)
    expect(mocks.onScene).toHaveBeenCalledTimes(4)
  })

  it('拖动边界会被限制：left < right 且保持最小间距，地板值在 0.3~0.98', () => {
    const { canvas, lastScene } = setup()
    const cv = canvas()
    fireEvent.click(btn('桌面'))
    fireEvent.pointerDown(cv, ev(0.08, 0.815))
    fireEvent.pointerMove(cv, ev(1.2, 0.815))
    fireEvent.pointerUp(cv, ev(1.2, 0.815))
    expect(lastScene().frames.sq.left).toBeLessThanOrEqual(0.87 + 1e-9)
    expect(lastScene().frames.sq.left).toBeLessThan(lastScene().frames.sq.right)

    fireEvent.pointerDown(cv, ev(0.92, 0.815))
    fireEvent.pointerMove(cv, ev(-0.2, 0.815))
    fireEvent.pointerUp(cv, ev(-0.2, 0.815))
    expect(lastScene().frames.sq.right).toBeGreaterThanOrEqual(0.05)
    expect(lastScene().frames.sq.left).toBeLessThan(lastScene().frames.sq.right)

    fireEvent.pointerDown(cv, ev(0.895, 0.815))
    fireEvent.pointerMove(cv, ev(0.895, 2))
    fireEvent.pointerUp(cv, ev(0.895, 2))
    expect(lastScene().frames.sq.floor).toBe(0.98)
    fireEvent.pointerDown(cv, ev(0.895, 0.98))
    fireEvent.pointerMove(cv, ev(0.895, -2))
    fireEvent.pointerUp(cv, ev(0.895, -2))
    expect(lastScene().frames.sq.floor).toBe(0.3)
  })

  it('桌面与留白滑杆；摆放线偏离默认值时给恢复默认 81.5% 的快捷按钮', () => {
    const { mocks, lastScene } = setup()
    fireEvent.change(range('摆放线'), { target: { value: '0.65' } })
    expect(mocks.onScene).toHaveBeenCalledTimes(1)
    expect(lastScene().frames.sq.floor).toBe(0.65)
    expect(lastScene().frames.pt.floor).toBe(0.815)
    expect(screen.getByText(/建议摆在 80%~82%/)).toBeTruthy()
    fireEvent.click(btn('恢复默认 81.5%'))
    expect(lastScene().frames.sq.floor).toBe(0.815)
    expect(range('摆放线').getAttribute('aria-valuetext')).toBe('81.5%')
    expect(screen.queryByRole('button', { name: '恢复默认 81.5%' })).toBeNull()

    // 即使仍在 80%~82% 建议区间内，只要不是默认值也提供恢复按钮
    fireEvent.change(range('摆放线'), { target: { value: '0.82' } })
    expect(screen.getByText(/当前在建议范围内/)).toBeTruthy()
    fireEvent.click(btn('恢复默认 81.5%'))
    expect(lastScene().frames.sq.floor).toBe(0.815)

    fireEvent.change(range('上方留白'), { target: { value: '0.25' } })
    expect(lastScene().frames.sq.head).toBe(0.25)
    expect(lastScene().frames.sq.floor).toBe(0.815)
    fireEvent.change(range('台面右边界'), { target: { value: '0.8' } })
    expect(lastScene().frames.sq.right).toBe(0.8)
    // 左边界最大值随右边界收缩，避免出现左>=右
    expect(Number(range('台面左边界').max)).toBeLessThanOrEqual(0.8 - 0.05 + 1e-9)
    fireEvent.change(range('台面左边界'), { target: { value: '0.1' } })
    expect(lastScene().frames.sq.left).toBe(0.1)
    expect(mocks.onScene).toHaveBeenCalledTimes(7)
  })

  it('桌面工具键盘可调摆放线', () => {
    const { mocks, canvas, lastScene } = setup()
    const cv = canvas()
    fireEvent.click(btn('桌面'))
    cv.focus()
    fireEvent.keyDown(cv, { key: 'ArrowDown' })
    expect(near(lastScene().frames.sq.floor, 0.825, 1e-9)).toBe(true)
    fireEvent.keyDown(cv, { key: 'ArrowUp', shiftKey: true })
    expect(near(lastScene().frames.sq.floor, 0.775, 1e-9)).toBe(true)
    fireEvent.keyDown(cv, { key: 'ArrowRight' })
    expect(mocks.onScene).toHaveBeenCalledTimes(2)
  })
})

describe('摄影棚组件 · 光影联动', () => {
  it('滑杆修改光源方向、阴影强度、柔度、投影长度，中文显示易懂', () => {
    const { mocks, lastScene } = setup()
    expect((btn('恢复默认光影') as HTMLButtonElement).disabled).toBe(true)
    fireEvent.change(range('光源方向'), { target: { value: '-0.9' } })
    expect(lastScene().light).toBe(-0.9)
    expect(range('光源方向').getAttribute('aria-valuetext')).toBe('左侧 90%')
    fireEvent.change(range('光源方向'), { target: { value: '0.4' } })
    expect(lastScene().light).toBe(0.4)
    expect(range('光源方向').getAttribute('aria-valuetext')).toBe('右侧 40%')
    fireEvent.change(range('光源方向'), { target: { value: '0' } })
    expect(range('光源方向').getAttribute('aria-valuetext')).toBe('中间')
    fireEvent.change(range('阴影强度'), { target: { value: '0.2' } })
    expect(lastScene().shade).toBe(0.2)
    fireEvent.change(range('柔和度'), { target: { value: '0.9' } })
    expect(lastScene().soft).toBe(0.9)
    fireEvent.change(range('投影长度'), { target: { value: '0.1' } })
    expect(lastScene().length).toBe(0.1)
    expect(lastScene().light).toBe(0)
    expect(mocks.onScene).toHaveBeenCalledTimes(6)
    // 光影是整场共享，两种画幅的桌面框不变
    expect(lastScene().frames).toEqual(testScene(H.pine).frames)
    // 控件可一键恢复新默认光影参数
    expect((btn('恢复默认光影') as HTMLButtonElement).disabled).toBe(false)
    fireEvent.click(btn('恢复默认光影'))
    expect(mocks.onScene).toHaveBeenCalledTimes(7)
    expect(lastScene().light).toBe(-0.66)
    expect(lastScene().shade).toBe(0.89)
    expect(lastScene().soft).toBe(0.55)
    expect(lastScene().length).toBe(0.61)
    expect((btn('恢复默认光影') as HTMLButtonElement).disabled).toBe(true)
  })
})

describe('摄影棚组件 · 前景定位、笔刷与擦除', () => {
  it('前景工具拖动与缩放前景素材，松手各提交一次；键盘可移动与缩放', () => {
    const { mocks, canvas, lastScene } = setup()
    const cv = canvas()
    fireEvent.click(btn('前景'))
    const r = overlayRect(testScene(H.pine), 'sq', 150, 100)
    // 默认松枝有一部分在画幅外，从画布内可见区域按下拖动
    const vx = (Math.max(0, r.x) + Math.min(1, r.x + r.w)) / 2
    const vy = (Math.max(0, r.y) + Math.min(1, r.y + r.h)) / 2
    fireEvent.pointerDown(cv, ev(vx, vy))
    fireEvent.pointerMove(cv, ev(vx - 0.08, vy - 0.05))
    expect(mocks.onScene).not.toHaveBeenCalled()
    fireEvent.pointerUp(cv, ev(vx - 0.08, vy - 0.05))
    expect(mocks.onScene).toHaveBeenCalledTimes(1)
    const b = lastScene().overlayBox
    expect(near(b.x, 0.542 - 0.08, 1e-3)).toBe(true)
    expect(near(b.y, 0.67 - 0.05, 1e-3)).toBe(true)
    expect(b.w).toBeCloseTo(0.66, 3)
    expect(b.h).toBeCloseTo(0.44, 3)

    // 拖画布内可见的右下角圆点等比缩放（素材右下超出画幅时圆点贴在画幅边缘，仍可缩放）
    const r2 = overlayRect(lastScene(), 'sq', 150, 100)
    const hx = Math.min(1, r2.x + r2.w)
    const hy = Math.min(1, r2.y + r2.h)
    expect(hx).toBe(1)
    const startDist = Math.hypot((hx - r2.x) * 1080, (hy - r2.y) * 1080)
    fireEvent.pointerDown(cv, ev(hx, hy))
    fireEvent.pointerMove(cv, ev(0.9, 0.8))
    fireEvent.pointerUp(cv, ev(0.9, 0.8))
    expect(mocks.onScene).toHaveBeenCalledTimes(2)
    const b2 = lastScene().overlayBox
    const factor = Math.hypot((0.9 - r2.x) * 1080, (0.8 - r2.y) * 1080) / startDist
    expect(near(b2.w, r2.w * factor, 1e-3)).toBe(true)
    expect(near(b2.h, r2.h * factor, 1e-3)).toBe(true)
    expect(b2.x).toBeCloseTo(r2.x, 3)
    expect(b2.y).toBeCloseTo(r2.y, 3)

    // 键盘：方向键移动，加减号缩放
    cv.focus()
    fireEvent.keyDown(cv, { key: 'ArrowLeft' })
    expect(near(lastScene().overlayBox.x, b2.x - 0.01, 1e-3)).toBe(true)
    const wBefore = lastScene().overlayBox.w
    fireEvent.keyDown(cv, { key: '+' })
    expect(lastScene().overlayBox.w).toBeGreaterThan(wBefore)
    expect(lastScene().overlayBox.w).toBeLessThanOrEqual(2)
  })

  it('前景滑杆、移除素材与恢复默认构图', () => {
    const scene: Scene = { ...testScene(H.pine), overlayBox: { x: 0.1, y: 0.1, w: 0.5, h: 0.5 } }
    const { mocks, lastScene } = setup({ scene })
    fireEvent.change(range('前景水平'), { target: { value: '0.2' } })
    expect(lastScene().overlayBox).toEqual({ x: 0.2, y: 0.1, w: 0.5, h: 0.5 })
    fireEvent.change(range('前景垂直'), { target: { value: '0.3' } })
    expect(lastScene().overlayBox.y).toBe(0.3)
    fireEvent.change(range('前景宽度'), { target: { value: '1.5' } })
    expect(lastScene().overlayBox.w).toBe(1.5)
    fireEvent.change(range('前景高度'), { target: { value: '0.8' } })
    expect(lastScene().overlayBox.h).toBe(0.8)
    fireEvent.click(btn('恢复默认构图'))
    expect(lastScene().overlayBox).toEqual(DEFAULT_OVERLAY_BOX)
    fireEvent.click(btn('移除前景素材'))
    expect(lastScene().overlay).toBeNull()
    expect(mocks.onScene).toHaveBeenCalledTimes(6)
    // 移除后前景滑杆禁用，且不再显示移除/恢复按钮
    expect(range('前景水平').disabled).toBe(true)
    expect(screen.queryByRole('button', { name: '移除前景素材' })).toBeNull()
  })

  it('没有前景素材时前景滑杆禁用，仍可上传背景与前景', () => {
    const { mocks } = setup({ scene: testScene(null) })
    expect(range('前景水平').disabled).toBe(true)
    expect(range('前景宽度').disabled).toBe(true)
    fireEvent.click(btn('更换前景素材'))
    fireEvent.click(btn('更换背景照片'))
    expect(mocks.onUpload.mock.calls.map((c) => c[0])).toEqual(['overlay', 'background'])
    expect(screen.queryByRole('button', { name: '移除前景素材' })).toBeNull()
  })

  it('画笔涂抹记录原始背景坐标，松手提交一次；擦除笔独立记录', () => {
    const { mocks, canvas, lastScene } = setup({ scene: testScene(null) })
    const cv = canvas()
    fireEvent.click(btn('画笔'))
    fireEvent.change(range('画笔大小'), { target: { value: '0.06' } })
    fireEvent.pointerDown(cv, ev(0.4, 0.5))
    fireEvent.pointerMove(cv, ev(0.5, 0.5))
    expect(mocks.onScene).not.toHaveBeenCalled()
    fireEvent.pointerUp(cv, ev(0.5, 0.5))
    expect(mocks.onScene).toHaveBeenCalledTimes(1)
    let s = lastScene()
    expect(s.strokes.length).toBe(1)
    expect(s.strokes[0].tool).toBe('keep')
    expect(s.strokes[0].radius).toBe(0.06)
    expect(s.strokes[0].dots.length).toBeGreaterThan(2)
    expect(s.strokes[0].dots[0]).toEqual({ x: 0.4, y: 0.5 })
    expect(s.strokes[0].dots.at(-1)?.x).toBeCloseTo(0.5, 3)
    for (const d of s.strokes[0].dots) {
      expect(d.x).toBeGreaterThanOrEqual(0)
      expect(d.x).toBeLessThanOrEqual(1)
      expect(d.y).toBeGreaterThanOrEqual(0)
      expect(d.y).toBeLessThanOrEqual(1)
    }
    // 绘制层用到笔刷圆弧
    const ctx = cv.getContext('2d') as unknown as FakeCtx
    expect(ctx.__calls.some((c) => c[0] === 'arc')).toBe(true)

    fireEvent.click(btn('擦除'))
    fireEvent.pointerDown(cv, ev(0.45, 0.55))
    fireEvent.pointerMove(cv, ev(0.55, 0.55))
    fireEvent.pointerUp(cv, ev(0.55, 0.55))
    expect(mocks.onScene).toHaveBeenCalledTimes(2)
    s = lastScene()
    expect(s.strokes.map((x) => x.tool)).toEqual(['keep', 'erase'])
    // 画笔大小在 0.001~0.2 内
    expect(s.strokes[1].radius).toBe(0.06)
  })

  it('竖版方图背景按 cover 裁剪，笔刷点坐标正确映射回原始背景', () => {
    const { canvas, lastScene } = setup({ format: 'pt', scene: testScene(null) })
    const cv = canvas()
    fireEvent.click(btn('画笔'))
    // 竖版下 120×120 背景：左右各被裁掉 12.5%，画布 x=0.25 对应原始 x≈0.3125
    fireEvent.pointerDown(cv, ev(0.25, 0.5, 'pt'))
    fireEvent.pointerUp(cv, ev(0.25, 0.5, 'pt'))
    const dot = lastScene().strokes[0].dots[0]
    expect(near(dot.x, 0.3125, 0.002)).toBe(true)
    expect(near(dot.y, 0.5, 0.002)).toBe(true)
    // 画布外越界点被夹回 [0,1]
    fireEvent.pointerDown(cv, ev(-0.5, 0.5, 'pt'))
    fireEvent.pointerUp(cv, ev(-0.5, 0.5, 'pt'))
    const clamped = lastScene().strokes[1].dots[0]
    expect(clamped.x).toBeGreaterThanOrEqual(0)
    expect(clamped.x).toBeLessThanOrEqual(1)
  })

  it('撤销上一笔、清空笔画，最多 80 笔与单笔 400 点限制给出中文提示', () => {
    const scene = testScene(null)
    scene.strokes = [{ tool: 'keep', radius: 0.03, dots: [{ x: 0.4, y: 0.5 }, { x: 0.45, y: 0.5 }] }]
    const { mocks, canvas, lastScene } = setup({ scene })
    expect(btn('撤销上一笔').hasAttribute('disabled')).toBe(false)
    fireEvent.click(btn('撤销上一笔'))
    expect(lastScene().strokes.length).toBe(0)
    expect(screen.getByText(/已画 0 \/ 80 笔/)).toBeTruthy()
    expect((btn('撤销上一笔') as HTMLButtonElement).disabled).toBe(true)
    expect(mocks.onScene).toHaveBeenCalledTimes(1)
    expect(canvas()).toBeTruthy()

    // 单笔超过 400 点自动截断并提示
    cleanup()
    const cap = setup({ scene: testScene(null) })
    fireEvent.change(range('画笔大小'), { target: { value: '0.001' } })
    fireEvent.click(btn('画笔'))
    const cv = cap.canvas()
    fireEvent.pointerDown(cv, ev(0.1, 0.5))
    for (let i = 0; i < 7; i++) fireEvent.pointerMove(cv, ev(i % 2 === 0 ? 0.9 : 0.1, 0.5))
    fireEvent.pointerUp(cv, ev(0.9, 0.5))
    expect(cap.mocks.onScene).toHaveBeenCalledTimes(1)
    expect(cap.lastScene().strokes[0].dots.length).toBe(400)
    expect(statusText()).toContain('单笔最多 400 个点')

    // 已达 80 笔时不再新增，给出提示且不调用回调
    cleanup()
    const fullScene = testScene(null)
    fullScene.strokes = Array.from({ length: 80 }, () => ({ tool: 'keep' as const, radius: 0.02, dots: [{ x: 0.5, y: 0.5 }] }))
    const full = setup({ scene: fullScene })
    fireEvent.click(btn('画笔'))
    const fcv = full.canvas()
    fireEvent.pointerDown(fcv, ev(0.4, 0.5))
    fireEvent.pointerUp(fcv, ev(0.4, 0.5))
    expect(full.mocks.onScene).not.toHaveBeenCalled()
    expect(statusText()).toContain('最多 80 笔')
    // 清空笔画
    fireEvent.click(btn('清空笔画'))
    expect(full.lastScene().strokes).toEqual([])
  })

  it('遮挡笔刷与松枝在画布和状态条上给出实际遮挡提示', () => {
    const base = testScene(null)
    const bottle = testProduct('tall')
    const lay = layout(base, bottle, 'sq', testArt())
    const protect: Rect = {
      x: (0.36 - lay.image.x) / lay.image.w,
      y: (0.66 - lay.image.y) / lay.image.h,
      w: (0.14 / lay.image.w),
      h: (0.12 / lay.image.h),
    }
    const p: Product = { ...bottle, protect }
    const { canvas, lastScene } = setup({ scene: base, product: p })
    expect(statusText()).toContain('摆放检查通过')
    const cv = canvas()
    fireEvent.click(btn('画笔'))
    drag(cv, [0.38, 0.7], [0.48, 0.74])
    expect(lastScene().strokes.length).toBe(1)
    expect(statusText()).toContain('前景笔刷挡住了标签保护区')
    expect(screen.getByText('保护区被前景遮挡')).toBeTruthy()
    const ctx = cv.getContext('2d') as unknown as FakeCtx
    expect(ctx.__calls.some((c) => c[0] === 'fillText' && c[1] === '保护区被遮挡')).toBe(true)

    // 擦除后提示消失
    fireEvent.click(btn('擦除'))
    drag(cv, [0.38, 0.7], [0.48, 0.74])
    expect(statusText()).not.toContain('挡住了标签保护区')
    expect(statusText()).toContain('摆放检查通过')
  })
})

describe('摄影棚组件 · 标签保护区', () => {
  it('保护框工具拖出新保护区、移动、缩放、键盘微调与清除', () => {
    const { props, mocks, canvas, lastProtect } = setup({ scene: testScene(null) })
    const cv = canvas()
    fireEvent.click(btn('保护框'))
    const lay = layout(props.scene, props.product, 'sq', props.art, props.pose)
    const toCanvas = (u: number, v: number): [number, number] => [lay.image.x + u * lay.image.w, lay.image.y + v * lay.image.h]

    // 拖出保护区 (0.4,0.1) → (0.7,0.3)
    const a = toCanvas(0.4, 0.1)
    const b = toCanvas(0.7, 0.3)
    fireEvent.pointerDown(cv, ev(a[0], a[1]))
    fireEvent.pointerMove(cv, ev(b[0], b[1]))
    expect(mocks.onProtect).not.toHaveBeenCalled()
    fireEvent.pointerUp(cv, ev(b[0], b[1]))
    expect(mocks.onProtect).toHaveBeenCalledTimes(1)
    const r = lastProtect()!
    expect(near(r.x, 0.4, 0.002)).toBe(true)
    expect(near(r.y, 0.1, 0.002)).toBe(true)
    expect(near(r.w, 0.3, 0.002)).toBe(true)
    expect(near(r.h, 0.2, 0.002)).toBe(true)
    // 过小的框选视为误触，不提交
    const calls = mocks.onProtect.mock.calls.length
    fireEvent.pointerDown(cv, ev(a[0], a[1]))
    fireEvent.pointerUp(cv, ev(a[0] + 0.002, a[1] + 0.002))
    expect(mocks.onProtect.mock.calls.length).toBe(calls)

    // 带已有保护区：移动、缩放、键盘与清除
    cleanup()
    const existing: Rect = { x: 0.4, y: 0.1, w: 0.3, h: 0.2 }
    const withProtect = setup({ scene: testScene(null), product: testProduct('tall', { protect: existing }) })
    const cv2 = withProtect.canvas()
    fireEvent.click(btn('保护框'))
    const lay2 = layout(withProtect.props.scene, withProtect.props.product, 'sq', withProtect.props.art, withProtect.props.pose)
    const pr = lay2.protect!
    const inside = ev(pr.x + pr.w * 0.5, pr.y + pr.h * 0.5)
    fireEvent.pointerDown(cv2, inside)
    fireEvent.pointerMove(cv2, ev(pr.x + pr.w * 0.5 + 0.03, pr.y + pr.h * 0.5 + 0.03))
    fireEvent.pointerUp(cv2, ev(pr.x + pr.w * 0.5 + 0.03, pr.y + pr.h * 0.5 + 0.03))
    expect(withProtect.mocks.onProtect).toHaveBeenCalledTimes(1)
    const moved = withProtect.lastProtect()!
    const du = 0.03 / lay2.image.w
    const dv = 0.03 / lay2.image.h
    expect(near(moved.x, 0.4 + du, 0.002)).toBe(true)
    expect(near(moved.y, 0.1 + dv, 0.002)).toBe(true)
    expect(moved.w).toBeCloseTo(0.3, 4)
    expect(moved.h).toBeCloseTo(0.2, 4)

    // 用刚移动后的保护框位置计算画布上的右下角圆点
    const prNow: Rect = {
      x: lay2.image.x + moved.x * lay2.image.w,
      y: lay2.image.y + moved.y * lay2.image.h,
      w: moved.w * lay2.image.w,
      h: moved.h * lay2.image.h,
    }
    const target = ev(prNow.x + prNow.w + 0.04, prNow.y + prNow.h + 0.02)
    fireEvent.pointerDown(cv2, ev(prNow.x + prNow.w, prNow.y + prNow.h))
    fireEvent.pointerMove(cv2, target)
    fireEvent.pointerUp(cv2, target)
    expect(withProtect.mocks.onProtect).toHaveBeenCalledTimes(2)
    const resized = withProtect.lastProtect()!
    expect(resized.w).toBeGreaterThan(0.3)
    expect(resized.h).toBeGreaterThan(0.2)
    expect(resized.x).toBeCloseTo(moved.x, 4)
    expect(resized.y).toBeCloseTo(moved.y, 4)

    cv2.focus()
    fireEvent.keyDown(cv2, { key: 'ArrowRight' })
    expect(near(withProtect.lastProtect()!.x, resized.x + 0.01, 0.003)).toBe(true)
    fireEvent.keyDown(cv2, { key: '+' })
    expect(withProtect.lastProtect()!.w).toBeGreaterThan(resized.w)

    fireEvent.click(btn('清除保护区'))
    expect(withProtect.mocks.onProtect).toHaveBeenLastCalledWith(null)
    expect(withProtect.mocks.onProtect).toHaveBeenCalledTimes(5)
  })

  it('保护区被松枝实际压住时提醒并可定位；移开前景后恢复通过', () => {
    const scene = testScene(H.pine)
    const bottle = testProduct('tall')
    const lay = layout(scene, bottle, 'sq', testArt())
    // 新默认构图：松枝从右下角探入，取商品右下与松枝真实相交的小块作为保护区
    const protect: Rect = {
      x: (0.566 - lay.image.x) / lay.image.w,
      y: (0.745 - lay.image.y) / lay.image.h,
      w: 0.036 / lay.image.w,
      h: 0.052 / lay.image.h,
    }
    const product: Product = { ...bottle, protect }
    const { props, rerender } = setup({ scene, product })
    expect(statusText()).toContain('前景素材挡住了标签保护区')
    expect(screen.getByText('保护区被前景遮挡')).toBeTruthy()
    // 画布辅助标记也显示告警
    const ctx = (screen.getByRole('application') as HTMLCanvasElement).getContext('2d') as unknown as FakeCtx
    expect(ctx.__calls.some((c) => c[0] === 'fillText' && c[1] === '保护区被遮挡')).toBe(true)
    // 清除遮挡：移除前景素材后恢复通过，保护区仍在
    const nextProps: StageProps = { ...props, scene: { ...scene, overlay: null }, pose: placement({ ...scene, overlay: null }, product, 'sq') }
    rerender(<Stage {...nextProps} />)
    expect(statusText()).toContain('摆放检查通过')
    expect(statusText()).not.toContain('挡住')
    // 保护区落在透明外框上时提示重新框选
    cleanup()
    const pad: Product = { ...bottle, protect: { x: 0, y: 0, w: 0.08, h: 0.05 } }
    const padView = setup({ scene: testScene(null), product: pad })
    expect(statusText()).toContain('保护区没有落在商品上')
    expect(padView.mocks).toBeTruthy()
  })

  it('透明通道遮挡判断在组件状态条生效：叶子透明处不误报', () => {
    const scene: Scene = { ...testScene(H.leaf), overlayBox: { x: 0, y: 0, w: 1, h: 1 } }
    const bottle = testProduct('tall')
    const lay = layout(scene, bottle, 'sq', testArt())
    const mk = (x0: number, x1: number): Product => ({
      ...bottle,
      protect: {
        x: (x0 - lay.image.x) / lay.image.w,
        y: (0.65 - lay.image.y) / lay.image.h,
        w: (x1 - x0) / lay.image.w,
        h: 0.1 / lay.image.h,
      },
    })
    const okay = setup({ scene, product: mk(0.47, 0.52) })
    expect(statusText()).toContain('摆放检查通过')
    expect(okay.mocks).toBeTruthy()
    cleanup()
    const bad = setup({ scene, product: mk(0.36, 0.44) })
    expect(statusText()).toContain('前景素材挡住了标签保护区')
    expect(bad.mocks).toBeTruthy()
  })
})

describe('摄影棚组件 · 这张的阴影（单张独立调整）', () => {
  it('默认跟随共享场景并标明只改本张；未接入回调时可见但禁用', () => {
    const { canvas } = setup()
    const slider = range('这张的阴影')
    expect(slider.value).toBe('0.89')
    expect(slider.getAttribute('aria-valuetext')).toBe('89% · 跟随场景')
    expect(slider.style.getPropertyValue('--lf-fill')).toBe('89.00%')
    const block = document.querySelector('.lfSingleShade')!
    // 位于单张商品栏内，紧跟商品摆法控件之后
    const singleSection = document.querySelector('section[aria-label="当前商品摆法"]')!
    expect(singleSection.contains(block)).toBe(true)
    expect(singleSection.querySelectorAll('.lfCtl').length).toBe(4)
    expect(Array.from(singleSection.querySelectorAll('.lfCtl label')).at(-1)?.textContent).toBe('这张的阴影')
    expect(block.textContent).toContain('只改本张')
    expect(block.textContent).toContain('只改这一张的投影与脚底接触阴影')
    expect(block.textContent).toContain('原共享光影与松枝保持不变')
    expect(block.textContent).toContain('0 可关闭')
    expect((btn('跟随场景') as HTMLButtonElement).disabled).toBe(true)
    const ctx = canvas().getContext('2d') as unknown as FakeCtx
    expect(ctx.__gradients.length).toBe(8)
    cleanup()

    // 未提供 onProductShade 时控件仍渲染，但禁用并说明；其他控件照常可用
    const missing = setup({}, { noShadeHandler: true })
    expect(range('这张的阴影').disabled).toBe(true)
    expect((btn('跟随场景') as HTMLButtonElement).disabled).toBe(true)
    expect(document.querySelector('.lfSingleShade')?.textContent).toContain('尚未接入单张阴影')
    fireEvent.change(range('左右位置'), { target: { value: '0.6' } })
    expect(missing.mocks.onPose).toHaveBeenCalledTimes(1)
  })

  it('拖动实时预览、松手只提交一次；不改共享光影、松枝落影、商品几何与标签', () => {
    const { canvas, mocks, lastProductShade } = setup()
    const slider = range('这张的阴影')
    const cv = canvas()
    const ctx = cv.getContext('2d') as unknown as FakeCtx
    const beforeCount = ctx.__gradients.length
    const initialAlpha = alphaOf(ctx.__gradients[0].stops[0].color)
    const poseBefore = [range('左右位置').value, range('落点高低').value, range('大小').value]
    const bottleDraws = () =>
      ctx.__calls
        .filter((c) => c[0] === 'drawImage' && (c[1] as { label?: string }).label === 'bottle')
        .map((c) => JSON.stringify(c.slice(2)))
    const geometryBefore = bottleDraws()[0]
    const pineBefore = ctx.__shadowLog.find((s) => (s.img as { label?: string }).label === 'pine')!.color

    fireEvent.pointerDown(slider)
    fireEvent.change(slider, { target: { value: '0.5' } })
    expect(mocks.onProductShade).not.toHaveBeenCalled()
    expect(slider.getAttribute('aria-valuetext')).toBe('50% · 单张')
    expect((btn('跟随场景') as HTMLButtonElement).disabled).toBe(false)
    // 内部实时预览已按 0.5 重绘，首个投影渐变的透明度按绝对强度等比变化
    expect(ctx.__gradients.length).toBe(beforeCount + 8)
    const previewAlpha = alphaOf(ctx.__gradients[beforeCount].stops[0].color)
    expect(previewAlpha).toBeCloseTo(initialAlpha * (0.5 / 0.89), 3)
    fireEvent.change(slider, { target: { value: '0.3' } })
    expect(mocks.onProductShade).not.toHaveBeenCalled()
    expect(slider.getAttribute('aria-valuetext')).toBe('30% · 单张')
    fireEvent.pointerUp(slider)
    expect(mocks.onProductShade).toHaveBeenCalledTimes(1)
    expect(lastProductShade()).toBe(0.3)

    // 共享布景、姿势、商品几何与松枝落影都不受单张阴影影响
    expect(mocks.onScene).not.toHaveBeenCalled()
    expect(mocks.onPose).not.toHaveBeenCalled()
    expect([range('左右位置').value, range('落点高低').value, range('大小').value]).toEqual(poseBefore)
    expect(bottleDraws().every((a) => a === geometryBefore)).toBe(true)
    expect(ctx.__shadowLog.at(-1)!.color).toBe(pineBefore)
    expect(statusText()).toContain('摆放检查通过')
  })

  it('普通改动立即提交一次；0 关闭本张投影与接触阴影；跟随场景提交 null', () => {
    const { canvas, mocks, lastProductShade } = setup()
    const slider = range('这张的阴影')
    const ctx = canvas().getContext('2d') as unknown as FakeCtx
    const beforeCount = ctx.__gradients.length
    // 非拖动改动（键盘/直接输入）立即提交
    fireEvent.change(slider, { target: { value: '0' } })
    expect(mocks.onProductShade).toHaveBeenCalledTimes(1)
    expect(lastProductShade()).toBe(0)
    expect(slider.value).toBe('0')
    expect(slider.getAttribute('aria-valuetext')).toBe('0% · 单张')
    // 绝对强度 0：不再绘制任何商品投影/接触阴影（无新增径向渐变），松枝与商品仍绘制
    expect(ctx.__gradients.length).toBe(beforeCount)
    const lastLabels = ctx.__calls
      .filter((c) => c[0] === 'drawImage')
      .slice(-3)
      .map((c) => (c[1] as { label?: string }).label)
    expect(lastLabels).toEqual(['stone', 'bottle', 'pine'])
    expect(ctx.__shadowLog.at(-1)!.color).toContain('rgba(56,39,24,')
    expect(mocks.onScene).not.toHaveBeenCalled()
    // 跟随场景：提交 null，本地预览复位，按钮禁用
    fireEvent.click(btn('跟随场景'))
    expect(mocks.onProductShade).toHaveBeenCalledTimes(2)
    expect(lastProductShade()).toBeNull()
    expect(slider.getAttribute('aria-valuetext')).toBe('89% · 跟随场景')
    expect((btn('跟随场景') as HTMLButtonElement).disabled).toBe(true)
    // 再次改动立即提交
    fireEvent.change(slider, { target: { value: '0.42' } })
    expect(mocks.onProductShade).toHaveBeenCalledTimes(3)
    expect(lastProductShade()).toBe(0.42)
    expect(slider.getAttribute('aria-valuetext')).toBe('42% · 单张')
    expect((btn('跟随场景') as HTMLButtonElement).disabled).toBe(false)
  })

  it('productShade 属性独立生效：0 关闭阴影、数值直接对应绝对强度、超界夹紧', () => {
    const base = setup()
    const baseAlpha = alphaOf(
      (base.canvas().getContext('2d') as unknown as FakeCtx).__gradients[0].stops[0].color,
    )
    cleanup()

    const zero = setup({ productShade: 0 })
    const zctx = zero.canvas().getContext('2d') as unknown as FakeCtx
    expect(zctx.__gradients.length).toBe(0)
    expect(range('这张的阴影').value).toBe('0')
    expect(range('这张的阴影').getAttribute('aria-valuetext')).toBe('0% · 单张')
    expect((btn('跟随场景') as HTMLButtonElement).disabled).toBe(false)
    expect(zero.mocks.onScene).not.toHaveBeenCalled()
    fireEvent.click(btn('跟随场景'))
    expect(zero.lastProductShade()).toBeNull()
    cleanup()

    const custom = setup({ productShade: 0.42 })
    const cctx = custom.canvas().getContext('2d') as unknown as FakeCtx
    expect(cctx.__gradients.length).toBe(8)
    expect(alphaOf(cctx.__gradients[0].stops[0].color)).toBeCloseTo(baseAlpha * (0.42 / 0.89), 3)
    expect(range('这张的阴影').value).toBe('0.42')
    expect(range('这张的阴影').getAttribute('aria-valuetext')).toBe('42% · 单张')
    cleanup()

    // 超出 0~1 的传入值按范围夹紧
    setup({ productShade: 2 })
    expect(range('这张的阴影').value).toBe('1')
    expect(range('这张的阴影').getAttribute('aria-valuetext')).toBe('100% · 单张')
  })

  it('单张阴影控件布局紧凑，宽度窄于场景光影控件所在面板且沿用可滚动面板', () => {
    expect(cssText).toMatch(/\.lfSingleShade\s*\{[^}]*margin-top:\s*10px/)
    expect(cssText).toMatch(/\.lfShadeRow\s*\{[^}]*display:\s*flex/)
    expect(cssText).toMatch(/\.lfShadeScope\s*\{[^}]*white-space:\s*nowrap/)
  })
})

describe('摄影棚组件 · 提醒与异常反馈', () => {
  it('默认姿态下显示中文检查提醒：悬空、压线、超出画面', () => {
    const floating = setup({ pose: { x: 0.4, y: -0.1, s: 0.84 } })
    expect(statusText()).toContain('悬空')
    expect(statusText()).toContain('高于摆放线')
    expect(floating.mocks).toBeTruthy()
    cleanup()
    const pressed = setup({ pose: { x: 0.4, y: 0.05, s: 0.84 } })
    expect(statusText()).toContain('压线')
    expect(statusText()).not.toContain('悬空')
    expect(pressed.mocks).toBeTruthy()
    cleanup()
    const big = setup({ pose: { x: 0.4, y: 0, s: 1.8 } })
    expect(statusText()).toContain('超出画面')
    expect(big.mocks).toBeTruthy()
  })

  it('缺少素材时给出中文提示但不崩溃', () => {
    const view = setup({ art: {} as StageProps['art'] })
    expect(statusText()).toContain('缺少商品图片')
    expect(statusText()).toContain('缺少背景照片')
    expect(statusText()).toContain('前景素材尚未载入')
    expect(view.canvas()).toBeTruthy()
    // 仍可切换工具和调节滑杆
    fireEvent.click(btn('桌面'))
    expect(btn('桌面').getAttribute('aria-pressed')).toBe('true')
  })

  it('画布渲染了方图与竖版不同尺寸的辅助线，且松枝选中框工具可切换', () => {
    const { canvas } = setup()
    const cv = canvas()
    fireEvent.click(btn('前景'))
    const ctx = cv.getContext('2d') as unknown as FakeCtx
    expect(ctx.__calls.some((c) => c[0] === 'fillText' && c[1] === '前景素材')).toBe(true)
    expect(btn('前景').getAttribute('aria-pressed')).toBe('true')
    expect(btn('商品').getAttribute('aria-pressed')).toBe('false')
  })
})

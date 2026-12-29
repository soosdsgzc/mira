// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { LoftDemo, type DemoDeps, type DemoReadImage, type DemoSaveBlob } from './App'
import { brandUrls, type PreparedDemo } from './assets'
import { installCanvasStub, testImages, fakeImage, type FakeCtx } from '../../src/loft/Stage.testKit'
import type { Art } from '../../src/event/api'

const shellCss = readFileSync(resolve(process.cwd(), 'examples/loft/shell.css'), 'utf8')

let stub: ReturnType<typeof installCanvasStub>
beforeEach(() => {
  stub = installCanvasStub()
})
afterEach(() => {
  cleanup()
  stub.mockRestore()
  vi.restoreAllMocks()
})

const hashes = {
  stone: '1'.repeat(64),
  pine: '2'.repeat(64),
  bottle: '3'.repeat(64),
  jar: '4'.repeat(64),
  box: '5'.repeat(64),
}
const urls = {
  stone: 'data:image/png;base64,stone',
  pine: 'data:image/png;base64,pine',
  bottle: 'data:image/png;base64,bottle',
  jar: 'data:image/png;base64,jar',
  box: 'data:image/png;base64,box',
}

function prepared(): PreparedDemo {
  const im = testImages()
  const art = {
    [hashes.stone]: im.stone,
    [hashes.pine]: im.pine,
    [hashes.bottle]: im.bottle,
    [hashes.jar]: im.jar,
    [hashes.box]: im.box,
  } as unknown as Art
  return { art, urls, hashes }
}

function setup(deps: DemoDeps = {}) {
  const saveBlob: Mock<DemoSaveBlob> = vi.fn<DemoSaveBlob>()
  if (deps.saveBlob) saveBlob.mockImplementation(deps.saveBlob)
  const readImage: Mock<DemoReadImage> = vi.fn<DemoReadImage>()
  if (deps.readImage) readImage.mockImplementation(deps.readImage)
  const utils = render(<LoftDemo ready={prepared()} deps={{ saveBlob, readImage }} />)
  const canvas = () => screen.getByRole('application') as HTMLCanvasElement
  const press = (name: string | RegExp) => screen.getByRole('button', { name })
  const statusText = () => document.querySelector('.loftStage .lfStatus')?.textContent ?? ''
  const feedback = () => document.querySelector('.demoToast')?.textContent ?? ''
  return { ...utils, saveBlob, readImage, canvas, press, statusText, feedback }
}

function ev(nx: number, ny: number) {
  return { clientX: nx * 1080, clientY: ny * 1080, pointerId: 1, button: 0, pointerType: 'mouse' }
}

function dragProduct(target: HTMLElement, from: [number, number], to: [number, number]) {
  fireEvent.pointerDown(target, ev(from[0], from[1]))
  fireEvent.pointerMove(target, ev(to[0], to[1]))
  fireEvent.pointerUp(target, ev(to[0], to[1]))
}

describe('离线摄影棚示例 · 外壳与基础', () => {
  it('标注演示临时状态，默认三款、六张初始构图均无误报', () => {
    const { statusText, canvas } = setup()
    expect(document.querySelector('.demoBadge')?.textContent).toContain('演示 · 临时状态不存档')
    expect(document.body.textContent).toContain('所有修改仅保存在当前页面的临时状态')
    // 左上角使用项目原有品牌图形与字标，不再使用自绘房子图标
    expect(document.querySelector('.demoMark')).toBeNull()
    expect(document.querySelector('.demoBrandMark')?.getAttribute('src')).toBe(brandUrls.mark)
    const wordmark = document.querySelector('.demoBrandWordmark')!
    expect(wordmark.textContent).toContain('映造')
    expect(wordmark.querySelector('img')?.getAttribute('src')).toBe(brandUrls.word)
    expect(screen.getByText('摆放范围')).toBeTruthy()
    expect(screen.queryByText('姿势作用范围')).toBeNull()
    // 三款名称与发给用户的练习包一致
    const productNames = Array.from(document.querySelectorAll('.demoProduct strong')).map((el) => el.textContent)
    expect(productNames).toEqual(['山雾香氛', '栖木面霜', '冬杉礼盒'])
    expect(document.querySelectorAll('.demoProduct').length).toBe(3)
    expect(canvas().width).toBe(1080)
    expect(statusText()).toContain('摆放检查通过')
    expect(statusText()).toContain('落点 81.5%')
    // 三款 × 两画幅逐一切换：初始保护区均无误报
    for (const name of [/山雾香氛/, /栖木面霜/, /冬杉礼盒/]) {
      fireEvent.click(screen.getByRole('button', { name }))
      for (const f of ['方图 1:1', '竖版 3:4']) {
        fireEvent.click(screen.getByRole('button', { name: f }))
        expect(statusText()).toContain('摆放检查通过')
        expect(statusText()).not.toContain('挡住')
        expect(statusText()).not.toContain('保护区没有落在商品上')
      }
      fireEvent.click(screen.getByRole('button', { name: '方图 1:1' }))
    }
  })

  it('三款切换、方图竖版切换同步到画布与检视面板', () => {
    const { canvas } = setup()
    fireEvent.click(screen.getByRole('button', { name: /栖木面霜/ }))
    expect(document.querySelector('.lfPanelTitle p')?.textContent).toContain('栖木面霜')
    expect(document.querySelector('.lfPanelTitle p')?.textContent).toContain('矮罐')
    fireEvent.click(screen.getByRole('button', { name: '竖版 3:4' }))
    expect(canvas().width).toBe(1080)
    expect(canvas().height).toBe(1440)
    expect(screen.getByRole('button', { name: '竖版 3:4' }).getAttribute('aria-pressed')).toBe('true')
    // 面板内自带的画幅按钮同样同步
    expect(screen.getByRole('button', { name: '竖版' }).getAttribute('aria-pressed')).toBe('true')
  })

  it('基础 reset 降权不压主按钮与 Stage 控件；顶部下载与弹窗确认按钮默认蓝底白字', () => {
    // 基础按钮/标题 reset 通过 :where 归零权重，不再有裸 .demoApp button 高权重规则覆盖组件与 Stage 控件
    expect(shellCss).toMatch(/:where\(\.demoApp button\)\s*\{[^}]*font:\s*inherit/)
    expect(shellCss).toContain(':where(.demoApp button):active:not(:disabled)')
    expect(shellCss).toContain(':where(.demoApp button):disabled')
    expect(shellCss).toContain(':where(.demoApp button):focus-visible')
    expect(shellCss).not.toMatch(/(^|\n)\s*\.demoApp button\s*\{/)
    expect(shellCss).not.toMatch(/(^|\n)\s*\.demoApp button:(active|disabled|focus-visible)/)
    expect(shellCss).not.toMatch(/(^|\n)\s*\.demoApp h1,/)
    expect(shellCss).toContain(':where(.demoApp) :where(h1, h2, h3, p, ol)')
    // 主按钮：蓝底白字，复合选择器压过 .demoBtn 基础样式并补充可读留白
    const primaryBlock = /\.demoBtn\.demoBtnPrimary\s*\{([^}]*)\}/.exec(shellCss)?.[1] ?? ''
    expect(primaryBlock).toContain('color: #fff')
    expect(primaryBlock).toContain('background: linear-gradient(180deg, #5b93e0, #4179cd)')
    expect(primaryBlock).toContain('border-color: #4d86d8')
    expect(primaryBlock).toContain('padding: 0 16px')
    expect(shellCss.indexOf('.demoBtn.demoBtnPrimary')).toBeGreaterThan(shellCss.indexOf('.demoBtn {'))
    expect(shellCss).toMatch(/\.demoBtn\s*\{[^}]*height:\s*34px/)
    expect(shellCss).toMatch(/\.demoBtn\s*\{[^}]*padding:\s*0 13px/)
    // 顶部「下载当前成片」与下载确认弹窗的「确认下载当前成片」都使用主按钮样式
    const { press } = setup()
    const top = press('下载当前成片')
    expect(top.classList.contains('demoBtn')).toBe(true)
    expect(top.classList.contains('demoBtnPrimary')).toBe(true)
    fireEvent.click(top)
    const confirm = screen.getByRole('button', { name: '确认下载当前成片' })
    expect(confirm.classList.contains('demoBtn')).toBe(true)
    expect(confirm.classList.contains('demoBtnPrimary')).toBe(true)
    // 弹窗确认按钮同样默认承载蓝色主按钮背景与白字
    const dialog = screen.getByRole('dialog', { name: '下载当前成片？' })
    expect(dialog.contains(confirm)).toBe(true)
  })
})

describe('离线摄影棚示例 · 单图覆盖与场景共享', () => {
  it('默认只改这张：拖动生成单张覆盖，可取消；切换画幅互不影响', () => {
    const { canvas, feedback } = setup()
    const cv = canvas()
    // 拖动当前高瓶（方图）：从 (0.468,0.55) 向右下拖动
    dragProduct(cv, [0.468, 0.55], [0.568, 0.6])
    expect(document.body.textContent).toContain('本张已使用单图覆盖：山雾香氛 · 方图 1:1')
    expect(screen.getAllByText('单张').length).toBe(1)
    const poseSlider = screen.getByLabelText('左右位置') as HTMLInputElement
    expect(Number(poseSlider.value)).toBeCloseTo(0.568, 3)
    // 切到竖版：该稿没有覆盖，沿用共享摆法
    fireEvent.click(screen.getByRole('button', { name: '竖版 3:4' }))
    expect(document.querySelector('.demoSharedTag')?.textContent).toContain('本张沿用共享摆法')
    expect(Number((screen.getByLabelText('左右位置') as HTMLInputElement).value)).toBeCloseTo(0.468, 3)
    // 切回方图：单张覆盖仍在
    fireEvent.click(screen.getByRole('button', { name: '方图 1:1' }))
    expect(document.body.textContent).toContain('本张已使用单图覆盖')
    fireEvent.click(screen.getByRole('button', { name: '取消本张覆盖' }))
    expect(document.querySelector('.demoSharedTag')?.textContent).toContain('本张沿用共享摆法')
    expect(Number((screen.getByLabelText('左右位置') as HTMLInputElement).value)).toBeCloseTo(0.468, 3)
    expect(feedback()).toContain('已取消')
  })

  it('同类共用：摆法写入共享布景，同外形商品一起变化；共享光影与摆放线也影响全部', () => {
    const { canvas, feedback } = setup()
    const cv = canvas()
    fireEvent.click(screen.getByRole('button', { name: '同类共用' }))
    // 拖动高瓶写入共享摆法（当前画幅方图）
    dragProduct(cv, [0.468, 0.55], [0.568, 0.55])
    expect(feedback()).toContain('写入共享布景')
    expect(document.querySelector('.demoSharedTag')?.textContent).toContain('本张沿用共享摆法')
    expect(document.body.textContent).not.toContain('本张已使用单图覆盖')
    // 把第三款礼盒改成高瓶：应沿用刚写入的共享摆法（x≈0.568）
    fireEvent.click(screen.getByRole('button', { name: /冬杉礼盒/ }))
    fireEvent.click(screen.getByRole('button', { name: '高瓶' }))
    expect(document.querySelector('.lfPanelTitle p')?.textContent).toContain('高瓶')
    expect(Number((screen.getByLabelText('左右位置') as HTMLInputElement).value)).toBeCloseTo(0.568, 3)
    // 共享布景光影修改：写入 scene，所有商品共用
    fireEvent.change(screen.getByLabelText('光源方向'), { target: { value: '0.66' } })
    expect(Number((screen.getByLabelText('光源方向') as HTMLInputElement).value)).toBeCloseTo(0.66, 2)
    // 切回高瓶原商品仍是共享摆法
    fireEvent.click(screen.getByRole('button', { name: /山雾香氛/ }))
    expect(Number((screen.getByLabelText('左右位置') as HTMLInputElement).value)).toBeCloseTo(0.568, 3)
  })

  it('单张覆盖优先于共享摆法：修改共享摆法不会覆盖已有单张覆盖', () => {
    const { canvas } = setup()
    const cv = canvas()
    // 先给当前高瓶方图做单张覆盖（右移）
    dragProduct(cv, [0.468, 0.55], [0.568, 0.55])
    expect(Number((screen.getByLabelText('左右位置') as HTMLInputElement).value)).toBeCloseTo(0.568, 3)
    // 再切到同类共用，把共享摆法拖到另一位置
    fireEvent.click(screen.getByRole('button', { name: '同类共用' }))
    dragProduct(cv, [0.568, 0.55], [0.4, 0.55])
    // 已有单张覆盖的这张仍保留 0.568
    expect(Number((screen.getByLabelText('左右位置') as HTMLInputElement).value)).toBeCloseTo(0.568, 3)
    expect(document.body.textContent).toContain('本张已使用单图覆盖')
    // 取消覆盖后回到刚改过的共享摆法
    fireEvent.click(screen.getByRole('button', { name: '取消本张覆盖' }))
    expect(Number((screen.getByLabelText('左右位置') as HTMLInputElement).value)).toBeCloseTo(0.4, 3)
  })

  it('还原示例：清空覆盖、共享布景与换图恢复初始状态', () => {
    const { canvas, feedback } = setup()
    const cv = canvas()
    dragProduct(cv, [0.468, 0.55], [0.568, 0.55])
    fireEvent.change(screen.getByLabelText('摆放线'), { target: { value: '0.65' } })
    fireEvent.click(screen.getByRole('button', { name: /冬杉礼盒/ }))
    fireEvent.click(screen.getByRole('button', { name: '竖版 3:4' }))
    fireEvent.click(screen.getByRole('button', { name: '还原示例' }))
    expect(feedback()).toContain('已还原初始示例')
    expect(document.querySelector('.lfPanelTitle p')?.textContent).toContain('山雾香氛')
    expect(screen.getByRole('button', { name: '方图 1:1' }).getAttribute('aria-pressed')).toBe('true')
    expect(document.querySelector('.demoSharedTag')?.textContent).toContain('本张沿用共享摆法')
    expect(Number((screen.getByLabelText('摆放线') as HTMLInputElement).value)).toBeCloseTo(0.815, 3)
    expect(Number((screen.getByLabelText('光源方向') as HTMLInputElement).value)).toBeCloseTo(-0.66, 2)
  })
})

describe('离线摄影棚示例 · 并排试样与下载当前成片', () => {
  it('并排试样展示 3 款 × 2 画幅共 6 张，点击可定位编辑', () => {
    setup()
    fireEvent.click(screen.getByRole('button', { name: '并排试样' }))
    const dialog = screen.getByRole('dialog', { name: '并排试样' })
    expect(dialog.textContent).toContain('3 款 × 2 画幅')
    expect(dialog.classList.contains('demoModalWide')).toBe(true)
    const cells = dialog.querySelectorAll('.demoProof')
    expect(cells.length).toBe(6)
    expect(dialog.querySelectorAll('.demoProof[data-format="sq"]').length).toBe(3)
    expect(dialog.querySelectorAll('.demoProof[data-format="pt"]').length).toBe(3)
    // 打开并排试样不再弹出重复操作提示 toast
    expect(document.querySelector('.demoToast')?.textContent).toBe('')
    const canvases = Array.from(dialog.querySelectorAll('canvas'))
    expect(canvases.length).toBe(6)
    expect(canvases.filter((c) => c.height === 360).length).toBe(3)
    expect(canvases.filter((c) => c.height === 480).length).toBe(3)
    expect(dialog.textContent).toContain('山雾香氛')
    expect(dialog.textContent).toContain('栖木面霜')
    expect(dialog.textContent).toContain('冬杉礼盒')
    expect(dialog.querySelectorAll('.demoProofOk').length).toBe(6)
    expect(dialog.querySelectorAll('.demoProofWarn').length).toBe(0)
    // 点击栖木面霜 · 竖版定位编辑
    fireEvent.click(screen.getByRole('button', { name: /栖木面霜 竖版 3:4/ }))
    expect(screen.queryByRole('dialog', { name: '并排试样' })).toBeNull()
    expect(document.querySelector('.lfPanelTitle p')?.textContent).toContain('栖木面霜')
    expect(screen.getByRole('button', { name: '竖版 3:4' }).getAttribute('aria-pressed')).toBe('true')
    // Esc 关闭弹窗
    fireEvent.click(screen.getByRole('button', { name: '并排试样' }))
    expect(screen.getByRole('dialog', { name: '并排试样' })).toBeTruthy()
    fireEvent.keyDown(window, { key: 'Escape' })
    expect(screen.queryByRole('dialog', { name: '并排试样' })).toBeNull()
  })

  it('并排试样样式按 vh 约束三列最大宽与行高、卡片保持 1:1 或 3:4 比例，小宽度可滚动', () => {
    // 视口高度决定列宽，使两行（方图 + 竖版）与商品名完整同屏；宽度公式对应 3 列 + 间距 + 内边距
    expect(shellCss).toContain('--proof-col: clamp(170px, calc((100dvh - 272px) * 3 / 7), 290px)')
    expect(shellCss).toContain('calc(var(--proof-col) * 3 + 2 * var(--proof-gap) + 36px)')
    expect(shellCss).toContain('max-height: calc(100dvh - 24px)')
    expect(shellCss).toMatch(/\.demoModalWide\s*\{[^}]*overflow-y:\s*auto/)
    expect(shellCss).toMatch(/\.demoProofCanvasWrap\s*\{[^}]*aspect-ratio:\s*1 \/ 1/)
    expect(shellCss).toMatch(/\.demoProof\[data-format='pt'\] \.demoProofCanvasWrap\s*\{[^}]*aspect-ratio:\s*3 \/ 4/)
    // 1280×800 与 1440×900 按下式核算：2.333×列宽 + 固定 234px 不超过弹窗可用高度
    for (const vh of [800, 900]) {
      const col = Math.max(170, Math.min(290, ((vh - 272) * 3) / 7))
      expect(col * (7 / 3) + 234).toBeLessThanOrEqual(vh - 24)
    }
  })

  it('确认后下载当前成片：取消不下载；确认时防重复，成功后反馈文件名', async () => {
    const { saveBlob, press, feedback } = setup()
    // 先给当前稿做一次单张覆盖，确认导出用的是当前状态
    dragProduct(screen.getByRole('application'), [0.468, 0.55], [0.568, 0.55])
    fireEvent.click(press('下载当前成片'))
    const dialog = screen.getByRole('dialog', { name: '下载当前成片？' })
    expect(dialog.textContent).toContain('山雾香氛 · 方图 1:1')
    expect(dialog.textContent).toContain('1080×1080')
    expect(dialog.textContent).toContain('含单张覆盖')
    fireEvent.click(screen.getByRole('button', { name: '先不下载' }))
    expect(screen.queryByRole('dialog', { name: '下载当前成片？' })).toBeNull()
    expect(saveBlob).not.toHaveBeenCalled()

    // 拦截 toBlob 模拟真实导出延迟，验证按钮锁定防重复
    const blobs: Blob[] = []
    let pending: ((blob: Blob | null) => void) | null = null
    const proto = HTMLCanvasElement.prototype as unknown as {
      toBlob?: (cb: (blob: Blob | null) => void, type?: string, quality?: number) => void
    }
    const original = proto.toBlob
    proto.toBlob = (cb) => {
      pending = cb
      blobs.push(new Blob(['jpeg-bytes'], { type: 'image/jpeg' }))
    }
    try {
      fireEvent.click(press('下载当前成片'))
      const confirm = screen.getByRole('button', { name: '确认下载当前成片' })
      fireEvent.click(confirm)
      await waitFor(() => expect(confirm.textContent).toContain('正在生成成片'))
      expect((confirm as HTMLButtonElement).disabled).toBe(true)
      // 生成中再次点击不会重复导出
      fireEvent.click(confirm)
      expect(saveBlob).not.toHaveBeenCalled()
      expect(pending).toBeTruthy()
      pending!(blobs[0])
      await waitFor(() => expect(saveBlob).toHaveBeenCalledTimes(1))
      expect(saveBlob.mock.calls[0][1]).toBe('映造演示-山雾香氛-方图.jpg')
      expect((saveBlob.mock.calls[0][0] as Blob).type).toBe('image/jpeg')
      await waitFor(() => expect(screen.queryByRole('dialog', { name: '下载当前成片？' })).toBeNull())
      expect(feedback()).toContain('已生成并开始下载当前成片：映造演示-山雾香氛-方图.jpg')
    } finally {
      proto.toBlob = original
      expect(press).toBeTruthy()
    }
  })

  it('导出失败给出中文提示且可重试', async () => {
    const { saveBlob } = setup()
    const proto = HTMLCanvasElement.prototype as unknown as {
      toBlob?: (cb: (blob: Blob | null) => void, type?: string, quality?: number) => void
    }
    const original = proto.toBlob
    proto.toBlob = (cb) => cb(null)
    try {
      fireEvent.click(screen.getByRole('button', { name: '下载当前成片' }))
      fireEvent.click(screen.getByRole('button', { name: '确认下载当前成片' }))
      await waitFor(() => expect(document.querySelector('.demoToast')?.textContent).toContain('成片生成失败，请重试'))
      expect(saveBlob).not.toHaveBeenCalled()
      // 失败后按钮恢复可再次确认
      await waitFor(() =>
        expect((screen.getByRole('button', { name: '确认下载当前成片' }) as HTMLButtonElement).disabled).toBe(false),
      )
    } finally {
      proto.toBlob = original
    }
  })

  it('最终下载画布以 willReadFrequently 创建；切换画幅后再次下载同样启用，互动预览画布保持默认参数', async () => {
    const { saveBlob } = setup()
    const proto = HTMLCanvasElement.prototype as unknown as {
      toBlob?: (this: HTMLCanvasElement, cb: (blob: Blob | null) => void, type?: string, quality?: number) => void
    }
    const original = proto.toBlob
    const captured: HTMLCanvasElement[] = []
    let pending: ((blob: Blob | null) => void) | null = null
    const captureCanvas = (canvas: HTMLCanvasElement) => {
      captured.push(canvas)
    }
    proto.toBlob = function (cb) {
      captureCanvas(this)
      pending = cb
    }
    try {
      // 先渲染并排试样，记下互动预览画布
      fireEvent.click(screen.getByRole('button', { name: '并排试样' }))
      const dialog = screen.getByRole('dialog', { name: '并排试样' })
      const proofCanvases = Array.from(dialog.querySelectorAll('canvas')) as HTMLCanvasElement[]
      expect(proofCanvases.length).toBe(6)
      fireEvent.keyDown(window, { key: 'Escape' })
      expect(screen.queryByRole('dialog', { name: '并排试样' })).toBeNull()

      // 方图下载一次
      fireEvent.click(screen.getByRole('button', { name: '下载当前成片' }))
      fireEvent.click(screen.getByRole('button', { name: '确认下载当前成片' }))
      await waitFor(() => expect(pending).toBeTruthy())
      pending!(new Blob(['first'], { type: 'image/jpeg' }))
      await waitFor(() => expect(saveBlob).toHaveBeenCalledTimes(1))
      await waitFor(() => expect(screen.queryByRole('dialog', { name: '下载当前成片？' })).toBeNull())

      // 切换到竖版再切回方图，同配方第二次下载
      fireEvent.click(screen.getByRole('button', { name: '竖版 3:4' }))
      fireEvent.click(screen.getByRole('button', { name: '方图 1:1' }))
      pending = null
      fireEvent.click(screen.getByRole('button', { name: '下载当前成片' }))
      fireEvent.click(screen.getByRole('button', { name: '确认下载当前成片' }))
      await waitFor(() => expect(pending).toBeTruthy())
      pending!(new Blob(['second'], { type: 'image/jpeg' }))
      await waitFor(() => expect(saveBlob).toHaveBeenCalledTimes(2))
      expect(captured.length).toBe(2)

      const spy = stub.mock as unknown as { contexts: HTMLCanvasElement[]; calls: unknown[][] }
      for (const canvas of captured) {
        const idx = spy.contexts.lastIndexOf(canvas)
        expect(idx).toBeGreaterThan(-1)
        // 每次最终确认下载都以 willReadFrequently: true 请求 2D 上下文
        expect(spy.calls[idx]).toEqual(['2d', { willReadFrequently: true }])
        expect(
          spy.calls.every((call, i) => spy.contexts[i] !== canvas || call.length === 2),
        ).toBe(true)
      }
      // 互动预览：Stage 主画布与并排试样画布仍使用默认 getContext('2d')，不启用该参数
      const stageCanvas = screen.getByRole('application') as HTMLCanvasElement
      const stageIdx = spy.contexts.indexOf(stageCanvas)
      expect(stageIdx).toBeGreaterThan(-1)
      expect(
        spy.calls.every((call, i) => spy.contexts[i] !== stageCanvas || call.length === 1),
      ).toBe(true)
      expect(spy.calls[stageIdx]).toEqual(['2d'])
      for (const canvas of proofCanvases) {
        const idx = spy.contexts.indexOf(canvas)
        expect(idx).toBeGreaterThan(-1)
        expect(
          spy.calls.every((call, i) => spy.contexts[i] !== canvas || call.length === 1),
        ).toBe(true)
        expect(spy.calls[idx]).toEqual(['2d'])
      }
      await waitFor(() => expect(screen.queryByRole('dialog', { name: '下载当前成片？' })).toBeNull())
    } finally {
      proto.toBlob = original
    }
  })
})

describe('离线摄影棚示例 · 单张阴影独立保存、试样与下载', () => {
  const shadeRange = () => screen.getByLabelText('这张的阴影') as HTMLInputElement
  const followDisabled = () => (screen.getByRole('button', { name: '跟随场景' }) as HTMLButtonElement).disabled
  const openSamples = () => {
    fireEvent.click(screen.getByRole('button', { name: '并排试样' }))
    return screen.getByRole('dialog', { name: '并排试样' })
  }
  const proofGradients = (dialog: HTMLElement) =>
    Array.from(dialog.querySelectorAll('canvas')).map(
      (c) => (c.getContext('2d') as unknown as FakeCtx).__gradients.length,
    )

  it('按商品与画幅独立保存：共享范围下只改本张、实时预览松手提交一次、并排试样携带', () => {
    const { feedback } = setup()
    expect(shadeRange().value).toBe('0.89')
    expect(shadeRange().getAttribute('aria-valuetext')).toBe('89% · 跟随场景')
    expect(followDisabled()).toBe(true)
    // 即使选中「同类共用」，单张阴影控件仍明确只改本张，共享光影滑杆保持不变
    fireEvent.click(screen.getByRole('button', { name: '同类共用' }))
    expect(document.querySelector('.lfSingleShade')?.textContent).toContain('只改本张')
    expect(document.querySelector('.lfSingleShade')?.textContent).toContain('原共享光影与松枝保持不变')
    // 拖动预览、松手只提交一次
    fireEvent.pointerDown(shadeRange())
    fireEvent.change(shadeRange(), { target: { value: '0.4' } })
    expect(shadeRange().getAttribute('aria-valuetext')).toBe('40% · 单张')
    expect(feedback()).toBe('')
    expect(followDisabled()).toBe(false)
    fireEvent.pointerUp(shadeRange())
    expect(feedback()).toContain('已单独设置「山雾香氛 · 方图 1:1」阴影 40%')
    expect(feedback()).toContain('只改本张')
    expect(Number((screen.getByLabelText('阴影强度') as HTMLInputElement).value)).toBeCloseTo(0.89, 3)
    // 栖木面霜方图 20%、竖版 0%，与山雾香氛互不影响
    fireEvent.click(screen.getByRole('button', { name: /栖木面霜/ }))
    expect(shadeRange().getAttribute('aria-valuetext')).toBe('89% · 跟随场景')
    fireEvent.change(shadeRange(), { target: { value: '0.2' } })
    expect(shadeRange().getAttribute('aria-valuetext')).toBe('20% · 单张')
    fireEvent.click(screen.getByRole('button', { name: '竖版 3:4' }))
    expect(shadeRange().getAttribute('aria-valuetext')).toBe('89% · 跟随场景')
    fireEvent.change(shadeRange(), { target: { value: '0' } })
    expect(shadeRange().getAttribute('aria-valuetext')).toBe('0% · 单张')
    fireEvent.click(screen.getByRole('button', { name: '方图 1:1' }))
    expect(shadeRange().getAttribute('aria-valuetext')).toBe('20% · 单张')
    fireEvent.click(screen.getByRole('button', { name: /山雾香氛/ }))
    expect(shadeRange().getAttribute('aria-valuetext')).toBe('40% · 单张')
    fireEvent.click(screen.getByRole('button', { name: '竖版 3:4' }))
    expect(shadeRange().getAttribute('aria-valuetext')).toBe('89% · 跟随场景')
    // 并排试样：3 张独立阴影稿件被标注；画布顺序为方图三款 + 竖版三款
    const dialog = openSamples()
    expect(dialog.querySelectorAll('.demoProof[aria-label*="独立阴影"]').length).toBe(3)
    expect(dialog.textContent).toContain('独立阴影')
    // 栖木面霜竖版单张阴影为 0 → 成片不画商品投影/接触阴影（0 层径向渐变）
    expect(proofGradients(dialog)).toEqual([8, 8, 8, 8, 0, 8])
    fireEvent.keyDown(window, { key: 'Escape' })
    // 跟随场景恢复：清除该槽单张阴影，回到共享光影
    fireEvent.click(screen.getByRole('button', { name: /栖木面霜/ }))
    fireEvent.click(screen.getByRole('button', { name: '方图 1:1' }))
    expect(shadeRange().getAttribute('aria-valuetext')).toBe('20% · 单张')
    fireEvent.click(screen.getByRole('button', { name: '跟随场景' }))
    expect(shadeRange().getAttribute('aria-valuetext')).toBe('89% · 跟随场景')
    expect(followDisabled()).toBe(true)
    expect(feedback()).toContain('已恢复跟随场景光影')
  })

  it('下载当前成片携带单张阴影（含 0 关闭），还原示例清空全部单张阴影并恢复跟随', async () => {
    const { saveBlob, feedback } = setup()
    // 山雾香氛方图 40%，栖木面霜竖版 0（关闭阴影）
    fireEvent.change(shadeRange(), { target: { value: '0.4' } })
    fireEvent.click(screen.getByRole('button', { name: /栖木面霜/ }))
    fireEvent.click(screen.getByRole('button', { name: '竖版 3:4' }))
    fireEvent.change(shadeRange(), { target: { value: '0' } })
    fireEvent.click(screen.getByRole('button', { name: /山雾香氛/ }))
    fireEvent.click(screen.getByRole('button', { name: '方图 1:1' }))

    const proto = HTMLCanvasElement.prototype as unknown as {
      toBlob?: (this: HTMLCanvasElement, cb: (blob: Blob | null) => void, type?: string, quality?: number) => void
    }
    const original = proto.toBlob
    let captured: HTMLCanvasElement | null = null
    let pending: ((blob: Blob | null) => void) | null = null
    const captureCanvas = (canvas: HTMLCanvasElement) => {
      captured = canvas
    }
    proto.toBlob = function (cb) {
      captureCanvas(this)
      pending = cb
    }
    try {
      // 40% 单张阴影
      fireEvent.click(screen.getByRole('button', { name: '下载当前成片' }))
      let dialog = screen.getByRole('dialog', { name: '下载当前成片？' })
      expect(dialog.textContent).toContain('独立阴影 40%')
      fireEvent.click(screen.getByRole('button', { name: '确认下载当前成片' }))
      await waitFor(() => expect(pending).toBeTruthy())
      pending!(new Blob(['jpeg'], { type: 'image/jpeg' }))
      await waitFor(() => expect(saveBlob).toHaveBeenCalledTimes(1))
      expect(saveBlob.mock.calls[0][1]).toBe('映造演示-山雾香氛-方图.jpg')
      const ctx = captured!.getContext('2d') as unknown as FakeCtx
      expect(ctx.__gradients.length).toBe(8)
      const alpha = Number(ctx.__gradients[0].stops[0].color.split(',')[3].replace(')', ''))
      expect(alpha).toBeCloseTo(0.2 * 0.4 * (0.45 + 0.55 * 0.66), 3)
      await waitFor(() => expect(screen.queryByRole('dialog', { name: '下载当前成片？' })).toBeNull())

      // 0% 单张阴影：下载成片不绘制商品投影与接触阴影
      fireEvent.click(screen.getByRole('button', { name: /栖木面霜/ }))
      fireEvent.click(screen.getByRole('button', { name: '竖版 3:4' }))
      captured = null
      pending = null
      fireEvent.click(screen.getByRole('button', { name: '下载当前成片' }))
      dialog = screen.getByRole('dialog', { name: '下载当前成片？' })
      expect(dialog.textContent).toContain('独立阴影 0%')
      fireEvent.click(screen.getByRole('button', { name: '确认下载当前成片' }))
      await waitFor(() => expect(pending).toBeTruthy())
      pending!(new Blob(['jpeg'], { type: 'image/jpeg' }))
      await waitFor(() => expect(saveBlob).toHaveBeenCalledTimes(2))
      const zeroCtx = captured!.getContext('2d') as unknown as FakeCtx
      expect(zeroCtx.__gradients.length).toBe(0)
      await waitFor(() => expect(screen.queryByRole('dialog', { name: '下载当前成片？' })).toBeNull())
    } finally {
      proto.toBlob = original
    }

    // 还原示例：清空全部单张阴影与单张覆盖，并排试样全部恢复共享光影
    fireEvent.click(screen.getByRole('button', { name: '还原示例' }))
    expect(feedback()).toContain('已还原初始示例')
    expect(shadeRange().getAttribute('aria-valuetext')).toBe('89% · 跟随场景')
    expect(followDisabled()).toBe(true)
    const dialog = openSamples()
    expect(proofGradients(dialog)).toEqual([8, 8, 8, 8, 8, 8])
    expect(dialog.querySelectorAll('.demoProof[aria-label*="独立阴影"]').length).toBe(0)
  })
})

describe('离线摄影棚示例 · 真实本地换图与上传', () => {
  it('更换当前商品图：读取本地文件、更新素材并按新图有效像素重新落地，清空保护区', async () => {
    const newImg = fakeImage('local-new', 120, 140, (u, v) => (u >= 0.2 && u <= 0.8 && v >= 0.1 && v <= 0.9 ? 255 : 0))
    const readImage = vi.fn(async () => ({ url: 'data:image/png;base64,bG9jYWw=', image: newImg }))
    const { feedback, statusText } = setup({ readImage })
    const input = document.querySelector('input[aria-label="选择本地商品图片"]') as HTMLInputElement
    const file = new File(['x'], 'local.png', { type: 'image/png' })
    fireEvent.change(input, { target: { files: [file] } })
    await waitFor(() => expect(readImage).toHaveBeenCalledTimes(1))
    await waitFor(() => expect(feedback()).toContain('已把「山雾香氛」换成这张本地图片'))
    expect(feedback()).toContain('保护区已清空')
    // 商品图已替换为本地图，仍能按有效像素正常落地、不再有保护区提醒
    expect(statusText()).toContain('摆放检查通过')
    expect(screen.getByText('尚未框选保护区')).toBeTruthy()
    expect((document.querySelector('.demoProduct img') as HTMLImageElement).src).toBe('data:image/png;base64,bG9jYWw=')
  })

  it('错误格式或不支持的图片给出中文反馈，不改变现有素材', async () => {
    const readImage = vi.fn(async () => {
      throw new Error('decode failed')
    })
    const { feedback } = setup({ readImage })
    const input = document.querySelector('input[aria-label="选择本地商品图片"]') as HTMLInputElement
    fireEvent.change(input, { target: { files: [new File(['x'], 'note.txt', { type: 'text/plain' })] } })
    await waitFor(() => expect(feedback()).toContain('请选择 PNG、JPG 或 WebP 图片'))
    expect(readImage).not.toHaveBeenCalled()
    fireEvent.change(input, { target: { files: [new File(['x'], 'bad.png', { type: 'image/png' })] } })
    await waitFor(() => expect(feedback()).toContain('无法读取这张图片'))
    expect(readImage).toHaveBeenCalledTimes(1)
    // 原商品素材未改变
    expect(document.querySelector('.lfPanelTitle p')?.textContent).toContain('山雾香氛')
  })

  it('更换背景与前景素材走真实本地文件，前景回到右下角默认构图', async () => {
    const bgImg = fakeImage('local-bg', 120, 120, () => 255)
    const ovImg = fakeImage('local-ov', 100, 100, (u, v) => (u >= 0.1 && u <= 0.9 && v >= 0.1 && v <= 0.9 ? 255 : 0))
    const readImage = vi
      .fn<DemoReadImage>()
      .mockResolvedValueOnce({ url: 'data:image/png;base64,YmFja2dyb3VuZA==', image: bgImg })
      .mockResolvedValueOnce({ url: 'data:image/png;base64,b3ZlcmxheQ==', image: ovImg })
    const { feedback, statusText } = setup({ readImage })
    const bgInput = document.querySelector('input[aria-label="选择本地背景照片"]') as HTMLInputElement
    const overlayInput = document.querySelector('input[aria-label="选择本地前景素材"]') as HTMLInputElement
    // 画布内的上传按钮会打开对应的本地文件选择
    const bgClick = vi.spyOn(bgInput, 'click')
    const overlayClick = vi.spyOn(overlayInput, 'click')
    fireEvent.change(screen.getByLabelText('前景水平'), { target: { value: '0.2' } })
    fireEvent.change(screen.getByLabelText('前景高度'), { target: { value: '0.2' } })
    fireEvent.click(screen.getByRole('button', { name: '更换背景照片' }))
    expect(bgClick).toHaveBeenCalledTimes(1)
    fireEvent.change(bgInput, { target: { files: [new File(['bg'], 'bg.png', { type: 'image/png' })] } })
    await waitFor(() => expect(feedback()).toContain('已更换共享背景照片'))
    expect(statusText()).toContain('摆放检查通过')
    fireEvent.click(screen.getByRole('button', { name: '更换前景素材' }))
    expect(overlayClick).toHaveBeenCalledTimes(1)
    fireEvent.change(overlayInput, { target: { files: [new File(['ov'], 'pine.png', { type: 'image/png' })] } })
    await waitFor(() => expect(feedback()).toContain('已更换共享前景素材'))
    // 新前景回到默认右下角构图
    expect(Number((screen.getByLabelText('前景水平') as HTMLInputElement).value)).toBeCloseTo(0.542, 3)
    expect(Number((screen.getByLabelText('前景高度') as HTMLInputElement).value)).toBeCloseTo(0.44, 3)
  })
})

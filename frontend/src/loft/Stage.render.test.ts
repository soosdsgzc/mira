// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  backgroundRect,
  diagnose,
  drawBase,
  drawFront,
  drawShade,
  layout,
  measureContent,
  overlayRect,
  paint,
  placement,
  type Layout,
} from './render'
import { makeScene, type Pose, type Product, type Rect, type Scene, type Stroke } from './model'
import type { Art } from '../event/api'
import {
  H,
  approx,
  createFakeCtx,
  drawCalls,
  fakeImage,
  installCanvasStub,
  mainCtx,
  rectAlpha,
  testArt,
  testImages,
  testProduct,
  testScene,
  type Call,
  type FakeCtx,
} from './Stage.testKit'

let stub: ReturnType<typeof installCanvasStub>
beforeEach(() => {
  stub = installCanvasStub()
})
afterEach(() => {
  stub.mockRestore()
  vi.restoreAllMocks()
})

const W = 1080
const Hh = 1080

function protectForCanvas(lay: Layout, x0: number, y0: number, x1: number, y1: number): Rect {
  const u0 = (x0 - lay.image.x) / lay.image.w
  const v0 = (y0 - lay.image.y) / lay.image.h
  const u1 = (x1 - lay.image.x) / lay.image.w
  const v1 = (y1 - lay.image.y) / lay.image.h
  return { x: u0, y: v0, w: u1 - u0, h: v1 - v0 }
}

describe('定位 · 按实际内容像素落地', () => {
  it('placement 优先使用单张覆盖，否则用对应外形的公共摆法，并夹在合法范围', () => {
    const scene = testScene(null)
    const p = testProduct('tall')
    expect(placement(scene, p, 'sq')).toEqual({ x: 0.468, y: 0, s: 0.925 })
    expect(placement(scene, p, 'pt')).toEqual({ x: 0.468, y: 0, s: 0.94 })
    expect(placement(scene, p, 'sq', { x: 0.6, y: 0.1, s: 0.5 })).toEqual({ x: 0.6, y: 0.1, s: 0.5 })
    expect(placement(scene, p, 'sq', { x: 3, y: -9, s: 0.01 })).toEqual({ x: 1, y: -0.6, s: 0.15 })
    const jar = testProduct('jar')
    expect(placement(scene, jar, 'pt', { x: 0.3, y: 0, s: 0.4 })).toEqual({ x: 0.3, y: 0, s: 0.4 })
  })

  it('透明外框不参与落地：内容底边严格落在摆放线上，不同底部留白都不漂浮', () => {
    const lay = layout(testScene(null), testProduct('tall'), 'sq', testArt())
    // 高瓶按高度定大小：s * (floor - head)
    expect(approx(lay.box.h, 0.925 * (0.815 - 0.16), 1e-9)).toBe(true)
    expect(approx(lay.box.y + lay.box.h, 0.815, 1e-9)).toBe(true)
    // 图片透明外框比实际内容更宽更高
    expect(lay.image.x).toBeLessThan(lay.box.x)
    expect(lay.image.x + lay.image.w).toBeGreaterThan(lay.box.x + lay.box.w)
    expect(lay.image.y).toBeLessThan(lay.box.y)
    expect(lay.image.y + lay.image.h).toBeGreaterThan(lay.box.y + lay.box.h)
    // 图片框与内容框的映射：内容顶/底对齐
    const bounds = measureContent(testImages().bottle)
    expect(approx(lay.image.y + bounds.y * lay.image.h, lay.box.y, 1e-9)).toBe(true)
    expect(approx(lay.image.y + (bounds.y + bounds.h) * lay.image.h, lay.box.y + lay.box.h, 1e-9)).toBe(true)

    // 同一张图裁掉下部透明留白（内容底在 0.80）后，商品底边仍严格在摆放线 81.5%，不会上浮
    const shortPad = fakeImage('bottle-short', 100, 150, rectAlpha(0.146, 0.013, 0.843, 0.8))
    const art: Art = { [H.bottle]: shortPad } as unknown as Art
    const l2 = layout(testScene(null), testProduct('tall'), 'sq', art)
    expect(approx(l2.box.y + l2.box.h, 0.815, 1e-9)).toBe(true)
    expect(approx(l2.box.h, lay.box.h, 1e-9)).toBe(true)
    // 图片底部透明留白变多，整图绘制框更向下延伸，但内容底边位置一致
    expect(l2.image.y + l2.image.h).toBeGreaterThan(lay.image.y + lay.image.h)
    // 若错误地按整图外框落地，底部会偏离摆放线
    expect(approx(l2.image.y + l2.image.h, 0.815, 1e-6)).toBe(false)
  })

  it('三种外形分别按高度、宽度、完整外框等比缩放', () => {
    const scene = testScene(null)
    const art = testArt()
    const f = scene.frames.sq
    const availH = (f.floor - f.head) * Hh
    const availW = (f.right - f.left) * W

    const tallLay = layout(scene, testProduct('tall'), 'sq', art)
    expect(approx(tallLay.box.h * Hh, 0.925 * availH, 1e-6)).toBe(true)

    const jarLay = layout(scene, testProduct('jar'), 'sq', art)
    expect(approx(jarLay.box.w * W, 0.675 * availW, 1e-6)).toBe(true)
    const jarBounds = measureContent(testImages().jar)
    expect(approx((jarLay.box.w * W) / (jarLay.box.h * Hh), (jarBounds.w * 160) / (jarBounds.h * 100), 1e-6)).toBe(true)

    const boxLay = layout(scene, testProduct('box'), 'sq', art)
    const boxBounds = measureContent(testImages().box)
    const aspect = (boxBounds.w * 120) / (boxBounds.h * 120)
    expect(approx((boxLay.box.w * W) / (boxLay.box.h * Hh), aspect, 1e-6)).toBe(true)
    expect(boxLay.box.w * W).toBeLessThanOrEqual(0.747 * availW + 1e-6)
    expect(boxLay.box.h * Hh).toBeLessThanOrEqual(0.747 * availH + 1e-6)
    // 盒装受高度限制时高度用满 s 倍可用高度
    expect(approx(boxLay.box.h * Hh, 0.747 * availH, 1e-3)).toBe(true)

    // 所有外形的默认摆法都能通过检查
    for (const shape of ['tall', 'jar', 'box'] as const) {
      expect(diagnose(testScene(H.pine), testProduct(shape), 'sq', art).issues).toEqual([])
      expect(diagnose(testScene(H.pine), testProduct(shape), 'pt', art).issues).toEqual([])
    }
  })

  it('默认试用构图：落点 80%~82%，商品不进入标题留白，松枝只在右下角探入', () => {
    const scene = testScene(H.pine)
    const art = testArt()
    const lay = layout(scene, testProduct('tall'), 'sq', art)
    const landing = lay.box.y + lay.box.h
    expect(landing).toBeGreaterThanOrEqual(0.8)
    expect(landing).toBeLessThanOrEqual(0.82)
    expect(lay.box.y).toBeGreaterThan(scene.frames.sq.head)
    // 松枝实际内容位于画面右下角，可有意超出画幅，但只占可见画面较小范围，不遮住主体上部与标签
    const pine = testImages().pine
    const r = overlayRect(scene, 'sq', 150, 100)
    expect(approx(r.x, 0.542, 1e-9)).toBe(true)
    expect(approx(r.y, 0.67, 1e-9)).toBe(true)
    expect(r.x + r.w).toBeGreaterThanOrEqual(1)
    expect(r.y + r.h).toBeGreaterThan(1)
    const contentLeft = r.x + 0.026 * r.w
    const contentTop = r.y + 0.135 * r.h
    const contentRight = r.x + 0.978 * r.w
    const contentBottom = r.y + 0.925 * r.h
    expect(contentLeft).toBeGreaterThan(0.55)
    expect(contentTop).toBeGreaterThan(0.68)
    expect(contentRight).toBeGreaterThan(1)
    // 画幅内可见的松枝范围
    const visLeft = Math.max(0, contentLeft)
    const visTop = Math.max(0, contentTop)
    const visRight = Math.min(1, contentRight)
    const visBottom = Math.min(1, contentBottom)
    expect((visRight - visLeft) * (visBottom - visTop)).toBeLessThan(0.2)
    // 松枝覆盖到的画布区域落在商品右下局部，而不是整件商品
    const overlapX = Math.max(0, Math.min(lay.box.x + lay.box.w, visRight) - Math.max(lay.box.x, visLeft))
    const overlapY = Math.max(0, Math.min(lay.box.y + lay.box.h, visBottom) - Math.max(lay.box.y, visTop))
    expect(overlapX * overlapY).toBeGreaterThan(0)
    expect(overlapX).toBeLessThan(lay.box.w * 0.25)
    expect(overlapY).toBeLessThan(lay.box.h * 0.2)
    expect(overlapX < lay.box.w && overlapY < lay.box.h).toBe(true)
    // 竖版画幅下松枝仍然从右下角进入画幅、位于下半部
    const rp = overlayRect(scene, 'pt', 150, 100)
    expect(approx(rp.x, 0.542, 1e-9)).toBe(true)
    expect(approx(rp.y, 0.725, 1e-9)).toBe(true)
    expect(rp.x + rp.w).toBeGreaterThan(1)
    expect(rp.y + 0.135 * rp.h).toBeGreaterThan(0.7)
    expect(pine.label).toBe('pine')
  })

  it('前景素材在 overlayBox 中居中 contain，可超出画布边界', () => {
    const scene = testScene(H.pine)
    const r0 = overlayRect(scene, 'sq', 150, 100)
    expect(approx(r0.x, 0.542, 1e-9)).toBe(true)
    expect(approx(r0.y, 0.67, 1e-9)).toBe(true)
    expect(approx(r0.w, 0.66, 1e-9)).toBe(true)
    expect(approx(r0.h, 0.44, 1e-9)).toBe(true)
    const rp = overlayRect(scene, 'pt', 150, 100)
    expect(approx(rp.x, 0.542)).toBe(true)
    expect(approx(rp.y, 0.725, 1e-9)).toBe(true)
    expect(approx(rp.w, 0.66)).toBe(true)
    expect(approx(rp.h, 0.33, 1e-9)).toBe(true)

    // 全画幅方框里的 3:2 素材：按高度居中，上下留空
    const full = { ...scene, overlayBox: { x: 0, y: 0, w: 1, h: 1 } }
    const r1 = overlayRect(full, 'sq', 150, 100)
    expect(approx(r1.x, 0)).toBe(true)
    expect(approx(r1.w, 1)).toBe(true)
    expect(approx(r1.y, 1 / 6, 1e-9)).toBe(true)
    expect(approx(r1.h, 2 / 3, 1e-9)).toBe(true)
    // 更宽的素材按宽度居中，左右留空
    const r2 = overlayRect(full, 'sq', 200, 100)
    expect(approx(r2.x, 0)).toBe(true)
    expect(approx(r2.w, 1)).toBe(true)
    expect(approx(r2.y, 0.25, 1e-9)).toBe(true)
    expect(approx(r2.h, 0.5, 1e-9)).toBe(true)

    // 允许定位到画布外
    const off = { ...scene, overlayBox: { x: 0.8, y: 0.8, w: 0.6, h: 0.4 } }
    const r3 = overlayRect(off, 'sq', 150, 100)
    expect(r3.x).toBeGreaterThanOrEqual(0.8)
    expect(r3.x + r3.w).toBeGreaterThan(1)
    expect(() => overlayRect({ ...scene, overlayBox: { x: -1, y: -1, w: 2, h: 2 } }, 'sq', 150, 100)).not.toThrow()
  })
})

describe('绘制 · 背景、前景、光影与成片', () => {
  it('drawBase 以 cover 居中铺满画布；缺少背景时给出暖灰底', () => {
    const ctxSq = mainCtx(1080, 1080)
    drawBase(ctxSq, testScene(H.pine), testArt())
    const first = drawCalls(ctxSq)[0]
    expect((first[1] as { label: string }).label).toBe('stone')
    expect(first.slice(2)).toEqual([0, 0, 1, 1])
    expect(ctxSq.__calls.some((c) => c[0] === 'setTransform' && c[1] === 1080 && c[4] === 1080)).toBe(true)

    const ctxPt = mainCtx(1080, 1440)
    drawBase(ctxPt, testScene(H.pine), testArt())
    const cover = drawCalls(ctxPt)[0].slice(2) as number[]
    expect(approx(cover[0], -1 / 6, 1e-9)).toBe(true)
    expect(approx(cover[1], 0, 1e-9)).toBe(true)
    expect(approx(cover[2], 4 / 3, 1e-9)).toBe(true)
    expect(approx(cover[3], 1, 1e-9)).toBe(true)

    const empty = mainCtx(1080, 1080)
    drawBase(empty, testScene(H.pine), {} as Art)
    expect(drawCalls(empty).length).toBe(0)
    expect(empty.__calls.some((c) => c[0] === 'fillRect' && c[5] === '#ece7dd')).toBe(true)
  })

  it('背景 cover 映射：竖版方图背景左右裁剪，原始背景笔画坐标按裁剪换算', () => {
    const bg = backgroundRect(testScene(null), 'pt', testArt())
    expect(approx(bg.rect.x, -1 / 6, 1e-9)).toBe(true)
    expect(approx(bg.rect.w, 4 / 3, 1e-9)).toBe(true)
    expect(bg.iw).toBe(120)
    expect(bg.ih).toBe(120)
    // 原始背景 x=0.125 对应裁剪后画布左边缘
    expect(approx(bg.rect.x + 0.125 * bg.rect.w, 0, 1e-9)).toBe(true)
    // 原始背景 x=0.875 对应裁剪后画布右边缘
    expect(approx(bg.rect.x + 0.875 * bg.rect.w, 1, 1e-9)).toBe(true)
  })

  it('drawFront 先合成保留/擦除笔刷图层，再绘制居中 contain 的前景素材', () => {
    const scene = testScene(H.pine)
    scene.strokes = [
      { tool: 'keep', radius: 0.05, dots: [{ x: 0.4, y: 0.5 }, { x: 0.5, y: 0.5 }] },
      { tool: 'erase', radius: 0.03, dots: [{ x: 0.45, y: 0.5 }] },
    ]
    const ctx = mainCtx(1080, 1080)
    drawFront(ctx, scene, testArt())
    const calls = drawCalls(ctx)
    // 第一张是合成后的前景笔刷图层，第二张是松枝素材
    expect(calls.length).toBe(2)
    expect((calls[0][1] as { label?: string }).label).toBeUndefined()
    expect(calls[0].slice(2)).toEqual([0, 0, 1080, 1080])
    expect((calls[1][1] as { label: string }).label).toBe('pine')
    // 前景按画布像素绘制（585.36, 723.6, 712.8, 475.2 = 默认 overlayBox × 1080）
    const oa = calls[1].slice(2) as number[]
    expect(approx(oa[0], 0.542 * 1080, 1e-6)).toBe(true)
    expect(approx(oa[1], 0.67 * 1080, 1e-6)).toBe(true)
    expect(approx(oa[2], 0.66 * 1080, 1e-6)).toBe(true)
    expect(approx(oa[3], 0.44 * 1080, 1e-6)).toBe(true)
    // 前景素材带轻微柔和落影；笔刷图层不带落影
    const pineShadow = ctx.__shadowLog.find((s) => (s.img as { label?: string }).label === 'pine')!
    expect(String(pineShadow.color)).toMatch(/^rgba\(56,39,24,0\.\d+\)$/)
    expect(Number(pineShadow.offsetY)).toBeGreaterThan(0)
    expect(Number(pineShadow.offsetY)).toBeLessThan(10)
    expect(Number(pineShadow.blur)).toBeGreaterThan(0)
    expect(Number(pineShadow.blur)).toBeLessThan(20)
    expect(ctx.__shadowLog[0].color).toBe('rgba(0, 0, 0, 0)')
    // 合成图层在量测画布上记录了保留（source-over）与擦除（destination-out）
    const layerCanvas = calls[0][1] as HTMLCanvasElement
    const layerCtx = layerCanvas.getContext('2d') as unknown as FakeCtx
    expect(layerCtx.__calls.some((c) => c[0] === 'arc')).toBe(true)
    expect(layerCtx.__calls.some((c) => c[0] === 'fill')).toBe(true)
  })

  it('独立透明前景的落影：极轻、向下几像素、随光源左右偏移，保留透明通道不成黑边', () => {
    const mk = (light: number, shade = 0.89): Scene => ({ ...testScene(H.pine), light, shade })
    const shadowOf = (ctx: FakeCtx) => ctx.__shadowLog.find((s) => (s.img as { label?: string }).label === 'pine')!
    const left = mainCtx(1080, 1080)
    drawFront(left, mk(-0.66), testArt())
    const right = mainCtx(1080, 1080)
    drawFront(right, mk(0.66), testArt())
    const sl = shadowOf(left)
    const sr = shadowOf(right)
    // 光从左来 → 落影略向右；光从右来 → 略向左
    expect(Number(sl.offsetX)).toBeGreaterThan(0)
    expect(Number(sr.offsetX)).toBeLessThan(0)
    expect(approx(Number(sl.offsetX), -Number(sr.offsetX), 1e-9)).toBe(true)
    expect(approx(Number(sl.offsetX), 0.66 * 4, 1e-6)).toBe(true)
    // 向下偏移只有几像素、柔和模糊且半透明，颜色为暖灰褐而非纯黑
    expect(approx(Number(sl.offsetY), 5, 1e-6)).toBe(true)
    expect(approx(Number(sl.blur), 9, 1e-6)).toBe(true)
    const alpha = Number(String(sl.color).split(',')[3].replace(')', ''))
    expect(alpha).toBeGreaterThan(0.15)
    expect(alpha).toBeLessThan(0.36)
    expect(String(sl.color)).not.toContain('0,0,0')
    // 阴影强度降低时落影更淡；强度为 0 仍保留极轻的接触感
    const weak = mainCtx(1080, 1080)
    drawFront(weak, mk(-0.66, 0.1), testArt())
    expect(Number(String(shadowOf(weak).color).split(',')[3].replace(')', ''))).toBeLessThan(alpha)
    // 画布越小落影偏移按比例缩小（视觉上仍是几像素）
    const half = mainCtx(540, 540)
    drawFront(half, mk(-0.66), testArt())
    expect(approx(Number(shadowOf(half).offsetY), 2.5, 1e-6)).toBe(true)
    // 无前景素材时没有前景落影绘制调用
    const none = mainCtx(1080, 1080)
    drawFront(none, testScene(null), testArt())
    expect(drawCalls(none).length).toBe(0)
  })

  it('drawShade：光源方向决定投影落向，脚底接触阴影始终贴住支撑宽度', () => {
    const box: Rect = { x: 0.27, y: 0.264, w: 0.26, h: 0.546 }
    const mk = (light: number, extra: Partial<Scene> = {}) => ({ ...testScene(null), light, shade: 1, soft: 0.5, length: 1, ...extra })
    const leftCtx = mainCtx()
    drawShade(leftCtx, mk(-1), box)
    const rightCtx = mainCtx()
    drawShade(rightCtx, mk(1), box)

    const translates = (c: FakeCtx) => c.__calls.filter((x) => x[0] === 'translate') as [string, number, number][]
    const lt = translates(leftCtx)
    const rt = translates(rightCtx)
    expect(lt.length).toBe(8)
    expect(rt.length).toBe(8)
    const baseX = (box.x + box.w / 2) * W
    const sw = box.w * 0.72 * W
    const boxWpx = box.w * W
    // 光从左侧来（light=-1）→ 投影落向右侧；光从右侧来 → 投影落向左侧
    expect(lt[0][1]).toBeGreaterThan(baseX + sw * 0.5)
    expect(rt[0][1]).toBeLessThan(baseX - sw * 0.5)
    expect(lt[2][1]).toBeGreaterThan(baseX)
    expect(rt[2][1]).toBeLessThan(baseX)
    // 中心接触阴影始终贴近底部中心（偏移不超过 6% 支撑宽度）
    for (const t of [lt[3], lt[6], lt[7], rt[3], rt[6], rt[7]]) {
      expect(Math.abs(t[1] - baseX)).toBeLessThanOrEqual(sw * 0.06)
    }
    // 底部左右两条细短接触线对称落在包装底边两侧，延展到盒/罐左右边缘
    for (const t of [lt, rt]) {
      expect(approx(t[4][1], baseX - boxWpx * 0.36, 1e-6)).toBe(true)
      expect(approx(t[5][1], baseX + boxWpx * 0.36, 1e-6)).toBe(true)
    }
    const scaleCalls = leftCtx.__calls.filter((x) => x[0] === 'scale') as [string, number, number][]
    // 接触线很细（纵向远小于中心阴影），仍是柔和渐隐
    expect(scaleCalls[4][2]).toBeLessThan(sw * 0.035)
    expect(scaleCalls[5][2]).toBe(scaleCalls[4][2])
    expect(scaleCalls[4][1]).toBeGreaterThan(sw * 0.15)
    expect(scaleCalls[6][1]).toBeCloseTo(sw * 0.4, 6)
    expect(scaleCalls[7][1]).toBeCloseTo(sw * 0.33, 6)
    // 接触阴影中心 y 位于摆放线附近
    const floorY = (box.y + box.h) * Hh
    for (const t of lt.slice(3)) expect(Math.abs(t[2] - floorY)).toBeLessThanOrEqual(sw * 0.02)

    // 渐变都是暖灰褐半透明、边缘渐隐，不是实心黑椭圆
    const grads = leftCtx.__gradients
    expect(grads.length).toBe(8)
    for (const g of grads) {
      expect(g.stops.length).toBe(5)
      for (const s of g.stops) expect(s.color.startsWith('rgba(56,39,24,')).toBe(true)
      expect(g.stops[g.stops.length - 1].color).toBe('rgba(56,39,24,0)')
      expect(Number(g.stops[0].color.split(',')[3].replace(')', ''))).toBeLessThanOrEqual(0.4)
    }
    const fills = leftCtx.__calls.filter((c) => c[0] === 'fillRect')
    expect(fills.length).toBe(8)
    for (const f of fills) expect(typeof f[5]).toBe('object')
  })

  it('drawShade：光影参数联动——强度、柔度、长度与零阴影', () => {
    const box: Rect = { x: 0.27, y: 0.264, w: 0.26, h: 0.546 }
    const scene = (extra: Partial<Scene>) => ({ ...testScene(null), light: -1, shade: 1, soft: 0.5, length: 1, ...extra })
    const alphaOf = (color: string) => Number(color.split(',')[3].replace(')', ''))

    const half = mainCtx()
    drawShade(half, scene({ shade: 0.5 }), box)
    const full = mainCtx()
    drawShade(full, scene({ shade: 1 }), box)
    expect(approx(alphaOf(half.__gradients[0].stops[0].color), alphaOf(full.__gradients[0].stops[0].color) / 2, 1e-4)).toBe(true)

    const hard = mainCtx()
    drawShade(hard, scene({ soft: 0 }), box)
    const loose = mainCtx()
    drawShade(loose, scene({ soft: 1 }), box)
    // 更柔：中段衰减更早、接触阴影更宽
    expect(loose.__gradients[0].stops[1].offset).toBeGreaterThan(hard.__gradients[0].stops[1].offset)
    expect(alphaOf(loose.__gradients[0].stops[1].color)).toBeLessThan(alphaOf(hard.__gradients[0].stops[1].color))
    const scales = (c: FakeCtx) => c.__calls.filter((x) => x[0] === 'scale') as [string, number, number][]
    expect(scales(loose)[3][2]).toBeGreaterThan(scales(hard)[3][2]) // 接触阴影纵向也更柔更宽

    const short = mainCtx()
    drawShade(short, scene({ length: 0.2 }), box)
    const long = mainCtx()
    drawShade(long, scene({ length: 1 }), box)
    const reach = (c: FakeCtx) => {
      const t = c.__calls.filter((x) => x[0] === 'translate') as [string, number, number][]
      const baseX = (box.x + box.w / 2) * W
      return Math.abs(t[0][1] - baseX)
    }
    expect(reach(long)).toBeGreaterThan(reach(short))
    expect((scales(long)[0][1] as number)).toBeGreaterThan(scales(short)[0][1] as number)

    // 顶光（light=0）：保留贴底环境阴影，不产生方向投影
    const center = mainCtx()
    drawShade(center, scene({ light: 0 }), box)
    expect(center.__gradients.length).toBe(6)
    const ct = center.__calls.filter((x) => x[0] === 'translate') as [string, number, number][]
    expect(approx(ct[0][1], (box.x + box.w / 2) * W, 1e-6)).toBe(true)
    // 顶光下仍保留左右两条底部细短接触线
    expect(approx(ct[2][1], (box.x + box.w / 2) * W - box.w * W * 0.36, 1e-6)).toBe(true)
    expect(approx(ct[3][1], (box.x + box.w / 2) * W + box.w * W * 0.36, 1e-6)).toBe(true)

    // 强度为 0：不画任何阴影
    const none = mainCtx()
    drawShade(none, scene({ shade: 0 }), box)
    expect(none.__gradients.length).toBe(0)
    expect(none.__calls.some((c) => c[0] === 'fillRect')).toBe(false)
  })

  it('脚底接触阴影宽度按底部实际支撑像素联动，而不是商品外框', () => {
    const fullBase = fakeImage('full', 100, 100, rectAlpha(0.1, 0.02, 0.9, 0.98))
    const narrowBase = fakeImage('narrow', 100, 100, (u, v) => {
      if (u < 0.1 || u > 0.9 || v < 0.02 || v > 0.98) return 0
      if (v > 0.9 && (u < 0.38 || u > 0.62)) return 0
      return 255
    })
    const bFull = measureContent(fullBase)
    const bNarrow = measureContent(narrowBase)
    expect(bNarrow.support.w).toBeLessThan(bFull.support.w * 0.6)

    const scaleCalls = (img: typeof fullBase) => {
      const art: Art = { [H.bottle]: img } as unknown as Art
      const ctx = mainCtx()
      paint(ctx, testScene(null), testProduct('tall'), 'sq', art)
      const scales = ctx.__calls.filter((x) => x[0] === 'scale') as [string, number, number][]
      // paint 画 3 层投影 + 3 层接触阴影；接触阴影是最靠近底部的最后 3 层
      return scales.slice(-3).map((s) => s[1])
    }
    const wide = scaleCalls(fullBase)
    const narrow = scaleCalls(narrowBase)
    expect(wide.length).toBe(3)
    for (let i = 0; i < 3; i++) expect(narrow[i]).toBeLessThan(wide[i] * 0.75)
    // 仍然紧贴同一摆放线：两种支撑的底部颜色层位置 y 相同
  })

  it('paint 铺满画布并按 背景 → 投影 → 商品 → 前景 顺序绘制，返回内容框', () => {
    const scene = testScene(H.pine)
    const art = testArt()
    const p = testProduct('tall')
    const ctx = mainCtx(1080, 1080)
    const out = paint(ctx, scene, p, 'sq', art)
    const lay = layout(scene, p, 'sq', art)
    expect(out.box).toEqual(lay.box)
    expect(out.issues).toEqual([])
    expect(ctx.__calls[0]).toEqual(['save'])
    const labels = drawCalls(ctx).map((c) => {
      const img = c[1] as { label?: string }
      return img.label ?? 'layer'
    })
    expect(labels).toEqual(['stone', 'bottle', 'pine'])
    // 商品整图绘制框 = layout.image × 画布尺寸
    const prodCall = drawCalls(ctx)[1].slice(2) as number[]
    expect(approx(prodCall[0], lay.image.x * W, 1e-6)).toBe(true)
    expect(approx(prodCall[1], lay.image.y * Hh, 1e-6)).toBe(true)
    expect(approx(prodCall[2], lay.image.w * W, 1e-6)).toBe(true)
    expect(approx(prodCall[3], lay.image.h * Hh, 1e-6)).toBe(true)
    // 画布不含辅助线：paint 不画任何 fillText
    expect(ctx.__calls.some((c) => c[0] === 'fillText')).toBe(false)
    // 投影渐变在商品之前生成
    const firstGradient = ctx.__calls.findIndex((c) => c[0] === 'createRadialGradient')
    const prodIndex = ctx.__calls.findIndex((c) => c[0] === 'drawImage' && (c[1] as { label?: string }).label === 'bottle')
    expect(firstGradient).toBeGreaterThan(0)
    expect(firstGradient).toBeLessThan(prodIndex)
  })

  it('paint 在缺少素材时仍返回内容框与中文提醒，不抛错', () => {
    const ctx = mainCtx(1080, 1080)
    const out = paint(ctx, testScene(H.pine), testProduct('tall'), 'sq', {} as Art)
    expect(out.box.w).toBeGreaterThan(0)
    expect(out.box.h).toBeGreaterThan(0)
    expect(out.issues.some((m) => m.includes('缺少商品图片'))).toBe(true)
    expect(out.issues.some((m) => m.includes('缺少背景照片'))).toBe(true)
    expect(out.issues.some((m) => m.includes('前景素材尚未载入'))).toBe(true)
    expect(() => paint(createFakeCtx({ width: 0, height: 0 }), testScene(H.pine), testProduct('tall'), 'sq', testArt())).not.toThrow()
  })
})

describe('检查提醒 · 悬空、压线、越界、留白与遮挡的正反例', () => {
  const scene = testScene(H.pine)
  const art = testArt()
  const p = testProduct('tall')

  it('默认落点通过；高于摆放线提示悬空，低于摆放线提示压线，容差内不误报', () => {
    expect(diagnose(scene, p, 'sq', art).issues).toEqual([])
    expect(diagnose(scene, p, 'sq', art, { x: 0.468, y: 0.006, s: 0.925 }).issues).toEqual([])
    expect(diagnose(scene, p, 'sq', art, { x: 0.468, y: -0.006, s: 0.925 }).issues).toEqual([])
    const floating = diagnose(scene, p, 'sq', art, { x: 0.468, y: -0.05, s: 0.925 }).issues
    expect(floating.some((m) => m.includes('悬空'))).toBe(true)
    expect(floating.some((m) => m.includes('压线'))).toBe(false)
    const pressed = diagnose(scene, p, 'sq', art, { x: 0.468, y: 0.05, s: 0.925 }).issues
    expect(pressed.some((m) => m.includes('压线'))).toBe(true)
    expect(pressed.some((m) => m.includes('悬空'))).toBe(false)
  })

  it('放大越界、进入上方留白、移出台面范围分别给出对应提醒', () => {
    const big = diagnose(scene, p, 'sq', art, { x: 0.468, y: 0, s: 1.8 }).issues
    expect(big.some((m) => m.includes('超出画面'))).toBe(true)
    expect(big.some((m) => m.includes('留白'))).toBe(true)

    const tall = diagnose(scene, p, 'sq', art, { x: 0.468, y: 0, s: 1.05 }).issues
    expect(tall.some((m) => m.includes('留白'))).toBe(true)
    expect(tall.some((m) => m.includes('超出画面'))).toBe(false)

    // 矮罐整体仍在画面内（左边缘 5.65%），但越出 8% 的台面左边界
    const jar = testProduct('jar')
    const off = diagnose(scene, jar, 'sq', art, { x: 0.34, y: 0, s: 0.675 }).issues
    expect(off.some((m) => m.includes('越出台面'))).toBe(true)
    expect(off.some((m) => m.includes('超出画面'))).toBe(false)
    // 回到台面内则通过
    expect(diagnose(scene, jar, 'sq', art, { x: 0.468, y: 0, s: 0.675 }).issues).toEqual([])

    // 底部越过画面下沿同时提示超出画面与压线
    const low = diagnose(scene, p, 'sq', art, { x: 0.468, y: 0.2, s: 0.925 }).issues
    expect(low.some((m) => m.includes('超出画面'))).toBe(true)
    expect(low.some((m) => m.includes('压线'))).toBe(true)
  })

  it('缺少素材与缺失前景分别提醒', () => {
    expect(diagnose(scene, p, 'sq', {} as Art).issues.filter((m) => m.includes('缺少')).length).toBe(2)
    const noOverlayArt = testArt()
    delete (noOverlayArt as Record<string, unknown>)[H.pine]
    const issues = diagnose(scene, p, 'sq', noOverlayArt).issues
    expect(issues.some((m) => m.includes('前景素材尚未载入'))).toBe(true)
    expect(issues.some((m) => m.includes('缺少商品'))).toBe(false)
    // 场景无前景时，缺少前景图不提醒
    expect(diagnose(testScene(null), p, 'sq', noOverlayArt).issues).toEqual([])
  })

  it('标签保护区被松枝真实压住时提醒，未被压住时不误报', () => {
    const lay = layout(scene, p, 'sq', art)
    // 新默认构图里松枝只从右下角探入，取商品右下角与松枝真实相交的小块
    const covered = protectForCanvas(lay, 0.566, 0.745, 0.602, 0.797)
    const pCovered: Product = { ...p, protect: covered }
    const hit = diagnose(scene, pCovered, 'sq', art).issues
    expect(hit.some((m) => m.includes('前景素材挡住了标签保护区'))).toBe(true)

    // 商品上部（松枝未覆盖处）的保护区不提醒
    const topProtect = protectForCanvas(lay, 0.34, 0.27, 0.42, 0.35)
    const pTop: Product = { ...p, protect: topProtect }
    expect(diagnose(scene, pTop, 'sq', art).issues).toEqual([])

    // 同一保护区，移除松枝后不再提醒
    expect(diagnose(testScene(null), pCovered, 'sq', art).issues).toEqual([])

    // 把商品移到松枝后面被压住 → 提醒
    expect(diagnose(scene, pCovered, 'sq', art, { x: 0.72, y: 0.08, s: 0.925 }).issues.some((m) => m.includes('挡住'))).toBe(true)
  })

  it('是否遮标按前景素材真实透明像素判断，而不是外接矩形误报', () => {
    // 叶子素材只有左半不透明，铺满画幅
    const leafScene: Scene = { ...testScene(H.leaf), overlayBox: { x: 0, y: 0, w: 1, h: 1 } }
    const lay = layout(leafScene, p, 'sq', testArt())
    const transparentSide = protectForCanvas(lay, 0.47, 0.65, 0.52, 0.75) // 落在叶子透明区域，但仍在叶子外接框内
    const opaqueSide = protectForCanvas(lay, 0.36, 0.65, 0.44, 0.75) // 落在叶子不透明区域
    expect(diagnose(leafScene, { ...p, protect: transparentSide }, 'sq', testArt()).issues).toEqual([])
    const hit = diagnose(leafScene, { ...p, protect: opaqueSide }, 'sq', testArt()).issues
    expect(hit.some((m) => m.includes('前景素材挡住了标签保护区'))).toBe(true)

    // 保护区只有透明外框时不算有效区域
    const padding: Rect = { x: 0, y: 0, w: 0.08, h: 0.05 }
    const padIssues = diagnose(leafScene, { ...p, protect: padding }, 'sq', testArt()).issues
    expect(padIssues.some((m) => m.includes('保护区没有落在商品上'))).toBe(true)
  })

  it('前景笔刷涂到保护区会提醒，擦除后提醒消失（正反例）', () => {
    const lay = layout(scene, p, 'sq', art)
    const protect = protectForCanvas(lay, 0.36, 0.66, 0.5, 0.78)
    const pProtect: Product = { ...p, protect }
    const keep: Stroke = {
      tool: 'keep',
      radius: 0.055,
      dots: [
        { x: 0.4, y: 0.7 },
        { x: 0.46, y: 0.7 },
        { x: 0.46, y: 0.74 },
      ],
    }
    const base: Scene = { ...testScene(null) }

    // 没有笔画时通过
    expect(diagnose(base, pProtect, 'sq', art).issues).toEqual([])
    // 保留笔刷压住保护区 → 提醒
    const painted: Scene = { ...base, strokes: [keep] }
    const hit = diagnose(painted, pProtect, 'sq', art).issues
    expect(hit.some((m) => m.includes('前景笔刷挡住了标签保护区'))).toBe(true)
    // 同一位置补一笔擦除 → 提醒消失
    const erased: Scene = {
      ...base,
      strokes: [keep, { tool: 'erase', radius: 0.12, dots: [{ x: 0.4, y: 0.7 }, { x: 0.46, y: 0.74 }] }],
    }
    expect(diagnose(erased, pProtect, 'sq', art).issues).toEqual([])
    // 擦除先画、保留后画，保留仍然生效
    const repainted: Scene = {
      ...base,
      strokes: [
        { tool: 'erase', radius: 0.12, dots: [{ x: 0.4, y: 0.7 }] },
        keep,
      ],
    }
    expect(diagnose(repainted, pProtect, 'sq', art).issues.some((m) => m.includes('前景笔刷挡住了标签保护区'))).toBe(true)
    // 笔刷离保护区很远（上部）不影响
    const far: Scene = {
      ...base,
      strokes: [{ tool: 'keep', radius: 0.04, dots: [{ x: 0.3, y: 0.35 }] }],
    }
    expect(diagnose(far, pProtect, 'sq', art).issues).toEqual([])
  })

  it('保护区未落在商品不透明像素上时给出易懂提示', () => {
    const pPad: Product = { ...p, protect: { x: 0.0, y: 0.0, w: 0.1, h: 0.02 } }
    const issues = diagnose(testScene(null), pPad, 'sq', art).issues
    expect(issues.some((m) => m.includes('保护区没有落在商品上'))).toBe(true)
  })
})

describe('单张阴影强度 · paint 第 7 个可选参数 productShade', () => {
  const scene = testScene(H.pine)
  const art = testArt()
  const p = testProduct('tall')
  const stopAlpha = (color: string) => Number(color.split(',')[3].replace(')', ''))
  const geometryOf = (ctx: FakeCtx) =>
    drawCalls(ctx).map((c) => [(c[1] as { label?: string }).label, ...c.slice(2)])

  it('未传时跟随 scene.shade，与旧调用结果完全一致', () => {
    const a = mainCtx(1080, 1080)
    const outA = paint(a, scene, p, 'sq', art)
    const b = mainCtx(1080, 1080)
    const outB = paint(b, scene, p, 'sq', art, undefined, undefined)
    expect(outB).toEqual(outA)
    expect(b.__gradients.map((g) => g.stops)).toEqual(a.__gradients.map((g) => g.stops))
    const c = mainCtx(1080, 1080)
    paint(c, scene, p, 'sq', art, undefined, scene.shade)
    expect(c.__gradients.map((g) => g.stops)).toEqual(a.__gradients.map((g) => g.stops))
  })

  it('仅影响当前商品的投影与接触阴影：数值等比缩放、0 可完全关闭，不改松枝/场景/几何/标签', () => {
    const base = mainCtx(1080, 1080)
    const outBase = paint(base, scene, p, 'sq', art)
    const baseGeometry = geometryOf(base)
    const baseAlpha = stopAlpha(base.__gradients[0].stops[0].color)
    const pineShadowOf = (ctx: FakeCtx) =>
      ctx.__shadowLog.find((s) => (s.img as { label?: string }).label === 'pine')!.color
    const basePine = pineShadowOf(base)

    // productShade=0：商品投影与接触阴影全部关闭，其他绘制（背景、商品、松枝、几何、提醒）不变
    const zero = mainCtx(1080, 1080)
    const outZero = paint(zero, scene, p, 'sq', art, undefined, 0)
    expect(zero.__gradients.length).toBe(0)
    expect(outZero).toEqual(outBase)
    expect(drawCalls(zero).length).toBe(3)
    expect(geometryOf(zero)).toEqual(baseGeometry)
    expect(zero.__shadowLog.filter((s) => String(s.color).startsWith('rgba(56,39,24,')).length).toBe(1)
    expect(pineShadowOf(zero)).toBe(basePine)

    // 标签保护区遮挡提醒与文字中文提示不受阴影强度影响
    const lay = layout(scene, p, 'sq', art)
    const protectedP: Product = { ...p, protect: protectForCanvas(lay, 0.566, 0.745, 0.602, 0.797) }
    const diag = diagnose(scene, protectedP, 'sq', art)
    expect(diag.issues).toEqual(['前景素材挡住了标签保护区，请移动前景或商品'])
    const pZero = mainCtx(1080, 1080)
    expect(paint(pZero, scene, protectedP, 'sq', art, undefined, 0)).toEqual(diag)
    expect(pZero.__gradients.length).toBe(0)

    // 0.5 与 1：8 层渐变数量不变，透明度严格等比
    const half = mainCtx(1080, 1080)
    paint(half, scene, p, 'sq', art, undefined, 0.5)
    const full = mainCtx(1080, 1080)
    paint(full, scene, p, 'sq', art, undefined, 1)
    expect(half.__gradients.length).toBe(8)
    expect(full.__gradients.length).toBe(8)
    expect(half.__gradients.length).toBe(base.__gradients.length)
    for (let i = 0; i < 8; i++) {
      expect(stopAlpha(half.__gradients[i].stops[0].color)).toBeCloseTo(
        stopAlpha(full.__gradients[i].stops[0].color) * 0.5,
        3,
      )
    }
    expect(stopAlpha(full.__gradients[0].stops[0].color)).toBeGreaterThan(baseAlpha)
    expect(geometryOf(half)).toEqual(baseGeometry)
    expect(geometryOf(full)).toEqual(baseGeometry)
  })

  it('scene.shade 为 0 时仍可用 productShade 单独打开；NaN/未传回退场景；超界夹紧', () => {
    const noScene = { ...scene, shade: 0 }
    const sceneOff = mainCtx(1080, 1080)
    paint(sceneOff, noScene, p, 'sq', art)
    expect(sceneOff.__gradients.length).toBe(0)
    // 只打开当前商品阴影（0.8），松枝落影仍随场景取最淡一档
    const onlyP = mainCtx(1080, 1080)
    paint(onlyP, noScene, p, 'sq', art, undefined, 0.8)
    expect(onlyP.__gradients.length).toBe(8)
    const ref = mainCtx(1080, 1080)
    paint(ref, { ...scene, shade: 0.8 }, p, 'sq', art)
    expect(onlyP.__gradients.map((g) => g.stops)).toEqual(ref.__gradients.map((g) => g.stops))
    const pine = onlyP.__shadowLog.find((s) => (s.img as { label?: string }).label === 'pine')!
    expect(Number(String(pine.color).split(',')[3].replace(')', ''))).toBeCloseTo(0.16, 3)
    // NaN / Infinity 回退场景 shade
    for (const bad of [Number.NaN, Number.POSITIVE_INFINITY]) {
      const nanCtx = mainCtx(1080, 1080)
      paint(nanCtx, scene, p, 'sq', art, undefined, bad)
      const fallback = mainCtx(1080, 1080)
      paint(fallback, scene, p, 'sq', art)
      expect(nanCtx.__gradients.map((g) => g.stops)).toEqual(fallback.__gradients.map((g) => g.stops))
    }
    // 超出 0~1 夹紧
    const over = mainCtx(1080, 1080)
    paint(over, scene, p, 'sq', art, undefined, 2)
    const one = mainCtx(1080, 1080)
    paint(one, scene, p, 'sq', art, undefined, 1)
    expect(over.__gradients.map((g) => g.stops)).toEqual(one.__gradients.map((g) => g.stops))
    const under = mainCtx(1080, 1080)
    paint(under, scene, p, 'sq', art, undefined, -3)
    expect(under.__gradients.length).toBe(0)
  })

  it('drawShade 公共接口仍使用 scene.shade，不受单张参数影响', () => {
    const ctx = mainCtx(1080, 1080)
    drawShade(ctx, scene, { x: 0.3, y: 0.3, w: 0.3, h: 0.5 })
    expect(ctx.__gradients.length).toBe(8)
    const c2 = mainCtx(1080, 1080)
    drawShade(c2, { ...scene, shade: 0 }, { x: 0.3, y: 0.3, w: 0.3, h: 0.5 })
    expect(c2.__gradients.length).toBe(0)
  })
})

describe('细粒度几何与边界', () => {
  it('只把 alpha>64 的像素当作有效内容：微透明光晕不算外框，高于 64 的半透明像素仍计入', () => {
    const halo = (u: number, v: number) => {
      if (u >= 0.2 && u <= 0.8 && v >= 0.1 && v <= 0.9) return 255
      if (u >= 0.04 && u <= 0.96 && v >= 0.02 && v <= 0.98) return 64 // 恰为 64 不算
      return 30
    }
    const b = measureContent(fakeImage('halo', 200, 200, halo))
    expect(approx(b.x, 0.2, 0.008)).toBe(true)
    expect(approx(b.y, 0.1, 0.008)).toBe(true)
    expect(approx(b.w, 0.6, 0.012)).toBe(true)
    expect(approx(b.h, 0.8, 0.012)).toBe(true)

    const semi = fakeImage('semi', 200, 200, (u, v) => (u >= 0.3 && u <= 0.7 && v >= 0.3 && v <= 0.7 ? 80 : 0))
    const sb = measureContent(semi)
    expect(approx(sb.x, 0.3, 0.008)).toBe(true)
    expect(approx(sb.y, 0.3, 0.008)).toBe(true)
    expect(approx(sb.w, 0.4, 0.012)).toBe(true)
    expect(approx(sb.h, 0.4, 0.012)).toBe(true)
  })

  it('排除极少数孤立杂点：小杂点不会撑大外框，也不会拉宽底部接触支撑', () => {
    const main = rectAlpha(0.25, 0.12, 0.75, 0.9)
    const noisy = (u: number, v: number) => {
      if (main(u, v) > 64) return 255
      // 左上角 2×2 像素杂点
      if (u >= 0.02 && u < 0.03 && v >= 0.02 && v < 0.03) return 255
      // 右下角 2×2 像素杂点
      if (u >= 0.93 && u < 0.94 && v >= 0.96 && v < 0.97) return 255
      // 底部支撑带内、主体左侧的 2×2 像素杂点（不能把接触阴影拉宽）
      if (u >= 0.06 && u < 0.07 && v >= 0.88 && v < 0.89) return 255
      return 0
    }
    const b = measureContent(fakeImage('noisy', 200, 200, noisy))
    expect(approx(b.x, 0.25, 0.006)).toBe(true)
    expect(approx(b.y, 0.12, 0.006)).toBe(true)
    expect(approx(b.w, 0.5, 0.012)).toBe(true)
    expect(approx(b.h, 0.78, 0.012)).toBe(true)
    expect(b.support.w).toBeCloseTo(0.5, 1)
    expect(b.support.cx).toBeCloseTo(0.5, 1)
  })

  it('大幅透明留白的小尺寸商品：按有效内容定高、内容底边落地、底部支撑不被整图外框影响', () => {
    // 模拟 samples/04：400×656 画布，商品内容只占 x 31%~77%、y 10.5%~89.6%
    const sample = fakeImage('sample-04', 400, 656, rectAlpha(0.31, 0.105, 0.77, 0.896))
    const art: Art = { [H.bottle]: sample } as unknown as Art
    const scene = testScene(null)
    const lay = layout(scene, testProduct('tall'), 'sq', art)
    const bounds = measureContent(sample)
    const aspect = (bounds.w * 400) / (bounds.h * 656)
    // 高瓶按内容高度占满 s*(floor-head)，与图片透明留白无关
    expect(approx(lay.box.h, 0.925 * (0.815 - 0.16), 1e-6)).toBe(true)
    expect(approx(lay.box.w / lay.box.h, aspect, 1e-6)).toBe(true)
    expect(approx(lay.box.y + lay.box.h, 0.815, 1e-9)).toBe(true)
    // 整图绘制框明显大于内容框，但内容四边严格对齐
    expect(lay.image.w).toBeGreaterThan(lay.box.w * 1.5)
    expect(lay.image.x + bounds.x * lay.image.w).toBeCloseTo(lay.box.x, 9)
    expect(lay.image.y + (bounds.y + bounds.h) * lay.image.h).toBeCloseTo(0.815, 9)
    // 接触阴影宽度只取底部实际内容宽度，不取整张图外框
    expect(lay.support.w).toBeLessThan(lay.image.w * 0.6)
    expect(lay.support.w).toBeGreaterThan(lay.box.w * 0.5)
    // 保护区坐标相对整张源图，映射时同样经过整图绘制框（透明留白不会让标签错位）
    const withProtect: Product = { ...testProduct('tall'), protect: { x: 0.45, y: 0.4, w: 0.12, h: 0.1 } }
    const layP = layout(scene, withProtect, 'sq', art)
    expect(layP.protect!.x).toBeCloseTo(lay.image.x + 0.45 * lay.image.w, 9)
    expect(layP.protect!.y).toBeCloseTo(lay.image.y + 0.4 * lay.image.h, 9)
    expect(layP.protect!.w).toBeCloseTo(0.12 * lay.image.w, 9)
    expect(layP.protect!.h).toBeCloseTo(0.1 * lay.image.h, 9)
  })

  it('所有绘制函数返回后可恢复画布状态，不留脏变换', () => {
    const ctx = mainCtx(1080, 1080)
    const scene = testScene(H.pine)
    scene.strokes = [{ tool: 'keep', radius: 0.05, dots: [{ x: 0.5, y: 0.5 }] }]
    paint(ctx, scene, testProduct('jar'), 'sq', testArt())
    const saves = ctx.__calls.filter((c) => c[0] === 'save').length
    const restores = ctx.__calls.filter((c) => c[0] === 'restore').length
    expect(saves).toBe(restores)
  })

  it('drawShade 与 paint 对同一落点框的投影方向一致，且不因光源变化移动商品框', () => {
    const scene = testScene(null)
    const p = testProduct('box')
    const a = diagnose(scene, p, 'sq', testArt(), { x: 0.4, y: 0, s: 0.68 }).box
    const b = diagnose({ ...scene, light: 0.9, shade: 0.1, soft: 0.9, length: 0.9 }, p, 'sq', testArt(), { x: 0.4, y: 0, s: 0.68 }).box
    expect(b).toEqual(a)
    const ctx1 = mainCtx()
    drawShade(ctx1, scene, a)
    const ctx2 = mainCtx()
    drawShade(ctx2, { ...scene, light: 0.9 }, a)
    const t1 = ctx1.__calls.filter((c: Call) => c[0] === 'translate')[0][1] as number
    const t2 = ctx2.__calls.filter((c: Call) => c[0] === 'translate')[0][1] as number
    expect(t1).toBeGreaterThan((a.x + a.w / 2) * W)
    expect(t2).toBeLessThan((a.x + a.w / 2) * W)
    // 合法尺寸方图与竖版下都不产生 NaN
    for (const c of [...ctx1.__calls, ...ctx2.__calls]) {
      for (const v of c) if (typeof v === 'number') expect(Number.isFinite(v)).toBe(true)
    }
  })

  it('默认场景通过 sceneSchema 且 paint 的返回框在 [0,1] 内', () => {
    const scene = makeScene(H.stone, H.pine)
    const out = paint(mainCtx(1080, 1080), scene, testProduct('jar'), 'sq', testArt())
    expect(scene.background).toHaveLength(64)
    for (const v of [out.box.x, out.box.y, out.box.w, out.box.h]) expect(Number.isFinite(v)).toBe(true)
    expect(out.box.x).toBeGreaterThanOrEqual(0)
    expect(out.box.y).toBeGreaterThanOrEqual(0)
    expect(out.box.x + out.box.w).toBeLessThanOrEqual(1)
    expect(out.box.y + out.box.h).toBeLessThanOrEqual(1)
    const pose: Pose = placement(scene, testProduct('jar'), 'sq')
    expect(pose.y).toBe(0)
  })
})

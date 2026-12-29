import { vi } from 'vitest'
import type { Art } from '../event/api'
import { makeScene, type Format, type Product, type Shape, type Scene } from './model'

/** 测试用图片替身：带真实尺寸与可配置的 alpha 分布（归一化坐标） */
export type FakeImage = HTMLImageElement & {
  label: string
  alphaFn: (u: number, v: number) => number
}

export function fakeImage(
  label: string,
  width: number,
  height: number,
  alphaFn: (u: number, v: number) => number,
): FakeImage {
  return { label, width, height, naturalWidth: width, naturalHeight: height, alphaFn } as unknown as FakeImage
}

export function rectAlpha(
  x0: number,
  y0: number,
  x1: number,
  y1: number,
  cut?: { x0: number; y0: number; x1: number; y1: number },
): (u: number, v: number) => number {
  return (u, v) => {
    if (u < x0 || u > x1 || v < y0 || v > y1) return 0
    if (cut && u >= cut.x0 && u <= cut.x1 && v >= cut.y0 && v <= cut.y1) return 0
    return 255
  }
}

export const H = {
  stone: '1'.repeat(64),
  pine: '2'.repeat(64),
  bottle: '3'.repeat(64),
  jar: '4'.repeat(64),
  box: '5'.repeat(64),
  leaf: '6'.repeat(64),
  extra: '7'.repeat(64),
}

export const ID = {
  bottle: 'a'.repeat(32),
  jar: 'b'.repeat(32),
  box: 'c'.repeat(32),
}

/** 仿「窗边石台」素材：石台方图、松枝右下、三种商品带透明外框，另有一张只有左半边不透明的叶子素材 */
export function testImages() {
  return {
    stone: fakeImage('stone', 120, 120, () => 255),
    pine: fakeImage('pine', 150, 100, rectAlpha(0.026, 0.135, 0.978, 0.925)),
    leaf: fakeImage('leaf', 100, 100, rectAlpha(0.02, 0.02, 0.45, 0.98)),
    bottle: fakeImage('bottle', 100, 150, rectAlpha(0.146, 0.013, 0.843, 0.988)),
    jar: fakeImage('jar', 160, 100, rectAlpha(0.024, 0.069, 0.974, 0.968)),
    box: fakeImage('box', 120, 120, rectAlpha(0.04, 0.039, 0.955, 0.966)),
  }
}

export function testArt(): Art {
  const im = testImages()
  return {
    [H.stone]: im.stone,
    [H.pine]: im.pine,
    [H.leaf]: im.leaf,
    [H.bottle]: im.bottle,
    [H.jar]: im.jar,
    [H.box]: im.box,
  } as unknown as Art
}

export function testProduct(shape: Shape = 'tall', overrides: Partial<Product> = {}): Product {
  const meta = {
    tall: { id: ID.bottle, image: H.bottle, sku: 'LFT-01', name: '山雾香氛' },
    jar: { id: ID.jar, image: H.jar, sku: 'LFT-02', name: '栖木洁面' },
    box: { id: ID.box, image: H.box, sku: 'LFT-03', name: '月桃礼盒' },
  }[shape]
  return {
    ...meta,
    original: meta.image,
    shape,
    unit: null,
    stamp: '',
    protect: null,
    ...overrides,
  }
}

export function testScene(overlay: string | null = H.pine): Scene {
  return makeScene(H.stone, overlay)
}

export type Gradient = { stops: { offset: number; color: string }[]; addColorStop: (o: number, c: string) => void }
export type Call = unknown[]

export type FakeCtx = CanvasRenderingContext2D & {
  __calls: Call[]
  __gradients: Gradient[]
  __shadowLog: { img: unknown; color: unknown; blur: unknown; offsetX: unknown; offsetY: unknown }[]
}

function makeGradient(): Gradient {
  const stops: { offset: number; color: string }[] = []
  return {
    stops,
    addColorStop(offset: number, color: string) {
      stops.push({ offset, color })
    },
  }
}

/** 记录调用的 Canvas 2D 替身；同时支持透明像素读取（getImageData）与离屏图层合成调用 */
export function createFakeCtx(canvas: { width: number; height: number }): FakeCtx {
  const calls: Call[] = []
  const gradients: Gradient[] = []
  const shadowLog: { img: unknown; color: unknown; blur: unknown; offsetX: unknown; offsetY: unknown }[] = []
  let lastImage: FakeImage | undefined
  const state: Record<string, unknown> = {
    canvas,
    fillStyle: '',
    strokeStyle: '',
    lineWidth: 1,
    globalAlpha: 1,
    globalCompositeOperation: 'source-over',
    font: '',
    textAlign: 'start',
    textBaseline: 'alphabetic',
    imageSmoothingEnabled: true,
    imageSmoothingQuality: 'high',
    lineCap: 'butt',
    lineJoin: 'miter',
    shadowColor: 'rgba(0, 0, 0, 0)',
    shadowBlur: 0,
    shadowOffsetX: 0,
    shadowOffsetY: 0,
    fillText: (text: string, x: number, y: number) => {
      calls.push(['fillText', text, x, y])
    },
    measureText: (text: string) => ({ width: String(text).length * 10 }),
    save: () => calls.push(['save']),
    restore: () => calls.push(['restore']),
    setTransform: (...a: number[]) => calls.push(['setTransform', ...a]),
    resetTransform: () => calls.push(['resetTransform']),
    translate: (x: number, y: number) => calls.push(['translate', x, y]),
    scale: (x: number, y: number) => calls.push(['scale', x, y]),
    rotate: (a: number) => calls.push(['rotate', a]),
    beginPath: () => calls.push(['beginPath']),
    closePath: () => calls.push(['closePath']),
    moveTo: (x: number, y: number) => calls.push(['moveTo', x, y]),
    lineTo: (x: number, y: number) => calls.push(['lineTo', x, y]),
    rect: (x: number, y: number, w: number, h: number) => calls.push(['rect', x, y, w, h]),
    arc: (x: number, y: number, r: number, a0: number, a1: number) => calls.push(['arc', x, y, r, a0, a1]),
    clip: () => calls.push(['clip']),
    fill: () => calls.push(['fill', state.fillStyle]),
    stroke: () => calls.push(['stroke', state.strokeStyle]),
    setLineDash: (d: number[]) => calls.push(['setLineDash', ...d]),
    clearRect: (x: number, y: number, w: number, h: number) => calls.push(['clearRect', x, y, w, h]),
    fillRect: (x: number, y: number, w: number, h: number) => calls.push(['fillRect', x, y, w, h, state.fillStyle]),
    strokeRect: (x: number, y: number, w: number, h: number) => calls.push(['strokeRect', x, y, w, h]),
    drawImage: (img: unknown, ...args: number[]) => {
      calls.push(['drawImage', img, ...args])
      shadowLog.push({
        img,
        color: state.shadowColor,
        blur: state.shadowBlur,
        offsetX: state.shadowOffsetX,
        offsetY: state.shadowOffsetY,
      })
      // 量测透明像素时的调用形态：drawImage(img, 0, 0, w, h)
      if (args.length === 4 && args[0] === 0 && args[1] === 0) lastImage = img as FakeImage
    },
    createRadialGradient: (...args: number[]) => {
      const g = makeGradient()
      calls.push(['createRadialGradient', ...args, g])
      gradients.push(g)
      return g
    },
    createLinearGradient: (...args: number[]) => {
      const g = makeGradient()
      calls.push(['createLinearGradient', ...args, g])
      gradients.push(g)
      return g
    },
    getImageData: (_x: number, _y: number, w: number, h: number) => {
      const data = new Uint8ClampedArray(w * h * 4)
      const fn = lastImage?.alphaFn
      if (fn) {
        for (let y = 0; y < h; y++) {
          for (let x = 0; x < w; x++) {
            const a = fn((x + 0.5) / w, (y + 0.5) / h)
            const i = (y * w + x) * 4
            data[i] = 255
            data[i + 1] = 255
            data[i + 2] = 255
            data[i + 3] = a
          }
        }
      }
      return { width: w, height: h, data }
    },
  }
  state.fillText = (text: string, x: number, y: number) => calls.push(['fillText', text, x, y])
  const ctx = state as unknown as FakeCtx
  ctx.__calls = calls
  ctx.__gradients = gradients
  ctx.__shadowLog = shadowLog
  return ctx
}

const domContexts = new WeakMap<HTMLCanvasElement, FakeCtx>()

/** 让 jsdom 中的 canvas.getContext('2d') 返回可量测透明像素的替身（离屏图层也会使用它） */
export function installCanvasStub() {
  const proto = HTMLCanvasElement.prototype
  return vi.spyOn(proto, 'getContext').mockImplementation(function (this: HTMLCanvasElement, type: string) {
    if (type !== '2d') return null
    let ctx = domContexts.get(this)
    if (!ctx) {
      ctx = createFakeCtx(this)
      domContexts.set(this, ctx)
    }
    return ctx as unknown as CanvasRenderingContext2D
  } as unknown as typeof proto.getContext)
}

export function fakeCanvas(width: number, height: number): HTMLCanvasElement {
  const el = document.createElement('canvas')
  el.width = width
  el.height = height
  return el
}

export function mainCtx(width = 1080, height = 1080): FakeCtx {
  return createFakeCtx({ width, height })
}

export function drawCalls(ctx: FakeCtx): Call[] {
  return ctx.__calls.filter((c) => c[0] === 'drawImage')
}

export function fmtArgs(format: Format) {
  return format === 'sq' ? { W: 1080, H: 1080 } : { W: 1080, H: 1440 }
}

export const approx = (a: number, b: number, eps = 1e-6) => Math.abs(a - b) <= eps

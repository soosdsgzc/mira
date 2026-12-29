// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { drawExtended, forgetSourceCache, surface } from './render'
import { renderArtwork, type Artwork } from './Artwork'
import { defaultBoard, type Board } from './recipe'

type DrawCall = { args: unknown[] }
function makeContext(width: number, height: number) {
  const calls: DrawCall[] = []
  const canvas = { width, height }
  const g = {
    canvas,
    fillStyle: '',
    globalAlpha: 1,
    globalCompositeOperation: 'source-over',
    imageSmoothingQuality: 'high',
    font: '',
    textBaseline: '',
    shadowColor: '',
    shadowBlur: 0,
    save: vi.fn(),
    restore: vi.fn(),
    translate: vi.fn((...args: unknown[]) => calls.push({ args: ['translate', ...args] })),
    scale: vi.fn((...args: unknown[]) => calls.push({ args: ['scale', ...args] })),
    fillRect: vi.fn(),
    drawImage: vi.fn((...args: unknown[]) => calls.push({ args })),
    fillText: vi.fn(),
    measureText: vi.fn((text: string) => ({ width: text.length * 10 })),
    createLinearGradient: vi.fn(() => ({ addColorStop: vi.fn() })),
    createRadialGradient: vi.fn(() => ({ addColorStop: vi.fn() })),
  }
  return { g: g as unknown as CanvasRenderingContext2D, raw: g, calls, canvas }
}

function fakeCanvasSource(
  width: number,
  height: number,
  alpha: 'opaque' | 'transparent' | 'partly',
): HTMLCanvasElement & { getImageData: ReturnType<typeof vi.fn> } {
  const data = new Uint8ClampedArray(width * height * 4)
  for (let i = 0; i < width * height; i++) {
    data[4 * i] = 245
    data[4 * i + 1] = 245
    data[4 * i + 2] = 245
    data[4 * i + 3] = alpha === 'opaque' ? 255 : alpha === 'partly' && i === 17 ? 128 : 0
  }
  const getImageData = vi.fn(() => ({ data }))
  return {
    width,
    height,
    getContext: vi.fn(() => ({ getImageData })),
    getImageData,
  } as unknown as HTMLCanvasElement & { getImageData: ReturnType<typeof vi.fn> }
}

function drawRects(calls: DrawCall[]) {
  return calls.map((c) => c.args).filter((args) => typeof args[0] === 'object')
}

afterEach(() => {
  vi.restoreAllMocks()
  forgetSourceCache()
})

describe('画布延展：透明源与普通不透明照片', () => {
  it('不透明源保持原有 5% 边缘镜像，且同一不变画布只读取一次像素', () => {
    const { g, calls, raw } = makeContext(300, 100)
    const src = fakeCanvasSource(100, 100, 'opaque')
    drawExtended(g, src, 100, 0, 100, 100)
    expect(src.getImageData).toHaveBeenCalledTimes(1)
    expect(raw.translate).toHaveBeenCalledTimes(3)
    expect(raw.scale).toHaveBeenCalledTimes(3)
    const rects = drawRects(calls)
    expect(rects.map((a) => a.slice(1, 5))).toEqual([
      [0, 0, 100, 100],
      [0, 0, 5, 100],
      [95, 0, 5, 100],
    ])
    // 同一画布在第二次绘制、甚至换一个目标画布时都复用透明判定
    const second = makeContext(300, 100)
    drawExtended(second.g, src, 100, 0, 100, 100)
    expect(src.getImageData).toHaveBeenCalledTimes(1)
    expect(second.raw.translate).toHaveBeenCalledTimes(3)
  })

  it('透明源不镜像延展，只绘制原图一次，不复制贴边商品', () => {
    const { g, calls, raw } = makeContext(300, 100)
    const src = fakeCanvasSource(100, 100, 'transparent')
    drawExtended(g, src, 100, 0, 100, 100)
    expect(raw.translate).not.toHaveBeenCalled()
    expect(raw.scale).not.toHaveBeenCalled()
    const rects = drawRects(calls)
    expect(rects).toHaveLength(1)
    expect(rects[0]).toEqual([src, 100, 0, 100, 100])
    expect(src.getImageData).toHaveBeenCalledTimes(1)
    // 局部透明（只要有一个 alpha<255）同样视为透明源，不延展
    const partial = fakeCanvasSource(100, 100, 'partly')
    const b = makeContext(300, 100)
    drawExtended(b.g, partial, 100, 0, 100, 100)
    expect(drawRects(b.calls)).toHaveLength(1)
  })

  it('尺寸变化、图片 src 切换与显式失效都会重算透明判定', () => {
    const { g } = makeContext(500, 100)
    const src = fakeCanvasSource(100, 100, 'opaque') as unknown as {
      width: number
      height: number
      getContext: ReturnType<typeof vi.fn>
    }
    drawExtended(g, src as unknown as HTMLCanvasElement, 100, 0, 100, 100)
    expect(src.getContext).toHaveBeenCalledTimes(1)
    src.width = 200
    drawExtended(g, src as unknown as HTMLCanvasElement, 100, 0, 200, 100)
    expect(src.getContext).toHaveBeenCalledTimes(2)
    forgetSourceCache(src as unknown as HTMLCanvasElement)
    drawExtended(g, src as unknown as HTMLCanvasElement, 100, 0, 200, 100)
    expect(src.getContext).toHaveBeenCalledTimes(3)

    // 已解码图片：同一 src 复用判定，src 切换后重新探测
    let alpha = 255
    const probe = {
      drawImage: vi.fn(),
      getImageData: vi.fn((_x: number, _y: number, w: number, h: number) => {
        const data = new Uint8ClampedArray(w * h * 4)
        for (let i = 0; i < w * h; i++) data[4 * i + 3] = alpha
        return { data }
      }),
    }
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(
      (() => probe) as unknown as typeof HTMLCanvasElement.prototype.getContext,
    )
    const img = {
      naturalWidth: 100,
      naturalHeight: 100,
      width: 100,
      height: 100,
      src: 'blob:mock-a',
    } as unknown as HTMLImageElement
    const out1 = makeContext(300, 100)
    drawExtended(out1.g, img, 100, 0, 100, 100)
    expect(drawRects(out1.calls).every((a) => a.length === 9)).toBe(true)
    expect(probe.getImageData).toHaveBeenCalledTimes(1)
    const out2 = makeContext(300, 100)
    drawExtended(out2.g, img, 100, 0, 100, 100)
    expect(probe.getImageData).toHaveBeenCalledTimes(1)
    // 同一图片 URL 的新 Image 对象（如批量预览切画幅重载）同样复用缓存
    const sameUrl = { ...img, src: 'blob:mock-a' } as unknown as HTMLImageElement
    const out2b = makeContext(300, 100)
    drawExtended(out2b.g, sameUrl, 100, 0, 100, 100)
    expect(probe.getImageData).toHaveBeenCalledTimes(1)
    img.src = 'blob:mock-b'
    alpha = 0
    const out3 = makeContext(300, 100)
    drawExtended(out3.g, img, 100, 0, 100, 100)
    expect(probe.getImageData).toHaveBeenCalledTimes(2)
    expect(drawRects(out3.calls)).toHaveLength(1)
    forgetSourceCache(img)
    const out4 = makeContext(300, 100)
    drawExtended(out4.g, img, 100, 0, 100, 100)
    expect(probe.getImageData).toHaveBeenCalledTimes(3)
  })

  it('mock 合成图只用最外侧 1 像素背景线延展，不镜像 5% 区域内的角标', () => {
    const { g, calls, raw } = makeContext(300, 100)
    const src = fakeCanvasSource(100, 100, 'opaque')
    drawExtended(g, src, 100, 0, 100, 100, true)
    expect(raw.translate).not.toHaveBeenCalled()
    expect(raw.scale).not.toHaveBeenCalled()
    const rects = drawRects(calls)
    expect(rects.map((a) => a.slice(1, 5))).toEqual([
      [0, 0, 1, 100],
      [0, 0, 100, 100],
      [99, 0, 1, 100],
    ])
    // 纵向间隙也只取最外 1 行，而不是 5% 的角标带
    const vertical = makeContext(100, 300)
    drawExtended(vertical.g, src, 0, 100, 100, 100, true)
    const vrects = drawRects(vertical.calls).map((a) => a.slice(1, 5))
    expect(vrects.every((rect) => rect[3] === 1 || rect[2] === 100)).toBe(true)
    expect(vrects.some((rect) => rect[3] === 5)).toBe(false)
  })

  it('透明源优先于 mock 规则；纯色底与裁切路径保持只画原图', () => {
    const { g, calls } = makeContext(300, 100)
    const transparent = fakeCanvasSource(100, 100, 'transparent')
    drawExtended(g, transparent, 100, 0, 100, 100, true)
    expect(drawRects(calls)).toEqual([[transparent, 100, 0, 100, 100]])

    const opaque = fakeCanvasSource(100, 100, 'opaque')
    const out = { width: 300, height: 100 } as HTMLCanvasElement
    const ctx = makeContext(300, 100)
    out.getContext = vi.fn(() => ctx.g) as unknown as HTMLCanvasElement['getContext']
    const artwork = (mock: boolean, board: Partial<Board>, cut: boolean) =>
      ({
        merged: opaque,
        masks: { subject: opaque, patch: opaque },
        recipe: { cut, boards: { '1:1': { ...defaultBoard, ...board } } },
        style: { opacity: 1, blend: 'source-over', texts: [], mock },
        mock,
        hideLight: true,
      }) as unknown as Artwork
    renderArtwork(out, artwork(true, { fill: 'extend' }, false), {
      key: '1:1',
      label: '1:1',
      width: 300,
      height: 100,
    })
    expect(drawRects(ctx.calls).map((a) => a.slice(1, 5))).toEqual([
      [0, 0, 1, 100],
      [0, 0, 100, 100],
      [99, 0, 1, 100],
    ])
    const solid = makeContext(300, 100)
    out.getContext = vi.fn(() => solid.g) as unknown as HTMLCanvasElement['getContext']
    renderArtwork(out, artwork(false, { fill: 'solid' }, false), {
      key: '1:1',
      label: '1:1',
      width: 300,
      height: 100,
    })
    expect(drawRects(solid.calls)).toEqual([[opaque, 100, 0, 100, 100]])
    const cut = makeContext(300, 100)
    out.getContext = vi.fn(() => cut.g) as unknown as HTMLCanvasElement['getContext']
    renderArtwork(out, artwork(false, { fill: 'extend' }, true), {
      key: '1:1',
      label: '1:1',
      width: 300,
      height: 100,
    })
    expect(drawRects(cut.calls)).toEqual([[opaque, 100, 0, 100, 100]])
  })

  it('mock 标记来自版本 meta，非 mock 不透明画板仍使用 5% 镜像', () => {
    const opaque = fakeCanvasSource(100, 100, 'opaque')
    const out = { width: 300, height: 100 } as HTMLCanvasElement
    const normal = makeContext(300, 100)
    out.getContext = vi.fn(() => normal.g) as unknown as HTMLCanvasElement['getContext']
    const base = {
      merged: opaque,
      masks: { subject: opaque, patch: opaque },
      recipe: { cut: false, boards: {} },
      style: { opacity: 1, blend: 'source-over', texts: [] },
      hideLight: true,
    }
    renderArtwork(out, { ...base, mock: false } as unknown as Artwork, {
      key: '1:1',
      label: '1:1',
      width: 300,
      height: 100,
    })
    expect(normal.raw.translate).toHaveBeenCalledTimes(3)
    expect(drawRects(normal.calls).map((a) => a.slice(1, 5))).toEqual([
      [0, 0, 100, 100],
      [0, 0, 5, 100],
      [95, 0, 5, 100],
    ])
    // surface helper is exported and still creates a real canvas-sized surface
    expect(surface(12, 7).width).toBe(12)
  })
})

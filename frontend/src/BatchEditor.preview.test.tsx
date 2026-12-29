// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, render, waitFor } from '@testing-library/react'
import { defaults, type BoardFit, type Entry, type Recipe } from './batch'
import { BatchEditor } from './BatchEditor'
import { forgetSourceCache } from './render'
import type { Studio } from './studio'

const file = new File(['image'], 'box.png', { type: 'image/png' })
const row: Entry = {
  file,
  filename: file.name,
  index: 0,
  sku_id: 'SKU1',
  product_name: '礼盒',
  selling_point: '',
  price: '',
}
const studio = {
  batchStart: undefined,
  service: { channels: [{ key: '1:1', width: 1080, height: 1080 }], model: { mode: 'mock' } },
  design: { edition: { boards: {} } },
} as unknown as Studio

function props(board: BoardFit) {
  const recipe: Recipe = {
    ...defaults,
    channels: ['1:1'],
    boards: { '1:1': board },
    overlay: { ...defaults.overlay, enabled: false },
  }
  return {
    s: studio,
    recipe,
    scenes: [],
    suites: [],
    brief: '',
    chooseBrief: vi.fn(),
    suiteRatio: '',
    chooseRatio: vi.fn(),
    onSuite: vi.fn(),
    unavailable: '',
    recipes: [],
    choose: vi.fn(),
    pickRecipe: vi.fn(),
    styleIds: [],
    toggleStyle: vi.fn(),
    save: vi.fn(),
    rows: [row],
    edit: vi.fn(),
    read: vi.fn(),
    demo: vi.fn(),
    csv: '',
  }
}

function fakeCanvasContexts(alpha: number) {
  const contexts: { canvas: HTMLCanvasElement; ctx: Record<string, unknown> }[] = []
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(function (
    this: HTMLCanvasElement,
  ) {
    const ctx: Record<string, unknown> = {
      canvas: { width: this.width, height: this.height },
      fillStyle: '',
      imageSmoothingQuality: '',
      fillRect: vi.fn(),
      drawImage: vi.fn(),
      save: vi.fn(),
      restore: vi.fn(),
      translate: vi.fn(),
      scale: vi.fn(),
      getImageData: vi.fn((_x: number, _y: number, w: number, h: number) => {
        const data = new Uint8ClampedArray(w * h * 4)
        for (let i = 0; i < w * h; i++) data[4 * i + 3] = alpha
        return { data }
      }),
    }
    contexts.push({ canvas: this, ctx })
    return ctx as unknown as CanvasRenderingContext2D
  } as unknown as typeof HTMLCanvasElement.prototype.getContext)
  return contexts
}

class FakeImage {
  width = 200
  height = 100
  naturalWidth = 200
  naturalHeight = 100
  onload: (() => void) | null = null
  private _src = ''
  set src(value: string) {
    this._src = value
    this.onload?.()
  }
  get src() {
    return this._src
  }
}

let previewSeq = 0
beforeEach(() => {
  URL.createObjectURL = vi.fn(
    () => 'blob:preview-' + ++previewSeq,
  ) as unknown as typeof URL.createObjectURL
  URL.revokeObjectURL = vi.fn()
})
afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  forgetSourceCache()
})

describe('批量工作台原图预览底色', () => {
  it('透明源 extend 使用画板选定 paper，不重绘第二件商品且不改为白底', async () => {
    const contexts = fakeCanvasContexts(0)
    vi.stubGlobal('Image', FakeImage)
    render(
      <BatchEditor
        {...props({ fill: 'extend', x: 0.5, y: 0.5, zoom: 1, paper: '#112233' })}
      />,
    )
    const target = () =>
      contexts.find((item) => item.canvas.width === 780 && item.canvas.height === 780)?.ctx
    await waitFor(() => expect(target()?.fillRect).toHaveBeenCalled())
    const ctx = target()!
    expect(ctx.fillStyle).toBe('#112233')
    expect(ctx.fillRect).toHaveBeenCalledWith(0, 0, 780, 780)
    // 透明源 drawExtended 只画原图一次，不镜像出第二件商品
    expect(ctx.drawImage).toHaveBeenCalledTimes(1)
    expect((ctx.drawImage as ReturnType<typeof vi.fn>).mock.calls[0]).toHaveLength(5)
    expect(ctx.save).not.toHaveBeenCalled()
  })

  it('不透明照片 extend 仍按既有 5% 镜像延展，背景改用同一 paper 但被照片覆盖', async () => {
    const contexts = fakeCanvasContexts(255)
    vi.stubGlobal('Image', FakeImage)
    render(
      <BatchEditor
        {...props({ fill: 'extend', x: 0.5, y: 0.5, zoom: 1, paper: '#e8e4dc' })}
      />,
    )
    const target = () =>
      contexts.find((item) => item.canvas.width === 780 && item.canvas.height === 780)?.ctx
    await waitFor(() => expect(target()?.fillRect).toHaveBeenCalled())
    const ctx = target()!
    expect(ctx.fillStyle).toBe('#e8e4dc')
    expect(ctx.save).toHaveBeenCalled()
    expect((ctx.drawImage as ReturnType<typeof vi.fn>).mock.calls.length).toBeGreaterThan(1)
  })

  it('cover 的 img 保留原生透明前景并用选定 paper 作底色，不伪造服务器成图', async () => {
    fakeCanvasContexts(0)
    render(
      <BatchEditor
        {...props({ fill: 'cover', x: 0.5, y: 0.5, zoom: 1, paper: '#e8e4dc' })}
      />,
    )
    const proof = document.querySelector('.bt-proof')!
    const image = await waitFor(() => {
      const el = proof.querySelector('img') as HTMLImageElement | null
      expect(el).toBeTruthy()
      return el!
    })
    expect(image.style.backgroundColor).toBe('rgb(232, 228, 220)')
    expect(proof.querySelector('canvas')).toBeNull()
  })
})

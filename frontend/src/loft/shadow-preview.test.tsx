// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Art } from '../event/api'
import { makeScene } from './model'
import { SceneVersionPreview } from './SceneVersionPreview'
import type { Product, Scene } from './api'

const mocks = vi.hoisted(() => ({
  loadArt: vi.fn(),
  paint: vi.fn((...args: unknown[]) => {
    void args
    return { box: { x: 0.2, y: 0.3, w: 0.4, h: 0.5 }, issues: [] }
  }),
}))

vi.mock('./art', () => ({
  loadArt: mocks.loadArt,
  clearArtCache: vi.fn(),
}))
vi.mock('./render', async (origin) => {
  const real = await origin<typeof import('./render')>()
  return { ...real, paint: mocks.paint }
})

const h64 = (seed: string) => {
  let out = ''
  for (let lane = 0; lane < 8; lane++) {
    let h = (2166136261 ^ Math.imul(lane + 1, 0x9e3779b9)) >>> 0
    for (let i = 0; i < seed.length; i++) {
      h ^= seed.charCodeAt(i)
      h = Math.imul(h, 16777619) >>> 0
      h ^= h >>> 13
    }
    out += ((h + lane + seed.length) >>> 0).toString(16).padStart(8, '0')
  }
  return out
}
const id = (n: number) => n.toString(16).padStart(32, '0')
const BG1 = h64('bg1')
const BG2 = h64('bg2')
const OVERLAY = h64('overlay')
const IMAGE = h64('image')

const product: Product = {
  id: id(1),
  sku: 'SKU-01',
  name: '松林香氛礼盒',
  image: IMAGE,
  original: h64('original'),
  shape: 'tall',
  unit: null,
  stamp: '',
  protect: null,
}

function scenes(): { before: Scene; after: Scene } {
  const before = makeScene(BG1, OVERLAY)
  const after = { ...makeScene(BG2, OVERLAY), shade: 0.8 }
  return { before, after }
}

function fullArt(): Art {
  const img = { width: 100, height: 200 } as unknown as HTMLImageElement
  return { [BG1]: img, [BG2]: img, [OVERLAY]: img, [IMAGE]: img } as Art
}

let ctxSpy: ReturnType<typeof vi.spyOn>
beforeEach(() => {
  mocks.paint.mockClear()
  mocks.paint.mockImplementation(() => ({
    box: { x: 0.2, y: 0.3, w: 0.4, h: 0.5 },
    issues: [],
  }))
  mocks.loadArt.mockReset()
  ctxSpy = vi
    .spyOn(HTMLCanvasElement.prototype, 'getContext')
    .mockReturnValue({} as CanvasRenderingContext2D)
})
afterEach(() => {
  ctxSpy.mockRestore()
  cleanup()
})

describe('场景版本前后真实缩略图', () => {
  it('使用真实渲染器绘制两版成片，保留商品、单张覆盖和单张阴影，清晰标版本', () => {
    const { before, after } = scenes()
    const onStatus = vi.fn()
    const pose = { x: 0.42, y: 0.06, s: 0.7 }
    render(
      <SceneVersionPreview
        before={before}
        after={after}
        product={product}
        format="pt"
        override={pose}
        productShade={0.25}
        availableArt={fullArt()}
        beforeLabel="当前布景 · 窗边石台 V1"
        afterLabel="场景库「窗边石台」· V2"
        onStatusChange={onStatus}
      />,
    )
    expect(mocks.loadArt).not.toHaveBeenCalled()
    expect(mocks.paint).toHaveBeenCalledTimes(2)
    const first = mocks.paint.mock.calls[0]
    const second = mocks.paint.mock.calls[1]
    expect(first[1]).toBe(before)
    expect(second[1]).toBe(after)
    for (const call of [first, second]) {
      expect(call[2]).toBe(product)
      expect(call[3]).toBe('pt')
      expect(call[5]).toBe(pose)
      expect(call[6]).toBe(0.25)
    }
    expect(onStatus).toHaveBeenLastCalledWith(true)
    expect(screen.queryByRole('status')).toBeNull()
    expect(screen.getByText('松林香氛礼盒 · SKU-01 · 竖版 3:4')).toBeTruthy()
    expect(screen.getByText('当前布景 · 窗边石台 V1')).toBeTruthy()
    expect(screen.getByText('场景库「窗边石台」· V2')).toBeTruthy()
    expect(screen.getByRole('img', { name: /使用前预览：当前布景/ })).toBeTruthy()
    expect(screen.getByRole('img', { name: /使用后预览：场景库/ })).toBeTruthy()
    expect(screen.getByText('使用前')).toBeTruthy()
    expect(screen.getByText('使用后')).toBeTruthy()
  })

  it('额外素材缺失时先显示生成中并禁用状态，载入完成才就绪；0 阴影有效传入', async () => {
    const { before, after } = scenes()
    const onStatus = vi.fn()
    let resolveArt: ((art: Art) => void) | undefined
    mocks.loadArt.mockImplementation(
      () =>
        new Promise<Art>((resolve) => {
          resolveArt = resolve
        }),
    )
    render(
      <SceneVersionPreview
        before={before}
        after={after}
        product={product}
        format="sq"
        productShade={0}
        availableArt={{}}
        beforeLabel="当前布景 · 未绑定场景库"
        afterLabel="场景库「窗边石台」· V2"
        onStatusChange={onStatus}
      />,
    )
    expect(mocks.loadArt).toHaveBeenCalledTimes(1)
    expect(mocks.loadArt.mock.calls[0][0].sort()).toEqual([BG1, BG2, IMAGE, OVERLAY].sort())
    expect(screen.getByRole('status').textContent).toContain('正在生成两版真实成片预览')
    expect(onStatus).toHaveBeenLastCalledWith(false)
    expect(mocks.paint).not.toHaveBeenCalled()
    await act(async () => resolveArt?.(fullArt()))
    await waitFor(() => expect(mocks.paint).toHaveBeenCalledTimes(2))
    expect(onStatus).toHaveBeenLastCalledWith(true)
    expect(mocks.paint.mock.calls[0][6]).toBe(0)
    expect(screen.queryByRole('status')).toBeNull()
  })

  it('缺素材或绘制失败时明确提示且不就绪，可重试成功', async () => {
    const { before, after } = scenes()
    const onStatus = vi.fn()
    mocks.loadArt.mockRejectedValueOnce(Error('本机找不到这张素材'))
    render(
      <SceneVersionPreview
        before={before}
        after={after}
        product={product}
        format="pt"
        availableArt={{}}
        beforeLabel="当前 V1"
        afterLabel="场景库 V2"
        onStatusChange={onStatus}
      />,
    )
    const alert = await screen.findByRole('alert')
    expect(alert.textContent).toContain('缺少素材')
    expect(alert.textContent).toContain('本机找不到这张素材')
    expect(onStatus).toHaveBeenLastCalledWith(false)
    expect(screen.getAllByText('缺素材').length).toBeGreaterThan(0)
    mocks.loadArt.mockResolvedValueOnce(fullArt())
    fireEvent.click(screen.getByRole('button', { name: /重试/ }))
    await waitFor(() => expect(mocks.paint).toHaveBeenCalledTimes(2))
    expect(onStatus).toHaveBeenLastCalledWith(true)
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('绘制抛错也算失败，不标记就绪', () => {
    const { before, after } = scenes()
    const onStatus = vi.fn()
    mocks.paint.mockImplementationOnce(() => {
      throw Error('画布不可用')
    })
    render(
      <SceneVersionPreview
        before={before}
        after={after}
        product={product}
        format="sq"
        availableArt={fullArt()}
        beforeLabel="当前 V1"
        afterLabel="场景库 V2"
        onStatusChange={onStatus}
      />,
    )
    expect(screen.getByRole('alert').textContent).toContain('预览生成失败')
    expect(onStatus).toHaveBeenLastCalledWith(false)
  })
  it('画布上下文不可用时明确失败且不就绪，恢复上下文后重试可成功', async () => {
    const { before, after } = scenes()
    const onStatus = vi.fn()
    ctxSpy.mockReturnValueOnce(null)
    render(
      <SceneVersionPreview
        before={before}
        after={after}
        product={product}
        format="sq"
        availableArt={fullArt()}
        beforeLabel="当前 V1"
        afterLabel="场景库 V2"
        onStatusChange={onStatus}
      />,
    )
    const alert = screen.getByRole('alert')
    expect(alert.textContent).toContain('预览生成失败')
    expect(alert.textContent).toContain('无法创建预览画布上下文')
    expect(mocks.paint).not.toHaveBeenCalled()
    expect(onStatus).toHaveBeenLastCalledWith(false)
    fireEvent.click(screen.getByRole('button', { name: /重试/ }))
    await waitFor(() => expect(mocks.paint).toHaveBeenCalledTimes(2))
    expect(onStatus).toHaveBeenLastCalledWith(true)
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('getContext 抛错也明确失败，不静默放行', () => {
    const { before, after } = scenes()
    const onStatus = vi.fn()
    ctxSpy.mockImplementationOnce(() => {
      throw Error('画布上下文被禁用')
    })
    render(
      <SceneVersionPreview
        before={before}
        after={after}
        product={product}
        format="pt"
        availableArt={fullArt()}
        beforeLabel="当前 V1"
        afterLabel="场景库 V2"
        onStatusChange={onStatus}
      />,
    )
    const alert = screen.getByRole('alert')
    expect(alert.textContent).toContain('预览生成失败')
    expect(alert.textContent).toContain('画布上下文被禁用')
    expect(mocks.paint).not.toHaveBeenCalled()
    expect(onStatus).toHaveBeenLastCalledWith(false)
  })
})

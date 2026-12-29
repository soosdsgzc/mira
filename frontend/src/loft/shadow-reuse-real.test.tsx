// @vitest-environment jsdom
import { createHash } from 'node:crypto'
import { act, cleanup, renderHook, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Art } from '../event/api'
import {
  activeSlots,
  loftApi,
  type Design,
  type Format,
  type LoftState,
  type Pose,
  type Product,
} from './api'
import { makeScene } from './model'
import { designFingerprint, productShadeOf, slotFingerprint } from './state'
import { slotFingerprintMap, type LoftBoot } from './boot'
import { useLoft } from './useLoft'

const mocks = vi.hoisted(() => ({
  renderProof: vi.fn(),
  revokeProof: vi.fn(),
  mediaPath: vi.fn(),
  loadArt: vi.fn(),
  clearArtCache: vi.fn(),
}))

vi.mock('./proofs', () => ({
  renderProof: mocks.renderProof,
  revokeProof: mocks.revokeProof,
}))
vi.mock('./art', () => ({ loadArt: mocks.loadArt, clearArtCache: mocks.clearArtCache }))
vi.mock('../event/api', async (origin) => {
  const real = await origin<typeof import('../event/api')>()
  return { ...real, mediaPath: mocks.mediaPath }
})

const digest = async (bytes: Uint8Array) =>
  createHash('sha256').update(bytes).digest('hex')
const id = (n: number) => n.toString(16).padStart(32, '0')
const BG = createHash('sha256').update('real-bg').digest('hex')
const OVERLAY = createHash('sha256').update('real-overlay').digest('hex')

function jpeg(width: number, height: number): Uint8Array {
  return new Uint8Array([
    0xff, 0xd8, 0xff, 0xc0, 0x00, 0x11, 0x08,
    (height >> 8) & 0xff, height & 0xff,
    (width >> 8) & 0xff, width & 0xff,
    0x03, 0x01, 0x22, 0x00, 0x02, 0x11, 0x01, 0x03, 0x11, 0x01, 0xff, 0xd9,
  ])
}
function blobOf(bytes: Uint8Array) {
  return new Blob([bytes.slice().buffer as ArrayBuffer], { type: 'image/jpeg' })
}

const product: Product = {
  id: id(1),
  sku: 'SKU-1',
  name: '商品 1',
  image: createHash('sha256').update('real-image').digest('hex'),
  original: createHash('sha256').update('real-original').digest('hex'),
  shape: 'tall',
  unit: null,
  stamp: '',
  protect: null,
}
function design(): Design {
  return {
    name: '真实验证集成',
    scene: makeScene(BG, OVERLAY),
    products: [product],
    overrides: {},
    samples: [product.id],
    expanded: true,
    libraryId: null,
    libraryRevision: 0,
  }
}
function stateFor(d: Design, approved: Record<string, string>): LoftState {
  return {
    id: id(9),
    revision: 1,
    updated: '2026-12-29T10:00:00Z',
    design: structuredClone(d),
    signatures: Object.fromEntries(
      activeSlots(d).map((view) => [
        view.slot,
        createHash('sha256').update(view.slot).digest('hex'),
      ]),
    ),
    approved,
    changed: activeSlots(d).map((view) => view.slot),
    last: null,
  }
}
function bootFor(d: Design, state: LoftState): LoftBoot {
  return {
    uid: id(9),
    design: structuredClone(d),
    state,
    savedFingerprint: designFingerprint(d),
    savedSlots: slotFingerprintMap(d),
    recoveredDraft: false,
    warning: '',
    conflict: null,
  }
}
type RenderInput = {
  slot: string
  scene: Design['scene']
  product: Product
  format: Format
  override?: Pose
  productShade?: number
  art: Art
}

beforeEach(() => {
  localStorage.clear()
  mocks.renderProof.mockReset()
  mocks.revokeProof.mockReset()
  mocks.mediaPath.mockReset()
  mocks.loadArt.mockReset()
  mocks.loadArt.mockImplementation(async (hashes: (string | null | undefined)[]) => {
    const art: Art = {}
    for (const hash of hashes) {
      if (hash) art[hash] = { width: 100, height: 200 } as unknown as HTMLImageElement
    }
    return art
  })
  mocks.renderProof.mockImplementation(async (input: RenderInput) => {
    const fp = slotFingerprint(
      input.scene,
      input.product,
      input.format,
      input.override,
      input.productShade,
    )
    return {
      slot: input.slot,
      fingerprint: fp,
      hash: createHash('sha256').update('fresh:' + input.slot + fp).digest('hex'),
      blob: blobOf(jpeg(1080, input.format === 'pt' ? 1440 : 1080)),
      url: 'blob:fresh:' + input.slot,
      box: { x: 0.2, y: 0.3, w: 0.4, h: 0.5 },
      issues: [],
      width: 1080,
      height: input.format === 'pt' ? 1440 : 1080,
    }
  })
  vi.spyOn(loftApi, 'sets').mockResolvedValue([])
})
afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  localStorage.clear()
})

describe('useLoft 与真实批准文件校验链路', () => {
  it('真实读取原字节、校验 SHA256/JPEG 尺寸后复用，缺文件则明确失败且不自动重绘；重试重绘可恢复', async () => {
    const d = design()
    const views = activeSlots(d)
    const jpegs = new Map<Format, Uint8Array>([
      ['sq', jpeg(1080, 1080)],
      ['pt', jpeg(1080, 1440)],
    ])
    const approved: Record<string, string> = {}
    const blobs = new Map<string, Blob>()
    for (const view of views) {
      const bytes = jpegs.get(view.format)!
      const hash = await digest(bytes)
      approved[view.slot] = hash
      blobs.set(hash, blobOf(bytes))
    }
    mocks.mediaPath.mockImplementation(async (requested: string) => {
      const blob = blobs.get(requested)
      if (blob) return blob
      throw Error('404 缺少' + requested)
    })
    const state = stateFor(d, approved)
    const { result } = renderHook(() => useLoft(bootFor(d, state)))
    act(() => result.current.setCenterMode('review'))
    await waitFor(() =>
      expect(views.every((view) => result.current.proofs[view.slot]?.status === 'ready')).toBe(
        true,
      ),
    )
    expect(mocks.renderProof).not.toHaveBeenCalled()
    for (const view of views) {
      expect(mocks.mediaPath).toHaveBeenCalledWith(approved[view.slot])
      expect(result.current.proofs[view.slot].proof?.hash).toBe(approved[view.slot])
      expect(result.current.proofs[view.slot].proof?.width).toBe(1080)
      expect(result.current.proofs[view.slot].proof?.height).toBe(
        view.format === 'pt' ? 1440 : 1080,
      )
      expect(result.current.proofs[view.slot].proof?.fingerprint).toBe(
        slotFingerprint(
          d.scene,
          view.product,
          view.format,
          view.override,
          productShadeOf(d, view.slot),
        ),
      )
      expect(result.current.slotStatusOf(view).approved).toBe(true)
    }
    expect(result.current.approvedCount).toBe(views.length)
  })

  it('原批准文件缺失时真实校验失败并标错误，重试才走新成片且不复用', async () => {
    const d = design()
    const views = activeSlots(d)
    const approved = Object.fromEntries(
      views.map((view) => [
        view.slot,
        createHash('sha256').update('missing:' + view.slot).digest('hex'),
      ]),
    )
    const state = stateFor(d, approved)
    mocks.mediaPath.mockRejectedValue(Error('本机找不到原批准成片'))
    const { result } = renderHook(() => useLoft(bootFor(d, state)))
    act(() => result.current.setCenterMode('review'))
    await waitFor(() =>
      expect(views.every((view) => result.current.proofs[view.slot]?.status === 'failed')).toBe(
        true,
      ),
    )
    expect(mocks.renderProof).not.toHaveBeenCalled()
    expect(result.current.proofs[views[0].slot].error).toContain('已通过的成片无法读取')
    expect(result.current.proofs[views[0].slot].error).toContain('本机找不到原批准成片')
    expect(result.current.slotStatusOf(views[0]).approved).toBe(false)
    expect(result.current.approvedCount).toBe(0)
    act(() => result.current.proofRetry())
    await waitFor(() =>
      expect(views.every((view) => result.current.proofs[view.slot]?.status === 'ready')).toBe(
        true,
      ),
    )
    expect(mocks.renderProof).toHaveBeenCalledTimes(views.length)
    for (const view of views) {
      expect(result.current.slotStatusOf(view).approved).toBe(false)
      expect(mocks.mediaPath.mock.calls.filter((call) => call[0] === approved[view.slot]))
        .toHaveLength(1)
    }
  })
})

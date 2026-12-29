// @vitest-environment jsdom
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
  type Scene,
} from './api'
import { makeScene } from './model'
import { designFingerprint, productShadeOf, slotFingerprint } from './state'
import { slotFingerprintMap, type LoftBoot } from './boot'
import { useLoft } from './useLoft'

const mocks = vi.hoisted(() => ({
  renderProof: vi.fn(),
  revokeProof: vi.fn(),
  loadApprovedProof: vi.fn(),
  loadArt: vi.fn(),
  clearArtCache: vi.fn(),
}))

vi.mock('./proofs', () => ({
  renderProof: mocks.renderProof,
  revokeProof: mocks.revokeProof,
}))
vi.mock('./approvedProof', () => ({
  loadApprovedProof: mocks.loadApprovedProof,
}))
vi.mock('./art', () => ({
  loadArt: mocks.loadArt,
  clearArtCache: mocks.clearArtCache,
}))

function h64(seed: string) {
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
const BG = h64('bg')
const OVERLAY = h64('overlay')

type ProofInput = {
  slot: string
  scene: Scene
  product: Product
  format: Format
  override?: Pose
  productShade?: number
  art?: Art
  hash?: string
}

function product(n: number, shape: Product['shape'] = 'tall'): Product {
  return {
    id: id(n),
    sku: 'SKU-' + n,
    name: '商品 ' + n,
    image: h64('image' + n),
    original: h64('original' + n),
    shape,
    unit: null,
    stamp: '',
    protect: null,
  }
}

function baseDesign(count = 2): Design {
  const products = Array.from({ length: count }, (_, i) =>
    product(i + 1, i === 0 ? 'tall' : 'jar'),
  )
  return {
    name: '复用测试',
    scene: makeScene(BG, OVERLAY),
    products,
    overrides: {},
    samples: products.map((p) => p.id),
    expanded: true,
    libraryId: null,
    libraryRevision: 0,
  }
}

function fpOf(design: Design, slot: string) {
  const view = activeSlots(design).find((item) => item.slot === slot)!
  return slotFingerprint(
    design.scene,
    view.product,
    view.format,
    view.override,
    productShadeOf(design, slot),
  )
}

function proofHashOf(design: Design, slot: string) {
  return h64('approved:' + slot + ':' + fpOf(design, slot))
}

function approvedAll(design: Design) {
  const approved: Record<string, string> = {}
  for (const view of activeSlots(design)) approved[view.slot] = proofHashOf(design, view.slot)
  return approved
}

function stateFor(design: Design, revision = 1, approved: Record<string, string> = {}): LoftState {
  return {
    id: id(9),
    revision,
    updated: '2026-12-29T10:00:00Z',
    design: structuredClone(design),
    signatures: Object.fromEntries(
      activeSlots(design).map((view) => [view.slot, proofHashOf(design, view.slot)]),
    ),
    approved: { ...approved },
    changed: activeSlots(design).map((view) => view.slot),
    last: null,
  }
}

function bootFor(
  design: Design,
  state: LoftState | null = null,
  savedDesign: Design = design,
): LoftBoot {
  return {
    uid: id(9),
    design: structuredClone(design),
    state,
    savedFingerprint: designFingerprint(savedDesign),
    savedSlots: slotFingerprintMap(savedDesign),
    recoveredDraft: false,
    warning: '',
    conflict: null,
  }
}

beforeEach(() => {
  localStorage.clear()
  mocks.renderProof.mockReset()
  mocks.revokeProof.mockReset()
  mocks.loadApprovedProof.mockReset()
  mocks.loadArt.mockReset()
  mocks.clearArtCache.mockReset()
  mocks.loadArt.mockImplementation(async (hashes: (string | null | undefined)[]) => {
    const art: Art = {}
    for (const hash of hashes) {
      if (hash) art[hash] = { width: 100, height: 200 } as unknown as HTMLImageElement
    }
    return art
  })
  mocks.loadApprovedProof.mockImplementation(async (input: ProofInput) => {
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
      hash: input.hash!,
      blob: new Blob(['approved-jpeg'], { type: 'image/jpeg' }),
      url: 'blob:approved:' + input.slot,
      box: { x: 0.2, y: 0.3, w: 0.4, h: 0.5 },
      issues: [],
      width: 1080,
      height: input.format === 'pt' ? 1440 : 1080,
    }
  })
  mocks.renderProof.mockImplementation(async (input: ProofInput) => {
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
      hash: h64('fresh:' + input.slot + ':' + fp),
      blob: new Blob(['fresh-jpeg'], { type: 'image/jpeg' }),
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

describe('重开已批准摄影棚：直接读取已批准 JPEG', () => {
  it('未改且已批准的槽位逐张复用原字节，不重绘不重新 stage，撤销缓存正确回收', async () => {
    const design = baseDesign(2)
    const views = activeSlots(design)
    const approved = approvedAll(design)
    const state = stateFor(design, 1, approved)
    const { result, unmount } = renderHook(() => useLoft(bootFor(design, state)))
    act(() => result.current.setCenterMode('review'))
    await waitFor(() =>
      expect(views.every((view) => result.current.proofs[view.slot]?.status === 'ready')).toBe(
        true,
      ),
    )
    expect(mocks.renderProof).not.toHaveBeenCalled()
    expect(mocks.loadApprovedProof).toHaveBeenCalledTimes(views.length)
    const reused = new Map(
      mocks.loadApprovedProof.mock.calls.map((call) => [call[0].slot, call[0] as ProofInput]),
    )
    for (const view of views) {
      const input = reused.get(view.slot)!
      expect(input.hash).toBe(approved[view.slot])
      expect(input.scene).toBe(result.current.design.scene)
      expect(input.product).toEqual(view.product)
      expect(input.format).toBe(view.format)
      expect(input.override).toEqual(view.override)
      expect(input.productShade).toBe(productShadeOf(design, view.slot))
      expect(result.current.proofs[view.slot].proof?.hash).toBe(approved[view.slot])
      expect(result.current.proofs[view.slot].proof?.url).toBe('blob:approved:' + view.slot)
      expect(result.current.slotStatusOf(view).approved).toBe(true)
    }
    expect(result.current.approvedCount).toBe(views.length)

    // 改一张后旧缓存 URL 回收，只对变化的一张走新成片。
    const slot0 = views[0].slot
    const oldProof = result.current.proofs[slot0].proof!
    act(() => result.current.editProductShade(0.3))
    await waitFor(() => expect(mocks.renderProof).toHaveBeenCalledTimes(1))
    await waitFor(() => expect(result.current.proofs[slot0]?.status).toBe('ready'))
    expect(mocks.revokeProof).toHaveBeenCalledWith(oldProof)
    expect(mocks.renderProof.mock.calls[0][0].slot).toBe(slot0)
    expect(mocks.renderProof.mock.calls[0][0].productShade).toBe(0.3)
    expect(result.current.slotStatusOf(views[1]).approved).toBe(true)

    const latest = result.current.proofs
    unmount()
    for (const view of views) {
      const proof = latest[view.slot]?.proof
      if (proof) expect(mocks.revokeProof).toHaveBeenCalledWith(proof)
    }
  })

  it('真实素材路径变化（背景指纹不同）时不用旧批准，全部重新生成并标需复审', async () => {
    const savedDesign = baseDesign(2)
    const dirty = structuredClone(savedDesign)
    dirty.scene.background = h64('new-background')
    const approved = approvedAll(savedDesign)
    const state = stateFor(savedDesign, 1, approved)
    const { result } = renderHook(() => useLoft(bootFor(dirty, state, savedDesign)))
    act(() => result.current.setCenterMode('review'))
    const views = activeSlots(dirty)
    await waitFor(() =>
      expect(views.every((view) => result.current.proofs[view.slot]?.status === 'ready')).toBe(
        true,
      ),
    )
    expect(mocks.loadApprovedProof).not.toHaveBeenCalled()
    expect(mocks.renderProof).toHaveBeenCalledTimes(views.length)
    for (const view of views) {
      expect(result.current.slotStatusOf(view).edited).toBe(true)
      expect(result.current.slotStatusOf(view).approved).toBe(false)
    }
    expect(result.current.approvedCount).toBe(0)
  })

  it('单张阴影改动只让该槽位跳过旧批准，其余槽位继续复用', async () => {
    const savedDesign = baseDesign(2)
    const dirty = structuredClone(savedDesign)
    const views = activeSlots(dirty)
    const slot0 = views[0].slot
    dirty.shadows = { [slot0]: 0.4 }
    const approved = approvedAll(savedDesign)
    const state = stateFor(savedDesign, 1, approved)
    const { result } = renderHook(() => useLoft(bootFor(dirty, state, savedDesign)))
    act(() => result.current.setCenterMode('review'))
    await waitFor(() =>
      expect(views.every((view) => result.current.proofs[view.slot]?.status === 'ready')).toBe(
        true,
      ),
    )
    const reusedSlots = mocks.loadApprovedProof.mock.calls.map((call) => call[0].slot)
    expect(reusedSlots).not.toContain(slot0)
    expect(reusedSlots).toHaveLength(views.length - 1)
    expect(mocks.renderProof).toHaveBeenCalledTimes(1)
    expect(mocks.renderProof.mock.calls[0][0].slot).toBe(slot0)
    expect(mocks.renderProof.mock.calls[0][0].productShade).toBe(0.4)
    expect(result.current.slotStatusOf(views[0]).staleApproval).toBe(true)
    expect(result.current.slotStatusOf(views[0]).approved).toBe(false)
    expect(result.current.slotStatusOf(views[1]).approved).toBe(true)
  })

  it('已撤回审批的槽位不复用旧文件，其余槽位复用，未批槽重绘', async () => {
    const design = baseDesign(2)
    const views = activeSlots(design)
    const approved = approvedAll(design)
    const revokedSlot = views[0].slot
    delete approved[revokedSlot]
    const state = stateFor(design, 1, approved)
    const { result } = renderHook(() => useLoft(bootFor(design, state)))
    act(() => result.current.setCenterMode('review'))
    await waitFor(() =>
      expect(views.every((view) => result.current.proofs[view.slot]?.status === 'ready')).toBe(
        true,
      ),
    )
    const reusedSlots = mocks.loadApprovedProof.mock.calls.map((call) => call[0].slot)
    expect(reusedSlots).not.toContain(revokedSlot)
    expect(reusedSlots).toHaveLength(views.length - 1)
    expect(mocks.renderProof).toHaveBeenCalledTimes(1)
    expect(mocks.renderProof.mock.calls[0][0].slot).toBe(revokedSlot)
    expect(result.current.slotStatusOf(views[0]).approved).toBe(false)
    expect(result.current.slotStatusOf(views[1]).approved).toBe(true)
  })
})

describe('丢档与失败：明确报错、重试需重新确认、审批后恢复', () => {
  it('批准文件缺失不静默回退；重试重新生成即使 hash 相同仍须重新确认，审批后恢复', async () => {
    const design = baseDesign(2)
    const views = activeSlots(design)
    const slot0 = views[0].slot
    const approved = approvedAll(design)
    const state = stateFor(design, 1, approved)
    mocks.loadApprovedProof.mockImplementation(async (input: ProofInput) => {
      if (input.slot === slot0) throw Error('原批准成片文件缺失或为空')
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
        hash: input.hash!,
        blob: new Blob(['approved-jpeg'], { type: 'image/jpeg' }),
        url: 'blob:approved:' + input.slot,
        box: { x: 0.2, y: 0.3, w: 0.4, h: 0.5 },
        issues: [],
        width: 1080,
        height: input.format === 'pt' ? 1440 : 1080,
      }
    })
    let server = state
    vi.spyOn(loftApi, 'save').mockImplementation(async (_uid, revision, next) => {
      server = stateFor(next, revision + 1, server.approved)
      return server
    })
    const reviewSpy = vi.spyOn(loftApi, 'review').mockImplementation(
      async (_uid, revision, proofs) => {
        server = stateFor(server.design, revision + 1, { ...server.approved, ...proofs })
        return server
      },
    )
    const { result, unmount } = renderHook(() => useLoft(bootFor(design, state)))
    act(() => result.current.setCenterMode('review'))
    await waitFor(() => expect(result.current.proofs[slot0]?.status).toBe('failed'))
    expect(mocks.renderProof).not.toHaveBeenCalled()
    const failedText = result.current.proofs[slot0].error || ''
    expect(failedText).toContain('已通过的成片无法读取')
    expect(failedText).toContain('缺失')
    expect(failedText).toContain('点『重试』重新生成，再复审这一张')
    expect(failedText.match(/重新生成/g)).toHaveLength(1)
    expect(failedText).not.toContain('重审')
    expect(result.current.slotStatusOf(views[0]).approved).toBe(false)
    expect(result.current.slotStatusOf(views[1]).approved).toBe(true)
    expect(result.current.approvedCount).toBe(views.length - 1)
    // 其余槽位复用完成
    await waitFor(() =>
      expect(views.slice(1).every((view) => result.current.proofs[view.slot]?.status === 'ready')).toBe(
        true,
      ),
    )

    // 重试跳过复用，重新绘制；即便新成片 hash 与原批准相同，也不静默恢复已通过。
    mocks.renderProof.mockImplementation(async (input: ProofInput) => {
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
        hash: approved[input.slot],
        blob: new Blob(['fresh-same-hash'], { type: 'image/jpeg' }),
        url: 'blob:fresh:' + input.slot,
        box: { x: 0.2, y: 0.3, w: 0.4, h: 0.5 },
        issues: [],
        width: 1080,
        height: input.format === 'pt' ? 1440 : 1080,
      }
    })
    act(() => result.current.proofRetry())
    await waitFor(() => expect(result.current.proofs[slot0]?.status).toBe('ready'))
    expect(mocks.renderProof).toHaveBeenCalledTimes(1)
    expect(mocks.renderProof.mock.calls[0][0].slot).toBe(slot0)
    expect(mocks.loadApprovedProof.mock.calls.filter((call) => call[0].slot === slot0)).toHaveLength(1)
    expect(result.current.proofs[slot0].proof?.hash).toBe(approved[slot0])
    expect(result.current.slotStatusOf(views[0]).approved).toBe(false)
    expect(result.current.approvedCount).toBe(views.length - 1)

    await act(async () => {
      await result.current.approveSlots([slot0])
    })
    await waitFor(() => expect(result.current.slotStatusOf(views[0]).approved).toBe(true))
    expect(reviewSpy).toHaveBeenCalledTimes(1)
    expect((reviewSpy.mock.calls[0][2] as Record<string, string>)[slot0]).toBe(approved[slot0])
    expect(result.current.approvedCount).toBe(views.length)
    expect(result.current.slotStatusOf(views[0]).staleApproval).toBe(false)
    unmount()
  })

  it('重试生成仍失败时保留明确错误，不吞掉缺图', async () => {
    const design = baseDesign(2)
    const views = activeSlots(design)
    const approved = approvedAll(design)
    const state = stateFor(design, 1, approved)
    mocks.loadApprovedProof.mockRejectedValue(Error('原批准成片文件缺失或为空'))
    const { result } = renderHook(() => useLoft(bootFor(design, state)))
    act(() => result.current.setCenterMode('review'))
    await waitFor(() =>
      expect(views.every((view) => result.current.proofs[view.slot]?.status === 'failed')).toBe(
        true,
      ),
    )
    mocks.renderProof.mockRejectedValue(Error('素材缺失：前景图片 /overlay.png'))
    act(() => result.current.proofRetry())
    await waitFor(() =>
      expect(result.current.proofs[views[0].slot]?.error).toContain('素材缺失'),
    )
    expect(result.current.proofs[views[0].slot]?.status).toBe('failed')
    expect(result.current.slotStatusOf(views[0]).approved).toBe(false)
    expect(result.current.approvedCount).toBe(0)
  })
})

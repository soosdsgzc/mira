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
import {
  designFingerprint,
  productShadeOf,
  slotFingerprint,
} from './state'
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

function baseDesign(withOverlay = true, count = 2): Design {
  const products = Array.from({ length: count }, (_, i) =>
    product(i + 1, i === 0 ? 'tall' : 'jar'),
  )
  return {
    name: '阴影流转',
    scene: makeScene(BG, withOverlay ? OVERLAY : null),
    products,
    overrides: {},
    samples: products.map((p) => p.id),
    expanded: true,
    libraryId: null,
    libraryRevision: 0,
  }
}

function proofHash(design: Design, slot: string) {
  const view = activeSlots(design).find((item) => item.slot === slot)!
  const fp = slotFingerprint(
    design.scene,
    view.product,
    view.format,
    view.override,
    productShadeOf(design, slot),
  )
  return h64(slot + fp)
}

function stateFor(design: Design, revision = 1, approved: Record<string, string> = {}): LoftState {
  return {
    id: id(9),
    revision,
    updated: '2026-12-29T10:00:00Z',
    design: structuredClone(design),
    signatures: Object.fromEntries(
      activeSlots(design).map((view) => [view.slot, proofHash(design, view.slot)]),
    ),
    approved: { ...approved },
    changed: activeSlots(design).map((view) => view.slot),
    last: null,
  }
}

function bootFor(design: Design, state: LoftState | null = null): LoftBoot {
  return {
    uid: id(9),
    design: structuredClone(design),
    state,
    savedFingerprint: designFingerprint(design),
    savedSlots: slotFingerprintMap(design),
    recoveredDraft: false,
    warning: '',
    conflict: null,
  }
}

beforeEach(() => {
  localStorage.clear()
  mocks.renderProof.mockReset()
  mocks.revokeProof.mockReset()
  mocks.loadArt.mockReset()
  mocks.loadArt.mockImplementation(async (hashes: (string | null | undefined)[]) => {
    const art: Art = {}
    for (const hash of hashes) {
      if (hash) art[hash] = { width: 100, height: 200 } as unknown as HTMLImageElement
    }
    return art
  })
  mocks.renderProof.mockImplementation(
    async (input: {
      slot: string
      scene: Scene
      product: Product
      format: Format
      override?: Pose
      productShade?: number
    }) => {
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
      hash: h64(input.slot + fp),
      blob: new Blob(['jpeg'], { type: 'image/jpeg' }),
      url: '',
      box: { x: 0.2, y: 0.3, w: 0.4, h: 0.5 },
      issues: [],
      width: 1080,
      height: input.format === 'pt' ? 1440 : 1080,
      }
    },
  )
  mocks.loadApprovedProof.mockReset()
  mocks.loadApprovedProof.mockImplementation(
    async (input: {
      slot: string
      scene: Scene
      product: Product
      format: Format
      override?: Pose
      productShade?: number
      hash: string
    }) => {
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
        hash: input.hash,
        blob: new Blob(['approved-jpeg'], { type: 'image/jpeg' }),
        url: 'blob:approved-' + input.slot,
        box: { x: 0.2, y: 0.3, w: 0.4, h: 0.5 },
        issues: [],
        width: 1080,
        height: input.format === 'pt' ? 1440 : 1080,
      }
    },
  )
})

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  localStorage.clear()
})

describe('单张阴影：撤销、重置、保存重开与切画幅', () => {
  it('只改当前槽位，可撤销重做和清零，空 map 恢复不脏，保存重开保留', async () => {
    const design = baseDesign(true, 2)
    const views = activeSlots(design)
    const slotSq = views[0].slot
    const slotPt = views[1].slot
    const setsSpy = vi.spyOn(loftApi, 'sets').mockResolvedValue([])
    expect(setsSpy).toBeTruthy()
    const savedDesigns: Design[] = []
    vi.spyOn(loftApi, 'save').mockImplementation(async (_uid, revision, next) => {
      savedDesigns.push(structuredClone(next))
      return stateFor(next, revision + 1)
    })
    const { result, unmount } = renderHook(() => useLoft(bootFor(design)))
    expect(result.current.currentView?.slot).toBe(slotSq)
    expect(result.current.dirty).toBe(false)
    expect(productShadeOf(result.current.design, slotSq)).toBeUndefined()

    act(() => result.current.editProductShade(0.25))
    expect(result.current.design.shadows).toEqual({ [slotSq]: 0.25 })
    expect(result.current.dirty).toBe(true)
    expect(result.current.design.scene.shade).toBe(design.scene.shade)
    expect(result.current.design.overrides).toEqual({})
    expect(result.current.canUndo).toBe(true)

    // 切换画幅：另一槽位独立，0 是有效值而不是清除。
    act(() => result.current.setSelectedSlot(slotPt))
    expect(productShadeOf(result.current.design, slotPt)).toBeUndefined()
    act(() => result.current.editProductShade(0))
    expect(result.current.design.shadows).toEqual({ [slotSq]: 0.25, [slotPt]: 0 })
    expect(productShadeOf(result.current.design, slotPt)).toBe(0)

    act(() => result.current.undo())
    expect(result.current.design.shadows).toEqual({ [slotSq]: 0.25 })
    expect(result.current.canRedo).toBe(true)
    act(() => result.current.redo())
    expect(result.current.design.shadows).toEqual({ [slotSq]: 0.25, [slotPt]: 0 })

    // 清零两张后回到空 map，不应误报未保存。
    act(() => result.current.setSelectedSlot(slotSq))
    act(() => result.current.editProductShade(null))
    act(() => result.current.setSelectedSlot(slotPt))
    act(() => result.current.editProductShade(null))
    expect(result.current.design.shadows).toEqual({})
    expect(result.current.dirty).toBe(false)

    // 重新设置并保存，请求携带单张阴影；重开读取同一设计与指纹。
    act(() => result.current.setSelectedSlot(slotSq))
    act(() => result.current.editProductShade(0.3))
    await act(async () => {
      const ok = await result.current.saveNow()
      expect(ok).toBe(true)
    })
    expect(savedDesigns).toHaveLength(1)
    expect(savedDesigns[0].shadows).toEqual({ [slotSq]: 0.3 })
    expect(savedDesigns[0].scene.shade).toBe(design.scene.shade)
    expect(result.current.dirty).toBe(false)
    unmount()

    const reopened = bootFor(savedDesigns[0], stateFor(savedDesigns[0], 2))
    const second = renderHook(() => useLoft(reopened))
    expect(second.result.current.design.shadows).toEqual({ [slotSq]: 0.3 })
    expect(second.result.current.dirty).toBe(false)
    expect(productShadeOf(second.result.current.design, slotSq)).toBe(0.3)
    expect(productShadeOf(second.result.current.design, slotPt)).toBeUndefined()
    second.unmount()
  })

  it('删除商品会移除该款两个槽位的单张阴影，撤销可恢复', () => {
    const design = baseDesign(false, 2)
    const slot0Sq = id(1) + '-sq'
    const slot0Pt = id(1) + '-pt'
    const slot1Sq = id(2) + '-sq'
    design.shadows = { [slot0Sq]: 0.2, [slot0Pt]: 0, [slot1Sq]: 0.7 }
    vi.spyOn(loftApi, 'sets').mockResolvedValue([])
    const { result } = renderHook(() => useLoft(bootFor(design)))
    act(() => result.current.removeProduct(id(1)))
    expect(result.current.design.shadows).toEqual({ [slot1Sq]: 0.7 })
    expect(result.current.design.products.map((p) => p.id)).toEqual([id(2)])
    expect(result.current.canUndo).toBe(true)
    act(() => result.current.undo())
    expect(result.current.design.shadows).toEqual({
      [slot0Sq]: 0.2,
      [slot0Pt]: 0,
      [slot1Sq]: 0.7,
    })
  })
})

describe('单张阴影：成片重算、审批与只影响单张', () => {
  it('改一张阴影只重算 1 张成片并仅清除该张审批', async () => {
    const design = baseDesign(true, 2)
    const views = activeSlots(design)
    const slot0 = views[0].slot
    const slot1 = views[1].slot
    const approved: Record<string, string> = {}
    for (const view of views) approved[view.slot] = proofHash(design, view.slot)
    let serverState = stateFor(design, 1, approved)
    vi.spyOn(loftApi, 'sets').mockResolvedValue([])
    vi.spyOn(loftApi, 'save').mockImplementation(async (_uid, revision, next) => {
      serverState = stateFor(next, revision + 1, serverState.approved)
      return serverState
    })
    const reviewSpy = vi.spyOn(loftApi, 'review').mockImplementation(
      async (_uid, revision, proofs) => {
        const merged = { ...serverState.approved, ...proofs }
        serverState = stateFor(serverState.design, revision + 1, merged)
        return serverState
      },
    )
    const { result } = renderHook(() => useLoft(bootFor(design, serverState)))
    act(() => result.current.setCenterMode('review'))
    await waitFor(() =>
      expect(views.every((view) => result.current.proofs[view.slot]?.status === 'ready')).toBe(
        true,
      ),
    )
    await waitFor(() =>
      expect(views.every((view) => result.current.slotStatusOf(view).approved)).toBe(true),
    )
    // 重开未改且有审批：直接复用已批准 JPEG，不重绘也不重新 stage。
    expect(mocks.renderProof).not.toHaveBeenCalled()
    expect(mocks.loadApprovedProof).toHaveBeenCalledTimes(views.length)
    const approvedSlots = new Set(
      mocks.loadApprovedProof.mock.calls.map((call) => call[0].slot),
    )
    expect(approvedSlots).toEqual(new Set(views.map((view) => view.slot)))
    const otherFingerprint = result.current.proofs[slot1].fingerprint

    act(() => result.current.setSelectedSlot(slot0))
    act(() => result.current.editProductShade(0.12))
    await waitFor(() =>
      expect(result.current.proofs[slot0]?.fingerprint).toBe(
        slotFingerprint(
          result.current.design.scene,
          views[0].product,
          views[0].format,
          views[0].override,
          0.12,
        ),
      ),
    )
    await waitFor(() => expect(result.current.proofs[slot0]?.status).toBe('ready'))
    expect(mocks.renderProof).toHaveBeenCalledTimes(1)
    const newCalls = mocks.renderProof.mock.calls
    expect(newCalls[0][0].slot).toBe(slot0)
    expect(newCalls[0][0].productShade).toBe(0.12)
    expect(result.current.proofs[slot1].fingerprint).toBe(otherFingerprint)
    expect(result.current.slotStatusOf(views[0]).edited).toBe(true)
    expect(result.current.slotStatusOf(views[0]).approved).toBe(false)
    expect(result.current.slotStatusOf(views[0]).staleApproval).toBe(true)
    expect(result.current.slotStatusOf(views[1]).edited).toBe(false)
    expect(result.current.slotStatusOf(views[1]).approved).toBe(true)

    // 提交审批只带这张新成片，其余 3 张沿用原审批。
    const newProofHash = result.current.proofs[slot0].proof!.hash
    const oldOtherHash = approved[slot1]
    await act(async () => {
      await result.current.approveSlots([slot0])
    })
    await waitFor(() => expect(reviewSpy).toHaveBeenCalled())
    const reviewArgs = reviewSpy.mock.calls.at(-1)!
    expect(Object.keys(reviewArgs[2])).toEqual([slot0])
    expect(reviewArgs[2][slot0]).toBe(newProofHash)
    expect(reviewArgs[3]).toEqual([])
    expect(result.current.server?.approved[slot0]).toBe(newProofHash)
    expect(result.current.server?.approved[slot1]).toBe(oldOtherHash)
  })
})

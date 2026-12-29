// @vitest-environment jsdom
import { cleanup, render, renderHook, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Art } from '../event/api'
import {
  kitDiff,
  loftApi,
  type Design,
  type LoftKit,
  type Product,
  type Scene,
} from './api'
import { makeScene } from './model'
import { designFingerprint } from './state'
import { slotFingerprintMap, type LoftBoot } from './boot'
import { useLoft } from './useLoft'
import { SceneLibraryPanel } from './Panels'
import type { LoftController } from './useLoft'

const mocks = vi.hoisted(() => ({
  loadArt: vi.fn(),
  clearArtCache: vi.fn(),
  renderProof: vi.fn(),
  revokeProof: vi.fn(),
  loadApprovedProof: vi.fn(),
}))
vi.mock('./art', () => ({ loadArt: mocks.loadArt, clearArtCache: mocks.clearArtCache }))
vi.mock('./proofs', () => ({ renderProof: mocks.renderProof, revokeProof: mocks.revokeProof }))
vi.mock('./approvedProof', () => ({ loadApprovedProof: mocks.loadApprovedProof }))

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
const KIT_ID = id(55)
const BG1 = h64('bg1')
const OVERLAY1 = h64('overlay1')
const BG2 = h64('bg2')
const OVERLAY2 = h64('overlay2')

function product(n: number): Product {
  return {
    id: id(n),
    sku: 'SKU-' + n,
    name: '商品 ' + n,
    image: h64('image' + n),
    original: h64('original' + n),
    shape: 'tall',
    unit: null,
    stamp: '',
    protect: null,
  }
}

function v1Scene(): Scene {
  return makeScene(BG1, OVERLAY1)
}

function v2Scene(): Scene {
  return { ...makeScene(BG2, OVERLAY2), light: 0.6 }
}

function design(boundRevision: number, scene: Scene): Design {
  const products = [product(1)]
  return {
    name: '版本测试',
    scene,
    products,
    overrides: {},
    samples: products.map((p) => p.id),
    expanded: true,
    libraryId: KIT_ID,
    libraryRevision: boundRevision,
  }
}

function latestKit(): LoftKit {
  return {
    id: KIT_ID,
    revision: 2,
    updated: '2026-12-29T10:00:00Z',
    name: '窗边石台',
    scene: v2Scene(),
  }
}

function bootFor(d: Design): LoftBoot {
  return {
    uid: id(9),
    design: d,
    state: null,
    savedFingerprint: designFingerprint(d),
    savedSlots: slotFingerprintMap(d),
    recoveredDraft: false,
    warning: '',
    conflict: null,
  }
}

function libraryController(overrides: Partial<LoftController> = {}): LoftController {
  const d = design(1, v1Scene())
  const base: Record<string, unknown> = {
    design: d,
    loadedKit: latestKit(),
    pendingLibrary: undefined,
    sceneDirtyFromLibrary: false,
    busy: '',
    kits: [],
    kitsLoading: false,
    refreshKits: vi.fn(),
    reportError: vi.fn(),
    saveKit: vi.fn(async () => undefined),
    loadKit: vi.fn(async () => undefined),
    ...overrides,
  }
  return base as unknown as LoftController
}

beforeEach(() => {
  localStorage.clear()
  mocks.loadArt.mockReset()
  mocks.loadArt.mockImplementation(async (hashes: (string | null | undefined)[]) => {
    const art: Art = {}
    for (const hash of hashes) {
      if (hash) art[hash] = { width: 100, height: 100 } as unknown as HTMLImageElement
    }
    return art
  })
  vi.spyOn(loftApi, 'sets').mockResolvedValue([latestKit()])
})

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  localStorage.clear()
})

describe('场景库绑定版本与最新版不同', () => {
  it('绑定 V1 且最新为 V2 时不把 V2 的差异当成已在本机修改', async () => {
    const d = design(1, v1Scene())
    expect(kitDiff(latestKit().scene, d.scene).length).toBeGreaterThan(0)
    const { result } = renderHook(() => useLoft(bootFor(d)))
    await waitFor(() => expect(result.current.loadedKit?.revision).toBe(2))
    expect(result.current.design.libraryRevision).toBe(1)
    expect(result.current.pendingLibrary?.revision).toBe(2)
    expect(result.current.sceneDirtyFromLibrary).toBe(false)
  })

  it('绑定版本与最新版相同且真有差异时仍标已在本机修改', async () => {
    const changed = { ...v2Scene(), shade: 0.2 }
    const d = design(2, changed)
    const { result } = renderHook(() => useLoft(bootFor(d)))
    await waitFor(() => expect(result.current.loadedKit?.revision).toBe(2))
    expect(result.current.sceneDirtyFromLibrary).toBe(true)
  })

  it('侧栏当前摄影棚标题不把最新版名称绑给旧绑定版，仍按最新版递增新版本号', () => {
    const d = design(1, v1Scene())
    const { rerender } = render(<SceneLibraryPanel c={libraryController({ design: d })} />)
    expect(screen.getByText('已关联 · V1')).toBeTruthy()
    expect(screen.queryByText('窗边石台 · V1')).toBeNull()
    expect(screen.getByRole('button', { name: /存为新版本 V3/ })).toBeTruthy()

    const matched = design(1, latestKit().scene)
    const matchedKit = { ...latestKit(), revision: 1 }
    rerender(
      <SceneLibraryPanel
        c={libraryController({ design: matched, loadedKit: matchedKit })}
      />,
    )
    expect(screen.getByText('窗边石台 · V1')).toBeTruthy()
    expect(screen.getByRole('button', { name: /存为新版本 V2/ })).toBeTruthy()
  })
})

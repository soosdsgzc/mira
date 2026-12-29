// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Art } from '../event/api'
import { activeSlots, type Design, type LoftKit, type Product, type Scene } from './api'
import { makeScene } from './model'
import { designFingerprint } from './state'
import { slotFingerprintMap, type LoftBoot } from './boot'
import { Studio } from './Studio'
import type { LoftController } from './useLoft'

const mocks = vi.hoisted(() => ({
  controller: null as unknown as LoftController,
  stageProps: null as Record<string, unknown> | null,
  loadArt: vi.fn(),
  paint: vi.fn((...args: unknown[]) => {
    void args
    return { box: { x: 0.2, y: 0.3, w: 0.4, h: 0.5 }, issues: [] }
  }),
}))

vi.mock('./useLoft', () => ({ useLoft: () => mocks.controller }))
vi.mock('./Stage', () => ({
  default: (props: Record<string, unknown>) => {
    mocks.stageProps = props
    return <div data-testid="fake-stage" />
  },
}))
vi.mock('./Panels', () => ({
  ProductPanel: () => <div data-testid="fake-products" />,
  SceneLibraryPanel: () => <div data-testid="fake-library" />,
  DeliverPanel: () => <div data-testid="fake-deliver" />,
}))
vi.mock('./ReviewBoard', () => ({ ReviewBoard: () => <div /> }))
vi.mock('./IntentBox', () => ({ IntentBox: () => <div /> }))
vi.mock('./bits', () => ({
  Sheet: ({
    title,
    subtitle,
    children,
    footer,
  }: {
    title: string
    subtitle?: unknown
    children?: unknown
    footer?: unknown
  }) => (
    <div role="dialog" aria-label={title}>
      <h3>{title}</h3>
      <div>{subtitle as never}</div>
      <div>{children as never}</div>
      <footer>{footer as never}</footer>
    </div>
  ),
  formatTime: () => '时间',
  SourceImage: ({ hash, alt }: { hash?: string | null; alt: string }) => (
    <img data-testid="source-image" data-hash={hash || ''} alt={alt} />
  ),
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
const KIT_ID = id(55)
const BG1 = h64('studio-bg1')
const OVERLAY1 = h64('studio-overlay1')
const BG2 = h64('studio-bg2')
const OVERLAY2 = h64('studio-overlay2')

function product(n: number, shape: Product['shape'] = 'tall'): Product {
  return {
    id: id(n),
    sku: 'SKU-' + n,
    name: '商品 ' + n,
    image: h64('studio-image' + n),
    original: h64('studio-original' + n),
    shape,
    unit: null,
    stamp: '',
    protect: null,
  }
}

function design(): Design {
  const products = [product(1, 'tall'), product(2, 'jar')]
  return {
    name: '窗边工作台',
    scene: makeScene(BG1, OVERLAY1),
    products,
    overrides: {},
    samples: products.map((p) => p.id),
    expanded: true,
    libraryId: KIT_ID,
    libraryRevision: 1,
  }
}

function afterScene(): Scene {
  return { ...makeScene(BG2, OVERLAY2), light: 0.6, shade: 0.7 }
}

function kit(): LoftKit {
  return {
    id: KIT_ID,
    revision: 2,
    updated: '2026-12-29T10:00:00Z',
    name: '窗边石台',
    scene: afterScene(),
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

function controllerFor(
  d: Design,
  pendingScene: LoftController['pendingScene'] = null,
  overrides: Partial<LoftController> = {},
): LoftController {
  const views = activeSlots(d)
  const currentView = views[0]
  const base: Record<string, unknown> = {
    uid: id(9),
    design: d,
    hist: { past: [], present: d, future: [] },
    server: {
      id: id(9),
      revision: 1,
      updated: '2026-12-29T10:00:00Z',
      design: d,
      signatures: {},
      approved: {},
      changed: [],
      last: null,
    },
    busy: '',
    error: '',
    notice: '',
    conflict: false,
    dirty: false,
    savedFingerprint: designFingerprint(d),
    views,
    currentView,
    currentSlot: currentView.slot,
    selectedSlot: currentView.slot,
    setSelectedSlot: vi.fn(),
    selectProduct: vi.fn(),
    scope: 'slot',
    setScope: vi.fn(),
    centerMode: 'edit',
    setCenterMode: vi.fn(),
    leftOpen: true,
    setLeftOpen: vi.fn(),
    proofs: {},
    proofRetry: vi.fn(),
    slotStatusOf: vi.fn(() => ({
      view: currentView,
      fingerprint: '',
      proofStatus: 'pending',
      proofError: '',
      edited: false,
      approved: false,
      staleApproval: false,
      changed: false,
    })),
    stageArt: {},
    artReady: true,
    artError: '',
    artRetry: vi.fn(),
    pendingScene,
    setPendingScene: vi.fn(),
    confirmPendingScene: vi.fn(),
    pendingPose: null,
    setPendingPose: vi.fn(),
    confirmPendingPose: vi.fn(),
    kits: [kit()],
    kitsLoading: false,
    refreshKits: vi.fn(),
    pendingLibrary: undefined,
    loadedKit: { ...kit(), revision: 1, scene: d.scene },
    sceneDirtyFromLibrary: false,
    packs: [],
    refreshPacks: vi.fn(),
    setPacks: vi.fn(),
    approvedCount: 0,
    deltaSlots: [],
    deltaRemoved: [],
    canUndo: false,
    canRedo: false,
    undo: vi.fn(),
    redo: vi.fn(),
    commitDesign: vi.fn(),
    renameDesign: vi.fn(),
    updateProductField: vi.fn(),
    updateProtect: vi.fn(),
    updateShape: vi.fn(),
    editPose: vi.fn(),
    editProductShade: vi.fn(),
    requestSceneChange: vi.fn(),
    uploadSceneAsset: vi.fn(),
    replaceImage: vi.fn(),
    cutoutProduct: vi.fn(),
    useOriginalImage: vi.fn(),
    importLibrary: vi.fn(),
    addProducts: vi.fn(),
    removeProduct: vi.fn(),
    toggleSample: vi.fn(),
    confirmSample: vi.fn(),
    applyIntentPlan: vi.fn(),
    saveNow: vi.fn(async () => true),
    reloadServer: vi.fn(),
    overwriteWithLocal: vi.fn(),
    discardDraft: vi.fn(),
    loadVersion: vi.fn(),
    restoreVersion: vi.fn(),
    approve: vi.fn(),
    approveSlots: vi.fn(),
    revokeSlot: vi.fn(),
    createPack: vi.fn(),
    downloadPack: vi.fn(),
    saveKit: vi.fn(),
    loadKit: vi.fn(),
    quoteIntent: vi.fn(),
    submitIntent: vi.fn(),
    queryIntent: vi.fn(),
    notify: vi.fn(),
    reportError: vi.fn(),
    startupWarning: '',
    dismissStartupWarning: vi.fn(),
    dismissError: vi.fn(),
    dismissNotice: vi.fn(),
    ...overrides,
  }
  return base as unknown as LoftController
}

function pendingLibraryScene(d: Design) {
  const views = activeSlots(d)
  const next = afterScene()
  return {
    next,
    title: '载入场景库「窗边石台」V2',
    fields: ['背景照片', '光向', '阴影强度'],
    changed: [views[0]],
    kept: views.slice(1),
    summary: '只替换共享布景，商品与单张调整保留',
    library: { id: KIT_ID, revision: 2, name: '窗边石台' },
  }
}

let ctxSpy: ReturnType<typeof vi.spyOn>
beforeEach(() => {
  mocks.stageProps = null
  mocks.paint.mockClear()
  mocks.paint.mockImplementation(() => ({
    box: { x: 0.2, y: 0.3, w: 0.4, h: 0.5 },
    issues: [],
  }))
  mocks.loadArt.mockReset()
  mocks.loadArt.mockImplementation(async (hashes: string[]) => {
    const art: Art = {}
    for (const hash of hashes) {
      if (hash) art[hash] = { width: 100, height: 200 } as unknown as HTMLImageElement
    }
    return art
  })
  ctxSpy = vi
    .spyOn(HTMLCanvasElement.prototype, 'getContext')
    .mockReturnValue({} as CanvasRenderingContext2D)
})
afterEach(() => {
  ctxSpy.mockRestore()
  cleanup()
})

describe('Studio 单张阴影与场景版本预览接入', () => {
  it('Stage 收到当前槽位的单张阴影与编辑回调，切到其他画幅后恢复跟随', () => {
    const d = design()
    const views = activeSlots(d)
    d.shadows = { [views[0].slot]: 0.35 }
    const first = controllerFor(d)
    mocks.controller = first
    const { rerender } = render(<Studio boot={bootFor(d)} onExit={vi.fn()} />)
    expect(mocks.stageProps?.productShade).toBe(0.35)
    expect(mocks.stageProps?.onProductShade).toBe(first.editProductShade)
    expect((mocks.stageProps?.scene as Scene).shade).toBe(d.scene.shade)

    const second = controllerFor(d, null, { currentView: views[1] })
    mocks.controller = second
    rerender(<Studio boot={bootFor(d)} onExit={vi.fn()} />)
    expect(mocks.stageProps?.productShade).toBeUndefined()
    expect(mocks.stageProps?.onProductShade).toBe(second.editProductShade)
    act(() => (mocks.stageProps?.onProductShade as (v: number | null) => void)(0))
    expect(second.editProductShade).toHaveBeenCalledWith(0)
  })

  it('场景库确认前显示当前商品前后真实缩略图、版本与受影响清单，载入后才允许确认', async () => {
    const d = design()
    const slot = activeSlots(d)[0].slot
    d.overrides[slot] = { x: 0.45, y: 0.04, s: 0.8 }
    d.shadows = { [slot]: 0.22 }
    const pending = pendingLibraryScene(d)
    const controller = controllerFor(d, pending)
    mocks.controller = controller
    let resolveLoad: ((art: Art) => void) | undefined
    mocks.loadArt.mockImplementation(
      () =>
        new Promise<Art>((resolve) => {
          resolveLoad = resolve
        }),
    )
    render(<Studio boot={bootFor(d)} onExit={vi.fn()} />)
    const dialog = screen.getByRole('dialog', { name: '载入场景库「窗边石台」V2' })
    expect(within(dialog).getByText('当前版本 · 窗边石台 V1')).toBeTruthy()
    expect(within(dialog).getByText('目标库版本 · 「窗边石台」V2')).toBeTruthy()
    expect(within(dialog).getByText(/商品 1 · SKU-1 · 方图 1:1/)).toBeTruthy()
    expect(within(dialog).getByText('将变动 1 张')).toBeTruthy()
    expect(within(dialog).getByText('保留 3 张')).toBeTruthy()
    expect(within(dialog).getByText(/正在生成两版真实成片预览/)).toBeTruthy()
    const confirm = within(dialog).getByRole('button', {
      name: /确认应用共享布景/,
    }) as HTMLButtonElement
    expect(confirm.disabled).toBe(true)
    fireEvent.click(confirm)
    expect(controller.confirmPendingScene).not.toHaveBeenCalled()
    expect(mocks.paint).not.toHaveBeenCalled()

    const img = { width: 100, height: 200 } as unknown as HTMLImageElement
    const fullArt: Art = {
      [BG1]: img,
      [BG2]: img,
      [OVERLAY1]: img,
      [OVERLAY2]: img,
      [d.products[0].image]: img,
    } as Art
    await act(async () => resolveLoad?.(fullArt))
    await waitFor(() => expect(mocks.paint).toHaveBeenCalledTimes(2))
    await waitFor(() => expect((confirm as HTMLButtonElement).disabled).toBe(false))
    const calls = mocks.paint.mock.calls
    expect(calls[0][1]).toBe(d.scene)
    expect(calls[1][1]).toBe(pending.next)
    for (const call of calls) {
      expect(call[2]).toEqual(d.products[0])
      expect(call[3]).toBe('sq')
      expect(call[5]).toEqual(d.overrides[slot])
      expect(call[6]).toBe(0.22)
    }
    fireEvent.click(confirm)
    expect(controller.confirmPendingScene).toHaveBeenCalledTimes(1)
    fireEvent.click(within(dialog).getByRole('button', { name: /取消，不改动/ }))
    expect(controller.setPendingScene).toHaveBeenCalledWith(null)
  })

  it('可用素材已在画布缓存时同步就绪并立即允许确认', () => {
    const d = design()
    const pending = pendingLibraryScene(d)
    const img = { width: 100, height: 200 } as unknown as HTMLImageElement
    const stageArt: Art = {
      [BG1]: img,
      [BG2]: img,
      [OVERLAY1]: img,
      [OVERLAY2]: img,
      [d.products[0].image]: img,
    } as Art
    const controller = controllerFor(d, pending, { stageArt })
    mocks.controller = controller
    render(<Studio boot={bootFor(d)} onExit={vi.fn()} />)
    const dialog = screen.getByRole('dialog', { name: '载入场景库「窗边石台」V2' })
    const confirm = within(dialog).getByRole('button', {
      name: /确认应用共享布景/,
    }) as HTMLButtonElement
    expect(mocks.loadArt).not.toHaveBeenCalled()
    expect(mocks.paint).toHaveBeenCalledTimes(2)
    expect(confirm.disabled).toBe(false)
    fireEvent.click(confirm)
    expect(controller.confirmPendingScene).toHaveBeenCalledTimes(1)
  })

  it('缺素材时提示清楚、不误应用且仍可取消和查看受影响清单', async () => {
    const d = design()
    const pending = pendingLibraryScene(d)
    const controller = controllerFor(d, pending)
    mocks.controller = controller
    mocks.loadArt.mockRejectedValue(Error('本机找不到空景素材'))
    render(<Studio boot={bootFor(d)} onExit={vi.fn()} />)
    const dialog = screen.getByRole('dialog', { name: '载入场景库「窗边石台」V2' })
    const alert = await within(dialog).findByRole('alert')
    expect(alert.textContent).toContain('缺少素材')
    expect(alert.textContent).toContain('本机找不到空景素材')
    expect(within(dialog).getByText('将变动 1 张')).toBeTruthy()
    const confirm = within(dialog).getByRole('button', {
      name: /确认应用共享布景/,
    }) as HTMLButtonElement
    expect(confirm.disabled).toBe(true)
    fireEvent.click(confirm)
    expect(controller.confirmPendingScene).not.toHaveBeenCalled()
    fireEvent.click(within(dialog).getByRole('button', { name: /取消，不改动/ }))
    expect(controller.setPendingScene).toHaveBeenCalledWith(null)
  })
  it('最新场景库版本高于当前绑定版时，不把最新版名称或已改标记绑到旧版', () => {
    const d = design()
    d.libraryRevision = 1
    const pending = pendingLibraryScene(d)
    const latestKit = { ...kit(), revision: 2, scene: afterScene() }
    const controller = controllerFor(d, pending, {
      kits: [latestKit],
      loadedKit: latestKit,
      sceneDirtyFromLibrary: false,
    })
    mocks.controller = controller
    render(<Studio boot={bootFor(d)} onExit={vi.fn()} />)
    const dialog = screen.getByRole('dialog', { name: '载入场景库「窗边石台」V2' })
    expect(within(dialog).getByText('当前版本 · 基于 V1')).toBeTruthy()
    expect(within(dialog).queryByText(/已在本机修改/)).toBeNull()
    expect(within(dialog).getByText('目标库版本 · 「窗边石台」V2')).toBeTruthy()
  })

  it('没有商品时明确提示先添加商品，不能误以为预览可确认', () => {
    const d = design()
    const pending = pendingLibraryScene(d)
    const base = controllerFor(d, pending)
    const empty = {
      ...base,
      design: { ...d, products: [], samples: [] },
      views: [],
      currentView: undefined,
      currentSlot: '',
      selectedSlot: '',
    } as unknown as LoftController
    mocks.controller = empty
    render(<Studio boot={bootFor(d)} onExit={vi.fn()} />)
    const dialog = screen.getByRole('dialog', { name: '载入场景库「窗边石台」V2' })
    expect(within(dialog).getByText(/当前摄影棚还没有商品.*请先添加商品/)).toBeTruthy()
    expect(within(dialog).queryByText('使用前')).toBeNull()
    const confirm = within(dialog).getByRole('button', {
      name: /确认应用共享布景/,
    }) as HTMLButtonElement
    expect(confirm.disabled).toBe(true)
    expect(mocks.paint).not.toHaveBeenCalled()
  })
  it('Studio 底部步骤按实际试样数量动态显示，全部入选可确认、空试样不能展开', () => {
    const d = design()
    d.expanded = false
    d.samples = d.products.map((product) => product.id)
    mocks.controller = controllerFor(d)
    const view = render(<Studio boot={bootFor(d)} onExit={vi.fn()} />)
    expect(screen.getByText('试拍 4 张')).toBeTruthy()
    const allConfirm = screen.getByRole('button', {
      name: '确认试样并展开全部商品',
    }) as HTMLButtonElement
    expect(allConfirm.disabled).toBe(false)
    expect(screen.getByText('确认试样 · 全部 2 款共 4 张')).toBeTruthy()

    const empty = {
      ...controllerFor(d),
      design: { ...d, samples: [] },
      views: [],
      currentView: undefined,
      currentSlot: '',
      selectedSlot: '',
    } as unknown as LoftController
    mocks.controller = empty
    view.rerender(<Studio boot={bootFor(d)} onExit={vi.fn()} />)
    expect(screen.getByText('试拍 0 张')).toBeTruthy()
    expect(screen.getByText('请先选择 1~3 款代表试样')).toBeTruthy()
    const emptyConfirm = screen.getByRole('button', {
      name: '确认试样并展开全部商品',
    }) as HTMLButtonElement
    expect(emptyConfirm.disabled).toBe(true)
  })


})


describe('空摄影棚空景预览', () => {
  it('没有商品时直接显示已上传空景和添加商品主动作，不显示重复的 0 款提示', () => {
    const d = design()
    const base = controllerFor(d)
    const empty = {
      ...base,
      design: { ...d, products: [], samples: [], expanded: false },
      views: [],
      currentView: undefined,
      currentSlot: '',
      selectedSlot: '',
    } as unknown as LoftController
    mocks.controller = empty
    render(<Studio boot={bootFor(d)} onExit={vi.fn()} />)
    const preview = screen.getByAltText('空景照片') as HTMLImageElement
    expect(preview.getAttribute('data-hash')).toBe(BG1)
    expect(screen.getByText('空景照片已载入')).toBeTruthy()
    const add = screen.getByRole('button', { name: '添加商品' })
    expect(add).toBeTruthy()
    fireEvent.click(add)
    expect(base.setLeftOpen).toHaveBeenCalledWith(true)
    expect(screen.queryByText(/0 款共 0 张|先看 0 张试拍|展开全部 0 款/)).toBeNull()
    const flow = screen.getByRole('list', { name: '摄影棚流程' })
    expect((within(flow).getByRole('button', { name: /试拍（请先添加商品）/ }) as HTMLButtonElement).disabled).toBe(true)
    expect((within(flow).getByRole('button', { name: '确认试样并展开全部商品' }) as HTMLButtonElement).disabled).toBe(true)
    expect(within(flow).getByText('请先添加商品')).toBeTruthy()
  })
})

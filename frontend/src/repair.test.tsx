// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { api, StudioError, type Asset, type RepairPreview, type RepairResult, type SourceMappingRepair, type TrialGeometry, type Version } from './api'
import { blank, defaultBoard } from './recipe'
import type { Edition } from './recipe'
import { readState, type Picture } from './document'
import type { Studio } from './studio'
import {
  adjustSourceRect,
  defaultSourceRect,
  MAX_ZONES,
  moveRect,
  newRequestId,
  normalizeRect,
  overlaps,
  mapRepairZone,
  mapTrialZone,
  nextProofZoneId,
  pickInitialZone,
  pixelBox,
  proofConfirmLabel,
  repairEntriesFromVersion,
  resolveZoneSource,
  regionPixelValid,
  regionPixels,
  repairEdition,
  repairErrorHint,
  traceRepairSource,
} from './repair'
import { RepairWorkspace } from './RepairWorkspace'
import RepairEntry from './RepairEntry'
import { HomeTools } from './HomeTools'
import * as repairDemo from './repairDemo'
import { type Zone } from './layout'
import { detailPlan, secondImagePlan } from './proofGeometry'

const appliedCallback = () =>
  vi.fn(async (...args: [RepairResult, { x: number; y: number; w: number; h: number }]) => {
    void args
    return undefined
  })

function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (error: unknown) => void
  const promise = new Promise<T>((ok, no) => {
    resolve = ok
    reject = no
  })
  return { promise, resolve, reject }
}

const pid = 'a'.repeat(32)
const stamp = '2026-12-26T00:00:00Z'
const refAsset: Asset = {
  id: 'b'.repeat(32),
  original_filename: '原始商品图.png',
  preview_url: '/api/v1/projects/' + pid + '/assets/' + 'b'.repeat(32) + '/file',
  width: 200,
  height: 100,
  created_at: stamp,
}
const otherAsset: Asset = {
  ...refAsset,
  id: 'c'.repeat(32),
  original_filename: '另一个素材.png',
  preview_url: '/api/v1/projects/' + pid + '/assets/' + 'c'.repeat(32) + '/file',
}
const baseVersion: Version = {
  id: 'd'.repeat(32),
  parent_version_id: null,
  kind: 'upscale',
  width: 200,
  height: 100,
  file_url: '/api/v1/projects/' + pid + '/versions/' + 'd'.repeat(32) + '/file',
  is_current: true,
  created_at: stamp,
  meta: { adapter: 'cloud_api', mock: false, source_asset_id: refAsset.id },
}
const target: Picture = {
  id: baseVersion.id,
  name: '精修 · V01',
  width: 200,
  height: 100,
  url: baseVersion.file_url,
  version: baseVersion,
}
const zones: Zone[] = [
  { id: 'z1', name: '品牌标识', x: 0.2, y: 0.2, w: 0.3, h: 0.3, checked: true },
  { id: 'z2', name: '包装小字', x: 0.6, y: 0.6, w: 0.2, h: 0.2, checked: true },
]
const rectOf = (z: Zone) => ({ x: z.x, y: z.y, w: z.w, h: z.h })
const previewHash = 'e'.repeat(64)
const previewResponse = (overrides: Partial<RepairPreview> = {}): RepairPreview => ({
  preview_id: '1'.repeat(32),
  project_id: pid,
  target_version_id: baseVersion.id,
  target_asset_id: null,
  reference_asset_id: refAsset.id,
  width: 200,
  height: 100,
  target: rectOf(zones[0]),
  source: rectOf(zones[0]),
  effective_source: rectOf(zones[0]),
  target_pixels: [40, 20, 100, 50],
  source_pixels: [40, 20, 100, 50],
  feather_px: 0,
  align: 'auto',
  alignment: { mode: 'auto', applied: false, dx: 0, dy: 0, margin_px: 0 },
  params_hash: previewHash,
  preview_url: '/api/v1/projects/' + pid + '/repairs/previews/' + '1'.repeat(32) + '/file',
  expires_at: '2026-12-27T00:00:00Z',
  notes: ['同尺寸且零柔化：目标区域将逐像素取回来源像素。'],
  ...overrides,
})
const applied = (overrides: Partial<RepairResult> = {}): RepairResult => ({
  repair_id: '2'.repeat(32),
  request_id: '3'.repeat(32),
  preview_id: '1'.repeat(32),
  params_hash: previewHash,
  version_id: 'f'.repeat(32),
  parent_version_id: baseVersion.id,
  target_version_id: baseVersion.id,
  target_asset_id: null,
  reference_asset_id: refAsset.id,
  width: 200,
  height: 100,
  file_url: '/api/v1/projects/' + pid + '/versions/' + 'f'.repeat(32) + '/file',
  created_at: stamp,
  params: {},
  idempotent: false,
  version: { ...baseVersion, id: 'f'.repeat(32), parent_version_id: baseVersion.id, kind: 'repair', is_current: true },
  ...overrides,
})

function studio(overrides: Record<string, unknown> = {}) {
  return {
    id: pid,
    data: {
      info: { id: pid, name: '测试项目' },
      assets: [refAsset, otherAsset],
      layers: [],
      versions: [baseVersion],
      exports: [],
    },
    doc: { ref: refAsset.id },
    tasks: [],
    writer: { current: { editions: {} }, pending: undefined, status: '已保存', flush: vi.fn() },
    refresh: vi.fn(async () => undefined),
    toastFor: vi.fn(),
    edit: vi.fn(),
    close: vi.fn(),
    showWork: vi.fn(),
    ...overrides,
  } as unknown as Studio
}

function mockImages() {
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => new Response(new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]), { status: 200 })),
  )
  let n = 0
  Object.defineProperty(URL, 'createObjectURL', {
    configurable: true,
    value: vi.fn(() => 'blob:repair-' + ++n),
  })
  Object.defineProperty(URL, 'revokeObjectURL', { configurable: true, value: vi.fn() })
}

beforeEach(() => {
  localStorage.clear()
  mockImages()
  Element.prototype.setPointerCapture = vi.fn()
  Element.prototype.releasePointerCapture = vi.fn()
  HTMLDialogElement.prototype.showModal ??= function () {
    this.open = true
  }
  HTMLDialogElement.prototype.close ??= function () {
    this.open = false
  }
})
afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  vi.useRealTimers()
  vi.unstubAllGlobals()
  localStorage.clear()
})

describe('原图修复坐标与合成准备', () => {
  it('反向框选、边界与最小像素校验', () => {
    expect(normalizeRect({ x: 0.8, y: 0.9 }, { x: 0.2, y: 0.1 })).toEqual({
      x: 0.2,
      y: 0.1,
      w: 0.6,
      h: 0.8,
    })
    expect(normalizeRect({ x: -1, y: -0.5 }, { x: 1.5, y: 1.2 })).toEqual({
      x: 0,
      y: 0,
      w: 1,
      h: 1,
    })
    expect(pixelBox({ x: 0.25, y: 0.25, w: 0.5, h: 0.5 }, 200, 100)).toEqual([50, 25, 150, 75])
    expect(regionPixelValid({ x: 0, y: 0, w: 0.005, h: 0.5 }, 200, 100)).toBe(false)
    expect(regionPixelValid({ x: 0, y: 0, w: 0.005, h: 0.02 }, 200, 100)).toBe(false)
    expect(regionPixelValid({ x: 0, y: 0, w: 0.04, h: 0.04 }, 200, 100)).toBe(true)
    expect(regionPixels({ x: 0.2, y: 0.2, w: 0.3, h: 0.3 }, 200, 100)).toEqual({
      width: 60,
      height: 30,
    })
    // Shared half-up boundary with the backend: 80x100, x=.03125,y=.025,w=.2,h=.26 -> [3,3,19,29].
    expect(pixelBox({ x: 0.03125, y: 0.025, w: 0.2, h: 0.26 }, 80, 100)).toEqual([3, 3, 19, 29])
    expect(
      pickInitialZone(
        [
          { id: 'a', name: '甲', x: 0.1, y: 0.1, w: 0.2, h: 0.2, checked: true },
          { id: 'b', name: '乙', x: 0.3, y: 0.3, w: 0.2, h: 0.2, checked: true },
          { id: 'c', name: '丙', x: 0.5, y: 0.5, w: 0.2, h: 0.2, checked: false },
        ],
        'b',
      )?.id,
    ).toBe('b')
    expect(
      pickInitialZone(
        [
          { id: 'a', name: '甲', x: 0.1, y: 0.1, w: 0.2, h: 0.2, checked: true },
          { id: 'c', name: '丙', x: 0.5, y: 0.5, w: 0.2, h: 0.2, checked: false },
        ],
        'missing',
      )?.id,
    ).toBe('c')
    expect(
      pickInitialZone(
        [{ id: 'a', name: '甲', x: 0.1, y: 0.1, w: 0.2, h: 0.2, checked: true }],
        undefined,
      )?.id,
    ).toBe('a')
  })
  it('同位置默认取样、来源缩放与微调不越界', () => {
    const base = defaultSourceRect({ x: 0.2, y: 0.3, w: 0.3, h: 0.2 })
    expect(base).toEqual({ x: 0.2, y: 0.3, w: 0.3, h: 0.2 })
    const scaled = adjustSourceRect(base, 150, 0, 0)
    expect(scaled.w).toBeCloseTo(0.45)
    expect(scaled.h).toBeCloseTo(0.3)
    expect(scaled.x + scaled.w / 2).toBeCloseTo(0.35)
    const moved = adjustSourceRect(base, 100, 50, -50)
    expect(moved.x).toBeCloseTo(0.7)
    expect(moved.y).toBeCloseTo(0)
    const clamped = adjustSourceRect({ x: 0.8, y: 0.8, w: 0.4, h: 0.4 }, 200, 10, 10)
    expect(clamped.x + clamped.w).toBeLessThanOrEqual(1 + 1e-9)
    expect(clamped.y + clamped.h).toBeLessThanOrEqual(1 + 1e-9)
    const slide = moveRect({ x: 0.1, y: 0.1, w: 0.3, h: 0.3 }, -1, 2)
    expect(slide).toEqual({ x: 0, y: 0.7, w: 0.3, h: 0.3 })
  })
  it('应用修复只为受影响区域恢复待核对，不自动重贴整件或重复烘焙', () => {
    const parent: Edition = {
      ...blank,
      restore: true,
      autoOriginal: true,
      job: 'task-1',
      protect: true,
      showText: true,
      boards: { '1:1': { ...defaultBoard, caption: '已有文案' } },
      zones: [
        { ...zones[0], checked: true },
        { ...zones[1], checked: true },
        { id: 'z3', name: '瓶身', x: 0.05, y: 0.05, w: 0.1, h: 0.1, checked: true },
      ],
    }
    const result = repairEdition(parent, rectOf(zones[0]), { versionKind: 'upscale' })
    expect(result.edition.zones.map((z) => [z.id, z.checked])).toEqual([
      ['z1', false],
      ['z2', true],
      ['z3', true],
    ])
    expect(result.edition.restore).toBe(false)
    expect(result.edition.autoOriginal).toBe(false)
    expect(result.edition.job).toBe('')
    expect(result.edition.boards['1:1'].caption).toBe('已有文案')
    expect(result.edition.showText).toBe(true)
    expect(result.affected).toEqual(['z1'])
    expect(result.addedZone).toBeUndefined()
  })
  it('一处修复覆盖多个已核对区域，未覆盖目标新增待核对区域且有 12 个上限', () => {
    const parent: Edition = {
      ...blank,
      zones: [
        { ...zones[0], checked: true },
        { id: 'z2b', name: '相邻', x: 0.45, y: 0.45, w: 0.2, h: 0.2, checked: true },
        { ...zones[1], checked: true },
      ],
    }
    const multi = repairEdition(parent, { x: 0.25, y: 0.25, w: 0.3, h: 0.3 })
    expect(multi.affected.sort()).toEqual(['z1', 'z2b'])
    expect(multi.edition.zones.find((z) => z.id === 'z1')?.checked).toBe(false)
    expect(multi.edition.zones.find((z) => z.id === 'z2b')?.checked).toBe(false)
    expect(multi.edition.zones.find((z) => z.id === 'z2')?.checked).toBe(true)
    const fresh = repairEdition(blank, { x: 0.3, y: 0.4, w: 0.2, h: 0.1 })
    expect(fresh.addedZone?.name).toBe('修复区域')
    expect(fresh.edition.zones).toHaveLength(1)
    expect(fresh.edition.zones[0].checked).toBe(false)
    const full: Edition = {
      ...blank,
      zones: Array.from({ length: MAX_ZONES }, (_, i) => ({
        id: 'k' + i,
        name: '区' + i,
        x: i / 20,
        y: 0.02,
        w: 0.02,
        h: 0.02,
        checked: true,
      })),
    }
    const none = repairEdition(full, { x: 0.5, y: 0.5, w: 0.2, h: 0.2 })
    expect(none.affected).toEqual([])
    expect(none.addedZone).toBeUndefined()
    expect(none.edition.zones).toHaveLength(MAX_ZONES)
    expect(overlaps({ x: 0, y: 0, w: 0.5, h: 0.5 }, { x: 0.5, y: 0, w: 0.5, h: 0.5 })).toBe(false)
  })
  it('已烘焙排版或套图版本不再重复绘制文字和效果', () => {
    const parent: Edition = {
      ...blank,
      showText: true,
      tone: { high: 64, soft: 0.7, local: true },
      boards: { '1:1': { ...defaultBoard, caption: '旧文案' } },
      zones: [{ ...zones[0], checked: true }],
    }
    const layout = repairEdition(parent, rectOf(zones[0]), { versionKind: 'layout' })
    expect(layout.edition.showText).toBe(false)
    expect(layout.edition.tone.high).toBe(0)
    expect(layout.edition.boards).toEqual({})
    expect(layout.edition.restore).toBe(false)
    expect(layout.edition.zones[0].checked).toBe(false)
    const story = repairEdition(parent, rectOf(zones[0]), { versionKind: 'story' })
    expect(story.edition.showText).toBe(false)
  })
  it('默认追溯真实原件：版本元数据、修复记录、试拍、父子版本与任务链', () => {
    const base = { assets: [refAsset, otherAsset], tasks: [], versions: [baseVersion] }
    expect(traceRepairSource({ ...base, version: baseVersion })).toMatchObject({
      assetId: refAsset.id,
      via: '版本记录的商品原图',
    })
    const trial: Version = {
      ...baseVersion,
      id: 'e'.repeat(32),
      kind: 'trial',
      meta: { source_asset_id: otherAsset.id, adapter: 'local_studio' },
    }
    expect(traceRepairSource({ ...base, version: trial }).assetId).toBe(otherAsset.id)
    const repaired: Version = {
      ...baseVersion,
      id: 'f'.repeat(32),
      kind: 'repair',
      parent_version_id: baseVersion.id,
      meta: { repair: { reference_asset_id: otherAsset.id }, source_asset_id: otherAsset.id },
    }
    expect(traceRepairSource({ ...base, version: repaired })).toMatchObject({
      assetId: otherAsset.id,
      via: '版本记录的参考原图',
    })
    const child: Version = {
      ...baseVersion,
      id: 'g'.repeat(32),
      kind: 'relight',
      parent_version_id: baseVersion.id,
      meta: { adapter: 'cloud_api', mock: false },
    }
    expect(traceRepairSource({ ...base, versions: [baseVersion, child], version: child })).toMatchObject({
      assetId: refAsset.id,
      via: '版本链追溯的原图',
    })
    const taskVersionId = 'h'.repeat(32)
    const tasks = [
      {
        id: 't1',
        type: 'pipeline',
        progress: 1,
        status: 'succeeded',
        pause_requested: false,
        created_at: stamp,
        payload: { asset_id: otherAsset.id },
        steps: [{ tool_name: 'upscale_image', status: 'succeeded', output: { version_id: taskVersionId } }],
      },
    ] as unknown as Studio['tasks']
    const taskVersion: Version = { ...baseVersion, id: taskVersionId, meta: { adapter: 'cloud_api' } }
    expect(traceRepairSource({ ...base, version: taskVersion, tasks }).assetId).toBe(otherAsset.id)
    const untraced: Version = { ...baseVersion, id: 'i'.repeat(32), meta: { adapter: 'cloud_api' } }
    expect(traceRepairSource({ ...base, version: untraced, preferredRef: otherAsset.id })).toMatchObject({
      assetId: otherAsset.id,
      via: '本项目参考图',
    })
    expect(traceRepairSource({ ...base, version: untraced }).reason).toContain('没有可追溯')
    expect(traceRepairSource({ assets: [], tasks: [], version: untraced }).reason).toContain('导入参考原图')
    const targetAsset = { ...otherAsset, id: 'j'.repeat(32) }
    expect(
      traceRepairSource({
        asset: targetAsset,
        assets: [targetAsset, refAsset],
        tasks: [],
        preferredRef: refAsset.id,
        excludeAssetId: targetAsset.id,
      }),
    ).toMatchObject({ assetId: refAsset.id, via: '本项目参考图' })
    expect(
      traceRepairSource({ asset: targetAsset, assets: [targetAsset], tasks: [], excludeAssetId: targetAsset.id })
        .reason,
    ).toContain('导入参考原图')
  })
  it('请求编号与可行动中文错误提示', () => {
    const a = newRequestId(),
      b = newRequestId()
    expect(a).toMatch(/^[a-f0-9]{32}$/)
    expect(b).toMatch(/^[a-f0-9]{32}$/)
    expect(a).not.toBe(b)
    expect(repairErrorHint('REGION_TOO_SMALL', '区域过小')).toContain('更大')
    expect(repairErrorHint('SOURCE_CHANGED', '已变化')).toContain('重新')
    expect(repairErrorHint('PREVIEW_EXPIRED', '已过期')).toContain('重新预览')
    expect(repairErrorHint('OFFLINE', '连接中断')).toContain('不会重复生成版本')
  })
})

function elementRect(el: Element, width = 200, height = 100) {
  Object.defineProperty(el, 'getBoundingClientRect', {
    configurable: true,
    value: () => ({
      left: 0,
      top: 0,
      right: width,
      bottom: height,
      width,
      height,
      x: 0,
      y: 0,
      toJSON: () => ({}),
    }),
  })
}

describe('用原图修复工作台交互', () => {
  it('默认追溯原件生成预览，应用一次并防止重复提交', async () => {
    const s = studio()
    const onClose = vi.fn()
    const onApplied = appliedCallback()
    const preview = vi.spyOn(api, 'repairPreview').mockResolvedValue(previewResponse())
    vi.spyOn(api, 'repairPreviewCancel').mockResolvedValue({ removed: true })
    let resolveApply!: (value: RepairResult) => void
    const applyPromise = new Promise<RepairResult>((ok) => {
      resolveApply = ok
    })
    const apply = vi.spyOn(api, 'repairApply').mockReturnValue(applyPromise)
    render(
      <RepairWorkspace
        s={s}
        target={target}
        zones={zones}
        onClose={onClose}
        onApplied={onApplied}
      />,
    )
    expect(screen.getByRole('heading', { name: '参考原图' })).toBeTruthy()
    expect(screen.getByRole('heading', { name: '待修成图与修复预览' })).toBeTruthy()
    expect(screen.getByRole('heading', { name: /用原图修复/ })).toBeTruthy()
    expect((screen.getByLabelText('参考原图') as HTMLSelectElement).value).toBe(refAsset.id)
    expect(screen.getByText(/已追溯：版本记录的商品原图/)).toBeTruthy()
    await waitFor(() => expect(preview).toHaveBeenCalledOnce(), { timeout: 1500 })
    expect(preview.mock.calls[0][0]).toBe(pid)
    const firstPreviewBody = preview.mock.calls[0][1] as Record<string, unknown>
    expect(firstPreviewBody).toMatchObject({
      target_version_id: baseVersion.id,
      reference_asset_id: refAsset.id,
      target: rectOf(zones[0]),
      source: rectOf(zones[0]),
      align: 'auto',
      feather_px: 0,
    })
    expect(firstPreviewBody.target_asset_id).toBeUndefined()
    const applyButton = await screen.findByRole('button', { name: '应用修复' })
    await waitFor(() => expect((applyButton as HTMLButtonElement).disabled).toBe(false), { timeout: 1500 })
    expect(screen.getByText(/同尺寸且零柔化/)).toBeTruthy()
    fireEvent.click(applyButton)
    fireEvent.click(applyButton)
    expect(apply).toHaveBeenCalledOnce()
    await waitFor(() => expect((screen.getByRole('button', { name: /正在应用修复/ }) as HTMLButtonElement).disabled).toBe(true))
    const body = apply.mock.calls[0][1] as Record<string, string>
    expect(body.preview_id).toBe('1'.repeat(32))
    expect(body.params_hash).toBe(previewHash)
    expect(body.request_id).toMatch(/^[a-f0-9]{32}$/)
    resolveApply(applied())
    await waitFor(() => expect(onApplied).toHaveBeenCalledOnce())
    expect(onApplied.mock.calls[0][0]).toMatchObject({ version_id: 'f'.repeat(32) })
    expect(onApplied.mock.calls[0][1]).toEqual(rectOf(zones[0]))
    expect(onClose).not.toHaveBeenCalled()
  })

  it('切换已有区域、柔化、缩放与重置都会更新预览参数', async () => {
    const s = studio()
    const preview = vi.spyOn(api, 'repairPreview').mockResolvedValue(previewResponse())
    vi.spyOn(api, 'repairPreviewCancel').mockResolvedValue({ removed: true })
    render(
      <RepairWorkspace s={s} target={target} zones={zones} onClose={vi.fn()} onApplied={vi.fn()} />,
    )
    await waitFor(() => expect(preview).toHaveBeenCalledTimes(1), { timeout: 1500 })
    fireEvent.click(screen.getByRole('button', { name: /02 包装小字/ }))
    await waitFor(() => expect(preview).toHaveBeenCalledTimes(2), { timeout: 1500 })
    expect(preview.mock.calls[1][1]).toMatchObject({
      target: rectOf(zones[1]),
      source: rectOf(zones[1]),
      align: 'auto',
    })
    const feather = screen.getByLabelText('边缘柔化')
    fireEvent.change(feather, { target: { value: '8' } })
    await waitFor(() => expect(preview).toHaveBeenCalledTimes(3), { timeout: 1500 })
    expect(preview.mock.calls[2][1]).toMatchObject({ feather_px: 8, align: 'auto' })
    const scale = screen.getByLabelText('来源缩放')
    fireEvent.change(scale, { target: { value: '150' } })
    await waitFor(() => expect(preview).toHaveBeenCalledTimes(4), { timeout: 1500 })
    const manualBody = preview.mock.calls[3][1] as Record<string, unknown>
    expect(manualBody.align).toBe('manual')
    const manualSource = manualBody.source as { x: number; y: number; w: number; h: number }
    expect(manualSource.w).toBeCloseTo(0.3)
    expect(screen.getByText('已使用手动来源框，不再自动对齐。')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: /重置来源与边缘/ }))
    await waitFor(() => expect(preview).toHaveBeenCalledTimes(5), { timeout: 1500 })
    expect(preview.mock.calls[4][1]).toMatchObject({
      target: rectOf(zones[1]),
      source: rectOf(zones[1]),
      align: 'auto',
      feather_px: 0,
    })
  })

  it('取消预览只调用取消接口并返回，不修改项目', async () => {
    const s = studio()
    vi.spyOn(api, 'repairPreview').mockResolvedValue(previewResponse())
    const cancel = vi.spyOn(api, 'repairPreviewCancel').mockResolvedValue({ removed: true })
    const apply = vi.spyOn(api, 'repairApply')
    const onClose = vi.fn()
    render(
      <RepairWorkspace s={s} target={target} zones={zones} onClose={onClose} onApplied={vi.fn()} />,
    )
    const applyButton = await screen.findByRole('button', { name: '应用修复' })
    await waitFor(() => expect((applyButton as HTMLButtonElement).disabled).toBe(false), { timeout: 1500 })
    fireEvent.click(screen.getByRole('button', { name: '取消' }))
    expect(onClose).toHaveBeenCalledOnce()
    expect(cancel).toHaveBeenCalledWith(pid, '1'.repeat(32))
    expect(apply).not.toHaveBeenCalled()
    expect(s.edit).not.toHaveBeenCalled()
    expect(s.refresh).not.toHaveBeenCalled()
  })

  it('预览失败显示可行动提示，重试后可用；迟到响应不覆盖新选择', async () => {
    const s = studio()
    const first = deferred<RepairPreview>()
    const preview = vi
      .spyOn(api, 'repairPreview')
      .mockReturnValueOnce(first.promise)
      .mockRejectedValueOnce(new StudioError('SOURCE_CHANGED', '参考原图已变化', 409))
      .mockResolvedValue(previewResponse({ notes: ['新预览已就绪'] }))
    const cancel = vi.spyOn(api, 'repairPreviewCancel').mockResolvedValue({ removed: true })
    render(
      <RepairWorkspace s={s} target={target} zones={zones} onClose={vi.fn()} onApplied={vi.fn()} />,
    )
    await waitFor(() => expect(preview).toHaveBeenCalledTimes(1), { timeout: 1500 })
    fireEvent.click(screen.getByRole('button', { name: /02 包装小字/ }))
    await waitFor(() => expect(preview).toHaveBeenCalledTimes(2), { timeout: 1500 })
    first.resolve(previewResponse())
    await waitFor(() =>
      expect(screen.getByRole('alert').textContent).toContain('参考原图已变化'),
    )
    expect((screen.getByRole('button', { name: '应用修复' }) as HTMLButtonElement).disabled).toBe(true)
    fireEvent.click(screen.getByRole('button', { name: '重新生成预览' }))
    await waitFor(() => expect(preview).toHaveBeenCalledTimes(3), { timeout: 1500 })
    await screen.findByText('新预览已就绪')
    await waitFor(() => expect((screen.getByRole('button', { name: '应用修复' }) as HTMLButtonElement).disabled).toBe(false))
    expect(cancel).toHaveBeenCalledWith(pid, '1'.repeat(32))
  })

  it('处理中网络中断保留请求编号，重试幂等且不新建编号', async () => {
    const s = studio()
    vi.spyOn(api, 'repairPreview').mockResolvedValue(previewResponse())
    vi.spyOn(api, 'repairPreviewCancel').mockResolvedValue({ removed: true })
    const apply = vi
      .spyOn(api, 'repairApply')
      .mockRejectedValueOnce(new StudioError('OFFLINE', '本机服务暂时无法连接'))
      .mockResolvedValueOnce(applied({ idempotent: true }))
    vi.spyOn(api, 'repairs').mockResolvedValue([])
    const onApplied = appliedCallback()
    render(
      <RepairWorkspace s={s} target={target} zones={zones} onClose={vi.fn()} onApplied={onApplied} />,
    )
    const applyButton = await screen.findByRole('button', { name: '应用修复' })
    await waitFor(() => expect((applyButton as HTMLButtonElement).disabled).toBe(false), { timeout: 1500 })
    fireEvent.click(applyButton)
    await waitFor(() =>
      expect(screen.getByRole('button', { name: '重试应用修复' })).toBeTruthy(),
    )
    const firstBody = apply.mock.calls[0][1] as Record<string, string>
    expect(onApplied).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: '重试应用修复' }))
    await waitFor(() => expect(onApplied).toHaveBeenCalledOnce())
    const secondBody = apply.mock.calls[1][1] as Record<string, string>
    expect(secondBody.request_id).toBe(firstBody.request_id)
    expect(secondBody.preview_id).toBe(firstBody.preview_id)
    expect(secondBody.params_hash).toBe(firstBody.params_hash)
  })

  it('响应丢失后按修复记录查回已有版本，不重复生成', async () => {
    const s = studio()
    let sentRequestId = ''
    vi.spyOn(api, 'repairPreview').mockResolvedValue(previewResponse())
    vi.spyOn(api, 'repairPreviewCancel').mockResolvedValue({ removed: true })
    const apply = vi.spyOn(api, 'repairApply').mockImplementationOnce(async (_id, raw) => {
      sentRequestId = (raw as { request_id: string }).request_id
      throw new StudioError('OFFLINE', '连接中断')
    })
    const existing = applied({ idempotent: true, request_id: sentRequestId })
    const repairs = vi.spyOn(api, 'repairs').mockImplementation(async () => [
      { ...existing, request_id: sentRequestId },
    ])
    const onApplied = appliedCallback()
    render(
      <RepairWorkspace s={s} target={target} zones={zones} onClose={vi.fn()} onApplied={onApplied} />,
    )
    const applyButton = await screen.findByRole('button', { name: '应用修复' })
    await waitFor(() => expect((applyButton as HTMLButtonElement).disabled).toBe(false), { timeout: 1500 })
    fireEvent.click(applyButton)
    await waitFor(() => expect(onApplied).toHaveBeenCalledOnce())
    expect(onApplied.mock.calls[0][0].request_id).toBe(sentRequestId)
    expect(apply).toHaveBeenCalledOnce()
    expect(repairs).toHaveBeenCalledWith(pid)
  })

  it('预览过期自动重新生成并提示再次确认', async () => {
    const s = studio()
    const preview = vi
      .spyOn(api, 'repairPreview')
      .mockResolvedValueOnce(previewResponse())
      .mockResolvedValue(previewResponse({ preview_id: '2'.repeat(32), params_hash: 'f'.repeat(64) }))
    vi.spyOn(api, 'repairPreviewCancel').mockResolvedValue({ removed: true })
    vi.spyOn(api, 'repairApply').mockRejectedValueOnce(
      new StudioError('PREVIEW_EXPIRED', '修复预览已过期', 410),
    )
    const onApplied = appliedCallback()
    render(
      <RepairWorkspace s={s} target={target} zones={zones} onClose={vi.fn()} onApplied={onApplied} />,
    )
    const applyButton = await screen.findByRole('button', { name: '应用修复' })
    await waitFor(() => expect((applyButton as HTMLButtonElement).disabled).toBe(false), { timeout: 1500 })
    fireEvent.click(applyButton)
    await waitFor(() => expect(preview).toHaveBeenCalledTimes(2), { timeout: 1500 })
    expect(onApplied).not.toHaveBeenCalled()
    expect(screen.getByText(/已过期或失效，正在重新生成预览/)).toBeTruthy()
  })

  it('在成图上反向框选目标，过小框选给出反馈，重置后恢复', async () => {
    const s = studio()
    const preview = vi.spyOn(api, 'repairPreview').mockResolvedValue(
      previewResponse({
        target: { x: 0.2, y: 0.1, w: 0.6, h: 0.6 },
        source: { x: 0.2, y: 0.1, w: 0.6, h: 0.6 },
        effective_source: { x: 0.2, y: 0.1, w: 0.6, h: 0.6 },
        target_pixels: [40, 10, 160, 70],
        source_pixels: [40, 10, 160, 70],
      }),
    )
    vi.spyOn(api, 'repairPreviewCancel').mockResolvedValue({ removed: true })
    const { container } = render(
      <RepairWorkspace s={s} target={target} zones={[]} onClose={vi.fn()} onApplied={vi.fn()} />,
    )
    const viewport = container.querySelector('.repair-viewport')!
    const zoom = container.querySelector('.repair-zoom')!
    elementRect(viewport)
    elementRect(zoom)
    await waitFor(() => expect(container.querySelector('.repair-layer.target')).toBeTruthy())
    fireEvent.pointerDown(viewport, { button: 0, pointerId: 1, clientX: 160, clientY: 70 })
    fireEvent.pointerMove(viewport, { button: 0, pointerId: 1, clientX: 40, clientY: 10 })
    fireEvent.pointerUp(viewport, { button: 0, pointerId: 1, clientX: 40, clientY: 10 })
    await waitFor(() => expect(preview).toHaveBeenCalledOnce(), { timeout: 1500 })
    expect(preview.mock.calls[0][1]).toMatchObject({
      target: { x: 0.2, y: 0.1, w: 0.6, h: 0.6 },
      source: { x: 0.2, y: 0.1, w: 0.6, h: 0.6 },
      align: 'auto',
    })
    await screen.findByText(/目标区域 120×60 像素/)
    fireEvent.pointerDown(viewport, { button: 0, pointerId: 2, clientX: 10, clientY: 10 })
    fireEvent.pointerMove(viewport, { button: 0, pointerId: 2, clientX: 11, clientY: 10 })
    fireEvent.pointerUp(viewport, { button: 0, pointerId: 2, clientX: 11, clientY: 10 })
    expect(screen.getByRole('alert').textContent).toContain('框选区域过小')
    expect(preview).toHaveBeenCalledOnce()
    fireEvent.click(screen.getByRole('button', { name: '清除目标' }))
    expect(screen.getByText(/请先选择已有核对区域/)).toBeTruthy()
  })

  it('参考图可重框、拖动、缩放并在取消拖动或 Esc 时安全恢复', async () => {
    const s = studio()
    const preview = vi.spyOn(api, 'repairPreview').mockResolvedValue(previewResponse())
    const cancel = vi.spyOn(api, 'repairPreviewCancel').mockResolvedValue({ removed: true })
    const onClose = vi.fn()
    const { container, unmount } = render(
      <RepairWorkspace s={s} target={target} zones={zones} onClose={onClose} onApplied={vi.fn()} />,
    )
    const refView = container.querySelector('.repair-ref-view')!
    elementRect(refView)
    await waitFor(() => expect(container.querySelector('.repair-ref-view img')).toBeTruthy())
    await waitFor(() => expect(preview).toHaveBeenCalledTimes(1), { timeout: 1500 })
    // Reverse draw on the reference image.
    fireEvent.pointerDown(refView, { button: 0, pointerId: 3, clientX: 160, clientY: 80 })
    fireEvent.pointerMove(refView, { button: 0, pointerId: 3, clientX: 40, clientY: 20 })
    fireEvent.pointerUp(refView, { button: 0, pointerId: 3, clientX: 40, clientY: 20 })
    await waitFor(() => expect(preview).toHaveBeenCalledTimes(2), { timeout: 1500 })
    expect((preview.mock.calls[1][1] as Record<string, unknown>).source).toEqual({
      x: 0.2,
      y: 0.2,
      w: 0.6,
      h: 0.6,
    })
    expect((preview.mock.calls[1][1] as Record<string, unknown>).align).toBe('manual')
    // Drag inside the source box moves it; cancel via pointercancel restores previous placement.
    fireEvent.pointerDown(refView, { button: 0, pointerId: 4, clientX: 100, clientY: 50 })
    fireEvent.pointerMove(refView, { button: 0, pointerId: 4, clientX: 60, clientY: 30 })
    fireEvent.pointerCancel(refView, { button: 0, pointerId: 4 })
    await waitFor(() => expect(preview).toHaveBeenCalledTimes(3), { timeout: 1500 })
    // The cancelled move restored the 0.2/0.2 source box.
    expect((preview.mock.calls[2][1] as Record<string, unknown>).source).toEqual({
      x: 0.2,
      y: 0.2,
      w: 0.6,
      h: 0.6,
    })
    // Esc while dragging cancels the drag only; no cancel API or close.
    fireEvent.pointerDown(refView, { button: 0, pointerId: 5, clientX: 170, clientY: 90 })
    fireEvent.keyDown(window, { key: 'Escape' })
    expect(onClose).not.toHaveBeenCalled()
    fireEvent.pointerCancel(refView, { button: 0, pointerId: 5 })
    // Esc when idle returns to detail check and cancels preview server side.
    fireEvent.keyDown(window, { key: 'Escape' })
    expect(onClose).toHaveBeenCalledOnce()
    expect(cancel).toHaveBeenCalled()
    unmount()
  })

  it('无来源时讲明原因，可导入新参考图；非项目画布给出可用入口', async () => {
    const targetAsset: Asset = { ...otherAsset, id: 'k'.repeat(32) }
    const s = studio({
      data: {
        info: { id: pid, name: '无来源项目' },
        assets: [targetAsset],
        layers: [],
        versions: [],
        exports: [],
      },
      doc: { ref: '' },
    })
    vi.spyOn(api, 'repairPreview').mockResolvedValue(previewResponse())
    vi.spyOn(api, 'repairPreviewCancel').mockResolvedValue({ removed: true })
    vi.spyOn(api, 'upload').mockResolvedValue(refAsset)
    const refresh = vi.spyOn(s, 'refresh').mockImplementation(async () => {
      s.data?.assets.push(refAsset)
      return s.data as NonNullable<Studio['data']>
    })
    vi.stubGlobal('createImageBitmap', vi.fn(async () => ({ close: vi.fn() })))
    const assetTarget: Picture = {
      id: targetAsset.id,
      name: targetAsset.original_filename,
      width: targetAsset.width,
      height: targetAsset.height,
      url: targetAsset.preview_url,
      asset: targetAsset,
    }
    render(
      <RepairWorkspace
        s={s}
        target={assetTarget}
        zones={zones}
        onClose={vi.fn()}
        onApplied={vi.fn()}
      />,
    )
    expect(screen.getByText(/请先导入参考原图/)).toBeTruthy()
    expect((screen.getByRole('button', { name: '应用修复' }) as HTMLButtonElement).disabled).toBe(true)
    const file = new File(['abc'], 'ref.png', { type: 'image/png' })
    fireEvent.change(screen.getByLabelText('导入参考图文件'), { target: { files: [file] } })
    await waitFor(() => expect(api.upload).toHaveBeenCalledOnce())
    await waitFor(() => expect(refresh).toHaveBeenCalled())
    await waitFor(() => expect((screen.getByLabelText('参考原图') as HTMLSelectElement).value).toBe(refAsset.id))
    await waitFor(() => expect(api.repairPreview).toHaveBeenCalledOnce(), { timeout: 1500 })
    expect((api.repairPreview as ReturnType<typeof vi.fn>).mock.calls[0][1]).toMatchObject({
      target_asset_id: targetAsset.id,
      target_version_id: undefined,
      reference_asset_id: refAsset.id,
    })
  })

  it('内置示例画布不可直接保存，但提供打开商品图还原入口', () => {
    const s = studio({ id: '' })
    const preview = vi.spyOn(api, 'repairPreview')
    const open = vi.fn()
    const demoPicture: Picture = { id: 'example1', name: '示例', width: 887, height: 887, url: '/lune.png' }
    render(
      <RepairWorkspace
        s={s}
        target={demoPicture}
        zones={[]}
        onClose={vi.fn()}
        onApplied={vi.fn()}
        onOpenStandalone={open}
      />,
    )
    expect(screen.getByText(/无法保存修复结果/)).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: /打开商品图还原/ }))
    expect(open).toHaveBeenCalledOnce()
    expect(preview).not.toHaveBeenCalled()
    expect(screen.queryByRole('button', { name: '应用修复' })).toBeNull()
  })
})

describe('第二轮审查回归：首次无框从画布进入', () => {
  it('首次无核对区域时可直接拖出目标并导入参考图继续修复', async () => {
    const s = studio({
      data: {
        info: { id: pid, name: '无区域项目' },
        assets: [],
        layers: [],
        versions: [baseVersion],
        exports: [],
      },
      doc: { ref: '' },
    })
    vi.stubGlobal('createImageBitmap', vi.fn(async () => ({ close: vi.fn() })))
    vi.spyOn(api, 'upload').mockResolvedValue(refAsset)
    const refresh = vi.spyOn(s, 'refresh').mockImplementation(async () => {
      s.data?.assets.push(refAsset)
      return s.data as NonNullable<Studio['data']>
    })
    const preview = vi.spyOn(api, 'repairPreview').mockResolvedValue(
      previewResponse({
        target: { x: 0.2, y: 0.1, w: 0.6, h: 0.6 },
        source: { x: 0.2, y: 0.1, w: 0.6, h: 0.6 },
        effective_source: { x: 0.2, y: 0.1, w: 0.6, h: 0.6 },
        target_pixels: [40, 10, 160, 70],
        source_pixels: [40, 10, 160, 70],
      }),
    )
    vi.spyOn(api, 'repairPreviewCancel').mockResolvedValue({ removed: true })
    const { container } = render(
      <RepairWorkspace s={s} target={target} zones={[]} onClose={vi.fn()} onApplied={vi.fn()} />,
    )
    const viewport = container.querySelector('.repair-viewport')!
    const zoom = container.querySelector('.repair-zoom')!
    elementRect(viewport)
    elementRect(zoom)
    await waitFor(() => expect(container.querySelector('.repair-layer.target')).toBeTruthy())
    expect(screen.getByText(/请先选择已有核对区域/)).toBeTruthy()
    fireEvent.pointerDown(viewport, { button: 0, pointerId: 1, clientX: 160, clientY: 70 })
    fireEvent.pointerMove(viewport, { button: 0, pointerId: 1, clientX: 40, clientY: 10 })
    fireEvent.pointerUp(viewport, { button: 0, pointerId: 1, clientX: 40, clientY: 10 })
    await screen.findByText(/目标区域 120×60 像素/)
    expect(screen.getByText(/请先选择或导入参考原图/)).toBeTruthy()
    expect(preview).not.toHaveBeenCalled()
    const file = new File(['ref'], '原始参考.png', { type: 'image/png' })
    fireEvent.change(screen.getByLabelText('导入参考图文件'), { target: { files: [file] } })
    await waitFor(() => expect(api.upload).toHaveBeenCalledOnce())
    await waitFor(() => expect(refresh).toHaveBeenCalled())
    await waitFor(() => expect(preview).toHaveBeenCalledOnce(), { timeout: 1500 })
    expect(preview.mock.calls[0][1]).toMatchObject({
      target_version_id: baseVersion.id,
      reference_asset_id: refAsset.id,
      target: { x: 0.2, y: 0.1, w: 0.6, h: 0.6 },
      source: { x: 0.2, y: 0.1, w: 0.6, h: 0.6 },
    })
    await waitFor(() =>
      expect((screen.getByRole('button', { name: '应用修复' }) as HTMLButtonElement).disabled).toBe(false),
    )
  })
})

describe('商品图还原入口', () => {
  it('首页工具目录提供可见入口', () => {
    const showWork = vi.fn()
    const busy = false
    const s = { showWork, busy } as unknown as Studio
    const openBatch = vi.fn()
    render(
      <HomeTools
        s={{ ...s, openBatch } as unknown as Studio}
        apply={vi.fn()}
        prompt=""
        scene=""
        start={vi.fn()}
      />,
    )
    fireEvent.click(screen.getByRole('button', { name: '商品图还原' }))
    expect(showWork).toHaveBeenCalledWith({ view: 'repair' })
  })

  it('选择成图与参考图后可开始，缺少一张时按钮禁用；图片类型错误可读', async () => {
    HTMLDialogElement.prototype.showModal = function () {
      this.open = true
    }
    HTMLDialogElement.prototype.close = function () {
      this.open = false
    }
    vi.stubGlobal('createImageBitmap', vi.fn(async () => ({ close: vi.fn() })))
    const createRepair = vi.fn(async () => undefined)
    const s = { id: pid, busy: false, createRepair } as unknown as Studio
    render(<RepairEntry s={s} win={{ view: 'repair' }} close={vi.fn()} canvas={vi.fn()} />)
    const start = screen.getByRole('button', { name: '开始修复' })
    expect((start as HTMLButtonElement).disabled).toBe(true)
    const bad = new File(['abc'], 'bad.svg', { type: 'image/svg+xml' })
    fireEvent.change(screen.getByLabelText('选择待修成图'), { target: { files: [bad] } })
    await screen.findByText(/静态图片/)
    const targetFile = new File(['image'], '场景.png', { type: 'image/png' })
    const refFile = new File(['image2'], '原图.png', { type: 'image/png' })
    fireEvent.change(screen.getByLabelText('选择待修成图'), { target: { files: [targetFile] } })
    expect(screen.queryByText(/静态图片/)).toBeNull()
    expect((start as HTMLButtonElement).disabled).toBe(true)
    fireEvent.change(screen.getByLabelText('选择参考原图'), { target: { files: [refFile] } })
    await waitFor(() => expect((start as HTMLButtonElement).disabled).toBe(false))
    fireEvent.click(start)
    await waitFor(() => expect(createRepair).toHaveBeenCalledOnce())
    expect(createRepair).toHaveBeenCalledWith(targetFile, refFile, undefined)
  })
  it('开始修复在途时 Esc 不关闭入口，完成后才可正常退出', async () => {
    vi.stubGlobal('createImageBitmap', vi.fn(async () => ({ close: vi.fn() })))
    let finish!: () => void
    const createRepair = vi.fn(
      () =>
        new Promise<void>((resolve) => {
          finish = resolve
        }),
    )
    const close = vi.fn()
    const s = { id: pid, busy: false, createRepair } as unknown as Studio
    render(<RepairEntry s={s} win={{ view: 'repair' }} close={close} canvas={vi.fn()} />)
    const targetFile = new File(['image'], '场景.png', { type: 'image/png' })
    const refFile = new File(['image2'], '原图.png', { type: 'image/png' })
    fireEvent.change(screen.getByLabelText('选择待修成图'), { target: { files: [targetFile] } })
    fireEvent.change(screen.getByLabelText('选择参考原图'), { target: { files: [refFile] } })
    const start = screen.getByRole('button', { name: '开始修复' }) as HTMLButtonElement
    await waitFor(() => expect(start.disabled).toBe(false))
    fireEvent.click(start)
    await waitFor(() => expect(createRepair).toHaveBeenCalledOnce())
    const dialog = screen.getByRole('dialog', { name: '商品图还原' })
    expect((screen.getByRole('button', { name: '关闭商品图还原' }) as HTMLButtonElement).disabled).toBe(true)
    fireEvent(dialog, new Event('cancel', { bubbles: true, cancelable: true }))
    expect(close).not.toHaveBeenCalled()
    finish()
    await waitFor(() =>
      expect((screen.getByRole('button', { name: '关闭商品图还原' }) as HTMLButtonElement).disabled).toBe(false),
    )
    fireEvent(dialog, new Event('cancel', { bubbles: true, cancelable: true }))
    expect(close).toHaveBeenCalledTimes(1)
  })
})


describe('第二轮审查回归：界面、当前区域、方向与拖放', () => {
  it('按当前核对区域初始化修复目标，避免总选第一个区域', async () => {
    const s = studio()
    const preview = vi.spyOn(api, 'repairPreview').mockResolvedValue(
      previewResponse({
        target: rectOf(zones[1]),
        source: rectOf(zones[1]),
        effective_source: rectOf(zones[1]),
        target_pixels: [120, 60, 160, 80],
        source_pixels: [120, 60, 160, 80],
      }),
    )
    vi.spyOn(api, 'repairPreviewCancel').mockResolvedValue({ removed: true })
    render(
      <RepairWorkspace
        s={s}
        target={target}
        zones={zones}
        initialZoneId="z2"
        onClose={vi.fn()}
        onApplied={vi.fn()}
      />,
    )
    await waitFor(() => expect(preview).toHaveBeenCalledOnce(), { timeout: 1500 })
    expect(preview.mock.calls[0][1]).toMatchObject({
      target: rectOf(zones[1]),
      source: rectOf(zones[1]),
    })
    expect(screen.getByRole('button', { name: /02 包装小字/ }).getAttribute('aria-pressed')).toBe('true')
    expect(screen.getByRole('button', { name: /01 品牌标识/ }).getAttribute('aria-pressed')).toBe('false')
  })

  it('默认展示完整修复预览，可见分割线对比和按住看修改前都可切换', async () => {
    const s = studio()
    vi.spyOn(api, 'repairPreview').mockResolvedValue(previewResponse())
    vi.spyOn(api, 'repairPreviewCancel').mockResolvedValue({ removed: true })
    const { container } = render(
      <RepairWorkspace s={s} target={target} zones={zones} onClose={vi.fn()} onApplied={vi.fn()} />,
    )
    await screen.findByText(/预览已就绪/)
    expect(screen.getByText('修复预览')).toBeTruthy()
    expect(screen.queryByText('修复前')).toBeNull()
    expect(container.querySelector('.repair-divider')).toBeNull()
    const previewImg = container.querySelector('.repair-layer.preview') as HTMLImageElement
    expect(previewImg.style.clipPath).toContain('0%')
    // Clicking the compare toggle shows a 50% split with a visible divider and both labels.
    fireEvent.click(screen.getByRole('button', { name: '对比修复前后' }))
    expect(container.querySelector('.repair-divider')).toBeTruthy()
    expect(screen.getByText('修复前')).toBeTruthy()
    expect(previewImg.style.clipPath).toContain('50%')
    // Holding shows only the original target.
    const hold = screen.getByRole('button', { name: '按住看修改前' })
    fireEvent.pointerDown(hold, { pointerId: 9 })
    expect(screen.queryByText('修复前')).toBeNull()
    expect(screen.getByText('待修成图（修复前）')).toBeTruthy()
    expect(previewImg.style.clipPath).toContain('100%')
    fireEvent.pointerUp(hold, { pointerId: 9 })
    expect(screen.getByText('修复预览')).toBeTruthy()
    // Clicking compare again returns to the full repair preview.
    fireEvent.click(screen.getByRole('button', { name: '对比修复前后' }))
    expect(container.querySelector('.repair-divider')).toBeNull()
    expect(previewImg.style.clipPath).toContain('0%')
    // Target label and box live outside the zoomed wrapper, so zoom cannot enlarge them.
    fireEvent.click(screen.getByRole('button', { name: '放大修复区' }))
    const label = screen.getByText('修复目标')
    expect(label.closest('.repair-zoom')).toBeNull()
    expect(label.className).toContain('repair-box-label')
    expect(label.style.transform).not.toContain('scale(')
    const zoom = container.querySelector('.repair-zoom') as HTMLElement
    expect(zoom.style.transform).toContain('scale(')
    expect(container.querySelector('.repair-viewport > .repair-box.target')).toBeTruthy()
    expect(container.querySelector('.repair-zoom .repair-box')).toBeNull()
  })

  it('重复说明精简为单一目标尺寸与一次提示', async () => {
    const s = studio()
    vi.spyOn(api, 'repairPreview').mockResolvedValue(previewResponse())
    vi.spyOn(api, 'repairPreviewCancel').mockResolvedValue({ removed: true })
    render(
      <RepairWorkspace s={s} target={target} zones={zones} onClose={vi.fn()} onApplied={vi.fn()} />,
    )
    await screen.findByText(/预览已就绪/)
    expect(screen.getAllByText(/60×30 像素/)).toHaveLength(1)
    expect(screen.getAllByText(/不调用模型/)).toHaveLength(1)
  })

  it('按实际解码尺寸映射 EXIF 旋转素材（素材记录仍为 80×100）', async () => {
    const exifAsset: Asset = {
      ...otherAsset,
      id: 'm'.repeat(32),
      preview_url: '/api/v1/projects/' + pid + '/assets/' + 'm'.repeat(32) + '/file',
      width: 80,
      height: 100,
      original_filename: '竖拍.jpg',
    }
    const s = studio({
      data: {
        info: { id: pid, name: '方向项目' },
        assets: [exifAsset, refAsset],
        layers: [],
        versions: [],
        exports: [],
      },
      doc: { ref: refAsset.id },
    })
    vi.stubGlobal(
      'createImageBitmap',
      vi.fn(async () => ({ width: 100, height: 80, close: vi.fn() })),
    )
    const preview = vi.spyOn(api, 'repairPreview').mockResolvedValue(
      previewResponse({
        target_version_id: null,
        target_asset_id: exifAsset.id,
        width: 100,
        height: 80,
        target: { x: 0.2, y: 0.2, w: 0.4, h: 0.25 },
        source: { x: 0.2, y: 0.2, w: 0.4, h: 0.25 },
        target_pixels: [20, 16, 60, 36],
        source_pixels: [40, 20, 120, 45],
      }),
    )
    vi.spyOn(api, 'repairPreviewCancel').mockResolvedValue({ removed: true })
    const exifTarget: Picture = {
      id: exifAsset.id,
      name: exifAsset.original_filename,
      width: 80,
      height: 100,
      url: exifAsset.preview_url,
      asset: exifAsset,
    }
    const visualZones: Zone[] = [
      { id: 'vz', name: '视觉目标', x: 0.2, y: 0.2, w: 0.4, h: 0.25, checked: false },
    ]
    render(
      <RepairWorkspace
        s={s}
        target={exifTarget}
        zones={visualZones}
        onClose={vi.fn()}
        onApplied={vi.fn()}
      />,
    )
    // Structured dimensions use the oriented 100×80 view, not raw stored 80×100 (which would show 32×25).
    await screen.findByText(/目标区域 40×20 像素/)
    await waitFor(() => expect(preview).toHaveBeenCalledOnce(), { timeout: 1500 })
    expect(preview.mock.calls[0][1]).toMatchObject({
      target_asset_id: exifAsset.id,
      target: { x: 0.2, y: 0.2, w: 0.4, h: 0.25 },
    })
  })

  it('试拍几何命中时显示映射提示并同步来源框，未命中时提示手动框选', async () => {
    const s = studio()
    const trialVersion: Version = {
      ...baseVersion,
      id: 't'.repeat(32),
      kind: 'trial',
      meta: {
        adapter: 'local_studio',
        source_asset_id: refAsset.id,
        trial: { channel_key: '3:4', scene: 'stone', scale: 1, x: 0.71, y: 0.8, shadow: true, keep: false },
      },
    }
    const trialPicture: Picture = {
      ...target,
      id: trialVersion.id,
      version: trialVersion,
      url: trialVersion.file_url,
    }
    const mapped = { x: 0.45, y: 0.55, w: 0.2, h: 0.15 }
    const auto = vi.spyOn(api, 'repairPreview').mockResolvedValue(
      previewResponse({
        target_version_id: trialVersion.id,
        target: rectOf(zones[0]),
        source: rectOf(zones[0]),
        effective_source: mapped,
        target_pixels: [40, 20, 100, 50],
        source_pixels: [90, 55, 130, 70],
        alignment: { mode: 'trial', applied: true, dx: 0, dy: 0, margin_px: 0 },
        notes: ['已按试拍几何把目标区域映射到原始商品图。', '同尺寸且零柔化：目标区域将逐像素取回来源像素。'],
      }),
    )
    vi.spyOn(api, 'repairPreviewCancel').mockResolvedValue({ removed: true })
    render(
      <RepairWorkspace s={s} target={trialPicture} zones={zones} onClose={vi.fn()} onApplied={vi.fn()} />,
    )
    await waitFor(() => expect(auto).toHaveBeenCalledTimes(2), { timeout: 2000 })
    expect(screen.getByText(/已按试拍几何把目标区域映射到原始商品图/)).toBeTruthy()
    const second = auto.mock.calls[1][1] as { source: { x: number; y: number; w: number; h: number } }
    expect(second.source.x).toBeCloseTo(mapped.x, 3)
    expect(second.source.y).toBeCloseTo(mapped.y, 3)
  })
})

function dropFiles(targetEl: Element, files: File[]) {
  fireEvent.drop(targetEl, {
    dataTransfer: { files, types: ['Files'] },
  })
}

describe('第二轮审查回归：商品图还原拖放与保护', () => {
  beforeEach(() => {
    HTMLDialogElement.prototype.showModal = function () {
      this.open = true
    }
    HTMLDialogElement.prototype.close = function () {
      this.open = false
    }
    vi.stubGlobal('createImageBitmap', vi.fn(async () => ({ close: vi.fn() })))
  })

  it('一次拖入两张按顺序加载，拖到右侧只替换参考图，移除释放 URL', async () => {
    const createRepair = vi.fn(async () => undefined)
    const s = { id: pid, busy: false, createRepair } as unknown as Studio
    const { container, unmount } = render(
      <RepairEntry s={s} win={{ view: 'repair' }} close={vi.fn()} canvas={vi.fn()} />,
    )
    const slots = container.querySelectorAll('.repair-entry-slot')
    expect(slots).toHaveLength(2)
    const a = new File(['a'], '场景成图.png', { type: 'image/png' })
    const b = new File(['b'], '原始参考.png', { type: 'image/png' })
    dropFiles(slots[0], [a, b])
    await waitFor(() => expect(screen.getByText('场景成图.png')).toBeTruthy())
    await waitFor(() => expect(screen.getByText('原始参考.png')).toBeTruthy())
    expect(within(slots[0] as HTMLElement).getByText('场景成图.png')).toBeTruthy()
    expect(within(slots[1] as HTMLElement).getByText('原始参考.png')).toBeTruthy()
    const oldRefUrl = (slots[1].querySelector('img') as HTMLImageElement).src
    const c = new File(['c'], '新参考.png', { type: 'image/png' })
    dropFiles(slots[1], [c])
    await waitFor(() => expect(screen.getByText('新参考.png')).toBeTruthy())
    expect(within(slots[0] as HTMLElement).getByText('场景成图.png')).toBeTruthy()
    expect(within(slots[1] as HTMLElement).getByText('新参考.png')).toBeTruthy()
    expect(URL.revokeObjectURL).toHaveBeenCalledWith(oldRefUrl)
    const start = screen.getByRole('button', { name: '开始修复' }) as HTMLButtonElement
    expect(start.disabled).toBe(false)
    fireEvent.click(start)
    await waitFor(() => expect(createRepair).toHaveBeenCalledOnce())
    expect(createRepair.mock.calls[0].slice(0, 2)).toEqual([a, c])
    expect(createRepair).toHaveBeenCalledWith(a, c, undefined)
    const targetUrl = (slots[0].querySelector('img') as HTMLImageElement).src
    const refUrl = (slots[1].querySelector('img') as HTMLImageElement).src
    unmount()
    expect(URL.revokeObjectURL).toHaveBeenCalledWith(targetUrl)
    expect(URL.revokeObjectURL).toHaveBeenCalledWith(refUrl)
  })

  it('移除单张释放 URL；异步校验晚到不覆盖刚选的新图；无效文件保留原选择', async () => {
    const createRepair = vi.fn(async () => undefined)
    const s = { id: pid, busy: false, createRepair } as unknown as Studio
    const gates: Array<(v: { close: () => void }) => void> = []
    vi.stubGlobal(
      'createImageBitmap',
      vi.fn(
        (file: File) =>
          new Promise<{ close: () => void }>((ok) => {
            if (file.name === '慢图.png') gates.push(ok)
            else ok({ close: vi.fn() })
          }),
      ),
    )
    const { container } = render(
      <RepairEntry s={s} win={{ view: 'repair' }} close={vi.fn()} canvas={vi.fn()} />,
    )
    const slow = new File(['slow'], '慢图.png', { type: 'image/png' })
    const fast = new File(['fast'], '快图.png', { type: 'image/png' })
    fireEvent.change(screen.getByLabelText('选择待修成图'), { target: { files: [slow] } })
    fireEvent.change(screen.getByLabelText('选择待修成图'), { target: { files: [fast] } })
    await waitFor(() => expect(screen.getByText('快图.png')).toBeTruthy())
    // Resolve the earlier slow validation after the newer choice; it must not replace 快图.png.
    gates.forEach((ok) => ok({ close: vi.fn() }))
    await new Promise((done) => setTimeout(done, 20))
    expect(screen.getByText('快图.png')).toBeTruthy()
    expect(screen.queryByText('慢图.png')).toBeNull()
    const refFile = new File(['ref'], '原件.png', { type: 'image/png' })
    fireEvent.change(screen.getByLabelText('选择参考原图'), { target: { files: [refFile] } })
    await waitFor(() => expect(screen.getByText('原件.png')).toBeTruthy())
    // Invalid drop keeps the previous target selection and shows a readable error.
    const bad = new File(['x'], 'bad.svg', { type: 'image/svg+xml' })
    dropFiles(container.querySelectorAll('.repair-entry-slot')[0], [bad])
    await screen.findByText(/静态图片/)
    expect(screen.getByText('快图.png')).toBeTruthy()
    // Removing a slot clears it and revokes its object URL; start becomes disabled again.
    const refUrl = (container.querySelectorAll('.repair-entry-slot')[1].querySelector('img') as HTMLImageElement).src
    fireEvent.click(screen.getByRole('button', { name: '移除参考原图' }))
    await waitFor(() => expect(URL.revokeObjectURL).toHaveBeenCalledWith(refUrl))
    expect((screen.getByRole('button', { name: '开始修复' }) as HTMLButtonElement).disabled).toBe(true)
    expect(screen.queryByText('原件.png')).toBeNull()
    // Returning/cancelling never creates a repair project.
    fireEvent.click(screen.getByRole('button', { name: '返回' }))
    expect(createRepair).not.toHaveBeenCalled()
  })
})


const trialGeometryFixture: TrialGeometry = {
  trial_version_id: 't'.repeat(32),
  source_asset_id: refAsset.id,
  canvas_width: 1086,
  canvas_height: 1448,
  trial_canvas: [1080, 1440],
  crop: [172, 59],
  cut_size: [744, 1350],
  keep: false,
  factor: 0.7008,
  left: 506.1024,
  top: 205.92,
  photo_size: [744, 1350],
  scale: 1,
  x: 0.71,
  y: 0.8,
}

describe('第三轮审查回归：画布衔接与幂等重放', () => {
  it('应用前等待画布保存完成，并携带保存后的已知 revision', async () => {
    const s = studio()
    const writer = s.writer as unknown as {
      pending?: unknown
      status: string
      revisionNumber: number
      flush: ReturnType<typeof vi.fn>
    }
    writer.pending = { prompt: '待保存' }
    writer.status = '保存中'
    writer.revisionNumber = 7
    writer.flush = vi.fn(async () => {
      writer.pending = undefined
      writer.status = '已保存'
      writer.revisionNumber = 8
    })
    vi.spyOn(api, 'repairPreview').mockResolvedValue(previewResponse())
    vi.spyOn(api, 'repairPreviewCancel').mockResolvedValue({ removed: true })
    const apply = vi.spyOn(api, 'repairApply').mockResolvedValue(applied())
    const onApplied = appliedCallback()
    render(
      <RepairWorkspace s={s} target={target} zones={zones} onClose={vi.fn()} onApplied={onApplied} />,
    )
    await screen.findByText(/预览已就绪/)
    fireEvent.click(screen.getByRole('button', { name: '应用修复' }))
    await waitFor(() => expect(apply).toHaveBeenCalledOnce())
    expect(writer.flush).toHaveBeenCalled()
    expect(apply.mock.calls[0][1]).toMatchObject({ canvas_revision: 8 })
    await waitFor(() => expect(onApplied).toHaveBeenCalledOnce())
  })

  it('画布版本冲突或未保存时在弹窗内可见提示并禁用应用，冲突可跳到处理入口', async () => {
    const s = studio()
    const writer = s.writer as unknown as {
      pending?: unknown
      status: string
      revisionNumber: number
      flush: ReturnType<typeof vi.fn>
    }
    writer.status = '版本冲突'
    writer.revisionNumber = 5
    writer.pending = { draft: 1 }
    writer.flush = vi.fn()
    vi.spyOn(api, 'repairPreview').mockResolvedValue(previewResponse())
    vi.spyOn(api, 'repairPreviewCancel').mockResolvedValue({ removed: true })
    const apply = vi.spyOn(api, 'repairApply')
    const resolve = vi.fn()
    render(
      <RepairWorkspace
        s={s}
        target={target}
        zones={zones}
        onClose={vi.fn()}
        onApplied={vi.fn()}
        onResolveCanvasConflict={resolve}
      />,
    )
    await waitFor(() => expect(api.repairPreview).toHaveBeenCalled())
    await waitFor(() => expect(screen.getAllByRole('alert')).toHaveLength(1))
    expect(screen.getByRole('alert').textContent).toContain('画布版本冲突')
    expect(screen.getByRole('alert').textContent).toContain('重新打开项目')
    const button = screen.getByRole('button', { name: '应用修复' }) as HTMLButtonElement
    expect(button.disabled).toBe(true)
    fireEvent.click(button)
    expect(apply).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: '处理画布冲突' }))
    expect(resolve).toHaveBeenCalledOnce()
  })

  it('保存后变为冲突或后端 409 时拒绝生成并禁用，不覆盖另一窗口画布', async () => {
    const s = studio()
    const writer = s.writer as unknown as {
      pending?: unknown
      status: string
      revisionNumber: number
      flush: ReturnType<typeof vi.fn>
    }
    writer.pending = { prompt: '本窗口编辑' }
    writer.status = '保存中'
    writer.revisionNumber = 2
    writer.flush = vi.fn(async () => {
      writer.status = '版本冲突'
    })
    vi.spyOn(api, 'repairPreview').mockResolvedValue(previewResponse())
    vi.spyOn(api, 'repairPreviewCancel').mockResolvedValue({ removed: true })
    const apply = vi.spyOn(api, 'repairApply')
    render(<RepairWorkspace s={s} target={target} zones={zones} onClose={vi.fn()} onApplied={vi.fn()} />)
    await screen.findByText(/预览已就绪/)
    fireEvent.click(screen.getByRole('button', { name: '应用修复' }))
    await screen.findByText(/画布版本冲突/)
    expect(apply).not.toHaveBeenCalled()
    expect((screen.getByRole('button', { name: '应用修复' }) as HTMLButtonElement).disabled).toBe(true)

    // Backend stale revision 409 is also visible in the modal and disables further attempts.
    cleanup()
    const s2 = studio()
    const writer2 = s2.writer as unknown as {
      pending?: unknown
      status: string
      revisionNumber: number
      flush: ReturnType<typeof vi.fn>
    }
    writer2.revisionNumber = 3
    vi.spyOn(api, 'repairPreview').mockResolvedValue(previewResponse())
    vi.spyOn(api, 'repairPreviewCancel').mockResolvedValue({ removed: true })
    const staleApply = vi
      .spyOn(api, 'repairApply')
      .mockRejectedValue(
        new StudioError('REVISION_CONFLICT', '画布已被其他窗口修改，未生成修复版本；请先处理画布冲突或重新打开项目后再试', 409),
      )
    render(
      <RepairWorkspace s={s2} target={target} zones={zones} onClose={vi.fn()} onApplied={vi.fn()} />,
    )
    await screen.findByText(/预览已就绪/)
    fireEvent.click(screen.getByRole('button', { name: '应用修复' }))
    await waitFor(() => expect(staleApply).toHaveBeenCalledOnce())
    await waitFor(() =>
      expect(screen.getAllByRole('alert').map((el) => el.textContent).join(' ')).toContain(
        '画布已被其他窗口修改',
      ),
    )
    const disabledApply = screen.getByRole('button', { name: '应用修复' }) as HTMLButtonElement
    expect(disabledApply.disabled).toBe(true)
    fireEvent.click(disabledApply)
    expect(staleApply).toHaveBeenCalledOnce()
  })

  it('pendingApply 只在项目、当前预览、参数都相同时复用，换预览不复用旧取消预览', async () => {
    const s = studio()
    vi.spyOn(api, 'repairPreviewCancel').mockResolvedValue({ removed: true })
    vi.spyOn(api, 'repairPreview')
      .mockResolvedValueOnce(previewResponse({ preview_id: '1'.repeat(32) }))
      .mockResolvedValue(previewResponse({ preview_id: '2'.repeat(32), target: rectOf(zones[1]), source: rectOf(zones[1]), effective_source: rectOf(zones[1]) }))
    const offline = new StudioError('OFFLINE', '网络中断')
    const apply = vi
      .spyOn(api, 'repairApply')
      .mockRejectedValueOnce(offline)
      .mockResolvedValueOnce(applied({ preview_id: '2'.repeat(32) }))
    const history = vi.spyOn(api, 'repairs').mockResolvedValue([])
    const onApplied = appliedCallback()
    render(
      <RepairWorkspace s={s} target={target} zones={zones} onClose={vi.fn()} onApplied={onApplied} />,
    )
    await screen.findByText(/预览已就绪/)
    fireEvent.click(screen.getByRole('button', { name: '应用修复' }))
    await waitFor(() => expect(apply).toHaveBeenCalledOnce())
    await screen.findByText(/网络中断/)
    // Switch to another preview with the same params_hash; the retired preview_id must not be reused.
    fireEvent.click(screen.getByRole('button', { name: /02 包装小字/ }))
    await waitFor(() => expect(api.repairPreview).toHaveBeenCalledTimes(2))
    await screen.findByText(/预览已就绪/)
    fireEvent.click(screen.getByRole('button', { name: '应用修复' }))
    await waitFor(() => expect(apply).toHaveBeenCalledTimes(2))
    const firstBody = apply.mock.calls[0][1] as Record<string, unknown>
    const secondBody = apply.mock.calls[1][1] as Record<string, unknown>
    expect(firstBody.preview_id).toBe('1'.repeat(32))
    expect(secondBody.preview_id).toBe('2'.repeat(32))
    expect(secondBody.request_id).not.toBe(firstBody.request_id)
    expect(history).toHaveBeenCalledTimes(2)
    await waitFor(() => expect(onApplied).toHaveBeenCalledOnce())
  })

  it('上一份响应丢失但已成功时，换预览也能从修复记录找回历史结果', async () => {
    const s = studio()
    vi.spyOn(api, 'repairPreviewCancel').mockResolvedValue({ removed: true })
    vi.spyOn(api, 'repairPreview')
      .mockResolvedValueOnce(previewResponse({ preview_id: '1'.repeat(32) }))
      .mockResolvedValue(previewResponse({ preview_id: '2'.repeat(32), target: rectOf(zones[1]), source: rectOf(zones[1]), effective_source: rectOf(zones[1]) }))
    const apply = vi.spyOn(api, 'repairApply').mockRejectedValueOnce(new StudioError('OFFLINE', '响应丢失'))
    const recovered = applied({ request_id: '4'.repeat(32), preview_id: '1'.repeat(32) })
    vi.spyOn(api, 'repairs')
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([recovered])
    const onApplied = appliedCallback()
    render(
      <RepairWorkspace s={s} target={target} zones={zones} onClose={vi.fn()} onApplied={onApplied} />,
    )
    await screen.findByText(/预览已就绪/)
    fireEvent.click(screen.getByRole('button', { name: '应用修复' }))
    await waitFor(() => expect(apply).toHaveBeenCalledOnce())
    recovered.request_id = (apply.mock.calls[0][1] as Record<string, string>).request_id
    await screen.findByText(/响应丢失/)
    fireEvent.click(screen.getByRole('button', { name: /02 包装小字/ }))
    await waitFor(() => expect(api.repairPreview).toHaveBeenCalledTimes(2))
    await screen.findByText(/预览已就绪/)
    await waitFor(() =>
      expect((screen.getByRole('button', { name: '应用修复' }) as HTMLButtonElement).disabled).toBe(false),
    )
    fireEvent.click(screen.getByRole('button', { name: '应用修复' }))
    await waitFor(() => expect(api.repairs).toHaveBeenCalledTimes(2))
    await waitFor(() => expect(onApplied).toHaveBeenCalledOnce(), { timeout: 1500 })
    expect(onApplied.mock.calls[0][0].version_id).toBe(recovered.version_id)
    // It must recover the earlier successful result rather than applying a new preview.
    expect(apply).toHaveBeenCalledOnce()
  })

  it('pendingApply 同一项目、当前预览、参数相同时重试复用 request_id', async () => {
    const s = studio()
    vi.spyOn(api, 'repairPreview').mockResolvedValue(previewResponse())
    vi.spyOn(api, 'repairPreviewCancel').mockResolvedValue({ removed: true })
    const apply = vi
      .spyOn(api, 'repairApply')
      .mockRejectedValueOnce(new StudioError('OFFLINE', '断线'))
      .mockResolvedValueOnce(applied())
    vi.spyOn(api, 'repairs').mockResolvedValue([])
    render(<RepairWorkspace s={s} target={target} zones={zones} onClose={vi.fn()} onApplied={vi.fn()} />)
    await screen.findByText(/预览已就绪/)
    fireEvent.click(screen.getByRole('button', { name: '应用修复' }))
    await waitFor(() => expect(apply).toHaveBeenCalledOnce())
    await screen.findByText(/断线/)
    fireEvent.click(screen.getByRole('button', { name: '重试应用修复' }))
    await waitFor(() => expect(apply).toHaveBeenCalledTimes(2))
    const first = apply.mock.calls[0][1] as Record<string, unknown>
    const second = apply.mock.calls[1][1] as Record<string, unknown>
    expect(second.request_id).toBe(first.request_id)
    expect(second.preview_id).toBe(first.preview_id)
    expect(second.params_hash).toBe(first.params_hash)
  })
})

describe('第三轮审查回归：对比分界线、放大与来源映射', () => {
  it('拖动图内分界线只改对比并同步滑杆，不重取样、不改选区，支持 Esc 与边界', async () => {
    const s = studio()
    const preview = vi.spyOn(api, 'repairPreview').mockResolvedValue(previewResponse())
    vi.spyOn(api, 'repairPreviewCancel').mockResolvedValue({ removed: true })
    const { container } = render(
      <RepairWorkspace s={s} target={target} zones={zones} onClose={vi.fn()} onApplied={vi.fn()} />,
    )
    await screen.findByText(/预览已就绪/)
    elementRect(container.querySelector('.repair-viewport')!)
    elementRect(container.querySelector('.repair-zoom')!)
    fireEvent.click(screen.getByRole('button', { name: '对比修复前后' }))
    const divider = container.querySelector('.repair-divider') as HTMLElement
    expect(divider).toBeTruthy()
    expect(divider.getAttribute('role')).toBe('separator')
    const slider = screen.getByLabelText('修复前后对比分割线') as HTMLInputElement
    expect(slider.value).toBe('50')
    fireEvent.pointerDown(divider, { button: 0, pointerId: 21, clientX: 100, clientY: 50 })
    fireEvent.pointerMove(divider, { button: 0, pointerId: 21, clientX: 140, clientY: 50 })
    expect(slider.value).toBe('70')
    fireEvent.pointerUp(divider, { pointerId: 21, clientX: 140, clientY: 50 })
    // Dragging the divider never generates a preview nor changes the target selection.
    expect(preview).toHaveBeenCalledOnce()
    expect(screen.getByText(/目标区域 60×30 像素/)).toBeTruthy()
    expect(screen.getByRole('button', { name: /01 品牌标识/ }).getAttribute('aria-pressed')).toBe('true')
    // Dragging beyond the edges clamps to 0/100 and Escape cancels the drag back to its origin.
    fireEvent.pointerDown(divider, { button: 0, pointerId: 22, clientX: 140, clientY: 50 })
    fireEvent.pointerMove(divider, { button: 0, pointerId: 22, clientX: 20, clientY: 50 })
    expect(slider.value).toBe('10')
    fireEvent.keyDown(window, { key: 'Escape' })
    expect(slider.value).toBe('70')
    expect(preview).toHaveBeenCalledOnce()
    fireEvent.pointerDown(divider, { button: 0, pointerId: 23, clientX: 140, clientY: 50 })
    fireEvent.pointerMove(divider, { button: 0, pointerId: 23, clientX: -100, clientY: 50 })
    expect(slider.value).toBe('0')
    fireEvent.pointerUp(divider, { pointerId: 23, clientX: -100, clientY: 50 })
    expect(container.querySelector('.repair-divider')).toBeNull()
  })

  it('放大修复区居中适配选区四边完整可见，平移缩放后目标框与分界线按同一变换计算', async () => {
    const s = studio()
    const preview = vi.spyOn(api, 'repairPreview').mockResolvedValue(previewResponse())
    vi.spyOn(api, 'repairPreviewCancel').mockResolvedValue({ removed: true })
    const { container } = render(
      <RepairWorkspace s={s} target={target} zones={zones} onClose={vi.fn()} onApplied={vi.fn()} />,
    )
    await screen.findByText(/预览已就绪/)
    elementRect(container.querySelector('.repair-viewport')!)
    elementRect(container.querySelector('.repair-zoom')!)
    fireEvent.click(screen.getByRole('button', { name: '放大修复区' }))
    const zoom = container.querySelector('.repair-zoom') as HTMLElement
    expect(zoom.style.transformOrigin.replace(/px/g, '').trim()).toBe('0 0')
    const match = zoom.style.transform.match(/translate\(([-0-9.]+)%, ([-0-9.]+)%\) scale\(([0-9.]+)\)/)
    expect(match).toBeTruthy()
    const z = Number(match![3])
    const tx = Number(match![1])
    const ty = Number(match![2])
    // Target zone is centered with 9% margins on both sides: never clipped, context preserved.
    const originX = 0.35
    const originY = 0.35
    expect(tx / 100 + z * originX).toBeCloseTo(0.5, 5)
    expect(ty / 100 + z * originY).toBeCloseTo(0.5, 5)
    const targetBox = container.querySelector('.repair-box.target') as HTMLElement
    const left = parseFloat(targetBox.style.left)
    const width = parseFloat(targetBox.style.width)
    expect(left).toBeGreaterThanOrEqual(8)
    expect(left + width).toBeLessThanOrEqual(92)
    expect(left + width / 2).toBeCloseTo(50, 1)
    // Toggle compare at 50% visible midpoint; divider stays visible in the centered viewport.
    fireEvent.click(screen.getByRole('button', { name: '对比修复前后' }))
    const divider = container.querySelector('.repair-divider') as HTMLElement
    expect(divider).toBeTruthy()
    expect(parseFloat(divider.style.left)).toBeCloseTo(50, 3)
    // Visible midpoint maps to image center originX, so preview right inset = (1-originX)*100.
    const previewLayer = container.querySelector('.repair-layer.preview') as HTMLImageElement
    expect(previewLayer.style.clipPath).toContain(
      String(Math.min(100, Math.max(0, (1 - originX) * 100))) + '%',
    )
    fireEvent.pointerDown(divider, { button: 0, pointerId: 31, clientX: 100, clientY: 50 })
    fireEvent.pointerMove(divider, { button: 0, pointerId: 31, clientX: 80, clientY: 50 })
    fireEvent.pointerUp(divider, { pointerId: 31, clientX: 80, clientY: 50 })
    expect((screen.getByLabelText('修复前后对比分割线') as HTMLInputElement).value).toBe('40')
    expect(parseFloat((container.querySelector('.repair-divider') as HTMLElement).style.left)).toBeCloseTo(40, 3)
    expect(preview).toHaveBeenCalledOnce()
  })

  it('试拍几何映射到原图实际区域，包含 repair 父链与未修改区域', () => {
    const zone = { x: 617 / 1080, y: 652 / 1440, w: 302 / 1080, h: 176 / 1440 }
    const mapped = mapTrialZone(zone, trialGeometryFixture)!
    expect(mapped).toBeTruthy()
    expect(Math.abs(mapped.x * 1086 - 330)).toBeLessThanOrEqual(1)
    expect(Math.abs(mapped.y * 1448 - 696)).toBeLessThanOrEqual(1)
    expect(Math.abs((mapped.x + mapped.w) * 1086 - 761)).toBeLessThanOrEqual(1)
    expect(Math.abs((mapped.y + mapped.h) * 1448 - 947)).toBeLessThanOrEqual(1)
    const repairA: SourceMappingRepair = {
      repair_id: 'ra',
      reference_asset_id: refAsset.id,
      target: { x: 0.1, y: 0.1, w: 0.2, h: 0.2 },
      source: { x: 0.55, y: 0.65, w: 0.1, h: 0.1 },
      effective_source: { x: 0.55, y: 0.65, w: 0.1, h: 0.1 },
      target_pixels: [],
      source_pixels: [],
      trial_geometry: trialGeometryFixture,
    }
    const repairB: SourceMappingRepair = {
      repair_id: 'rb',
      reference_asset_id: otherAsset.id,
      target: { x: 0.5, y: 0.5, w: 0.2, h: 0.15 },
      source: { x: 0.2, y: 0.2, w: 0.25, h: 0.18 },
      effective_source: { x: 0.2, y: 0.2, w: 0.25, h: 0.18 },
      target_pixels: [],
      source_pixels: [],
      trial_geometry: null,
    }
    const inZoneA = resolveZoneSource(
      { x: 0.12, y: 0.12, w: 0.05, h: 0.05 },
      { versionKind: 'repair', repairs: [repairB, repairA], trialGeometry: trialGeometryFixture, trialSourceAssetId: refAsset.id },
    )
    expect(inZoneA.kind).toBe('mapped')
    if (inZoneA.kind === 'mapped') {
      expect(inZoneA.assetId).toBe(refAsset.id)
      expect(inZoneA.zone).toEqual({ x: 0.56, y: 0.66, w: 0.025, h: 0.025 })
    }
    const inZoneB = resolveZoneSource(
      { x: 0.52, y: 0.52, w: 0.05, h: 0.05 },
      { versionKind: 'repair', repairs: [repairB, repairA], trialGeometry: trialGeometryFixture, trialSourceAssetId: refAsset.id },
    )
    expect(inZoneB).toMatchObject({ kind: 'mapped', assetId: otherAsset.id })
    if (inZoneB.kind === 'mapped') {
      expect(inZoneB.zone.x).toBeCloseTo(0.225, 6)
      expect(inZoneB.zone.y).toBeCloseTo(0.224, 6)
    }
    // An unrepaired trial region still maps through trial geometry.
    const untouched = resolveZoneSource(zone, {
      versionKind: 'repair',
      repairs: [repairB, repairA],
      trialGeometry: trialGeometryFixture,
      trialSourceAssetId: refAsset.id,
    })
    expect(untouched.kind).toBe('mapped')
    if (untouched.kind === 'mapped') expect(untouched.assetId).toBe(refAsset.id)
    // No reliable geometry or reference: do not show a wrong original.
    expect(
      resolveZoneSource(zone, { versionKind: 'trial', repairs: [], trialError: '缺少试拍几何记录' }),
    ).toEqual({ kind: 'unavailable', reason: '缺少试拍几何记录' })
    expect(
      resolveZoneSource(zone, {
        versionKind: 'upscale',
        sourceAssetId: refAsset.id,
        sourceSize: { width: 100, height: 200 },
        targetSize: { width: 200, height: 100 },
      }).kind,
    ).toBe('unavailable')
    expect(
      resolveZoneSource(zone, {
        versionKind: 'upscale',
        sourceAssetId: refAsset.id,
        sourceSize: { width: 200, height: 100 },
        targetSize: { width: 200, height: 100 },
      }).kind,
    ).toBe('default')
  })

  it('手动不同来源框映射到正确参考区域，修复版本链恢复不同参考图', () => {
    const targetBox = { x: 80 / 880, y: 97 / 600, w: 181 / 880, h: 88 / 600 }
    const sourceBox = { x: 547 / 880, y: 414 / 600, w: 252 / 880, h: 135 / 600 }
    const entry: SourceMappingRepair = {
      repair_id: 'rx',
      reference_asset_id: otherAsset.id,
      target: targetBox,
      source: sourceBox,
      effective_source: sourceBox,
      target_pixels: [80, 97, 261, 185],
      source_pixels: [547, 414, 799, 549],
      trial_geometry: null,
    }
    const mappedBox = mapRepairZone(targetBox, entry)!
    expect(mappedBox.x).toBeCloseTo(sourceBox.x, 5)
    expect(mappedBox.y).toBeCloseTo(sourceBox.y, 5)
    expect(mappedBox.w).toBeCloseTo(sourceBox.w, 5)
    expect(mappedBox.h).toBeCloseTo(sourceBox.h, 5)
    const resolved = resolveZoneSource(targetBox, { versionKind: 'repair', repairs: [entry] })
    expect(resolved).toMatchObject({ kind: 'mapped', assetId: otherAsset.id })
    if (resolved.kind === 'mapped') {
      expect(resolved.zone.x).toBeCloseTo(sourceBox.x, 5)
      expect(resolved.zone.y).toBeCloseTo(sourceBox.y, 5)
      expect(resolved.zone.w).toBeCloseTo(sourceBox.w, 5)
      expect(resolved.zone.h).toBeCloseTo(sourceBox.h, 5)
    }
    // Outside the repaired target region there is no reliable mapping for an alternate-reference repair.
    expect(resolveZoneSource({ x: 0, y: 0, w: 0.1, h: 0.1 }, { versionKind: 'repair', repairs: [entry] }).kind).toBe(
      'unavailable',
    )
    // Fallback chain directly from version metadata preserves all repairs newest-first.
    const versionB: Version = {
      ...baseVersion,
      id: '8'.repeat(32),
      kind: 'repair',
      parent_version_id: '7'.repeat(32),
      meta: {
        ...baseVersion.meta,
        repair: {
          repair_id: 'rb',
          reference_asset_id: otherAsset.id,
          target: targetBox,
          source: sourceBox,
          effective_source: sourceBox,
        },
      },
    }
    const versionA: Version = {
      ...baseVersion,
      id: '7'.repeat(32),
      kind: 'repair',
      parent_version_id: refAsset.id,
      meta: {
        ...baseVersion.meta,
        repair: {
          repair_id: 'ra',
          reference_asset_id: refAsset.id,
          target: { x: 0.1, y: 0.1, w: 0.2, h: 0.2 },
          source: { x: 0.15, y: 0.15, w: 0.2, h: 0.2 },
          effective_source: { x: 0.15, y: 0.15, w: 0.2, h: 0.2 },
        },
      },
    }
    const chain = repairEntriesFromVersion(versionB, [versionA, versionB])
    expect(chain.map((item) => item.reference_asset_id)).toEqual([otherAsset.id, refAsset.id])
  })

  it('参考选择器按解码后的视觉尺寸展示 880×600，而不是存储的 600×880', async () => {
    const targetExif: Asset = {
      ...otherAsset,
      id: '9'.repeat(32),
      original_filename: '目标竖拍.jpg',
      preview_url: '/api/v1/projects/' + pid + '/assets/' + '9'.repeat(32) + '/file',
      width: 600,
      height: 880,
    }
    const refExif: Asset = {
      ...refAsset,
      id: 'e'.repeat(32),
      original_filename: '来源竖拍.jpg',
      preview_url: '/api/v1/projects/' + pid + '/assets/' + 'e'.repeat(32) + '/file',
      width: 600,
      height: 880,
    }
    const s = studio({
      data: {
        info: { id: pid, name: 'EXIF 选择器' },
        assets: [targetExif, refExif],
        layers: [],
        versions: [],
        exports: [],
      },
      doc: { ref: refExif.id },
    })
    vi.stubGlobal('createImageBitmap', vi.fn(async () => ({ width: 880, height: 600, close: vi.fn() })))
    vi.spyOn(api, 'repairPreview').mockResolvedValue(
      previewResponse({
        target_version_id: null,
        target_asset_id: targetExif.id,
        reference_asset_id: refExif.id,
        width: 880,
        height: 600,
        source: { x: 80 / 880, y: 97 / 600, w: 181 / 880, h: 88 / 600 },
        effective_source: { x: 547 / 880, y: 414 / 600, w: 252 / 880, h: 135 / 600 },
        target_pixels: [80, 97, 261, 185],
        source_pixels: [547, 414, 799, 549],
      }),
    )
    vi.spyOn(api, 'repairPreviewCancel').mockResolvedValue({ removed: true })
    const exifTarget: Picture = {
      id: targetExif.id,
      name: targetExif.original_filename,
      width: 600,
      height: 880,
      url: targetExif.preview_url,
      asset: targetExif,
    }
    render(
      <RepairWorkspace
        s={s}
        target={exifTarget}
        zones={[{ id: 'z', name: '图形', x: 80 / 880, y: 97 / 600, w: 181 / 880, h: 88 / 600, checked: false }]}
        onClose={vi.fn()}
        onApplied={vi.fn()}
      />,
    )
    await waitFor(() => {
      const options = screen.getAllByRole('option').map((el) => el.textContent)
      expect(options.some((text) => text && text.includes('880×600'))).toBe(true)
      expect(options.every((text) => !text || !text.includes('600×880'))).toBe(true)
    })
  })
})

describe('第三轮审查回归：细节核对映射绘制', () => {
  it('细节核对按映射框绘制：并排显示各区域实际内容，叠加/差异把来源区域对齐到目标区域', () => {
    // Manual different-reference sample: target/source display 880x600, EXIF 6/8.
    const targetZone = { x: 80 / 880, y: 97 / 600, w: 181 / 880, h: 88 / 600 }
    const sourceZone = { x: 547 / 880, y: 414 / 600, w: 252 / 880, h: 135 / 600 }
    const plan = detailPlan({ width: 880, height: 600 }, targetZone)
    const second = secondImagePlan(plan, { width: 880, height: 600 }, sourceZone)!
    expect(second.dx + sourceZone.x * 880 * (second.dw / 880)).toBeCloseTo(plan.zoneLeft, 6)
    expect(second.dy + sourceZone.y * 600 * (second.dh / 600)).toBeCloseTo(plan.zoneTop, 6)
    expect(sourceZone.w * 880 * (second.dw / 880)).toBeCloseTo(plan.zoneWidth, 6)
    expect(sourceZone.h * 600 * (second.dh / 600)).toBeCloseTo(plan.zoneHeight, 6)
    // Trial sample: target 1080x1440 zone maps to original 1086x1448 crop and aligns in overlay/diff.
    const trialTarget = { x: 617 / 1080, y: 652 / 1440, w: 302 / 1080, h: 176 / 1440 }
    const trialSource = mapTrialZone(trialTarget, trialGeometryFixture)!
    const trialPlan = detailPlan({ width: 1080, height: 1440 }, trialTarget)
    const trialSecond = secondImagePlan(trialPlan, { width: 1086, height: 1448 }, trialSource)!
    expect(trialSecond.dx + trialSource.x * 1086 * (trialSecond.dw / 1086)).toBeCloseTo(
      trialPlan.zoneLeft,
      5,
    )
    expect(trialSecond.dy + trialSource.y * 1448 * (trialSecond.dh / 1448)).toBeCloseTo(
      trialPlan.zoneTop,
      5,
    )
    expect(trialSecond.dx).toBeLessThan(0)
    expect(trialSecond.dy).toBeLessThan(0)
  })
})

describe('第三轮审查回归：入口拖放遮罩与文案', () => {
  beforeEach(() => {
    HTMLDialogElement.prototype.showModal = function () {
      this.open = true
    }
    HTMLDialogElement.prototype.close = function () {
      this.open = false
    }
    vi.stubGlobal('createImageBitmap', vi.fn(async () => ({ close: vi.fn() })))
  })
  it('拖入、成功落点、无效文件与拖出都清除整窗遮罩，且不会重复导入', async () => {
    const createRepair = vi.fn(async () => undefined)
    const s = { id: pid, busy: false, createRepair } as unknown as Studio
    const { container } = render(
      <RepairEntry s={s} win={{ view: 'repair' }} close={vi.fn()} canvas={vi.fn()} />,
    )
    const dialog = container.querySelector('dialog')!
    expect(screen.getByText('框出错处，用原图里的细节替换')).toBeTruthy()
    expect(screen.getByText(/原稿会保留/)).toBeTruthy()
    expect(screen.getByText(/支持 PNG \/ JPG \/ WebP，最大 20 MB/)).toBeTruthy()
    const slots = container.querySelectorAll('.repair-entry-slot')
    expect(slots).toHaveLength(2)
    const a = new File(['a'], '成图一.jpg', { type: 'image/jpeg' })
    const b = new File(['b'], '参考一.jpg', { type: 'image/jpeg' })
    const dt = (files: File[]) => ({ files, types: ['Files'] })
    // Full event sequence: dragenter on dialog -> overlay; dragover/drop on slot -> overlay clears.
    fireEvent.dragEnter(dialog, { dataTransfer: dt([]) })
    expect(container.querySelector('.md-drop')).toBeTruthy()
    fireEvent.dragOver(slots[0], { dataTransfer: dt([a, b]) })
    fireEvent.drop(slots[0], { dataTransfer: dt([a, b]) })
    expect(container.querySelector('.md-drop')).toBeNull()
    await waitFor(() => expect(screen.getByText('成图一.jpg')).toBeTruthy())
    await waitFor(() => expect(screen.getByText('参考一.jpg')).toBeTruthy())
    expect(createImageBitmap).toHaveBeenCalledTimes(2)
    // An invalid drop also clears the overlay and keeps the previous selection.
    const bad = new File(['x'], '坏文件.svg', { type: 'image/svg+xml' })
    fireEvent.dragEnter(dialog, { dataTransfer: dt([]) })
    expect(container.querySelector('.md-drop')).toBeTruthy()
    fireEvent.dragOver(slots[1], { dataTransfer: dt([bad]) })
    fireEvent.drop(slots[1], { dataTransfer: dt([bad]) })
    expect(container.querySelector('.md-drop')).toBeNull()
    await screen.findByText(/静态图片/)
    expect(screen.getByText('参考一.jpg')).toBeTruthy()
    expect(within(slots[0] as HTMLElement).getByText('成图一.jpg')).toBeTruthy()
    // Dragging out of the dialog or cancelling drag clears the overlay too.
    fireEvent.dragEnter(dialog, { dataTransfer: dt([]) })
    expect(container.querySelector('.md-drop')).toBeTruthy()
    fireEvent.dragLeave(dialog, { relatedTarget: document.body })
    expect(container.querySelector('.md-drop')).toBeNull()
    fireEvent.dragEnter(dialog, { dataTransfer: dt([]) })
    expect(container.querySelector('.md-drop')).toBeTruthy()
    fireEvent.dragEnd(dialog, { dataTransfer: dt([]) })
    expect(container.querySelector('.md-drop')).toBeNull()
    // Drop on the dialog background still goes through the dialog add() path once.
    fireEvent.dragEnter(dialog, { dataTransfer: dt([]) })
    fireEvent.drop(dialog, { dataTransfer: dt([a]) })
    expect(container.querySelector('.md-drop')).toBeNull()
    await waitFor(() => expect(createImageBitmap).toHaveBeenCalledTimes(3))
  })
  it('示例状态只说明两处待修复，不解释样图生成细节', async () => {
    const createRepair = vi.fn(async () => undefined)
    const s = { id: pid, busy: false, createRepair } as unknown as Studio
    const file = new File(['x'], '示例.png', { type: 'image/png' })
    vi.spyOn(repairDemo, 'makeRepairDemo').mockResolvedValue({
      target: file,
      reference: file,
      zones: [
        { x: 0.1, y: 0.1, w: 0.2, h: 0.2 },
        { x: 0.2, y: 0.2, w: 0.2, h: 0.2 },
      ],
      name: '示例',
    })
    render(<RepairEntry s={s} win={{ view: 'repair' }} close={vi.fn()} canvas={vi.fn()} />)
    fireEvent.click(screen.getByRole('button', { name: /载入示例/ }))
    await screen.findAllByText('示例有两处待修复：商标和容量。')
    expect(screen.queryByText(/补上可见|内置样张|预置/)).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: '开始修复' }))
    await waitFor(() => expect(createRepair).toHaveBeenCalledOnce())
    const call = (createRepair.mock.calls as unknown as Array<
      [File, File, { zones?: unknown[]; trustedSource?: boolean } | undefined]
    >)[0]
    expect(call[2]?.trustedSource).toBe(true)
    expect(call[2]?.zones).toHaveLength(2)
  })
})


describe('第四轮审查回归：可见视窗对比与逐区来源映射', () => {
  it('非居中选区放大后分界线仍在可见中线，滑杆/把手/键盘按可见视窗同步并正确换算裁剪', async () => {
    const s = studio()
    const rightZone: Zone = {
      id: 'rz',
      name: '品牌标识',
      x: 617 / 1080,
      y: 652 / 1440,
      w: 302 / 1080,
      h: 176 / 1440,
      checked: false,
    }
    const preview = vi.spyOn(api, 'repairPreview').mockResolvedValue(
      previewResponse({
        target: rectOf(rightZone),
        source: rectOf(rightZone),
        effective_source: rectOf(rightZone),
        target_pixels: [617, 652, 919, 828],
        source_pixels: [617, 652, 919, 828],
      }),
    )
    vi.spyOn(api, 'repairPreviewCancel').mockResolvedValue({ removed: true })
    const { container } = render(
      <RepairWorkspace s={s} target={target} zones={[rightZone]} onClose={vi.fn()} onApplied={vi.fn()} />,
    )
    await screen.findByText(/预览已就绪/)
    elementRect(container.querySelector('.repair-viewport')!)
    elementRect(container.querySelector('.repair-zoom')!)
    fireEvent.click(screen.getByRole('button', { name: '放大修复区' }))
    const zoom = container.querySelector('.repair-zoom') as HTMLElement
    const match = zoom.style.transform.match(/translate\(([-0-9.]+)%, ([-0-9.]+)%\) scale\(([0-9.]+)\)/)
    expect(match).toBeTruthy()
    const z = Number(match![3])
    const originX = rightZone.x + rightZone.w / 2
    fireEvent.click(screen.getByRole('button', { name: '对比修复前后' }))
    const divider = container.querySelector('.repair-divider') as HTMLElement
    expect(divider).toBeTruthy()
    expect(parseFloat(divider.style.left)).toBeCloseTo(50, 3)
    const slider = screen.getByLabelText('修复前后对比分割线') as HTMLInputElement
    expect(slider.value).toBe('50')
    const previewLayer = container.querySelector('.repair-layer.preview') as HTMLImageElement
    // Visible 50% maps to image center originX even when the image is translated right.
    const clipAt = (visiblePercent: number) => {
      const imageX = originX + (visiblePercent / 100 - 0.5) / z
      return Math.min(100, Math.max(0, (1 - imageX) * 100))
    }
    const clipRight = () => Number(previewLayer.style.clipPath.match(/([0-9.]+)%/)![1])
    expect(clipRight()).toBeCloseTo(clipAt(50), 2)
    // Dragging to 77% of visible window updates the slider and divider to 77.
    fireEvent.pointerDown(divider, { button: 0, pointerId: 41, clientX: 100, clientY: 50 })
    fireEvent.pointerMove(divider, { button: 0, pointerId: 41, clientX: 154, clientY: 50 })
    fireEvent.pointerUp(divider, { pointerId: 41, clientX: 154, clientY: 50 })
    expect(slider.value).toBe('77')
    expect(parseFloat((container.querySelector('.repair-divider') as HTMLElement).style.left)).toBeCloseTo(77, 3)
    expect(clipRight()).toBeCloseTo(clipAt(77), 2)
    // Slider and keyboard operate on the same visible-window percentage.
    fireEvent.change(slider, { target: { value: '30' } })
    expect(parseFloat((container.querySelector('.repair-divider') as HTMLElement).style.left)).toBeCloseTo(30, 3)
    fireEvent.keyDown(container.querySelector('.repair-divider')!, { key: 'ArrowRight' })
    expect((screen.getByLabelText('修复前后对比分割线') as HTMLInputElement).value).toBe('32')
    // Hold-to-compare hides preview, releasing restores the same visible split.
    const holdButton = screen.getByRole('button', { name: '按住看修改前' })
    fireEvent.pointerDown(holdButton, { pointerId: 42 })
    expect(previewLayer.style.clipPath).toContain('100%')
    fireEvent.pointerUp(holdButton, { pointerId: 42 })
    expect(parseFloat((container.querySelector('.repair-divider') as HTMLElement).style.left)).toBeCloseTo(32, 3)
    // Full overview keeps the visible percentage meaningful.
    fireEvent.click(screen.getByRole('button', { name: '显示全图' }))
    expect(parseFloat((container.querySelector('.repair-divider') as HTMLElement).style.left)).toBeCloseTo(32, 3)
    expect(preview).toHaveBeenCalledOnce()
  })

  it('传入逐区来源映射时按当前区域切换正确素材与有效取样框，迟到响应不覆盖', async () => {
    const s = studio()
    const hint1 = { x: 0.12, y: 0.14, w: 0.2, h: 0.18 }
    const hint2 = { x: 0.55, y: 0.6, w: 0.25, h: 0.2 }
    const hints = [
      { zoneId: 'z1', referenceAssetId: refAsset.id, source: hint1 },
      { zoneId: 'z2', referenceAssetId: otherAsset.id, source: hint2 },
    ]
    const second = deferred<RepairPreview>()
    let call = 0
    const preview = vi.spyOn(api, 'repairPreview').mockImplementation(async () => {
      call++
      if (call === 2) return second.promise
      return previewResponse({
        preview_id: (call === 1 ? '1' : '3').repeat(32),
        target: rectOf(zones[call === 1 ? 0 : 1]),
        source: rectOf(zones[call === 1 ? 0 : 1]),
        effective_source: rectOf(zones[call === 1 ? 0 : 1]),
      })
    })
    vi.spyOn(api, 'repairPreviewCancel').mockResolvedValue({ removed: true })
    const { container } = render(
      <RepairWorkspace
        s={s}
        target={target}
        zones={zones}
        initialZoneId="z1"
        sourceHints={hints}
        onClose={vi.fn()}
        onApplied={vi.fn()}
      />,
    )
    await waitFor(() => expect(preview).toHaveBeenCalledTimes(1))
    expect(preview.mock.calls[0][1]).toMatchObject({
      reference_asset_id: refAsset.id,
      source: hint1,
      align: 'manual',
    })
    expect((screen.getByLabelText('参考原图') as HTMLSelectElement).value).toBe(refAsset.id)
    const sourceBox = () => container.querySelector('.repair-box.source:not(.effective)') as HTMLElement
    expect(parseFloat(sourceBox().style.left)).toBeCloseTo(12, 2)
    // Switch to zone 02: uses reference 2 and its recorded effective source box.
    fireEvent.click(screen.getByRole('button', { name: /02 包装小字/ }))
    await waitFor(() => expect(preview).toHaveBeenCalledTimes(2))
    expect(preview.mock.calls[1][1]).toMatchObject({
      reference_asset_id: otherAsset.id,
      source: hint2,
      align: 'manual',
    })
    expect((screen.getByLabelText('参考原图') as HTMLSelectElement).value).toBe(otherAsset.id)
    expect(parseFloat(sourceBox().style.left)).toBeCloseTo(55, 2)
    // Switch back to zone 01 before the late zone-02 preview response resolves.
    fireEvent.click(screen.getByRole('button', { name: /01 品牌标识/ }))
    await waitFor(() => expect(preview).toHaveBeenCalledTimes(3))
    expect(preview.mock.calls[2][1]).toMatchObject({
      reference_asset_id: refAsset.id,
      source: hint1,
      align: 'manual',
    })
    second.resolve(
      previewResponse({
        preview_id: '2'.repeat(32),
        target: rectOf(zones[1]),
        source: hint2,
        effective_source: hint2,
      }),
    )
    await new Promise((resolve) => setTimeout(resolve, 30))
    expect(screen.getByRole('button', { name: /01 品牌标识/ }).getAttribute('aria-pressed')).toBe('true')
    expect((screen.getByLabelText('参考原图') as HTMLSelectElement).value).toBe(refAsset.id)
    expect(parseFloat(sourceBox().style.left)).toBeCloseTo(12, 2)
  })

  it('来源映射异步到达会应用，但手动换参考图后不再被迟到映射覆盖', async () => {
    const s = studio()
    vi.spyOn(api, 'repairPreview').mockResolvedValue(previewResponse())
    vi.spyOn(api, 'repairPreviewCancel').mockResolvedValue({ removed: true })
    const hint = { x: 0.35, y: 0.25, w: 0.3, h: 0.2 }
    const props = {
      s,
      target,
      zones,
      initialZoneId: 'z1',
      onClose: vi.fn(),
      onApplied: vi.fn(),
    }
    const { container, rerender } = render(<RepairWorkspace {...props} />)
    await waitFor(() => expect(api.repairPreview).toHaveBeenCalledTimes(1))
    expect((screen.getByLabelText('参考原图') as HTMLSelectElement).value).toBe(refAsset.id)
    // Mapping arrives after opening: applies to the current zone.
    rerender(
      <RepairWorkspace
        {...props}
        sourceHints={[{ zoneId: 'z1', referenceAssetId: otherAsset.id, source: hint }]}
      />,
    )
    await waitFor(() => expect(api.repairPreview).toHaveBeenCalledTimes(2))
    expect((screen.getByLabelText('参考原图') as HTMLSelectElement).value).toBe(otherAsset.id)
    const sourceBox = () => container.querySelector('.repair-box.source:not(.effective)') as HTMLElement
    expect(parseFloat(sourceBox().style.left)).toBeCloseTo(35, 2)
    // Manual reference change overrides the hint and survives a re-render with a fresh hints array.
    fireEvent.change(screen.getByLabelText('参考原图'), { target: { value: refAsset.id } })
    await waitFor(() => expect(api.repairPreview).toHaveBeenCalledTimes(3))
    expect((screen.getByLabelText('参考原图') as HTMLSelectElement).value).toBe(refAsset.id)
    rerender(
      <RepairWorkspace
        {...props}
        sourceHints={[{ zoneId: 'z1', referenceAssetId: otherAsset.id, source: { ...hint } }]}
      />,
    )
    await new Promise((resolve) => setTimeout(resolve, 30))
    expect((screen.getByLabelText('参考原图') as HTMLSelectElement).value).toBe(refAsset.id)
    expect(parseFloat(sourceBox().style.left)).toBeCloseTo(20, 2)
    // Manual source reframing also works and is not overwritten by a late hint rerender.
    const refView = container.querySelector('.repair-ref-view') as HTMLElement
    elementRect(refView)
    await waitFor(() => expect(container.querySelector('.repair-ref-view img')).toBeTruthy())
    fireEvent.pointerDown(refView, { button: 0, pointerId: 51, clientX: 160, clientY: 80 })
    fireEvent.pointerMove(refView, { button: 0, pointerId: 51, clientX: 40, clientY: 20 })
    fireEvent.pointerUp(refView, { button: 0, pointerId: 51, clientX: 40, clientY: 20 })
    await waitFor(() => expect(api.repairPreview).toHaveBeenCalledTimes(4))
    expect(parseFloat(sourceBox().style.left)).toBeCloseTo(20, 2)
    expect(parseFloat(sourceBox().style.width)).toBeCloseTo(60, 2)
    rerender(
      <RepairWorkspace
        {...props}
        sourceHints={[{ zoneId: 'z1', referenceAssetId: otherAsset.id, source: { ...hint } }]}
      />,
    )
    await new Promise((resolve) => setTimeout(resolve, 30))
    expect(parseFloat(sourceBox().style.left)).toBeCloseTo(20, 2)
    expect(parseFloat(sourceBox().style.width)).toBeCloseTo(60, 2)
  })
})

describe('第四轮审查回归：核对按钮文案同步', () => {
  it('核对按钮文字与无障碍名称同步，无法定位时显示禁用原因', () => {
    expect(proofConfirmLabel({ allChecked: false, checked: false })).toBe('确认此处')
    expect(proofConfirmLabel({ allChecked: false, checked: true })).toBe('下一处')
    expect(proofConfirmLabel({ allChecked: true, checked: true })).toBe('完成核对')
    expect(
      proofConfirmLabel({ unavailable: '该区域缺少可定位的原图对照', allChecked: false, checked: true }),
    ).toBe('无法核对')
  })
})

describe('第四轮审查回归：入口与冲突提示精简', () => {
  beforeEach(() => {
    HTMLDialogElement.prototype.showModal = function () {
      this.open = true
    }
    HTMLDialogElement.prototype.close = function () {
      this.open = false
    }
    vi.stubGlobal('createImageBitmap', vi.fn(async () => ({ close: vi.fn() })))
  })
  it('入口空白预览只保留一处未选择提示', () => {
    const s = { id: pid, busy: false, createRepair: vi.fn() } as unknown as Studio
    render(<RepairEntry s={s} win={{ view: 'repair' }} close={vi.fn()} canvas={vi.fn()} />)
    expect(screen.getAllByText('还没有选择成图')).toHaveLength(1)
    expect(screen.queryByText('尚未选择成图')).toBeNull()
    expect(screen.getAllByText('还没有选择参考原图')).toHaveLength(1)
    expect(screen.queryByText('尚未选择参考原图')).toBeNull()
  })
  it('无选区时右侧只保留一处框选引导', async () => {
    const s = studio()
    vi.spyOn(api, 'repairPreview').mockResolvedValue(previewResponse())
    vi.spyOn(api, 'repairPreviewCancel').mockResolvedValue({ removed: true })
    render(
      <RepairWorkspace s={s} target={target} zones={[]} onClose={vi.fn()} onApplied={vi.fn()} />,
    )
    await waitFor(() => expect(screen.queryByText(/请先选择已有核对区域/)).toBeTruthy())
    expect(screen.getAllByText(/拖出/)).toHaveLength(1)
  })
})


describe('第五轮审查回归：示例来源提示与下一处导航', () => {
  it('下一处优先可用未核对项，否则仍定位未核对/不可用项，避免停留在当前项', () => {
    const all = [
      { id: 'a', checked: true },
      { id: 'b', checked: false },
      { id: 'c', checked: false },
    ]
    expect(nextProofZoneId(all, 'a', (id) => id === 'c')).toBe('c')
    expect(nextProofZoneId(all, 'a', () => false)).toBe('b')
    expect(nextProofZoneId(all, 'b', () => false)).toBe('c')
    expect(nextProofZoneId(all, 'c', () => false)).toBe('b')
    expect(nextProofZoneId([{ id: 'a', checked: true }], 'a', () => true)).toBeUndefined()
  })
  it('画布状态可持久化显式示例来源提示，重开后仍可读取', () => {
    const doc = readState({
      editions: {
        a: {
          zones: [{ id: 'z2', name: '包装小字', x: 0.41, y: 0.757, w: 0.19, h: 0.047 }],
          sourceHints: [
            { zoneId: 'z2', referenceAssetId: refAsset.id, x: 0.41, y: 0.757, w: 0.19, h: 0.047 },
          ],
        },
      },
    })
    expect(doc.editions.a.sourceHints).toEqual([
      { zoneId: 'z2', referenceAssetId: refAsset.id, x: 0.41, y: 0.757, w: 0.19, h: 0.047 },
    ])
  })
  it('受信任示例预置提示仅匹配同区，且手动修复记录优先；任意用户图无提示仍为不可用', () => {
    const zone = { id: 'z2', ...{ x: 0.41, y: 0.757, w: 0.19, h: 0.047 } }
    const hint = {
      zoneId: 'z2',
      referenceAssetId: refAsset.id,
      x: zone.x,
      y: zone.y,
      w: zone.w,
      h: zone.h,
    }
    const byHint = resolveZoneSource(zone, { versionKind: 'repair', repairs: [], trustedHints: [hint] })
    expect(byHint).toMatchObject({ kind: 'mapped', assetId: refAsset.id })
    if (byHint.kind === 'mapped') expect(byHint.zone).toEqual({ x: zone.x, y: zone.y, w: zone.w, h: zone.h })
    expect(
      resolveZoneSource({ ...zone, id: 'other' }, { versionKind: 'repair', repairs: [], trustedHints: [hint] }).kind,
    ).toBe('unavailable')
    expect(
      resolveZoneSource(zone, { versionKind: 'repair', repairs: [] }).kind,
    ).toBe('unavailable')
    const entry: SourceMappingRepair = {
      repair_id: 'r',
      reference_asset_id: otherAsset.id,
      target: { x: zone.x, y: zone.y, w: zone.w, h: zone.h },
      source: { x: 0.1, y: 0.2, w: 0.2, h: 0.1 },
      effective_source: { x: 0.1, y: 0.2, w: 0.2, h: 0.1 },
      target_pixels: [],
      source_pixels: [],
      trial_geometry: null,
    }
    const preferred = resolveZoneSource(zone, {
      versionKind: 'repair',
      repairs: [entry],
      trustedHints: [hint],
    })
    expect(preferred).toMatchObject({ kind: 'mapped', assetId: otherAsset.id })
    if (preferred.kind === 'mapped') expect(preferred.zone).toEqual(entry.effective_source)
  })
})

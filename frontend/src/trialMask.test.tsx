// @vitest-environment jsdom
import { act, cleanup, renderHook, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { blank, type Edition } from './recipe'
import type { Studio } from './studio'
import type { Picture } from './document'
import { api } from './api'
import { editMasks, loadPixels, maskStart, merge, sourceHasAlpha } from './render'
import { mappedTrialMask, mappedTrialOriginal } from './trialRender'
import { useArtwork } from './Artwork'

vi.mock('./render', () => ({
  drawBoard: vi.fn(),
  stage: vi.fn(),
  applyTone: vi.fn(),
  editMasks: vi.fn(),
  loadPixels: vi.fn(),
  maskStart: vi.fn(),
  merge: vi.fn(),
  surface: vi.fn((width: number, height: number) => ({ width, height })),
  ctx: vi.fn(() => ({})),
  png: vi.fn(),
  sourceHasAlpha: vi.fn(),
}))
vi.mock('./trialRender', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./trialRender')>()
  return {
    ...actual,
    mappedTrialMask: vi.fn(),
    mappedTrialOriginal: vi.fn(),
  }
})

type Mock = ReturnType<typeof vi.fn>
const loadMock = loadPixels as unknown as Mock
const maskMock = maskStart as unknown as Mock
const mergeMock = merge as unknown as Mock
const masksMock = editMasks as unknown as Mock
const alphaMock = sourceHasAlpha as unknown as Mock
const mappedMock = mappedTrialMask as unknown as Mock
const mappedOriginalMock = mappedTrialOriginal as unknown as Mock

function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (error: unknown) => void
  const pending = new Promise<T>((ok, no) => {
    resolve = ok
    reject = no
  })
  return { pending, resolve, reject }
}

type FakeCanvas = HTMLCanvasElement & { alpha?: boolean; label?: string }
const canvas = (label: string, width: number, height: number, alpha = false) =>
  ({ label, width, height, alpha }) as unknown as FakeCanvas
const baseA = canvas('baseA', 1080, 1440)
const baseB = canvas('baseB', 1080, 1440)
const origA = canvas('origA', 1254, 1254, true)
const origB = canvas('origB', 1254, 1254, true)
const assetA = {
  id: 'orig-a',
  preview_url: 'orig-a-url',
  original_filename: 'box-a.png',
  width: 1254,
  height: 1254,
}
const assetB = {
  id: 'orig-b',
  preview_url: 'orig-b-url',
  original_filename: 'box-b.png',
  width: 1254,
  height: 1254,
}
const version = (id: string, assetId: string) =>
  ({
    id,
    kind: 'trial',
    file_url: 'trial-' + id,
    width: 1080,
    height: 1440,
    is_current: true,
    meta: { source_asset_id: assetId },
  }) as never
const picture = (id: string, assetId: string): Picture => ({
  id,
  name: '试拍 ' + id,
  width: 1080,
  height: 1440,
  url: 'trial-' + id,
  version: version(id, assetId),
})
const study = {
  id: 'p1',
  demo: false,
  doc: {
    editions: {},
    opacity: 100,
    blend: 'normal',
    previewLight: false,
    hidden: [],
  },
  data: { assets: [assetA, assetB], layers: [] },
  history: [],
  tasks: [],
} as unknown as Studio

const geometry = (versionId: string, assetId: string) => ({
  trial_version_id: versionId,
  source_asset_id: assetId,
  canvas_width: 1254,
  canvas_height: 1254,
  trial_canvas: [1080, 1440] as [number, number],
  crop: [50, 60] as [number, number],
  cut_size: [1100, 1150] as [number, number],
  keep: false,
  factor: 1.1,
  left: 120,
  top: 200,
  photo_size: [1100, 1150] as [number, number],
  scale: 1,
  x: 0.62,
  y: 0.85,
})

const trialVersion = (
  id = 'v-trial',
  assetId = 'orig-a',
  extra: Record<string, unknown> = {},
) =>
  ({
    id,
    kind: 'trial',
    file_url: 'trial-' + id,
    width: 1080,
    height: 1440,
    is_current: true,
    meta: {
      source_asset_id: assetId,
      trial: { channel_key: '3:4', scene: 'ice', scale: 1, x: 0.62, y: 0.85, shadow: true, keep: false },
    },
    ...extra,
  }) as never

const repairVersion = (
  id: string,
  parent: string,
  referenceAssetId: string,
  extra: Record<string, unknown> = {},
) =>
  ({
    id,
    kind: 'repair',
    parent_version_id: parent,
    file_url: 'repair-' + id,
    width: 1080,
    height: 1440,
    is_current: true,
    meta: {
      source_asset_id: referenceAssetId,
      repair: { reference_asset_id: referenceAssetId },
    },
    ...extra,
  }) as never

const pictureOf = (version: ReturnType<typeof trialVersion>): Picture => ({
  id: (version as { id: string }).id,
  name: '版本',
  width: 1080,
  height: 1440,
  url: (version as { file_url: string }).file_url,
  version: version as never,
})

const studyWith = (versions: unknown[]): Studio =>
  ({
    ...study,
    data: { ...(study as unknown as { data: object }).data, versions },
  }) as unknown as Studio

beforeEach(() => {
  loadMock.mockReset()
  maskMock.mockReset()
  mergeMock.mockReset()
  masksMock.mockReset()
  alphaMock.mockReset()
  mappedMock.mockReset()
  mappedOriginalMock.mockReset()
  loadMock.mockImplementation(async (pic: Picture) => {
    if (pic.url === 'trial-v1') return baseA
    if (pic.url === 'trial-v2') return baseB
    if (pic.url === 'orig-a-url') return origA
    if (pic.url === 'orig-b-url') return origB
    throw Error('missing image ' + pic.url)
  })
  masksMock.mockImplementation((start: unknown) => ({ subject: start, patch: start }))
  mergeMock.mockImplementation((base: unknown) => ({ merged: true, base }))
  maskMock.mockImplementation(
    (base: unknown, source: unknown, mode: unknown) => ({ kind: 'mask', base, source, mode }),
  )
  alphaMock.mockImplementation((src: { alpha?: boolean } | undefined) => !!src?.alpha)
  mappedMock.mockImplementation(
    (orig: unknown, geom: unknown, target: unknown) => ({
      kind: 'mapped',
      orig,
      geom,
      target,
    }),
  )
  mappedOriginalMock.mockImplementation(
    (orig: unknown, geom: unknown, target: unknown) => ({
      kind: 'mapped-original',
      orig,
      geom,
      target,
    }),
  )
})
afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  loadMock.mockReset()
  maskMock.mockReset()
  mergeMock.mockReset()
  masksMock.mockReset()
  alphaMock.mockReset()
  mappedMock.mockReset()
  mappedOriginalMock.mockReset()
})

describe('试拍透明原图蒙版映射（useArtwork）', () => {
  it('原图与几何加载期间不先用边缘估算；就绪后才把原图透明 alpha 映射交给蒙版', async () => {
    const mapping = vi.spyOn(api, 'repairSourceMapping')
    const origHold = deferred<HTMLCanvasElement>()
    const mapHold = deferred<Awaited<ReturnType<typeof api.repairSourceMapping>>>()
    mapping.mockReturnValue(mapHold.pending)
    loadMock.mockImplementation(async (pic: Picture) => {
      if (pic.url === 'trial-v1') return baseA
      if (pic.url === 'orig-a-url') return origHold.pending
      throw Error('unexpected ' + pic.url)
    })
    const { result } = renderHook(() => useArtwork(study, picture('v1', 'orig-a')))
    await waitFor(() => expect(result.current.base).toBe(baseA))
    // 原图尚未载入：不能先按成片边缘估算出一帧错蒙版并允许导出
    expect(result.current.masks).toBeNull()
    expect(result.current.merged).toBeNull()
    expect(maskMock).not.toHaveBeenCalled()
    expect(mapping).not.toHaveBeenCalled()
    await act(async () => origHold.resolve(origA))
    await waitFor(() => expect(mapping).toHaveBeenCalledWith('p1', 'v1'))
    // 透明几何尚在读取：仍不能产出边缘估算蒙版
    expect(result.current.masks).toBeNull()
    expect(result.current.merged).toBeNull()
    expect(maskMock).not.toHaveBeenCalled()
    await act(async () =>
      mapHold.resolve({
        version_id: 'v1',
        kind: 'trial',
        reference_asset_id: 'orig-a',
        trial_source_asset_id: 'orig-a',
        trial_geometry: geometry('v1', 'orig-a'),
        trial_error: null,
        repairs: [],
      }),
    )
    await waitFor(() => expect(result.current.merged).toBeTruthy())
    expect(result.current.maskSource).toBe('trial-alpha')
    expect(mappedMock).toHaveBeenCalledWith(origA, geometry('v1', 'orig-a'), {
      width: 1080,
      height: 1440,
    })
    const call = maskMock.mock.calls.at(-1)
    expect(call?.[0]).toBe(baseA)
    expect(call?.[1]).toEqual({
      kind: 'mapped',
      orig: origA,
      geom: geometry('v1', 'orig-a'),
      target: { width: 1080, height: 1440 },
    })
    expect(call?.[2]).toBe('auto')
    expect(call?.[3]).toBe(false)
  })

  it('原始图不透明时维持边缘估算退路，不请求试拍几何也不等待映射', async () => {
    alphaMock.mockReturnValue(false)
    const mapping = vi.spyOn(api, 'repairSourceMapping')
    const { result } = renderHook(() => useArtwork(study, picture('v1', 'orig-a')))
    await waitFor(() => expect(result.current.merged).toBeTruthy())
    expect(mapping).not.toHaveBeenCalled()
    expect(mappedMock).not.toHaveBeenCalled()
    expect(result.current.maskSource).toBe('edge')
    const call = maskMock.mock.calls.at(-1)
    expect(call?.[0]).toBe(baseA)
    expect(call?.[1]).toBeNull()
    expect(call?.[2]).toBe('auto')
  })

  it('空白蒙版等明确自定义选择优先，不被透明映射覆盖', async () => {
    const mapping = vi.spyOn(api, 'repairSourceMapping')
    const { result } = renderHook(() =>
      useArtwork(study, picture('v1', 'orig-a'), { ...blank, baseMask: 'empty' } as Edition),
    )
    await waitFor(() => expect(result.current.merged).toBeTruthy())
    expect(mapping).not.toHaveBeenCalled()
    expect(mappedMock).not.toHaveBeenCalled()
    expect(result.current.maskSource).toBe('empty')
    const urls = loadMock.mock.calls.map(([pic]) => (pic as Picture).url)
    expect(urls).toContain('trial-v1')
    expect(urls).not.toContain('orig-a-url')
    const call = maskMock.mock.calls.at(-1)
    expect(call?.[1]).toBeNull()
    expect(call?.[2]).toBe('empty')
  })

  it('切换到另一件试拍后迟到的旧几何不会覆盖当前主体蒙版', async () => {
    const mapping = vi.spyOn(api, 'repairSourceMapping')
    const mapA = deferred<Awaited<ReturnType<typeof api.repairSourceMapping>>>()
    const mapB = deferred<Awaited<ReturnType<typeof api.repairSourceMapping>>>()
    mapping.mockImplementation((_id, versionId) =>
      versionId === 'v1' ? mapA.pending : mapB.pending,
    )
    const { result, rerender } = renderHook(({ pic }) => useArtwork(study, pic), {
      initialProps: { pic: picture('v1', 'orig-a') },
    })
    await waitFor(() => expect(mapping).toHaveBeenCalledWith('p1', 'v1'))
    rerender({ pic: picture('v2', 'orig-b') })
    await waitFor(() => expect(mapping).toHaveBeenCalledWith('p1', 'v2'))
    expect(result.current.merged).toBeNull()
    await act(async () =>
      mapB.resolve({
        version_id: 'v2',
        kind: 'trial',
        reference_asset_id: 'orig-b',
        trial_source_asset_id: 'orig-b',
        trial_geometry: geometry('v2', 'orig-b'),
        trial_error: null,
        repairs: [],
      }),
    )
    await waitFor(() => expect(result.current.merged).toBeTruthy())
    expect(result.current.maskSource).toBe('trial-alpha')
    expect(mappedMock).toHaveBeenCalledWith(origB, geometry('v2', 'orig-b'), {
      width: 1080,
      height: 1440,
    })
    const before = mappedMock.mock.calls.length
    await act(async () =>
      mapA.resolve({
        version_id: 'v1',
        kind: 'trial',
        reference_asset_id: 'orig-a',
        trial_source_asset_id: 'orig-a',
        trial_geometry: geometry('v1', 'orig-a'),
        trial_error: null,
        repairs: [],
      }),
    )
    await act(async () => Promise.resolve())
    expect(mappedMock.mock.calls.length).toBe(before)
    expect(mappedMock.mock.calls.some(([orig]) => orig === origA)).toBe(false)
  })

  it('几何来源与当前原图不一致时拒绝映射并退回边缘估算', async () => {
    vi.spyOn(api, 'repairSourceMapping').mockResolvedValue({
      version_id: 'v1',
      kind: 'trial',
      reference_asset_id: 'orig-a',
      trial_source_asset_id: 'other-asset',
      trial_geometry: geometry('v1', 'other-asset'),
      trial_error: null,
      repairs: [],
    })
    const { result } = renderHook(() => useArtwork(study, picture('v1', 'orig-a')))
    await waitFor(() => expect(result.current.merged).toBeTruthy())
    expect(mappedMock).not.toHaveBeenCalled()
    expect(result.current.maskSource).toBe('edge')
    const call = maskMock.mock.calls.at(-1)
    expect(call?.[1]).toBeNull()
  })

  it('透明试拍开启叠回原图主体时，传给 merge 的是按几何对齐后的原图而非方形原图', async () => {
    vi.spyOn(api, 'repairSourceMapping').mockResolvedValue({
      version_id: 'v1',
      kind: 'trial',
      reference_asset_id: 'orig-a',
      trial_source_asset_id: 'orig-a',
      trial_geometry: geometry('v1', 'orig-a'),
      trial_error: null,
      repairs: [],
    })
    const { result } = renderHook(() =>
      useArtwork(study, picture('v1', 'orig-a'), {
        ...blank,
        baseMask: 'auto',
        restore: true,
      } as Edition),
    )
    await waitFor(() => expect(result.current.merged).toBeTruthy())
    expect(result.current.maskSource).toBe('trial-alpha')
    expect(mappedOriginalMock).toHaveBeenCalledWith(origA, geometry('v1', 'orig-a'), {
      width: 1080,
      height: 1440,
    })
    const mapped = mappedOriginalMock.mock.results.at(-1)?.value
    const mergeArgs = mergeMock.mock.calls.at(-1)!
    expect(mergeArgs[5]).toBe(mapped)
    expect(mergeArgs[5]).not.toBe(origA)
  })

  it('保护主体自动合成路径也使用对齐原图，不把方形原图直接拉伸覆盖', async () => {
    vi.spyOn(api, 'repairSourceMapping').mockResolvedValue({
      version_id: 'v1',
      kind: 'trial',
      reference_asset_id: 'orig-a',
      trial_source_asset_id: 'orig-a',
      trial_geometry: geometry('v1', 'orig-a'),
      trial_error: null,
      repairs: [],
    })
    const { result } = renderHook(() =>
      useArtwork(study, picture('v1', 'orig-a'), {
        ...blank,
        baseMask: 'auto',
        restore: false,
        protect: true,
        autoOriginal: true,
        zones: [{ id: 'z1', x: 0.2, y: 0.2, w: 0.3, h: 0.3, checked: true }],
      } as Edition),
    )
    await waitFor(() => expect(result.current.merged).toBeTruthy())
    expect(mappedOriginalMock).toHaveBeenCalledWith(origA, geometry('v1', 'orig-a'), {
      width: 1080,
      height: 1440,
    })
    const mapped = mappedOriginalMock.mock.results.at(-1)?.value
    const mergeArgs = mergeMock.mock.calls.at(-1)!
    expect(mergeArgs[3]).toEqual(expect.objectContaining({ restore: true }))
    expect(mergeArgs[5]).toBe(mapped)
  })

  it('缺少试拍几何时回退原有行为，不套用不可信变换', async () => {
    vi.spyOn(api, 'repairSourceMapping').mockResolvedValue({
      version_id: 'v1',
      kind: 'trial',
      reference_asset_id: 'orig-a',
      trial_source_asset_id: 'orig-a',
      trial_geometry: null,
      trial_error: '缺少试拍几何',
      repairs: [],
    })
    const { result } = renderHook(() =>
      useArtwork(study, picture('v1', 'orig-a'), {
        ...blank,
        baseMask: 'auto',
        restore: true,
      } as Edition),
    )
    await waitFor(() => expect(result.current.merged).toBeTruthy())
    expect(mappedMock).not.toHaveBeenCalled()
    expect(mappedOriginalMock).not.toHaveBeenCalled()
    expect(result.current.maskSource).toBe('edge')
    expect(mergeMock.mock.calls.at(-1)?.[5]).toBe(origA)
  })

  it('透明试拍的同尺寸 repair 版本复用祖先几何映射蒙版，并对齐叠回原图', async () => {
    const tv = trialVersion('tv', 'orig-a')
    const rv = repairVersion('rv', 'tv', 'orig-a')
    const geo = geometry('tv', 'orig-a')
    const mapping = vi.spyOn(api, 'repairSourceMapping').mockResolvedValue({
      version_id: 'rv',
      kind: 'repair',
      reference_asset_id: 'orig-a',
      trial_source_asset_id: 'orig-a',
      trial_geometry: geo,
      trial_error: null,
      repairs: [],
    })
    loadMock.mockImplementation(async (pic: Picture) => {
      if (pic.url === 'repair-rv') return baseA
      if (pic.url === 'orig-a-url') return origA
      throw Error('unexpected ' + pic.url)
    })
    const { result } = renderHook(() =>
      useArtwork(studyWith([tv, rv]), pictureOf(rv), {
        ...blank,
        baseMask: 'auto',
        restore: true,
      } as Edition),
    )
    await waitFor(() => expect(mapping).toHaveBeenCalledWith('p1', 'rv'))
    await waitFor(() => expect(result.current.merged).toBeTruthy())
    expect(result.current.maskSource).toBe('trial-alpha')
    expect(mappedMock).toHaveBeenCalledWith(origA, geo, { width: 1080, height: 1440 })
    expect(maskedOnceSource()).toEqual({
      kind: 'mapped',
      orig: origA,
      geom: geo,
      target: { width: 1080, height: 1440 },
    })
    expect(mappedOriginalMock).toHaveBeenCalledWith(origA, geo, { width: 1080, height: 1440 })
    const mapped = mappedOriginalMock.mock.results.at(-1)?.value
    const mergeArgs = mergeMock.mock.calls.at(-1)!
    expect(mergeArgs[5]).toBe(mapped)
    expect(mergeArgs[5]).not.toBe(origA)
  })

  it('repair 来源换成另一张图时拒绝套用祖先试拍几何并退回原有行为', async () => {
    const tv = trialVersion('tv', 'orig-a')
    const rv = repairVersion('rv', 'tv', 'orig-b')
    const mapping = vi.spyOn(api, 'repairSourceMapping').mockResolvedValue({
      version_id: 'rv',
      kind: 'repair',
      reference_asset_id: 'orig-a',
      trial_source_asset_id: 'orig-a',
      trial_geometry: geometry('tv', 'orig-a'),
      trial_error: null,
      repairs: [],
    })
    loadMock.mockImplementation(async (pic: Picture) => {
      if (pic.url === 'repair-rv') return baseA
      if (pic.url === 'orig-b-url') return origB
      throw Error('unexpected ' + pic.url)
    })
    const { result } = renderHook(() =>
      useArtwork(studyWith([tv, rv]), pictureOf(rv), {
        ...blank,
        baseMask: 'auto',
        restore: true,
      } as Edition),
    )
    await waitFor(() => expect(result.current.merged).toBeTruthy())
    expect(mapping).toHaveBeenCalledWith('p1', 'rv')
    expect(mappedMock).not.toHaveBeenCalled()
    expect(mappedOriginalMock).not.toHaveBeenCalled()
    expect(result.current.maskSource).toBe('edge')
    expect(maskMock.mock.calls.at(-1)?.[1]).toBeNull()
    expect(mergeMock.mock.calls.at(-1)?.[5]).toBe(origB)
  })

  it('repair 元数据参考图与祖先试拍原图不一致时拒绝套用几何', async () => {
    const tv = trialVersion('tv', 'orig-a')
    const rv = repairVersion('rv', 'tv', 'orig-a')
    ;(rv as unknown as { meta: { repair: { reference_asset_id: string } } }).meta.repair.reference_asset_id =
      'orig-b'
    vi.spyOn(api, 'repairSourceMapping').mockResolvedValue({
      version_id: 'rv',
      kind: 'repair',
      reference_asset_id: 'orig-a',
      trial_source_asset_id: 'orig-a',
      trial_geometry: geometry('tv', 'orig-a'),
      trial_error: null,
      repairs: [],
    })
    loadMock.mockImplementation(async (pic: Picture) => {
      if (pic.url === 'repair-rv') return baseA
      if (pic.url === 'orig-a-url') return origA
      throw Error('unexpected ' + pic.url)
    })
    const { result } = renderHook(() =>
      useArtwork(studyWith([tv, rv]), pictureOf(rv), {
        ...blank,
        baseMask: 'auto',
      } as Edition),
    )
    await waitFor(() => expect(result.current.merged).toBeTruthy())
    expect(mappedMock).not.toHaveBeenCalled()
    expect(mappedOriginalMock).not.toHaveBeenCalled()
    expect(result.current.maskSource).toBe('edge')
  })

  it('repair 指定图层蒙版保持优先，不被透明原图映射覆盖', async () => {
    const tv = trialVersion('tv', 'orig-a')
    const rv = repairVersion('rv', 'tv', 'orig-a')
    const maskCanvas = canvas('layer-mask', 1080, 1440)
    const mapping = vi.spyOn(api, 'repairSourceMapping')
    loadMock.mockImplementation(async (pic: Picture) => {
      if (pic.url === 'repair-rv') return baseA
      if (pic.url === 'layer-mask-url') return maskCanvas
      throw Error('unexpected ' + pic.url)
    })
    const layered = {
      ...(studyWith([tv, rv]) as unknown as { data: Record<string, unknown> }),
      data: {
        ...(study as unknown as { data: Record<string, unknown> }).data,
        versions: [tv, rv],
        layers: [{ id: 'mask-layer', mask_url: 'layer-mask-url', asset_id: 'orig-a' }],
      },
    } as unknown as Studio
    const { result } = renderHook(() =>
      useArtwork(layered, pictureOf(rv), {
        ...blank,
        baseMask: 'auto',
      } as Edition),
    )
    await waitFor(() => expect(result.current.merged).toBeTruthy())
    expect(mapping).not.toHaveBeenCalled()
    expect(mappedMock).not.toHaveBeenCalled()
    expect(result.current.maskSource).toBe('layer')
    expect(maskMock.mock.calls.at(-1)?.[1]).toBe(maskCanvas)
  })

  it('repair 指定图层蒙版同时开启叠回原图主体时，仍保留指定蒙版并对齐原图', async () => {
    const tv = trialVersion('tv', 'orig-a')
    const rv = repairVersion('rv', 'tv', 'orig-a')
    const geo = geometry('tv', 'orig-a')
    const maskCanvas = canvas('layer-mask', 1080, 1440)
    vi.spyOn(api, 'repairSourceMapping').mockResolvedValue({
      version_id: 'rv',
      kind: 'repair',
      reference_asset_id: 'orig-a',
      trial_source_asset_id: 'orig-a',
      trial_geometry: geo,
      trial_error: null,
      repairs: [],
    })
    loadMock.mockImplementation(async (pic: Picture) => {
      if (pic.url === 'repair-rv') return baseA
      if (pic.url === 'orig-a-url') return origA
      if (pic.url === 'layer-mask-url') return maskCanvas
      throw Error('unexpected ' + pic.url)
    })
    const layered = {
      ...(studyWith([tv, rv]) as unknown as { data: Record<string, unknown> }),
      data: {
        ...(study as unknown as { data: Record<string, unknown> }).data,
        versions: [tv, rv],
        layers: [{ id: 'mask-layer', mask_url: 'layer-mask-url', asset_id: 'orig-a' }],
      },
    } as unknown as Studio
    const { result } = renderHook(() =>
      useArtwork(layered, pictureOf(rv), {
        ...blank,
        baseMask: 'auto',
        restore: true,
      } as Edition),
    )
    await waitFor(() => expect(result.current.merged).toBeTruthy())
    expect(result.current.maskSource).toBe('layer')
    expect(maskMock.mock.calls.at(-1)?.[1]).toBe(maskCanvas)
    expect(mappedOriginalMock).toHaveBeenCalledWith(origA, geo, {
      width: 1080,
      height: 1440,
    })
    expect(mergeMock.mock.calls.at(-1)?.[5]).toBe(mappedOriginalMock.mock.results.at(-1)?.value)
  })

  it('repair 版本异步切换后，迟到的旧几何不会覆盖当前蒙版与原图', async () => {
    const tv = trialVersion('tv', 'orig-a')
    const rv1 = repairVersion('r1', 'tv', 'orig-a')
    const rv2 = repairVersion('r2', 'tv', 'orig-a')
    const geo1 = { ...geometry('tv', 'orig-a'), left: 120 }
    const geo2 = { ...geometry('tv', 'orig-a'), left: 300 }
    const map1 = deferred<Awaited<ReturnType<typeof api.repairSourceMapping>>>()
    const map2 = deferred<Awaited<ReturnType<typeof api.repairSourceMapping>>>()
    const mapping = vi.spyOn(api, 'repairSourceMapping').mockImplementation((_id, versionId) =>
      versionId === 'r1' ? map1.pending : map2.pending,
    )
    loadMock.mockImplementation(async (pic: Picture) => {
      if (pic.url === 'repair-r1') return baseA
      if (pic.url === 'repair-r2') return baseB
      if (pic.url === 'orig-a-url') return origA
      throw Error('unexpected ' + pic.url)
    })
    const { result, rerender } = renderHook(({ pic }) => useArtwork(studyWith([tv, rv1, rv2]), pic), {
      initialProps: { pic: pictureOf(rv1) as Picture },
    })
    await waitFor(() => expect(mapping).toHaveBeenCalledWith('p1', 'r1'))
    rerender({ pic: pictureOf(rv2) as Picture })
    await waitFor(() => expect(mapping).toHaveBeenCalledWith('p1', 'r2'))
    expect(result.current.merged).toBeNull()
    await act(async () =>
      map2.resolve({
        version_id: 'r2',
        kind: 'repair',
        reference_asset_id: 'orig-a',
        trial_source_asset_id: 'orig-a',
        trial_geometry: geo2,
        trial_error: null,
        repairs: [],
      }),
    )
    await waitFor(() => expect(result.current.merged).toBeTruthy())
    expect(result.current.maskSource).toBe('trial-alpha')
    expect(mappedMock).toHaveBeenCalledWith(origA, geo2, { width: 1080, height: 1440 })
    const before = mappedMock.mock.calls.length
    await act(async () =>
      map1.resolve({
        version_id: 'r1',
        kind: 'repair',
        reference_asset_id: 'orig-a',
        trial_source_asset_id: 'orig-a',
        trial_geometry: geo1,
        trial_error: null,
        repairs: [],
      }),
    )
    await act(async () => Promise.resolve())
    expect(mappedMock.mock.calls.length).toBe(before)
    expect(mappedMock.mock.calls.some(([, geom]) => geom === geo1)).toBe(false)
  })
})

function maskedOnceSource() {
  return maskMock.mock.calls.at(-1)?.[1]
}

// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { useState } from 'react'
import { api, type Asset, type SourceMapping, type Version } from './api'
import { defaultBoard, editionSchema } from './recipe'
import { fromVersion } from './document'
import type { Studio } from './studio'
import { Proof } from './Proof'

const canvas = { width: 887, height: 887 } as HTMLCanvasElement

vi.mock('./Artwork', () => ({
  useArtwork: () => ({
    base: canvas,
    merged: canvas,
    masks: { subject: canvas, patch: canvas },
    error: undefined,
    source: { id: 'ref1' },
    recipe: { boards: {} },
  }),
  useImage: () => ({ image: canvas }),
  boardPixels: () => canvas,
  Pixels: () => <div data-testid="pixels" />,
}))

const brand = { x: 0.427, y: 0.509, w: 0.16, h: 0.076 }
const capacity = { x: 0.41, y: 0.757, w: 0.19, h: 0.047 }
const zones = [
  { id: 'z-brand', name: '品牌标识', ...brand, checked: false },
  { id: 'z-capacity', name: '包装小字', ...capacity, checked: false },
]
const ref1: Asset = {
  id: 'ref1',
  original_filename: '示例参考原图.png',
  preview_url: '/api/v1/projects/p/assets/ref1/file',
  width: 887,
  height: 887,
  created_at: '2026-12-27T00:00:00Z',
}
const ref2: Asset = {
  ...ref1,
  id: 'ref2',
  original_filename: '第二张参考原图.png',
  preview_url: '/api/v1/projects/p/assets/ref2/file',
}
const repairMeta = (reference: string, target = brand) => ({
  repair_id: 'r-' + reference,
  reference_asset_id: reference,
  target,
  source: target,
  effective_source: target,
})
const version: Version = {
  id: 'v1'.padEnd(32, '0'),
  parent_version_id: null,
  kind: 'repair',
  width: 887,
  height: 887,
  file_url: '/api/v1/projects/p/versions/v1/file',
  is_current: true,
  created_at: '2026-12-27T00:00:00Z',
  meta: { adapter: 'local_repair', mock: false, source_asset_id: 'ref1', repair: repairMeta('ref1') },
}

function mapping(overrides: Partial<SourceMapping> = {}): SourceMapping {
  return {
    version_id: version.id,
    kind: 'repair',
    reference_asset_id: 'ref1',
    trial_source_asset_id: null,
    trial_geometry: null,
    trial_error: null,
    repairs: [
      {
        repair_id: 'r-ref1',
        reference_asset_id: 'ref1',
        target: brand,
        source: brand,
        effective_source: brand,
        target_pixels: [],
        source_pixels: [],
        trial_geometry: null,
      },
    ],
    ...overrides,
  }
}

function studio(
  edition: ReturnType<typeof editionSchema.parse>,
  assets: Asset[],
  repair = repairMeta('ref1'),
  onChange: (fields: Record<string, unknown>) => void = () => {},
) {
  const v: Version = {
    ...version,
    meta: { adapter: 'local_repair', mock: false, source_asset_id: repair.reference_asset_id, repair },
  }
  const change = vi.fn((fields: Record<string, unknown>) => onChange(fields))
  const pic = fromVersion(v, 1)
  const s = {
    id: 'p'.repeat(32),
    page: 'proof',
    offer: undefined,
    repairAuto: false,
    consumeRepairAuto: vi.fn(),
    selected: pic,
    data: { info: { id: 'p', name: '核对测试' }, assets, layers: [], versions: [v], exports: [] },
    history: [pic],
    design: {
      edition,
      change,
      ratio: '1:1',
      board: defaultBoard,
      editionFor: edition,
      finish: vi.fn(),
    },
    writer: { current: { editions: { [v.id]: edition } } },
    tasks: [],
    edit: vi.fn(),
    refresh: vi.fn(),
    toastFor: vi.fn(),
    close: vi.fn(),
    setPage: vi.fn(),
    setView: vi.fn(),
  } as unknown as Studio
  return { s, change, v }
}

function HostedProof({
  initial,
  assets,
  repair = repairMeta('ref1'),
  change,
  onClose,
}: {
  initial: ReturnType<typeof editionSchema.parse>
  assets: Asset[]
  repair?: ReturnType<typeof repairMeta>
  change: (...args: unknown[]) => unknown
  onClose?: () => void
}) {
  const [edition, setEdition] = useState(initial)
  const { s } = studio(edition, assets, repair, (fields) => {
    setEdition((prev) => ({ ...prev, ...fields }))
  })
  s.design.change = (fields, tag, pid) => {
    change(fields, tag, pid)
    setEdition((prev) => ({ ...prev, ...fields }))
  }
  if (onClose) s.close = () => onClose()
  return <Proof s={s} />
}

beforeEach(() => {
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({
    clearRect: vi.fn(),
    save: vi.fn(),
    restore: vi.fn(),
    drawImage: vi.fn(),
    globalCompositeOperation: 'source-over',
    globalAlpha: 1,
  } as unknown as CanvasRenderingContext2D)
  vi.spyOn(api, 'repairSourceMapping').mockResolvedValue(mapping())
})
afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

describe('Proof 核对流转与示例来源', () => {
  it('确认第一处后自动定位下一处待核对（含不可核对项），下一处只导航不保存，无法核对项禁用', async () => {
    const edition = editionSchema.parse({ zones })
    const change = vi.fn()
    render(<HostedProof initial={edition} assets={[ref1]} change={change} />)
    await waitFor(() => expect(api.repairSourceMapping).toHaveBeenCalled())
    // Mapping for the repaired brand only; capacity has no trusted source here.
    const confirm = await screen.findByRole('button', { name: '确认此处' })
    expect(screen.getByRole('button', { name: '品牌标识' }).getAttribute('aria-pressed')).toBe('true')
    fireEvent.click(confirm)
    expect(change).toHaveBeenCalledTimes(1)
    await waitFor(() =>
      expect(screen.getByRole('button', { name: '包装小字' }).getAttribute('aria-pressed')).toBe('true'),
    )
    expect(screen.getByText((_, el) => el?.tagName === 'SMALL' && el.textContent === '1 / 2')).toBeTruthy()
    const blocked = screen.getByRole('button', { name: '无法核对' }) as HTMLButtonElement
    expect(blocked.disabled).toBe(true)
    expect(screen.getByRole('alert').textContent).toContain('用原图修复')
    // Selecting the already checked brand shows 下一处; clicking navigates without writing/saving.
    fireEvent.click(screen.getByRole('button', { name: '品牌标识' }))
    const next = await screen.findByRole('button', { name: '下一处' })
    fireEvent.click(next)
    await waitFor(() =>
      expect(screen.getByRole('button', { name: '包装小字' }).getAttribute('aria-pressed')).toBe('true'),
    )
    expect(change).toHaveBeenCalledTimes(1)
    expect(screen.getByRole('button', { name: '无法核对' })).toBeTruthy()
  })

  it('内置示例的受信任预置来源让两处可核对，确认两处后正常关闭，且参考文件名随所选区域变化', async () => {
    const edition = editionSchema.parse({
      zones,
      sourceHints: [
        { zoneId: 'z-brand', referenceAssetId: 'ref1', ...brand },
        { zoneId: 'z-capacity', referenceAssetId: 'ref1', ...capacity },
      ],
    })
    const change = vi.fn()
    const close = vi.fn()
    render(<HostedProof initial={edition} assets={[ref1]} change={change} onClose={close} />)
    await waitFor(() => expect(api.repairSourceMapping).toHaveBeenCalled())
    await waitFor(() => expect(screen.queryByText(/缺少可定位的原图对照/)).toBeNull())
    expect(screen.getByText(/参考原图：示例参考原图\.png/)).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: '确认此处' }))
    await waitFor(() =>
      expect(screen.getByRole('button', { name: '包装小字' }).getAttribute('aria-pressed')).toBe('true'),
    )
    expect(screen.getByRole('button', { name: '确认此处' })).toBeTruthy()
    expect(screen.getByText(/参考原图：示例参考原图\.png/)).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: '确认此处' }))
    const done = await screen.findByRole('button', { name: '完成核对' })
    fireEvent.click(done)
    expect(close).toHaveBeenCalledOnce()
    expect(change).toHaveBeenCalledTimes(2)
  })

  it('多来源时参考原图文件名跟随当前选中区域，不再固定显示最后一次修复来源', async () => {
    const edition = editionSchema.parse({ zones })
    const latest = repairMeta('ref2', capacity)
    const change = vi.fn()
    vi.spyOn(api, 'repairSourceMapping').mockResolvedValue(
      mapping({
        reference_asset_id: 'ref2',
        repairs: [
          {
            repair_id: 'r-ref2',
            reference_asset_id: 'ref2',
            target: capacity,
            source: capacity,
            effective_source: capacity,
            target_pixels: [],
            source_pixels: [],
            trial_geometry: null,
          },
          {
            repair_id: 'r-ref1',
            reference_asset_id: 'ref1',
            target: brand,
            source: brand,
            effective_source: brand,
            target_pixels: [],
            source_pixels: [],
            trial_geometry: null,
          },
        ],
      }),
    )
    render(<HostedProof initial={edition} assets={[ref1, ref2]} repair={latest} change={change} />)
    await waitFor(() =>
      expect(screen.getByText(/参考原图：示例参考原图\.png/)).toBeTruthy(),
    )
    expect(screen.queryByText(/参考原图：第二张参考原图\.png/)).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: '包装小字' }))
    await waitFor(() =>
      expect(screen.getByText(/参考原图：第二张参考原图\.png/)).toBeTruthy(),
    )
    expect(screen.queryByText(/参考原图：示例参考原图\.png/)).toBeNull()
  })
})

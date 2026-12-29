// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  backdrops,
  drawOriginal,
  drawSet,
  frameFor,
  initialScene,
  mappedTrialMask,
  mappedTrialOriginal,
  neutralPose,
  trialGeometryTrusted,
  trialMaskTransform,
  type Capture,
  type TrialMaskVersion,
} from './trialRender'
import { api, type TrialGeometry, type TrialSettings } from './api'
import { drawExtended } from './render'
import { creationHint } from './Conversation'

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})
const sample = new File(['png'], '示例.png', { type: 'image/png' })
const options: TrialSettings = {
  ...neutralPose,
  scene: 'ice',
  channel_key: '1:1',
  keep: false,
  shadow: true,
}
describe('本机试拍', () => {
  it('生成中和拿到成图之后不再引导用户重复提交', () => {
    expect(creationHint(undefined, false, true, false)).toContain('「生成」')
    expect(creationHint(undefined, true, true, false)).toContain('队列')
    expect(creationHint({ kind: 'trial' }, false, true, false)).toContain('调整布景')
    expect(creationHint({ kind: 'upscale', meta: { mock: true } }, false, true, false)).toContain(
      'MOCK',
    )
    const hint = creationHint(
      { kind: 'upscale', meta: { adapter: 'cloud_api' } },
      false,
      true,
      false,
    )
    expect(hint).toContain('导出')
    expect(hint).not.toContain('「生成」')
  })
  it('五款预设都能从描述还原，包括英文场景', () => {
    expect(new Set(backdrops.map((s) => s.key)).size).toBe(5)
    for (const b of backdrops) expect(initialScene(b.prompt)).toBe(b.key)
    expect(initialScene('Ocean')).toBe('ice')
    expect(initialScene('white background')).toBe('white')
    expect(initialScene('Burgundy')).toBe('rouge')
    expect(initialScene('')).toBe('ice')
  })
  it('不同画幅与极端长宽比下，拖拽和放大也能完整保留商品与边距', () => {
    for (const [width, height] of [
      [800, 800],
      [900, 1200],
      [1080, 1920],
      [1920, 1080],
    ])
      for (const [sw, sh] of [
        [760, 1170],
        [1120, 280],
        [3, 2000],
        [400, 400],
      ])
        for (const [x, y] of [
          [-1, 0],
          [1.1, 1.3],
          [0.27, 0.8],
        ]) {
          const rect = frameFor({ width, height }, { width: sw, height: sh }, { x, y, scale: 1.25 })
          expect(rect.left / width).toBeGreaterThanOrEqual(0.01999)
          expect(rect.top / height).toBeGreaterThanOrEqual(0.02499)
          expect((rect.left + rect.width) / width).toBeLessThanOrEqual(0.98001)
          expect(rect.bottom / height).toBeLessThanOrEqual(0.97501)
          expect(rect.width / rect.height).toBeCloseTo(sw / sh)
        }
  })
  it('原图对比与试拍使用同一商品坐标，不受原文件留白影响', () => {
    const g = { fillRect: vi.fn(), drawImage: vi.fn() }
    const canvas = { width: 800, height: 800, getContext: () => g } as unknown as HTMLCanvasElement
    const item = {
      cut: { width: 200, height: 450 },
      original: { width: 600, height: 750 },
      crop: { x: 127, y: 220 },
    } as Capture
    drawOriginal(canvas, item, options)
    const f = frameFor(canvas, item.cut, options)
    const [, left, top, w, h] = g.drawImage.mock.calls[0]
    expect(left + (127 * w) / 600).toBeCloseTo(f.left)
    expect(top + (220 * h) / 750).toBeCloseTo(f.top)
  })
  it('背景裁切不跨入相邻布景，白底直接填色', () => {
    const g = {
      canvas: { width: 1920, height: 1080 },
      drawImage: vi.fn(),
      fillRect: vi.fn(),
      fillStyle: '',
    }
    const sheet = { width: 1254, height: 1254 } as HTMLCanvasElement
    for (const b of backdrops) drawSet(g as unknown as CanvasRenderingContext2D, sheet, b.key)
    expect(g.drawImage.mock.calls.length).toBe(4)
    g.drawImage.mock.calls.forEach(([, x, y, w, h], i) => {
      const sx = (i % 2) * 627,
        sy = Math.floor(i / 2) * 627
      expect(x).toBeGreaterThan(sx)
      expect(y).toBeGreaterThan(sy)
      expect(x + w).toBeLessThan(sx + 627)
      expect(y + h).toBeLessThan(sy + 627)
    })
    expect(g.fillStyle).toBe('#ffffff')
    expect(g.fillRect).toHaveBeenCalledWith(0, 0, 1920, 1080)
  })
  it('延展边缘只从边缘取样，避免画布两边出现第二件商品', () => {
    const g = {
      canvas: { width: 300, height: 100 },
      drawImage: vi.fn(),
      save: vi.fn(),
      restore: vi.fn(),
      translate: vi.fn(),
      scale: vi.fn(),
    }
    const src = { width: 100, height: 100 } as HTMLCanvasElement
    drawExtended(g as unknown as CanvasRenderingContext2D, src, 100, 0, 100, 100)
    expect(g.drawImage.mock.calls.map((a) => a.slice(1, 4))).toEqual([
      [0, 0, 100],
      [0, 0, 5],
      [95, 0, 5],
    ])
  })
  it('拒绝缺失蒙版、倒置边界与越界试拍参数', async () => {
    const fetcher = vi.fn()
    vi.stubGlobal('fetch', fetcher)
    for (const result of [
      { method: 'solid', bounds: [0, 0, 1, 1], mask: null },
      { method: 'alpha', bounds: [1, 0, 0, 1], mask: null },
      { method: 'whole', bounds: [0, 0, 1.1, 1], mask: null },
    ]) {
      fetcher.mockResolvedValueOnce(Response.json(result))
      await expect(api.subject(sample)).rejects.toThrow()
    }
    await expect(
      api.saveTrial('test', 'asset', { options: { ...options, scale: 9 }, image: sample }),
    ).rejects.toThrow()
    expect(fetcher).toHaveBeenCalledTimes(3)
  })
  it('预检只传本机商品图，不创建项目或排入生成队列', async () => {
    const fetcher = vi
      .fn()
      .mockResolvedValue(Response.json({ method: 'alpha', bounds: [0, 0, 1, 1], mask: null }))
    vi.stubGlobal('fetch', fetcher)
    expect((await api.subject(sample)).method).toBe('alpha')
    expect(fetcher).toHaveBeenCalledTimes(1)
    expect(fetcher.mock.calls[0][0]).toBe('/api/v1/studio-trial/subject')
    expect(Array.from(fetcher.mock.calls[0][1].body.keys())).toEqual(['file'])
  })
})

function trialGeometry(opts: {
  canvas: { width: number; height: number }
  source?: { width: number; height: number }
  crop?: [number, number]
  cut?: { width: number; height: number }
  pose?: { scale: number; x: number; y: number }
  keep?: boolean
}): TrialGeometry {
  const source = opts.source ?? { width: 1254, height: 1254 }
  const crop = opts.crop ?? [50, 60]
  const cut = opts.cut ?? { width: 1100, height: 1150 }
  const pose = opts.pose ?? { scale: 1, x: 0.62, y: 0.85 }
  const keep = opts.keep ?? false
  const photo = keep ? source : cut
  const frame = frameFor(opts.canvas, photo, pose)
  return {
    trial_version_id: 't'.repeat(32),
    source_asset_id: 'a'.repeat(32),
    canvas_width: source.width,
    canvas_height: source.height,
    trial_canvas: [opts.canvas.width, opts.canvas.height],
    crop,
    cut_size: [cut.width, cut.height],
    keep,
    factor: frame.width / photo.width,
    left: frame.left,
    top: frame.top,
    photo_size: [photo.width, photo.height],
    scale: pose.scale,
    x: pose.x,
    y: pose.y,
  }
}

describe('试拍透明主体蒙版几何', () => {
  it('非 keep 与 keep 的原图坐标都对齐到试拍 compose 的商品位置与缩放', () => {
    const canvas = { width: 1080, height: 1440 }
    const pose = { scale: 1, x: 0.62, y: 0.85 }
    const geometry = trialGeometry({ canvas, pose })
    const transform = trialMaskTransform(geometry, { width: 1254, height: 1254 }, canvas)!
    const frame = frameFor(canvas, { width: 1100, height: 1150 }, pose)
    expect(transform).not.toBeNull()
    expect(transform.scaleX).toBeCloseTo(geometry.factor, 6)
    expect(transform.scaleY).toBeCloseTo(geometry.factor, 6)
    // 原图裁切起点 (crop[0], crop[1]) 映射到 frame 左上角
    expect(transform.x + 50 * transform.scaleX).toBeCloseTo(frame.left, 5)
    expect(transform.y + 60 * transform.scaleY).toBeCloseTo(frame.top, 5)
    // 源图被缩放加载、目标画布按比例放大时仍对齐
    const scaled = trialMaskTransform(
      geometry,
      { width: 627, height: 627 },
      { width: 2160, height: 2880 },
    )!
    expect(scaled.x + 25 * scaled.scaleX).toBeCloseTo(frame.left * 2, 5)
    expect(scaled.y + 30 * scaled.scaleY).toBeCloseTo(frame.top * 2, 5)
    expect(scaled.scaleX).toBeCloseTo(transform.scaleX * 4, 5)
    const kept = trialGeometry({ canvas, pose, keep: true })
    const keepTransform = trialMaskTransform(kept, { width: 1254, height: 1254 }, canvas)!
    const keepFrame = frameFor(canvas, { width: 1254, height: 1254 }, pose)
    expect(keepTransform.x).toBeCloseTo(keepFrame.left, 5)
    expect(keepTransform.y).toBeCloseTo(keepFrame.top, 5)
    expect(keepTransform.scaleX).toBeCloseTo(kept.factor, 6)
  })

  it('来源/目标宽高比、裁切或几何尺寸不可靠时拒绝映射，避免错位原图覆盖成片', () => {
    const canvas = { width: 1080, height: 1440 }
    const geometry = trialGeometry({ canvas })
    expect(trialMaskTransform(geometry, { width: 1254, height: 1254 }, canvas)).not.toBeNull()
    expect(
      trialMaskTransform(geometry, { width: 1254, height: 1254 }, { width: 1080, height: 1080 }),
    ).toBeNull()
    expect(trialMaskTransform(geometry, { width: 800, height: 600 }, canvas)).toBeNull()
    expect(trialMaskTransform({ ...geometry, crop: [1300, 10] }, { width: 1254, height: 1254 }, canvas)).toBeNull()
    expect(
      trialMaskTransform(
        { ...geometry, photo_size: [1000, 1150] },
        { width: 1254, height: 1254 },
        canvas,
      ),
    ).toBeNull()
    expect(
      trialMaskTransform({ ...geometry, factor: 0 }, { width: 1254, height: 1254 }, canvas),
    ).toBeNull()
    expect(
      trialMaskTransform(
        { ...geometry, canvas_width: Number.NaN },
        { width: 1254, height: 1254 },
        canvas,
      ),
    ).toBeNull()
  })

  it('映射画布保留原始 alpha、颜色统一为白色并覆盖整张目标画布', () => {
    const ops: string[] = []
    let composite = 'source-over'
    const g = {
      canvas: { width: 1080, height: 1440 },
      fillStyle: '',
      imageSmoothingEnabled: true,
      imageSmoothingQuality: 'high',
      save: vi.fn(() => ops.push('save')),
      restore: vi.fn(() => ops.push('restore')),
      translate: vi.fn(),
      scale: vi.fn(),
      drawImage: vi.fn(),
      fillRect: vi.fn(),
    }
    Object.defineProperty(g, 'globalCompositeOperation', {
      get: () => composite,
      set: (value: string) => {
        composite = value
        ops.push('composite:' + value)
      },
    })
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(
      (() => g) as unknown as typeof HTMLCanvasElement.prototype.getContext,
    )
    const canvas = { width: 1080, height: 1440 }
    const geometry = trialGeometry({ canvas })
    const original = { width: 1254, height: 1254 } as HTMLCanvasElement
    const mask = mappedTrialMask(original, geometry, canvas)
    expect(mask?.width).toBe(1080)
    expect(mask?.height).toBe(1440)
    const transform = trialMaskTransform(geometry, original, canvas)!
    expect(g.translate).toHaveBeenCalledWith(transform.x, transform.y)
    expect(g.scale).toHaveBeenCalledWith(transform.scaleX, transform.scaleY)
    expect(g.drawImage).toHaveBeenCalledWith(original, 0, 0)
    expect(g.fillRect).toHaveBeenCalledWith(0, 0, 1080, 1440)
    expect(ops).toEqual(
      expect.arrayContaining(['composite:source-in', 'composite:source-over']),
    )
    expect(composite).toBe('source-over')
    expect(mappedTrialMask(original, geometry, { width: 1080, height: 1080 })).toBeNull()
  })
})

describe('试拍/修复版本几何可信校验', () => {
  const canvas = { width: 1080, height: 1440 }
  const geo = {
    ...trialGeometry({ canvas }),
    trial_version_id: 'trial1',
    source_asset_id: 'assetA',
  }
  const trial: TrialMaskVersion = {
    id: 'trial1',
    kind: 'trial',
    width: 1080,
    height: 1440,
    meta: {
      source_asset_id: 'assetA',
      trial: { keep: false, scale: 1, x: 0.62, y: 0.85 },
    },
  }
  const repair = (
    id: string,
    parent: string,
    ref = 'assetA',
  ): TrialMaskVersion => ({
    id,
    kind: 'repair',
    width: 1080,
    height: 1440,
    parent_version_id: parent,
    meta: { source_asset_id: ref, repair: { reference_asset_id: ref } },
  })

  it('接受透明 trial 与由 repair 父链连回同尺寸 trial 且同源的修复版本', () => {
    expect(trialGeometryTrusted(trial, geo, [trial], 'assetA', 'assetA')).toBe(true)
    const r1 = repair('repair1', 'trial1')
    expect(trialGeometryTrusted(r1, geo, [trial, r1], 'assetA', 'assetA')).toBe(true)
    const r2 = repair('repair2', 'repair1')
    expect(trialGeometryTrusted(r2, geo, [trial, r1, r2], 'assetA', 'assetA')).toBe(true)
  })

  it('来源不同、版本链/祖先尺寸/画布/试拍参数不符时全部拒绝', () => {
    const r1 = repair('repair1', 'trial1')
    expect(trialGeometryTrusted(r1, geo, [trial, r1], 'assetB', 'assetA')).toBe(false)
    expect(trialGeometryTrusted(r1, geo, [trial, r1], 'assetA', undefined)).toBe(false)
    expect(
      trialGeometryTrusted(r1, { ...geo, source_asset_id: 'assetB' }, [trial, r1], 'assetA', 'assetA'),
    ).toBe(false)
    expect(
      trialGeometryTrusted(
        r1,
        { ...geo, trial_version_id: 'other-trial' },
        [trial, r1],
        'assetA',
        'assetA',
      ),
    ).toBe(false)
    expect(
      trialGeometryTrusted(
        r1,
        { ...geo, trial_version_id: undefined },
        [trial, r1],
        'assetA',
        'assetA',
      ),
    ).toBe(false)
    // 修复来源换成另一张图
    const wrongSource = repair('repair1', 'trial1', 'assetB')
    expect(trialGeometryTrusted(wrongSource, geo, [trial, wrongSource], 'assetA', 'assetA')).toBe(
      false,
    )
    const wrongRef = repair('repair1', 'trial1')
    ;(wrongRef.meta!.repair as { reference_asset_id: string }).reference_asset_id = 'assetB'
    expect(trialGeometryTrusted(wrongRef, geo, [trial, wrongRef], 'assetA', 'assetA')).toBe(false)
    // trial 版本元数据来源异常
    expect(
      trialGeometryTrusted(
        { ...trial, meta: { ...trial.meta, source_asset_id: 'assetB' } },
        geo,
        [trial],
        'assetA',
        'assetA',
      ),
    ).toBe(false)
    // 父链缺失、父类型不对、祖先尺寸不同
    const missingParent = { ...repair('repair1', 'missing') }
    expect(
      trialGeometryTrusted(missingParent, geo, [trial, missingParent], 'assetA', 'assetA'),
    ).toBe(false)
    const badParent = { ...trial, id: 'parent1', kind: 'generate' }
    const child = repair('repair1', 'parent1')
    expect(trialGeometryTrusted(child, geo, [badParent, child], 'assetA', 'assetA')).toBe(false)
    const smaller = { ...repair('repair1', 'trial1'), width: 800, height: 800 }
    expect(
      trialGeometryTrusted(
        smaller,
        { ...geo, trial_canvas: [800, 800] as [number, number] },
        [trial, smaller],
        'assetA',
        'assetA',
      ),
    ).toBe(false)
    // 试拍画布/参数不一致
    expect(
      trialGeometryTrusted(
        r1,
        { ...geo, trial_canvas: [800, 800] as [number, number] },
        [trial, r1],
        'assetA',
        'assetA',
      ),
    ).toBe(false)
    expect(
      trialGeometryTrusted(r1, { ...geo, keep: true }, [trial, r1], 'assetA', 'assetA'),
    ).toBe(false)
    expect(
      trialGeometryTrusted(r1, { ...geo, x: 0.5 }, [trial, r1], 'assetA', 'assetA'),
    ).toBe(false)
    expect(
      trialGeometryTrusted(
        { ...trial, width: 0 },
        geo,
        [trial],
        'assetA',
        'assetA',
      ),
    ).toBe(false)
  })
})

describe('试拍原图对齐画布', () => {
  it('按与蒙版相同的 transform 对齐原图并保留 alpha，不涂白覆盖原图', () => {
    const ops: string[] = []
    let composite = 'source-over'
    const g = {
      canvas: { width: 1080, height: 1440 },
      fillStyle: '',
      imageSmoothingEnabled: true,
      imageSmoothingQuality: 'high',
      save: vi.fn(() => ops.push('save')),
      restore: vi.fn(() => ops.push('restore')),
      translate: vi.fn(),
      scale: vi.fn(),
      drawImage: vi.fn(),
      fillRect: vi.fn(),
    }
    Object.defineProperty(g, 'globalCompositeOperation', {
      get: () => composite,
      set: (value: string) => {
        composite = value
        ops.push('composite:' + value)
      },
    })
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(
      (() => g) as unknown as typeof HTMLCanvasElement.prototype.getContext,
    )
    const canvas = { width: 1080, height: 1440 }
    const geometry = trialGeometry({ canvas })
    const original = { width: 1254, height: 1254 } as HTMLCanvasElement
    const mapped = mappedTrialOriginal(original, geometry, canvas)
    expect(mapped?.width).toBe(1080)
    expect(mapped?.height).toBe(1440)
    const transform = trialMaskTransform(geometry, original, canvas)!
    expect(g.translate).toHaveBeenCalledWith(transform.x, transform.y)
    expect(g.scale).toHaveBeenCalledWith(transform.scaleX, transform.scaleY)
    expect(g.drawImage).toHaveBeenCalledTimes(1)
    expect(g.drawImage).toHaveBeenCalledWith(original, 0, 0)
    expect(g.fillRect).not.toHaveBeenCalled()
    expect(ops).not.toContain('composite:source-in')
    expect(mappedTrialOriginal(original, geometry, { width: 1080, height: 1080 })).toBeNull()
  })
})

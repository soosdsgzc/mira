import { describe, expect, it } from 'vitest'
import {
  DEFAULT_OVERLAY_BOX,
  FORMATS,
  SHAPES,
  SIZES,
  SUGGESTED_FLOOR,
  makeScene,
  poseSchema,
  productSchema,
  rectSchema,
  sceneSchema,
  shapeSchema,
  type Product,
  type Scene,
} from './model'

const bg = 'b'.repeat(64)
const ov = 'c'.repeat(64)
const pid = 'd'.repeat(32)
const uid = 'e'.repeat(32)

function validScene(): Scene {
  return makeScene(bg, ov)
}

function validProduct(): Product {
  return {
    id: pid,
    sku: 'LFT-01',
    name: '山雾香氛',
    image: 'a'.repeat(64),
    original: 'f'.repeat(64),
    shape: 'tall',
    unit: uid,
    stamp: '2026-12-29T10:00:00Z',
    protect: { x: 0.2, y: 0.3, w: 0.5, h: 0.4 },
  }
}

describe('摄影棚数据契约 · 正例', () => {
  it('默认布景严格符合契约：两种画幅、摆放线 81%、建议落点 80%~82%', () => {
    const s = validScene()
    expect(sceneSchema.safeParse(s).success).toBe(true)
    expect(SHAPES).toEqual(['tall', 'jar', 'box'])
    expect(FORMATS).toEqual(['sq', 'pt'])
    expect(SIZES.sq).toEqual([1080, 1080])
    expect(SIZES.pt).toEqual([1080, 1440])
    expect(s.background).toBe(bg)
    expect(s.overlay).toBe(ov)
    expect(s.overlayBox).toEqual(DEFAULT_OVERLAY_BOX)
    expect(s.strokes).toEqual([])
    expect(s.light).toBeGreaterThanOrEqual(-1)
    expect(s.light).toBeLessThanOrEqual(1)
    for (const f of FORMATS) {
      const frame = s.frames[f]
      expect(frame.floor).toBeGreaterThanOrEqual(0.8)
      expect(frame.floor).toBeLessThanOrEqual(0.82)
      expect(frame.floor).toBe(SUGGESTED_FLOOR)
      expect(frame.left).toBeLessThan(frame.right)
      for (const shape of SHAPES) {
        const p = frame.poses[shape]
        expect(poseSchema.safeParse(p).success).toBe(true)
        // 默认落点严格落在摆放线上（y=0 不悬空），且底部支撑在台面范围与留白之下
        expect(p.y).toBe(0)
        expect(p.x).toBeGreaterThan(frame.left)
        expect(p.x).toBeLessThan(frame.right)
      }
    }
  })

  it('makeScene 可只给背景；overlay 缺省为 null，且每次返回独立副本', () => {
    const a = makeScene(bg)
    const b = makeScene(bg, undefined)
    expect(a.overlay).toBeNull()
    expect(b.overlay).toBeNull()
    expect(sceneSchema.safeParse(a).success).toBe(true)
    a.frames.sq.floor = 0.5
    a.overlayBox.x = 0.9
    const c = makeScene(bg)
    expect(c.frames.sq.floor).toBe(SUGGESTED_FLOOR)
    expect(c.frames.pt.floor).toBe(SUGGESTED_FLOOR)
    expect(c.overlayBox).toEqual(DEFAULT_OVERLAY_BOX)
    expect(c.frames.sq.poses).not.toBe(a.frames.sq.poses)
    // pt 默认留白与 sq 独立，且都在合法范围
    expect(c.frames.pt.head).toBeGreaterThanOrEqual(0)
    expect(c.frames.pt.head).toBeLessThanOrEqual(0.6)
  })

  it('默认参数与主审真机复核实测一致（新构图、光影与三类外形摆法）', () => {
    const s = makeScene(bg, ov)
    expect(s.overlayBox).toEqual({ x: 0.542, y: 0.67, w: 0.66, h: 0.44 })
    expect(s.light).toBe(-0.66)
    expect(s.shade).toBe(0.89)
    expect(s.soft).toBe(0.55)
    expect(s.length).toBe(0.61)
    expect(s.frames.sq.floor).toBe(0.815)
    expect(s.frames.pt.floor).toBe(0.815)
    expect(s.frames.sq.head).toBe(0.16)
    expect(s.frames.pt.head).toBe(0.18)
    expect(s.frames.sq.left).toBe(0.08)
    expect(s.frames.sq.right).toBe(0.92)
    expect(s.frames.sq.poses).toEqual({
      tall: { x: 0.468, y: 0, s: 0.925 },
      jar: { x: 0.468, y: 0, s: 0.675 },
      box: { x: 0.468, y: 0, s: 0.747 },
    })
    expect(s.frames.pt.poses).toEqual({
      tall: { x: 0.468, y: 0, s: 0.94 },
      jar: { x: 0.468, y: 0, s: 0.75 },
      box: { x: 0.468, y: 0, s: 0.71 },
    })
    // 所有默认摆法的中心都落在台面范围内，且不再悬空
    for (const f of FORMATS) {
      for (const shape of SHAPES) {
        const pose = s.frames[f].poses[shape]
        expect(pose.y).toBe(0)
        expect(pose.x).toBeGreaterThan(s.frames[f].left)
        expect(pose.x).toBeLessThan(s.frames[f].right)
        expect(sceneSchema.safeParse(s).success).toBe(true)
      }
    }
  })

  it('商品与保护区边界值合法', () => {
    const p = validProduct()
    expect(productSchema.safeParse(p).success).toBe(true)
    expect(productSchema.safeParse({ ...p, unit: null, protect: null }).success).toBe(true)
    expect(productSchema.safeParse({ ...p, protect: { x: 0, y: 0, w: 1, h: 1 } }).success).toBe(true)
    expect(productSchema.safeParse({ ...p, protect: { x: 0.5, y: 0.5, w: 0.5, h: 0.5 } }).success).toBe(true)
    expect(rectSchema.safeParse({ x: -1, y: 1, w: 0.01, h: 2 }).success).toBe(true)
  })

  it('场景允许 80 笔、每笔 400 个点与边界数值', () => {
    const s = validScene()
    const dots = Array.from({ length: 400 }, (_, i) => ({ x: 0.5, y: (i % 100) / 100 }))
    s.strokes = Array.from({ length: 80 }, (_, i) => ({
      tool: i % 2 === 0 ? ('keep' as const) : ('erase' as const),
      radius: i === 0 ? 0.001 : i === 1 ? 0.2 : 0.03,
      dots,
    }))
    s.light = -1
    s.shade = 0
    s.soft = 1
    s.length = 0
    s.overlayBox = { x: -1, y: -1, w: 2, h: 2 }
    expect(sceneSchema.safeParse(s).success).toBe(true)
    s.light = 1
    s.shade = 1
    s.soft = 0
    s.length = 1
    expect(sceneSchema.safeParse(s).success).toBe(true)
    s.overlay = null
    expect(sceneSchema.safeParse(s).success).toBe(true)
  })
})

describe('摄影棚数据契约 · 反例', () => {
  const base = () => validScene()

  it('拒绝非源图摘要的图片值、错误标识与 NaN/Infinity', () => {
    expect(sceneSchema.safeParse({ ...base(), background: '/loft/stone.png' }).success).toBe(false)
    expect(sceneSchema.safeParse({ ...base(), background: 'A'.repeat(64) }).success).toBe(false)
    expect(sceneSchema.safeParse({ ...base(), background: 'a'.repeat(63) }).success).toBe(false)
    expect(sceneSchema.safeParse({ ...base(), overlay: 'https://x/leaf.png' }).success).toBe(false)
    expect(sceneSchema.safeParse({ ...base(), light: NaN }).success).toBe(false)
    expect(sceneSchema.safeParse({ ...base(), shade: Infinity }).success).toBe(false)
    expect(sceneSchema.safeParse({ ...base(), soft: -Infinity }).success).toBe(false)
    expect(sceneSchema.safeParse({ ...base(), length: NaN }).success).toBe(false)
    const p = validProduct()
    expect(productSchema.safeParse({ ...p, id: 'A'.repeat(32) }).success).toBe(false)
    expect(productSchema.safeParse({ ...p, id: 'a'.repeat(31) }).success).toBe(false)
    expect(productSchema.safeParse({ ...p, unit: 'zz' }).success).toBe(false)
    expect(productSchema.safeParse({ ...p, image: 'bottle.png' }).success).toBe(false)
    expect(productSchema.safeParse({ ...p, shape: 'round' }).success).toBe(false)
    expect(productSchema.safeParse({ ...p, protect: { x: NaN, y: 0, w: 0.2, h: 0.2 } }).success).toBe(false)
    expect(productSchema.safeParse({ ...p, id: undefined }).success).toBe(false)
  })

  it('拒绝越界的桌面、留白、台面范围与姿势', () => {
    const bad = (patch: (s: Scene) => void) => {
      const s = base()
      patch(s)
      return sceneSchema.safeParse(s).success
    }
    expect(bad((s) => (s.frames.sq.floor = 0.29))).toBe(false)
    expect(bad((s) => (s.frames.sq.floor = 0.99))).toBe(false)
    expect(bad((s) => (s.frames.pt.head = 0.61))).toBe(false)
    expect(bad((s) => (s.frames.pt.head = -0.01))).toBe(false)
    expect(bad((s) => (s.frames.sq.left = 0.92))).toBe(false) // left === right
    expect(bad((s) => (s.frames.sq.left = 0.95))).toBe(false) // left > right
    expect(bad((s) => (s.frames.sq.left = 1.2))).toBe(false)
    expect(bad((s) => (s.frames.sq.right = -0.1))).toBe(false)
    expect(bad((s) => (s.frames.sq.poses.tall.s = 0.14))).toBe(false)
    expect(bad((s) => (s.frames.sq.poses.tall.s = 1.81))).toBe(false)
    expect(bad((s) => (s.frames.sq.poses.jar.y = -0.61))).toBe(false)
    expect(bad((s) => (s.frames.sq.poses.box.x = 1.01))).toBe(false)
    expect(bad((s) => (s.frames.sq.poses.box.x = -0.01))).toBe(false)
    expect(bad((s) => delete (s.frames.sq.poses as Partial<Scene['frames']['sq']['poses']>).box)).toBe(false)
    expect(poseSchema.safeParse({ x: 0.5, y: 0.6, s: 0.15 }).success).toBe(true)
    expect(poseSchema.safeParse({ x: 0.5, y: -0.6, s: 1.8 }).success).toBe(true)
    expect(shapeSchema.safeParse('tall').success).toBe(true)
    expect(shapeSchema.safeParse('can').success).toBe(false)
  })

  it('拒绝越界的光影、前景定位与笔画', () => {
    const bad = (patch: (s: Scene) => void) => {
      const s = base()
      patch(s)
      return sceneSchema.safeParse(s).success
    }
    expect(bad((s) => (s.light = -1.01))).toBe(false)
    expect(bad((s) => (s.light = 1.01))).toBe(false)
    expect(bad((s) => (s.shade = -0.01))).toBe(false)
    expect(bad((s) => (s.shade = 1.01))).toBe(false)
    expect(bad((s) => (s.soft = 1.5))).toBe(false)
    expect(bad((s) => (s.length = -0.2))).toBe(false)
    expect(bad((s) => (s.overlayBox = { x: 1.01, y: 0, w: 0.2, h: 0.2 }))).toBe(false)
    expect(bad((s) => (s.overlayBox = { x: 0, y: 0, w: 0, h: 0.2 }))).toBe(false)
    expect(bad((s) => (s.overlayBox = { x: 0, y: 0, w: 2.01, h: 0.2 }))).toBe(false)
    expect(bad((s) => (s.overlayBox = { x: 0, y: 0, w: 0.2, h: -0.2 }))).toBe(false)
    expect(bad((s) => (s.strokes = [{ tool: 'keep', radius: 0.0005, dots: [{ x: 0.5, y: 0.5 }] }]))).toBe(false)
    expect(bad((s) => (s.strokes = [{ tool: 'keep', radius: 0.21, dots: [{ x: 0.5, y: 0.5 }] }]))).toBe(false)
    expect(bad((s) => (s.strokes = [{ tool: 'paint', radius: 0.02, dots: [{ x: 0.5, y: 0.5 }] } as never]))).toBe(false)
    expect(bad((s) => (s.strokes = [{ tool: 'keep', radius: 0.02, dots: [{ x: 1.01, y: 0.5 }] }]))).toBe(false)
    expect(bad((s) => (s.strokes = [{ tool: 'keep', radius: 0.02, dots: [{ x: 0.5, y: -0.01 }] }]))).toBe(false)
    const tooMany = Array.from({ length: 81 }, () => ({ tool: 'keep' as const, radius: 0.02, dots: [{ x: 0.5, y: 0.5 }] }))
    expect(bad((s) => (s.strokes = tooMany))).toBe(false)
    const tooDense = [{ tool: 'keep' as const, radius: 0.02, dots: Array.from({ length: 401 }, () => ({ x: 0.5, y: 0.5 })) }]
    expect(bad((s) => (s.strokes = tooDense))).toBe(false)
  })

  it('拒绝越界的保护区与外框定位', () => {
    const p = validProduct()
    expect(productSchema.safeParse({ ...p, protect: { x: -0.01, y: 0.2, w: 0.3, h: 0.3 } }).success).toBe(false)
    expect(productSchema.safeParse({ ...p, protect: { x: 0.2, y: -0.01, w: 0.3, h: 0.3 } }).success).toBe(false)
    expect(productSchema.safeParse({ ...p, protect: { x: 0.8, y: 0.2, w: 0.3, h: 0.3 } }).success).toBe(false)
    expect(productSchema.safeParse({ ...p, protect: { x: 0.2, y: 0.8, w: 0.3, h: 0.3 } }).success).toBe(false)
    expect(productSchema.safeParse({ ...p, protect: { x: 0.2, y: 0.2, w: 0, h: 0.3 } }).success).toBe(false)
    // rectSchema 用于前景定位，允许负起点到 2 的宽高，但仍限制范围
    expect(rectSchema.safeParse({ x: 1.2, y: 0, w: 0.2, h: 0.2 }).success).toBe(false)
    expect(rectSchema.safeParse({ x: 0, y: 0, w: 2.2, h: 0.2 }).success).toBe(false)
  })
})

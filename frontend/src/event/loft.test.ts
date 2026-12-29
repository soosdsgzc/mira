import { describe, expect, it, vi } from 'vitest'
import { initialPage, setup, type Art, type Design, type LoftKit, type Product } from './api'
import { applyLoft, loftChanged, removeLoft } from './loft'
import { affected } from './command'
import { makeScene, type Scene } from '../loft/model'
import { paint } from './render'
import { drawBase, drawFront, drawShade } from '../loft/render'

const hoisted = vi.hoisted(() => ({ order: [] as string[] }))

vi.mock('../loft/render', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../loft/render')>()
  return {
    ...actual,
    drawBase: vi.fn((ctx: CanvasRenderingContext2D, scene: Scene, art: Art) => {
      hoisted.order.push('drawBase')
      return actual.drawBase(ctx, scene, art)
    }),
    drawFront: vi.fn((ctx: CanvasRenderingContext2D, scene: Scene, art: Art) => {
      hoisted.order.push('drawFront')
      return actual.drawFront(ctx, scene, art)
    }),
    drawShade: vi.fn(
      (
        ctx: CanvasRenderingContext2D,
        scene: Scene,
        box: Parameters<typeof actual.drawShade>[2],
      ) => {
        hoisted.order.push('drawShade')
        return actual.drawShade(ctx, scene, box)
      },
    ),
  }
})

const BG = 'd'.repeat(64)
const OVERLAY = 'c'.repeat(64)

const products: Product[] = ['山雾', '栖木'].map((name, i) => ({
  name,
  sku: '0' + i,
  price: 5000,
  role: i ? '搭配' : '主推',
  unit: null,
  original: String(i + 1).repeat(64),
  image: String(i + 1).repeat(64),
  stamp: '',
  sub: '',
}))

function design() {
  const d = setup(products, true)
  d.phases[1].price = 29900
  d.pages['100'] = {
    ...initialPage(),
    title: '手改主标题',
    layout: 2,
    front: 1,
    detached: true,
    locked: ['price'],
    moves: {
      title: { x: 0.02, y: -0.01, s: 1, shadow: 1 },
      p1: { x: 0.015, y: 0, s: 1.07, shadow: 0.85 },
      price: { x: -0.01, y: 0.02, s: 0.95, shadow: 1 },
    },
  }
  d.pages['102'] = {
    ...initialPage(),
    title: '竖版标题',
    moves: { p2: { x: -0.02, y: 0.01, s: 0.93, shadow: 1 } },
  }
  return d
}

function kit(revision = 1, light = -0.5): LoftKit {
  const scene = makeScene(BG, OVERLAY)
  scene.light = light
  scene.overlayBox = { x: 0.4, y: 0.5, w: 0.5, h: 0.4 }
  return { id: 'a'.repeat(32), revision, updated: '2026-12-29T00:00:00Z', name: '窗边石台', scene }
}

function fakePaint(art: Art, d: Design, key = '100') {
  hoisted.order.length = 0
  const gradient = { addColorStop() {} } as unknown as CanvasGradient
  const ctx: Record<string, unknown> = {
    canvas: null,
    save() {},
    restore() {},
    setTransform() {},
    resetTransform() {},
    translate() {},
    scale() {},
    rotate() {},
    fillRect() {},
    clearRect() {},
    beginPath() {},
    arc() {},
    fill() {},
    clip() {},
    rect() {},
    moveTo() {},
    lineTo() {},
    stroke() {},
    createLinearGradient: () => gradient,
    createRadialGradient: () => gradient,
    measureText: (s: string) => ({ width: s.length * 8 }),
    drawImage(img: unknown) {
      const role = (img as { dataset?: string })?.dataset
      hoisted.order.push(role === 'overlay' ? 'overlay' : role === 'product' ? 'product' : 'image')
    },
    fillText() {
      hoisted.order.push('text')
    },
  }
  const cv = { width: 0, height: 0, getContext: () => ctx as unknown as CanvasRenderingContext2D }
  ctx.canvas = cv
  return paint(cv as unknown as HTMLCanvasElement, d, key, art, 900)
}

describe('活动创作台复用摄影棚场景版本', () => {
  it('只把选定版本快照写入选定稿件，保留标价、文字和手调位置', () => {
    const d = design()
    const old = structuredClone(d)
    const k = kit(2)
    const next = applyLoft(d, ['100'], k)
    expect(loftChanged(d, next)).toEqual(['100'])
    expect(affected(d, next)).toEqual(['100'])
    expect(next.pages['100'].loft).toEqual({
      id: k.id,
      revision: 2,
      name: '窗边石台',
      scene: k.scene,
    })
    expect(next.pages['100'].loft).not.toBe(k.scene)
    expect(next.pages['100'].moves).toEqual(old.pages['100'].moves)
    expect(next.pages['100'].locked).toEqual(['price'])
    expect(next.pages['100'].title).toBe('手改主标题')
    expect(next.pages['100'].layout).toBe(2)
    expect(next.pages['100'].front).toBe(1)
    expect(next.pages['100'].detached).toBe(true)
    expect(next.phases[1].price).toBe(29900)
    expect(next.products).toEqual(old.products)
    expect(next.pages['102']).toEqual(old.pages['102'])
    expect(next.pages['103']).toBeUndefined()
    expect(d).toEqual(old)
  })

  it('可一次用于所选稿件，也可移除且恢复原稿', () => {
    const d = design()
    const k = kit(1)
    const next = applyLoft(d, ['102', '100', '100'], k)
    expect(affected(d, next)).toEqual(['100', '102'])
    expect(next.pages['102'].loft?.revision).toBe(1)
    expect(next.pages['100'].loft?.revision).toBe(1)
    expect(next.pages['102'].moves).toEqual(d.pages['102'].moves)
    const back = removeLoft(next, ['100', '102'])
    expect(affected(d, back)).toEqual([])
    expect(back.pages['100'].loft).toBeUndefined()
    expect(back.phases[1].price).toBe(29900)
    expect(back.pages['100'].moves).toEqual(d.pages['100'].moves)
    expect(() => applyLoft(d, ['999'], k)).toThrow()
  })

  it('换商品后仍保留已选的摄影棚版本和手调位置', () => {
    const d = applyLoft(design(), ['100'], kit(1))
    const next = structuredClone(d)
    next.products[1].image = '9'.repeat(64)
    expect(next.pages['100'].loft).toEqual(d.pages['100'].loft)
    expect(next.pages['100'].moves).toEqual(d.pages['100'].moves)
    expect(affected(d, next)).toContain('100')
  })

  it('影响比较只含渲染内容，改名升版同画面不触发重审，基线按画幅生效', () => {
    const base = applyLoft(design(), ['100', '101', '102', '103'], kit(1))
    const renamedKit = kit(2, -0.5)
    renamedKit.id = 'b'.repeat(32)
    renamedKit.name = '窗边石台新版'
    renamedKit.scene.frames.sq.head = 0.4
    renamedKit.scene.frames.sq.left = 0.2
    renamedKit.scene.frames.pt.poses.tall = { x: 0.8, y: 0.1, s: 0.3 }
    const renamed = applyLoft(base, ['100', '101', '102', '103'], renamedKit)
    expect(affected(base, renamed)).toEqual([])
    expect(loftChanged(base, renamed)).toEqual([])
    expect(renamed.pages['100'].loft?.revision).toBe(2)
    expect(renamed.pages['100'].loft?.name).toBe('窗边石台新版')

    const portrait = kit(3, -0.5)
    portrait.id = renamedKit.id
    portrait.name = renamedKit.name
    portrait.scene = structuredClone(renamedKit.scene)
    portrait.scene.frames.pt.floor = 0.65
    expect(affected(base, applyLoft(base, ['100', '101', '102', '103'], portrait))).toEqual([
      '101',
      '102',
    ])
    const square = structuredClone(portrait)
    square.revision = 4
    square.scene.frames.pt.floor = renamedKit.scene.frames.pt.floor
    square.scene.frames.sq.floor = 0.72
    expect(affected(base, applyLoft(base, ['100', '101', '102', '103'], square))).toEqual([
      '100',
      '103',
    ])
  })

  it('尊重摄影棚桌面基线和阴影，同时保留手调位置', () => {
    const scene = kit(1).scene
    scene.frames.sq.floor = 0.74
    scene.frames.pt.floor = 0.66
    const k = { ...kit(1), scene }
    const d = applyLoft(design(), ['110', '111'], k)
    d.pages['110'] = {
      ...d.pages['110'],
      moves: { p1: { x: 0.02, y: 0.05, s: 1, shadow: 1 } },
    }
    const bgImg = {
      width: 400,
      height: 300,
      naturalWidth: 400,
      naturalHeight: 300,
    } as unknown as HTMLImageElement
    const overlayImg = {
      width: 100,
      height: 100,
      naturalWidth: 100,
      naturalHeight: 100,
      dataset: 'overlay',
    } as unknown as HTMLImageElement
    const productImg = {
      width: 100,
      height: 200,
      naturalWidth: 100,
      naturalHeight: 200,
      dataset: 'product',
    } as unknown as HTMLImageElement
    const art: Art = {
      [BG]: bgImg,
      [OVERLAY]: overlayImg,
      ['1'.repeat(64)]: productImg,
      ['2'.repeat(64)]: productImg,
    }
    vi.mocked(drawShade).mockClear()
    const sq = fakePaint(art, d, '110')
    // Square page keeps the manual y offset on top of the scene table baseline.
    expect(sq.p1.y + sq.p1.h).toBeCloseTo((0.74 + 0.05) * 1080, 4)
    const sqShade = vi.mocked(drawShade).mock.lastCall![2]
    expect(sqShade.y + sqShade.h).toBeCloseTo(0.79, 6)
    vi.mocked(drawShade).mockClear()
    const pt = fakePaint(art, d, '111')
    // 3:4 slot uses the portrait frame baseline.
    expect(pt.p1.y + pt.p1.h).toBeCloseTo(0.66 * 1440, 4)
    const ptShade = vi.mocked(drawShade).mock.lastCall![2]
    expect(ptShade.y + ptShade.h).toBeCloseTo(0.66, 6)
  })

  it('手调阴影在套用摄影棚后按商品生效，强度为零只隐藏该商品阴影', () => {
    const scene = structuredClone(kit(1).scene)
    scene.shade = 0.8
    const k = { ...kit(1), scene }
    const d = applyLoft(design(), ['100'], k)
    d.pages['100'].moves.p1 = { x: 0, y: 0, s: 1, shadow: 0 }
    d.pages['100'].moves.p2 = { x: 0, y: 0, s: 1, shadow: 0.5 }
    const bgImg = {
      width: 400,
      height: 300,
      naturalWidth: 400,
      naturalHeight: 300,
    } as unknown as HTMLImageElement
    const productImg = {
      width: 100,
      height: 200,
      naturalWidth: 100,
      naturalHeight: 200,
      dataset: 'product',
    } as unknown as HTMLImageElement
    const art: Art = {
      [BG]: bgImg,
      ['1'.repeat(64)]: productImg,
      ['2'.repeat(64)]: productImg,
    }
    vi.mocked(drawShade).mockClear()
    const boxes = fakePaint(art, d)
    expect(Object.keys(boxes).sort()).toEqual(['p1', 'p2', 'price', 'title'])
    // p1 shadow=0 hides only its own shadow; p2 keeps scene.shade * 0.5.
    expect(vi.mocked(drawShade)).toHaveBeenCalledTimes(1)
    const shaded = vi.mocked(drawShade).mock.calls[0][1]
    expect(shaded.shade).toBeCloseTo(0.4, 6)
    expect(shaded.light).toBe(scene.light)
    expect(shaded.soft).toBe(scene.soft)
    expect(shaded.length).toBe(scene.length)
    expect(scene.shade).toBe(0.8)
    // Both products are still drawn, and hand moves + text layers remain.
    expect(hoisted.order.filter((v) => v === 'product')).toHaveLength(2)
    expect(hoisted.order.indexOf('drawFront')).toBeLessThan(hoisted.order.indexOf('text'))
    expect(d.pages['100'].moves.p1.shadow).toBe(0)
    expect(d.pages['100'].moves.p2.shadow).toBe(0.5)
    expect(d.pages['100'].title).toBe('手改主标题')

    // All shadows off: no shade call, products and text still rendered.
    d.pages['100'].moves.p2.shadow = 0
    vi.mocked(drawShade).mockClear()
    const off = fakePaint(art, d)
    expect(Object.keys(off).sort()).toEqual(['p1', 'p2', 'price', 'title'])
    expect(vi.mocked(drawShade)).not.toHaveBeenCalled()
    expect(hoisted.order.filter((v) => v === 'product')).toHaveLength(2)
    expect(hoisted.order).toContain('text')

    // A larger manual shadow is clamped to the scene/scene renderer range.
    d.pages['100'].moves.p2.shadow = 2
    vi.mocked(drawShade).mockClear()
    fakePaint(art, d)
    expect(vi.mocked(drawShade)).toHaveBeenCalledTimes(1)
    expect(vi.mocked(drawShade).mock.calls[0][1].shade).toBeCloseTo(1, 6)
  })

  it('真正调用摄影棚背景、光影和前景函数，并保护活动文字', () => {
    const d = applyLoft(design(), ['100'], kit(1))
    const bgImg = {
      width: 400,
      height: 300,
      naturalWidth: 400,
      naturalHeight: 300,
    } as unknown as HTMLImageElement
    const overlayImg = {
      width: 100,
      height: 100,
      naturalWidth: 100,
      naturalHeight: 100,
      dataset: 'overlay',
    } as unknown as HTMLImageElement
    const productImg = {
      width: 100,
      height: 200,
      naturalWidth: 100,
      naturalHeight: 200,
      dataset: 'product',
    } as unknown as HTMLImageElement
    const art: Art = {
      [BG]: bgImg,
      [OVERLAY]: overlayImg,
      ['1'.repeat(64)]: productImg,
      ['2'.repeat(64)]: productImg,
    }
    vi.mocked(drawBase).mockClear()
    vi.mocked(drawFront).mockClear()
    vi.mocked(drawShade).mockClear()
    const boxes = fakePaint(art, d)
    expect(Object.keys(boxes).sort()).toEqual(['p1', 'p2', 'price', 'title'])
    expect(vi.mocked(drawBase)).toHaveBeenCalledTimes(1)
    expect(vi.mocked(drawFront)).toHaveBeenCalledTimes(1)
    expect(vi.mocked(drawShade)).toHaveBeenCalledTimes(2)
    expect(vi.mocked(drawBase).mock.calls[0][1]).toBe(d.pages['100'].loft!.scene)
    expect(vi.mocked(drawFront).mock.calls[0][1]).toBe(d.pages['100'].loft!.scene)
    for (const call of vi.mocked(drawShade).mock.calls) {
      const box = call[2]
      expect(Object.values(box).every((v) => Number.isFinite(v))).toBe(true)
      expect(box.w).toBeGreaterThan(0)
      expect(box.h).toBeGreaterThan(0)
      expect(box.x).toBeGreaterThanOrEqual(-0.01)
      expect(box.x + box.w).toBeLessThanOrEqual(1.01)
    }
    const order = hoisted.order
    expect(order.indexOf('drawBase')).toBeLessThan(order.indexOf('drawShade'))
    expect(order.lastIndexOf('drawShade')).toBeLessThan(order.indexOf('product'))
    expect(order.indexOf('product')).toBeLessThan(order.indexOf('drawFront'))
    expect(order.indexOf('drawFront')).toBeLessThan(order.indexOf('overlay'))
    expect(order.lastIndexOf('overlay')).toBeLessThan(order.indexOf('text'))
  })

  it('旧活动没有摄影棚时仍走原背景渲染，不调用摄影棚绘制函数', () => {
    const d = design()
    const productImg = {
      width: 100,
      height: 200,
      naturalWidth: 100,
      naturalHeight: 200,
      dataset: 'product',
    } as unknown as HTMLImageElement
    const art: Art = {
      sets: {
        width: 1000,
        height: 1000,
        naturalWidth: 1000,
        naturalHeight: 1000,
      } as unknown as HTMLImageElement,
      ['1'.repeat(64)]: productImg,
      ['2'.repeat(64)]: productImg,
    }
    vi.mocked(drawBase).mockClear()
    vi.mocked(drawFront).mockClear()
    vi.mocked(drawShade).mockClear()
    const boxes = fakePaint(art, d)
    expect(vi.mocked(drawBase)).not.toHaveBeenCalled()
    expect(vi.mocked(drawFront)).not.toHaveBeenCalled()
    expect(vi.mocked(drawShade)).not.toHaveBeenCalled()
    expect(Object.keys(boxes)).toContain('p1')
    expect(hoisted.order).toContain('product')
    expect(hoisted.order).toContain('text')
  })
})

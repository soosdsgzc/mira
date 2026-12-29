// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest'
import {
  designSchema,
  draftDesignSchema,
  loftApi,
  type Design,
  type Product,
} from './api'
import { makeScene } from './model'
import {
  changeShape,
  cloneDesign,
  designFingerprint,
  designProblems,
  productShadeOf,
  removeProduct,
  replaceProduct,
  sceneImpact,
  shadowsOf,
  slotFingerprint,
} from './state'
import { slotFingerprintMap } from './boot'

const paintMock = vi.hoisted(() => vi.fn(() => ({ box: { x: 0.2, y: 0.3, w: 0.4, h: 0.5 }, issues: [] })))
vi.mock('./render', async (origin) => {
  const real = await origin<typeof import('./render')>()
  return { ...real, paint: paintMock }
})

import { renderProof } from './proofs'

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
const S = 'sq'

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

function design(withOverlay = true, count = 2): Design {
  const products = Array.from({ length: count }, (_, i) => product(i + 1, i % 3 === 0 ? 'tall' : i % 3 === 1 ? 'jar' : 'box'))
  return {
    name: '阴影测试',
    scene: makeScene(BG, withOverlay ? OVERLAY : null),
    products,
    overrides: {},
    samples: products.slice(0, Math.min(3, products.length)).map((p) => p.id),
    expanded: true,
    libraryId: null,
    libraryRevision: 0,
  }
}

function visible(fp: string) {
  return JSON.parse(fp) as {
    scene: Record<string, unknown>
    product: Record<string, unknown>
    pose: Record<string, unknown>
    slot: string
    format: string
  }
}

beforeEach(() => {
  localStorage.clear()
  paintMock.mockClear()
  vi.unstubAllGlobals()
})

describe('单张阴影：Design 规范化与指纹口径', () => {
  it('缺省 shadows 规范化为空 map，空 map 不误报修改', () => {
    const d = design()
    const parsed = designSchema.parse(d) as Design & { shadows?: Record<string, number> }
    expect(parsed.shadows).toEqual({})
    expect(draftDesignSchema.parse(d).shadows).toEqual({})
    const withEmpty = { ...d, shadows: {} }
    expect(designFingerprint(d)).toBe(designFingerprint(withEmpty))
    expect(shadowsOf(d)).toEqual({})
    const withShadow = { ...d, shadows: { [id(1) + '-sq']: 0.25 } }
    expect(designFingerprint(withShadow)).not.toBe(designFingerprint(d))
  })

  it('shadows 接受 0 和 1 以及 0~1 绝对值，拒绝越界、字符串与非法槽位范围', () => {
    const d = design()
    const slot = id(1) + '-sq'
    const ok = designSchema.parse({ ...d, shadows: { [slot]: 0 } }) as Design
    expect(ok.shadows).toEqual({ [slot]: 0 })
    expect((designSchema.parse({ ...d, shadows: { [slot]: 1 } }) as Design).shadows).toEqual({
      [slot]: 1,
    })
    for (const bad of [
      { [slot]: -0.01 },
      { [slot]: 1.01 },
      { [slot]: '0.5' },
      { [slot]: true },
      { [slot]: Number.NaN },
    ]) {
      expect(designSchema.safeParse({ ...d, shadows: bad }).success).toBe(false)
    }
  })

  it('有前景：无值或等于共享 shade 保持旧签名，不同值才加入 productShade', () => {
    const d = design(true)
    const p = d.products[0]
    const scene = { ...d.scene, shade: 0.45 }
    const legacy = slotFingerprint(scene, p, S)
    expect(slotFingerprint(scene, p, S, undefined, undefined)).toBe(legacy)
    expect(slotFingerprint(scene, p, S, undefined, 0.45)).toBe(legacy)
    expect(visible(slotFingerprint(scene, p, S, undefined, 0.45)).scene).not.toHaveProperty(
      'productShade',
    )
    const custom = slotFingerprint(scene, p, S, undefined, 0.1)
    expect(custom).not.toBe(legacy)
    expect(visible(custom).scene.shade).toBe(0.45)
    expect(visible(custom).scene.productShade).toBe(0.1)
    // 前景素材的共享阴影仍跟随 scene.shade，所以共享 shade 变化仍影响这张。
    expect(slotFingerprint({ ...scene, shade: 0.8 }, p, S, undefined, 0.1)).not.toBe(custom)
    // zero 是有效绝对值，必须进入 productShade。
    expect(visible(slotFingerprint(scene, p, S, undefined, 0)).scene.productShade).toBe(0)
    // 另一款商品没有单张设置，仍保持旧签名且不出现 productShade。
    const other = d.products[1]
    expect(slotFingerprint(scene, other, 'sq', undefined, undefined)).toBe(
      slotFingerprint({ ...scene, shade: 0.45 }, other, 'sq'),
    )
    expect(visible(slotFingerprint(scene, other, 'sq')).scene).not.toHaveProperty(
      'productShade',
    )
  })

  it('无前景：用有效 shade 替换可见 shade，共享光影改动不误重审有单张值的稿件', () => {
    const d = design(false)
    const p0 = d.products[0]
    const p1 = d.products[1]
    const scene = { ...d.scene, shade: 0.45 }
    const legacy0 = slotFingerprint(scene, p0, S)
    expect(slotFingerprint(scene, p0, S, undefined, 0.45)).toBe(legacy0)
    expect(slotFingerprint(scene, p0, S, undefined, undefined)).toBe(legacy0)
    const custom0 = slotFingerprint(scene, p0, S, undefined, 0.1)
    expect(custom0).not.toBe(legacy0)
    expect(visible(custom0).scene.shade).toBe(0.1)
    expect(visible(custom0).scene).not.toHaveProperty('productShade')
    const sharedChanged = { ...scene, shade: 0.8 }
    expect(slotFingerprint(sharedChanged, p0, S, undefined, 0.1)).toBe(custom0)
    expect(slotFingerprint(sharedChanged, p1, S)).not.toBe(slotFingerprint(scene, p1, S))
    const zero0 = slotFingerprint(scene, p0, S, undefined, 0)
    expect(visible(zero0).scene.shade).toBe(0)
    expect(zero0).not.toBe(legacy0)
  })

  it('sceneImpact 按单张阴影判断实际受影响稿件', () => {
    const d = design(false, 2)
    const slot0 = id(1) + '-sq'
    d.shadows = { [slot0]: 0.2 }
    const impact = sceneImpact(d, { ...d.scene, shade: 0.9 })
    expect(impact.fields).toContain('阴影强度')
    expect(impact.changed.map((v) => v.slot)).not.toContain(slot0)
    expect(impact.changed.map((v) => v.slot)).toContain(id(2) + '-sq')
    // 有前景时共享 shade 还控制前景投影，所有有前景的稿件都受影响。
    const withOverlay = design(true, 2)
    withOverlay.shadows = { [slot0]: 0.2 }
    const overlayImpact = sceneImpact(withOverlay, { ...withOverlay.scene, shade: 0.9 })
    expect(overlayImpact.changed.map((v) => v.slot)).toContain(slot0)
  })

  it('删除商品清理对应单张阴影，换组/换图保留，校验拦截坏阴影', () => {
    const d = design(false, 2)
    const slot1 = id(1) + '-sq'
    const slot1pt = id(1) + '-pt'
    const slot2 = id(2) + '-sq'
    d.shadows = { [slot1]: 0.2, [slot1pt]: 0, [slot2]: 0.7 }
    const removed = removeProduct(d, id(1))
    expect(removed.shadows).toEqual({ [slot2]: 0.7 })
    expect(Object.keys(removed.overrides)).toEqual([])
    const grouped = changeShape(d, id(1), 'box')
    expect(grouped.design.shadows).toEqual(d.shadows)
    const replaced = replaceProduct(d, id(1), { image: h64('new'), shape: 'jar', protect: null })
    expect(replaced.design.shadows).toEqual(d.shadows)
    expect(cloneDesign(d).shadows).toEqual(d.shadows)

    const badKey = design(false, 2)
    badKey.shadows = { 'bad-slot': 0.2 }
    expect(designProblems(badKey).join(' ')).toContain('单张阴影引用了不存在的商品')
    const missingProduct = design(false, 2)
    missingProduct.shadows = { [id(99) + '-sq']: 0.2 }
    expect(designProblems(missingProduct).join(' ')).toContain('单张阴影引用了不存在的商品')
    const badValue = design(false, 2)
    badValue.shadows = { [id(1) + '-sq']: 1.2 }
    expect(designProblems(badValue).join(' ')).toContain('单张阴影强度需在 0~1 之间')
  })

  it('启动指纹图与槽位指纹都包含单张阴影', () => {
    const d = design(false, 2)
    const slot = id(1) + '-sq'
    const plain = slotFingerprintMap(d)
    d.shadows = { [slot]: 0.15 }
    const shaded = slotFingerprintMap(d)
    expect(shaded[slot]).toBe(slotFingerprint(d.scene, d.products[0], 'sq', undefined, 0.15))
    expect(shaded[slot]).not.toBe(plain[slot])
    expect(shaded[id(1) + '-pt']).toBe(plain[id(1) + '-pt'])
    expect(shaded[id(2) + '-sq']).toBe(plain[id(2) + '-sq'])
    expect(productShadeOf(d, slot)).toBe(0.15)
    expect(productShadeOf(d, id(1) + '-pt')).toBeUndefined()
  })
})

describe('单张阴影：保存请求与真实成片指纹', () => {
  it('保存旧稿不凭空发送空 shadows，显式非空 shadows 会随设计保存', async () => {
    const d = design(false, 2)
    const calls: { url: string; body: unknown }[] = []
    vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
      const body = init?.body ? JSON.parse(String(init.body)) : null
      calls.push({ url, body })
      const state = {
        id: id(9),
        revision: 1,
        updated: '2026-12-29T00:00:00Z',
        design: body.design,
        signatures: {},
        approved: {},
        changed: [],
        last: null,
      }
      return new Response(JSON.stringify(state), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      })
    })
    await loftApi.save(id(9), 0, d)
    expect('shadows' in (calls[0].body as { design: Record<string, unknown> }).design).toBe(false)
    const slot = id(1) + '-sq'
    await loftApi.save(id(9), 1, { ...d, shadows: { [slot]: 0 } })
    expect(
      (calls[1].body as { design: { shadows: Record<string, number> } }).design.shadows,
    ).toEqual({ [slot]: 0 })
  })

  it('renderProof 把单张阴影传给真实 paint 并计入成片指纹', async () => {
    const d = design(true, 2)
    const slot = id(1) + '-sq'
    const input = {
      slot,
      scene: d.scene,
      product: d.products[0],
      format: 'sq' as const,
      art: {},
      productShade: 0.25,
    }
    const proof = await renderProof(input, {
      createCanvas: (width, height) => ({
        width,
        height,
        getContext: () => ({}) as CanvasRenderingContext2D,
        toBlob: (cb) => cb(new Blob(['jpeg'], { type: 'image/jpeg' })),
      }),
      stageFn: async () => ({ key: h64('proof') }),
      objectUrl: () => 'blob:proof',
    })
    expect(paintMock).toHaveBeenCalledTimes(1)
    const args = paintMock.mock.calls[0] as unknown[]
    expect(args[1]).toBe(input.scene)
    expect(args[2]).toBe(input.product)
    expect(args[3]).toBe('sq')
    expect(args[5]).toBeUndefined()
    expect(args[6]).toBe(0.25)
    expect(proof.fingerprint).toBe(
      slotFingerprint(input.scene, input.product, 'sq', undefined, 0.25),
    )
    expect(proof.fingerprint).not.toBe(
      slotFingerprint(input.scene, input.product, 'sq', undefined),
    )
    expect(proof.width).toBe(1080)
    expect(proof.height).toBe(1080)
  })
  it('defaultCanvas 只为新成片 JPEG 画布请求 willReadFrequently 上下文', async () => {
    const d = design(true, 2)
    const slot = id(1) + '-sq'
    const getContext = vi.fn(() => ({}) as CanvasRenderingContext2D)
    const fakeCanvas = {
      width: 0,
      height: 0,
      getContext,
      toBlob: (cb: (blob: Blob | null) => void) => cb(new Blob(['jpeg'], { type: 'image/jpeg' })),
    }
    const original = document.createElement.bind(document)
    const create = vi.spyOn(document, 'createElement').mockImplementation((tag: string) => {
      if (tag === 'canvas') return fakeCanvas as unknown as HTMLElement
      return original(tag)
    })
    try {
      await renderProof(
        {
          slot,
          scene: d.scene,
          product: d.products[0],
          format: 'sq',
          art: {},
        },
        {
          stageFn: async () => ({ key: h64('proof') }),
          objectUrl: () => 'blob:proof',
        },
      )
    } finally {
      create.mockRestore()
    }
    expect(getContext).toHaveBeenCalledTimes(1)
    expect(getContext).toHaveBeenCalledWith('2d', { willReadFrequently: true })
  })
})

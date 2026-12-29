import { z } from 'zod'
import { call, getBlob, download } from '../api'
import { nextId, stage } from '../desk'
import { sceneSchema, type Scene } from '../loft/model'

const t = z.string(),
  num = z.number(),
  flag = z.boolean(),
  id = t.regex(/^[a-f0-9]{32}$/),
  key = t.regex(/^[a-f0-9]{64}$/),
  map = <T extends z.ZodType>(v: T) => z.record(t, v)
const brand = z.object({
  name: t,
  logo: key.nullable(),
  background: key.nullable(),
  ink: t.nullable(),
  accent: t.nullable(),
  font: t,
  badge: t,
})
const product = z.object({
  sku: t,
  name: t,
  role: t,
  original: key,
  image: key,
  unit: id.nullable(),
  stamp: t,
  price: num.nullable(),
  sub: t,
})
const phase = z.object({ title: t, starts: t, price: num.nullable(), show: flag, singles: flag, caption: t })
const move = z.object({ x: num, y: num, s: num, shadow: num })
const loftRef = z.object({ id, revision: num.min(1), name: t, scene: sceneSchema })
const page = z.object({
  title: t.nullable(),
  layout: num,
  scene: num,
  front: num,
  moves: map(move),
  locked: t.array(),
  detached: flag,
  loft: loftRef.nullable().optional(),
})
const design = z.object({
  name: t,
  brand,
  brandId: id.nullable(),
  brandVersion: num,
  products: product.array(),
  phases: phase.array(),
  ends: t,
  formats: num.array(),
  pages: map(page),
})
const note = z.object({ text: t, x: num, y: num, resolved: flag })
const pack = z.object({
  id,
  version: num,
  time: t,
  mode: t,
  changed: t.array(),
  removed: t.array(),
  files: map(key),
  signatures: map(key),
  names: map(t),
  prices: map(num.nullable()),
})
const entry = z.object({ id, revision: num, updated: t })
const summary = entry.extend({ name: t, ends: t })
const kit = entry.extend({ data: brand })
const loftKit = entry.extend({ name: t, scene: sceneSchema })
const state = entry.extend({
  design,
  signatures: map(key),
  approved: map(key),
  notes: map(note),
  last: pack.nullable(),
  changed: t.array(),
  removed: t.array(),
  expired: flag,
  warnings: t.array(),
})
const option = z.object({ unit: id, sku: t, name: t, stamp: t, photos: key.array(), shots: num })
const subject = z.object({ image: key, method: t })
const suggestion = z.object({ layout: num, scene: num, teaser: flag, sale: flag })
const quote = z.object({
  model: t,
  available: flag,
  estimate: num,
  digest: key,
  local: suggestion,
  reason: t,
})
const result = z.object({ id, status: t, suggestion: suggestion.nullable(), error: t, text: t })
export type Brand = z.infer<typeof brand>
export type Kit = z.infer<typeof kit>
export type Design = z.infer<typeof design>
export type Product = z.infer<typeof product>
export type Page = z.infer<typeof page>
export type Move = z.infer<typeof move>
export type Note = z.infer<typeof note>
export type State = z.infer<typeof state>
export type Pack = z.infer<typeof pack>
export type Summary = z.infer<typeof summary>
export type Option = z.infer<typeof option>
export type Quote = z.infer<typeof quote>
export type Suggestion = z.infer<typeof suggestion>
export type LoftRef = z.infer<typeof loftRef>
export type LoftKit = z.infer<typeof loftKit>
export type { Scene }
export type Stroke = { tool: 'keep' | 'erase'; radius: number; dots: { x: number; y: number }[] }
const loftRoot = '/studio-batch/loft'
export const loft = {
  list: () => call(loftKit.array(), loftRoot + '/sets'),
  version: (uid: string, revision: number) =>
    call(loftKit, loftRoot + '/sets/' + id.parse(uid) + '/versions/' + revision),
}
const root = '/studio-batch/events',
  projects = root + '/projects',
  one = (uid: string) => projects + '/' + id.parse(uid)
export const events = {
  list: () => call(summary.array(), projects),
  options: () => call(option.array(), root + '/options'),
  source: (v: Option, index: number) =>
    call(subject, root + '/options/' + v.unit, 'POST', { index, stamp: v.stamp, confirmed: true }),
  cut: (source: string, strokes: Stroke[] = [], mode = 'auto') =>
    call(subject, root + '/cut', 'POST', { source, strokes, mode }),
  kits: () => call(kit.array(), root + '/brands'),
  writeKit: (brand: Brand, prior?: Kit) =>
    call(kit, root + '/brands/' + (prior?.id ?? nextId()), 'PUT', { revision: prior?.revision ?? 0, brand }),
  detail: (uid: string, n?: number) => call(state, one(uid) + (n ? '/versions/' + n : '')),
  save: (design: Design, s?: State) =>
    call(state, one(s?.id ?? nextId()), 'PUT', { revision: s?.revision ?? 0, design }),
  review: (
    s: State,
    proofs: Record<string, string>,
    notes: Record<string, Note> = {},
    revoke: string[] = [],
  ) =>
    call(state, one(s.id) + '/review', 'POST', {
      revision: s.revision,
      confirmed: true,
      proofs,
      notes,
      revoke,
    }),
  pack: (s: State, mode: string) =>
    call(state, one(s.id) + '/packs', 'POST', {
      revision: s.revision,
      request_id: nextId(),
      confirmed: true,
      mode,
    }),
  packs: (uid: string) => call(pack.array(), one(uid) + '/packs'),
  async fetchPack(uid: string, p: Pack) {
    const blob = await getBlob('/api/v1' + one(uid) + '/packs/' + p.id)
    return download(
      blob,
      '映造-活动' + uid.slice(0, 6) + '-V' + p.version + (p.mode === 'full' ? '-完整包' : '-补发') + '.zip',
    )
  },
  quote: (text: string) => call(quote, root + '/intent/quote', 'POST', { text }),
  submit: (text: string, q: Quote, requestId?: string) =>
    call(result, root + '/intent', 'POST', {
      text,
      model: q.model,
      estimate: q.estimate,
      digest: q.digest,
      request_id: requestId || nextId(),
      confirmed: true,
    }),
  result: (uid: string) => call(result, root + '/intent/' + id.parse(uid)),
}
export const cash = (v: number | null) => (v === null ? '' : String(v / 100))
export function amount(t: string) {
  if (!/^\d{1,5}(\.\d{1,2})?$/.test(t.trim())) return null
  const n = Math.round(Number(t) * 100)
  return n > 0 && n <= 9999900 ? n : null
}
export const formats = ['1:1', '3:4', '9:16', '16:9'],
  sizes = [
    [1080, 1080],
    [1080, 1440],
    [1080, 1920],
    [1920, 1080],
  ],
  scenes = ['暖白石台', '冰川水境', '绯红丝绒', '银白柔光'],
  layouts = ['主次错落', '并排陈列', '留白叙事'],
  phases = ['预热期', '开售期']
export const initialPage = (): Page => ({
  title: null,
  scene: 0,
  layout: 0,
  moves: {},
  front: 0,
  locked: [],
  detached: false,
})
export const standard: Move = { x: 0, y: 0, s: 1, shadow: 1 }
export const slots = (d: Design) =>
  [0, 1].flatMap((p) =>
    Array.from({ length: d.products.length + 1 }, (_, i) => d.formats.map((r) => '' + p + i + r)).flat(),
  )
export const title = (d: Design, k: string) =>
  d.pages[k]?.title ?? (+k[1] ? d.products[+k[1] - 1].name : d.phases[+k[0]].title)
export const label = (d: Design, k: string) =>
  [phases[+k[0]], +k[1] ? d.products[+k[1] - 1].name : '组合海报', formats[+k[2]]].join(' · ')
export function cost(d: Design, k: string) {
  const g = d.phases[+k[0]],
    m = d.products[+k[1] - 1]
  return m ? (g.singles && m.role !== '赠品' ? m.price : null) : g.show ? g.price : null
}
export const setup = (products: Product[], sample = false): Design => ({
  name: sample ? '冬日香氛礼盒' : '新品组合活动',
  brand: {
    name: sample ? 'MIRA   ·   ATELIER' : '新品系列',
    logo: null,
    background: null,
    ink: null,
    accent: null,
    font: 'song',
    badge: '礼盒价',
  },
  brandId: null,
  brandVersion: 0,
  products,
  phases: [0, 1].map((p) => ({
    title: sample ? '冬日赠香' : '新品礼遇',
    starts: '',
    price: p && sample ? 29900 : null,
    show: !!p && sample,
    singles: false,
    caption: '',
  })),
  ends: '',
  formats: [0, 1, 2, 3],
  pages: {},
})
export async function example() {
  const products: Product[] = []
  for (const [i, name] of ['山雾', '栖木', '月桃'].entries()) {
    const path = '/atelier/' + (i + 1) + '.png',
      blob = await (await fetch(path)).blob()
    const original = (await stage(new File([blob], name + '.png', { type: 'image/png' }))).key
    const { image } = await events.cut(original)
    products.push({
      name,
      sku: 'M06-0' + (i + 1),
      original,
      image,
      unit: null,
      stamp: '',
      price: null,
      role: i === 0 ? '主推' : '搭配',
      sub: ['杜松   ·   岩兰草', '檀香   ·   雪松', '桃子   ·   白麝香'][i],
    })
  }
  return setup(products, true)
}
export const mediaPath = (hash: string) => getBlob('/api/v1/studio-batch/sources/' + key.parse(hash))
export type Art = Record<string, HTMLImageElement>
export async function load(d: Design, previous: Art = {}) {
  const scenes = Object.values(d.pages).flatMap((pg) =>
    pg.loft ? [pg.loft.scene.background, pg.loft.scene.overlay] : [],
  )
  const keys = [
    ...new Set(['sets', d.brand.logo, d.brand.background, ...scenes, ...d.products.map((p) => p.image)]),
  ].filter((k): k is string => !!k)
  const assets: Art = {}
  await Promise.all(
    keys.map(async (k) => {
      if (!k) return
      if (previous[k]) {
        assets[k] = previous[k]
        return
      }
      const src = k === 'sets' ? '/atelier/sets.png' : URL.createObjectURL(await mediaPath(k))
      try {
        const img = new Image()
        img.src = src
        await img.decode()
        assets[k] = img
      } finally {
        if (k !== 'sets') URL.revokeObjectURL(src)
      }
    }),
  )
  return assets
}

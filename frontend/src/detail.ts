import { z } from 'zod'
import { call, getBlob, list, download } from './api'
import { inGroups, sourceOf, stage, nextId, type CopyRecord, type Seed } from './desk'
import { listing, type Listing } from './story'
import type { Job } from './batch'

export const photoDrag = 'application/x-mira-photo-key'
export const kinds = ['hero', 'benefits', 'detail', 'scene', 'specs'] as const
export const names = {
  hero: '商品首屏',
  benefits: '核心卖点',
  detail: '材质特写',
  scene: '使用场景',
  specs: '商品规格',
}
export const themes = {
  glacier: ['冰川蓝', '#e2effd', '#476995'],
  linen: ['暖砂米', '#f2e9da', '#8b603b'],
  ink: ['石墨黑', '#232c36', '#e0e9f3'],
  petal: ['雾粉', '#f7e7ec', '#965675'],
} as const
export const layouts = {
  poster: '图文叠放',
  left: '图片居左',
  right: '图片居右',
  stack: '上图下文',
  type: '纯文字',
  photo: '纯图片',
}
export const widths = [750, 790, 970, 1080, 1440] as const
const str = z.string(),
  num = z.number().int(),
  flag = z.boolean()
const id = str.regex(/^[a-f0-9]{32}$/),
  key = str.regex(/^[a-f0-9]{64}$/)
const photo = z.object({ key, name: str })
const header = z.object({ id, revision: num, updated: str })
const theme = z.enum(['glacier', 'linen', 'ink', 'petal'])
const block = z.object({
  id,
  kind: z.enum(kinds),
  layout: z.enum(['poster', 'left', 'right', 'stack', 'type', 'photo']),
  photo: z.union([key, z.literal('')]),
  tag: str,
  title: str,
  body: str,
  height: num.min(45).max(145),
  fit: z.enum(['fit', 'fill']),
  x: num,
  y: num,
  zoom: num,
  price: flag,
  hidden: flag,
})
export const sheet = z.object({
  name: str,
  sku: str,
  width: z.literal(widths),
  theme,
  font: z.enum(['modern', 'song']),
  price: str,
  photos: photo.array().max(30),
  blocks: block.array().min(1).max(12),
})
const saved = header.extend({ data: sheet })
const summary = header.extend({ name: str, count: num, width: num, height: num, theme })
const product = z.object({
  name: str,
  sku: str,
  features: str,
  facts: str,
  price: str,
  listing: listing.nullable(),
  photos: photo
    .extend({ kind: str, caption: str, width: num.positive(), height: num.positive() })
    .array(),
})
const estimate = z.object({ width: num, height: num, count: num, files: num, slices: num })
const options = z.object({
  revision: num,
  mode: z.enum(['long', 'sections', 'both']),
  format: z.enum(['png', 'jpg']),
  cut: num,
})
const result = header.extend({
  data: z.object({
    page_id: id,
    options,
    name: str,
    estimate,
    status: z.enum(['queued', 'running', 'succeeded', 'failed', 'interrupted']),
    done: num,
    size: num,
    error: str,
  }),
})
const art = z.object({ jpeg: str.regex(/^[a-z0-9+/]+=*$/i), height: num })
export type Sheet = z.infer<typeof sheet>
export type PageBlock = z.infer<typeof block>
export type Kind = PageBlock['kind']
export type Photo = z.infer<typeof photo>
export type SavedPage = z.infer<typeof saved>
export type PageTitle = z.infer<typeof summary>
export type Estimate = z.infer<typeof estimate>
export type Options = z.infer<typeof options>
export type ExportRow = z.infer<typeof result>
export type Product = z.infer<typeof product>
export type Approved = CopyRecord['data']
export type Design = Pick<Sheet, 'width' | 'theme' | 'font' | 'price'>
const base = '/studio-batch/pages',
  outputs = '/studio-batch/page-exports'
export function previewInput({ theme, font, width, price }: Design, b: PageBlock) {
  return { theme, font, width, price: b.price ? price : '', block: b }
}
export const details = {
  list: () => list(summary, base),
  thumbnail: (key: string) => getBlob('/api/v1' + base + '/photos/' + key),
  read: (uid: string) => call(saved, base + '/' + uid),
  save: (uid: string, revision: number, page: Sheet) =>
    call(saved, base + '/' + uid, 'PUT', { revision, page }),
  preview: (input: ReturnType<typeof previewInput>) => call(art, base + '/preview', 'POST', input),
  product: (job: string, sku: string) => call(product, base + '/from-job', 'POST', { job, sku }),
  check: (uid: string, opts: Options) => call(estimate, base + '/' + uid + '/check', 'POST', opts),
  publish: (uid: string, opts: Options, request_id: string) =>
    call(result, base + '/' + uid + '/exports', 'POST', { ...opts, request_id, confirmed: true }),
  exports: () => list(result, outputs),
  progress: (uid: string) => call(result, outputs + '/' + uid),
  copy: (uid: string) => call(sheet, outputs + '/' + uid + '/snapshot'),
  async download(row: ExportRow) {
    const data = await getBlob('/api/v1' + outputs + '/' + row.id + '/file')
    if (data.size !== row.data.size) throw Error('文件下载不完整，请从导出记录再次下载')
    return download(data, downloadName(row))
  },
}
export function downloadName({ data: { name, options } }: ExportRow) {
  const safe =
    Array.from(name.trim().replace(/[^\p{L}\p{N} _-]/gu, '_'))
      .slice(0, 48)
      .join('') || '商品详情'
  return safe + '-v' + options.revision + '.' + (options.mode === 'long' ? options.format : 'zip')
}
export function pixels(b: PageBlock, width: number) {
  return Math.round((width * b.height) / 100)
}
export function dimensions(doc: Sheet) {
  const visible = doc.blocks.filter((b) => !b.hidden)
  return {
    width: doc.width,
    height: visible.reduce((total, b) => total + pixels(b, doc.width), 0),
    count: visible.length,
  }
}
export function makeBlock(kind: Kind, values: Partial<PageBlock> = {}): PageBlock {
  return {
    kind,
    id: nextId(),
    layout: 'type',
    photo: '',
    tag: '',
    title: '',
    body: '',
    height: kind === 'hero' ? 102 : kind === 'scene' ? 86 : 62,
    fit: 'fit',
    x: 50,
    y: 50,
    zoom: 100,
    price: false,
    hidden: false,
    ...values,
  }
}
export function replacePhoto(block: PageBlock, photo: string): PageBlock {
  const layout =
    block.layout === 'type'
      ? block.kind === 'hero'
        ? 'poster'
        : block.kind === 'scene'
          ? 'stack'
          : block.kind === 'benefits'
            ? 'right'
            : 'left'
      : block.layout
  const height =
    block.layout === 'type' && block.kind === 'hero' ? Math.max(105, block.height) : block.height
  return { ...block, photo, layout, height, zoom: 100, x: 50, y: 50, fit: 'fit' }
}
export function skuOptions(job: Job) {
  const items = new Map<string, { sku: string; name: string; count: number }>()
  for (const entry of job.items)
    if (entry.status === 'succeeded' && entry.exports.length) {
      const sku = entry.sku_id
      const summary = items.get(sku) ?? {
        sku,
        name: entry.product_name || entry.original_filename,
        count: 0,
      }
      summary.count++
      items.set(sku, summary)
    }
  return [...items.values()]
}
export function blankSheet(): Sheet {
  return {
    name: '未命名详情页',
    sku: '',
    width: 1080,
    font: 'modern',
    theme: 'glacier',
    photos: [],
    price: '',
    blocks: [makeBlock('hero', { layout: 'poster' })],
  }
}
export function addPhotos(existing: Photo[], more: Photo[]) {
  const pictures = [...new Map([...more, ...existing].map((p) => [p.key, p])).values()]
  if (pictures.length > 30) throw Error('每份草稿最多 30 张图，请先移除未使用的素材')
  return pictures
}
export async function sources(files: File[]) {
  if (files.length > 30) throw Error('一次最多添加 30 张图片')
  return addPhotos([], await inGroups(files, sourceOf))
}

function filledCopy(listing: Listing | null, features: string) {
  return listing?.points.join('\n') || features.trim()
}

// Photography already containing captions is never painted over automatically.
// Unknown angles, claims and specifications stay out of the visible page.
export function fromProduct({
  sku,
  name,
  price,
  features,
  facts,
  photos,
  listing,
}: Product): Sheet {
  const pool = [...photos]
  function take(...roles: string[]) {
    const i = pool.findIndex((p) => roles.includes(p.kind))
    if (i >= 0) return pool.splice(i, 1)[0]
  }
  const hero = take('hero', 'white') ?? pool.shift()
  const detail = take('detail'),
    scene = take('scene'),
    featurePhoto = take('selling') ?? take('white')
  const natural = (v: Product['photos'][number]) =>
    Math.min(145, Math.max(45, Math.round((100 * v.height) / v.width)))
  const title = listing?.title || name
  const points = filledCopy(listing, features)
  const withType = !!title && (!hero?.caption || hero.caption === 'none') && title.length <= 24
  const description = listing?.description || ''
  const showDescription = !!description || !!scene
  const sideScene = scene && natural(scene) >= 90 && description.length <= 100
  const pictureOnly = !!hero && (!withType || !hero.caption)
  const sceneLayout = !scene ? 'type' : !description ? 'photo' : sideScene ? 'left' : 'stack'
  const validFacts = facts.trim()
  const doc = blankSheet()
  return {
    ...doc,
    name: (name || title || sku || doc.name).slice(0, 100),
    sku,
    price,
    photos: photos.map(({ key, name }) => ({ key, name })),
    blocks: [
      makeBlock('hero', {
        photo: hero?.key ?? '',
        layout: !hero ? 'type' : pictureOnly ? 'photo' : 'poster',
        tag: hero ? '' : 'PRODUCT',
        title: title.slice(0, 100),
        height: hero
          ? natural(hero)
          : Math.min(145, Math.max(45, 23 + Math.ceil(title.length / 12) * 9)),
      }),
      makeBlock('benefits', {
        title: '商品亮点',
        tag: points ? 'FEATURES' : '',
        body: points,
        layout: !featurePhoto ? 'type' : points ? 'right' : 'photo',
        photo: featurePhoto?.key ?? '',
        hidden: !points && !featurePhoto,
        height:
          !points && featurePhoto
            ? natural(featurePhoto)
            : points.length > 100
              ? 110
              : featurePhoto
                ? 67
                : Math.max(53, Math.min(126, 44 + points.split('\n').length * 3)),
      }),
      makeBlock('detail', {
        photo: detail?.key ?? '',
        layout: 'photo',
        height: detail ? natural(detail) : 88,
        hidden: !detail,
      }),
      makeBlock('scene', {
        photo: scene?.key ?? '',
        layout: sceneLayout,
        title:
          sceneLayout === 'left' ? name.slice(0, 32) : sceneLayout === 'type' ? '商品介绍' : '',
        tag: sceneLayout === 'left' ? 'SCENE' : sceneLayout === 'type' ? 'OVERVIEW' : '',
        height: scene
          ? sceneLayout === 'photo'
            ? natural(scene)
            : sideScene
              ? Math.max(67, Math.round(natural(scene) * 0.5))
              : Math.min(145, Math.round(natural(scene) / 0.56))
          : Math.min(145, Math.max(45, 33 + Math.ceil(description.length / 25) * 6)),
        hidden: !showDescription,
        body: description,
      }),
      makeBlock('specs', {
        title: '商品规格',
        tag: 'PRODUCT INFO',
        body: validFacts,
        hidden: !validFacts,
        height: Math.min(
          132,
          Math.max(
            45,
            36 + validFacts.split('\n').length * 7 + Math.floor(validFacts.length / 20) * 4,
          ),
        ),
      }),
    ],
  }
}
export async function fromInput(seed?: Seed, approved?: Approved) {
  const files = seed?.files ?? []
  if (files.length > 30) throw Error('每份草稿最多 30 张图')
  const media = await inGroups(files, async (file) => {
    const { key, width, height } = await stage(file)
    return { key, width, height, name: file.name }
  })
  const images = [...new Map(media.map((p) => [p.key, p])).values()]
  const brief = approved?.brief ?? seed?.profile
  if (!images.length && !brief) return blankSheet()
  const page = fromProduct({
    name: brief?.name ?? '',
    sku: '',
    features: brief?.features ?? '',
    facts: brief?.facts ?? '',
    listing: approved?.listing ?? null,
    price: '',
    photos: images.map((v, i) => ({
      ...v,
      kind: ['hero', 'detail', 'scene'][i] || 'custom',
      caption: brief ? 'none' : '',
    })),
  })
  if (!brief?.name && images[0])
    page.name = images[0].name.replace(/\.[^.]*$/, '').slice(0, 100) || page.name
  return page
}
export function textFor(b: PageBlock, { listing, brief }: Approved): Partial<PageBlock> {
  const values: Record<Kind, Partial<PageBlock>> = {
    hero: { title: listing.title },
    benefits: { body: listing.points.join('\n') },
    detail: { body: listing.description },
    scene: { body: listing.description },
    specs: { body: brief.facts },
  }
  return values[b.kind]
}
export function applyText(b: PageBlock, source: Approved): PageBlock {
  const patch = textFor(b, source)
  if (b.kind === 'specs' && !patch.body?.trim()) throw Error('这份文案没有已核实的规格')
  const layout = b.layout === 'photo' ? (b.kind === 'hero' ? 'poster' : 'stack') : b.layout
  return { ...b, ...patch, layout }
}
export function revise(doc: Sheet, id: string, changes: Partial<PageBlock>): Sheet {
  return { ...doc, blocks: doc.blocks.map((v) => (v.id === id ? { ...v, ...changes } : v)) }
}
export function duplicate(doc: Sheet, id: string) {
  if (doc.blocks.length >= 12) throw Error('每页最多 12 个模块')
  const index = doc.blocks.findIndex((b) => b.id === id)
  const copy = { ...doc.blocks[index], id: nextId() }
  return { page: { ...doc, blocks: doc.blocks.toSpliced(index + 1, 0, copy) }, id: copy.id }
}
export type Step = { page: Sheet; focus: string }
export type Timeline = { past: Step[]; now: Step; future: Step[]; field?: string; at?: number }
export function timeline(page: Sheet): Timeline {
  return {
    past: [],
    now: { page, focus: (page.blocks.find((b) => !b.hidden) ?? page.blocks[0]).id },
    future: [],
  }
}
export function edit(
  state: Timeline,
  page: Sheet,
  focus = state.now.focus,
  field?: string,
  at = Date.now(),
): Timeline {
  const combine =
    field && state.field === field && focus === state.now.focus && at - (state.at ?? 0) < 900
  const past = combine ? state.past : [...state.past.slice(-49), state.now]
  return { past, now: { page, focus }, future: [], field, at }
}
export function step(state: Timeline, forward = false): Timeline {
  const { past, now, future } = state
  if (forward)
    return future.length ? { past: [...past, now], now: future[0], future: future.slice(1) } : state
  return past.length
    ? { past: past.slice(0, -1), now: past[past.length - 1], future: [now, ...future] }
    : state
}

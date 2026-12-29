import { z } from 'zod'
import { call, getBlob } from '../api'
import { nextId } from '../desk'
import {
  poseSchema,
  productSchema,
  sceneSchema,
  type Format,
  type Pose,
  type Product,
  type Scene,
} from './model'

const root = '/studio-batch/loft'
const rawRoot = '/api/v1' + root
const text = z.string(),
  flag = z.boolean(),
  finite = z.number().refine(Number.isFinite, '数字无效'),
  count = finite.int().nonnegative(),
  id = text.regex(/^[a-f0-9]{32}$/),
  sha = text.regex(/^[a-f0-9]{64}$/),
  map = <T extends z.ZodType>(value: T) => z.record(text, value)

export const FORMATS: Format[] = ['sq', 'pt']
export const FORMAT_LABEL: Record<Format, string> = { sq: '方图 1:1', pt: '竖版 3:4' }
export const FORMAT_SIZE: Record<Format, { width: number; height: number }> = {
  sq: { width: 1080, height: 1080 },
  pt: { width: 1080, height: 1440 },
}
export const slotId = (product: string, format: Format) => product + '-' + format
export function parseSlot(slot: string): { productId: string; format: Format } | null {
  const match = /^([a-f0-9]{32})-(sq|pt)$/.exec(slot)
  return match ? { productId: match[1], format: match[2] as Format } : null
}

const shadowValue = finite.min(0).max(1)
const shadowsSchema = map(shadowValue).refine(
  (value) => Object.keys(value).length <= 40,
  '单张阴影最多 40 项',
)
const designObject = z.object({
  name: text.min(1).max(120),
  scene: sceneSchema,
  products: productSchema.array().min(1).max(20),
  overrides: map(poseSchema),
  samples: text.array().min(1).max(3),
  expanded: flag,
  libraryId: id.nullable(),
  libraryRevision: count,
  // Absent/empty maps are equivalent; parsed designs normalize to {}.
  shadows: shadowsSchema.default({}),
})
export type Design = Omit<z.infer<typeof designObject>, 'shadows'> & {
  shadows?: Record<string, number>
}
export const designSchema = designObject as unknown as z.ZodType<Design>
// Drafts may temporarily hold a studio before the first product is added.
const draftDesignObject = designObject.extend({
  products: productSchema.array().max(20),
  samples: text.array().max(3),
})
export type DraftDesign = Omit<z.infer<typeof draftDesignObject>, 'shadows'> & {
  shadows?: Record<string, number>
}
export const draftDesignSchema = draftDesignObject as unknown as z.ZodType<DraftDesign>

export const summarySchema = z.object({
  id,
  revision: count,
  updated: text,
  name: text,
})
export type LoftSummary = z.infer<typeof summarySchema>

export const packSchema = z.object({
  id,
  version: count,
  time: text,
  mode: text,
  changed: text.array(),
  removed: text.array(),
  files: map(sha),
  signatures: map(sha),
  names: map(text),
})
export type LoftPack = z.infer<typeof packSchema>

export const stateSchema = z.object({
  id,
  revision: count,
  updated: text,
  design: designSchema,
  signatures: map(sha),
  approved: map(sha),
  changed: text.array(),
  last: packSchema.nullable(),
})
export type LoftState = z.infer<typeof stateSchema>

export const kitSchema = z.object({
  id,
  revision: count,
  updated: text,
  name: text,
  scene: sceneSchema,
})
export type LoftKit = z.infer<typeof kitSchema>

export type IntentSuggestion = {
  light: 'left' | 'right' | 'center' | null
  align: 'left' | 'right' | 'center' | null
  head: boolean
  format: 'sq' | 'pt' | null
  shape: 'tall' | 'jar' | 'box' | null
}
const tolerantSuggestion = z
  .object({
    light: z.enum(['left', 'right', 'center']).nullish(),
    align: z.enum(['left', 'right', 'center']).nullish(),
    head: flag.nullish(),
    format: z.enum(['sq', 'pt']).nullish(),
    shape: z.enum(['tall', 'jar', 'box']).nullish(),
  })
  .transform((v) => ({
    light: v.light ?? null,
    align: v.align ?? null,
    head: v.head ?? false,
    format: v.format ?? null,
    shape: v.shape ?? null,
  }))

export const intentQuoteSchema = z.object({
  available: flag,
  estimate: finite.nonnegative(),
  model: text,
  digest: sha,
  local: tolerantSuggestion,
  reason: text.default(''),
})
export type IntentQuote = z.infer<typeof intentQuoteSchema>

export const intentResultSchema = z.object({
  id: id,
  status: z.enum(['queued', 'running', 'interrupted', 'succeeded', 'failed']),
  digest: sha.optional(),
  text: text.optional(),
  model: text.optional(),
  suggestion: tolerantSuggestion.nullable().default(null),
  error: text.default(''),
  cost: finite.nullable().default(null),
})
export type IntentResult = z.infer<typeof intentResultSchema>

function items<T extends z.ZodType>(schema: T) {
  return z.union([schema.array(), z.object({ items: schema.array() })]).transform((v) =>
    Array.isArray(v) ? v : v.items,
  )
}

export function activeProducts(design: Design): Product[] {
  if (design.expanded) return design.products
  const chosen = design.samples.filter((uid) => design.products.some((p) => p.id === uid))
  return design.products.filter((p) => chosen.includes(p.id))
}

export type SlotView = {
  slot: string
  product: Product
  format: Format
  override?: Pose
}

export function activeSlots(design: Design): SlotView[] {
  return activeProducts(design).flatMap((product) =>
    FORMATS.map((format) => {
      const slot = slotId(product.id, format)
      return {
        slot,
        product,
        format,
        ...(design.overrides[slot] ? { override: design.overrides[slot] } : {}),
      }
    }),
  )
}

export function allSlots(design: Design): string[] {
  return design.products.flatMap((product) => FORMATS.map((format) => slotId(product.id, format)))
}

export function slotLabel(slot: string, design?: Design) {
  const parsed = parseSlot(slot)
  if (!parsed) return slot
  const product = design?.products.find((p) => p.id === parsed.productId)
  return (product?.name || product?.sku || '商品') + ' · ' + FORMAT_LABEL[parsed.format]
}

export function kitDiff(oldScene: Scene, nextScene: Scene) {
  const fields: string[] = []
  if (oldScene.background !== nextScene.background) fields.push('背景照片')
  if (oldScene.overlay !== nextScene.overlay) fields.push('前景素材')
  if (JSON.stringify(oldScene.overlayBox) !== JSON.stringify(nextScene.overlayBox))
    fields.push('前景位置和大小')
  if (JSON.stringify(oldScene.strokes) !== JSON.stringify(nextScene.strokes)) fields.push('前景画笔')
  if (oldScene.light !== nextScene.light) fields.push('光向')
  if (oldScene.shade !== nextScene.shade) fields.push('阴影强度')
  if (oldScene.soft !== nextScene.soft) fields.push('阴影柔度')
  if (oldScene.length !== nextScene.length) fields.push('阴影长度')
  if (JSON.stringify(oldScene.frames) !== JSON.stringify(nextScene.frames)) fields.push('台面、留白与分组姿势')
  return fields
}

export async function fetchPackZip(project: string, pack: string) {
  return getBlob(rawRoot + '/projects/' + id.parse(project) + '/packs/' + id.parse(pack))
}

export function packFileName(designName: string, pack: LoftPack) {
  const clean =
    (designName || '摄影棚')
      .replace(/[\\/:*?"<>|]+/g, '')
      .replace(/[\s·]+/g, '-')
      .replace(/-+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 40) || '摄影棚'
  const kind = pack.mode === 'full' ? '完整包' : '补发'
  return '映造-' + clean + '-V' + pack.version + '-' + kind + '.zip'
}

export const sourceUrl = (hash: string) => '/api/v1/studio-batch/sources/' + sha.parse(hash)

export const loftApi = {
  projects: () => call(items(summarySchema), root + '/projects'),
  project: (uid: string) => call(stateSchema, root + '/projects/' + id.parse(uid)),
  version: (uid: string, revision: number) =>
    call(stateSchema, root + '/projects/' + id.parse(uid) + '/versions/' + count.parse(revision)),
  save: (uid: string, revision: number, design: Design) => {
    const parsed = designSchema.parse(design)
    let wire: Design = parsed
    if (design.shadows === undefined) {
      const copy = { ...parsed }
      delete copy.shadows
      wire = copy
    }
    return call(stateSchema, root + '/projects/' + id.parse(uid), 'PUT', {
      revision: count.parse(revision),
      design: wire,
    })
  },
  review: (
    uid: string,
    revision: number,
    proofs: Record<string, string>,
    revoke: string[] = [],
  ) =>
    call(stateSchema, root + '/projects/' + id.parse(uid) + '/review', 'POST', {
      revision: count.parse(revision),
      confirmed: true,
      proofs: map(sha).parse(proofs),
      revoke: text.array().parse(revoke),
    }),
  pack: (uid: string, revision: number, mode: 'full' | 'delta', requestId = nextId()) =>
    call(stateSchema, root + '/projects/' + id.parse(uid) + '/packs', 'POST', {
      revision: count.parse(revision),
      mode: z.enum(['full', 'delta']).parse(mode),
      request_id: id.parse(requestId),
      confirmed: true,
    }),
  packs: (uid: string) => call(items(packSchema), root + '/projects/' + id.parse(uid) + '/packs'),
  zip: fetchPackZip,
  sets: () => call(items(kitSchema), root + '/sets'),
  set: (uid: string, revision: number, name: string, scene: Scene) =>
    call(kitSchema, root + '/sets/' + id.parse(uid), 'PUT', {
      revision: count.parse(revision),
      name: text.min(1).max(120).parse(name),
      scene: sceneSchema.parse(scene),
    }),
  setVersion: (uid: string, revision: number) =>
    call(kitSchema, root + '/sets/' + id.parse(uid) + '/versions/' + count.parse(revision)),
  intentQuote: (value: string) =>
    call(intentQuoteSchema, root + '/intent/quote', 'POST', {
      text: text.min(1).max(400).parse(value),
    }),
  intentSubmit: (value: string, quote: IntentQuote, requestId = nextId()) =>
    call(intentResultSchema, root + '/intent', 'POST', {
      text: text.min(1).max(400).parse(value),
      model: text.parse(quote.model),
      estimate: finite.positive().parse(quote.estimate),
      digest: sha.parse(quote.digest),
      request_id: id.parse(requestId),
      confirmed: true,
    }),
  intentResult: (uid: string) => call(intentResultSchema, root + '/intent/' + id.parse(uid)),
}

export type { Format, Pose, Product, Scene }
export { poseSchema, productSchema, sceneSchema }
export const newUid = nextId

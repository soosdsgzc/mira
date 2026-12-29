import { z } from 'zod'
import { call } from './api'
import { deliveryApi, fileSchema, specSchema } from './delivery'

const id = z.string().regex(/^[0-9a-f]{32}$/)
const text = z.string()
const num = z.number().int().nonnegative()
export const ref = z.object({
  selection_id: id,
  candidate_id: id,
  revision: num.positive(),
  sha256: text.regex(/^[0-9a-f]{64}$/),
})
export const shot = z.object({
  ref,
  unit: id,
  name: text,
  sku: text,
  price: text,
  source: z.enum(['campaign', 'template_draft', 'batch_job']),
  source_id: text,
  batch: text,
  updated: text,
  width: num.positive(),
  height: num.positive(),
  shot: text,
  language: text,
  color: text,
  note: text,
  editable: z.boolean(),
})
const delivery = z.object({
  id,
  updated: text,
  name: text,
  number: num.positive(),
  count: num.positive(),
  format: z.enum(['png', 'jpg', 'webp']),
  targets: specSchema.array().min(1).max(6),
  skus: text.array(),
  prices: text.array(),
  files: fileSchema.array().min(1),
  launch: z
    .object({ plan: id, mode: z.enum(['full', 'delta']), cover: id.nullable(), index: num })
    .nullish(),
})
const product = z
  .object({
    id,
    name: text,
    names: text.array(),
    skus: text.array(),
    prices: text.array(),
    updated: text,
    batches: num,
    approved: num,
    delivered: num,
    aliases: num.positive(),
    similar: num,
    cover: shot.nullable(),
    pinned: z.boolean().optional(),
    has_profile: z.boolean().optional(),
    reference: z
      .string()
      .regex(/^[0-9a-f]{64}$/)
      .nullish(),
    latest: delivery.nullable(),
  })
  .refine(
    (p) =>
      Boolean(p.approved) === !!p.cover &&
      Boolean(p.delivered) === !!p.latest &&
      !!(p.cover || p.latest || p.has_profile),
  )
const counts = z.object({
  all: num,
  approved: num,
  delivered: num,
  prices: num,
  names: num,
  grouped: num,
  archived: num,
  drafts: num.optional(),
})
const page = z.object({
  items: product.array(),
  total: num,
  revision: num,
  focus: id.nullable(),
  focus_index: num.optional(),
  offset: num,
  counts,
})
const detail = z.object({
  item: product,
  revision: num,
  shots: shot.array(),
  deliveries: delivery.array(),
  matches: product.array(),
  members: product.array(),
})
const group = z.object({ id, revision: num.positive() })
const line = z
  .object({ ref, item: shot, valid: z.boolean() })
  .refine((row) => same(row.ref, row.item.ref))
const cart = z
  .object({ revision: num, limit: num.positive(), lines: line.array() })
  .refine((c) => c.lines.length <= c.limit)
export const actionRequest = z.object({
  request_id: id,
  action: z.enum(['campaign', 'delivery']),
  revision: num.positive(),
})
export const receipt = z
  .object({
    id,
    action: actionRequest.shape.action,
    count: num.positive(),
    name: text,
    campaign_id: id.nullable(),
  })
  .refine((r) => (r.action === 'campaign') === !!r.campaign_id)

export type Reference = z.infer<typeof ref>
export type Shot = z.infer<typeof shot>
export type Product = z.infer<typeof product>
export type HistoryItem = z.infer<typeof delivery>
export type Detail = z.infer<typeof detail>
export type Page = z.infer<typeof page>
export type Cart = z.infer<typeof cart>
export type Action = z.infer<typeof actionRequest>
export type Receipt = z.infer<typeof receipt>
export type Filter = keyof Page['counts']
export type Focus =
  string | { selection_id: string; candidate_id: string } | { delivery_id: string; product: number }
export type Search = {
  query: string
  filter: Filter
  sort: 'recent' | 'name' | 'count'
  offset: number
  focus?: Focus
}
export type Position = { shots: number; deliveries: number; matches: number }
export const PAGE_SIZE = 24
export const DETAIL_SIZE = 36
export const homeSearch: Search = { query: '', filter: 'all', sort: 'recent', offset: 0 }
export const initialPosition: Position = { shots: 0, deliveries: 0, matches: 0 }
const base = '/studio-batch/catalog'
export const catalogApi = {
  search: (body: Search) =>
    call(page, base + '/search', 'POST', { ...body, limit: PAGE_SIZE, include_profiles: true }),
  product: (uid: string, pos: Position = initialPosition) =>
    call(
      detail,
      base +
        '/products/' +
        id.parse(uid) +
        '?include_profiles=true&shots=' +
        num.parse(pos.shots) +
        '&deliveries=' +
        num.parse(pos.deliveries) +
        '&matches=' +
        num.parse(pos.matches),
    ),
  cart: () => call(cart, base + '/cart'),
  save: (revision: number, items: Reference[]) =>
    call(cart, base + '/cart', 'PUT', { revision, items }),
  group: (request_id: string, revision: number, id: string, other?: string) =>
    call(group, base + '/groups', 'POST', { request_id, revision, id, other, confirmed: true }),
  start: (req: Action) => call(receipt, base + '/actions', 'POST', actionRequest.parse(req)),
  receipt: (requestId: string) => call(receipt, base + '/actions/' + id.parse(requestId)),
}
export const identity = (r: Reference) => r.selection_id + '/' + r.candidate_id
export function same(a: Reference, b: Reference) {
  return identity(a) === identity(b) && a.revision === b.revision && a.sha256 === b.sha256
}
export function photo(s: Pick<Shot, 'ref'>, full = false) {
  const { selection_id, revision, candidate_id, sha256 } = ref.parse(s.ref)
  return [
    '/api/v1' + base,
    'images',
    selection_id,
    revision,
    candidate_id,
    sha256,
    full ? 'file' : 'thumbnail',
  ].join('/')
}
export const archived = (h: HistoryItem) => deliveryApi.picture(h.id, h.number)
export function price(value: string) {
  const clean = value.trim()
  return /^\d+(?:\.\d+)?$/.test(clean) ? '¥' + clean : clean
}
export function prices(values: string[]) {
  return values.length ? values.map(price).join(' / ') : '未标价'
}
export const title = (shot: Shot) => shot.name || shot.sku || '未命名商品'
export const sourceNames = {
  campaign: '批量改图',
  template_draft: '店铺样板',
  batch_job: '批量任务',
}
export function stamp(s: string, year = false) {
  const time = new Date(s)
  if (!Number.isFinite(time.getTime())) return '时间未知'
  const pair = (n: number) => String(n).padStart(2, '0')
  return (
    (year ? time.getFullYear() + '.' : '') +
    pair(time.getMonth() + 1) +
    '.' +
    pair(time.getDate()) +
    ' ' +
    pair(time.getHours()) +
    ':' +
    pair(time.getMinutes())
  )
}
export function changePick(previous: Reference[], shots: Shot[], include: boolean) {
  const items = new Map(previous.map((r) => [identity(r), r]))
  for (const { ref: r } of shots) {
    if (include) items.set(identity(r), r)
    else items.delete(identity(r))
  }
  return Array.from(items.values())
}

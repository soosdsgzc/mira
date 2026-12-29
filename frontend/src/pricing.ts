import { z } from 'zod'
import { call } from './api'
import { receipt, ref, same, shot, identity, type Reference } from './catalog'
import { priceCheck } from './priceCheck'
import { priceCsv } from './campaignDraft'

const num = z.number().int().nonnegative()
const text = z.string()
const digest = text.regex(/^[a-f0-9]{64}$/)
const counts = z.object({
  all: num,
  change: num,
  manual: num,
  matched: num,
  unset: num,
  archived: num,
})
const row = z
  .object({
    sku: text,
    name: text,
    shot: shot.nullable(),
    check: priceCheck,
    editable_target: z.boolean(),
  })
  .refine((r) =>
    r.shot
      ? r.check.state !== 'archived' && r.shot.sku === r.sku && r.check.current === r.shot.price
      : r.check.state === 'archived',
  )
const pricePage = z
  .object({
    revision: num,
    updated: text,
    targets: num,
    total: num,
    counts,
    items: row.array(),
  })
  .refine(
    (p) =>
      p.total <= p.counts.all &&
      p.items.length <= p.total &&
      p.counts.all ===
        p.counts.change + p.counts.manual + p.counts.matched + p.counts.unset + p.counts.archived,
  )
const impact = z.object({
  sku: text.min(1),
  name: text,
  before: text,
  after: text,
  approved: num,
  changes: num,
  manual: num,
})
const preview = z
  .object({ revision: num, proof: digest, changed: num, items: impact.array().min(1).max(360) })
  .refine((p) => p.items.filter((i) => i.before !== i.after).length === p.changed)
const saved = z.object({ revision: num.positive(), changed: num.positive() })
const line = z
  .object({ ref, item: shot, check: priceCheck, valid: z.boolean() })
  .refine(
    (l) =>
      same(l.item.ref, l.ref) && l.item.price === l.check.current && l.check.state === 'change',
  )
const picks = z
  .object({
    revision: num,
    price_revision: num,
    proof: digest,
    limit: num.positive(),
    lines: line.array(),
    latest: z
      .object({
        id: text.regex(/^[a-f0-9]{32}$/),
        name: text,
        updated: text,
        proof: digest,
        status: z.enum(['queued', 'running', 'succeeded', 'interrupted', 'failed']),
      })
      .nullish(),
  })
  .refine(
    (p) =>
      p.lines.length <= p.limit &&
      new Set(p.lines.map((i) => identity(i.ref))).size === p.lines.length,
  )
export const copySchema = z.object({
  request_id: text.regex(/^[a-f0-9]{32}$/),
  proof: digest,
  confirmed: z.literal(true),
})
export type PriceRow = z.infer<typeof row>
export type PricePage = z.infer<typeof pricePage>
export type PriceFilter = keyof PricePage['counts']
export type PriceSearch = { query: string; filter: PriceFilter; offset: number }
export type PricePicks = z.infer<typeof picks>
export type PricePreview = z.infer<typeof preview>
export type PriceDraft = { revision: number } & (
  { entry: { sku: string; price: string | null } } | { sheet: string }
)
export type PriceSave = PriceDraft & { proof: string; request_id: string; confirmed: true }
export type PriceWrite = { revision: number; price_revision: number; items: Reference[] }
export type PriceCopy = z.infer<typeof copySchema>
export const PRICING_PAGE = 40
export const emptySearch: PriceSearch = { query: '', filter: 'all', offset: 0 }
const base = '/studio-batch/catalog/pricing'
export const pricingApi = {
  query: (params: PriceSearch) =>
    call(pricePage, base + '/search', 'POST', { ...params, limit: PRICING_PAGE }),
  preview: (params: PriceDraft) => call(preview, base + '/preview', 'POST', params),
  save: (params: PriceSave) => call(saved, base + '/targets', 'PUT', params),
  picks: () => call(picks, base + '/picks'),
  select: (params: PriceWrite) => call(picks, base + '/picks', 'PUT', params),
  copy: (params: PriceCopy) => call(receipt, base + '/copies', 'POST', copySchema.parse(params)),
}
export const rowKey = (row: PriceRow) => (row.shot ? identity(row.shot.ref) : 'sku:' + row.sku)
export const rowTitle = (row: PriceRow) => row.name || row.sku || '未命名商品'
export function worksheet(rows: PriceRow[]) {
  const available = rows.filter((r) => r.editable_target)
  const entries = new Map(available.map((r) => [r.sku, r.check.target]))
  return {
    count: entries.size,
    csv: () => priceCsv(Array.from(entries, ([sku, price]) => ({ sku, fields: { price } }))),
  }
}

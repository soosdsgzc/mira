import { z } from 'zod'
import { call } from '../api'
import { ref, shot } from '../catalog'
import { settingsSchema, fileSchema } from '../delivery'
import { kinds, sheet } from '../detail'
import { listing } from '../story'
import { media, nextId } from '../desk'

const text = z.string(),
  yes = z.boolean(),
  n = z.number().int().nonnegative()
export const id = text.regex(/^[a-f0-9]{32}$/)
const sha = text.regex(/^[a-f0-9]{64}$/)
const key = text.regex(/^[a-z][a-z0-9_-]{0,31}$/)
const kind = z.enum(['hero', 'white', 'scene', 'detail', 'selling', 'spec', 'custom'])
const role = z.enum(['title', 'selling', 'price'])
const backdrop = z.enum(['pearl', 'ice', 'white', 'stone', 'rouge', 'original'])
const state = z.enum(['ready', 'missing', 'review'])
const meta = z.object({ id, revision: n })
const record = meta.extend({ updated: text })
const asset = z.object({ key: sha, name: text })
const card = meta.extend({
  card: z.object({
    sku: text,
    name: text,
    selling: text,
    facts: text,
    photos: asset.array().max(6),
  }),
})
const slot = z.object({ key, label: text, kind, scene: text })
export const plan = meta.extend({
  scheme: z.object({
    name: text,
    language: text,
    slots: slot.array().min(1).max(12),
    copy_required: yes,
    sections: z.enum(kinds).array(),
    mode: z.enum(['sections', 'long', 'both']),
    sizes: settingsSchema,
    style: text,
  }),
})
export const picture = z
  .object({
    ref: ref.nullable(),
    media: sha.nullable(),
    mark: z.object({ role, text }).nullable(),
    edits: z.partialRecord(role, text),
  })
  .refine((p) => !!p.ref !== !!p.media)
export const edition = z.object({
  title: text,
  selling: text,
  price: text,
  images: z.record(key, picture),
  listing: listing.nullable(),
  page: sheet.nullable(),
})
const cell = z.object({ key: text, picture: picture.nullable(), label: text, state, issue: text })
const pin = z.object({ unit: id, stamp: sha })
const row = pin.extend({
  sku: text,
  name: text,
  target: text,
  price: text,
  saved: yes,
  revision: n,
  approved: n,
  cover: picture.nullable(),
  source_photo: sha.nullish(),
  cells: cell.array(),
  state,
  notices: text.array(),
  previous: id.nullable(),
  updated: text,
})
const board = z.object({
  plan,
  rows: row.array(),
  selected: row.array().max(30),
  total: n,
  offset: n,
  focus: id.nullable(),
  counts: z.object({ all: n, ready: n, missing: n, review: n }),
})
const attachment = record.extend({ sku: text, name: text, run: id.nullable() })
const product = z.object({
  plan,
  row,
  profile: card,
  edition,
  choices: z.object({ shot, available: yes, layers: z.partialRecord(role, text) }).array(),
  pages: attachment.array(),
  copies: attachment.array(),
  versions: attachment.array(),
  baseline: ref.array(),
  pending: attachment.array(),
})
const snapshot = z.object({
  listing: listing.nullable(),
  page: sheet.nullable(),
  edition: edition.nullable(),
})
export const preview = z.object({
  jpeg: text,
  width: n,
  height: n,
  layers: z.partialRecord(role, text),
  issues: text.array(),
})
const change = z.object({
  id: sha,
  unit: id,
  sku: text,
  label: text,
  section: z.enum(['art', 'page', 'copy', 'manual']),
  key: text,
  before: text,
  after: text,
  selected: yes,
  issue: text,
})
const diff = z.object({
  proof: sha,
  lines: change.array(),
  proposals: z
    .object({ unit: id, sku: text, before: text, after: text, original: edition, edition })
    .array(),
})
const mode = z.enum(['full', 'delta'])
const item = z.object({
  unit: id,
  sku: text,
  key: text,
  title: text,
  path: text,
  sha256: sha,
  size: n,
  kind: z.enum(['photo', 'page', 'copy']),
  width: n,
  height: n,
  order: n,
  flags: text.array(),
  change: z.enum(['same', 'add', 'replace', 'move', 'remove']),
  previous_path: text,
  previous_hash: text,
})
const brief = z.object({
  id,
  plan: id,
  name: text,
  updated: text,
  status: z.enum([
    'checking',
    'ready',
    'packing',
    'succeeded',
    'failed',
    'cancelled',
    'interrupted',
  ]),
  error: text,
  mode: mode.nullable(),
  total: n,
  done: n,
  changed: n,
  included: n,
  products: n,
  warning_count: n,
  file: fileSchema.nullable(),
})
const job = brief.extend({ proof: text, units: id.array(), items: item.array(), stale: yes })
const sample = z.object({ image: preview.nullable(), text })
const suggestion = z.object({ kinds: kind.array(), background: backdrop })
const intentQuote = z.object({
  available: yes,
  estimate: z.number().nonnegative(),
  model: text,
  digest: sha,
  local: suggestion,
  reason: text,
})
const result = z.object({
  id,
  status: z.enum(['queued', 'running', 'interrupted', 'succeeded', 'failed']),
  digest: sha,
  text,
  model: text,
  suggestion: suggestion.nullable(),
  error: text,
  cost: z.number().nullable(),
})
const outline = z.object({
  units: z.record(id, key.array()),
  background: backdrop,
  limit: n.nullable(),
  per_unit: z.boolean(),
  origin: text,
  protected: key.array(),
  suggested: key.array(),
})
const line = z.object({
  id,
  unit: id,
  sku: text,
  name: text,
  slot: key,
  label: text,
  kind,
  scene: text,
  status: z.enum([
    'planned',
    'blocked',
    'queued',
    'running',
    'review',
    'accepted',
    'failed',
    'rejected',
    'cancelled',
  ]),
  source: sha.nullable(),
  reuse: picture.nullable(),
  job: id.nullable(),
  candidate: sha.nullable(),
  error: text,
  cost: z.number(),
  trial: yes,
})
const method = z.enum(['local', 'ai'])
const summary = record.extend({
  plan: id,
  name: text,
  method,
  mode: text,
  total: n,
  waiting: n,
  running: n,
  passed: n,
  failed: n,
  cancelled: yes,
})
const work = summary.extend({
  text,
  note: text,
  background: backdrop,
  lines: line.array(),
  stale: yes,
})
const quote = z.object({
  digest: sha,
  mode: text,
  estimate: z.number().nonnegative(),
  model: text,
  count: n,
  trial: yes,
  prompts: text.array(),
})
export type Plan = z.infer<typeof plan>
export type Scheme = Plan['scheme']
export type Slot = z.infer<typeof slot>
export type PhotoKind = Slot['kind']
export type Role = z.infer<typeof role>
export type Art = z.infer<typeof picture>
export type Card = z.infer<typeof card>['card']
export type Edition = z.infer<typeof edition>
export type Row = z.infer<typeof row>
export type Board = z.infer<typeof board>
export type Product = z.infer<typeof product>
export type Attachment = z.infer<typeof attachment>
export type Diff = z.infer<typeof diff>
export type Package = z.infer<typeof job>
export type Brief = z.infer<typeof brief>
export type Mode = z.infer<typeof mode>
export type Background = z.infer<typeof backdrop>
export type Result = z.infer<typeof result>
export type IntentQuote = z.infer<typeof intentQuote>
export type Line = z.infer<typeof line>
export type Work = z.infer<typeof work>
export type Summary = z.infer<typeof summary>
export type Quote = z.infer<typeof quote>
export type Scope = { plan: string; picks: z.infer<typeof pin>[] }
export type Search = {
  query: string
  filter: keyof Board['counts']
  gap: string
  offset: number
  focus?: string
}
export type Change = Scope & { field: Role; value: string; exclude: string[] }
export type Draft = Scope & {
  request_id: string
  text: string
  slots: string[]
  background?: Background
  intent_id?: string
  method: Work['method']
}
export type Selection = { revision: number; ids: string[]; trial: boolean; note: string }
export type Part = 'version' | 'page' | 'copy'

const path = '/studio-batch/launch'
const plans = path + '/schemes'
const packs = path + '/packages'
const runs = path + '/runs'
const parse = path + '/intent'
const productPath = (plan: string, unit: string) =>
  plans + '/' + id.parse(plan) + '/products/' + id.parse(unit)
const command = (request_id = nextId()) => ({ request_id, confirmed: true })
export const api = {
  plans: () => call(plan.array(), plans),
  savePlan: (p: Plan) =>
    call(plan, plans + '/' + id.parse(p.id), 'PUT', {
      revision: p.revision,
      scheme: p.scheme,
      confirmed: true,
    }),
  saveCard: (cardValue: Card, revision: number) =>
    call(card, path + '/cards', 'POST', { card: cardValue, revision, confirmed: true }),
  board: (plan: string, q: Search, selected: string[] = []) =>
    call(board, path + '/board', 'POST', { plan, ...q, selected, limit: 30 }),
  read: (plan: string, unit: string) => call(product, productPath(plan, unit)),
  save: (p: Product, edition: Edition) =>
    call(product, productPath(p.plan.id, p.row.unit), 'PUT', {
      stamp: p.row.stamp,
      edition,
      ...command(),
    }),
  part: (p: Product, part: Part, a: Attachment) =>
    call(
      snapshot,
      productPath(p.plan.id, p.row.unit) + '/' + part + '/' + a.id + '?revision=' + a.revision,
    ),
  preview: (plan: string, unit: string, art: Art) =>
    call(preview, path + '/art', 'POST', { unit, plan, art }),
  reference: (p: Product, art: Art) =>
    call(media, path + '/reference', 'POST', {
      plan: p.plan.id,
      unit: p.row.unit,
      stamp: p.row.stamp,
      art,
      ...command(),
    }),
  diff: (body: Change) => call(diff, path + '/revisions/preview', 'POST', body),
  apply: (body: Change, proof: string, request: string) =>
    call(z.object({ units: id.array() }), path + '/revisions/apply', 'POST', {
      ...body,
      ...command(request),
      proof,
    }),
  history: (plan: string) => call(brief.array(), packs + '?plan=' + id.parse(plan)),
  prepare: (scope: Scope, request_id: string) =>
    call(brief, packs, 'POST', { ...scope, request_id }),
  pack: (uid: string) => call(job, packs + '/' + id.parse(uid)),
  sample: (uid: string, index: number) =>
    call(sample, packs + '/' + id.parse(uid) + '/sample?index=' + index),
  confirm: (v: Package, mode: Mode, accept: boolean) =>
    call(brief, packs + '/' + v.id + '/confirm', 'POST', {
      confirmed: true,
      proof: v.proof,
      mode,
      accept_warnings: accept,
    }),
  stopPack: (uid: string) => call(brief, packs + '/' + id.parse(uid) + '/cancel', 'POST'),
  intentQuote: (text: string) => call(intentQuote, parse + '/quote', 'POST', { text }),
  parse: (text: string, q: IntentQuote, request: string) =>
    call(result, parse, 'POST', {
      text,
      digest: q.digest,
      model: q.model,
      estimate: q.estimate,
      ...command(request),
    }),
  intent: (uid: string) => call(result, parse + '/' + id.parse(uid)),
  runs: (plan: string) => call(summary.array(), runs + '?plan=' + id.parse(plan)),
  outline: (d: Omit<Draft, 'request_id'>) => call(outline, runs + '/outline', 'POST', d),
  order: (d: Draft) => call(work, runs, 'POST', d),
  run: (uid: string) => call(work, runs + '/' + id.parse(uid)),
  sync: (uid: string) => call(work, runs + '/' + id.parse(uid) + '/sync', 'POST'),
  offer: (uid: string, body: Selection) =>
    call(quote, runs + '/' + id.parse(uid) + '/estimate', 'POST', body),
  start: (uid: string, body: Selection, q: Quote, request: string, allow_cloud: boolean) =>
    call(work, runs + '/' + id.parse(uid) + '/start', 'POST', {
      ...command(request),
      ...body,
      digest: q.digest,
      allow_cloud,
    }),
  decide: (v: Work, line: string, accept: boolean) =>
    call(work, runs + '/' + v.id + '/decide', 'POST', {
      revision: v.revision,
      line,
      accept,
      ...command(),
    }),
  stop: (v: Work) =>
    call(work, runs + '/' + v.id + '/cancel', 'POST', { revision: v.revision, ...command() }),
}

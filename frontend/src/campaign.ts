import { z } from 'zod'
import { call, list } from './api'

const str = z.string()
const id = str.regex(/^[a-f0-9]{32}$/)
const sha = str.regex(/^[a-f0-9]{64}$/)
const num = z.number()
const flag = z.boolean()
const hex = str.regex(/^#[a-f0-9]{6}$/i)
const unit = num.min(0).max(1)
const rect = z.object({ x: unit, y: unit, w: unit.positive(), h: unit.positive() })
const language = z.enum(['en', 'ja', 'ko', 'fr', 'de', 'es', 'zh'])
export type Locale = z.infer<typeof language>
export const languages: Record<Locale, string> = {
  en: '英语',
  ja: '日语',
  ko: '韩语',
  fr: '法语',
  de: '德语',
  es: '西班牙语',
  zh: '简体中文',
}
export const locales = language.options
const stamp = z.object({
  caption: str,
  date: str,
  style: z.enum(['ticket', 'seal', 'flag', 'pill']),
  color: hex,
  ink: hex,
  x: unit,
  y: unit,
  size: unit,
})
const patch = z.object({
  box: rect,
  text: str,
  ink: hex,
  paper: hex,
  bold: flag,
  scale: unit,
  fill: z.enum(['blend', 'solid', 'keep']),
  align: z.enum(['left', 'center', 'right']),
  role: z.enum(['title', 'price', 'selling', 'custom']),
})
const swatch = z.object({ color: hex, name: str })
const line = z.object({ text: str, box: rect, confidence: unit })
const frame = z.object({
  id,
  sku: str,
  name: str,
  label: str,
  channel: str,
  width: num.positive(),
  height: num.positive(),
  sha256: sha,
  fields: z.record(str, str),
  editable: flag,
  texts: str.array(),
  stamp: stamp.nullable(),
  patches: patch.array(),
  locale: language.nullable(),
  color: swatch.nullable(),
})
const head = z.object({
  id,
  updated: str,
  name: str,
  count: num,
  revision: num,
  cover: id,
  cover_sha256: sha,
})
const edition = z.object({ id, revision: num, title: str, updated: str, count: num })
const campaign = head.extend({
  selection_id: id,
  frames: frame.array().nonempty(),
  history: edition.array().nonempty(),
})
const status = z.enum(['queued', 'running', 'succeeded', 'interrupted', 'failed'])
const job = z.object({
  id,
  updated: str,
  campaign_id: id,
  status,
  title: str,
  error: str,
  done: num,
  total: num,
  revision: num.nullable(),
})
const comparison = z.object({
  image: str,
  target: id,
  width: num,
  height: num,
  total: num,
  match_pixels: num.nullable(),
  impact: z.object({ id, name: str, changes: str.array() }).array(),
  skipped: str.array(),
})
const proof = z.object({
  total: num,
  offset: num,
  items: z
    .object({ source: id, name: str, changes: str.array(), image: str.nullable(), error: str })
    .array(),
})
export type Proof = z.infer<typeof proof>
const brief = z.object({ texts: str.array(), locale: language })
const quote = z.object({
  available: flag,
  estimate: num,
  model: str,
  reason: str,
  offline: str.array(),
  digest: sha,
})
const result = z.object({
  id,
  updated: str,
  status,
  model: str,
  digest: sha,
  brief,
  error: str,
  translations: str.array(),
  cost: num.nullable(),
})
export type Rect = z.infer<typeof rect>
export type Stamp = z.infer<typeof stamp>
export type Patch = z.infer<typeof patch>
export type Swatch = z.infer<typeof swatch>
export type Line = z.infer<typeof line>
export type Frame = z.infer<typeof frame>
export type Campaign = z.infer<typeof campaign>
export type Summary = z.infer<typeof head>
export type Edition = z.infer<typeof edition>
export type Job = z.infer<typeof job>
export type Comparison = z.infer<typeof comparison>
export type Brief = z.infer<typeof brief>
export type Quote = z.infer<typeof quote>
export type Translation = z.infer<typeof result>
export type Origin = { name: string } & (
  | { source: 'example' | 'poster' }
  | { source: 'uploads'; files: { key: string; name: string }[] }
  | { source: 'draft' | 'selection'; source_id: string; source_revision: number; candidates?: string[] }
)
export type Promotion = {
  kind: 'batch'
  ids: string[]
  price_mode: 'keep' | 'set' | 'discount' | 'csv'
  value: string
  sheet: string
  title: string | null
  selling: string | null
  find: string
  replace: string
  stamp: Stamp | null
  remove_stamp: boolean
}
export type Variant = {
  kind: 'variant'
  frame_id: string
  box: Rect
  protect: Rect[]
  origin: string
  colors: Swatch[]
  tolerance: number
  strength: number
}
export type Localize = {
  kind: 'translate'
  ids: string[]
  locale: Locale
  duplicate: boolean
  pairs: { original: string; text: string }[]
  overlays: Patch[]
}
export type Change =
  | Promotion
  | Variant
  | Localize
  | { kind: 'restore'; version: string }
  | { kind: 'retouch'; frame_id: string; patch: Patch; index: number | null }
  | { kind: 'remove_patch'; frame_id: string; index: number }

const root = '/studio-batch'
const campaigns = root + '/campaigns'
const jobs = root + '/campaign-jobs'
const translations = root + '/campaign-translations'
const objectPath = (uid: string, item: Pick<Frame, 'id' | 'sha256'>) =>
  `${campaigns}/${uid}/frames/${item.id}/${item.sha256}`
export const frameImage = (uid: string, f: Pick<Frame, 'id' | 'sha256'>, small = false) =>
  '/api/v1' + objectPath(uid, f) + (small ? '/thumbnail' : '/image')
export const coverImage = (item: Summary) =>
  frameImage(item.id, { id: item.cover, sha256: item.cover_sha256 }, true)
export const campaignApi = {
  shelf: () => list(head, campaigns),
  jobs: () => list(job, jobs),
  get: (uid: string) => call(campaign, campaigns + '/' + uid),
  job: (uid: string) => call(job, jobs + '/' + uid),
  create: (request_id: string, input: Origin) => call(job, campaigns, 'POST', { request_id, ...input }),
  compare: (item: Campaign, change: Change, focus: string, variant: number) =>
    call(comparison, campaigns + '/' + item.id + '/preview', 'POST', {
      change,
      revision: item.revision,
      focus,
      variant,
    }),
  proofs: (item: Campaign, change: Change, offset: number) =>
    call(proof, campaigns + '/' + item.id + '/proofs', 'POST', { change, revision: item.revision, offset }),
  apply: (request_id: string, item: Campaign, change: Change) =>
    call(job, campaigns + '/' + item.id + '/apply', 'POST', {
      request_id,
      change,
      revision: item.revision,
      confirmed: true,
    }),
  ocr: (item: Campaign, f: Frame, locale: Locale) =>
    call(z.object({ engine: str, lines: line.array() }), objectPath(item.id, f) + '/ocr/' + locale, 'POST'),
  quote: (input: Brief) => call(quote, translations + '/quote', 'POST', input),
  translate: (request_id: string, brief: Brief, { model, estimate, digest }: Quote) =>
    call(result, translations, 'POST', { request_id, brief, model, estimate, digest, confirmed: true }),
  result: (uid: string) => call(result, translations + '/' + uid),
}

// Each window restores only validated, local editing controls. Confirmations are never persisted.
const scanState = z.object({
  locale: language,
  lines: line.array(),
  completed: flag,
  regions: patch.array(),
})
const tintState = z
  .object({
    origin: str,
    colors: swatch.array().min(1).max(8),
    active: num.int().min(0).max(7),
    tolerance: num,
    strength: num,
    box: rect,
    protect: rect.array().max(12),
  })
  .refine((t) => t.active < t.colors.length)
const localEdit = z.object({
  patch: patch.nullable(),
  index: num.nullable(),
  remove: flag,
  scan: scanState,
  tint: tintState,
})
export const workspaceSchema = z.object({
  focus: id,
  selected: id.array(),
  tool: z.enum(['batch', 'retouch', 'translate', 'variant']),
  sale: z.object({
    price_mode: z.enum(['keep', 'set', 'discount', 'csv']),
    amount: str,
    discount: str,
    sheet: str.max(64000),
    filename: str,
    title: str.nullable(),
    selling: str.nullable(),
    find: str,
    replace: str,
    sticker: stamp,
    mark: z.enum(['keep', 'add', 'remove']),
    panel: z.enum(['text', 'sticker']),
  }),
  patch: patch.nullable(),
  index: num.nullable(),
  remove: flag,
  scan: scanState,
  locals: z.record(id, localEdit).default({}),
  translate: z.object({
    locale: language,
    duplicate: flag,
    // Pairs are indexed by the full original phrase, including punctuation.
    values: z.array(z.tuple([str, str])),
    omit: str.array(),
    pending: str,
    digest: str,
  }),
  tint: tintState,
})
export type Workspace = z.infer<typeof workspaceSchema>
export type Tool = Workspace['tool']
export type Sale = Workspace['sale']
export type Scan = Workspace['scan']
export type Tint = Workspace['tint']
export type LanguageEdit = Workspace['translate']

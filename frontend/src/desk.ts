import { z } from 'zod'
import { call, getBlob, list, validateImage } from './api'
import { recipe, type Entry, job } from './batch'
import {
  shot,
  listing,
  otherRoles,
  type Ratio,
  type Shot as StoryShot,
  type Listing,
} from './story'
import type { Doc } from './document'
import type { LoftIntake } from './loft/intake'

const str = z.string(),
  num = z.number(),
  bool = z.boolean(),
  hex = str.regex(/^#[\da-f]{6}$/i)
const key = str.regex(/^[\da-f]{64}$/),
  uid = str.regex(/^[\da-f]{32}$/)
const ref = z.object({ key, name: str })
export const media = z.object({
  key,
  width: num,
  height: num,
  size: num,
  mime: z.enum(['image/png', 'image/jpeg', 'image/webp']),
})
const entry = z.object({ id: uid, revision: num, updated: str })
const record = <T extends z.ZodType>(data: T) => entry.extend({ data })
export type Media = z.infer<typeof media>
const root = '/studio-batch',
  raw = '/api/v1' + root
export const nextId = () => crypto.randomUUID().replaceAll('-', '')
export const types = 'image/png,image/jpeg,image/webp'
export const localTime = (value: string) =>
  new Date(value).toLocaleString('zh-CN', {
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  })
export const sizeText = (bytes: number) =>
  bytes < 1024
    ? bytes + ' B'
    : bytes < 1048576
      ? (bytes / 1024).toFixed(1) + ' KB'
      : (bytes / 1048576).toFixed(2) + ' MB'
export const inProgress = (status?: string) => status === 'queued' || status === 'running'
export const mimeFor = (name: string) =>
  /\.webp$/i.test(name) ? 'image/webp' : /\.jpe?g$/i.test(name) ? 'image/jpeg' : 'image/png'
export function withName(blob: Blob, name: string) {
  return new File([blob], name, {
    type: blob.type.startsWith('image/') ? blob.type : mimeFor(name),
  })
}

// The WeakMap follows browser File lifetime. A failed transfer may always be retried.
const staged = new WeakMap<File, Promise<Media>>()
const restored = new WeakMap<File, string>()
export function stage(file: File) {
  const cached = staged.get(file)
  if (cached) return cached
  const pending = validateImage(file)
    .then(() => {
      const body = new FormData()
      // Folder uploads otherwise send the parent path as the multipart filename.
      body.append('file', file, file.name)
      return call(media, root + '/sources', 'POST', body)
    })
    .catch((error) => {
      staged.delete(file)
      throw error
    })
  staged.set(file, pending)
  return pending
}
export async function sourceOf(file: File) {
  return { key: restored.get(file) ?? (await stage(file)).key, name: file.name }
}
export async function restoreFile(source: z.infer<typeof ref>) {
  const file = withName(await getBlob(raw + '/sources/' + source.key), source.name)
  restored.set(file, source.key)
  return file
}
export async function inGroups<T, R>(values: T[], fn: (v: T) => Promise<R>) {
  const results: R[] = []
  for (let i = 0; i < values.length; i += 3)
    results.push(...(await Promise.all(values.slice(i, i + 3).map(fn))))
  return results
}

const product = ref.extend({
  sku_id: str,
  product_name: str,
  selling_point: str,
  price: str,
  facts: str.optional(),
  listing: listing.optional(),
})
const storedRow = product.extend({
  views: z.array(product.extend({ role: z.enum(otherRoles) })).optional(),
})
const draft = z.object({
  story_active: bool.optional(),
  story: shot.array().min(1).max(8).optional(),
  name: str,
  rows: z.array(storedRow),
  csv: str,
  recipe,
  styles: str.array(),
  suite: str,
  inherit_ink: bool,
  ratio: str,
  brief: str,
})
const summary = entry.extend({ name: str, count: num, suite: str })
export type StoredDraft = z.infer<typeof draft>
export type DraftHeader = z.infer<typeof summary>
const drafts = root + '/drafts'
export const draftApi = {
  source: sourceOf,
  list: () => list(summary, drafts),
  save: (id: string, revision: number, data: StoredDraft) =>
    call(record(draft), drafts + '/' + id, 'PUT', { revision, draft: data }),
  load: (id: string) => call(record(draft), drafts + '/' + id),
  discard: ({ id, revision }: DraftHeader) =>
    call(z.object({ removed: z.literal(true) }), drafts + '/' + id + '/discard', 'POST', {
      confirmed: true,
      revision,
    }),
}

const profile = z.object({
  name: str.max(100),
  category: str.max(60),
  color: str.max(80),
  material: str.max(80),
  features: str.max(160),
  audience: str.max(100),
  scene: str.max(200),
  style: str.max(100),
  platform: str.max(60),
  facts: str.max(160),
})
const analysis = record(
  z.object({
    status: z.enum(['queued', 'running', 'succeeded', 'failed', 'interrupted']),
    key,
    model: str,
    error: str,
    profile: profile.omit({ facts: true }).optional(),
    cost: num.optional(),
  }),
)
const card = z.object({
  media,
  observed: z.object({
    method: z.enum(['alpha', 'solid', 'whole']),
    palette: hex.array().min(1),
    tone: str,
    frame: num.array().length(4),
    scene: str,
    style: str,
  }),
  revision: num,
  profile: profile.nullable(),
  quote: z.object({ available: bool, model: str, estimate: num }),
  analysis: analysis.nullable(),
})
export type Profile = z.infer<typeof profile>
export type Card = z.infer<typeof card>
export type Analysis = z.infer<typeof analysis>
export type Seed = { files: File[]; prompt: string; ratio: Doc['ratio']; profile?: Profile }
export type DeskWindow = {
  view: 'tools' | 'analysis' | 'copy' | 'detail' | 'repair' | 'templates' | 'selection' | 'campaign' | 'delivery' | 'catalog' | 'pricing' | 'finals' | 'launch' | 'event' | 'loft'
  records?: boolean
  approved?: CopyRecord['data']
  job?: z.infer<typeof job>
  product?: Entry
  adopt?: (brief: CopyBrief, value: Listing, sync: boolean) => void
  seed?: Seed
  apply?: (profile: Profile, file: File) => void | Promise<void>
  target?: 'canvas' | 'batch'
  initialTool?: Tool
  append?: (file: File) => Promise<void>
  templateId?: string
  draftId?: string
  deliveryId?: string
  fromCatalog?: boolean
  fromPricing?: boolean
  fromFinals?: boolean
  finalUnit?: string
  eventUnits?: string[]
  launchUnit?: string
  launchPlan?: string
  launchPack?: string
  launchPane?: 'history' | 'revise' | 'product' | 'series' | 'intake'
  fromLaunch?: boolean
  fromDelivery?: boolean
  priceQuery?: string
  catalogId?: string
  catalogJobId?: string
  catalogProof?: { delivery_id: string; product: number }
  selectionId?: string
  campaignId?: string
  candidateIds?: string[]
  sourceRevision?: number
  focusId?: string
  jobId?: string
  cross?: boolean
  loftIntake?: LoftIntake
  loftProject?: string
  loftStart?: 'home' | 'studio'
  fromSeries?: boolean
  seriesProject?: string
  seriesChecks?: string[]
}

/** Carry a real catalog origin into a parent/child window without inventing one. */
export function withCatalogOrigin(next: DeskWindow, current?: DeskWindow): DeskWindow {
  if (!current?.fromCatalog || next.fromCatalog || next.view === 'catalog') return next
  const catalogId = next.catalogId || current.catalogId
  return catalogId ? { ...next, fromCatalog: true, catalogId } : { ...next, fromCatalog: true }
}

/** The window that owns the current dialog's back/close action. */
export function returnWindow(win: DeskWindow): DeskWindow | undefined {
  const parent: DeskWindow | undefined = win.fromLaunch
    ? {
        view: 'launch',
        launchUnit: win.launchUnit,
        launchPlan: win.launchPlan,
        launchPane: win.launchPane,
      }
    : win.fromDelivery
      ? { view: 'delivery', catalogId: win.catalogId }
      : win.fromFinals
        ? { view: 'finals', catalogId: win.catalogId, finalUnit: win.finalUnit }
        : win.fromPricing
          ? {
              view: 'pricing',
              catalogId: win.catalogId,
              priceQuery: win.priceQuery,
              deliveryId: win.deliveryId,
            }
          : win.fromSeries
            ? {
                view: 'launch',
                launchPlan: win.launchPlan,
                launchUnit: win.launchUnit,
                launchPane: 'series',
                ...(win.seriesProject ? { seriesProject: win.seriesProject } : {}),
                ...(win.seriesChecks?.length ? { seriesChecks: win.seriesChecks } : {}),
              }
            : win.fromCatalog
              ? { view: 'catalog', catalogId: win.catalogId }
              : undefined
  return parent && withCatalogOrigin(parent, win)
}
export const cardApi = {
  get: (id: string) => call(card, root + '/cards/' + id),
  save: (id: string, revision: number, values: Profile) =>
    call(entry.extend({ id: key, data: profile }), root + '/cards/' + id, 'PUT', {
      revision,
      profile: values,
      approved: true,
    }),
  analyze: (id: string, request_id: string, { model, estimate }: Card['quote']) =>
    call(analysis, root + '/cards/' + id + '/analyze', 'POST', {
      request_id,
      confirmed: true,
      model,
      estimate,
    }),
  result: (id: string) => call(analysis, root + '/analyses/' + id),
}
export function productBrief(current: string, p: Profile) {
  const parts = [
    p.scene,
    p.style,
    [p.name, p.category, p.color, p.material, p.features].filter(Boolean).join('，'),
    p.audience && '受众 ' + p.audience,
    p.platform && '平台 ' + p.platform,
    p.facts && '已核实 ' + p.facts,
  ]
  const note = [
    ...new Set(parts.map((v) => v.trim()).filter((v) => v && !current.includes(v))),
  ].join('。')
  return [current.trim(), note].filter(Boolean).join('\n')
}
export function productRow(p: Profile) {
  return { product_name: p.name, selling_point: p.features || p.facts }
}

const tool = z.enum(['size', 'compress', 'convert', 'mark', 'collage', 'rename', 'crop'])
export type Tool = z.infer<typeof tool>
const plan = z.object({
  tool,
  sources: ref.array().min(1).max(30),
  sizes: z.object({ width: num, height: num }).array().max(5),
  format: z.enum(['keep', 'jpg', 'png', 'webp']),
  quality: num,
  limit_kb: num,
  fit: z.enum(['contain', 'cover']),
  x: num,
  y: num,
  scale: num,
  paper: hex,
  transparent: bool,
  prefix: str,
  naming: z.enum(['original', 'serial', 'both']),
  start: num,
  logo: key.nullable(),
  logo_x: num,
  logo_y: num,
  logo_scale: num,
  opacity: num,
  columns: num,
  gap: num,
})
const output = z.object({
  index: num,
  source: num,
  width: num,
  height: num,
  name: str,
  ext: z.enum(['jpg', 'png', 'webp']),
  size: num.optional(),
  error: str.optional(),
})
const preview = z.object({
  files: output.array(),
  index: num,
  preview: str.regex(/^[a-z0-9+/]+=*$/i),
})
const status = z.enum([
  'queued',
  'running',
  'succeeded',
  'failed',
  'interrupted',
  'cancelled',
  'partial',
])
const task = record(z.object({ plan, status, files: output.array(), done: num, error: str }))
const recent = z.object({ id: uid, updated: str, name: str, tool, count: num, done: num, status })
export type Plan = z.infer<typeof plan>
export type ToolPreview = z.infer<typeof preview>
export type ToolTask = z.infer<typeof task>
export type RecentTool = z.infer<typeof recent>
export type Shot = z.infer<typeof output>
const box = root + '/toolbox'
export const toolApi = {
  preview: (plan: Plan, index: number) => call(preview, box + '/preview', 'POST', { plan, index }),
  start: (plan: Plan, request_id: string) =>
    call(task, box, 'POST', { request_id, confirmed: true, plan }),
  tasks: () => list(recent, box),
  get: (id: string) => call(task, box + '/' + id),
  stop: (id: string) => call(z.object({ stopping: bool }), box + '/' + id + '/stop', 'POST'),
  resume: ({ id, revision }: ToolTask) =>
    call(task, box + '/' + id + '/resume', 'POST', { revision, confirmed: true }),
  result: (id: string, index?: number) =>
    getBlob('/api/v1' + box + '/' + id + (index === undefined ? '/archive' : '/files/' + index)),
}

export function packRow(row: Entry, key: (file: File) => string): z.infer<typeof storedRow> {
  const photo = ({ file, sku_id, product_name, selling_point, price, facts, listing }: Entry) => ({
    key: key(file),
    name: file.name,
    sku_id,
    product_name,
    selling_point,
    price,
    ...(facts !== undefined ? { facts } : {}),
    ...(listing ? { listing } : {}),
  })
  return {
    ...photo(row),
    ...(row.views?.length ? { views: row.views.map((v) => ({ ...photo(v), role: v.role })) } : {}),
  }
}
const planLine = z.object({
  sku: str,
  shot: str,
  name: str,
  role: str,
  fallback: bool,
  filename: str,
  channels: str.array(),
  method: str,
  text: str,
  scene: str,
  proof: str,
})
const storyQuote = z.object({
  digest: key,
  outputs: num,
  ai: num,
  estimate: num,
  mode: str,
  lines: z.array(planLine),
})
export type StoryQuote = z.infer<typeof storyQuote>
export type Selection = {
  intent: 'trial' | 'all'
  product: number
  shot: string
  reuse: boolean
  revision: number
}
const proof = z.object({ preview: str, fallback: bool, intact: bool, text: str })
export type Proof = z.infer<typeof proof>
export const storyApi = {
  copies: (jobId: string) =>
    list(z.object({ sku: str, listing }), root + '/story/' + jobId + '/copies'),
  async preview(row: Entry, shot: StoryShot, ratio: Ratio) {
    const refs = new Map<File, string>()
    await inGroups([row, ...(row.views ?? [])], async (r) =>
      refs.set(r.file, (await sourceOf(r.file)).key),
    )
    return call(proof, root + '/story/preview', 'POST', {
      row: packRow(row, (file) => refs.get(file)!),
      shot,
      ratio,
    })
  },
  quote: (id: string, body: Selection) =>
    call(storyQuote, drafts + '/' + id + '/quote', 'POST', body),
  publish: (id: string, selection: Selection, digest: string, request_id: string) =>
    call(job, drafts + '/' + id + '/publish', 'POST', {
      ...selection,
      digest,
      request_id,
      confirmed: true,
    }),
}
const brief = z.object({
  name: str,
  features: str,
  facts: str,
  platform: z.enum(['商品页', '社交分享', '搜索列表']),
  tone: z.enum(['简洁', '轻松', '专业']),
})
const quoteText = z.object({ available: bool, model: str, estimate: num })
const checked = z.object({ brief, listing })
const textResponse = record(
  checked.partial({ listing: true }).extend({
    status: z.enum(['queued', 'running', 'succeeded', 'interrupted', 'failed']),
    error: str,
    model: str,
    cost: num.optional(),
  }),
)
export type CopyBrief = z.infer<typeof brief>
export type CopyQuote = z.infer<typeof quoteText>
export type CopyTask = z.infer<typeof textResponse>
export type CopyRecord = {
  id: string
  updated: string
  data: { brief: CopyBrief; listing: Listing }
}
const copyUrl = root + '/listings'
export const copyApi = {
  quote: () => call(quoteText, copyUrl + '/quote'),
  generate: (request_id: string, brief: CopyBrief, { model, estimate }: CopyQuote) =>
    call(textResponse, copyUrl, 'POST', { request_id, brief, model, estimate, confirmed: true }),
  result: (id: string) => call(textResponse, copyUrl + '/' + id),
  recent: () => list(textResponse, copyUrl),
  review: (brief: CopyBrief, listing: Listing) =>
    call(z.object({ valid: bool }), copyUrl + '/check', 'POST', { brief, listing }),
  save: (brief: CopyBrief, listing: Listing, request_id: string) =>
    call(record(checked), root + '/copies', 'POST', {
      request_id,
      brief,
      listing,
      confirmed: true,
    }),
  history: () => list(record(checked), root + '/copies'),
}

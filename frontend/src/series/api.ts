import { z } from 'zod'
import { call } from '../api'
import { nextId } from '../desk'
import { id, plan, preview, edition, type Scope } from '../launch/api'

const path = '/studio-batch/series'
const projects = path + '/projects'
const fixed = (s: string) => projects + '/' + id.parse(s)
const text = z.string(),
  num = z.number(),
  flag = z.boolean(),
  n = num.int().nonnegative()
const key = text.regex(/^[0-9a-f]{64}$/),
  color = text.regex(/^#[0-9a-f]{6}$/i)
const region = z.object({ x: num, y: num, w: num, h: num })
const source = z.object({ key, name: text })
const table = z.object({ columns: text.array(), rows: text.array().array(), mapping: z.record(text, n) })
const match = z.object({
  index: n,
  sku: text,
  unit: id.nullable(),
  stamp: text,
  result: z.enum(['new', 'fill', 'same', 'conflict']),
  reasons: text.array(),
  retain: text.array(),
  matched: z.record(text, n),
  card: z.object({ name: text, photos: source.array(), facts: text, selling: text }).nullable(),
  price: text,
})
const matched = z.object({ token: key, rows: match.array(), unused: n.array() })
const applied = z.object({ units: id.array(), added: n, filled: n })
const style = z.object({
  paper: color,
  accent: color,
  set: z.enum(['soft', 'stage', 'arch', 'plain', 'stone', 'ice', 'rouge', 'pearl']),
  x: num,
  y: num,
  scale: num,
  shadow: num,
  light: num,
  align: z.enum(['left', 'center', 'right']),
  text_x: num,
  text_y: num,
  headline: flag,
  show_selling: flag,
  show_price: flag,
  font: z.enum(['song', 'modern']),
  theme: z.enum(['glacier', 'linen', 'petal', 'ink']),
  arrangement: z.enum(['poster', 'left', 'right', 'stack', 'type', 'photo']),
  copy_order: z.enum(['selling', 'facts']),
  scene_backdrop: z.enum(['match', 'ice', 'stone', 'pearl', 'rouge']).default('match'),
})
const cut = z.object({
  source: key.nullable(),
  mode: z.enum(['auto', 'whole']),
  strokes: z
    .object({ tool: z.enum(['keep', 'erase']), radius: num, dots: z.object({ x: num, y: num }).array() })
    .array(),
})
const alert = z.object({
  level: z.enum(['error', 'attention', 'manual']),
  message: text,
  box: region.nullable(),
})
const proof = z.object({
  source,
  subject: region,
  colors: color.array(),
  variants: z
    .object({
      style,
      picture: preview,
      warnings: alert.array(),
      method: z.enum(['solid', 'alpha', 'manual', 'whole', 'vision']),
    })
    .array()
    .min(1)
    .max(3),
})
const preset = z.object({ name: text, id, style, targets: text.array(), updated: text })
const line = z.object({
  fields: z.record(text, text),
  unit: id,
  stamp: key,
  sku: text,
  name: text,
  changes: z
    .object({
      key: text,
      label: text,
      status: z.enum(['make', 'keep', 'missing', 'review']),
      note: text,
      source: key.nullable(),
    })
    .array(),
})
const planPreview = z.object({ lines: line.array(), proof: key, estimate: num })
const frame = z.object({
  key: text,
  label: text,
  format: text,
  width: n,
  height: n,
  digest: key,
  flags: alert.array(),
  thumb: key.nullable(),
  words: text,
  editable: flag,
  revised: flag.optional(),
})
const note = z.object({
  id,
  unit: id,
  version: n,
  format: text,
  key: text,
  box: region,
  text,
  created: text,
  resolved: flag,
})
const row = line.extend({
  status: z.enum(['waiting', 'ready', 'failed', 'approved']),
  version: n,
  approved_version: n.optional(),
  error: text,
  frames: frame.array(),
  notes: note.array(),
  reason: text,
  affected: text.array(),
  stale: flag,
})
const summary = z.object({
  id,
  revision: n,
  updated: text,
  name: text,
  plan: id,
  status: z.enum(['open', 'running', 'stopped', 'interrupted', 'complete']),
  total: n,
  made: n,
  approved: n,
  notes: n,
  error: text,
})
const project = summary.extend({ style, config: plan, lines: row.array(), ticket: id.nullable() })
const asset = z.object({
  source: key,
  cut,
  style,
  subject: region,
  captions: z.record(text, region),
  fields: z.record(text, text),
  method: text,
  warnings: alert.array(),
})
const take = z.object({
  version: n,
  edition,
  assets: z.record(text, asset),
  frames: frame.array(),
  changed: text.array(),
  reason: text,
  created: text,
  affected: text.array(),
})
const rendered = z.object({
  preview: preview.nullable(),
  words: text,
  flags: alert.array(),
  digest: key,
})
const suggestion = z.object({
  sample: n.max(3),
  photos: text.array(),
  sections: text.array(),
  listing: flag,
})
const quote = z.object({
  available: flag,
  estimate: num,
  model: text,
  digest: key,
  local: suggestion,
  reason: text,
})
const reply = z.object({
  id,
  status: z.enum(['queued', 'running', 'interrupted', 'succeeded', 'failed']),
  digest: key,
  text,
  model: text,
  suggestion: suggestion.nullable(),
  error: text,
  cost: num.nullable(),
})

export type Table = z.infer<typeof table>
export type Source = z.infer<typeof source>
export type Photo = Source & { folder?: string }
export type Input = {
  sku: string
  name: string
  selling: string
  price: string
  facts: string
  names: Record<string, string>
  choices: Record<string, number | null>
}
export type Batch = { plan: string; rows: Input[]; files: Photo[] }
export type Match = z.infer<typeof match>
export type Matches = z.infer<typeof matched>
export type Style = z.infer<typeof style>
export type Cut = z.infer<typeof cut>
export type Stroke = Cut['strokes'][number]
export type Box = z.infer<typeof region>
export type Trial = z.infer<typeof proof>
export type Sample = Trial['variants'][number]
export type Proof = Scope['picks'][number] & {
  plan: string
  reference?: string
  cut?: Cut
  style?: Style
  subject?: Box
  slot?: string
}
export type Preset = z.infer<typeof preset>
export type Design = Scope & Pick<Preset, 'name' | 'style' | 'targets'> & { cuts: Record<string, Cut> }
export type Outline = z.infer<typeof planPreview>
export type Warning = z.infer<typeof alert>
export type Summary = z.infer<typeof summary>
export type Project = z.infer<typeof project>
export type Frame = z.infer<typeof frame>
export type Note = z.infer<typeof note>
export type Line = z.infer<typeof row>
export type Take = z.infer<typeof take>
export type Suggestion = z.infer<typeof suggestion>
export type Quote = z.infer<typeof quote>
export type Edit = {
  heading?: string
  subtitle?: string
  price?: string
  points?: string[]
  keywords?: string[]
  instruction?: string
  note?: string
  note_format?: string
  style?: Style
  cut?: Cut
  restore?: number
}
export type Focus = Pick<Note, 'key' | 'unit' | 'version' | 'format'>
const confirmation = (request_id = nextId()) => ({ confirmed: true, request_id })
const send = (p: Project, type: string, req: object, requestId?: string) =>
  call(project, fixed(p.id) + '/' + type, 'POST', {
    ...req,
    revision: p.revision,
    ...confirmation(requestId),
  })
export const series = {
  sheet(file: File) {
    const data = new FormData()
    data.append('file', file, file.name)
    return call(table, path + '/sheet', 'POST', data)
  },
  match: (batch: Batch) => call(matched, path + '/import/preview', 'POST', batch),
  apply: (batch: Batch, token: string, selected: number[], req: string) =>
    call(applied, path + '/import/apply', 'POST', { batch, token, selected, ...confirmation(req) }),
  proof: (req: Proof) => call(proof, path + '/proof', 'POST', req),
  listPresets: () => call(preset.array(), path + '/presets'),
  preset: (name: string, style: Style, targets: string[]) =>
    call(preset, path + '/presets', 'POST', { name, style, targets, ...confirmation() }),
  outline: (design: Design) => call(planPreview, path + '/outline', 'POST', design),
  create: (design: Design, proof: string, req: string) =>
    call(project, projects, 'POST', { ...design, proof, ...confirmation(req) }),
  histories: (planId: string) => call(summary.array(), projects + '?plan=' + id.parse(planId)),
  get: (uid: string) => call(project, fixed(uid)),
  take: (uid: string, unit: string, v: number) =>
    call(take, fixed(uid) + '/takes/' + id.parse(unit) + '/' + n.positive().parse(v)),
  image: (uid: string, unit: string, v: number, f: Frame) =>
    '/api/v1' +
    fixed(uid) +
    '/takes/' +
    id.parse(unit) +
    '/' +
    n.positive().parse(v) +
    '/images/' +
    key.parse(f.digest),
  frame: (uid: string, loc: Focus) => call(rendered, fixed(uid) + '/frame', 'POST', loc),
  start: (p: Project, units: string[]) => send(p, 'start', { units }),
  stop: (p: Project) => send(p, 'stop', { ticket: p.ticket }),
  add: (p: Project, loc: Focus, box: Box, text: string) => send(p, 'notes', { ...loc, box, text }),
  resolve: (p: Project, note: Note) => send(p, 'resolve', { unit: note.unit, note: note.id }),
  ocr: (p: Project, loc: Focus) => send(p, 'ocr', loc),
  change: (p: Project, l: Line, key: string, values: Edit) =>
    send(p, 'change', { unit: l.unit, version: l.version, key, ...values }),
  approve: (p: Project, units: string[]) => send(p, 'approve', { units }),
  quote: (text: string) => call(quote, path + '/intent/quote', 'POST', { text }),
  parse: (text: string, q: Quote, req: string) =>
    call(reply, path + '/intent', 'POST', {
      text,
      model: q.model,
      digest: q.digest,
      estimate: q.estimate,
      ...confirmation(req),
    }),
  advice: (uid: string) => call(reply, path + '/intent/' + id.parse(uid)),
}

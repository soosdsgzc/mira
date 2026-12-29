import { z } from 'zod'
import { call } from './api'
import { identity, same, receipt, ref, shot, type Shot } from './catalog'
import { priceCheck } from './priceCheck'

const id = ref.shape.selection_id
const integer = z.number().int().nonnegative()
const length = integer.positive()
const status = z.enum(['open', 'ready', 'review'])
export const statusText = { open: '未定稿', ready: '已定稿', review: '需复核' }
export const problems = {
  withdrawn: '已撤回或失效',
  missing: '文件缺失或已替换',
  changed: '通过稿已更新',
  '': '',
}
export { roleName } from './finalOrder'
export const shotKey = (s: Shot) => identity(s.ref)
export const pageSize = 32
export const gallerySize = 40
const summary = z
  .object({
    id,
    sku: z.string().min(1),
    name: z.string(),
    approved: integer,
    count: integer,
    revision: integer,
    updated: z.string(),
    state: status,
    cover: shot.nullable(),
    target: z.string(),
    saved_target: z.string(),
    issues: integer,
  })
  .refine(
    (s) =>
      (!s.cover || (s.cover.unit === s.id && s.cover.sku === s.sku)) &&
      (s.state === 'open'
        ? !s.count && !s.issues && !s.saved_target
        : s.count > 0 &&
          s.revision > 0 &&
          s.issues <= s.count &&
          (s.state === 'review'
            ? s.issues > 0 || s.target !== s.saved_target
            : !!s.cover && !s.issues && s.count <= s.approved && s.target === s.saved_target)),
  )
const choice = z.object({ shot, check: priceCheck, available: z.boolean() })
const line = z
  .object({
    shot,
    current: choice.nullable(),
    issue: z.enum(['', 'withdrawn', 'missing', 'changed']),
  })
  .refine(({ shot: s, current: c, issue }) => {
    if (!c) return issue === 'withdrawn'
    if (shotKey(s) !== shotKey(c.shot)) return false
    if (!c.available) return issue === 'missing'
    return issue === '' ? same(s.ref, c.shot.ref) : issue === 'changed'
  })
const page = z
  .object({
    total: integer,
    offset: integer,
    focus: id.nullable(),
    items: summary.array(),
    limit: length,
    counts: z.object({ all: integer, open: integer, ready: integer, review: integer }),
  })
  .refine(
    (p) =>
      p.counts.all === p.counts.open + p.counts.ready + p.counts.review &&
      p.total <= p.counts.all &&
      p.offset + p.items.length <= p.total &&
      p.items.every((s) => s.count <= p.limit) &&
      (!p.focus || p.items.some((s) => s.id === p.focus)) &&
      new Set(p.items.map((s) => s.id)).size === p.items.length,
  )
const detail = z
  .object({
    item: summary,
    lines: line.array(),
    choices: choice.array(),
    offset: integer,
    limit: length,
  })
  .refine((d) => {
    const unit = (s: Shot) => s.unit === d.item.id && s.sku === d.item.sku
    const valid = (c: FinalChoice) => unit(c.shot) && c.check.target === d.item.target
    return (
      d.lines.length === d.item.count &&
      d.lines.length <= d.limit &&
      d.lines.filter((l) => l.issue).length === d.item.issues &&
      d.lines.every((l) => unit(l.shot) && (!l.current || valid(l.current))) &&
      new Set(d.lines.map((l) => shotKey(l.shot))).size === d.lines.length &&
      d.choices.every(valid) &&
      new Set(d.choices.map((c) => shotKey(c.shot))).size === d.choices.length &&
      d.choices.length <= Math.max(0, d.item.approved - d.offset) &&
      (!d.lines.length || !d.item.cover || same(d.item.cover.ref, d.lines[0].shot.ref))
    )
  })
export const handoff = z.object({
  request_id: id,
  plans: z
    .array(z.object({ id, revision: length }))
    .min(1)
    .max(360),
})
export type FinalStart = z.infer<typeof handoff>
export type FinalSummary = z.infer<typeof summary>
export type FinalDetail = z.infer<typeof detail>
export type FinalLine = z.infer<typeof line>
export type FinalChoice = z.infer<typeof choice>
export type FinalPage = z.infer<typeof page>
export type Query = {
  query: string
  filter: keyof FinalPage['counts']
  offset: number
  focus?: string
}
export const homeFinal: Query = { query: '', filter: 'all', offset: 0 }
const root = '/studio-batch/catalog/finals/'
const forUnit = (unit: string) => detail.refine((d) => d.item.id === unit)
export const finalApi = {
  search: (q: Query) => call(page, root + 'search', 'POST', { ...q, limit: pageSize }),
  detail: (unit: string, offset = 0) =>
    call(
      forUnit(unit),
      root + id.parse(unit) + '?offset=' + integer.parse(offset) + '&limit=' + gallerySize,
    ),
  save: (item: FinalSummary, rows: FinalLine[], clear = false) =>
    call(
      forUnit(item.id).refine((d) =>
        clear
          ? !d.lines.length
          : d.lines.length === rows.length &&
            d.lines.every((l, i) => same(l.shot.ref, rows[i].shot.ref)),
      ),
      root + item.id,
      'PUT',
      {
        revision: item.revision,
        target: item.target,
        confirmed: true,
        clear,
        items: clear ? [] : rows.map((l) => l.shot.ref),
      },
    ),
  start: (request: FinalStart) =>
    call(
      receipt.refine((r) => r.action === 'delivery'),
      root + 'handoff',
      'POST',
      handoff.parse(request),
    ),
}
export function fromChoice(c: FinalChoice): FinalLine {
  return { shot: c.shot, current: c, issue: c.available ? '' : 'missing' }
}
export function matches(a: FinalLine[], b: FinalLine[]) {
  return (
    a.length === b.length &&
    a.every((row, i) => same(row.shot.ref, b[i].shot.ref) && row.issue === b[i].issue)
  )
}
export function moveLine(rows: FinalLine[], from: number, to: number) {
  if (from < 0 || from >= rows.length || to === from || to < 0 || to >= rows.length) return rows
  const next = rows.slice()
  next.splice(to, 0, ...next.splice(from, 1))
  return next
}
export function placeLine(rows: FinalLine[], choice: FinalChoice, main: boolean, limit: number) {
  if (!choice.available) return rows
  const pos = rows.findIndex((l) => shotKey(l.shot) === shotKey(choice.shot))
  const line = fromChoice(choice)
  if (pos < 0) return rows.length >= limit ? rows : main ? [line, ...rows] : [...rows, line]
  const next = rows.slice()
  next[pos] = line
  return main ? moveLine(next, pos, 0) : next
}

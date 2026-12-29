import { scope } from '../launch/model'
import type { Plan, Row } from '../launch/api'
import type { Cut, Design, Frame, Project, Line, Suggestion, Style, Note } from './api'

export function matching(plan: Plan, a: Suggestion) {
  const { scheme } = plan
  return [
    ...scheme.slots.filter((s) => a.photos.includes(s.kind)).map((s) => s.key),
    ...scheme.sections.filter((k) => a.sections.includes(k)).map((k) => '@' + k),
    ...(scheme.copy_required && a.listing ? ['@copy'] : []),
  ]
}
export function tone(text: string, s: Style): Style {
  const part = text
    .split(/[,，。；]/)
    .find((x) => !/不|别|无需|保留/.test(x) && /暖白|米白|白底背景|纯白背景|冰川|石台|银白|绯红/.test(x))
  if (!part) return s
  if (/暖白|米白/.test(part))
    return s.set === 'stage' ? s : { ...s, set: 'stage', paper: '#F9F2E5', accent: '#C6A17C' }
  if (/白底背景|纯白背景/.test(part)) return { ...s, set: 'plain', paper: '#FFFFFF' }
  return {
    ...s,
    set: part.includes('冰川')
      ? 'ice'
      : part.includes('石台')
        ? 'stone'
        : part.includes('银白')
          ? 'pearl'
          : 'rouge',
  }
}

export function makeDesign(
  plan: Plan,
  items: Row[],
  name: string,
  style: Style,
  targets: string[],
  cuts: Record<string, Cut>,
): Design {
  const units = items.map((r) => r.unit)
  return {
    ...scope(plan, items),
    style,
    name: name.trim(),
    targets,
    cuts: Object.fromEntries(Object.entries(cuts).filter(([k]) => units.includes(k))),
  }
}
export function mergeRows(rows: Row[], extra: Row[]) {
  return Array.from(new Map([...rows, ...extra].map((x) => [x.unit, x])).values())
}
export function prioritized(rows: Row[], unit: string) {
  return [...rows.filter((r) => r.unit === unit), ...rows.filter((r) => r.unit !== unit)]
}
export const toggle = (list: string[], k: string) =>
  list.includes(k) ? list.filter((i) => i !== k) : [...list, k]
export const frameId = (f: Pick<Frame, 'key' | 'format'>) => f.key + '|' + f.format
export const same = (f: Pick<Frame, 'key' | 'format'>, a: Pick<Frame, 'key' | 'format'>) =>
  frameId(f) === frameId(a)
export const notesFor = (f: Frame, l: Line) => l.notes.filter((n) => same(f, n))
export function canLink(n: Note, l: Line, f: Frame) {
  return !n.resolved && n.unit === l.unit && n.version === l.version && same(f, n)
}
export const important = (f: Frame) => f.flags.some((w) => w.level !== 'manual')
export const needsAction = (l: Line) =>
  l.stale ||
  l.status === 'failed' ||
  !!l.notes.find((n) => !n.resolved) ||
  l.frames.some(important) ||
  l.changes.some((c) => ['missing', 'review'].includes(c.status) && !l.version)
export const canStart = (l: Line) => (l.status === 'waiting' || l.status === 'failed') && !l.stale
export type Filter = 'all' | 'issues' | 'new' | 'comments' | 'ready' | 'approved' | 'revised'
export function visible(p: Project, q: string, filter: Filter, slot: string) {
  const v = q.trim().toLowerCase()
  return p.lines.filter(
    (l) =>
      (l.sku + ' ' + l.name).toLowerCase().includes(v) &&
      (filter === 'all' ||
        (filter === 'issues' &&
          (l.stale ||
            l.status === 'failed' ||
            l.frames.some((f) => (!slot || slot === f.key) && f.flags.length) ||
            l.notes.some((n) => !n.resolved && (!slot || n.key === slot)) ||
            l.changes.some(
              (c) => (!slot || c.key === slot) && ['missing', 'review'].includes(c.status) && !l.version,
            ))) ||
        (filter === 'comments' && l.notes.some((n) => !n.resolved && (!slot || n.key === slot))) ||
        (filter === 'revised' && l.frames.some((f) => f.revised && (!slot || slot === f.key))) ||
        (filter === 'new' && canStart(l)) ||
        l.status === filter),
  )
}
// Detail section IDs are unique to a product, not a column identity.
export function rowColumns(line: Line) {
  const byKind = new Map<string, number>()
  const map = new Map<string, Frame>()
  for (const f of line.frames) {
    const idx = byKind.get(f.key) || 0
    byKind.set(f.key, idx + 1)
    map.set(f.key.startsWith('@') ? f.key + '|' + idx : frameId(f), f)
  }
  return map
}
export function columns(p: Project, key: string) {
  const all = new Map<string, Frame>()
  for (const line of p.lines)
    for (const [id, f] of rowColumns(line)) if (!key || f.key === key) all.set(id, f)
  const order = [
    ...p.config.scheme.slots.map((s) => s.key),
    ...p.config.scheme.sections.map((k) => '@' + k),
    '@copy',
  ]
  return [...all.entries()].sort((a, b) => order.indexOf(a[1].key) - order.indexOf(b[1].key))
}

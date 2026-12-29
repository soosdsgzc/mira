import type { DeskWindow } from '../desk'
import type { useAction } from '../DeskUI'
import {
  type Art,
  type Background,
  type Board,
  type Brief,
  type Edition,
  type Line,
  type Mode,
  type Plan,
  type Product,
  type Role,
  type Row,
  type Scheme,
  type Search,
  type Summary,
  type Work,
} from './api'

export const ALL: Search = { query: '', gap: '', offset: 0, filter: 'all' }
export const states = { ready: '已齐', missing: '有缺项', review: '待核对' }
export const roles = { price: '价格', title: '标题', selling: '卖点' } as const
export const phases = {
  planned: '待制作',
  blocked: '缺参考图',
  queued: '已排队',
  running: '制作中',
  review: '待选稿',
  accepted: '已通过',
  failed: '未完成',
  rejected: '未采用',
  cancelled: '已停止',
}
export const operations = {
  add: '新增',
  same: '沿用',
  move: '改名或重排',
  replace: '替换',
  remove: '建议移除',
}
export const backgrounds: Record<Background, string> = {
  pearl: '珍珠柔光',
  ice: '冰川水面',
  stone: '暖阳石台',
  rouge: '暖调酒红',
  white: '纯净白底',
  original: '保留原景',
}
export const cover = (v: Art) => v.media || v.ref?.sha256 || ''
export const refArt = (ref: NonNullable<Art['ref']>): Art => ({
  ref,
  media: null,
  edits: {},
  mark: null,
})
export const medium = (media: string): Art => ({ media, ref: null, edits: {}, mark: null })
export const source = (key: string) => '/api/v1/studio-batch/sources/' + key
export const dataSrc = (jpeg: string) => 'data:image/jpeg;base64,' + jpeg
export const money = (n: number) => '¥' + (n ? Number(n.toFixed(4)).toString() : '0')
export const planned = (l: Line) => ['planned', 'rejected', 'failed'].includes(l.status)
export const trialOk = (w: Work) => w.lines.some((l) => l.status === 'accepted' && l.trial)
export const complete = (w: Summary) => w.total === w.passed
export const active = (v: Brief) => v.status === 'checking' || v.status === 'packing'
export const scope = (p: Plan, rows: Row[]) => ({
  plan: p.id,
  picks: rows.map(({ unit, stamp }) => ({ unit, stamp })),
})
export const headers = (s: Scheme) => [
  ...s.slots.map(({ key, label }) => ({ key, label })),
  ...(s.sections.length ? [{ key: '@page', label: '详情页' }] : []),
  ...(s.copy_required ? [{ key: '@copy', label: '文案' }] : []),
]
export const missing = (r: Row) => r.cells.filter((c) => c.state === 'missing')
export const needImages = (r: Row) => missing(r).filter((c) => !c.key.startsWith('@'))
export const unchecked = (r: Row) =>
  r.state === 'review' || !!r.notices.length || r.cells.some((c) => c.state === 'review')
export const ready = (rows: Row[]) => rows.length > 0 && rows.every((r) => r.state === 'ready')
export const amount = (v: Board) => v.rows.reduce((n, r) => n + needImages(r).length, 0)
export const packageMode = (b: Brief): Mode =>
  b.mode ?? (b.changed && b.changed < b.total ? 'delta' : 'full')
export const reorder = <T>(a: T[], i: number, j: number) => {
  if (i === j || i < 0 || j < 0 || j >= a.length || i >= a.length) return a
  const b = a.slice()
  b.splice(j, 0, ...b.splice(i, 1))
  return b
}
export function toggle(rows: Row[], row: Row) {
  return rows.some((x) => x.unit === row.unit)
    ? rows.filter((x) => x.unit !== row.unit)
    : [...rows, row]
}
export function place(d: Edition, k: string, a?: Art): Edition {
  const images = { ...d.images }
  if (!a) delete images[k]
  else {
    const other = Object.keys(images).find((id) => id !== k && cover(images[id]) === cover(a))
    if (other) {
      if (images[k]) images[other] = images[k]
      else delete images[other]
    }
    images[k] = a
  }
  return { ...d, images }
}
export function priorImages(p: Product) {
  const images: Edition['images'] = {}
  const pool = p.choices.filter((x) => x.available)
  for (const [i, v] of p.baseline.entries()) {
    const picked = pool.find((x) => x.shot.ref.sha256 === v.sha256)
    if (!picked) continue
    const slot =
      i === 0
        ? p.plan.scheme.slots[0]
        : p.plan.scheme.slots.find(
            (s) => s.kind !== 'hero' && !images[s.key] && s.label === picked.shot.shot,
          )
    if (slot) images[slot.key] = refArt(picked.shot.ref)
  }
  return images
}

export type Panel =
  | { type: 'series'; seed?: Row[]; mode?: 'import' | 'studio' | 'history'; project?:string; checks?: string[] }
  | { type: 'product'; unit: string; tab?: string }
  | { type: 'card'; sample?: boolean; unit?: string }
  | { type: 'plan'; duplicate?: boolean }
  | { type: 'revise'; rows: Row[]; field?: Role }
  | { type: 'order'; rows: Row[]; text: string; slot?: string }
  | { type: 'run'; id: string }
  | { type: 'pack'; id: string }
  | { type: 'prepare'; rows: Row[] }
  | { type: 'history'; tab: 'packs' | 'runs' }

export type Ui = ReturnType<typeof useAction> & {
  plan: Plan
  go: (panel?: Panel) => void
  guard: (next: () => void) => void
  back: () => void
  setDirty: (v: boolean) => void
  refresh: (row?: Row) => void
  jump: (plan: Plan) => void
  open: (win: DeskWindow) => void
}

/** Match the catalogue's decimal syntax before writing a new profile. */
export function unitPrice(value: string) {
  const input = value.trim()
  if (!input) return ''
  const parts = /^([¥$€£₩]?) *([0-9]{1,9})(?:\.([0-9]{1,2}))?$/.exec(input.normalize('NFKC'))
  if (!parts || /[^¥￥$＄€£￡₩￦.． 　0123456789０１２３４５６７８９]/.test(input))
    throw Error('请填写非负售价，最多 9 位整数和 2 位小数')
  const [, symbol, whole, digits = ''] = parts
  const decimal = digits.replace(/0+$/, '')
  return (symbol || '¥') + String(Number(whole)) + (decimal ? '.' + decimal : '')
}

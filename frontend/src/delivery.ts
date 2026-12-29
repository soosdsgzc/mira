import { invoke, isTauri } from '@tauri-apps/api/core'
import { z } from 'zod'
import { ordered } from './finalOrder'
import { priceCheck, priceNeedsReview } from './priceCheck'
import { call, download, getBlob, StudioError } from './api'
import { complianceSchema, type SelectionCandidate } from './templates'

const str = z.string()
const n = z.number().int().nonnegative()
const id = str.regex(/^[0-9a-f]{32}$/)
const digest = str.regex(/^[0-9a-f]{64}$/)
const dimension = n.min(64).max(4096)
export const specSchema = z.object({
  name: str
    .min(1)
    .max(24)
    .regex(/^[^/\\\x00-\x1f\x7f]+$/u)
    .refine((s) => !!s.trim()),
  width: dimension,
  height: dimension,
})
// Settings are also validated when loading a saved plan from an earlier window.
export const settingsSchema = z
  .object({
    targets: specSchema.array().min(1).max(6),
    fit: z.enum(['cover', 'contain']),
    format: z.enum(['jpg', 'png', 'webp']),
    quality: n.min(60).max(100),
    limit_kb: n.max(20000),
    x: z.number().min(0).max(1),
    y: z.number().min(0).max(1),
    transparent: z.boolean(),
    paper: str.regex(/^#[0-9a-fA-F]{6}$/),
  })
  .refine(
    (s) =>
      !(s.format === 'jpg' && s.transparent) &&
      s.targets.length === new Set(s.targets.map((t) => t.width + 'x' + t.height)).size,
  )
export type Settings = z.infer<typeof settingsSchema>
export type Size = Settings['targets'][number]
export const sizes: Size[] = [
  { name: '方形主图', width: 800, height: 800 },
  { name: '竖版主图', width: 900, height: 1200 },
  { name: '高清方图', width: 1500, height: 1500 },
  { name: '横幅', width: 1280, height: 720 },
  { name: '全屏竖图', width: 1080, height: 1920 },
  { name: '商品卡片', width: 600, height: 600 },
]
// Keep image roles separate from output aspect ratios in an ordered package.
export const finalSizes: Size[] = sizes.map(t => ({...t, name:t.name.replace('主图','图')}))
export const starter: Settings = {
  targets: sizes.slice(0, 2),
  format: 'jpg',
  quality: 92,
  limit_kb: 0,
  fit: 'contain',
  x: 0.5,
  y: 0.5,
  transparent: false,
  paper: '#ffffff',
}

export const warningName = {
  crop: '边缘裁切',
  upscale: '像素放大',
  flatten: '透明处已铺底',
  price: '同款价格不一致',
  duplicate: '同款图片相同',
  sku: '未填 SKU',
  quality: '已降低编码质量',
}
const warning = z.enum(['crop', 'upscale', 'flatten', 'price', 'duplicate', 'sku', 'quality'])
export const jobLabel = {
  queued: '等待检查',
  checking: '正在检查',
  ready: '待确认',
  blocked: '需要调整',
  packing: '正在打包',
  succeeded: '已交付',
  failed: '未完成',
  cancelled: '已停止',
  interrupted: '已中断',
}
const stage = z.enum([
  'queued',
  'checking',
  'ready',
  'blocked',
  'packing',
  'succeeded',
  'failed',
  'cancelled',
  'interrupted',
])
export const fileSchema = z
  .object({
    id,
    status: z.literal('succeeded'),
    size: n.positive(),
    sha256: digest,
    file_url: str,
    download_name: str,
    product: n,
    count: n.positive(),
  })
  .refine(
    (f) =>
      f.file_url === '/api/v1/studio-batch/delivery-files/' + f.id + '/file' &&
      !/[/\\:\x00-\x1f\x7f]/u.test(f.download_name) &&
      f.download_name.endsWith('.zip'),
  )
const item = z.object({
  candidate_id: id,
  source_sha256: digest,
  number: n.positive(),
  original_index: n.positive(),
  source_width: n.positive(),
  source_height: n.positive(),
  product: n.positive(),
  folder: str,
  sku: str,
  title: str,
  price: str,
  price_check: priceCheck.nullish(),
  final_position: n.positive().nullish(),
  shot: str,
  language: str,
  color: str,
  target: n,
  width: dimension,
  height: dimension,
  filename: str,
  size: n.positive(),
  sha256: digest,
  quality: n.nullable(),
  warnings: warning.array(),
  error: str,
})
const summary = z.object({
  id,
  selection_id: id,
  from_catalog: z.boolean().optional(),
  from_finals: z.boolean().optional(),
  name: str,
  revision: n.positive(),
  status: stage,
  created: str,
  updated: str,
  done: n,
  total: n.positive(),
  products: n,
  image_bytes: n,
  warnings: n,
  price_reviews: n.optional(),
  blocked: n,
  error: str,
  error_code: str,
  settings: settingsSchema,
})
export const jobSchema = summary
  .extend({
    candidate_ids: id.array().min(1).max(1200),
    prices_changed: z.boolean().optional(),
    finals_changed: z.boolean().optional(),
    proof: z.union([str.length(0), digest]),
    items: item.array(),
    compliance: complianceSchema.nullable(),
    files: fileSchema.array(),
  })
  .refine((d) => {
    const targets = d.settings.targets
    const ids = new Set(d.candidate_ids)
    if (
      (d.prices_changed && d.status !== 'ready') ||
      (d.finals_changed && (!d.from_finals || d.status !== 'ready')) ||
      (d.from_finals && !d.from_catalog) ||
      (!d.from_finals && d.items.some(i => i.final_position != null)) ||
      ids.size !== d.candidate_ids.length ||
      d.done > d.total ||
      d.total > 1200 ||
      d.total !== ids.size * targets.length
    )
      return false
    if (['ready', 'blocked', 'packing', 'succeeded'].includes(d.status)) {
      if (!d.proof || !d.compliance || d.items.length !== d.total) return false
      if (d.status !== 'blocked' && (!d.compliance.passed || d.blocked)) return false
      if (d.from_finals) {
        const first = d.items.filter((_, k) => k % targets.length === 0)
        if (!ordered(first.map(i => i.sku), first.map(i => i.final_position))) return false
        let product = 0
        for (const [k,i] of d.items.entries()) {
          const source = Math.floor(k / targets.length)
          const base = first[source]
          if (k % targets.length === 0 && base.final_position === 1) product++
          if (i.candidate_id !== d.candidate_ids[source] || i.target !== k % targets.length ||
            i.sku !== base.sku || i.final_position !== base.final_position || i.product !== product) return false
        }
      }
      const reviews = new Set<string>()
      const checks = new Map<string, string>()
      const slots = new Set<string>()
      const counts = new Map<number, number>()
      let bytes = 0,
        risks = 0
      for (const [k, i] of d.items.entries()) {
        const size = targets[i.target]
        const slot = i.candidate_id + ':' + i.target
        if (
          i.number !== k + 1 ||
          !size ||
          !sameSize(size, i) ||
          !ids.has(i.candidate_id) ||
          slots.has(slot) ||
          i.product > d.products ||
          (d.status !== 'blocked' && i.error)
        )
          return false
        if (i.price_check) {
          const state = i.price_check
          if (state.state === 'archived' || state.current !== i.price.trim()) return false
          if (priceNeedsReview(state)) {
            if (!state.target) return false
            reviews.add(i.candidate_id)
          }
          const encoded = JSON.stringify(state)
          if (checks.has(i.candidate_id) && checks.get(i.candidate_id) !== encoded) return false
          checks.set(i.candidate_id, encoded)
        }
        slots.add(slot)
        bytes += i.size
        risks += Number(!!i.warnings.length)
        counts.set(i.product, (counts.get(i.product) ?? 0) + 1)
      }
      if (
        reviews.size !== (d.price_reviews ?? 0) ||
        (checks.size > 0 && d.items.some((i) => !i.price_check))
      )
        return false
      if (bytes !== d.image_bytes || risks !== d.warnings || counts.size !== d.products)
        return false
      if (d.status === 'succeeded') {
        if (
          d.files.length !== (d.products === 1 ? 1 : d.products + 1) ||
          new Set(d.files.map((f) => f.id)).size !== d.files.length ||
          new Set(d.files.map((f) => f.product)).size !== d.files.length
        )
          return false
        return d.files.every((f, k) =>
          k === 0 ? f.product === 0 && f.count === d.total : counts.get(f.product) === f.count,
        )
      }
    }
    return !d.files.length
  })
export type Summary = z.infer<typeof summary>
export type Delivery = z.infer<typeof jobSchema>
export type ProductFile = z.infer<typeof fileSchema>
export type Item = z.infer<typeof item>
export type Warning = z.infer<typeof warning>
const apiBase = '/studio-batch/deliveries'
export const deliveryApi = {
  list: (offset = 0) =>
    call(
      z.object({ items: summary.array(), more: z.boolean() }),
      apiBase + (offset ? '?offset=' + offset : ''),
    ),
  get: (uid: string) => call(jobSchema, apiBase + '/' + id.parse(uid)),
  create: (
    request_id: string,
    selection_id: string,
    revision: number,
    candidate_ids: string[],
    settings: Settings,
  ) =>
    call(jobSchema, apiBase, 'POST', {
      request_id,
      selection_id,
      revision,
      candidate_ids,
      settings,
    }),
  confirm: (job: Delivery, accept: boolean, prices = false) =>
    call(jobSchema, apiBase + '/' + job.id + '/confirm', 'POST', {
      proof: job.proof,
      confirmed: true,
      accept_warnings: accept,
      ...(job.price_reviews ? { accept_prices: prices } : {}),
    }),
  cancel: (uid: string) => call(jobSchema, apiBase + '/' + id.parse(uid) + '/cancel', 'POST'),
  picture: (uid: string, number: number) =>
    '/api/v1' + apiBase + '/' + id.parse(uid) + '/images/' + number,
  async save(file: ProductFile) {
    const checked = fileSchema.parse(file)
    if (isTauri()) {
      const saved = await invoke<string>('download_selection_export', {
        exportId: checked.id,
        delivery: true,
      }).catch((err) => {
        throw Error(String(err))
      })
      return '已存入下载文件夹 · ' + saved
    }
    const blob = await getBlob(checked.file_url)
    if (blob.size !== checked.size || blob.type.split(';')[0] !== 'application/zip')
      throw Error('文件未下载完整，请重试')
    await download(blob, checked.download_name)
    return '已开始下载 · ' + checked.download_name
  },
}

export const active = (s: Delivery['status']) => ['queued', 'checking', 'packing'].includes(s)
export const stale = (err: unknown) =>
  err instanceof StudioError &&
  [
    'REVISION_CONFLICT',
    'DRAFT_CHANGED',
    'APPROVAL_CHANGED',
    'STALE_APPROVAL',
    'PROOF_CHANGED',
    'CATALOG_STALE',
    'FINAL_STALE',
    'FINAL_ORDER',
    'PRICES_CHANGED',
  ].includes(err.code)
export const uncertain = (err: unknown) => !(err instanceof StudioError) || err.code === 'OFFLINE'
export const resolution = (t: { width: number; height: number }) => t.width + ' × ' + t.height
export const sameSize = (a: Pick<Size, 'width' | 'height'>, b: Pick<Size, 'width' | 'height'>) =>
  a.width === b.width && a.height === b.height
export const skuGroup = (c: SelectionCandidate) =>
  c.sku_id.trim() ? 's:' + c.sku_id.trim() : 'p:' + (c.product_id || c.id)
export const mtime = (s: string) =>
  new Date(s).toLocaleString('zh-CN', {
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  })
export function sizeProblem(t: Size, current: Size[]) {
  if (!specSchema.shape.name.safeParse(t.name).success)
    return '请输入规格名称，最多 24 个字，不含斜杠'
  if (!dimension.safeParse(t.width).success || !dimension.safeParse(t.height).success)
    return '宽、高各填 64 至 4096 的整数'
  if (current.length >= 6) return '一次最多 6 种规格'
  return current.some((s) => sameSize(s, t)) ? '已选相同尺寸' : ''
}
export function frameWarning(src: { width: number; height: number }, target: Size, opt: Settings) {
  const w = target.width / src.width,
    h = target.height / src.height
  const cover = opt.fit === 'cover'
  return [
    ...(cover && w !== h ? ['边缘会裁切'] : []),
    ...((cover ? Math.max(w, h) : Math.min(w, h)) > 1 ? ['会放大像素'] : []),
  ]
}
// The local compositor rounds half-pixels to the nearest even pixel (Python round).
function nearest(n: number) {
  const lo = Math.floor(n)
  return n - lo === 0.5 ? lo + Math.abs(lo % 2) : Math.round(n)
}
export function placement(c: { width: number; height: number }, t: Size, s: Settings) {
  const k = (s.fit === 'cover' ? Math.max : Math.min)(t.width / c.width, t.height / c.height)
  const width = Math.max(1, nearest(c.width * k)),
    height = Math.max(1, nearest(c.height * k))
  return {
    width: (width / t.width) * 100 + '%',
    height: (height / t.height) * 100 + '%',
    left: (nearest((t.width - width) * s.x) / t.width) * 100 + '%',
    top: (nearest((t.height - height) * s.y) / t.height) * 100 + '%',
  }
}

export const presetSchema = z.object({ name: str.min(1).max(32), settings: settingsSchema })
export type Preset = z.infer<typeof presetSchema>
export function presets(): Preset[] {
  try {
    return presetSchema
      .array()
      .max(30)
      .parse(JSON.parse(localStorage.getItem('mira.delivery.sizes') || '[]'))
  } catch {
    return []
  }
}
export function savePresets(items: Preset[]) {
  if (items.length > 30) throw Error('当前窗口最多保存 30 组常用规格')
  localStorage.setItem('mira.delivery.sizes', JSON.stringify(presetSchema.array().parse(items)))
}
export type Start = {
  selection: string
  revision?: number
  ids?: string[]
  settings?: Settings
  focus?: string
}
const draftSchema = z.object({
  revision: n,
  ids: id.array(),
  settings: settingsSchema,
  focus: id,
})
export function planKey(uid: string) {
  return 'mira.delivery.plan.' + uid
}
export function readDraft(uid: string, revision: number) {
  try {
    const parsed = draftSchema.safeParse(JSON.parse(sessionStorage.getItem(planKey(uid)) || 'null'))
    if (parsed.success && parsed.data.revision === revision) return parsed.data
  } catch {
    /* Browser storage is optional. The confirmed history always lives on the server. */
  }
}

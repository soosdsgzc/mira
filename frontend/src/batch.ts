import { z } from 'zod'
import { photoCount, type OtherRole, type Listing } from './story'
import { call, list, output, getBlob, StudioError, validateImage } from './api'
import type { Board } from './recipe'
import { direction } from './document'

const str = z.string(),
  num = z.number()
const copy = z.object({
  brand: str.nullable(),
  headline: str.nullable(),
  selling_point: str.nullable(),
  price: str.nullable(),
})
const board = z.object({
  fill: z.enum(['cover', 'extend', 'solid']),
  x: num,
  y: num,
  zoom: num,
  paper: str,
})
export const recipe = z.object({
  id: str,
  name: str,
  scene_description: str.nullable(),
  mode: z.enum(['draft', 'refine']),
  relight_direction: str,
  relight_intensity: num,
  upscale_target: z.enum(['2K', '4K']),
  channels: z.array(str).min(1),
  texts: copy.nullable(),
  overlay: z.object({
    enabled: z.boolean(),
    ink: str,
    veil: num,
    x: num,
    top: num,
    price_y: num,
    brand_size: num,
    headline_size: num,
    selling_point_size: num,
    price_size: num,
  }),
  boards: z.record(str, board).optional().default({}),
  seed: num.nullable().optional(),
  state: z.record(str, z.unknown()),
})
const hex = str.regex(/^#[0-9a-f]{6}$/i, '请输入六位十六进制颜色')
const identifier = str.regex(/^[a-zA-Z0-9_-]+$/)
const sceneTemplate = z.object({
  id: identifier,
  name: str.min(1),
  description: str,
  category: str,
  scene_description: str.min(1),
  accent: hex,
})
const shot = z.object({
  key: identifier,
  name: str.min(1),
  scene_description: str.min(1),
})
const suiteTemplate = recipe.omit({ state: true, seed: true, scene_description: true }).extend({
  id: identifier,
  name: str.min(1),
  description: str,
  overlay: recipe.shape.overlay.extend({ ink: hex.optional() }),
  shots: z
    .array(shot)
    .min(1)
    .max(3)
    .refine((v) => new Set(v.map((x) => x.key)).size === v.length),
})
const brandInput = z.object({
  brand_name: str.trim().max(120).nullable(),
  slogan: str.trim().max(160).nullable(),
  primary_color: hex,
  text_color: hex,
  price_prefix: str.trim().max(8),
  font_family: z.enum(['pingfang', 'songti']),
})
const logoPath = '/api/v1/brand-kit/logo'
const brandKit = brandInput.extend({
  logo_url: z.literal(logoPath).nullable(),
  updated_at: str.nullable(),
})
export type SceneTemplate = z.infer<typeof sceneTemplate>
export type Suite = z.infer<typeof suiteTemplate>
export type BrandKit = z.infer<typeof brandKit>
export type BrandInput = z.infer<typeof brandInput>
export function brandConfigured(kit?: BrandKit) {
  return (
    !!kit &&
    !!(
      kit.brand_name ||
      kit.slogan ||
      kit.price_prefix ||
      kit.logo_url ||
      kit.font_family !== 'pingfang' ||
      kit.primary_color !== '#a8cff4' ||
      kit.text_color !== '#ffffff'
    )
  )
}
export async function checkLogo(file: File) {
  if (!file.size || file.size > 5 * 1024 * 1024) throw Error('Logo 不能为空或超过 5 MB')
  await validateImage(file)
}
const style = z.object({ key: str, recipe_id: str, recipe_name: str })
const consistency = z.object({
  job_id: str,
  channel_key: str.nullish(),
  style_key: str.nullable().optional(),
  method: str,
  sku_count: num,
  image_count: num,
  score: num.nullable(),
  shared_seed: num.nullable().optional(),
  shared_layout: z.boolean(),
  note: str,
})
export const job = z.object({
  story: z
    .object({
      draft_id: str,
      trial: z.boolean(),
      copies: num.optional(),
      frames: z.array(
        z.object({
          channels: str.array(),
          role: str,
          fallback: z.boolean(),
          method: str,
          reused: z.boolean(),
        }),
      ),
    })
    .nullish(),
  workflow_id: str.nullish(),
  workflow_name: str.nullish(),
  id: str,
  name: str,
  recipe_id: str,
  recipe_name: str,
  status: str,
  created_at: str,
  channels: z.array(str),
  styles: z.array(style).optional().default([]),
  seed: num.nullable().optional(),
  estimated_cost_cny: num,
  total_items: num,
  counts: z.object({
    queued: num,
    running: num,
    paused: num,
    succeeded: num,
    failed: num,
    canceled: num,
  }),
  items: z.array(
    z.object({
      id: str,
      sku_id: str,
      original_filename: str,
      product_name: str.nullish(),
      style_key: str.nullish(),
      style_name: str.nullish(),
      project_id: str,
      task_id: str.nullish(),
      task_status: str.nullish(),
      task_progress: num.nullish(),
      auto_prompt: str.nullish(),
      auto_prompt_en: str.nullish(),
      status: str,
      error_message: str.nullish(),
      error_code: str.nullish(),
      exports: z.array(output),
    }),
  ),
})
const entry = z.object({
  index: num,
  filename: str,
  sku_id: str,
  product_name: str,
  selling_point: str,
  price: str,
})
const quote = z.object({
  mode: z.enum(['api', 'local', 'mock']),
  count: num,
  cost: num,
  remaining: num.nullable(),
})
export type Recipe = z.infer<typeof recipe>
export type Job = z.infer<typeof job>
export type Quote = z.infer<typeof quote> & {
  draft?: { id: string; revision: number }
  suiteNote?: string
  suiteChannels?: string[]
}
export type BoardFit = z.infer<typeof board>
export type Consistency = z.infer<typeof consistency>
type ProductFile = z.infer<typeof entry> & { file: File; facts?: string; listing?: Listing }
export type Entry = ProductFile & { views?: (ProductFile & { role: OtherRole })[] }
export type Command = 'pause' | 'resume' | 'cancel' | 'retry-failed'
export const labels: Record<string, string> = {
  queued: '等待中',
  running: '处理中',
  paused: '已暂停',
  failed: '失败',
  partially_succeeded: '部分完成',
  succeeded: '已完成',
  canceled: '已取消',
  export_pending: '正在导出',
}
export function newBoard(): BoardFit {
  return { fill: 'extend', x: 0.5, y: 0.5, zoom: 1, paper: '#e8e4dc' }
}
const defaultChannels = ['1:1', '3:4', '9:16', '16:9']
export const defaults: Recipe = {
  id: '',
  name: '柔光 · 商品主图',
  scene_description: '浅灰色无缝背景，左上方柔和自然光，保留真实投影',
  mode: 'draft',
  relight_direction: 'top-left',
  relight_intensity: 0.5,
  upscale_target: '2K',
  channels: defaultChannels,
  texts: {
    brand: '',
    headline: '{product_name}',
    selling_point: '{selling_point}',
    price: '{price}',
  },
  overlay: {
    enabled: true,
    ink: '#ffffff',
    veil: 0.18,
    x: 0.075,
    top: 0.09,
    price_y: 0.8,
    brand_size: 3.2,
    headline_size: 6.4,
    selling_point_size: 3.6,
    price_size: 6.4,
  },
  boards: Object.fromEntries(defaultChannels.map((k) => [k, newBoard()])),
  seed: null,
  state: {},
}
export function template(boards: Record<string, Board>) {
  const variables: Record<string, string> = {
    标题: '{product_name}',
    主标题: '{product_name}',
    价格: '{price}',
    卖点: '{selling_point}',
  }
  return Object.fromEntries(
    Object.entries(boards).map(([key, b]) => [
      key,
      {
        ...b,
        caption: b.caption ? '{product_name}' : '',
        items: b.items.map((i) => ({ ...i, text: variables[i.name] ?? i.text })),
      },
    ]),
  )
}
export function prepareRecipe(r: Recipe) {
  // Strip obsolete fields from older saved recipes before sending them to v1.8.
  const { id, ...body } = recipe.parse(r)
  const boards = Object.fromEntries(
    Object.entries(body.boards || {}).filter(([key]) => body.channels.includes(key)),
  )
  if (id) return { ...body, boards }
  const angle = Array.from({ length: 8 }, (_, i) => i * 45).find(
    (a) => direction(a) === r.relight_direction,
  )
  const attached = (r.state.studio as { batchBoards?: Record<string, Board> })?.batchBoards
  const initial = r.channels.find((k) => attached?.[k]) || r.channels[0]
  const studio = {
    asset: '__ASSET__',
    selected: 'a',
    ratio: initial,
    mode: r.mode,
    power: r.relight_intensity * 100,
    angle,
    upscale: r.upscale_target,
  }
  return {
    ...body,
    boards,
    texts: r.overlay.enabled ? r.texts : null,
    state: { ...r.state, studio: { ...(r.state.studio as object), ...studio } },
  }
}
export function displayProduct(row?: Entry) {
  const product = row?.product_name.trim() ?? ''
  return product === row?.filename.replace(/\.[^.]+$/, '').trim() ? '' : product
}
export function renderCopy(
  value: string | null | undefined,
  row?: Entry,
  priceField = false,
  prefix = '',
) {
  let template = value || ''
  const price = row?.price.trim() ?? ''
  if (priceField && template.includes('{price}')) {
    if (!price) return ''
    if (prefix && template.startsWith(prefix) && price.startsWith(prefix))
      template = template.slice(prefix.length)
    if (/^[¥￥]/.test(price)) template = template.replace(/[¥￥]\s*\{price\}/g, '{price}')
  }
  return template
    .replace(
      /\{(product_name|selling_point|sku_id|price)\}/g,
      (_, key: 'product_name' | 'price' | 'selling_point' | 'sku_id') =>
        key === 'product_name' ? displayProduct(row) : (row?.[key].trim() ?? ''),
    )
    .trim()
}
export function retryPlan(j: Job) {
  const eligible = j.items.filter(
    (item) =>
      item.status === 'failed' &&
      item.error_code !== 'COMPLIANCE_BLOCKED' &&
      (!!item.task_status || !!j.story),
  )
  return {
    count: eligible.length,
    generate: eligible.filter((item) => item.task_status === 'failed').length,
    exportOnly: eligible.filter((item) => item.task_status === 'succeeded' || !item.task_status)
      .length,
    blocked: j.items.filter(
      (item) => item.status === 'failed' && item.error_code === 'COMPLIANCE_BLOCKED',
    ).length,
  }
}
export const affordable = (q: Quote) => q.remaining === null || q.remaining + 1e-9 >= q.cost
export const money = (n: number) =>
  '¥' +
  (n === 0
    ? '0.00'
    : (Math.ceil(n * 10000 - 1e-8) / 10000)
        .toFixed(4)
        .replace(/(\.\d{2})0+$/, '$1')
        .replace(/(\.\d{3})0$/, '$1'))
export const working = (j: Job) => ['running', 'queued'].includes(j.status)
export function formFor(files: File[], csv?: File) {
  const data = new FormData()
  if (!files.length || files.length > 30) throw Error('每批请选择 1 到 30 张商品图')
  for (const file of files) {
    if (!file.size || file.size > 20 * 1024 * 1024 || !/[.](png|jpe?g|webp)$/i.test(file.name))
      throw Error('请选择 20 MB 以内的 PNG、JPG 或 WebP 图片')
    data.append('files', file)
  }
  if (csv) {
    if (!/\.csv$/i.test(csv.name) || csv.size > 1000000) throw Error('请选择 1 MB 以内的 CSV 表格')
    data.append('csv_file', csv)
  }
  return data
}
export function csvFor(rows: Entry[]) {
  const keys = ['sku_id', 'filename', 'product_name', 'selling_point', 'price'] as const
  const csv = [
    keys.join(','),
    ...rows.map((row) =>
      keys
        .map(
          (key) =>
            '"' +
            (key === 'filename' ? row.file.name : row[key]).trim().replaceAll('"', '""') +
            '"',
        )
        .join(','),
    ),
  ].join('\r\n')
  return new File([csv], 'products.csv', { type: 'text/csv' })
}
export function appendRows(rows: Entry[], added: Entry[]) {
  if (photoCount(rows) + photoCount(added) > 30) throw Error('每批最多 30 张商品图')
  const used = new Set(rows.map((r) => r.sku_id.trim().toLowerCase()))
  const merged = [...rows]
  for (const row of added) {
    const base = row.sku_id.trim()
    let sku = base
    for (let i = 2; used.has(sku.toLowerCase()); i++) {
      const suffix = '_' + i
      sku =
        Array.from(base)
          .slice(0, 64 - suffix.length)
          .join('') + suffix
    }
    used.add(sku.toLowerCase())
    merged.push({ ...row, sku_id: sku })
  }
  return merged.map((row, index) => ({ ...row, index }))
}
export function validateRows(rows: Entry[]) {
  const seen = new Set<string>()
  for (const r of rows) {
    const key = r.sku_id.trim().toLowerCase()
    if (!key || !r.product_name.trim()) throw Error('请补全 SKU 编号和商品名')
    if (seen.has(key)) throw Error('SKU 编号重复，请核对后再提交')
    seen.add(key)
  }
}
const recipes = '/batch-recipes',
  jobs = '/batch-jobs'
export const batchApi = {
  sceneTemplates: () => list(sceneTemplate, '/scene-templates'),
  suiteTemplates: () => list(suiteTemplate, '/suite-templates'),
  brandKit: () => call(brandKit, '/brand-kit'),
  saveBrandKit: (kit: BrandInput) => call(brandKit, '/brand-kit', 'PUT', brandInput.parse(kit)),
  async uploadBrandLogo(file: File) {
    await checkLogo(file)
    const data = new FormData()
    data.append('file', file)
    return call(brandKit, '/brand-kit/logo', 'POST', data)
  },
  deleteBrandLogo: () => call(brandKit, '/brand-kit/logo', 'DELETE'),
  async logoBlob() {
    const blob = await getBlob(logoPath)
    return blob.slice(0, blob.size, 'image/png')
  },
  recipes: () => list(recipe, recipes),
  jobs: () => list(job, jobs),
  job: (id: string) => call(job, jobs + '/' + id),
  command: (id: string, action: Command) => call(job, jobs + '/' + id + '/' + action, 'POST'),
  consistency: (id: string, styleKey?: string) =>
    call(
      consistency,
      jobs +
        '/' +
        id +
        '/consistency' +
        (styleKey ? '?style_key=' + encodeURIComponent(styleKey) : ''),
    ),
  save: (data: Recipe) => call(recipe, recipes, 'POST', prepareRecipe(data)),
  remove: (id: string) =>
    call(z.object({ deleted: z.literal(true) }), recipes + '/' + id, 'DELETE'),
  quote: (count: number) => call(quote, '/studio-batch/quote/' + count),
  async inspect(files: File[], csv?: File, proof?: (Recipe | Suite)[]) {
    const form = formFor(files, csv)
    if (proof)
      form.append(
        'proof',
        JSON.stringify(proof.map((p) => (p.overlay.enabled ? p.texts || {} : null))),
      )
    const data = await call(
      z.object({ items: z.array(entry) }),
      '/studio-batch/inspect',
      'POST',
      form,
    )
    return data.items.map((r) => ({ ...r, file: files[r.index] }))
  },
  async submit(
    name: string,
    recipe: Recipe | Suite,
    rows: Entry[],
    approved: Quote,
    styles: Recipe[] = [],
  ) {
    validateRows(rows)
    const suite = 'shots' in recipe ? suiteTemplate.parse(recipe) : undefined
    if (suite && styles.length) throw Error('套图不能与配方同时提交')
    const styleIds = suite ? [] : (styles.length ? styles : [recipe]).map((r) => r.id)
    if (
      !suite &&
      (styleIds.some((id) => !id) ||
        styleIds.length > 3 ||
        new Set(styleIds).size !== styleIds.length)
    )
      throw Error('请选择 1 到 3 个不同的已保存配方作为风格')
    const expected = rows.length * (suite?.shots.length ?? styleIds.length)
    const data = formFor(
      rows.map((r) => r.file),
      csvFor(rows),
    )
    const fresh = await batchApi.quote(expected)
    if (
      !recipe.id ||
      !name.trim() ||
      fresh.count !== expected ||
      fresh.count !== approved.count ||
      fresh.mode !== approved.mode ||
      fresh.cost !== approved.cost ||
      !affordable(fresh)
    )
      throw new StudioError('BUDGET_EXCEEDED', '费用或可用预算已变化，请重新核对')
    data.append('name', name.trim())
    if (approved.draft) {
      data.append('draft_id', approved.draft.id)
      data.append('draft_revision', String(approved.draft.revision))
    }
    if (suite) {
      data.append('suite_id', suite.id)
      if (approved.suiteNote) data.append('suite_note', approved.suiteNote)
      for (const key of approved.suiteChannels ?? []) data.append('suite_channels', key)
    } else {
      data.append('recipe_id', styleIds[0])
      for (const styleId of styleIds) data.append('recipe_ids', styleId)
    }
    data.append('confirmed', 'true')
    return call(job, jobs, 'POST', data)
  },
}

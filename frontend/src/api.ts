import { z } from 'zod'
import { invoke, isTauri } from '@tauri-apps/api/core'

const text = z.string(),
  num = z.number(),
  flag = z.boolean()
const row = z.object({ id: text, created_at: text })
const image = row.extend({ width: num, height: num })
const project = row.extend({
  name: text,
  sku_code: text.nullish(),
  current_version_id: text.nullish(),
  updated_at: text,
})
const asset = image.extend({
  original_filename: text,
  preview_url: text,
  media_type: text.optional(),
})
const layer = row.extend({
  layer_type: text,
  name: text,
  visible: flag,
  locked: flag,
  text_content: text.nullish(),
  mask_url: text.nullish(),
  asset_id: text.nullish(),
})
const unit = num.min(0).max(1)
const matte = z
  .object({
    method: z.enum(['alpha', 'solid', 'whole']),
    bounds: z.tuple([unit, unit, unit, unit]),
    mask: text
      .max(6_000_000)
      .regex(/^[A-Za-z0-9+/]+={0,2}$/)
      .nullable(),
  })
  .refine(
    ({ method, bounds: [l, t, r, b], mask }) => l < r && t < b && (method === 'solid') === !!mask,
  )
const trialSettings = z.object({
  channel_key: z.enum(['1:1', '3:4', '9:16', '16:9']),
  scene: z.enum(['ice', 'stone', 'rouge', 'pearl', 'white']),
  scale: num.min(0.5).max(1.25),
  x: unit,
  y: unit,
  shadow: flag,
  keep: flag,
})
export type TrialSettings = z.infer<typeof trialSettings>
export type TrialDraft = { options: TrialSettings; image: Blob }
const repairBox = z.object({ x: num, y: num, w: num, h: num })
const trialGeometry = z.object({
  trial_version_id: text.optional(),
  source_asset_id: text.nullish(),
  canvas_width: num,
  canvas_height: num,
  trial_canvas: z.tuple([num, num]),
  crop: z.tuple([num, num]),
  cut_size: z.tuple([num, num]),
  keep: flag,
  factor: num,
  left: num,
  top: num,
  photo_size: z.tuple([num, num]),
  scale: num,
  x: num,
  y: num,
})
export type TrialGeometry = z.infer<typeof trialGeometry>
const repairAlignment = z.object({
  mode: z.enum(['auto', 'manual', 'trial', 'unmapped']),
  applied: flag,
  dx: num,
  dy: num,
  margin_px: num,
})
const version = image.extend({
  parent_version_id: text.nullish(),
  file_url: text,
  kind: text,
  is_current: flag,
  meta: z
    .object({
      mock: flag.optional(),
      adapter: text.optional(),
      source_asset_id: text.nullish(),
      trial: trialSettings.optional(),
      studio_scene: text.optional(),
      repair: z
        .object({
          repair_id: text.optional(),
          request_id: text.optional(),
          preview_id: text.optional(),
          params_hash: text.optional(),
          reference_asset_id: text.nullish(),
          target_version_id: text.nullish(),
          target_asset_id: text.nullish(),
          parent_version_id: text.nullish(),
          target_width: num.optional(),
          target_height: num.optional(),
          reference_width: num.optional(),
          reference_height: num.optional(),
          feather_px: num.optional(),
          align: text.optional(),
          target: repairBox.optional(),
          source: repairBox.optional(),
          effective_source: repairBox.optional(),
          target_pixels: z.array(num).optional(),
          source_pixels: z.array(num).optional(),
          trial_geometry: trialGeometry.nullish(),
          alignment: repairAlignment.optional(),
          notes: z.array(text).optional(),
          created_at: text.optional(),
        })
        .nullish(),
    })
    .nullish(),
})
const repairPreview = z.object({
  preview_id: text,
  project_id: text,
  target_version_id: text.nullish(),
  target_asset_id: text.nullish(),
  reference_asset_id: text,
  width: num,
  height: num,
  target: repairBox,
  source: repairBox,
  effective_source: repairBox,
  target_pixels: z.tuple([num, num, num, num]),
  source_pixels: z.tuple([num, num, num, num]),
  feather_px: num,
  align: z.enum(['auto', 'manual']),
  alignment: repairAlignment,
  params_hash: text,
  preview_url: text,
  expires_at: text,
  notes: z.array(text),
})
const repair = z.object({
  repair_id: text,
  request_id: text,
  preview_id: text,
  params_hash: text,
  version_id: text,
  parent_version_id: text.nullish(),
  target_version_id: text.nullish(),
  target_asset_id: text.nullish(),
  reference_asset_id: text,
  width: num,
  height: num,
  file_url: text,
  created_at: text,
  params: z.record(text, z.unknown()),
  idempotent: flag,
  version: version.nullish(),
})
const sourceMappingRepair = z.object({
  repair_id: text,
  reference_asset_id: text,
  target: repairBox,
  source: repairBox,
  effective_source: repairBox,
  target_pixels: z.array(num),
  source_pixels: z.array(num),
  trial_geometry: trialGeometry.nullish(),
})
const sourceMapping = z.object({
  version_id: text,
  kind: z.enum(['trial', 'repair', 'other']),
  reference_asset_id: text.nullish(),
  trial_source_asset_id: text.nullish(),
  trial_geometry: trialGeometry.nullish(),
  trial_error: text.nullish(),
  repairs: z.array(sourceMappingRepair),
})
export type SourceMapping = z.infer<typeof sourceMapping>
export type SourceMappingRepair = z.infer<typeof sourceMappingRepair>
export const output = image.extend({
  filename: text,
  channel_key: text,
  file_url: text,
  version_id: text,
})
const step = z.object({
  tool_name: text,
  status: text,
  output: z.record(text, z.unknown()).nullish(),
})
const task = row.extend({
  type: text,
  progress: num,
  status: text,
  pause_requested: flag,
  steps: z.array(step),
  error_message: text.nullish(),
  payload: z.record(text, z.unknown()),
})
const canvas = z.object({ revision: num, state: z.record(text, z.unknown()) })
const models = z.object({
  mode: z.enum(['api', 'local', 'mock']),
  ready: flag,
  api_models: z.record(text, text),
  blocked_reasons: z.array(text),
})
const usage = z.object({
  spent_cny: num,
  budget_cny: num,
  budget_exceeded: flag,
  counts: z.object({ image_units: num, vlm_calls: num }),
})
const hardware = z.object({ chip: text, total_memory_gb: num, disk_free_gb: num })
const channel = z.object({ key: text, label: text, width: num, height: num })
const check = z.object({ passed: flag, hits: z.array(z.object({ term: text, suggestion: text })) })
export type Project = z.infer<typeof project>
export type Asset = z.infer<typeof asset>
export type Layer = z.infer<typeof layer>
export type Version = z.infer<typeof version>
export type RepairPreview = z.infer<typeof repairPreview>
export type RepairResult = z.infer<typeof repair>
export type RepairAlignment = z.infer<typeof repairAlignment>
export type Output = z.infer<typeof output>
export type Task = z.infer<typeof task>
export type Channel = z.infer<typeof channel>
export type Models = z.infer<typeof models>
export type Service = Awaited<ReturnType<typeof api.service>>
export type Catalog = Awaited<ReturnType<typeof api.catalog>>

export class StudioError extends Error {
  constructor(
    public code: string,
    message: string,
    public status?: number,
  ) {
    super(message)
  }
}
function problem(body: string, status?: number) {
  try {
    const { error } = JSON.parse(body)
    if (typeof error?.message === 'string')
      return new StudioError(error.code, error.message, status)
  } catch {
    /* No structured response during startup. */
  }
  return new StudioError('OFFLINE', '本机服务暂时无法连接', status)
}
export function pathGuard(url: string) {
  if (/^\/api\/v1\/studio-batch\/series\/projects\?plan=[a-f0-9]{32}$/.test(url)) return url
  if (/^\/api\/v1\/studio-batch\/launch\/(runs|packages)\?plan=[a-f0-9]{32}$/.test(url)) return url
  if (/^\/api\/v1\/studio-batch\/launch\/packages\/[a-f0-9]{32}\/sample\?index=\d{1,4}$/.test(url)) return url
  if (/^\/api\/v1\/studio-batch\/launch\/schemes\/[a-f0-9]{32}\/products\/[a-f0-9]{32}\/(page|copy|version)\/[a-f0-9]{32}\?revision=[1-9]\d{0,9}$/.test(url)) return url
  if (/^\/api\/v1\/studio-batch\/catalog\/finals\/[0-9a-f]{32}\?offset=\d{1,8}&limit=40$/.test(url)) return url
  if (/^\/api\/v1\/studio-batch\/catalog\/products\/[0-9a-f]{32}\?(?:include_profiles=true&)?shots=\d{1,8}&deliveries=\d{1,8}&matches=\d{1,8}$/.test(url)) return url
  if (/^\/api\/v1\/studio-batch\/deliveries\?offset=[0-9]{1,8}$/.test(url)) return url
  if (!/^\/api\/v1\/[a-zA-Z0-9_/-]+(\?style_key=[a-zA-Z0-9_-]+)?$/.test(url))
    throw new StudioError('URL', '文件地址无效')
  return url
}
async function transport(url: string, method = 'GET', payload?: unknown) {
  pathGuard(url)
  const body = payload instanceof FormData ? payload : JSON.stringify(payload)
  const headers: Record<string, string> = { 'X-Studio': '1' }
  if (typeof body === 'string') headers['Content-Type'] = 'application/json'
  if (isTauri()) {
    const built = new Response(body, { headers })
    const bytes = await invoke<ArrayBuffer>(
      'local_api',
      new Uint8Array(await built.arrayBuffer()),
      {
        headers: {
          'x-studio-method': method,
          'x-studio-path': url,
          'x-studio-type': built.headers.get('Content-Type') || '',
        },
      },
    ).catch((e) => {
      throw problem(String(e))
    })
    return new Response(bytes)
  }
  const res = await fetch(url, {
    method,
    headers,
    body,
    // A small canvas write can finish even if pagehide interrupts the debounced save.
    keepalive:
      method === 'PUT' &&
      (url.endsWith('/canvas') ||
        url.includes('/studio-batch/drafts/') ||
        url.includes('/studio-batch/pages/')) &&
      typeof body === 'string' &&
      new TextEncoder().encode(body).byteLength < 64 * 1024,
    signal: AbortSignal.timeout(url.includes('batch') || url.includes('/repairs') ? 120000 : 35000),
    redirect: 'error',
  }).catch(() => {
    throw problem('')
  })
  if (!res.ok) throw problem(await res.text(), res.status)
  return res
}
export async function getBlob(url: string) {
  const blob = await (await transport(url)).blob()
  if (!blob.size) throw Error('图片文件为空')
  return blob
}
export async function call<T>(schema: z.ZodType<T>, url: string, method = 'GET', body?: unknown) {
  const data = schema.safeParse(await (await transport('/api/v1' + url, method, body)).json())
  if (!data.success) throw Error('服务返回数据不完整，请重新载入')
  return data.data
}
export const list = async <T>(schema: z.ZodType<T>, url: string) =>
  (await call(z.object({ items: z.array(schema) }), url)).items
const root = (id: string) => '/projects/' + id
export const api = {
  async service() {
    const [model, device, channels, spending] = await Promise.all([
      call(models, '/models'),
      call(hardware, '/hardware'),
      call(z.object({ channels: z.array(channel) }), '/meta/channels'),
      call(usage, '/usage').catch((e) => {
        if (e.code !== 'NOT_FOUND') throw e
        return null
      }),
    ])
    return { model, device, channels: channels.channels, spending }
  },
  projects: () => list(project, '/projects'),
  create: (name: string, sku_code?: string) =>
    call(project, '/projects', 'POST', { name, sku_code }),
  rename: (id: string, name: string) => call(project, root(id), 'PATCH', { name }),
  async catalog(id: string) {
    const path = root(id)
    const [info, assets, layers, versions, exports] = await Promise.all([
      call(project, path),
      list(asset, path + '/assets'),
      list(layer, path + '/layers'),
      list(version, path + '/versions'),
      list(output, path + '/exports'),
    ])
    return { info, assets, layers, versions, exports }
  },
  canvas: (id: string) => call(canvas, root(id) + '/canvas'),
  save: (id: string, base_revision: number, state: unknown) =>
    call(canvas, root(id) + '/canvas', 'PUT', { schema_version: 1, base_revision, state }),
  async upload(id: string, file: File) {
    const form = new FormData()
    form.append('file', file)
    return call(asset, root(id) + '/assets', 'POST', form)
  },
  async subject(file: File) {
    const data = new FormData()
    data.append('file', file)
    return call(matte, '/studio-trial/subject', 'POST', data)
  },
  async saveTrial(id: string, assetId: string, draft: TrialDraft) {
    const data = new FormData()
    data.append(
      'spec',
      JSON.stringify({ ...trialSettings.parse(draft.options), asset_id: assetId }),
    )
    data.append('file', draft.image, 'trial.png')
    return call(version, root(id) + '/trial-versions', 'POST', data)
  },
  layer: (id: string, body: Partial<Layer>, target?: string) =>
    call(
      layer,
      root(id) + '/layers' + (target ? '/' + target : ''),
      target ? 'PATCH' : 'POST',
      body,
    ),
  activate: (id: string, v: string) =>
    call(version, root(id) + '/versions/' + v + '/activate', 'POST'),
  tasks: (id: string) => list(task, root(id) + '/tasks'),
  submit: (id: string, type: string, payload: unknown) =>
    call(task, root(id) + '/tasks', 'POST', { type, priority: 'P1', payload }),
  command: (id: string, action: string) => call(task, '/tasks/' + id + '/' + action, 'POST'),
  repairPreview: (id: string, body: unknown) =>
    call(repairPreview, root(id) + '/repairs/preview', 'POST', body),
  repairPreviewInfo: (id: string, previewId: string) =>
    call(repairPreview, root(id) + '/repairs/previews/' + previewId),
  repairPreviewCancel: (id: string, previewId: string) =>
    call(z.object({ removed: flag }), root(id) + '/repairs/previews/' + previewId, 'DELETE'),
  repairApply: (id: string, body: unknown) => call(repair, root(id) + '/repairs', 'POST', body),
  repairSourceMapping: (id: string, versionId: string) =>
    call(sourceMapping, root(id) + '/repairs/source-mapping/' + versionId),
  repairs: (id: string) => list(repair, root(id) + '/repairs'),
  check: (id: string, version_id: string | undefined, texts: string[]) =>
    call(check, root(id) + '/compliance/check', 'POST', { version_id, texts }),
  checkSample: (texts: string[]) => call(check, '/layout-check', 'POST', { texts }),
  export: async (
    id: string,
    version_id: string | undefined,
    channel_key: string,
    texts: string[],
    confirm_overwrite = false,
    drawing?: { asset_id?: string; render: () => Promise<Blob> },
  ) => {
    const spec = { version_id, channel_key, confirmed: true, texts, confirm_overwrite }
    if (!drawing) return call(output, root(id) + '/exports', 'POST', spec)
    const body = new FormData()
    body.append('file', await drawing.render(), 'board.png')
    body.append('spec', JSON.stringify({ ...spec, asset_id: drawing.asset_id }))
    return call(output, root(id) + '/layout-exports', 'POST', body)
  },
}
export async function validateImage(file: File) {
  if (!file.size || file.size > 20 * 1024 * 1024) throw Error('图片为空或超过 20 MB')
  if (!/^image\/(png|jpeg|webp)$/.test(file.type) || !/\.(png|jpe?g|webp)$/i.test(file.name))
    throw Error('请选择 JPG、PNG 或 WebP 静态图片')
  const bmp = await createImageBitmap(file).catch(() => {
    throw Error('无法解码这张图片，请换一张')
  })
  bmp.close()
}

export async function download(blob: Blob, name: string) {
  if (isTauri()) {
    const saved = await invoke<string>('save_png', new Uint8Array(await blob.arrayBuffer()), {
      headers: { 'x-studio-filename': encodeURIComponent(name) },
    }).catch((e) => {
      throw Error(String(e))
    })
    return '已存到下载文件夹 · ' + saved
  }
  const object = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = object
  a.download = name
  a.click()
  setTimeout(() => URL.revokeObjectURL(object), 30000)
  return '已开始下载 · ' + name
}

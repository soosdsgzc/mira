import { initialLayers, ratio, toneSchema } from './layout'
import { editionSchema } from './recipe'
import { useEffect, useRef, useState } from 'react'
import { z } from 'zod'
import { api, StudioError, type Asset, type Version, type Task } from './api'

const point = z.object({ x: z.number(), y: z.number() })
export const origin = { x: 0, y: 0 }
export const layout = { zoom: 1, pan: origin, a: origin, b: origin }
export const light = { angle: 45, power: 65, soft: 40 }
const schema = z.object({
  ratios: z.object({ a: ratio, b: ratio }).optional(),
  pair: z.boolean().optional(),
  snap: z.boolean().default(true),
  chat: z.boolean().optional(),
  draft: z
    .object({
      id: z.string(),
      side: z.enum(['a', 'b']),
      ratio,
      local: z.boolean(),
      prompt: z.string().max(2000),
    })
    .optional(),
  preview: z
    .object({
      id: z.string(),
      side: z.enum(['a', 'b']),
      ratio,
      tone: toneSchema,
      prompt: z.string().max(2000),
    })
    .optional(),
  editions: z.record(z.string(), editionSchema),
  zoom: z.number().min(0.15).max(5),
  pan: point,
  a: point,
  b: point,
  selected: z.enum(['a', 'b']),
  asset: z.string(),
  ref: z.string(),
  prompt: z.string().max(2000),
  mode: z.enum(['draft', 'refine']),
  ratio: z.enum(['1:1', '3:4', '9:16', '16:9']),
  angle: z.number(),
  power: z.number(),
  soft: z.number(),
  upscale: z.enum(['2K', '4K']),
  opacity: z.number(),
  blend: z.enum(['normal', 'multiply', 'screen']),
  hidden: z.array(z.string()),
  left: z.string(),
  right: z.string(),
  guide: z.boolean(),
  previewLight: z.boolean(),
})
export type Doc = z.infer<typeof schema>
export type Delta = Partial<Doc>
const initial: Doc = {
  editions: {},
  snap: true,
  chat: false,
  ...layout,
  ...light,
  selected: 'b',
  asset: '',
  ref: '',
  prompt: '',
  mode: 'draft',
  ratio: '1:1',
  upscale: '2K',
  opacity: 100,
  blend: 'normal',
  hidden: [],
  left: '',
  right: '',
  guide: false,
  previewLight: false,
}
export function readState(raw: unknown, demo = false) {
  // The server substitutes __ASSET__ in values only. Bind the layout after resolving the new asset.
  const batch = z
    .object({ asset: z.string(), batchBoards: editionSchema.shape.boards.unwrap() })
    .safeParse(raw)
  if (batch.success) {
    raw = {
      ...schema.partial().parse(raw),
      editions: { [batch.data.asset]: { boards: batch.data.batchBoards } },
    }
  }
  return schema.parse({
    ...initial,
    ...(demo
      ? {
          prompt: '保留瓶身，让水面的光影更柔和',
          chat: true,
          ratio: '9:16',
          ratios: { a: '1:1', b: '9:16' },
          draft: {
            id: 'example3',
            ratio: '9:16',
            side: 'b',
            local: false,
            prompt: '把反光再压低一点，保留水纹。',
          },
          editions: Object.fromEntries(
            [false, true].map((blue) => [
              blue ? 'example3' : 'example1',
              editionSchema.parse({
                boards: blue
                  ? { '9:16': { zoom: 1.32, y: 0.578, items: initialLayers(true), veil: 'blue' } }
                  : {
                      '1:1': { x: 0.745, zoom: 1.035, items: initialLayers(false), veil: 'cream' },
                    },
                zones: [
                  { id: 'logo', name: '品牌标识', x: 0.427, y: 0.509, w: 0.16, h: 0.076 },
                  { id: 'base', name: '瓶底细节', x: 0.41, y: 0.757, w: 0.19, h: 0.047 },
                ],
              }),
            ]),
          ),
        }
      : {}),
    ...schema.partial().parse(raw),
  })
}
export const active = (task: Task) =>
  !['failed', 'succeeded', 'canceled', 'paused'].includes(task.status)
export const names: Record<string, string> = {
  trial: '本机试拍',
  draft: '草图',
  refine: '精修',
  relight: '光影',
  upscale: '超分',
  pipeline: '单图生成',
  extract_product_mask: '智能抠图',
  analyze_product_image: '识图写词',
  generate_product_image: '生成主图',
  relight_image: '光影融合',
  upscale_image: '超分放大',
  check_compliance: '文案检查',
  repair: '原图修复',
}
export const direction = (angle: number) =>
  ['top', 'top-right', 'right', 'bottom-right', 'bottom', 'bottom-left', 'left', 'top-left'][
    Math.round(angle / 45) % 8
  ]
export const labelDirection = (angle: number) =>
  ['正上', '右上', '正右', '右下', '正下', '左下', '正左', '左上'][Math.round(angle / 45) % 8]
export type Picture = {
  id: string
  name: string
  width: number
  height: number
  url: string
  version?: Version
  asset?: Asset
  side?: 'left' | 'right'
  filter?: string
}
export const samples: Picture[] = ['柔灰', '晨光', '浅湾', '水影'].map((name, i) => ({
  name,
  id: 'example' + i,
  width: 887,
  height: 887,
  url: '/lune.png',
  side: i < 2 ? 'left' : 'right',
  filter: [
    'grayscale(1) contrast(.74) brightness(1.14)',
    '',
    'saturate(.68) brightness(1.22) contrast(.72)',
    'hue-rotate(22deg) saturate(.79) brightness(.93)',
  ][i],
}))
export const fromVersion = (v: Version, i: number): Picture => ({
  ...v,
  url: v.file_url,
  name: (names[v.kind] || v.kind) + ' · V' + String(i).padStart(2, '0'),
  version: v,
})
export const fromAsset = (v: Asset): Picture => ({
  ...v,
  url: v.preview_url,
  name: v.original_filename,
  asset: v,
})
export const clamp = (x: number, min: number, max: number) => Math.min(max, Math.max(min, x))
export function payload(doc: Doc, asset_id: string, type: string, version_id?: string) {
  if (type === 'relight_image')
    return { version_id, light_direction: direction(doc.angle), intensity: doc.power / 100 }
  if (type === 'upscale_image') return { version_id, target: doc.upscale }
  if (type === 'extract_product_mask') return { asset_id }
  if (type === 'analyze_product_image')
    return { asset_id, scene_description: doc.prompt.slice(0, 500) || undefined }
  return {
    asset_id,
    reference_asset_id: doc.ref || undefined,
    mode: doc.mode,
    prompt: doc.prompt.trim() || undefined,
    relight_direction: direction(doc.angle),
    relight_intensity: doc.power / 100,
    upscale_target: doc.upscale,
  }
}
export async function sampleFile(pic: Picture) {
  const img = new Image()
  img.src = '/lune.png'
  await img.decode()
  const canvas = document.createElement('canvas')
  canvas.width = canvas.height = 887
  const ctx = canvas.getContext('2d')!
  ctx.filter = pic.filter || 'none'
  ctx.drawImage(img, pic.side === 'left' ? 0 : 887, 0, 887, 887, 0, 0, 887, 887)
  const blob = await new Promise<Blob>((ok, err) =>
    canvas.toBlob((b) => (b ? ok(b) : err(Error('示例读取失败'))), 'image/png'),
  )
  return new File([blob], 'LUNE-' + pic.name + '.png', { type: 'image/png' })
}

type Snapshot = { revision: number; state: Record<string, unknown> }
const draftSchema = z.object({ base: z.number().int().nonnegative(), doc: schema })
const draftKey = (id: string) => 'studio.draft.' + id
type Status = '已保存' | '示例' | '保存中' | '版本冲突' | '未保存' | '草稿已恢复'
export class Writer {
  pending?: Doc
  current: Doc
  status: Status
  private active?: Promise<void>
  private timer?: ReturnType<typeof setTimeout>
  private revision: number
  private storedDraft?: string
  private other: Record<string, unknown>
  private id: string
  private notify: (s: Status) => void
  constructor(id: string, snapshot: Snapshot, notify: (s: Status) => void) {
    this.id = id
    this.revision = snapshot.revision
    this.other = snapshot.state
    this.notify = notify
    this.status = id ? '已保存' : '示例'
    this.current = readState(snapshot.state.studio ?? {}, !id)
    if (!id) return
    let raw: string | null
    try {
      raw = localStorage.getItem(draftKey(id))
    } catch {
      return
    }
    if (raw === null) return
    this.storedDraft = raw
    try {
      const draft = draftSchema.parse(JSON.parse(raw))
      if (
        this.revision !== draft.base &&
        JSON.stringify(this.current) === JSON.stringify(draft.doc)
      ) {
        // The previous tab's keepalive write finished after it closed.
        this.removeDraft()
        return
      }
      this.pending = this.current = draft.doc
      this.status = this.revision === draft.base ? '草稿已恢复' : '版本冲突'
    } catch {
      this.removeDraft()
    }
  }
  private removeDraft() {
    try {
      // A second window may have backed up a newer draft during our request.
      const key = draftKey(this.id)
      if (this.storedDraft !== undefined && localStorage.getItem(key) === this.storedDraft)
        localStorage.removeItem(key)
      this.storedDraft = undefined
    } catch {
      // A storage policy must not turn a saved server document into an unsavable draft.
    }
  }
  get revisionNumber() {
    return this.revision
  }
  private set(status: Status) {
    this.status = status
    this.notify(status)
  }
  private backup() {
    try {
      const raw = JSON.stringify({ base: this.revision, doc: this.current })
      localStorage.setItem(draftKey(this.id), raw)
      this.storedDraft = raw
    } catch {
      if (this.status !== '版本冲突') this.set('未保存')
    }
  }
  queue(doc: Doc) {
    this.current = doc
    if (!this.id) return
    this.pending = doc
    this.backup()
    if (this.status === '版本冲突') return
    this.set('保存中')
    clearTimeout(this.timer)
    this.timer = setTimeout(() => void this.flush(), 300)
  }
  async flush(): Promise<void> {
    if (this.status === '版本冲突') return
    if (this.active) {
      await this.active
      if (this.pending && this.status === '保存中') return this.flush()
      return
    }
    if (!this.pending) return
    const saving = this.pending
    this.active = (async () => {
      try {
        const saved = await api.save(this.id, this.revision, { ...this.other, studio: saving })
        this.revision = saved.revision
        if (saving === this.pending) {
          this.pending = undefined
          this.removeDraft()
          this.set('已保存')
        } else this.backup()
      } catch (e) {
        if (e instanceof StudioError && e.code === 'REVISION_CONFLICT') {
          this.set('版本冲突')
        } else this.set('未保存')
      } finally {
        this.active = undefined
      }
    })()
    await this.active
    if (this.pending && saving !== this.pending && this.status === '保存中') await this.flush()
  }
  async resolve(useLocal: boolean) {
    const latest = await api.canvas(this.id)
    const next = useLocal ? this.current : readState(latest.state.studio ?? {})
    this.revision = latest.revision
    this.other = latest.state
    if (useLocal) {
      this.set('保存中')
      this.queue(this.current)
      await this.flush()
    } else {
      clearTimeout(this.timer)
      this.current = next
      this.pending = undefined
      this.removeDraft()
      this.set('已保存')
    }
  }
}
export function useDocument(id: string, snapshot: Snapshot) {
  const [status, notify] = useState<Status>()
  const [writer] = useState(() => new Writer(id, snapshot, notify))
  const [doc, set] = useState(writer.current)
  const past = useRef<Doc[]>([]),
    future = useRef<Doc[]>([])
  const last = useRef({ tag: '', time: 0 })
  useEffect(() => {
    const save = () => void writer.flush()
    if (writer.status === '草稿已恢复') save()
    window.addEventListener('pagehide', save)
    return () => {
      window.removeEventListener('pagehide', save)
      save()
    }
  }, [writer])
  async function resolveConflict(local: boolean) {
    await writer.resolve(local)
    if (!local) {
      past.current = []
      future.current = []
      last.current = { tag: '', time: 0 }
      set(writer.current)
    }
  }
  const apply = (next: Doc) => {
    writer.queue(next)
    set(next)
  }
  const edit = (delta: Delta, tag = '') => {
    const prev = writer.current
    if (tag !== 'silent') {
      if (!tag || tag !== last.current.tag || Date.now() - last.current.time > 450)
        past.current = [...past.current.slice(-59), prev]
      last.current = { tag, time: Date.now() }
      future.current = []
    }
    const next = { ...prev, ...delta }
    if (next.ratios && delta.selected && !delta.ratio) next.ratio = next.ratios[delta.selected]
    if (delta.preview === undefined && next.preview && delta.editions) {
      const pid = next.preview.id
      if (prev.editions[pid]?.strokes !== next.editions[pid]?.strokes) next.preview = undefined
    }
    // Approval belongs to a particular source composition, never to the project as a whole.
    if (delta.editions) {
      for (const [key, e] of Object.entries(delta.editions)) {
        const old = prev.editions[key]
        const boardChanged =
          old &&
          Object.entries(e.boards).some(([r, b]) => {
            const before = old.boards[r]
            return (
              before?.tone !== b.tone ||
              before?.backdrop !== b.backdrop ||
              before?.light !== b.light
            )
          })
        if (
          old &&
          old !== e &&
          e.zones.some((z) => z.checked) &&
          (boardChanged ||
            (
              [
                'candidate',
                'baseMask',
                'protect',
                'restore',
                'scene',
                'edge',
                'contract',
                'strokes',
                'feather',
                'strength',
                'cut',
                'tone',
                'ambient',
                'reflection',
                'shade',
              ] as const
            ).some((k) => old[k] !== e[k]))
        ) {
          next.editions = {
            ...next.editions,
            [key]: { ...e, zones: e.zones.map((z) => ({ ...z, checked: false })) },
          }
        }
      }
    }
    if (next.pair && next.ratios && next.ratios.a === next.ratios.b) {
      const other = next.selected === 'b' ? 'a' : 'b'
      const spare = prev.ratios?.[next.selected]
      next.ratios = {
        ...next.ratios,
        [other]: spare && spare !== next.ratio ? spare : next.ratio === '1:1' ? '9:16' : '1:1',
      }
    }
    apply(next)
  }
  const undo = (redo = false) => {
    const [a, b] = redo ? [future, past] : [past, future]
    const next = a.current.pop()
    if (next) {
      b.current.push(writer.current)
      last.current.tag = ''
      apply(next)
    }
  }
  return {
    doc,
    edit,
    undo,
    resolveConflict,
    writer,
    status: status ?? writer.status,
    canUndo: !!past.current.length,
    canRedo: !!future.current.length,
  }
}

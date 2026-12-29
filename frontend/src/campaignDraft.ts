import {
  languages,
  workspaceSchema,
  type Campaign,
  type Change,
  type Frame,
  type LanguageEdit,
  type Line,
  type Patch,
  type Rect,
  type Sale,
  type Stamp,
  type Tint,
  type Workspace,
} from './campaign'

export const full = { x: 0, y: 0, w: 1, h: 1 }
export const tools = { batch: '营销', retouch: '改字', translate: '翻译', variant: '换色' } as const
export type Gesture =
  | 'idle'
  | 'stamp'
  | 'patch'
  | 'sample'
  | 'swatch'
  | 'area'
  | 'protect'
  | 'ink'
  | 'paper'

export const defaultSticker: Stamp = {
  style: 'ticket',
  caption: '限时优惠',
  date: '',
  color: '#E14B36',
  ink: '#ffffff',
  x: 0.96,
  y: 0.026,
  size: 0.245,
}
export const stickers: { style: Stamp['style']; caption: string; color: string; label: string }[] = [
  { style: 'ticket', caption: '限时优惠', color: '#df4935', label: '票券' },
  { style: 'pill', caption: '新品上市', color: '#2261c1', label: '胶囊' },
  { style: 'seal', caption: '满减优惠', color: '#bf522d', label: '圆章' },
  { style: 'flag', caption: '夏日特惠', color: '#167777', label: '飘带' },
]
export const shades = [
  ['玫瑰粉', '#CF6B89'],
  ['松石绿', '#329C8F'],
  ['鸢尾紫', '#8879C6'],
  ['日落橙', '#DD7B40'],
  ['冰川蓝', '#4E92D2'],
  ['酒红', '#9C3F4D'],
  ['柔雾白', '#EBEAE5'],
  ['墨黑', '#232C37'],
]
export const defaultTint = (): Tint => ({
  origin: '',
  box: full,
  protect: [],
  tolerance: 48,
  strength: 95,
  active: 0,
  colors: [{ name: shades[0][0], color: shades[0][1] }],
})

/** Carry only the explicitly chosen scope, or the newly created copies, into a saved version. */
export function nextScope(before: Campaign, after: Campaign, change: Change, focus?: string) {
  const ids = after.frames.map((f) => f.id)
  const existed = new Set(before.frames.map((f) => f.id))
  const fresh = ids.filter((id) => !existed.has(id))
  if (change.kind === 'variant' || (change.kind === 'translate' && change.duplicate)) {
    const pos = focus ? ids.indexOf(focus) : -1
    const adjacent = pos >= 0 ? ids[pos + 1] : undefined
    const target = adjacent && fresh.includes(adjacent) ? adjacent : fresh[0]
    return { focus: target, scope: fresh }
  }
  const selected = 'ids' in change ? change.ids : 'frame_id' in change ? [change.frame_id] : ids
  return {
    focus: focus && ids.includes(focus) ? focus : ids[0],
    scope: selected.filter((id) => ids.includes(id)),
  }
}

export function newWorkspace(
  c: Campaign,
  focus?: string,
  tool?: Workspace['tool'],
  scope?: string[],
): Workspace {
  const f = c.frames.find((f) => f.id === focus) ?? c.frames[0]
  return {
    focus: f.id,
    selected: scope ?? c.frames.map((f) => f.id),
    locals: {},
    tool: tool ?? (c.frames.some((f) => Object.keys(f.fields).length) ? 'batch' : 'retouch'),
    sale: {
      price_mode: 'keep',
      amount: '',
      discount: '',
      sheet: '',
      filename: '',
      title: null,
      selling: null,
      find: '',
      replace: '',
      mark: 'keep',
      sticker: f.stamp ?? defaultSticker,
      panel: 'text',
    },
    patch: null,
    index: null,
    remove: false,
    scan: { locale: 'zh', lines: [], completed: false, regions: [] },
    translate: { locale: 'en', duplicate: true, values: [], omit: [], pending: '', digest: '' },
    tint: defaultTint(),
  }
}

export const localKey = (c: Campaign) => `mira.campaign.1.${c.id}.${c.revision}`
export function readWorkspace(
  c: Campaign,
  focus?: string,
  tool?: Workspace['tool'],
  scope?: string[],
): Workspace {
  const empty = newWorkspace(c, focus, tool, scope)
  try {
    const saved = localStorage.getItem(localKey(c))
    if (!saved) return empty
    const prev = workspaceSchema.parse(JSON.parse(saved))
    const ids = new Set(c.frames.map((f) => f.id))
    if (!ids.has(prev.focus) || !prev.selected.every((k) => ids.has(k))) return empty
    if (focus && focus !== prev.focus) return changeFocus(prev, empty.focus)
    return prev
  } catch {
    return empty
  }
}

export function changeFocus(prev: Workspace, focus: string): Workspace {
  if (prev.focus === focus) return prev
  // Browsing thumbnails never changes the checked scope or carries masks onto another product.
  const { patch, index, remove, scan, tint } = prev
  const locals = { ...prev.locals }
  if (
    patch ||
    remove ||
    scan.completed ||
    scan.regions.length ||
    tint.origin ||
    tint.protect.length ||
    tint.box.w !== 1 ||
    tint.box.h !== 1
  )
    locals[prev.focus] = { patch, index, remove, scan, tint }
  const local = locals[focus]
  delete locals[focus]
  return {
    ...prev,
    focus,
    locals,
    ...(local ?? {
      index: null,
      patch: null,
      remove: false,
      scan: { locale: prev.scan.locale, lines: [], regions: [], completed: false },
      tint: { ...prev.tint, origin: '', box: full, protect: [] },
    }),
  }
}

export function frameLabel(f: Frame) {
  const parts = [f.color?.name, f.locale && languages[f.locale]].filter(Boolean)
  return parts.length ? parts.join(' · ') : f.label
}

export const clamp = (n: number, lo = 0, hi = 1) => Math.min(hi, Math.max(lo, n))
export const round = (n: number) => Math.round(n * 100000) / 100000
export function bounded(box: Rect): Rect {
  const x = clamp(round(box.x), 0, 0.997),
    y = clamp(round(box.y), 0, 0.997)
  return { x, y, w: clamp(round(box.w), 0.003, 1 - x), h: clamp(round(box.h), 0.003, 1 - y) }
}
export function region(a: { x: number; y: number }, b: { x: number; y: number }): Rect {
  return bounded({
    x: Math.min(a.x, b.x),
    y: Math.min(a.y, b.y),
    w: Math.abs(a.x - b.x),
    h: Math.abs(a.y - b.y),
  })
}
export function patchFor(box: Rect, text = ''): Patch {
  return {
    box: bounded(box),
    text,
    ink: '#1b3047',
    fill: 'blend',
    paper: '#ffffff',
    scale: 0.84,
    align: 'center',
    bold: false,
    role: 'custom',
  }
}
export function protectedText(value: string) {
  const text = value.normalize('NFKC').trim()
  return (
    !/\p{L}/u.test(text) ||
    /^(?:[¥€$£₩]\s*)?\d+(?:[.,]\d+)?\s*(?:ml|l|g|mg|kg|oz|mm|cm|m|mah|w|gb|tb|°c|毫升|升|克|千克|公斤|毫克|厘米|毫米|米|毫安时|瓦|元)$/i.test(
      text,
    )
  )
}
export function fromLine(line: Line, f: Frame): Patch {
  const { x, y, w, h } = line.box
  // Vision can hug the last glyph very closely. Include antialiasing and a little clean background.
  const dx = Math.max(3 / f.width, Math.min(0.012, (h * 0.13 * f.height) / f.width)),
    dy = Math.max(3 / f.height, h * 0.11)
  const r = patchFor(
    { x: Math.max(0, x - dx), y: Math.max(0, y - dy), w: w + 2 * dx, h: h + 2 * dy },
    line.text.slice(0, 300),
  )
  if (!Object.hasOwn(f.fields, 'price') && /^[¥￥€$£₩]\s*\d+(\.\d{1,2})?$/.test(line.text.trim()))
    r.role = 'price'
  return r
}
export function stampBox(s: Stamp, f: Frame): Rect {
  const d = Math.min(f.width, f.height) * s.size
  const w = d / f.width,
    h = (d * (s.style === 'seal' ? 1 : s.date ? 0.54 : 0.36)) / f.height
  return { x: s.x * (1 - w), y: s.y * (1 - h), w, h }
}

export function saleSummary(s: Sale) {
  const pricing = {
    keep: '',
    set: s.amount && '统一改价',
    discount: s.discount && s.discount + ' 折',
    csv: s.sheet && '按 SKU 改价',
  }[s.price_mode]
  return [
    pricing,
    s.title !== null && '标题',
    s.selling !== null && '卖点',
    s.find && '替换',
    s.mark === 'add' ? '活动贴纸' : s.mark === 'remove' ? '移除贴纸' : '',
  ]
    .filter(Boolean)
    .join(' · ')
}

export function phrases(frames: Frame[], regions: Patch[]) {
  return [
    ...new Set([...frames.flatMap((f) => f.texts), ...regions.map((p) => p.text)].filter((t) => t.trim())),
  ]
}
export function written(input: LanguageEdit, originals: string[]) {
  const match = new Map(input.values)
  return originals.flatMap((original) => {
    const text = match.get(original)?.trim()
    return !text || original === text || input.omit.includes(original) ? [] : [{ original, text }]
  })
}
export function mergeText(existing: [string, string][], fresh: string[], texts: string[]) {
  const updated = new Map(existing)
  fresh.forEach((line, i) => {
    if (texts[i]?.trim()) updated.set(line, texts[i])
  })
  return [...updated.entries()]
}

export function requestFor(w: Workspace, chosen: Frame[]): Change | undefined {
  const frame_id = w.focus
  if (w.tool === 'batch') {
    const s = w.sale
    if (!chosen.length || !saleSummary(s) || (s.mark === 'add' && !s.sticker.caption.trim())) return
    if (
      (s.price_mode === 'set' && !s.amount.trim()) ||
      (s.price_mode === 'discount' && !s.discount.trim()) ||
      (s.price_mode === 'csv' && !s.sheet.trim())
    )
      return
    return {
      kind: 'batch',
      ids: chosen.map((f) => f.id),
      price_mode: s.price_mode,
      value: s.price_mode === 'set' ? s.amount : s.price_mode === 'discount' ? s.discount : '',
      sheet: s.price_mode === 'csv' ? s.sheet : '',
      title: s.title,
      selling: s.selling,
      find: s.find,
      replace: s.replace,
      stamp: s.mark === 'add' ? s.sticker : null,
      remove_stamp: s.mark === 'remove',
    }
  }
  if (w.tool === 'retouch') {
    if (w.remove && w.index !== null) return { kind: 'remove_patch', frame_id, index: w.index }
    if (!w.patch) return
    return { kind: 'retouch', frame_id, patch: w.patch, index: w.index }
  }
  if (w.tool === 'variant') {
    const { box, protect, origin, colors, tolerance, strength } = w.tint
    if (!origin || colors.some((s) => !s.name.trim())) return
    return { kind: 'variant', frame_id, origin, box, protect, colors, tolerance, strength }
  }
  const { locale, duplicate } = w.translate
  const overlays = w.scan.regions
  const pairs = written(w.translate, phrases(chosen, overlays))
  if (!pairs.length || !chosen.length) return
  return { kind: 'translate', locale, pairs, duplicate, overlays, ids: chosen.map((f) => f.id) }
}

export function affected(w: Workspace, c: Campaign) {
  const local =
    w.tool === 'retouch' || w.tool === 'variant' || (w.tool === 'translate' && w.scan.regions.length > 0)
  const scope = new Set(local ? [w.focus] : w.selected)
  return c.frames.filter((f) => scope.has(f.id))
}

export function priceCsv(frames: Pick<Frame, 'sku' | 'fields'>[]) {
  const entries = new Map<string, string>()
  const quote = (s: string) => {
    if (/^[=+@＝＋＠－-]/u.test(s.trimStart()) || /[\p{Cc}]/u.test(s)) {
      throw Error('商品编码或价格含表格指令或控制字符，请先调整后再导出')
    }
    return '"' + s.replaceAll('"', '""') + '"'
  }
  for (const f of frames) {
    if (/[\p{Cc}]/u.test(f.sku)) throw Error('商品编码含控制字符，请先调整后再导出')
    const key = f.sku.trim()
    if (!key) throw Error('有商品没有 SKU，请先从样板补充，或改用统一价')
    if (!entries.has(key)) entries.set(key, f.fields.price ?? '')
  }
  if (!entries.size) throw Error('请先选择需要改价的商品')
  const rows = [...entries].map(([key, price]) => quote(key) + ',' + quote(price) + '\r\n')
  const data = '\ufeffSKU,价格\r\n' + rows.join('')
  if (data.length > 64000) throw Error('价格表过大，请分批导出')
  return data
}

export async function readPrices(file: File) {
  if (!/\.csv$/i.test(file.name) || !file.size || file.size > 192000)
    throw Error('请导入不超过 192 KB 的 UTF-8 CSV 价格表')
  let text = ''
  try {
    text = new TextDecoder('utf-8', { fatal: true }).decode(await file.arrayBuffer())
  } catch {
    throw Error('无法读取此文件，请将表格另存为 CSV UTF-8 格式')
  }
  if (text.length > 64000 || !text.trim()) throw Error('价格表为空或超过 64000 个字符，请检查后分批导入')
  return text
}

import { z } from 'zod'
import type { Board } from './recipe'
const unit = z.number().min(0).max(1)
export const families = ['宋体', '苹方', 'Bodoni 72', 'Helvetica Neue'] as const
export const typeLayer = z.object({
  id: z.string().min(1),
  name: z.string().max(60),
  text: z.string().max(200),
  x: z.number().min(-2).max(2),
  y: z.number().min(-2).max(2),
  w: z.number().positive().max(3),
  h: z.number().positive().max(3),
  size: z.number().positive().max(2),
  angle: z.number().default(0),
  color: z.string().regex(/^#[a-f0-9]{6}$/i),
  font: z.enum(families).default('宋体'),
  align: z.enum(['left', 'center', 'right']).default('left'),
  tracking: z.number().min(-0.1).max(1).default(0),
  leading: z.number().min(0.8).max(2).default(1.1),
  bold: z.boolean().default(false),
  shadow: z.boolean().default(false),
  outline: z.boolean().default(false),
  group: z.string().default(''),
  locked: z.boolean().default(false),
  hidden: z.boolean().default(false),
})
export type Item = z.infer<typeof typeLayer>
export const rectSchema = z.object({
  id: z.string(),
  name: z.string().max(36),
  x: unit,
  y: unit,
  w: unit.positive(),
  h: unit.positive(),
  checked: z.boolean().default(false),
})
export type Zone = z.infer<typeof rectSchema>
export const toneSchema = z.object({
  high: z.number().min(-100).max(100).default(0),
  soft: unit.default(0.4),
  local: z.boolean().default(false),
})
export type Tone = z.infer<typeof toneSchema>
export const ratio = z.enum(['1:1', '3:4', '9:16', '16:9'])
export type Ratio = z.infer<typeof ratio>
export const uid = () => crypto.randomUUID()
export function item(
  id: string,
  name: string,
  text: string,
  x: number,
  y: number,
  w: number,
  size: number,
  extra: Partial<Item> = {},
) {
  return typeLayer.parse({ id, name, text, x, y, w, h: size * 1.36, size, color: '#191713', ...extra })
}
export function price(id: string, x: number, y: number, color = '#191713') {
  return [
    item(id + 'l', '新品价', '新品价', x, y + 0.023, 0.127, 0.036, { color, font: '苹方', group: id }),
    item(id + 's', '分隔线', '│', x + 0.132, y + 0.012, 0.041, 0.05, {
      color,
      group: id,
      align: 'center',
    }),
    item(id + 'p', '价格', '¥299', x + 0.183, y, 0.25, 0.076, { color, group: id, font: 'Bodoni 72' }),
  ]
}
export function initialLayers(blue: boolean) {
  const label = blue ? { color: '#f7f8fa', align: 'center' as const } : {}
  return blue
    ? [
        item('brand', '品牌', 'LUNE', 0.08, 0.059, 0.84, 0.058, {
          font: 'Helvetica Neue',
          tracking: 0.5,
          ...label,
        }),
        item('headline', '标题', '晨露沁润', 0.06, 0.13, 0.88, 0.107, label),
      ]
    : [
        item('brand', '品牌', 'LUNE', 0.122, 0.145, 0.35, 0.043, {
          tracking: 0.32,
          font: 'Helvetica Neue',
        }),
        item('rule', '分隔线', '—', 0.122, 0.224, 0.12, 0.059),
        item('headline', '标题', '晨露沁润', 0.115, 0.291, 0.49, 0.1),
        item('info', '卖点', '保湿精华液', 0.12, 0.428, 0.46, 0.052, { tracking: 0.04 }),
        item('price', '价格', '¥299', 0.12, 0.55, 0.38, 0.097, { font: 'Bodoni 72' }),
        item('volume', '容量', '30 mL', 0.125, 0.682, 0.26, 0.032, { font: '苹方', color: '#60564e' }),
      ]
}
export function bounds(items: Item[]) {
  const x = Math.min(...items.map((l) => l.x)),
    y = Math.min(...items.map((l) => l.y))
  const w = Math.max(...items.map((l) => l.x + l.w)) - x,
    h = Math.max(...items.map((l) => l.y + l.h)) - y
  return { x, y, w, h }
}
export function expand(items: Item[], ids: string[]) {
  const groups = new Set(items.filter((l) => ids.includes(l.id) && l.group).map((l) => l.group))
  const blocked = new Set(items.filter((l) => l.locked && l.group).map((l) => l.group))
  return items
    .filter(
      (l) =>
        !l.locked && !l.hidden && !blocked.has(l.group) && (ids.includes(l.id) || groups.has(l.group)),
    )
    .map((l) => l.id)
}
export function duplicate(items: Item[], dx = 0, dy = 0) {
  const groups = new Map<string, string>()
  return items.map((l) => {
    if (l.group && !groups.has(l.group)) groups.set(l.group, uid())
    return { ...l, id: uid(), group: groups.get(l.group) || '', x: l.x + dx, y: l.y + dy }
  })
}
// Items use normalised coordinates but fonts scale against the short side.
// Transform the whole group in the same physical units when the aspect ratio changes.
export function fitCopy(items: Item[], from: number, to: number, target: Board) {
  const frame = bounds(items)
  const sx = Math.min(1, 1 / to) / Math.min(1, 1 / from)
  const sy = Math.min(1, to) / Math.min(1, from)
  const scale = Math.min(1, 0.94 / (frame.w * sx), 0.94 / (frame.h * sy))
  const w = frame.w * sx * scale,
    h = frame.h * sy * scale
  const priceGroup =
    items.some((l) => l.name === '价格') &&
    items.every((l) => ['新品价', '价格', '分隔线'].includes(l.name))
  const title = target.items.find((l) => l.name === '标题' && !l.hidden)
  let cx = frame.x + frame.w / 2,
    cy = frame.y + frame.h / 2
  if (priceGroup && to < 0.8) {
    cx = 0.5
    const line = title ? title.y + title.h / 2 + title.size * to * 0.62 : 0.205
    cy = line + 0.018 + h / 2
    if (cy + h / 2 > 0.33) cy = 0.9
  }
  const x = Math.max(0.03, Math.min(0.97 - w, cx - w / 2)),
    y = Math.max(0.03, Math.min(0.97 - h, cy - h / 2))
  return items.map((l) => ({
    ...l,
    x: x + (l.x - frame.x) * sx * scale,
    y: y + (l.y - frame.y) * sy * scale,
    w: l.w * sx * scale,
    h: l.h * sy * scale,
    size: l.size * scale,
    color: target.veil === 'blue' && l.color === '#191713' ? '#ffffff' : l.color,
    shadow: l.shadow || (target.veil === 'blue' && priceGroup),
  }))
}
export type Align = 'left' | 'middle' | 'right' | 'top' | 'center' | 'bottom' | 'spaceX' | 'spaceY'
export function alignItems(items: Item[], how: Align) {
  if (!items.length) return []
  const horiz = ['left', 'middle', 'right', 'spaceX'].includes(how)
  const k = horiz ? 'x' : 'y',
    d = horiz ? 'w' : 'h'
  const byGroup = new Map<string, Item[]>()
  for (const l of items) {
    const id = l.group || l.id
    byGroup.set(id, [...(byGroup.get(id) || []), l])
  }
  const mapped = new Map(Array.from(byGroup, ([id, group]) => [id, bounds(group)]))
  const boxes = Array.from(mapped.values()).sort((a, b) => a[k] - b[k])
  const box = boxes.length === 1 ? { x: 0.05, y: 0.05, w: 0.9, h: 0.9 } : bounds(items)
  const gap = (box[d] - boxes.reduce((n, b) => n + b[d], 0)) / Math.max(1, boxes.length - 1)
  const starts = new Map<ReturnType<typeof bounds>, number>()
  let pos = box[k]
  for (const b of boxes) {
    starts.set(b, pos)
    pos += b[d] + gap
  }
  return items.map((l) => {
    const b = mapped.get(l.group || l.id)!
    const fraction = ['left', 'top'].includes(how) ? 0 : ['middle', 'center'].includes(how) ? 0.5 : 1
    const dest = how.startsWith('space')
      ? boxes.length < 3
        ? b[k]
        : starts.get(b)!
      : box[k] + (box[d] - b[d]) * fraction
    return { ...l, [k]: l[k] + dest - b[k] }
  })
}
export function transform(items: Item[], scale: number, angle: number, aspect: number) {
  const b = bounds(items),
    x = b.x + b.w / 2,
    y = b.y + b.h / 2,
    r = (angle * Math.PI) / 180
  return items.map((l) => {
    const u = (l.x + l.w / 2 - x) * aspect,
      v = l.y + l.h / 2 - y
    return {
      ...l,
      x: x + scale * ((u * Math.cos(r) - v * Math.sin(r)) / aspect - l.w / 2),
      y: y + scale * (u * Math.sin(r) + v * Math.cos(r) - l.h / 2),
      w: l.w * scale,
      h: l.h * scale,
      size: l.size * scale,
      angle: (l.angle + angle) % 360,
    }
  })
}
export function translated(
  selected: Item[],
  others: Item[],
  dx: number,
  dy: number,
  tolX: number,
  tolY: number,
) {
  const b = bounds(selected)
  function snap(k: 'x' | 'y', d: 'w' | 'h', delta: number, tolerance: number) {
    let distance = tolerance,
      line: number | undefined,
      change = delta
    for (const q of [0, 0.5, 1]) {
      const start = b[k] + b[d] * q
      for (const target of [q, ...others.filter((l) => !l.hidden).map((l) => l[k] + l[d] * q)]) {
        const diff = Math.abs(start + delta - target)
        if (diff < distance) {
          distance = diff
          line = target
          change = target - start
        }
      }
    }
    return { line, change: Math.max(-b[k], Math.min(change, 1 - b[k] - b[d])) }
  }
  const x = snap('x', 'w', dx, tolX),
    y = snap('y', 'h', dy, tolY)
  return {
    guides: [x.line, y.line],
    items: selected.map((l) => ({ ...l, x: l.x + x.change, y: l.y + y.change })),
  }
}
export function drawItems(g: CanvasRenderingContext2D, items: Item[]) {
  const W = g.canvas.width,
    H = g.canvas.height
  for (const l of items) {
    if (l.hidden || !l.text) continue
    const w = l.w * W,
      h = l.h * H,
      sz = l.size * Math.min(W, H)
    g.save()
    g.translate(l.x * W + w / 2, l.y * H + h / 2)
    g.rotate((l.angle * Math.PI) / 180)
    g.fillStyle = l.color
    const font =
      l.font === '宋体'
        ? '"Songti SC","STSong",serif'
        : l.font === '苹方'
          ? '"PingFang SC",sans-serif'
          : '"' + l.font + '","Times New Roman",serif'
    g.font = (l.bold ? 'bold ' : '') + sz + 'px ' + font
    g.textBaseline = 'middle'
    g.textAlign = l.align
    if ('letterSpacing' in g) g.letterSpacing = sz * l.tracking + 'px'
    if (l.shadow) {
      g.shadowColor = '#0008'
      g.shadowBlur = sz * 0.1
      g.shadowOffsetY = sz * 0.05
    }
    const lines = l.text.split('\n'),
      x = l.align === 'left' ? -w / 2 : l.align === 'right' ? w / 2 : 0
    lines.forEach((v, i) => {
      const y = (i - (lines.length - 1) / 2) * l.leading * sz
      if (l.outline) {
        g.strokeStyle = l.color
        g.lineWidth = Math.max(1, sz * 0.023)
        g.strokeText(v, x, y, w)
      }
      g.fillText(v, x, y, w)
    })
    g.restore()
  }
}
export function copyText(b?: Board) {
  return [b?.caption, ...(b?.items ?? []).map((l) => l.text)].filter(Boolean).join('\n')
}
export function suggestTone(input: string, prev: Tone, local: boolean): Tone | null {
  const n = input.match(/(\d{1,3})\s*%/)
  if (
    !/反光|高光|柔和|调亮|调暗|压低|亮度|提亮|暗一点|亮一点|光线/.test(input) ||
    /换成|替换|生成|重绘|添加/.test(input)
  )
    return null
  const sign = /提高|更亮|调亮|增强|加强|提亮|亮一点/.test(input) ? 1 : -1
  const delta = n ? Number(n[1]) : /再/.test(input) ? 15 : 30
  return {
    high: Math.min(100, Math.max(-100, prev.high + delta * sign)),
    soft: /柔和/.test(input) ? 0.7 : prev.soft,
    local,
  }
}

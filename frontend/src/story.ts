import { z } from 'zod'
import type { Entry, Job } from './batch'

export const roles = {
  front: '主图',
  side: '侧面',
  back: '背面',
  detail: '细节',
  pack: '包装',
  context: '实拍',
} as const
export const otherRoles = ['side', 'back', 'detail', 'pack', 'context'] as const
export type Role = keyof typeof roles
export type OtherRole = (typeof otherRoles)[number]
export const ratios = ['1:1', '3:4', '9:16', '16:9'] as const
export type Ratio = (typeof ratios)[number]
export const sets = {
  ice: '冰川',
  stone: '暖阳',
  pearl: '柔光',
  rouge: '酒红',
  white: '白底',
  original: '原图',
} as const
export const captions = {
  none: '不叠字',
  name: '商品名',
  selling: '核心卖点',
  facts: '核实规格',
  price: '价格',
} as const
export const kinds = {
  hero: '首屏主图',
  white: '白底图',
  scene: '场景图',
  detail: '细节图',
  selling: '卖点图',
  spec: '规格图',
  custom: '自定义',
} as const
export const listing = z.object({
  title: z.string().trim().min(1).max(100),
  points: z.string().trim().min(1).max(100).array().min(1).max(3),
  description: z.string().trim().min(1).max(500),
  keywords: z.string().trim().min(1).max(32).array().min(1).max(8),
})
export type Listing = z.infer<typeof listing>
export const shot = z.object({
  key: z.string(),
  name: z.string(),
  kind: z.enum(Object.keys(kinds) as (keyof typeof kinds)[]),
  role: z.enum(['front', ...otherRoles]),
  method: z.enum(['local', 'ai']),
  background: z.enum(Object.keys(sets) as (keyof typeof sets)[]),
  caption: z.enum(Object.keys(captions) as (keyof typeof captions)[]),
  scene: z.string(),
  channels: z.enum(ratios).array().min(1).max(4),
})
export type Shot = z.infer<typeof shot>
export type View = Omit<Entry, 'views'> & { role: OtherRole }
export const ratioOf = (value?: string) => ratios.find((r) => r === value) ?? '1:1'
export const shotCount = (story: Shot[]) =>
  story.reduce((sum, shot) => sum + shot.channels.length, 0)
export const photoCount = (rows: Entry[]) =>
  rows.reduce((n, r) => n + 1 + (r.views?.length ?? 0), 0)
export const outputCount = (job: Job) =>
  job.story?.frames.reduce((n, it) => n + it.channels.length, 0) ??
  job.items.length * job.channels.length
export const effective = (row: Entry, role: Role) => row.views?.find((v) => v.role === role) ?? row
export const setPrompts: Record<Shot['background'], string> = {
  ice: '浅蓝冰川与水面倒影，柔和侧光，保持商品原有外观。',
  stone: '米白石台与暖阳树影，轻柔的午后侧光。',
  pearl: '珍珠柔光，浅银灰无缝背景，干净自然的投影。',
  rouge: '酒红背景，柔和的边缘光与自然倒影。',
  white: '纯白背景，商品居中，保留原有包装与材质。',
  original: '保持原始背景与商品结构，优化光线和清晰度。',
}
const defaults: Record<Shot['kind'], [Role, Shot['background'], Shot['caption']]> = {
  hero: ['front', 'ice', 'name'],
  white: ['front', 'white', 'none'],
  scene: ['side', 'stone', 'none'],
  detail: ['detail', 'original', 'none'],
  selling: ['front', 'pearl', 'selling'],
  spec: ['back', 'white', 'facts'],
  custom: ['front', 'pearl', 'none'],
}
export function newShot(kind: Shot['kind'], ratio?: string): Shot {
  const [role, background, caption] = defaults[kind]
  return {
    key: 's' + crypto.randomUUID().replaceAll('-', '').slice(0, 12),
    kind,
    name: kinds[kind],
    role,
    background,
    caption,
    method: 'local',
    scene: setPrompts[background],
    channels: [ratioOf(ratio)],
  }
}
export function startStory(ratio?: string) {
  return [
    newShot('hero', ratio),
    newShot('white', '1:1'),
    newShot('scene', ratio || '3:4'),
    newShot('detail', ratio || '3:4'),
  ]
}
export function move<T>(values: T[], from: number, to: number) {
  if (from === to || from < 0 || to < 0 || from >= values.length || to >= values.length)
    return values
  const result = [...values]
  result.splice(to, 0, ...result.splice(from, 1))
  return result
}
export function joinViews(row: Entry, more: Entry[]): Entry {
  const views = [...(row.views ?? [])]
  const free = otherRoles.filter((role) => !views.some((v) => v.role === role))
  if (more.length > free.length || more.some((v) => v.views?.length))
    throw Error('每件商品最多 6 张图，已分组的商品请先拆开')
  for (const [i, photo] of more.entries()) {
    const { file, filename, product_name, sku_id, selling_point, price, facts, listing } = photo
    const flat = { file, filename, product_name, sku_id, selling_point, price, facts, listing }
    const role =
      free.find((role) =>
        ({
          detail: /细节|特写|detail|macro/i,
          pack: /包装|pack/i,
          side: /侧|side/i,
          back: /背|back/i,
          context: /实拍|context/i,
        })[role].test(photo.filename),
      ) ?? free[0]
    free.splice(free.indexOf(role), 1)
    views.push({ ...flat, index: i, role })
  }
  return { ...row, views }
}
export function changeRole(row: Entry, from: OtherRole, to: Role): Entry {
  const selected = row.views?.find((v) => v.role === from)
  if (!selected || from === to) return row
  if (to === 'front')
    return {
      ...row,
      file: selected.file,
      filename: selected.filename,
      views: row.views!.map((v) =>
        v === selected ? { ...v, file: row.file, filename: row.filename } : v,
      ),
    }
  return {
    ...row,
    views: row.views!.map((v) =>
      v === selected ? { ...v, role: to } : v.role === to ? { ...v, role: from } : v,
    ),
  }
}
export function splitViews(row: Entry, role?: OtherRole): Entry[] {
  const separate = row.views?.filter((v) => !role || v.role === role) ?? []
  return [
    { ...row, views: role ? row.views?.filter((v) => v.role !== role) : undefined },
    ...separate.map(
      ({ file, filename, index, sku_id, product_name, selling_point, price, facts, listing }) => ({
        file,
        filename,
        index,
        sku_id,
        product_name,
        selling_point,
        price,
        facts,
        listing,
      }),
    ),
  ]
}

// A saved listing belongs to the information the user actually reviewed.
// Reordering, changing a photo role or renaming a SKU does not change that text.
export function detachChangedCopy(before: Entry[], after: Entry[]): Entry[] {
  const previous = new Map(before.filter((r) => r.listing).map((r) => [r.listing, r]))
  let result = after
  for (const [i, next] of after.entries()) {
    const prior = next.listing && previous.get(next.listing)
    if (
      !prior ||
      (prior.product_name === next.product_name &&
        prior.selling_point === next.selling_point &&
        (prior.facts ?? '') === (next.facts ?? ''))
    )
      continue
    if (result === after) result = after.slice()
    result[i] = { ...next, listing: undefined }
  }
  return result
}

type Arrangement = { story: Shot[]; selected: string }
export type Edits = { before: Arrangement[]; active: Shot[]; after: Arrangement[]; field?: string }

// Only the active editor's in-memory undo stack is transient. Every committed
// list, including undo and redo, still goes through the revisioned draft writer.
export function editShots(
  previous: Edits | undefined,
  current: Arrangement,
  next: Shot[],
  field?: string,
): Edits {
  const prior = previous?.active === current.story ? previous : undefined
  const before = prior?.before ?? []
  const sameField = !!field && prior?.field === field
  return {
    before: sameField ? before : [...before.slice(-19), current],
    active: next,
    after: [],
    field,
  }
}
export function stepShots(previous: Edits | undefined, current: Arrangement, redo = false) {
  if (previous?.active !== current.story) return
  const from = redo ? 'after' : 'before',
    to = redo ? 'before' : 'after'
  const target = previous[from].at(-1)
  if (!target) return
  const edits: Edits = {
    ...previous,
    field: undefined,
    [from]: previous[from].slice(0, -1),
    active: target.story,
    [to]: [...previous[to], current],
  }
  return { edits, selected: target.selected }
}

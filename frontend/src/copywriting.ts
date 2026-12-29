import { z } from 'zod'
import { download } from './api'
import { listing, type Listing } from './story'
import type { CopyBrief } from './desk'

export const example: CopyBrief = {
  name: 'mira 冰蓝香氛',
  features: '冰蓝透明瓶身，圆角轮廓，银色瓶盖',
  facts: '容量 50 ml',
  platform: '商品页',
  tone: '简洁',
}
export const parts = {
  title: '商品标题',
  points: '核心卖点',
  description: '商品描述',
  keywords: '搜索关键词',
}
export type DraftCopy = Record<keyof Listing, string>
export const emptyCopy: DraftCopy = { title: '', points: '', description: '', keywords: '' }
export const showCopy = ({ title, points, description, keywords }: Listing): DraftCopy => ({
  title,
  points: points.join('\n'),
  description,
  keywords: keywords.join('、'),
})
export function readCopy(data: DraftCopy): Listing {
  const parsed = listing.safeParse({
    ...data,
    points: data.points
      .split(/\n+/)
      .map((v) => v.trim())
      .filter(Boolean),
    keywords: [
      ...new Set(
        data.keywords
          .split(/[、，,；;\n]+/)
          .map((v) => v.trim())
          .filter(Boolean),
      ),
    ],
  })
  if (!parsed.success)
    throw Error('请填写标题、1–3 条卖点（每行最多 100 字）、描述和 1–8 个关键词（每个最多 32 字）')
  return parsed.data
}
export function cleanBrief(value: CopyBrief) {
  const name = value.name.trim(),
    features = value.features.trim(),
    facts = value.facts.trim()
  if (!name || (!features && !facts)) throw Error('请填写商品名，并补充至少一条特点或已核实的规格')
  if (name.length > 100 || features.length > 300 || facts.length > 300)
    throw Error('请将名称精简到 100 字以内，特点和规格各不超过 300 字')
  return { ...value, name, features, facts }
}
export function composeLocal(input: CopyBrief): DraftCopy {
  const { name, features, facts, tone, platform } = cleanBrief(input)
  const observed = [
    ...new Set(
      features
        .split(/[\n，,；;。]+/)
        .map((s) => s.trim())
        .filter(Boolean),
    ),
  ]
  const all = [
    ...new Set([
      ...observed,
      ...facts
        .split(/[\n；;。]+/)
        .map((v) => v.trim())
        .filter(Boolean),
    ]),
  ]
  const first = all[0]
  if (!first) throw Error('请补充至少一条具体特点或已核实信息')
  const short = [...new Set([name, ...observed, facts].filter((v) => v && v.length <= 32))]
  const headline =
    platform === '搜索列表'
      ? [name, first, facts !== first && facts].filter(Boolean).join(' ')
      : platform === '社交分享'
        ? name + ' · ' + first
        : name
  const sentence = (v: string) =>
    v
      .trim()
      .replace(/[\n；;]+/g, '，')
      .replace(/[，,。]+$/, '')
  const details = sentence(features)
  const specs = sentence(facts)
  const body = [details, specs].filter(Boolean).join('。')
  const description =
    tone === '轻松'
      ? '一起来看看' + name + '。' + body + '。'
      : tone === '专业'
        ? [name, details && '商品特点　' + details, specs && '商品信息　' + specs]
            .filter(Boolean)
            .join('\n')
        : name + '，' + body + '。'
  const result = {
    title: headline.length > 100 ? name : headline,
    points: all
      .filter((v) => v.length <= 100)
      .slice(0, 3)
      .join('\n'),
    description,
    keywords: short.slice(0, 6).join('、'),
  }
  if (!result.points || result.description.length > 500 || !result.keywords)
    throw Error('请精简资料后再起草，或直接在文案区填写')
  return result
}
export const textOf = (data: DraftCopy) =>
  [data.title, data.points, data.description, data.keywords].filter(Boolean).join('\n\n')
export const safeCell = (value: string) => {
  const flat = value.replace(/[\u0000-\u001F\u007F\u2028\u2029]/g, ' ').trim()
  const text = /^[=+\-@＝＋－＠]/.test(
    flat.normalize('NFKC').replace(/[\s\u200B-\u200F\u202A-\u202E\u2060-\u206F\uFEFF]/g, ''),
  )
    ? "'" + flat
    : flat
  return '"' + text.replaceAll('"', '""') + '"'
}
export type ExportCopy = { sku: string; listing: Listing }
export function sheet(approved: ExportCopy[]) {
  if (!approved.length) throw Error('请先核对并保存一份文案')
  const rows = approved.map(({ sku, listing: r }) =>
    [
      sku,
      r.title,
      r.points[0],
      r.points[1] ?? '',
      r.points[2] ?? '',
      r.description,
      r.keywords.join('、'),
    ]
      .map(safeCell)
      .join(','),
  )
  return (
    '\uFEFFSKU,商品标题,卖点一,卖点二,卖点三,商品描述,搜索关键词\r\n' + rows.join('\r\n') + '\r\n'
  )
}
export function exportCopies(rows: ExportCopy[]) {
  return download(new Blob([sheet(rows)], { type: 'text/csv;charset=utf-8' }), '映造-商品文案.csv')
}
const cached = z.object({
  brief: z.object({
    name: z.string(),
    features: z.string(),
    facts: z.string(),
    platform: z.enum(['商品页', '搜索列表', '社交分享']),
    tone: z.enum(['简洁', '专业', '轻松']),
  }),
  text: z.object({
    title: z.string(),
    points: z.string(),
    description: z.string(),
    keywords: z.string(),
  }),
})
export const localKey = 'mira.041.listing.draft'
export function localCopy() {
  try {
    return cached.parse(JSON.parse(localStorage.getItem(localKey) ?? 'null'))
  } catch {
    return undefined
  }
}

import { inGroups, sourceOf } from '../desk'
import { errMsg } from '../studio'
import { series, type Batch, type Input, type Match, type Photo, type Table } from './api'

export const angles = {
  front: '正面',
  side: '侧面',
  detail: '细节',
  back: '背面',
  pack: '包装',
  context: '场景',
}
export const fields = {
  sku: '货号',
  name: '商品名',
  facts: '规格',
  selling: '卖点',
  price: '方案价',
  ...angles,
}
export const titles = { new: '新建', fill: '补缺', same: '已建档', conflict: '需处理' }
export const allowed = (m: Match) => m.result === 'new' || m.result === 'fill'
export function mapTable(t: Table, plan: string, files: Photo[]): Batch {
  const chosen = Object.values(t.mapping)
  if (t.mapping.sku === undefined || t.mapping.name === undefined)
    throw Error('请指定货号和商品名对应的列')
  if (new Set(chosen).size !== chosen.length) throw Error('同一列不能用于多个字段，请调整对应关系')
  const rows = t.rows.map((cols) => {
    const read = (k: string) => (cols[t.mapping[k]] || '').trim()
    const names: Record<string, string> = {}
    for (const k of Object.keys(angles)) if (read(k)) names[k] = read(k)
    return {
      sku: read('sku'),
      name: read('name'),
      facts: read('facts'),
      price: read('price'),
      selling: read('selling'),
      names,
      choices: {},
    } satisfies Input
  })
  return { plan, rows, files }
}
type Pick = { file: File; folder?: string }
export const picked = (list: File[]): Pick[] =>
  list.map((file) => ({ file, folder: file.webkitRelativePath?.split('/').at(-2) }))
export async function dropped(data: DataTransfer) {
  const entries = Array.from(data.items || [])
    .filter((i) => i.kind === 'file')
    .map((i) => i.webkitGetAsEntry?.())
  if (!entries.some((e) => e?.isDirectory)) return picked(Array.from(data.files))
  const result: Pick[] = []
  let count = 0
  async function read(e: FileSystemEntry, depth = 0): Promise<void> {
    if (e.name.startsWith('.')) return
    if (depth > 6 || ++count > 600) throw Error('目录过深或文件太多，请只选本批图片')
    if (e.isDirectory) {
      const r = (e as FileSystemDirectoryEntry).createReader()
      for (;;) {
        const children = await new Promise<FileSystemEntry[]>((ok, fail) => r.readEntries(ok, fail))
        if (!children.length) return
        for (const n of children) await read(n, depth + 1)
      }
    }
    if (e.isFile) {
      const file = await new Promise<File>((ok, fail) => (e as FileSystemFileEntry).file(ok, fail))
      result.push({ file, folder: e.fullPath.split('/').at(-2) || undefined })
    }
  }
  for (const e of entries) if (e) await read(e)
  return result
}
export async function readFiles(items: Pick[], report: (n: number, max: number) => void) {
  const photos = items.filter(
    (p) => !p.file.name.startsWith('.') && /\.(jpg|jpeg|png|webp)$/i.test(p.file.name),
  )
  const docs = items.filter((p) => !p.file.name.startsWith('.') && /\.(xlsx|csv)$/i.test(p.file.name))
  if (!docs.length && !photos.length) throw Error('请选择 CSV、XLSX 或 PNG、JPG、WebP 照片')
  if (docs.length > 1) throw Error('每次选择一张商品表')
  if (photos.length > 180) throw Error('每批最多 180 张照片，请拆分导入')
  if (docs[0]?.file.size > 2 * 1024 * 1024) throw Error('表格不能超过 2 MB')
  const table = docs.length ? await series.sheet(docs[0].file) : undefined
  let done = 0
  report(0, photos.length)
  const media = await inGroups(photos, async ({ file, folder }) => {
    const value = await sourceOf(file).catch((e) => {
      throw Error(file.name + ' · ' + errMsg(e), { cause: e })
    })
    report(++done, photos.length)
    return { ...value, folder }
  })
  return { table, media, skipped: items.length - docs.length - photos.length }
}
// 补选照片时合并旧照片与新照片：同一文件名+同一内容才算精确重复并跳过；
// 同名但内容不同必须全部保留，让预览/匹配继续给出歧义确认，不能静默覆盖。
export function mergePhotos(existing: Photo[], incoming: Photo[], max = 180) {
  const merged = existing.slice()
  const seen = new Set(existing.map((photo) => photo.name + '\0' + photo.key))
  const keysByName = new Map<string, Set<string>>()
  for (const photo of merged) {
    const keys = keysByName.get(photo.name) || new Set<string>()
    keys.add(photo.key)
    keysByName.set(photo.name, keys)
  }
  let duplicates = 0
  for (const photo of incoming) {
    const signature = photo.name + '\0' + photo.key
    if (seen.has(signature)) {
      duplicates++
      continue
    }
    merged.push(photo)
    seen.add(signature)
    const keys = keysByName.get(photo.name) || new Set<string>()
    keys.add(photo.key)
    keysByName.set(photo.name, keys)
  }
  if (merged.length > max)
    throw Error('每批最多 ' + max + ' 张照片，补选后共 ' + merged.length + ' 张，请减少或拆分导入')
  const collisions = Array.from(keysByName)
    .filter(([, keys]) => keys.size > 1)
    .map(([name]) => name)
  return { photos: merged, duplicates, collisions }
}
export const patchInput = (batch: Batch, i: number, entry: Input) => ({
  ...batch,
  rows: batch.rows.map((old, j) => (j === i ? entry : old)),
})
export function remap(t: Table, field: string, index: string): Table {
  const mapping = { ...t.mapping }
  if (index === '') delete mapping[field]
  else mapping[field] = Number(index)
  return { ...t, mapping }
}

// Ordering is a presentation hint only. Keep the server's original file indices,
// including when two folders contain a photo with the same basename.
export function photoGroups(files: Photo[], unused: number[], row: Input, matched: Match['matched']) {
  const available = new Set([...unused, ...Object.values(matched)])
  const sku = row.sku.trim()
  const local = files
    .map((p, i) => {
      const stem = p.name.replace(/\.[^.]*$/, '')
      const own =
        !!sku &&
        (p.folder === sku ||
          stem === sku ||
          (stem.startsWith(sku) && /^[\s_.-]/.test(stem.slice(sku.length))))
      const path = p.folder ? p.folder + '/' + p.name : p.name
      const group = !available.has(i) ? 3 : !unused.includes(i) ? 2 : own ? 0 : 1
      return { i, path, group, file: p }
    })
    .sort(
      (a, b) =>
        a.group - b.group || a.path.localeCompare(b.path, 'zh-CN', { numeric: true }) || a.i - b.i,
    )
  return ['同货号 · 未分配', '其他未分配', '当前商品已匹配', '其他商品已匹配']
    .map((title, group) => ({
      title,
      items: local.filter((t) => t.group === group),
    }))
    .filter((g) => g.items.length)
}

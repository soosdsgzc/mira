import { getBlob } from '../api'
import { nextId, stage as deskStage } from '../desk'
import { events, type Option } from '../event/api'
import type { Product, Scene, Shape } from './model'
import type { Design } from './api'
import { defaultSamples } from './practice'
import { measureImage, shapeFromRatio, type ImageMeasure } from './shape'

export type CatalogRef = {
  selection_id: string
  candidate_id: string
  revision: number
  sha256: string
}

export type LoftIntakeItem = {
  unit?: string | null
  sku: string
  name: string
  source_photo?: string | null
  media?: string | null
  ref?: CatalogRef | null
}

export type LoftIntake = {
  kind: 'catalog' | 'series' | 'library'
  items: LoftIntakeItem[]
}

export const catalogImageUrl = (ref: CatalogRef, full = true) =>
  '/api/v1/studio-batch/catalog/images/' +
  ref.selection_id +
  '/' +
  ref.revision +
  '/' +
  ref.candidate_id +
  '/' +
  ref.sha256 +
  '/' +
  (full ? 'file' : 'thumbnail')

const HASH = /^[a-f0-9]{64}$/
const TEXT_LIMIT = 120
const mimeFor = (blob: Blob, name: string) =>
  blob.type && blob.type.startsWith('image/')
    ? blob.type
    : /\.jpe?g$/i.test(name)
      ? 'image/jpeg'
      : /\.webp$/i.test(name)
        ? 'image/webp'
        : 'image/png'

const errorText = (error: unknown) =>
  error instanceof Error && error.message ? error.message : '读取失败'

export type IntakeDeps = {
  getBlobFn?: (url: string) => Promise<Blob>
  stageFn?: (file: File) => Promise<{ key: string }>
  newIdFn?: () => string
  optionsFn?: () => Promise<Option[]>
  cutFn?: (source: string, strokes?: unknown[], mode?: string) => Promise<{ image: string; method: string }>
  sourceFn?: (option: Option, index: number) => Promise<{ image: string; method: string }>
  measureFn?: (blob: Blob) => Promise<ImageMeasure>
  onProgress?: (done: number, total: number, label: string) => void
}

export type PreparedImage = {
  original: string
  image: string
  shape: Shape
  cut: boolean
  method: string
  warning?: string
}

export type PrepareDeps = {
  getBlobFn?: (url: string) => Promise<Blob>
  cutFn?: (source: string, strokes?: unknown[], mode?: string) => Promise<{ image: string; method: string }>
  sourceFn?: (option: Option, index: number) => Promise<{ image: string; method: string }>
  measureFn?: (blob: Blob) => Promise<ImageMeasure>
}

async function readSource(hash: string, getBlobFn: (url: string) => Promise<Blob>) {
  let blob: Blob
  try {
    blob = await getBlobFn('/api/v1/studio-batch/sources/' + hash)
  } catch (error) {
    throw Error('素材不可读（' + errorText(error) + '）')
  }
  if (!blob || !blob.size) throw Error('素材文件为空')
  return blob
}

/** 透明原图直接使用；有底色照片沿用 events.cut 本机试抠，失败保留原图并明确提示。 */
export async function prepareSourceImage(
  original: string,
  blob: Blob,
  deps: PrepareDeps = {},
): Promise<PreparedImage> {
  if (!blob || !blob.size) throw Error('图片为空')
  const getBlobFn = deps.getBlobFn || getBlob
  const cutFn = deps.cutFn || ((source: string) => events.cut(source, [], 'auto'))
  const measureFn = deps.measureFn || measureImage
  let originalMeasure: ImageMeasure
  try {
    originalMeasure = await measureFn(blob)
  } catch (error) {
    throw Error('无法读取图片内容（' + errorText(error) + '）')
  }
  if (originalMeasure.transparent) {
    return {
      original,
      image: original,
      shape: shapeFromRatio(originalMeasure.ratio),
      cut: false,
      method: '透明原图',
    }
  }
  try {
    const cut = await cutFn(original, [], 'auto')
    if (!cut?.image) throw Error('本机试抠没有返回图片')
    const cutBlob = await readSource(cut.image, getBlobFn)
    let cutMeasure: ImageMeasure
    try {
      cutMeasure = await measureFn(cutBlob)
    } catch (error) {
      throw Error('试抠结果无法读取（' + errorText(error) + '）')
    }
    return {
      original,
      image: cut.image,
      shape: shapeFromRatio(cutMeasure.ratio),
      cut: true,
      method: cut.method || 'auto',
    }
  } catch (error) {
    return {
      original,
      image: original,
      shape: shapeFromRatio(originalMeasure.ratio),
      cut: false,
      method: '原图',
      warning: '本机试抠未成功（' + errorText(error) + '），已保留原图，可在商品面板重试',
    }
  }
}

export async function prepareFileImage(
  file: File,
  deps: PrepareDeps & { stageFn?: (file: File) => Promise<{ key: string }> } = {},
): Promise<PreparedImage> {
  const stageFn = deps.stageFn || deskStage
  const media = await stageFn(file)
  return prepareSourceImage(media.key, file, deps)
}

export async function cutSourceImage(
  source: string,
  deps: PrepareDeps = {},
): Promise<{ image: string; method: string; shape: Shape }> {
  const getBlobFn = deps.getBlobFn || getBlob
  const cutFn = deps.cutFn || ((hash: string) => events.cut(hash, [], 'auto'))
  const measureFn = deps.measureFn || measureImage
  const cut = await cutFn(source, [], 'auto')
  if (!cut?.image) throw Error('本机试抠没有返回图片')
  const blob = await readSource(cut.image, getBlobFn)
  let measure: ImageMeasure
  try {
    measure = await measureFn(blob)
  } catch (error) {
    throw Error('试抠结果无法读取（' + errorText(error) + '）')
  }
  return { image: cut.image, method: cut.method || 'auto', shape: shapeFromRatio(measure.ratio) }
}

export type IntakeResult = {
  products: Product[]
  failed: { name: string; sku: string; reason: string }[]
  skipped: string[]
  warnings: string[]
}

const SOURCE_LABEL = {
  catalog: '商品中心',
  series: '系列出图',
  library: '商品库',
} as const

function matchOption(
  item: LoftIntakeItem,
  options: Option[],
): { option: Option | null; ambiguous?: string } {
  if (item.unit) {
    const hit = options.find((option) => option.unit === item.unit)
    if (hit) return { option: hit }
  }
  const sku = item.sku.trim().toLowerCase()
  if (sku) {
    const hits = options.filter((option) => option.sku.trim().toLowerCase() === sku)
    if (hits.length === 1) return { option: hits[0] }
    if (hits.length > 1)
      return {
        option: null,
        ambiguous: '货号 ' + item.sku.trim() + ' 对应多款商品记录，无法只凭货号确定是哪一款',
      }
  }
  return { option: null }
}

export async function resolveIntake(
  intake: LoftIntake,
  deps: IntakeDeps = {},
): Promise<IntakeResult> {
  if (intake.items.length > 20)
    throw Error('实景摄影棚最多 20 款，请先在入口减少选择（当前 ' + intake.items.length + ' 款）')
  const getBlobFn = deps.getBlobFn || getBlob
  const stageFn = deps.stageFn || deskStage
  const newIdFn = deps.newIdFn || nextId
  const optionsFn = deps.optionsFn || (() => events.options())
  const cutFn = deps.cutFn || ((source: string, strokes?: unknown[], mode?: string) => events.cut(source, strokes as never, mode))
  const sourceFn = deps.sourceFn || ((option: Option, index: number) => events.source(option, index))
  const measureFn = deps.measureFn || measureImage
  const report = deps.onProgress || (() => {})
  const label = SOURCE_LABEL[intake.kind] || '商品'
  const products: Product[] = []
  const failed: { name: string; sku: string; reason: string }[] = []
  const skipped: string[] = []
  const warnings: string[] = []
  const usedSku = new Set<string>()
  let options: Option[] = []
  let optionsIssue = ''
  try {
    options = await optionsFn()
  } catch (error) {
    optionsIssue = errorText(error)
    warnings.push('商品库列表读取失败：' + optionsIssue)
  }
  const total = intake.items.length
  const progress = (done: number, name: string) =>
    report(done, total, label + '正在读取商品 ' + done + ' / ' + total + (name ? ' · ' + name : ''))
  progress(0, '')
  for (const [index, item] of intake.items.entries()) {
    const name = (item.name.trim() || item.sku.trim() || '未命名商品').slice(0, TEXT_LIMIT)
    let sku = (item.sku.trim() || 'NO-SKU-' + (index + 1)).slice(0, TEXT_LIMIT)
    try {
      const matched = matchOption(item, options)
      if (matched.ambiguous) throw Error(matched.ambiguous)
      const option = matched.option
      let original = ''
      const unit: string | null = option?.unit ?? item.unit ?? null
      if (option) {
        const realSku = option.sku.trim().slice(0, TEXT_LIMIT)
        if (realSku) sku = realSku
        const photo = option.photos.find((key) => HASH.test(key))
        if (photo) {
          original = photo
        } else if (option.shots > 0) {
          try {
            const staged = await sourceFn(option, 0)
            if (!staged?.image || !HASH.test(staged.image)) throw Error('没有返回图片')
            original = staged.image
          } catch (error) {
            throw Error('通过稿原图不可读（' + errorText(error) + '）')
          }
        } else {
          throw Error('缺少可用的正面照片（仅建档商品还没有正面照片）')
        }
      } else {
        const direct = [item.source_photo, item.media].find(
          (value): value is string => !!value && HASH.test(value),
        )
        if (direct) {
          original = direct
        } else if (item.ref) {
          const blob = await getBlobFn(catalogImageUrl(item.ref))
          if (!blob || !blob.size) throw Error('商品通过稿图片为空')
          const file = new File([blob], (sku || name || 'product') + '.png', {
            type: mimeFor(blob, sku || name),
          })
          original = (await stageFn(file)).key
        } else {
          throw Error(
            optionsIssue
              ? '无法读取商品库，且没有可用的原始照片：' + optionsIssue
              : '商品库里找不到该商品记录或正面照片',
          )
        }
      }
      if (usedSku.has(sku.toLowerCase())) {
        skipped.push(name + '（' + sku + ' 已选过）')
        progress(index + 1, name)
        continue
      }
      if (!HASH.test(original)) throw Error('商品原图摘要无效')
      const blob = await readSource(original, getBlobFn)
      const prepared = await prepareSourceImage(original, blob, {
        getBlobFn,
        cutFn,
        measureFn,
      })
      if (prepared.warning) warnings.push(name + '：' + prepared.warning)
      usedSku.add(sku.toLowerCase())
      products.push({
        id: newIdFn(),
        sku,
        name,
        image: prepared.image,
        original: prepared.original,
        shape: prepared.shape,
        unit,
        stamp:
          label +
          (prepared.cut ? ' · 本机抠图' : '') +
          ' · ' +
          (sku || name),
        protect: null,
      })
    } catch (error) {
      failed.push({ name, sku, reason: errorText(error) })
    }
    progress(index + 1, name)
  }
  if (!products.length && failed.length) {
    const detail = failed
      .slice(0, 3)
      .map((item) => item.name + '（' + item.reason + '）')
      .join('、')
    throw Error('未能导入所选商品：' + detail + (failed.length > 3 ? ' 等 ' + failed.length + ' 款' : ''))
  }
  if (!products.length && skipped.length) throw Error('所选商品货号重复：' + skipped[0])
  return { products, failed, skipped, warnings }
}

export async function resolveLibraryOptions(
  options: Option[],
  deps: IntakeDeps = {},
): Promise<IntakeResult> {
  return resolveIntake(
    {
      kind: 'library',
      items: options.map((option) => ({
        unit: option.unit,
        sku: option.sku,
        name: option.name,
      })),
    },
    { ...deps, optionsFn: deps.optionsFn || (async () => options) },
  )
}

export function intakeDesign(
  products: Product[],
  scene: Scene,
  name = '商品中心 · 摄影棚',
): Design {
  return {
    name,
    scene,
    products,
    overrides: {},
    samples: defaultSamples(products),
    expanded: false,
    libraryId: null,
    libraryRevision: 0,
  }
}

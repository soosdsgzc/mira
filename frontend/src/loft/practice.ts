import { stage as deskStage } from '../desk'
import { makeScene, type Product, type Scene } from './model'
import { practiceProtect } from './shape'
import { FORMATS, slotId, type Design } from './api'

export const PRACTICE_UID = '7a' + '0'.repeat(30)
export const PRACTICE_NAME = '窗边石台'
export const PRACTICE_TITLE = '窗边石台 · 试用'
export const SAMPLE_COUNT = 20
export const PRACTICE_PATHS = {
  stone: '/loft/stone.png',
  pine: '/loft/pine.png',
  bottle: '/loft/bottle.png',
  jar: '/loft/jar.png',
  box: '/loft/box.png',
}
export const SAMPLE_NAMES = [
  '山雾香氛',
  '栖木面霜',
  '冬杉礼盒',
  '绛果香氛',
  '青苔面霜',
  '暮紫礼盒',
  '无花果香氛',
  '黑莓面霜',
  '白茶礼盒',
  '鸢尾香氛',
  '雨露面霜',
  '赤陶礼盒',
  '蜜桃香氛',
  '琥珀面霜',
  '春芽礼盒',
  '深海香氛',
  '夜蓝面霜',
  '星夜礼盒',
  '白檀香氛',
  '玫瑰面霜',
]
const SHAPE_CYCLE: Product['shape'][] = ['tall', 'jar', 'box']
const pad = (index: number) => String(index).padStart(2, '0')
export const samplePath = (index: number) => '/loft/samples/' + pad(index) + '.png'
export const practiceProductId = (index: number) => '7a' + '0'.repeat(28) + pad(index)
export const practiceSku = (index: number) => 'LFT-' + pad(index)
export const shapeForSample = (index: number) => SHAPE_CYCLE[(index - 1) % 3]
export const sampleName = (index: number) => SAMPLE_NAMES[(index - 1) % SAMPLE_NAMES.length]

export type PracticeDeps = {
  stageFn?: (file: File) => Promise<{ key: string }>
  fetchFn?: (url: string) => Promise<Response>
  onProgress?: (done: number, total: number, label: string) => void
}

const defaultStage = (file: File) => deskStage(file)
const defaultFetch = (url: string) => fetch(url)
async function fetchImage(
  url: string,
  name: string,
  fetchFn: (url: string) => Promise<Response>,
) {
  const response = await fetchFn(url)
  if (!response.ok) throw Error('素材缺失：' + url)
  const blob = await response.blob()
  if (!blob.size) throw Error('素材为空：' + url)
  return new File([blob], name, { type: blob.type || 'image/png' })
}

async function mapLimit<T, R>(values: T[], limit: number, run: (value: T) => Promise<R>) {
  const results: R[] = new Array(values.length)
  let cursor = 0
  const workers = Array.from({ length: Math.min(limit, values.length) }, async () => {
    while (cursor < values.length) {
      const current = cursor++
      results[current] = await run(values[current])
    }
  })
  await Promise.all(workers)
  return results
}

export type PracticeScene = { background: string; overlay: string | null; scene: Scene }
export type PracticeLibrary = PracticeScene & { products: Product[] }

const sceneCache = new WeakMap<
  (file: File) => Promise<{ key: string }>,
  Map<(url: string) => Promise<Response>, Promise<PracticeScene>>
>()
const libraryCache = new WeakMap<
  (file: File) => Promise<{ key: string }>,
  Map<(url: string) => Promise<Response>, Promise<PracticeLibrary>>
>()

export function loadPracticeScene(deps: PracticeDeps = {}): Promise<PracticeScene> {
  const stageFn = deps.stageFn || defaultStage
  const fetchFn = deps.fetchFn || defaultFetch
  const existing = sceneCache.get(stageFn)?.get(fetchFn)
  if (existing) return existing
  const run = (async () => {
    const [stone, pine] = await Promise.all([
      fetchImage(PRACTICE_PATHS.stone, 'loft-stone.png', fetchFn),
      fetchImage(PRACTICE_PATHS.pine, 'loft-pine.png', fetchFn),
    ])
    const [background, overlay] = await Promise.all([stageFn(stone), stageFn(pine)])
    const scene = practiceScene(background.key, overlay.key)
    return { background: background.key, overlay: overlay.key, scene }
  })()
  if (!sceneCache.has(stageFn)) sceneCache.set(stageFn, new Map())
  sceneCache.get(stageFn)!.set(fetchFn, run)
  run.catch(() => sceneCache.get(stageFn)?.delete(fetchFn))
  return run
}

export function practiceScene(background: string, overlay: string | null): Scene {
  return makeScene(background, overlay)
}

export function loadPractice(deps: PracticeDeps = {}): Promise<PracticeLibrary> {
  const stageFn = deps.stageFn || defaultStage
  const fetchFn = deps.fetchFn || defaultFetch
  const outer = libraryCache.get(stageFn)
  const existing = outer?.get(fetchFn)
  if (existing && !deps.onProgress) return existing
  const report = deps.onProgress || (() => {})
  const run = (async () => {
    report(0, SAMPLE_COUNT + 2, '正在读取窗边石台与松枝素材')
    const base = await loadPracticeScene({ stageFn, fetchFn })
    report(2, SAMPLE_COUNT + 2, '正在读取 20 款练习商品')
    let finished = 0
    const loaded = await mapLimit(
      Array.from({ length: SAMPLE_COUNT }, (_, i) => i + 1),
      4,
      async (index) => {
        const shape = shapeForSample(index)
        const file = await fetchImage(samplePath(index), 'loft-sample-' + pad(index) + '.png', fetchFn)
        const media = await stageFn(file)
        finished++
        report(
          Math.min(SAMPLE_COUNT, finished) + 2,
          SAMPLE_COUNT + 2,
          '正在准备练习素材 ' + Math.min(SAMPLE_COUNT, finished) + ' / ' + SAMPLE_COUNT,
        )
        return { index, hash: media.key, shape }
      },
    ).catch((error: unknown) => {
      throw error instanceof Error && /素材/.test(error.message)
        ? Error(error.message + '（请检查 frontend/public/loft/samples 下的 01~20 练习图）')
        : error
    })
    const products: Product[] = loaded.map(({ index, hash, shape }) => ({
      id: practiceProductId(index),
      sku: practiceSku(index),
      name: sampleName(index),
      image: hash,
      original: hash,
      shape,
      unit: null,
      stamp: '虚构练习素材 · ' + pad(index),
      protect: practiceProtect(index, shape),
    }))
    report(SAMPLE_COUNT + 2, SAMPLE_COUNT + 2, '练习素材已就绪')
    return { ...base, products }
  })()
  if (!libraryCache.has(stageFn)) libraryCache.set(stageFn, new Map())
  libraryCache.get(stageFn)!.set(fetchFn, run)
  run.catch(() => libraryCache.get(stageFn)?.delete(fetchFn))
  return run
}

export function practiceDesign(library: PracticeLibrary): Design {
  const samples = [1, 2, 3]
    .map((index) => library.products[index - 1]?.id)
    .filter((value): value is string => !!value)
  return {
    name: PRACTICE_TITLE,
    scene: library.scene,
    products: library.products,
    overrides: {},
    samples: samples.length ? samples : library.products.slice(0, 1).map((p) => p.id),
    expanded: false,
    libraryId: null,
    libraryRevision: 0,
  }
}

export function emptyDesign(scene: Scene, name = '未命名摄影棚'): Design {
  return {
    name,
    scene,
    products: [],
    overrides: {},
    samples: [],
    expanded: false,
    libraryId: null,
    libraryRevision: 0,
  }
}

export function defaultSamples(products: Product[]) {
  const chosen: string[] = []
  for (const shape of SHAPE_CYCLE) {
    const match = products.find((p) => p.shape === shape && !chosen.includes(p.id))
    if (match) chosen.push(match.id)
  }
  for (const product of products) {
    if (chosen.length >= 3) break
    if (!chosen.includes(product.id)) chosen.push(product.id)
  }
  return chosen.slice(0, 3)
}

export function designSlots(design: Design) {
  return design.products.flatMap((product) =>
    FORMATS.map((format) => slotId(product.id, format)),
  )
}

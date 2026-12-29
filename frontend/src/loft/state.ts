import {
  FORMAT_LABEL,
  FORMAT_SIZE,
  activeSlots,
  draftDesignSchema,
  kitDiff,
  parseSlot,
  sceneSchema,
  slotId,
  type Design,
  type Format,
  type Pose,
  type Product,
  type Scene,
  type SlotView,
} from './api'
import type { IntentDirective, IntentPlan } from './intent'

export type Scope = 'slot' | 'shape' | 'scene'
export const SCOPES: { key: Scope; label: string; hint: string }[] = [
  { key: 'slot', label: '只改这张', hint: '只改当前这一张画面，其余画面保持原样' },
  { key: 'shape', label: '同类商品', hint: '只改当前画幅的同外形画面，先预览当前与将来影响' },
  { key: 'scene', label: '整套场景', hint: '修改共享布景的光向、留白与默认摆法，已有单张调整的画面保留' },
]
export const SHAPE_LABEL: Record<Product['shape'], string> = {
  tall: '高瓶',
  jar: '矮罐',
  box: '盒装',
}
export const SHAPES: Product['shape'][] = ['tall', 'jar', 'box']

export function stableStringify(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value)
  if (Array.isArray(value)) return '[' + value.map(stableStringify).join(',') + ']'
  const record = value as Record<string, unknown>
  return (
    '{' +
    Object.keys(record)
      .filter((key) => record[key] !== undefined)
      .sort()
      .map((key) => JSON.stringify(key) + ':' + stableStringify(record[key]))
      .join(',') +
    '}'
  )
}

export function shadowsOf(design: Design): Record<string, number> {
  return design.shadows ?? {}
}

/** 0~1 的绝对值，0 是有效值；没有单张设置时返回 undefined（跟随共享场景）。 */
export function productShadeOf(design: Design, slot: string): number | undefined {
  const value = design.shadows?.[slot]
  if (typeof value !== 'number' || !Number.isFinite(value)) return undefined
  return Math.min(1, Math.max(0, value))
}

/**
 * 设计指纹忽略缺省与空 shadows 的差异，避免清空单张阴影后误报未保存修改。
 * 非空 shadows 仍是设计的一部分，保存后会影响后续共享布景变化时是否保留单张设置。
 */
export const designFingerprint = (design: Design) => {
  const shadows = design.shadows
  if (!shadows || !Object.keys(shadows).length) {
    const rest: Record<string, unknown> = { ...design }
    delete rest.shadows
    return stableStringify(rest)
  }
  return stableStringify({ ...design, shadows })
}

export function effectivePose(
  scene: Scene,
  product: Product,
  format: Format,
  override?: Pose,
): Pose {
  const base = scene.frames[format].poses[product.shape]
  const src = override ?? base
  return {
    x: Math.min(1, Math.max(0, src.x)),
    y: Math.min(0.6, Math.max(-0.6, src.y)),
    s: Math.min(1.8, Math.max(0.15, src.s)),
  }
}

/** 与后端 Design.visible 完全对齐：只含影响这一张成片的可见字段、实际 pose 与单张阴影。 */
export function slotFingerprint(
  scene: Scene,
  product: Product,
  format: Format,
  override?: Pose,
  productShade?: number,
) {
  const frame = scene.frames[format]
  const pose = effectivePose(scene, product, format, override)
  const customShade =
    typeof productShade === 'number' && Number.isFinite(productShade)
      ? productShade
      : undefined
  const visibleScene: Record<string, unknown> = {
    background: scene.background,
    overlay: scene.overlay,
    overlayBox: scene.overlayBox,
    strokes: scene.strokes,
    light: scene.light,
    shade: scene.shade,
    soft: scene.soft,
    length: scene.length,
    floor: frame.floor,
    head: frame.head,
    left: frame.left,
    right: frame.right,
  }
  if (scene.overlay) {
    // 前景素材仍跟随共享 scene.shade；只有单张阴影与共享不同才是可见差异。
    // 无单张设置或等于共享值时保持旧签名，避免误触发复审。
    if (customShade !== undefined && customShade !== scene.shade) {
      visibleScene.productShade = customShade
    }
  } else if (customShade !== undefined) {
    // 没有前景素材时只有商品阴影消费 shade，用该张的有效值替换可见 shade，
    // 这样共享 shade 改动不会让已有单张绝对阴影的画面被误判需复审。
    visibleScene.shade = customShade
  }
  return stableStringify({
    slot: slotId(product.id, format),
    format,
    size: FORMAT_SIZE[format],
    scene: visibleScene,
    product: {
      image: product.image,
      shape: product.shape,
      protect: product.protect,
    },
    pose,
  })
}

export function viewFingerprint(view: SlotView, scene: Scene, productShade?: number) {
  return slotFingerprint(scene, view.product, view.format, view.override, productShade)
}

export const slotsOfProduct = (product: string): string[] => [
  slotId(product, 'sq'),
  slotId(product, 'pt'),
]

export function cloneDesign(design: Design): Design {
  return JSON.parse(JSON.stringify(design)) as Design
}

export type PoseChange = {
  design: Design
  changed: string[]
  kept: string[]
  summary: string
}

export function applyPoseScope(
  design: Design,
  slot: string,
  pose: Pose,
  scope: Scope,
): PoseChange {
  const parsed = parseSlot(slot)
  const views = activeSlots(design)
  if (!parsed) return { design, changed: [], kept: views.map((v) => v.slot), summary: '' }
  const current = views.find((v) => v.slot === slot)
  if (!current) return { design, changed: [], kept: views.map((v) => v.slot), summary: '' }
  const next = cloneDesign(design)
  const clean: Pose = {
    x: Math.min(1, Math.max(0, pose.x)),
    y: Math.min(0.6, Math.max(-0.6, pose.y)),
    s: Math.min(1.8, Math.max(0.15, pose.s)),
  }
  const same = (a: Pose, b: Pose) =>
    Math.abs(a.x - b.x) < 1e-6 && Math.abs(a.y - b.y) < 1e-6 && Math.abs(a.s - b.s) < 1e-6
  if (scope === 'slot') {
    const before = effectivePose(design.scene, current.product, current.format, current.override)
    if (same(before, clean)) {
      return { design, changed: [], kept: views.map((v) => v.slot), summary: '只改这张 · 姿势没有变化' }
    }
    next.overrides[slot] = clean
    return {
      design: next,
      changed: [slot],
      kept: views.filter((v) => v.slot !== slot).map((v) => v.slot),
      summary: '只改这张 · ' + FORMAT_LABEL[current.format],
    }
  }
  // 同类商品 / 整套场景：更新共享的该外形×画幅默认摆法，确认试样后的同类商品一并沿用；
  // 单张调整过的画面保留自己的姿势。
  next.scene.frames[current.format].poses[current.product.shape] = clean
  const changed: string[] = []
  for (const view of views) {
    const before = effectivePose(design.scene, view.product, view.format, design.overrides[view.slot])
    const after = effectivePose(next.scene, view.product, view.format, next.overrides[view.slot])
    if (!same(before, after)) changed.push(view.slot)
  }
  const kept = views.filter((v) => !changed.includes(v.slot)).map((v) => v.slot)
  return {
    design: next,
    changed,
    kept,
    summary:
      (scope === 'shape' ? '同类商品' : '共享布景') +
      ' · ' +
      SHAPE_LABEL[current.product.shape] +
      '在' +
      FORMAT_LABEL[current.format] +
      '的摆法（同步到全部同类商品）',
  }
}

export type SceneImpact = {
  fields: string[]
  changed: SlotView[]
  kept: SlotView[]
}

export function sceneImpact(design: Design, nextScene: Scene): SceneImpact {
  const fields = kitDiff(design.scene, nextScene)
  const views = activeSlots(design)
  if (!fields.length) return { fields, changed: [], kept: views }
  const changed: SlotView[] = []
  const kept: SlotView[] = []
  for (const view of views) {
    const shade = productShadeOf(design, view.slot)
    const before = slotFingerprint(design.scene, view.product, view.format, view.override, shade)
    const after = slotFingerprint(nextScene, view.product, view.format, view.override, shade)
    if (before !== after) changed.push(view)
    else kept.push(view)
  }
  return { fields, changed, kept }
}

export type DesignChange = {
  design: Design
  changed: string[]
  kept: string[]
  fields: string[]
}

export function applySceneChange(design: Design, nextScene: Scene): DesignChange {
  const impact = sceneImpact(design, nextScene)
  const next = cloneDesign(design)
  next.scene = nextScene
  return {
    design: next,
    changed: impact.changed.map((v) => v.slot),
    kept: impact.kept.map((v) => v.slot),
    fields: impact.fields,
  }
}

export function changeProtect(design: Design, productId: string, protect: Product['protect']) {
  const next = cloneDesign(design)
  const target = next.products.find((p) => p.id === productId)
  if (!target) return { design, changed: [] as string[] }
  target.protect = protect
  return { design: next, changed: slotsOfProduct(productId) }
}

export function changeShape(design: Design, productId: string, shape: Product['shape']) {
  const next = cloneDesign(design)
  const target = next.products.find((p) => p.id === productId)
  if (!target || target.shape === shape) return { design, changed: [] as string[] }
  target.shape = shape
  for (const slot of slotsOfProduct(productId)) delete next.overrides[slot]
  return { design: next, changed: slotsOfProduct(productId) }
}

export function replaceProduct(
  design: Design,
  productId: string,
  patch: Partial<Pick<Product, 'image' | 'original' | 'name' | 'sku' | 'protect' | 'shape'>>,
) {
  const next = cloneDesign(design)
  const target = next.products.find((p) => p.id === productId)
  if (!target) return { design, changed: [] as string[] }
  Object.assign(target, patch)
  return { design: next, changed: slotsOfProduct(productId) }
}

export function setSamples(design: Design, samples: string[]) {
  const valid = samples.filter((uid, index) => design.products.some((p) => p.id === uid) && samples.indexOf(uid) === index)
  const next = cloneDesign(design)
  next.samples = valid.slice(0, 3)
  if (!next.samples.length && next.products[0]) next.samples = [next.products[0].id]
  return next
}

export function addProduct(design: Design, product: Product) {
  const next = cloneDesign(design)
  if (next.products.length >= 20) throw Error('最多保留 20 款商品')
  if (next.products.some((p) => p.id === product.id)) throw Error('这款商品已经加入摄影棚')
  next.products.push(product)
  if (next.samples.length < 3) next.samples.push(product.id)
  return next
}

export function removeProduct(design: Design, productId: string) {
  const next = cloneDesign(design)
  next.products = next.products.filter((p) => p.id !== productId)
  for (const slot of slotsOfProduct(productId)) {
    delete next.overrides[slot]
    if (next.shadows) delete next.shadows[slot]
  }
  const samples = next.samples.filter((uid) => uid !== productId)
  next.samples = samples.length ? samples : next.products[0] ? [next.products[0].id] : []
  return next
}

export type SampleSummary = {
  count: number
  products: Product[]
  unselected: Product[]
  shapes: Product['shape'][]
  missingShapes: Product['shape'][]
  uncoveredShapes: Product['shape'][]
  remaining: number
  views: number
}

export function sampleSummary(design: Design): SampleSummary {
  const products = design.products.filter((product) => design.samples.includes(product.id))
  const unselected = design.products.filter((product) => !design.samples.includes(product.id))
  const shapes = SHAPES.filter((shape) => products.some((product) => product.shape === shape))
  const missingShapes = SHAPES.filter((shape) => !shapes.includes(shape))
  // 只有确实未入选、且其外形没有被任何代表试样覆盖的商品，才会按默认摆法生成。
  const uncoveredShapes = SHAPES.filter(
    (shape) =>
      !shapes.includes(shape) && unselected.some((product) => product.shape === shape),
  )
  return {
    count: products.length,
    products,
    unselected,
    shapes,
    missingShapes,
    uncoveredShapes,
    remaining: unselected.length,
    views: products.length * 2,
  }
}

export function confirmSamples(design: Design) {
  const next = cloneDesign(design)
  // 空试样或引用了不存在商品的试样不能展开整批。
  if (!sampleSummary(design).count) return next
  next.expanded = true
  return next
}

export type IntentImpact = {
  currentChanged: number
  currentKept: number
  currentTotal: number
  futureChanged: number
  futureKept: number
  futureTotal: number
}

export type IntentPreview = {
  design: Design
  changed: SlotView[]
  kept: SlotView[]
  changes: { field: string; from: string; to: string }[]
  notes: string[]
  manualNotes: string[]
  focus: { format?: Format; productId?: string }
  hasChanges: boolean
  impact: IntentImpact
  /** 需要「整套场景」才能生效的共享或跨画面要求；当前范围不会悄悄扩大。 */
  blocked: { labels: string[]; reasons: string[] }
}

const LIGHT_VALUE = { left: -0.6, center: 0, right: 0.6 } as const
const ALIGN_X = { left: 0.32, center: 0.5, right: 0.68 } as const
const ALIGN_LABEL = { left: '靠左对齐', center: '水平居中', right: '靠右对齐' } as const
const SHORT_FORMAT: Record<Format, string> = { sq: '方图', pt: '竖版' }

function lightDirection(value: number): 'left' | 'right' | 'center' {
  if (value <= -0.15) return 'left'
  if (value >= 0.15) return 'right'
  return 'center'
}

const LIGHT_COPY = { left: '左侧来光', right: '右侧来光', center: '正面光' } as const

function shapeTexts(shape: Product['shape']): string {
  return SHAPE_LABEL[shape]
}

type DirectiveResult = {
  applied: boolean
  changes: { field: string; from: string; to: string }[]
  notes: string[]
  label: string
}

function authorized(directive: IntentDirective, scope: Scope, view: SlotView | undefined) {
  if (scope === 'scene') return true
  if (directive.kind === 'light' || directive.kind === 'head') return false
  if (!view) return false
  const fitsFormat =
    !directive.formats ||
    (directive.formats.length === 1 && directive.formats[0] === view.format)
  const fitsShape =
    !directive.shapes ||
    (directive.shapes.length === 1 && directive.shapes[0] === view.product.shape)
  return fitsFormat && fitsShape
}

function directiveLabel(directive: IntentDirective): string {
  if (directive.kind === 'light') return '光向改为' + LIGHT_COPY[directive.value]
  if (directive.kind === 'head') {
    const scope = directive.formats
      ? directive.formats.map((f) => FORMAT_LABEL[f]).join('、')
      : '方图与竖版'
    return scope + ' 上方留白留出标题空间'
  }
  const scope =
    (directive.formats ? directive.formats.map((f) => FORMAT_LABEL[f]).join('、') : '') +
    (directive.formats && directive.shapes ? ' · ' : '') +
    (directive.shapes ? directive.shapes.map((sh) => shapeTexts(sh)).join('、') : '')
  return (scope ? scope + ' · ' : '') + '水平摆放改为' + ALIGN_LABEL[directive.value]
}

function applyDirective(
  next: Design,
  directive: IntentDirective,
  scope: Scope,
  view: SlotView | undefined,
): DirectiveResult {
  const changes: { field: string; from: string; to: string }[] = []
  const notes: string[] = []
  const label = directiveLabel(directive)
  if (directive.kind === 'light') {
    const wanted = LIGHT_VALUE[directive.value]
    const direction = lightDirection(next.scene.light)
    if (direction === directive.value) {
      notes.push('当前已经是' + LIGHT_COPY[directive.value] + '，光向保持不变')
      return { applied: false, changes, notes, label }
    }
    changes.push({ field: '光向', from: LIGHT_COPY[direction], to: LIGHT_COPY[directive.value] })
    next.scene.light = Math.min(1, Math.max(-1, wanted))
    return { applied: true, changes, notes, label }
  }
  if (directive.kind === 'head') {
    const formats: Format[] = directive.formats ?? ['sq', 'pt']
    let touched = false
    for (const format of formats) {
      const frame = next.scene.frames[format]
      const target = format === 'pt' ? 0.24 : 0.14
      if (frame.head < target - 1e-6) {
        changes.push({
          field: '上方留白（' + FORMAT_LABEL[format] + '）',
          from: '留白 ' + Math.round(frame.head * 100) + '%',
          to: '留白 ' + Math.round(target * 100) + '%',
        })
        frame.head = target
        touched = true
      }
    }
    if (!touched)
      notes.push(formats.map((f) => FORMAT_LABEL[f]).join('、') + '已有足够上方留白，保持不变')
    return { applied: touched, changes, notes, label }
  }
  // align
  const targetX = Math.min(1, Math.max(0, ALIGN_X[directive.value]))
  if (scope === 'slot') {
    if (!view) {
      notes.push('当前没有可调整的画面')
      return { applied: false, changes, notes, label }
    }
    const before = effectivePose(next.scene, view.product, view.format, next.overrides[view.slot])
    if (Math.abs(before.x - targetX) < 1e-6) {
      notes.push(
        '当前「' +
          view.product.name +
          ' · ' +
          FORMAT_LABEL[view.format] +
          '」已' +
          ALIGN_LABEL[directive.value] +
          '，保持不变',
      )
      return { applied: false, changes, notes, label }
    }
    next.overrides[view.slot] = { ...before, x: targetX }
    changes.push({
      field: '水平摆放（只改这张 · ' + view.product.name + ' · ' + FORMAT_LABEL[view.format] + '）',
      from: 'X ' + Math.round(before.x * 100) + '%',
      to: ALIGN_LABEL[directive.value],
    })
    return { applied: true, changes, notes, label }
  }
  let formats: Format[]
  let shapes: Product['shape'][]
  if (scope === 'shape') {
    // 同类范围只改当前画幅与当前外形，不碰其它类
    formats = [view?.format ?? 'sq']
    shapes = [view?.product.shape ?? 'tall']
  } else {
    formats = directive.formats ?? ['sq', 'pt']
    shapes = directive.shapes ?? [...SHAPES]
  }
  let touched = 0
  for (const format of formats) {
    for (const shape of shapes) {
      const pose = next.scene.frames[format].poses[shape]
      if (Math.abs(pose.x - targetX) > 1e-6) {
        pose.x = targetX
        touched++
      }
    }
  }
  const scopeText =
    formats.map((f) => SHORT_FORMAT[f]).join('、') +
    (shapes.length < SHAPES.length ? ' · ' + shapes.map((s) => SHAPE_LABEL[s]).join('、') : '')
  if (touched) {
    changes.push({
      field: '水平摆放（' + scopeText + '）',
      from: '原共享摆法',
      to: ALIGN_LABEL[directive.value],
    })
  } else {
    notes.push(scopeText + ' 的摆法已是' + ALIGN_LABEL[directive.value] + '，保持不变')
  }
  return { applied: touched > 0, changes, notes, label }
}

function previewDesignFor(design: Design, plan: IntentPlan, scope: Scope, view?: SlotView) {
  const next = cloneDesign(design)
  const changes: { field: string; from: string; to: string }[] = []
  const notes: string[] = []
  const blocked: { labels: string[]; reasons: string[] } = { labels: [], reasons: [] }
  for (const directive of plan.directives) {
    if (authorized(directive, scope, view)) {
      const result = applyDirective(next, directive, scope, view)
      changes.push(...result.changes)
      notes.push(...result.notes)
      continue
    }
    // 当前范围未授权：先探测套用到共享布景是否真的有变化，已满足的直接提示，不误报需要切换
    const probe = applyDirective(cloneDesign(design), directive, 'scene', view)
    if (!probe.applied) {
      notes.push(...probe.notes)
      continue
    }
    blocked.labels.push(probe.label)
    blocked.reasons.push(
      directive.kind === 'light'
        ? '光向属于共享布景'
        : directive.kind === 'head'
          ? '上方留白属于共享布景'
          : '指令限定的画幅/外形与当前画面不同',
    )
  }
  return { next, changes, notes, blocked }
}

export function previewIntent(
  design: Design,
  plan: IntentPlan,
  scope: Scope,
  currentView?: SlotView,
): IntentPreview {
  const view =
    currentView && activeSlots(design).some((item) => item.slot === currentView.slot)
      ? currentView
      : activeSlots(design)[0]
  const { next, changes, notes: directiveNotes, blocked } = previewDesignFor(design, plan, scope, view)
  const changed: SlotView[] = []
  const kept: SlotView[] = []
  for (const item of activeSlots(design)) {
    const before = slotFingerprint(
      design.scene,
      item.product,
      item.format,
      design.overrides[item.slot],
      productShadeOf(design, item.slot),
    )
    const product = next.products.find((p) => p.id === item.product.id) || item.product
    const after = slotFingerprint(
      next.scene,
      product,
      item.format,
      next.overrides[item.slot],
      productShadeOf(next, item.slot),
    )
    if (before !== after) changed.push(item)
    else kept.push(item)
  }
  let futureChanged = 0
  let futureKept = 0
  if (!design.expanded) {
    const samples = new Set(design.samples)
    for (const product of design.products) {
      if (samples.has(product.id)) continue
      for (const format of ['sq', 'pt'] as Format[]) {
        const slot = slotId(product.id, format)
        const before = slotFingerprint(
          design.scene,
          product,
          format,
          design.overrides[slot],
          productShadeOf(design, slot),
        )
        const after = slotFingerprint(
          next.scene,
          product,
          format,
          next.overrides[slot],
          productShadeOf(next, slot),
        )
        if (before !== after) futureChanged++
        else futureKept++
      }
    }
  }
  const hasChanges = designFingerprint(design) !== designFingerprint(next)
  const focus: IntentPreview['focus'] = {}
  if (plan.formatFocus) focus.format = plan.formatFocus
  if (plan.shapeFocus) {
    const match = activeSlots(design).find((item) => item.product.shape === plan.shapeFocus)
    if (match) focus.productId = match.product.id
    else directiveNotes.push('当前试样里没有' + SHAPE_LABEL[plan.shapeFocus] + '，保持当前商品')
  }
  const notes = Array.from(
    new Set([...plan.notes, ...directiveNotes, ...(hasChanges && changed.length === 0 ? ['当前活跃画面未变化，已更新共享摆法，确认试样后的同类商品会沿用'] : [])]),
  )
  return {
    design: next,
    changed,
    kept,
    changes,
    notes,
    manualNotes: Array.from(new Set(plan.manualNotes)),
    focus,
    hasChanges,
    impact: {
      currentChanged: changed.length,
      currentKept: kept.length,
      currentTotal: changed.length + kept.length,
      futureChanged,
      futureKept,
      futureTotal: futureChanged + futureKept,
    },
    blocked: { labels: Array.from(new Set(blocked.labels)), reasons: Array.from(new Set(blocked.reasons)) },
  }
}

export function describeSceneDiff(oldScene: Scene, nextScene: Scene) {
  return kitDiff(oldScene, nextScene)
}

export function currentProduct(design: Design, productId?: string) {
  const views = activeSlots(design)
  if (!views.length) return undefined
  return (
    views.find((v) => v.product.id === productId && v.format === 'sq')?.product ||
    views.find((v) => v.product.id === productId)?.product ||
    views[0].product
  )
}

export function productsInShape(design: Design, shape: Product['shape']) {
  return design.products.filter((p) => p.shape === shape)
}

export function findView(design: Design, slot: string) {
  return activeSlots(design).find((v) => v.slot === slot)
}

export function designProblems(design: Design): string[] {
  const problems: string[] = []
  if (!design.name.trim()) problems.push('请填写摄影棚名称')
  else if (design.name.length > 120) problems.push('摄影棚名称请控制在 120 字以内')
  if (!design.products.length) problems.push('至少添加 1 款商品后再保存')
  if (design.products.length > 20) problems.push('最多保留 20 款商品')
  const ids = new Set<string>()
  const skus = new Set<string>()
  for (const product of design.products) {
    if (ids.has(product.id)) problems.push('商品编号重复，请重新添加')
    ids.add(product.id)
    const sku = product.sku.trim().toLowerCase()
    if (!sku) problems.push('「' + (product.name || '商品') + '」缺少货号')
    else if (skus.has(sku)) problems.push('货号 ' + product.sku + ' 重复了，同款请只保留一次')
    skus.add(sku)
    if (!product.name.trim()) problems.push('商品名称不能为空')
    if (product.name.length > 120 || product.sku.length > 120)
      problems.push('商品名称或货号请控制在 120 字以内')
    if (product.stamp.length > 256) problems.push('商品来源标记过长')
  }
  if (!design.samples.length) problems.push('请选择 1~3 款代表试样')
  if (design.samples.length > 3) problems.push('代表试样最多 3 款')
  if (new Set(design.samples).size !== design.samples.length) problems.push('代表试样不能重复')
  for (const uid of design.samples) {
    if (!ids.has(uid)) problems.push('代表试样必须来自当前商品')
  }
  for (const key of Object.keys(design.overrides)) {
    const parsed = parseSlot(key)
    if (!parsed || !ids.has(parsed.productId)) problems.push('单张调整引用了不存在的商品')
  }
  const shadows = design.shadows ?? {}
  if (Object.keys(shadows).length > 40) problems.push('单张阴影最多保留 40 项')
  for (const [key, value] of Object.entries(shadows)) {
    const parsed = parseSlot(key)
    if (!parsed || !ids.has(parsed.productId)) problems.push('单张阴影引用了不存在的商品')
    if (typeof value !== 'number' || !Number.isFinite(value) || value < 0 || value > 1)
      problems.push('单张阴影强度需在 0~1 之间')
  }
  if (design.scene.strokes.some((stroke) => !stroke.dots.length))
    problems.push('前景画笔缺少笔画点，请重新描画或擦除')
  if (!sceneSchema.safeParse(design.scene).success) problems.push('布景参数超出范围，请调整后重试')
  if (!draftDesignSchema.safeParse(design).success) problems.push('画面或商品参数无效，请重新选择素材')
  return Array.from(new Set(problems))
}

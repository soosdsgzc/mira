// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { makeScene, type Product } from './model'
import {
  activeProducts,
  activeSlots,
  designSchema,
  FORMAT_SIZE,
  intentQuoteSchema,
  kitDiff,
  loftApi,
  packFileName,
  parseSlot,
  slotId,
  slotLabel,
  stateSchema,
  type Design,
  type LoftKit,
  type LoftPack,
  type LoftState,
} from './api'
import {
  addProduct,
  applyPoseScope,
  applySceneChange,
  changeProtect,
  changeShape,
  designFingerprint,
  designProblems,
  effectivePose,
  previewIntent,
  removeProduct,
  replaceProduct,
  sceneImpact,
  setSamples,
  slotFingerprint,
  stableStringify,
} from './state'
import { commit, redo, startHistory, undo } from './history'
import {
  buildOnlinePlan,
  clearPendingIntent,
  describeDirectives,
  mergeSuggestion,
  parseLocalIntent,
  planFromSuggestion,
  readPendingIntent,
  suggestionLines,
  writePendingIntent,
  type IntentPlan,
} from './intent'
import {
  clearDrafts,
  listRecent,
  readBackup,
  readDraft,
  removeDraft,
  writeBackup,
  writeDraft,
} from './drafts'
import {
  PRACTICE_UID,
  SAMPLE_NAMES,
  loadPractice,
  loadPracticeScene,
  practiceDesign,
  practiceProductId,
  practiceSku,
  sampleName,
  shapeForSample,
  emptyDesign,
} from './practice'
import {
  catalogImageUrl,
  cutSourceImage,
  intakeDesign,
  prepareFileImage,
  prepareSourceImage,
  resolveIntake,
  resolveLibraryOptions,
  type IntakeDeps,
} from './intake'
import { analyzeAlpha, shapeFromRatio, type ImageMeasure } from './shape'
import { bootProject, isNotFound, slotFingerprintMap } from './boot'
import { renderProof, revokeProof } from './proofs'
import { StudioError } from '../api'

vi.mock('./render', () => ({
  paint: vi.fn(() => ({ box: { x: 0.2, y: 0.3, w: 0.4, h: 0.5 }, issues: ['松枝挡住了标签保护区'] })),
}))

const hash64 = (seed: string) => {
  let out = ''
  for (let lane = 0; lane < 8; lane++) {
    let h = (2166136261 ^ Math.imul(lane + 1, 0x9e3779b9)) >>> 0
    for (let i = 0; i < seed.length; i++) {
      h ^= seed.charCodeAt(i)
      h = Math.imul(h, 16777619) >>> 0
      h ^= h >>> 13
    }
    h = (h + seed.length + lane) >>> 0
    h = Math.imul(h ^ (h >>> 16), 0x85ebca6b) >>> 0
    h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35) >>> 0
    h ^= h >>> 16
    out += (h >>> 0).toString(16).padStart(8, '0')
  }
  return out
}
const hex32 = (n: number) => n.toString(16).padStart(32, '0')

function product(index: number, shape: Product['shape'] = 'tall'): Product {
  return {
    id: hex32(index),
    sku: 'SKU-' + index,
    name: '商品 ' + index,
    image: hash64('image' + index),
    original: hash64('original' + index),
    shape,
    unit: null,
    stamp: '测试 · ' + index,
    protect: null,
  }
}

function exampleDesign(expanded = false, count = 2): Design {
  const products = Array.from({ length: count }, (_, i) =>
    product(i + 1, (['tall', 'jar', 'box'] as const)[i % 3]),
  )
  const base = makeScene(hash64('bg'), hash64('overlay'))
  return {
    name: '测试摄影棚',
    scene: base,
    products,
    overrides: {},
    samples: products.slice(0, Math.min(3, products.length)).map((p) => p.id),
    expanded,
    libraryId: null,
    libraryRevision: 0,
  }
}

function measure(ratio: number, transparent = true): ImageMeasure {
  return {
    width: 100,
    height: Math.round(100 * ratio),
    ratio,
    transparent,
    content: { x: 0, y: 0, w: 1, h: 1 },
    coverage: 0.5,
  }
}

function stateFixture(design: Design, revision = 1): LoftState {
  const signatures: Record<string, string> = {}
  for (const view of activeSlots(design)) {
    signatures[view.slot] = hash64(
      slotFingerprint(design.scene, view.product, view.format, view.override),
    )
  }
  return {
    id: hex32(99),
    revision,
    updated: '2026-12-29T10:00:00Z',
    design,
    signatures,
    approved: {},
    changed: Object.keys(signatures),
    last: null,
  }
}

function packFixture(design: Design, mode = 'full'): LoftPack {
  const views = activeSlots(design)
  const files = Object.fromEntries(views.map((v) => [v.slot, hash64('proof' + v.slot)]))
  return {
    id: hex32(77),
    version: 4,
    time: '2026-12-29T10:10:00Z',
    mode,
    changed: views.slice(0, mode === 'full' ? views.length : 1).map((v) => v.slot),
    removed: [],
    files,
    signatures: files,
    names: Object.fromEntries(views.map((v) => [v.slot, v.slot + '.jpg'])),
  }
}

function jsonResponse(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  })
}

describe('历史记录与指纹', () => {
  it('撤销重做保留分支并限制长度', () => {
    const a = { n: 1 },
      b = { n: 2 },
      c = { n: 3 }
    let history = startHistory(a)
    history = commit(history, b)
    history = commit(history, c)
    expect(history.past).toEqual([a, b])
    history = undo(history)
    expect(history.present).toBe(b)
    expect(history.future).toEqual([c])
    history = commit(history, { n: 4 })
    expect(history.future).toEqual([])
    history = redo(history)
    expect(history.present).toEqual({ n: 4 })
    let long = startHistory(0)
    for (let i = 1; i <= 80; i++) long = commit(long, i)
    expect(long.past).toHaveLength(60)
  })

  it('稳定字符串化与单张指纹对齐后端可见字段', () => {
    expect(stableStringify({ b: 1, a: { d: 2, c: [3, 1] } })).toBe(
      '{"a":{"c":[3,1],"d":2},"b":1}',
    )
    const design = exampleDesign(false, 3)
    expect(designFingerprint(design)).toBe(designFingerprint(JSON.parse(JSON.stringify(design))))
    const tall = design.products[0]
    const jar = design.products[1]
    const tallSlot = slotId(tall.id, 'sq')
    const fpTall = slotFingerprint(design.scene, tall, 'sq')
    const fpJar = slotFingerprint(design.scene, jar, 'sq')
    // 改高瓶的共享摆法：高瓶指纹变化，矮罐/盒装不变（按实际生效 pose，而非整个 frame.poses）
    const moved = JSON.parse(JSON.stringify(design)) as Design
    moved.scene.frames.sq.poses.tall.x = 0.7
    expect(slotFingerprint(moved.scene, tall, 'sq')).not.toBe(fpTall)
    expect(slotFingerprint(moved.scene, jar, 'sq')).toBe(fpJar)
    // 只改名称/货号/来源标记/原图，不影响这一张的可见指纹
    const renamed = replaceProduct(design, tall.id, { name: '改名', sku: 'NEW-SKU' }).design
    renamed.products[0].stamp = '新标记'
    renamed.products[0].original = hash64('other-original')
    expect(slotFingerprint(renamed.scene, renamed.products[0], 'sq')).toBe(fpTall)
    // 保护区、图片、外形属于可见字段
    const protectedDesign = changeProtect(design, tall.id, { x: 0.2, y: 0.2, w: 0.4, h: 0.2 }).design
    expect(slotFingerprint(protectedDesign.scene, protectedDesign.products[0], 'sq')).not.toBe(
      fpTall,
    )
    const regrouped = changeShape(design, tall.id, 'box').design
    expect(slotFingerprint(regrouped.scene, regrouped.products[0], 'sq')).not.toBe(fpTall)
    // 单张覆盖优先于共享 pose
    const override = { x: 0.33, y: 0.05, s: 0.7 }
    expect(effectivePose(moved.scene, tall, 'sq', override)).toEqual(override)
    expect(slotFingerprint(moved.scene, tall, 'sq', override)).toBe(
      slotFingerprint(design.scene, tall, 'sq', override),
    )
    expect(tallSlot).toBe(hex32(1) + '-sq')
  })

  it('试拍 6 张与展开后 40 张的画面槽位与包名', () => {
    const design = exampleDesign(false, 20)
    const views = activeSlots(design)
    expect(activeProducts(design)).toHaveLength(3)
    expect(views).toHaveLength(6)
    expect(views.map((v) => v.slot)).toEqual([
      slotId(views[0].product.id, 'sq'),
      slotId(views[0].product.id, 'pt'),
      slotId(views[2].product.id, 'sq'),
      slotId(views[2].product.id, 'pt'),
      slotId(views[4].product.id, 'sq'),
      slotId(views[4].product.id, 'pt'),
    ])
    for (const view of views)
      expect(parseSlot(view.slot)).toEqual({ productId: view.product.id, format: view.format })
    const full = { ...design, expanded: true }
    expect(activeSlots(full)).toHaveLength(40)
    expect(slotLabel(views[0].slot, design)).toBe('商品 1 · 方图 1:1')
    expect(packFileName('窗边石台 · 试用', packFixture(full, 'delta'))).toBe(
      '映造-窗边石台-试用-V4-补发.zip',
    )
  })
})

describe('摄影棚设计模型与影响范围', () => {
  it('单张、同类与共享布景的姿势范围，且同类摆法传给其余 17 款', () => {
    const design = exampleDesign(false, 20)
    const tall = design.products[0]
    const slot = slotId(tall.id, 'sq')
    const pose = { x: 0.62, y: 0.1, s: 0.7 }
    const single = applyPoseScope(design, slot, pose, 'slot')
    expect(single.changed).toEqual([slot])
    expect(single.kept).toHaveLength(5)
    expect(single.design.overrides[slot]).toEqual(pose)
    expect(single.design.scene).toEqual(design.scene)
    // 已经是相同姿势：不产生改动、不弄脏设计
    const same = applyPoseScope(single.design, slot, pose, 'slot')
    expect(same.design).toBe(single.design)
    expect(same.changed).toEqual([])
    // 同类商品：更新共享默认摆法，确认试样后的其余 17 款同类商品一并沿用
    const shapeResult = applyPoseScope(design, slot, pose, 'shape')
    expect(shapeResult.design.overrides).toEqual({})
    expect(shapeResult.design.scene.frames.sq.poses.tall).toEqual(pose)
    expect(shapeResult.changed).toEqual([slot])
    expect(shapeResult.kept).toHaveLength(5)
    const expanded = { ...shapeResult.design, expanded: true }
    const newTallSq = expanded.products.filter((p) => p.shape === 'tall').map((p) => slotId(p.id, 'sq'))
    expect(newTallSq.length).toBeGreaterThan(1)
    for (const key of newTallSq) {
      const view = activeSlots(expanded).find((v) => v.slot === key)!
      expect(effectivePose(expanded.scene, view.product, 'sq', view.override)).toEqual(pose)
    }
    // 其他外形不受影响
    expect(shapeResult.design.scene.frames.sq.poses.jar).toEqual(design.scene.frames.sq.poses.jar)
    expect(shapeResult.design.scene.frames.pt.poses.tall).toEqual(design.scene.frames.pt.poses.tall)
    // 共享布景：已有单张调整的槽位保留自己的姿势
    const withOverride = applyPoseScope(design, slot, { x: 0.4, y: 0, s: 0.5 }, 'slot').design
    const sceneResult = applyPoseScope(withOverride, slot, pose, 'scene')
    expect(sceneResult.design.scene.frames.sq.poses.tall).toEqual(pose)
    expect(sceneResult.design.overrides[slot]).toEqual({ x: 0.4, y: 0, s: 0.5 })
    expect(sceneResult.changed).toEqual([])
    expect(sceneResult.kept).toContain(slot)
    // 超出范围的值会被夹紧
    const clamped = applyPoseScope(design, slot, { x: 2, y: -3, s: 0.01 }, 'slot')
    expect(clamped.design.overrides[slot]).toEqual({ x: 1, y: -0.6, s: 0.15 })
  })

  it('共享布景改动按实际生效 pose 精确列出影响与保留', () => {
    const design = exampleDesign(true, 6)
    const light = { ...design.scene, light: 0.4 }
    const all = sceneImpact(design, light)
    expect(all.fields).toContain('光向')
    expect(all.changed).toHaveLength(12)
    expect(all.kept).toHaveLength(0)
    const sqOnly = {
      ...design.scene,
      frames: { ...design.scene.frames, sq: { ...design.scene.frames.sq, floor: 0.7 } },
    }
    const sqImpact = sceneImpact(design, sqOnly)
    expect(sqImpact.changed.map((v) => v.format)).toEqual(Array(6).fill('sq'))
    expect(sqImpact.kept.map((v) => v.format)).toEqual(Array(6).fill('pt'))
    // 只改竖版高瓶的共享 pose：只有竖版高瓶待审，矮罐/盒装与所有方图保持不变
    const poseOnly = {
      ...design.scene,
      frames: {
        ...design.scene.frames,
        pt: {
          ...design.scene.frames.pt,
          poses: { ...design.scene.frames.pt.poses, tall: { x: 0.55, y: 0, s: 0.7 } },
        },
      },
    }
    const poseImpact = sceneImpact(design, poseOnly)
    expect(poseImpact.changed.map((v) => v.product.shape)).toEqual(['tall', 'tall'])
    expect(poseImpact.changed.every((v) => v.format === 'pt')).toBe(true)
    expect(poseImpact.kept).toHaveLength(10)
    const overrideSlot = slotId(design.products[0].id, 'pt')
    const withOverride = { ...design, overrides: { [overrideSlot]: { x: 0.3, y: 0, s: 0.5 } } }
    const keptImpact = sceneImpact(withOverride, poseOnly)
    expect(keptImpact.kept.map((v) => v.slot)).toContain(overrideSlot)
    expect(keptImpact.changed.map((v) => v.slot)).not.toContain(overrideSlot)
    const applied = applySceneChange(design, sqOnly)
    expect(applied.fields).toEqual(['台面、留白与分组姿势'])
    expect(applied.design.scene.frames.sq.floor).toBe(0.7)
    expect(applied.changed).toHaveLength(6)
    expect(kitDiff(design.scene, light)).toEqual(['光向'])
  })

  it('保护区、分组、换品、增删与代表试样保持模型一致', () => {
    const design = exampleDesign(false, 3)
    const protect = changeProtect(design, design.products[0].id, { x: 0.1, y: 0.2, w: 0.5, h: 0.4 })
    expect(protect.changed).toHaveLength(2)
    expect(protect.design.products[0].protect).toEqual({ x: 0.1, y: 0.2, w: 0.5, h: 0.4 })
    expect(design.products[0].protect).toBeNull()
    const slot = slotId(design.products[0].id, 'sq')
    const withOverride = { ...design, overrides: { [slot]: { x: 0.3, y: 0, s: 0.5 } } }
    const regrouped = changeShape(withOverride, design.products[0].id, 'box')
    expect(regrouped.design.products[0].shape).toBe('box')
    expect(regrouped.design.overrides[slot]).toBeUndefined()
    expect(regrouped.changed).toHaveLength(2)
    const added = addProduct(design, product(50, 'jar'))
    expect(added.products).toHaveLength(4)
    expect(removeProduct(added, design.products[0].id).products).toHaveLength(3)
    const onlySamples = setSamples(design, [design.products[0].id])
    expect(onlySamples.samples).toEqual([design.products[0].id])
    expect(setSamples(design, []).samples).toEqual([design.products[0].id])
    expect(designProblems(design)).toEqual([])
    expect(designProblems(emptyDesign(design.scene))[0]).toContain('至少添加 1 款商品')
    const dup = {
      ...design,
      products: [design.products[0], { ...design.products[1], sku: design.products[0].sku.toLowerCase() }],
    }
    expect(designProblems(dup).join('；')).toContain('重复')
    expect(designProblems({ ...design, samples: [hex32(1234)] }).join('；')).toContain('代表试样')
    expect(designProblems({ ...design, scene: { ...design.scene, light: 9 } }).join('；')).toContain(
      '布景参数',
    )
    const emptyStroke = {
      ...design,
      scene: { ...design.scene, strokes: [{ tool: 'keep' as const, radius: 0.02, dots: [] }] },
    }
    expect(designProblems(emptyStroke).join('；')).toContain('前景画笔缺少笔画点')
  })
})

describe('分句指令解析与应用范围', () => {
  it('独立按分句解析原始需求：默认只改这张不扩大；整套场景才按方图/竖版分别生效', () => {
    const text =
      '用这张窗边石台照片，光从左上来。让右下角的松枝挡住一点瓶底，别挡标签。方图居中，竖版上方留标题。先试高瓶、矮罐和礼盒，已经通过的白底主图别动。'
    const parsed = parseLocalIntent(text)
    expect(parsed.plan.directives).toEqual([
      { kind: 'light', value: 'left' },
      { kind: 'align', value: 'center', formats: ['sq'], shapes: null },
      { kind: 'head', formats: ['pt'] },
    ])
    expect(parsed.suggestion).toEqual({
      light: 'left',
      align: 'center',
      head: true,
      format: null,
      shape: null,
    })
    expect(parsed.recognized.some((item) => item.field === 'format')).toBe(false)
    expect(parsed.recognized.some((item) => item.field === 'shape')).toBe(false)
    expect(parsed.manualNotes.join('；')).toContain('前景素材的位置、遮挡或画笔需要')
    expect(parsed.manualNotes.join('；')).toContain('标签保护区需要')
    expect(parsed.manualNotes.join('；')).toContain('已经通过的原始主图')
    // 说明去重精简：不再重复冗长的画幅/外形枚举
    expect(parsed.notes.join('；')).not.toContain('各自只按对应画幅生效')
    expect(parsed.notes.join('；')).not.toContain('三类外形')
    expect(parsed.notes.join('；')).toContain('保留项')
    expect(describeDirectives(parsed.plan).length).toBe(3)

    const design = exampleDesign(false, 20)
    const current = activeSlots(design)[0] // 山雾香氛(高瓶) · 方图
    // 1) 默认「只改这张」：即使指令写了“方图居中”，也只落当前这一格；
    //    竖版留白属于共享布景，不能悄悄扩大，标为需要整套场景
    const slotPreview = previewIntent(design, parsed.plan, 'slot', current)
    expect(slotPreview.blocked.labels.join('；')).toContain('竖版 3:4 上方留白')
    expect(slotPreview.design.overrides[current.slot].x).toBe(0.5)
    expect(Object.keys(slotPreview.design.overrides)).toEqual([current.slot])
    expect(slotPreview.design.scene).toEqual(design.scene)
    expect(slotPreview.changed.map((v) => v.slot)).toEqual([current.slot])
    expect(slotPreview.kept).toHaveLength(5)
    expect(slotPreview.impact).toMatchObject({
      currentChanged: 1,
      currentKept: 5,
      currentTotal: 6,
      futureChanged: 0,
      futureKept: 34,
      futureTotal: 34,
    })
    expect(slotPreview.changes.some((change) => change.field === '光向')).toBe(false)
    expect(slotPreview.notes.join('；')).toContain('已经是左侧来光')
    expect(slotPreview.hasChanges).toBe(true)

    // 2) 明确切换到整套场景后按原句分别生效：方图居中只改方图、竖版留白只改竖版
    const scenePreview = previewIntent(design, parsed.plan, 'scene', current)
    expect(scenePreview.blocked.labels).toEqual([])
    const sq = scenePreview.design.scene.frames.sq
    const pt = scenePreview.design.scene.frames.pt
    expect(sq.poses.tall.x).toBe(0.5)
    expect(sq.poses.jar.x).toBe(0.5)
    expect(sq.poses.box.x).toBe(0.5)
    expect(pt.poses.tall.x).toBe(design.scene.frames.pt.poses.tall.x)
    expect(sq.head).toBe(design.scene.frames.sq.head)
    expect(pt.head).toBe(0.24)
    expect(scenePreview.design.scene.light).toBe(design.scene.light)
    expect(scenePreview.changed).toHaveLength(6)
    expect(scenePreview.kept).toHaveLength(0)
    expect(scenePreview.impact).toMatchObject({
      currentChanged: 6,
      currentKept: 0,
      futureChanged: 34,
      futureKept: 0,
      futureTotal: 34,
    })
    // 单张已覆盖的画面在整套场景修改时也保留自己的摆法
    const override = { x: 0.3, y: 0, s: 0.6 }
    const withOverride = { ...design, overrides: { [current.slot]: override } }
    const keptPreview = previewIntent(withOverride, parsed.plan, 'scene', current)
    expect(keptPreview.kept.map((v) => v.slot)).toContain(current.slot)
    expect(keptPreview.design.overrides[current.slot]).toEqual(override)
  })

  it('已是同方向光、同位置或已有足够留白时不产生改动；共享要求默认不越权', () => {
    const design = exampleDesign(false, 20)
    const current = activeSlots(design)[0]
    const left = parseLocalIntent('光从左上来')
    const p1 = previewIntent(design, left.plan, 'slot', current)
    expect(p1.hasChanges).toBe(false)
    expect(p1.changed).toEqual([])
    expect(p1.changes).toEqual([])
    expect(p1.blocked.labels).toEqual([])
    expect(p1.notes.join('；')).toContain('已经是左侧来光')
    // 光向属于共享布景：只改这张时不越权，需明确切换整套场景
    const right = parseLocalIntent('光从右上来')
    const slotRight = previewIntent(design, right.plan, 'slot', current)
    expect(slotRight.hasChanges).toBe(false)
    expect(slotRight.blocked.labels.join('；')).toContain('光向改为右侧来光')
    expect(slotRight.impact).toMatchObject({ currentChanged: 0, currentKept: 6, futureChanged: 0, futureKept: 34 })
    const sceneRight = previewIntent(design, right.plan, 'scene', current)
    expect(sceneRight.blocked.labels).toEqual([])
    expect(sceneRight.hasChanges).toBe(true)
    expect(sceneRight.changes[0]).toMatchObject({ field: '光向', to: '右侧来光' })
    expect(sceneRight.changed).toHaveLength(6)
    expect(sceneRight.impact).toMatchObject({ currentChanged: 6, futureChanged: 34 })
    // 居中两次：第一次只覆盖当前格，第二次不再变化
    const center = parseLocalIntent('方图居中')
    const first = previewIntent(design, center.plan, 'slot', current)
    expect(first.hasChanges).toBe(true)
    expect(first.changed).toHaveLength(1)
    const second = previewIntent(first.design, center.plan, 'slot', first.design ? activeSlots(first.design)[0] : current)
    expect(second.hasChanges).toBe(false)
    expect(second.changed).toEqual([])
    expect(second.blocked.labels).toEqual([])
    expect(second.notes.join('；')).toContain('已水平居中')
    // 上方留白已足够（pt 默认 0.18 → 0.24；方图默认 0.16 >= 0.14）
    expect(first.design.overrides[current.slot].x).toBe(0.5)
    const headOnlySq = previewIntent(design, parseLocalIntent('方图上方留标题').plan, 'slot', current)
    expect(headOnlySq.hasChanges).toBe(false)
    expect(headOnlySq.blocked.labels).toEqual([])
    expect(headOnlySq.notes.join('；')).toContain('已有足够上方留白')
    // 但竖版留白不足时默认只改这张会提示需要整套场景
    const headPt = previewIntent(design, parseLocalIntent('竖版上方留标题').plan, 'slot', current)
    expect(headPt.hasChanges).toBe(false)
    expect(headPt.blocked.labels.join('；')).toContain('竖版 3:4 上方留白')
    const headPtScene = previewIntent(design, parseLocalIntent('竖版上方留标题').plan, 'scene', current)
    expect(headPtScene.blocked.labels).toEqual([])
    expect(headPtScene.design.scene.frames.pt.head).toBe(0.24)
    expect(headPtScene.design.scene.frames.sq.head).toBe(design.scene.frames.sq.head)
    expect(headPtScene.impact).toMatchObject({
      currentChanged: 3,
      currentKept: 3,
      futureChanged: 17,
      futureKept: 17,
    })
  })

  it('默认只改这张永不悄悄扩大；同类只改当前类；整套场景按限定生效并算清 6/34 张', () => {
    const design = exampleDesign(false, 20)
    const views = activeSlots(design)
    const current = views[0] // 高瓶 · 方图
    // 1) 默认只改这张：居中（不带限定）只落当前单张覆盖
    const plain = previewIntent(design, parseLocalIntent('居中').plan, 'slot', current)
    expect(plain.design.overrides[current.slot].x).toBe(0.5)
    expect(plain.design.scene).toEqual(design.scene)
    expect(plain.changed.map((v) => v.slot)).toEqual([current.slot])
    expect(plain.kept).toHaveLength(5)
    expect(plain.changes[0].field).toContain('只改这张')
    expect(plain.impact).toMatchObject({ currentChanged: 1, futureChanged: 0, futureKept: 34 })
    expect(plain.design.overrides[slotId(current.product.id, 'pt')]).toBeUndefined()
    // 2) 即使写了“方图居中”，默认只改这张仍只改当前格，不扩大到同画幅其他商品
    const sqCenterSlot = previewIntent(design, parseLocalIntent('方图居中').plan, 'slot', current)
    expect(sqCenterSlot.blocked.labels).toEqual([])
    expect(sqCenterSlot.changed.map((v) => v.slot)).toEqual([current.slot])
    expect(sqCenterSlot.kept).toHaveLength(5)
    expect(sqCenterSlot.design.scene.frames.sq.poses).toEqual(design.scene.frames.sq.poses)
    expect(sqCenterSlot.impact).toMatchObject({
      currentChanged: 1,
      currentKept: 5,
      futureChanged: 0,
      futureKept: 34,
    })
    // 当前是方图却要求“竖版居中”：默认只改这张不改别的画幅，提示需要整套场景
    const ptMismatch = previewIntent(design, parseLocalIntent('竖版居中').plan, 'slot', current)
    expect(ptMismatch.hasChanges).toBe(false)
    expect(ptMismatch.blocked.labels.join('；')).toContain('竖版 3:4')
    expect(ptMismatch.design).toEqual(design)
    // 3) 整套场景 + 明确画幅：方图居中只改方图（当前 3 + 将来 17），竖版保留
    const sqCenter = previewIntent(design, parseLocalIntent('方图居中').plan, 'scene', current)
    expect(sqCenter.design.scene.frames.sq.poses.tall.x).toBe(0.5)
    expect(sqCenter.design.scene.frames.sq.poses.jar.x).toBe(0.5)
    expect(sqCenter.design.scene.frames.pt.poses).toEqual(design.scene.frames.pt.poses)
    expect(sqCenter.design.scene.frames.pt.poses.tall.x).not.toBe(0.5)
    expect(sqCenter.impact).toMatchObject({
      currentChanged: 3,
      currentKept: 3,
      futureChanged: 17,
      futureKept: 17,
    })
    // 4) 整套场景 + 明确外形：高瓶居中只改高瓶两画幅（当前 2，将来高瓶 6 款 ×2 = 12），矮罐/盒装保留
    const tallCenter = previewIntent(design, parseLocalIntent('高瓶居中').plan, 'scene', current)
    expect(tallCenter.design.scene.frames.sq.poses.tall.x).toBe(0.5)
    expect(tallCenter.design.scene.frames.pt.poses.tall.x).toBe(0.5)
    expect(tallCenter.design.scene.frames.sq.poses.jar.x).toBe(design.scene.frames.sq.poses.jar.x)
    expect(tallCenter.design.scene.frames.pt.poses.box.x).toBe(design.scene.frames.pt.poses.box.x)
    expect(tallCenter.changed.map((v) => v.product.shape)).toEqual(['tall', 'tall'])
    expect(tallCenter.kept).toHaveLength(4)
    expect(tallCenter.impact).toMatchObject({
      currentChanged: 2,
      currentKept: 4,
      futureChanged: 12,
      futureKept: 22,
    })
    // 5) 同类范围：只改当前画幅的当前外形，不碰其它类，也不碰其它画幅
    const jarView = views.find((v) => v.product.shape === 'jar' && v.format === 'sq')!
    const byShape = previewIntent(design, parseLocalIntent('靠左').plan, 'shape', jarView)
    expect(byShape.blocked.labels).toEqual([])
    expect(byShape.design.scene.frames.sq.poses.jar.x).toBe(0.32)
    expect(byShape.design.scene.frames.pt.poses.jar.x).toBe(design.scene.frames.pt.poses.jar.x)
    expect(byShape.design.scene.frames.sq.poses.tall).toEqual(design.scene.frames.sq.poses.tall)
    expect(byShape.design.scene.frames.sq.poses.box).toEqual(design.scene.frames.sq.poses.box)
    expect(byShape.changed).toHaveLength(1)
    expect(byShape.kept).toHaveLength(5)
    // 将来另有 6 款矮罐的方图沿用同类靠左摆法
    expect(byShape.impact).toMatchObject({
      currentChanged: 1,
      currentKept: 5,
      futureChanged: 6,
      futureKept: 28,
    })
    // 同类范围遇到别类指令（当前矮罐却要高瓶居中）不能改其它类，提示需要整套场景
    const otherClass = previewIntent(design, parseLocalIntent('高瓶居中').plan, 'shape', jarView)
    expect(otherClass.hasChanges).toBe(false)
    expect(otherClass.blocked.labels.join('；')).toContain('高瓶')
    expect(otherClass.design).toEqual(design)
    // 同类范围遇到共享光向/留白同样需要整套场景
    const shapeLight = previewIntent(design, parseLocalIntent('光从右上来').plan, 'shape', jarView)
    expect(shapeLight.hasChanges).toBe(false)
    expect(shapeLight.blocked.labels.join('；')).toContain('光向')
    const shapeHead = previewIntent(design, parseLocalIntent('竖版上方留标题').plan, 'shape', jarView)
    expect(shapeHead.hasChanges).toBe(false)
    expect(shapeHead.blocked.labels.join('；')).toContain('上方留白')
    // 6) 整套场景不带限定：全部外形与画幅共享摆法（当前 6、将来 34 全部改变）
    const byScene = previewIntent(design, parseLocalIntent('靠右').plan, 'scene', current)
    expect(byScene.design.scene.frames.sq.poses.tall.x).toBe(0.68)
    expect(byScene.design.scene.frames.pt.poses.jar.x).toBe(0.68)
    expect(byScene.changed).toHaveLength(6)
    expect(byScene.impact).toMatchObject({ currentChanged: 6, futureChanged: 34 })
  })

  it('未识别、否定与冲突项说明原因；在线只补充本机未识别字段', () => {
    const nothing = parseLocalIntent('请帮我看看这张图')
    expect(nothing.suggestion).toEqual({
      light: null,
      align: null,
      head: false,
      format: null,
      shape: null,
    })
    expect(nothing.notes[0]).toContain('没有识别到明确要求')
    const keep = parseLocalIntent('保留原有光向，别改画幅，不要靠左')
    expect(keep.plan.directives).toEqual([])
    expect(keep.suggestion.format).toBeNull()
    expect(keep.notes.join('；')).toContain('保留')
    expect(keep.notes.join('；')).toContain('否定要求')
    const conflict = parseLocalIntent('光从左边来，光从右边来')
    expect(conflict.plan.directives.some((d) => d.kind === 'light')).toBe(false)
    expect(conflict.notes.join('；')).toContain('多个不同方向')
    const both = parseLocalIntent('右边来光，矮罐靠右，3:4 竖图')
    expect(both.suggestion).toEqual({
      light: 'right',
      align: 'right',
      head: false,
      format: 'pt',
      shape: 'jar',
    })
    expect(suggestionLines(both.suggestion).length).toBe(4)
    expect(mergeSuggestion(both.suggestion, null, both)).toEqual(both.suggestion)
    // 手动修改字段后按普通范围重建
    const manual = planFromSuggestion(
      { light: 'left', align: 'center', head: true, format: 'pt', shape: null },
      both.manualNotes,
      both.notes,
    )
    expect(manual.directives).toEqual([
      { kind: 'light', value: 'left' },
      { kind: 'align', value: 'center', formats: null, shapes: null },
      { kind: 'head', formats: null },
    ])
    expect(manual.formatFocus).toBe('pt')
    // 在线结果：本机明确的分画幅对齐保留，在线补充的光向/画幅生效
    const local = parseLocalIntent('方图居中')
    const online = buildOnlinePlan(local, {
      light: 'right',
      align: 'left',
      head: false,
      format: 'pt',
      shape: null,
    })
    expect(online.directives).toEqual([
      { kind: 'align', value: 'center', formats: ['sq'], shapes: null },
      { kind: 'light', value: 'right' },
    ])
    // 本机明确的画幅约束优先，在线不覆盖
    expect(online.formatFocus).toBe('sq')
  })
})

describe('未确定的在线请求本机记录', () => {
  it('只按摄影棚 uid 保存请求编号与摘要，不含文字/报价内容，可读取与清除', () => {
    const store = new Map<string, string>()
    const storage = {
      getItem: (key: string) => store.get(key) ?? null,
      setItem: (key: string, value: string) => void store.set(key, value),
      removeItem: (key: string) => void store.delete(key),
    }
    const uid = hex32(77)
    expect(readPendingIntent(uid, storage)).toBeNull()
    writePendingIntent(uid, { id: hex32(500), digest: hash64('quote-digest') }, storage)
    const raw = store.get('mira.loft.intent.v1.' + uid)!
    expect(Object.keys(JSON.parse(raw)).sort()).toEqual(['digest', 'id'])
    expect(raw).not.toContain('光从')
    expect(raw).not.toContain('¥')
    expect(readPendingIntent(uid, storage)).toEqual({
      id: hex32(500),
      digest: hash64('quote-digest'),
    })
    expect(readPendingIntent(hex32(78), storage)).toBeNull()
    clearPendingIntent(uid, storage)
    expect(readPendingIntent(uid, storage)).toBeNull()
    // 非法记录不会当成可查询请求
    store.set('mira.loft.intent.v1.' + uid, JSON.stringify({ id: 'bad', digest: 'x' }))
    expect(readPendingIntent(uid, storage)).toBeNull()
    store.set('mira.loft.intent.v1.' + uid, '{bad')
    expect(readPendingIntent(uid, storage)).toBeNull()
    // 非法编号不会写入
    store.delete('mira.loft.intent.v1.' + uid)
    writePendingIntent(uid, { id: 'bad', digest: hash64('d') }, storage)
    expect(store.has('mira.loft.intent.v1.' + uid)).toBe(false)
  })
})

describe('本地草稿、备份与场景库', () => {
  beforeEach(() => localStorage.clear())
  afterEach(() => localStorage.clear())

  it('草稿写入、找回、删除、备份与损坏回退', () => {
    const design = exampleDesign(false, 2)
    const record = {
      id: PRACTICE_UID,
      design,
      baseRevision: 2,
      updatedAt: '2026-12-29T10:00:00Z',
      savedAt: '2026-12-29T09:59:00Z',
      savedFingerprint: designFingerprint(design),
      dirty: false,
    }
    writeDraft(record)
    expect(readDraft(PRACTICE_UID)?.design.name).toBe('测试摄影棚')
    expect(listRecent()[0]).toMatchObject({ id: PRACTICE_UID, name: '测试摄影棚', practice: true })
    expect(listRecent()[0].dirty).toBe(false)
    const second = { ...record, id: hex32(5), design: { ...design, name: '第二份' } }
    writeDraft(second)
    expect(listRecent().map((row) => row.id)).toEqual([hex32(5), PRACTICE_UID])
    removeDraft(hex32(5))
    expect(listRecent().map((row) => row.id)).toEqual([PRACTICE_UID])
    // 备份保留原草稿，不进入最近草稿列表
    writeBackup({ ...record, dirty: true })
    expect(readBackup(PRACTICE_UID)?.design.name).toBe('测试摄影棚')
    expect(readBackup(PRACTICE_UID)?.dirty).toBe(true)
    expect(listRecent().map((row) => row.id)).toEqual([PRACTICE_UID])
    localStorage.setItem('mira.loft.draft.v1.' + PRACTICE_UID, '{bad json')
    expect(readDraft(PRACTICE_UID)).toBeNull()
    const empty = { ...record, id: hex32(8), design: emptyDesign(design.scene, '空摄影棚') }
    writeDraft(empty)
    expect(readDraft(hex32(8))?.design.products).toEqual([])
    clearDrafts()
    expect(listRecent()).toEqual([])
  })

  it('启动区分干净旧草稿与脏草稿冲突，不默默覆盖较新服务器版本', async () => {
    const draftDesign = { ...exampleDesign(false, 3), name: '本机修改过的名字' }
    const baseDesign = { ...draftDesign, name: '旧版本' }
    const serverDesign = { ...draftDesign, name: '服务器新版' }
    const server = stateFixture(serverDesign, 4)
    const writeLocal = (id: string, design: Design, baseRevision: number, savedFp: string, dirty: boolean) =>
      localStorage.setItem(
        'mira.loft.draft.v1.' + id,
        JSON.stringify({
          id,
          design,
          baseRevision,
          updatedAt: '2026-12-29T10:05:00Z',
          savedAt: server.updated,
          savedFingerprint: savedFp,
          dirty,
        }),
      )
    // 1) 干净旧草稿遇到服务器新版：必须打开新版
    writeLocal(hex32(12), baseDesign, 2, designFingerprint(baseDesign), false)
    const clean = await bootProject(hex32(12), { loadServer: async () => server })
    expect(clean.conflict).toBeNull()
    expect(clean.recoveredDraft).toBe(false)
    expect(clean.design.name).toBe('服务器新版')
    expect(clean.warning).toContain('已打开已保存的版本 V4')
    // 2) 脏草稿 baseRevision 落后：进入冲突锁定，不直接用草稿覆盖
    writeLocal(hex32(13), draftDesign, 2, designFingerprint(baseDesign), true)
    const conflicted = await bootProject(hex32(13), { loadServer: async () => server })
    expect(conflicted.design.name).toBe('服务器新版')
    expect(conflicted.recoveredDraft).toBe(false)
    expect(conflicted.conflict).not.toBeNull()
    expect(conflicted.conflict?.draft.name).toBe('本机修改过的名字')
    expect(conflicted.conflict?.draftBaseRevision).toBe(2)
    expect(conflicted.conflict?.server.revision).toBe(4)
    expect(conflicted.savedFingerprint).toBe(designFingerprint(serverDesign))
    // 3) 同一版本上的脏草稿：正常找回
    writeLocal(hex32(14), draftDesign, 4, designFingerprint(baseDesign), true)
    const recovered = await bootProject(hex32(14), { loadServer: async () => server })
    expect(recovered.conflict).toBeNull()
    expect(recovered.recoveredDraft).toBe(true)
    expect(recovered.design.name).toBe('本机修改过的名字')
    expect(recovered.savedFingerprint).toBe(designFingerprint(serverDesign))
    expect(recovered.savedSlots).toEqual(slotFingerprintMap(serverDesign))
    // 4) 干净且与服务端一致的草稿
    writeLocal(hex32(15), serverDesign, 4, designFingerprint(serverDesign), false)
    const same = await bootProject(hex32(15), { loadServer: async () => server })
    expect(same.recoveredDraft).toBe(false)
    expect(same.conflict).toBeNull()
    expect(same.design).toEqual(serverDesign)
  })

  it('首次打开练习、404、离线草稿与坏草稿的恢复路径', async () => {
    const library = {
      background: hash64('bg'),
      overlay: hash64('overlay'),
      scene: makeScene(hash64('bg'), hash64('overlay')),
      products: Array.from({ length: 20 }, (_, i) => product(i + 1)),
    }
    const missing = async (): Promise<LoftState> => {
      throw new StudioError('LOFT_NOT_FOUND', '没有找到该摄影棚项目', 404)
    }
    expect(isNotFound(new StudioError('LOFT_NOT_FOUND', '没有找到', 404))).toBe(true)
    expect(isNotFound(new Error('其他'))).toBe(false)
    const fresh = await bootProject(PRACTICE_UID, {
      practice: true,
      loadServer: missing,
      loadPracticeFn: async () => library,
    })
    expect(fresh.design.products).toHaveLength(20)
    expect(fresh.state).toBeNull()
    expect(fresh.recoveredDraft).toBe(false)
    expect(fresh.conflict).toBeNull()
    await expect(
      bootProject(PRACTICE_UID, { practice: false, loadServer: missing }),
    ).rejects.toThrow('没有找到这个摄影棚草稿')
    // 离线 + 本机草稿：先打开草稿并提示，不会自动写服务器
    localStorage.setItem(
      'mira.loft.draft.v1.' + hex32(21),
      JSON.stringify({
        id: hex32(21),
        design: exampleDesign(),
        baseRevision: 3,
        updatedAt: '2026-12-29T10:05:00Z',
        savedAt: '',
        savedFingerprint: designFingerprint(exampleDesign()),
        dirty: false,
      }),
    )
    const offline = await bootProject(hex32(21), {
      loadServer: async () => {
        throw new StudioError('OFFLINE', '本机服务暂时无法连接')
      },
    })
    expect(offline.warning).toContain('无法连接')
    expect(offline.recoveredDraft).toBe(false)
    expect(offline.conflict).toBeNull()
    expect(offline.design.name).toBe('测试摄影棚')
  })
})

describe('外形识别、练习素材与商品导入', () => {
  it('按 alpha>64 的可见内容高宽比识别三类外形', () => {
    expect(shapeFromRatio(2.83)).toBe('tall')
    expect(shapeFromRatio(2.1)).toBe('tall')
    expect(shapeFromRatio(0.61)).toBe('jar')
    expect(shapeFromRatio(0.72)).toBe('jar')
    expect(shapeFromRatio(0.97)).toBe('box')
    expect(shapeFromRatio(1.011)).toBe('box')
    expect(() => shapeFromRatio(0)).toThrow('无法识别商品外形')
    const image = (w: number, h: number, rect: [number, number, number, number], transparentBg: boolean) => {
      const data = new Uint8ClampedArray(w * h * 4)
      for (let y = 0; y < h; y++) {
        for (let x = 0; x < w; x++) {
          const idx = (y * w + x) * 4
          data[idx] = 120
          data[idx + 1] = 90
          data[idx + 2] = 60
          const inside = x >= rect[0] && x < rect[0] + rect[2] && y >= rect[1] && y < rect[1] + rect[3]
          data[idx + 3] = inside ? 255 : transparentBg ? 0 : 255
        }
      }
      return { data, width: w, height: h }
    }
    const jar = analyzeAlpha(image(200, 200, [40, 20, 120, 84], true))
    expect(jar.ratio).toBeCloseTo(0.7, 2)
    expect(jar.transparent).toBe(true)
    expect(shapeFromRatio(jar.ratio)).toBe('jar')
    const box = analyzeAlpha(image(200, 200, [30, 20, 140, 140], true))
    expect(box.ratio).toBeCloseTo(1, 2)
    expect(shapeFromRatio(box.ratio)).toBe('box')
    const opaque = analyzeAlpha(image(200, 250, [0, 0, 200, 250], false))
    expect(opaque.transparent).toBe(false)
    expect(opaque.ratio).toBeCloseTo(1.25, 2)
    expect(() => analyzeAlpha(image(100, 100, [0, 0, 0, 0], true))).toThrow('图片中没有可见内容')
    expect(() => analyzeAlpha({ data: [], width: 0, height: 0 })).toThrow('无法读取图片内容')
  })

  it('练习库：新 20 个名称、默认保护区、缺图明确报错且无假成功替身', async () => {
    const keys = new Map<string, string>()
    const stageFn = async (file: File) => {
      if (!keys.has(file.name)) keys.set(file.name, hash64(file.name + keys.size))
      return { key: keys.get(file.name)! }
    }
    const fetchFn = async (url: string) => {
      if (url.includes('/samples/')) {
        const index = Number(url.match(/(\d{2})\.png$/)?.[1] || 1)
        return new Response('sample-' + index, { status: 200, headers: { 'Content-Type': 'image/png' } })
      }
      return new Response('asset', { status: 200, headers: { 'Content-Type': 'image/png' } })
    }
    const scene = await loadPracticeScene({ stageFn, fetchFn })
    expect(scene.background).toMatch(/^[a-f0-9]{64}$/)
    expect(scene.overlay).toMatch(/^[a-f0-9]{64}$/)
    const progress: string[] = []
    const library = await loadPractice({
      stageFn,
      fetchFn,
      onProgress: (done, total, label) => progress.push(done + '/' + total + ' ' + label),
    })
    expect(library.products).toHaveLength(20)
    expect(new Set(library.products.map((p) => p.id)).size).toBe(20)
    expect(new Set(library.products.map((p) => p.sku)).size).toBe(20)
    expect(new Set(library.products.map((p) => p.name)).size).toBe(20)
    expect(new Set(library.products.map((p) => p.image)).size).toBe(20)
    expect(library.products.map((p) => p.shape)).toEqual(
      Array.from({ length: 20 }, (_, i) => (['tall', 'jar', 'box'] as const)[i % 3]),
    )
    expect(library.products.map((p) => p.name)).toEqual(SAMPLE_NAMES)
    expect(SAMPLE_NAMES[0]).toBe('山雾香氛')
    expect(SAMPLE_NAMES[1]).toBe('栖木面霜')
    expect(SAMPLE_NAMES[2]).toBe('冬杉礼盒')
    expect(SAMPLE_NAMES[19]).toBe('玫瑰面霜')
    expect(sampleName(20)).toBe('玫瑰面霜')
    expect(practiceSku(7)).toBe('LFT-07')
    expect(shapeForSample(20)).toBe('jar')
    expect(practiceProductId(1)).toMatch(/^[a-f0-9]{32}$/)
    expect(practiceProductId(1)).not.toBe(practiceProductId(2))
    // 默认保护区（相对整张原图）
    expect(library.products[0].protect).toEqual({ x: 0.29, y: 0.43, w: 0.4, h: 0.21 })
    expect(library.products[1].protect).toEqual({ x: 0.32, y: 0.55, w: 0.36, h: 0.25 })
    expect(library.products[2].protect).toEqual({ x: 0.4, y: 0.41, w: 0.23, h: 0.14 })
    expect(library.products[3].protect).toEqual({ x: 0.33, y: 0.43, w: 0.34, h: 0.15 })
    expect(library.products[4].protect).toEqual({ x: 0.3, y: 0.51, w: 0.4, h: 0.25 })
    expect(library.products[5].protect).toEqual({ x: 0.26, y: 0.37, w: 0.48, h: 0.2 })
    expect(progress.some((line) => line.includes('20 / 20'))).toBe(true)
    const design = practiceDesign(library)
    expect(design.samples).toEqual([practiceProductId(1), practiceProductId(2), practiceProductId(3)])
    expect(design.expanded).toBe(false)
    expect(activeSlots(design)).toHaveLength(6)
    expect(activeSlots({ ...design, expanded: true })).toHaveLength(40)
    expect(designProblems(design)).toEqual([])
    expect(designSchema.safeParse(design).success).toBe(true)
    // 缺图直接明确报错，不再自动着色盖章造假
    await expect(
      loadPractice({
        stageFn: async (file) => ({ key: hash64(file.name) }),
        fetchFn: async (url: string) =>
          url.includes('/samples/20.png')
            ? new Response('', { status: 404 })
            : new Response('img', { status: 200, headers: { 'Content-Type': 'image/png' } }),
      }),
    ).rejects.toThrow('素材缺失：/loft/samples/20.png')
  })

  it('商品来源：透明原图直接用、有底色照片本机试抠、缺源明确标缺', async () => {
    const sourceHash = hash64('real-photo')
    const cutHash = hash64('cutout')
    const makeDeps = (options: {
      transparent?: boolean
      ratio?: number
      cutFails?: boolean
      blobFails?: boolean
      onCut?: () => void
    }): IntakeDeps => ({
      optionsFn: async () => [
        {
          unit: hex32(10),
          sku: 'SKU-JAR',
          name: '仅建档矮罐',
          stamp: hash64('stamp'),
          photos: [sourceHash],
          shots: 0,
        },
      ],
      getBlobFn: async (url) => {
        if (options.blobFails) throw new Error('404')
        if (url.endsWith(sourceHash))
          return new Blob(['orig'], { type: 'image/png' })
        if (url.endsWith(cutHash))
          return new Blob(['cut'], { type: 'image/png' })
        throw new Error('unexpected ' + url)
      },
      measureFn: async (blob) => {
        const text = await blob.text()
        if (text === 'orig') return measure(options.ratio ?? 0.7, options.transparent ?? true)
        return measure(0.7, true)
      },
      cutFn: async () => {
        options.onCut?.()
        if (options.cutFails) throw new Error('EMPTY_CUT')
        return { image: cutHash, method: 'auto' }
      },
      newIdFn: () => hex32(500),
    })
    // 透明原图：直接使用原图摘要
    const transparent = await resolveIntake(
      { kind: 'library', items: [{ unit: hex32(10), sku: 'SKU-JAR', name: '仅建档矮罐' }] },
      makeDeps({ transparent: true, ratio: 0.7 }),
    )
    expect(transparent.products).toHaveLength(1)
    expect(transparent.products[0]).toMatchObject({
      image: sourceHash,
      original: sourceHash,
      shape: 'jar',
      unit: hex32(10),
      name: '仅建档矮罐',
      protect: null,
    })
    expect(transparent.products[0].stamp).toContain('商品库')
    // 有底色照片：调用本机试抠并保留原图
    let cutCalls = 0
    const cut = await resolveIntake(
      { kind: 'library', items: [{ unit: hex32(10), sku: 'SKU-JAR', name: '仅建档矮罐' }] },
      makeDeps({ transparent: false, ratio: 2.8, onCut: () => cutCalls++ }),
    )
    expect(cutCalls).toBe(1)
    expect(cut.products[0].image).toBe(cutHash)
    expect(cut.products[0].original).toBe(sourceHash)
    expect(cut.products[0].shape).toBe('jar')
    expect(cut.products[0].stamp).toContain('本机抠图')
    // 试抠失败：保留原图并明确提示，不静默
    const cutFail = await resolveIntake(
      { kind: 'library', items: [{ unit: hex32(10), sku: 'SKU-JAR', name: '仅建档矮罐' }] },
      makeDeps({ transparent: false, ratio: 0.5, cutFails: true }),
    )
    expect(cutFail.products[0].image).toBe(sourceHash)
    expect(cutFail.products[0].shape).toBe('jar')
    expect(cutFail.warnings[0]).toContain('本机试抠未成功')
    expect(cutFail.warnings[0]).toContain('已保留原图')
    // 源不可读：明确失败，不静默生成假数据
    const unreadable = await resolveIntake(
      { kind: 'library', items: [{ unit: hex32(10), sku: 'SKU-JAR', name: '仅建档矮罐' }] },
      makeDeps({ blobFails: true }),
    ).catch((error: unknown) => error as Error)
    expect(unreadable).toBeInstanceOf(Error)
    expect((unreadable as Error).message).toContain('未能导入所选商品')
    expect((unreadable as Error).message).toContain('素材不可读')
  })

  it('商品库按原记录或唯一 SKU 精确匹配，同名不猜；缺正面照与重复货号明确标出', async () => {
    const options = [
      {
        unit: hex32(1),
        sku: 'A-01',
        name: '同名商品',
        stamp: hash64('1'),
        photos: [hash64('p1')],
        shots: 0,
      },
      {
        unit: hex32(2),
        sku: 'DUP',
        name: '同名商品',
        stamp: hash64('2'),
        photos: [hash64('p2')],
        shots: 0,
      },
      {
        unit: hex32(3),
        sku: 'DUP',
        name: '同名商品',
        stamp: hash64('3'),
        photos: [hash64('p3')],
        shots: 0,
      },
      {
        unit: hex32(4),
        sku: 'NO-PHOTO',
        name: '只有档案没有照片',
        stamp: hash64('4'),
        photos: [],
        shots: 0,
      },
      {
        unit: hex32(5),
        sku: 'HAS-SHOT',
        name: '有通过稿无原图',
        stamp: hash64('5'),
        photos: [],
        shots: 2,
      },
    ]
    const measured: string[] = []
    const deps: IntakeDeps = {
      optionsFn: async () => options,
      getBlobFn: async (url) => {
        measured.push(url)
        return new Blob(['img'], { type: 'image/png' })
      },
      measureFn: async () => measure(2.8, true),
      sourceFn: async () => ({ image: hash64('shot-source'), method: 'approved' }),
      cutFn: async () => ({ image: hash64('cut'), method: 'auto' }),
      newIdFn: (() => {
        let n = 0
        return () => hex32(300 + ++n)
      })(),
      stageFn: async (file) => ({ key: hash64(file.name) }),
    }
    const result = await resolveIntake(
      {
        kind: 'series',
        items: [
          { unit: hex32(1), sku: 'X', name: '同名商品' },
          { unit: hex32(1), sku: 'X', name: '重复记录' },
          { sku: 'DUP', name: '歧义货号' },
          { unit: hex32(4), sku: 'NO-PHOTO', name: '只有档案没有照片' },
          { unit: hex32(5), sku: 'HAS-SHOT', name: '有通过稿无原图' },
          { sku: 'UNKNOWN', name: '同名但找不到记录' },
        ],
      },
      deps,
    )
    // 按 unit 精确匹配第一条；重复货号跳过；有通过稿的用 events.source 取真实源
    expect(result.products.map((p) => p.sku)).toEqual(['A-01', 'HAS-SHOT'])
    expect(result.products[0].unit).toBe(hex32(1))
    expect(result.products[1].image).toBe(hash64('shot-source'))
    expect(result.products[1].shape).toBe('tall')
    expect(result.skipped).toHaveLength(1)
    expect(result.failed.map((item) => item.name)).toEqual([
      '歧义货号',
      '只有档案没有照片',
      '同名但找不到记录',
    ])
    expect(result.failed[0].reason).toContain('对应多款商品记录')
    expect(result.failed[1].reason).toContain('缺少可用的正面照片')
    expect(result.failed[2].reason).toContain('找不到该商品记录')
    // 不从同名猜测
    expect(result.products.every((p) => p.sku !== 'DUP')).toBe(true)
    // 超过 20 款在导入前直接拒绝，不无声截断
    const tooMany = Array.from({ length: 21 }, (_, i) => ({
      unit: hex32(100 + i),
      sku: 'S-' + i,
      name: '商品' + i,
    }))
    await expect(resolveIntake({ kind: 'series', items: tooMany }, deps)).rejects.toThrow(
      '实景摄影棚最多 20 款',
    )
    // 本地文件导入：stage 原图 + 测量 + 试抠
    const prepared = await prepareFileImage(new File(['jpg'], 'photo.jpg', { type: 'image/jpeg' }), {
      stageFn: async () => ({ key: hash64('local-original') }),
      getBlobFn: async () => new Blob(['img'], { type: 'image/png' }),
      measureFn: async (blob) => (blob.type === 'image/jpeg' ? measure(1, false) : measure(0.7, true)),
      cutFn: async () => ({ image: hash64('local-cut'), method: 'auto' }),
    })
    expect(prepared).toMatchObject({
      original: hash64('local-original'),
      image: hash64('local-cut'),
      shape: 'jar',
      cut: true,
      method: 'auto',
    })
    // 本机试抠按钮：返回图片、方法与识别外形
    const recut = await cutSourceImage(hash64('local-original'), {
      getBlobFn: async () => new Blob(['img'], { type: 'image/png' }),
      measureFn: async () => measure(2.8, true),
      cutFn: async () => ({ image: hash64('recut'), method: 'manual' }),
    })
    expect(recut).toEqual({ image: hash64('recut'), method: 'manual', shape: 'tall' })
    // 单张选中导入复用 resolveLibraryOptions
    const one = await resolveLibraryOptions([options[0]], deps)
    expect(one.products).toHaveLength(1)
    expect(one.products[0].unit).toBe(hex32(1))
    expect(catalogImageUrl({ selection_id: hex32(1), candidate_id: hex32(2), revision: 3, sha256: hash64('shot') })).toBe(
      '/api/v1/studio-batch/catalog/images/' + hex32(1) + '/3/' + hex32(2) + '/' + hash64('shot') + '/file',
    )
  })

  it('商品中心/系列选中直接源仍可导入，货号重复会跳过，无源明确失败', async () => {
    const source = hash64('series-source')
    const deps: IntakeDeps = {
      optionsFn: async () => [],
      getBlobFn: async (url) => {
        if (url.includes('/sources/')) return new Blob(['img'], { type: 'image/png' })
        if (url.includes('/catalog/images/')) return new Blob(['ref'], { type: 'image/png' })
        throw new Error('bad ' + url)
      },
      measureFn: async () => measure(2.8, true),
      cutFn: async () => ({ image: hash64('cut'), method: 'auto' }),
      stageFn: async (file) => ({ key: hash64(file.name) }),
      newIdFn: (() => {
        let n = 0
        return () => hex32(700 + ++n)
      })(),
    }
    const result = await resolveIntake(
      {
        kind: 'series',
        items: [
          { sku: 'S-1', name: '系列一', source_photo: source },
          { sku: 's-1', name: '重复货号', source_photo: source },
          { sku: 'S-2', name: '目录选中', ref: { selection_id: hex32(1), candidate_id: hex32(2), revision: 1, sha256: hash64('s') } },
          { sku: 'S-3', name: '无来源' },
        ],
      },
      deps,
    )
    expect(result.products.map((p) => p.sku)).toEqual(['S-1', 'S-2'])
    expect(result.products[0].image).toBe(source)
    expect(result.products[0].original).toBe(source)
    expect(result.products[0].shape).toBe('tall')
    expect(result.products[1].image).toBe(hash64('S-2.png'))
    expect(result.skipped).toHaveLength(1)
    expect(result.failed[0].name).toBe('无来源')
    expect(result.failed[0].reason).toContain('找不到该商品记录')
    const design = intakeDesign(result.products, exampleDesign().scene, '商品中心 · 摄影棚')
    expect(design.samples).toHaveLength(2)
    expect(design.expanded).toBe(false)
    await expect(prepareSourceImage(hash64('x'), new Blob([]), deps)).rejects.toThrow('图片为空')
  })
})

describe('接口层对接 A 与 D 的契约', () => {
  const originalFetch = globalThis.fetch
  afterEach(() => {
    globalThis.fetch = originalFetch
    vi.restoreAllMocks()
  })

  it('项目列表兼容数组与 items 包装，保存/审稿/打包/下载参数正确', async () => {
    const design = exampleDesign(false, 2)
    const state = stateFixture(design, 1)
    const pack = packFixture(design, 'full')
    const calls: { url: string; method: string; body: unknown }[] = []
    let listBody: unknown = [
      { id: hex32(9), revision: 2, updated: '2026-12-29T10:00:00Z', name: '窗边石台' },
    ]
    globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input)
      const method = init?.method || 'GET'
      const body = typeof init?.body === 'string' ? JSON.parse(init.body) : init?.body
      calls.push({ url, method, body })
      if (url.endsWith('/projects') && method === 'GET') return jsonResponse(listBody)
      if (url.includes('/packs/') && method === 'GET') return new Response('zip-bytes', { status: 200 })
      if (url.endsWith('/projects/' + hex32(99)) && method === 'PUT') return jsonResponse(state)
      if (url.endsWith('/review')) return jsonResponse({ ...state, revision: 2 })
      if (url.endsWith('/packs') && method === 'POST') return jsonResponse({ ...state, last: pack })
      if (url.endsWith('/packs') && method === 'GET') return jsonResponse([pack])
      if (url.endsWith('/sets') && method === 'GET') return jsonResponse({ items: [] })
      if (url.includes('/sets/')) {
        const kit: LoftKit = {
          id: hex32(30),
          revision: 1,
          updated: '2026-12-29T10:00:00Z',
          name: '窗边石台',
          scene: design.scene,
        }
        return jsonResponse(kit)
      }
      if (url.endsWith('/intent/quote')) {
        return jsonResponse({
          available: true,
          estimate: 0.01,
          model: 'test-model',
          digest: hash64('intent'),
          local: { light: 'left', align: 'center', head: true, format: 'pt', shape: 'tall' },
          reason: '',
        })
      }
      if (url.endsWith('/intent') && method === 'POST') {
        return jsonResponse({
          id: hex32(41),
          status: 'queued',
          digest: hash64('intent'),
          text: '光从左边来',
          model: 'test-model',
          suggestion: null,
          error: '',
          cost: null,
        })
      }
      if (url.includes('/intent/')) {
        return jsonResponse({
          id: hex32(41),
          status: 'succeeded',
          digest: hash64('intent'),
          text: '光从左边来',
          model: 'test-model',
          suggestion: { light: 'left', align: null, head: false, format: null, shape: null },
          error: '',
          cost: 0.009,
        })
      }
      return jsonResponse({ error: { code: 'NOT_FOUND', message: '不存在' } }, 404)
    }) as typeof fetch

    const list = await loftApi.projects()
    expect(list).toHaveLength(1)
    expect(list[0].name).toBe('窗边石台')
    listBody = { items: list }
    expect(await loftApi.projects()).toHaveLength(1)

    const saved = await loftApi.save(hex32(99), 0, design)
    expect(saved.revision).toBe(1)
    expect(calls.at(-1)?.method).toBe('PUT')
    expect(calls.at(-1)?.body).toEqual({ revision: 0, design })
    const reviewed = await loftApi.review(
      hex32(99),
      1,
      { [activeSlots(design)[0].slot]: hash64('proof') },
      [activeSlots(design)[1].slot],
    )
    expect(reviewed.revision).toBe(2)
    expect(calls.at(-1)?.body).toEqual({
      revision: 1,
      confirmed: true,
      proofs: { [activeSlots(design)[0].slot]: hash64('proof') },
      revoke: [activeSlots(design)[1].slot],
    })
    const packed = await loftApi.pack(hex32(99), 2, 'full', hex32(55))
    expect(packed.last?.version).toBe(4)
    expect(calls.at(-1)?.body).toEqual({
      revision: 2,
      mode: 'full',
      request_id: hex32(55),
      confirmed: true,
    })
    expect(await loftApi.packs(hex32(99))).toHaveLength(1)
    const blob = await loftApi.zip(hex32(99), pack.id)
    expect(await blob.text()).toBe('zip-bytes')
    expect(await loftApi.sets()).toEqual([])
    const kit = await loftApi.set(hex32(30), 0, '窗边石台', design.scene)
    expect(kit.revision).toBe(1)
    expect(calls.at(-1)?.body).toEqual({ revision: 0, name: '窗边石台', scene: design.scene })
    expect(await loftApi.setVersion(hex32(30), 1)).toMatchObject({ revision: 1 })

    const quote = await loftApi.intentQuote('光从左边来，竖版上方留白')
    expect(quote.local).toEqual({
      light: 'left',
      align: 'center',
      head: true,
      format: 'pt',
      shape: 'tall',
    })
    const order = await loftApi.intentSubmit('光从左边来', quote, hex32(41))
    expect(order.status).toBe('queued')
    expect(calls.at(-1)?.body).toMatchObject({
      text: '光从左边来',
      model: 'test-model',
      estimate: 0.01,
      digest: quote.digest,
      request_id: hex32(41),
      confirmed: true,
    })
    const result = await loftApi.intentResult(hex32(41))
    expect(result.status).toBe('succeeded')
    expect(result.suggestion?.light).toBe('left')
  })

  it('报价缺少可选说明时仍可解析，非法摘要或设计会被拒绝', async () => {
    expect(
      intentQuoteSchema.parse({
        available: false,
        estimate: 0,
        model: '',
        digest: hash64('d'),
        local: { light: null, align: null, head: false, format: null, shape: null },
      }).reason,
    ).toBe('')
    expect(
      intentQuoteSchema.safeParse({
        available: false,
        estimate: 0,
        model: '',
        digest: 'bad',
        local: {},
      }).success,
    ).toBe(false)
    const design = exampleDesign()
    expect(stateSchema.safeParse(stateFixture(design)).success).toBe(true)
    expect(stateSchema.safeParse({ ...stateFixture(design), approved: { x: 'bad' } }).success).toBe(false)
    expect(designSchema.safeParse({ ...design, products: [] }).success).toBe(false)
    expect(designSchema.safeParse({ ...design, samples: [] }).success).toBe(false)
  })
})

describe('清洁 JPEG 成片导出', () => {
  const originalUrl = URL.createObjectURL
  afterEach(() => {
    URL.createObjectURL = originalUrl
    vi.restoreAllMocks()
  })

  it('按最终尺寸导出 JPEG 并回传源摘要、问题与位置', async () => {
    const { paint } = await import('./render')
    const design = exampleDesign(false, 2)
    const view = activeSlots(design)[0]
    const created: { width: number; height: number; type?: string; quality?: number }[] = []
    const files: File[] = []
    const fakeCanvas = (width: number, height: number) => {
      const meta = { width, height } as { width: number; height: number; type?: string; quality?: number }
      created.push(meta)
      const ctx = { canvas: { width, height } } as unknown as CanvasRenderingContext2D
      return {
        width,
        height,
        getContext: () => ctx,
        toBlob: (callback: (blob: Blob | null) => void, type?: string, quality?: number) => {
          meta.type = type
          meta.quality = quality
          callback(new Blob([new Uint8Array([255, 216, 255])], { type: 'image/jpeg' }))
        },
      }
    }
    const proof = await renderProof(
      {
        slot: view.slot,
        scene: design.scene,
        product: view.product,
        format: view.format,
        art: {},
      },
      {
        createCanvas: fakeCanvas,
        stageFn: async (file) => {
          files.push(file)
          return { key: hash64(file.name) }
        },
        objectUrl: () => 'blob:proof',
      },
    )
    expect(created[0]).toMatchObject({ width: 1080, height: 1080, type: 'image/jpeg', quality: 0.92 })
    expect(files[0].name).toBe(view.slot + '.jpg')
    expect(files[0].type).toBe('image/jpeg')
    expect(proof.hash).toBe(hash64(view.slot + '.jpg'))
    expect(proof.box).toEqual({ x: 0.2, y: 0.3, w: 0.4, h: 0.5 })
    expect(proof.issues).toEqual(['松枝挡住了标签保护区'])
    expect(proof.url).toBe('blob:proof')
    expect(proof.fingerprint).toBe(
      slotFingerprint(design.scene, view.product, view.format, view.override),
    )
    expect(paint).toHaveBeenCalledTimes(1)
    const calls = vi.mocked(paint).mock.calls[0]
    expect(calls[1]).toBe(design.scene)
    expect(calls[2]).toBe(view.product)
    expect(calls[3]).toBe(view.format)
    expect(calls[5]).toBeUndefined()
    await renderProof(
      {
        slot: slotId(view.product.id, 'pt'),
        scene: design.scene,
        product: view.product,
        format: 'pt',
        art: {},
      },
      {
        createCanvas: fakeCanvas,
        stageFn: async () => ({ key: hash64('pt') }),
        objectUrl: () => 'blob:pt',
      },
    )
    expect(created.at(-1)).toMatchObject({ width: 1080, height: 1440 })
    expect(FORMAT_SIZE.pt).toEqual({ width: 1080, height: 1440 })
    const revoke = vi.fn()
    URL.revokeObjectURL = revoke
    revokeProof(proof)
    expect(revoke).toHaveBeenCalledWith('blob:proof')
    await expect(
      renderProof(
        {
          slot: view.slot,
          scene: design.scene,
          product: view.product,
          format: view.format,
          art: {},
        },
        {
          createCanvas: () => ({
            width: 1080,
            height: 1080,
            getContext: () => ({}) as CanvasRenderingContext2D,
            toBlob: (callback) => callback(null),
          }),
          stageFn: async () => ({ key: hash64('x') }),
          objectUrl: () => 'blob:x',
        },
      ),
    ).rejects.toThrow('成片绘制失败')
  })
})

// keep IntentPlan import used by tests
export type _Plan = IntentPlan

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { download, StudioError } from '../api'
import { nextId, stage } from '../desk'
import type { Art } from '../event/api'
import { DEFAULT_OVERLAY_BOX, type Pose, type Product, type Scene } from './model'
import type { Option } from '../event/api'
import { clearArtCache, loadArt } from './art'
import {
  activeSlots,
  allSlots,
  designSchema,
  kitDiff,
  loftApi,
  packFileName,
  type Design,
  type Format,
  type IntentQuote,
  type IntentResult,
  type LoftKit,
  type LoftPack,
  type LoftState,
  type SlotView,
} from './api'
import { commit, redo as redoHistory, startHistory, undo as undoHistory, type History } from './history'
import { removeDraft, writeDraft, type DraftRecord } from './drafts'
import type { LoftBoot } from './boot'
import {
  addProduct,
  applyPoseScope,
  changeProtect,
  changeShape,
  cloneDesign,
  confirmSamples,
  designFingerprint,
  designProblems,
  removeProduct,
  replaceProduct,
  sceneImpact,
  setSamples,
  slotFingerprint,
  previewIntent,
  productShadeOf,
  sampleSummary,
  SHAPE_LABEL,
  type Scope,
} from './state'
import { renderProof, revokeProof, type Proof } from './proofs'
import { loadApprovedProof } from './approvedProof'
import {
  cutSourceImage,
  prepareFileImage,
  resolveLibraryOptions,
} from './intake'
import type { IntentPlan } from './intent'

export type ProofEntry = {
  fingerprint: string
  status: 'rendering' | 'ready' | 'failed'
  proof?: Proof
  error?: string
}

export type SlotStatus = {
  view: SlotView
  fingerprint: string
  proof?: Proof
  proofStatus: 'pending' | 'rendering' | 'ready' | 'failed'
  proofError: string
  edited: boolean
  approved: boolean
  staleApproval: boolean
  approvedHash?: string
  changed: boolean
}

export type PendingScene = {
  next: Scene
  title: string
  fields: string[]
  changed: SlotView[]
  kept: SlotView[]
  summary: string
  library?: { id: string; revision: number; name?: string }
}

export type PendingPose = {
  slot: string
  pose: Pose
  scope: Scope
  design: Design
  changed: string[]
  kept: string[]
  summary: string
}

export type Boot = LoftBoot

const errorText = (error: unknown) =>
  error instanceof Error && error.message ? error.message : '操作失败，请重试'

const isConflict = (error: unknown) =>
  error instanceof StudioError &&
  error.status === 409 &&
  /其他窗口|编号已存在|重新打开原项目/.test(error.message)

function slotFingerprintMapOf(design: Design) {
  const map: Record<string, string> = {}
  for (const view of activeSlots(design)) {
    map[view.slot] = slotFingerprint(
      design.scene,
      view.product,
      view.format,
      view.override,
      productShadeOf(design, view.slot),
    )
  }
  return map
}

export function useLoft(boot: LoftBoot) {
  const [hist, setHistState] = useState<History<Design>>(() => startHistory(boot.design))
  const histRef = useRef(hist)
  histRef.current = hist
  const design = hist.present
  const designRef = useRef(design)
  designRef.current = design

  const [server, setServerState] = useState<LoftState | null>(boot.state)
  const serverRef = useRef(server)
  serverRef.current = server
  const [savedFingerprint, setSavedFingerprintState] = useState(boot.savedFingerprint)
  const savedFpRef = useRef(savedFingerprint)
  savedFpRef.current = savedFingerprint
  const [savedSlots, setSavedSlots] = useState<Record<string, string>>(boot.savedSlots)
  const savedSlotsRef = useRef(savedSlots)
  savedSlotsRef.current = savedSlots
  // Slots whose approved JPEG failed verification/lookup: they must be re-reviewed
  // even if a fresh render happens to produce the same hash again.
  const [reuseInvalid, setReuseInvalid] = useState<Record<string, string>>({})

  const [busy, setBusy] = useState('')
  const mutex = useRef(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState(
    boot.recoveredDraft ? '已找回本机草稿，可继续编辑或重新保存' : '',
  )
  const [startupWarning, setStartupWarning] = useState(boot.warning || '')
  const [conflict, setConflict] = useState(false)
  const [selectedSlot, setSelectedSlot] = useState('')
  const [scope, setScope] = useState<Scope>('slot')
  const [centerMode, setCenterMode] = useState<'edit' | 'review'>('edit')
  const [leftOpen, setLeftOpen] = useState(() => typeof window === 'undefined' || window.innerWidth >= 900)
  const [pendingScene, setPendingScene] = useState<PendingScene | null>(null)
  const [pendingPose, setPendingPose] = useState<PendingPose | null>(null)
  const [proofs, setProofsState] = useState<Record<string, ProofEntry>>({})
  const proofsRef = useRef(proofs)
  proofsRef.current = proofs
  const [proofRetry, setProofRetry] = useState(0)
  const proofRun = useRef(0)
  const [stageArt, setStageArt] = useState<Art>({})
  const [artError, setArtError] = useState('')
  const [artRetry, setArtRetry] = useState(0)
  const [kits, setKitsState] = useState<LoftKit[]>([])
  const kitsRef = useRef(kits)
  kitsRef.current = kits
  const [packs, setPacks] = useState<LoftPack[]>([])

  const setServer = useCallback((value: LoftState | null) => {
    serverRef.current = value
    setServerState(value)
  }, [])
  const setSavedFp = useCallback((value: string) => {
    savedFpRef.current = value
    setSavedFingerprintState(value)
  }, [])
  const setKits = useCallback((value: LoftKit[]) => {
    kitsRef.current = value
    setKitsState(value)
  }, [])
  const commitDesign = useCallback((next: Design, message?: string) => {
    if (designFingerprint(next) === designFingerprint(designRef.current)) {
      if (message) setNotice(message)
      return
    }
    histRef.current = commit(histRef.current, next)
    setHistState(histRef.current)
    designRef.current = next
    if (message) setNotice(message)
  }, [])
  const notify = useCallback((message: string) => setNotice(message), [])
  const reportError = useCallback((message: string) => setError(message), [])

  const views = useMemo(() => activeSlots(design), [design])
  const currentView = useMemo(
    () => views.find((view) => view.slot === selectedSlot) || views[0],
    [views, selectedSlot],
  )
  const currentSlot = currentView?.slot || ''
  const currentSlotRef = useRef(currentSlot)
  currentSlotRef.current = currentSlot

  useEffect(() => {
    if (!currentView && views[0]) setSelectedSlot(views[0].slot)
    else if (currentView && currentView.slot !== selectedSlot && !views.some((v) => v.slot === selectedSlot))
      setSelectedSlot(currentView.slot)
  }, [views, currentView, selectedSlot])

  useEffect(() => {
    if (!notice) return
    const timer = window.setTimeout(() => setNotice(''), 6000)
    return () => window.clearTimeout(timer)
  }, [notice])
  // 新建/载入场景库后的“请添加商品”提示：已有商品后清掉陈旧提示
  useEffect(() => {
    if (!startupWarning || design.products.length === 0) return
    if (startupWarning.includes('添加商品')) setStartupWarning('')
  }, [startupWarning, design.products.length])

  // Persist a local draft shortly after every edit so a refresh always recovers it.
  const draftRef = useRef<DraftRecord | null>(null)
  const draftSnapshot = useCallback((): DraftRecord => {
    const current = designRef.current
    const saved = savedFpRef.current
    const serverNow = serverRef.current
    return {
      id: boot.uid,
      design: current,
      baseRevision: serverNow?.revision ?? 0,
      updatedAt: new Date().toISOString(),
      savedAt: serverNow?.updated || '',
      savedFingerprint: saved,
      dirty: designFingerprint(current) !== saved,
    }
  }, [boot.uid])
  useEffect(() => {
    const timer = window.setTimeout(() => {
      const record = draftSnapshot()
      draftRef.current = record
      writeDraft(record)
    }, 160)
    return () => window.clearTimeout(timer)
  }, [design, savedFingerprint, server?.revision, draftSnapshot])
  useEffect(() => {
    const flush = () => {
      if (!designRef.current) return
      const record = draftSnapshot()
      draftRef.current = record
      writeDraft(record)
    }
    const onVisibility = () => {
      if (document.visibilityState === 'hidden') flush()
    }
    window.addEventListener('pagehide', flush)
    document.addEventListener('visibilitychange', onVisibility)
    return () => {
      window.removeEventListener('pagehide', flush)
      document.removeEventListener('visibilitychange', onVisibility)
      flush()
    }
  }, [draftSnapshot])

  const run = useCallback(async <T,>(label: string, task: () => Promise<T>): Promise<T | undefined> => {
    if (mutex.current) return undefined
    mutex.current = true
    setBusy(label)
    setError('')
    try {
      return await task()
    } catch (caught) {
      setError(errorText(caught))
      if (isConflict(caught)) setConflict(true)
      return undefined
    } finally {
      mutex.current = false
      setBusy('')
    }
  }, [])

  const doSave = useCallback(async () => {
    const snapshot = designRef.current
    const problems = designProblems(snapshot)
    if (problems.length) throw Error(problems[0])
    if (!designSchema.safeParse(snapshot).success) throw Error('画面或商品参数无效，请检查后再保存')
    const revision = serverRef.current?.revision ?? 0
    const result = await loftApi.save(boot.uid, revision, snapshot)
    setServer(result)
    setSavedFp(designFingerprint(snapshot))
    setSavedSlots(slotFingerprintMapOf(snapshot))
    setConflict(false)
    setNotice('已保存 · V' + result.revision)
    return result
  }, [boot.uid, setSavedFp, setServer])

  const saveNow = useCallback(async () => {
    if (mutex.current) return false
    let ok = false
    await run('正在保存', async () => {
      const currentState = serverRef.current
      if (
        currentState &&
        currentState.revision > 0 &&
        designFingerprint(designRef.current) === savedFpRef.current
      ) {
        setNotice('当前没有未保存的改动，已是最新版本 V' + currentState.revision)
        ok = true
        return
      }
      await doSave()
      ok = true
    })
    return ok
  }, [doSave, run])

  const ensureSaved = useCallback(async () => {
    const state = serverRef.current
    if (state && state.revision > 0 && designFingerprint(designRef.current) === savedFpRef.current)
      return
    await doSave()
  }, [doSave])

  const undo = useCallback(() => {
    if (mutex.current) return
    const next = undoHistory(histRef.current)
    if (next === histRef.current) return
    histRef.current = next
    setHistState(next)
    designRef.current = next.present
  }, [])

  const redo = useCallback(() => {
    if (mutex.current) return
    const next = redoHistory(histRef.current)
    if (next === histRef.current) return
    histRef.current = next
    setHistState(next)
    designRef.current = next.present
  }, [])

  const renameDesign = useCallback(
    (name: string) => {
      if (mutex.current) return
      if (designRef.current.name === name) return
      const next = cloneDesign(designRef.current)
      next.name = name
      commitDesign(next)
    },
    [commitDesign],
  )

  const updateProductField = useCallback(
    (productId: string, field: 'name' | 'sku', value: string) => {
      if (mutex.current) return
      const next = cloneDesign(designRef.current)
      const target = next.products.find((p) => p.id === productId)
      if (!target) return
      target[field] = value
      commitDesign(next)
    },
    [commitDesign],
  )

  const updateProtect = useCallback(
    (productId: string, rect: Product['protect']) => {
      if (mutex.current) return
      const change = changeProtect(designRef.current, productId, rect)
      if (!change.changed.length) return
      commitDesign(change.design, '已更新标签保护区，这 2 张需要重新复审')
    },
    [commitDesign],
  )

  const updateShape = useCallback(
    (productId: string, shape: Product['shape']) => {
      if (mutex.current) return
      const current = designRef.current.products.find((p) => p.id === productId)
      if (!current || current.shape === shape) return
      const change = changeShape(designRef.current, productId, shape)
      commitDesign(change.design, '已换组为「' + SHAPE_LABEL[shape] + '」，采用新组的摆放规则，需重新复审')
    },
    [commitDesign],
  )

  const editPose = useCallback(
    (pose: Pose, useScope: Scope = scope) => {
      if (mutex.current) return
      const slot = currentSlotRef.current
      if (!slot) return
      const result = applyPoseScope(designRef.current, slot, pose, useScope)
      if (!result.changed.length && useScope !== 'slot') {
        setNotice('这次调整没有改变任何画面：' + result.summary)
        return
      }
      if (useScope === 'slot') {
        commitDesign(result.design)
        return
      }
      setPendingPose({
        slot,
        pose,
        scope: useScope,
        design: result.design,
        changed: result.changed,
        kept: result.kept,
        summary: result.summary,
      })
    },
    [commitDesign, scope],
  )

  const editProductShade = useCallback(
    (value: number | null, slotArg?: string) => {
      if (mutex.current) return
      const current = designRef.current
      const slot = slotArg || currentSlotRef.current
      if (!slot || !allSlots(current).includes(slot)) return
      const next = cloneDesign(current)
      const shadows = { ...(next.shadows ?? {}) }
      if (value === null) {
        delete shadows[slot]
      } else {
        if (typeof value !== 'number' || !Number.isFinite(value)) {
          setError('阴影强度需在 0~1 之间')
          return
        }
        shadows[slot] = Math.min(1, Math.max(0, Math.round(value * 10000) / 10000))
      }
      // 单张阴影只保存在本稿，不进入姿势覆盖或共享场景库。
      next.shadows = shadows
      commitDesign(
        next,
        value === null ? '已恢复跟随共享阴影，只影响当前这张' : '已调整这张的阴影，只改本张，可撤销',
      )
    },
    [commitDesign],
  )

  const confirmPendingPose = useCallback(() => {
    if (!pendingPose) return
    commitDesign(
      pendingPose.design,
      pendingPose.summary +
        '：将变动 ' +
        pendingPose.changed.length +
        ' 张，保留 ' +
        pendingPose.kept.length +
        ' 张',
    )
    setPendingPose(null)
  }, [pendingPose, commitDesign])

  const commitScene = useCallback(
    (nextScene: Scene, library?: { id: string; revision: number; name?: string }, message?: string) => {
      const next = cloneDesign(designRef.current)
      next.scene = nextScene
      if (library) {
        next.libraryId = library.id
        next.libraryRevision = library.revision
      }
      commitDesign(next, message)
    },
    [commitDesign],
  )

  const requestSceneChange = useCallback(
    (
      nextScene: Scene,
      options: {
        title?: string
        library?: { id: string; revision: number; name?: string }
        skipPreview?: boolean
        summary?: string
      } = {},
    ) => {
      const impact = sceneImpact(designRef.current, nextScene)
      if (!impact.fields.length) {
        if (options.library) {
          const next = cloneDesign(designRef.current)
          next.libraryId = options.library.id
          next.libraryRevision = options.library.revision
          commitDesign(next, options.summary || '已绑定场景库版本')
        }
        return
      }
      if (options.skipPreview) {
        commitScene(
          nextScene,
          options.library,
          (options.summary || '已更新布景：' + impact.fields.join('、')) +
            '；影响 ' +
            impact.changed.length +
            ' 张，保留 ' +
            impact.kept.length +
            ' 张',
        )
        return
      }
      setPendingScene({
        next: nextScene,
        title: options.title || '应用到共享布景',
        fields: impact.fields,
        changed: impact.changed,
        kept: impact.kept,
        summary:
          options.summary || '共享布景会同时影响下面列出的画面，单张调整过的画面会保留自己的姿势',
        library: options.library,
      })
    },
    [commitDesign, commitScene],
  )

  const confirmPendingScene = useCallback(() => {
    if (!pendingScene) return
    commitScene(
      pendingScene.next,
      pendingScene.library,
      pendingScene.title +
        '：影响 ' +
        pendingScene.changed.length +
        ' 张，保留 ' +
        pendingScene.kept.length +
        ' 张（' +
        pendingScene.fields.join('、') +
        '）',
    )
    setPendingScene(null)
  }, [pendingScene, commitScene])

  const uploadSceneAsset = useCallback(
    async (which: 'background' | 'overlay', file: File) => {
      await run(which === 'background' ? '正在读取空景照片' : '正在读取前景素材', async () => {
        const media = await stage(file)
        const current = designRef.current
        const next: Scene = {
          ...cloneDesign(current).scene,
          ...(which === 'background'
            ? { background: media.key, ...(current.scene.strokes.length ? { strokes: [] } : {}) }
            : {
                overlay: media.key,
                ...(current.scene.overlay ? {} : { overlayBox: { ...DEFAULT_OVERLAY_BOX } }),
              }),
        }
        const impact = sceneImpact(current, next)
        setPendingScene({
          next,
          title: which === 'background' ? '更换空景照片' : '放入前景素材',
          fields: impact.fields,
          changed: impact.changed,
          kept: impact.kept,
          summary:
            which === 'background'
              ? '所有画面都会使用新的空景照片' +
                (current.scene.strokes.length ? '；原来的前景画笔已清空，需要重新描画' : '')
              : '前景素材会显示在商品前方，所有画面都需要重新核对遮挡',
        })
      })
    },
    [run],
  )

  const replaceImage = useCallback(
    async (productId: string, file: File) => {
      await run('正在更换商品图片', async () => {
        const prepared = await prepareFileImage(file, { stageFn: stage })
        const change = replaceProduct(designRef.current, productId, {
          image: prepared.image,
          original: prepared.original,
          shape: prepared.shape,
          protect: null,
        })
        if (!change.changed.length) throw Error('请选择当前摄影棚里的商品')
        commitDesign(
          change.design,
          '已更换商品图片，按画面识别为「' +
            SHAPE_LABEL[prepared.shape] +
            '」并清空旧保护区，这 2 张需要重新复审' +
            (prepared.warning ? '；' + prepared.warning : ''),
        )
      })
    },
    [commitDesign, run],
  )

  const cutoutProduct = useCallback(
    async (productId: string) => {
      await run('正在本机试抠', async () => {
        const product = designRef.current.products.find((p) => p.id === productId)
        if (!product) throw Error('请选择当前摄影棚里的商品')
        const cut = await cutSourceImage(product.original, {})
        const change = replaceProduct(designRef.current, productId, {
          image: cut.image,
          shape: cut.shape,
          protect: null,
        })
        if (!change.changed.length) throw Error('商品图片没有变化')
        commitDesign(
          change.design,
          '已按本机试抠更新商品图并识别为「' +
            SHAPE_LABEL[cut.shape] +
            '」，原图保留，可随时切回原图；需要重新复审',
        )
      })
    },
    [commitDesign, run],
  )

  const useOriginalImage = useCallback(
    (productId: string) => {
      if (mutex.current) return
      const product = designRef.current.products.find((p) => p.id === productId)
      if (!product) return
      if (product.image === product.original) {
        setNotice('当前已经使用原图；原图归档与已通过主图保持不变')
        return
      }
      const change = replaceProduct(designRef.current, productId, {
        image: product.original,
        protect: null,
      })
      commitDesign(
        change.design,
        '已切回原图并清空旧保护区，原图归档与已通过主图保持不变；需要重新复审',
      )
    },
    [commitDesign],
  )

  const importLibrary = useCallback(
    async (options: Option[]) => {
      return await run('正在导入商品库所选商品', async () => {
        const current = designRef.current
        const remaining = 20 - current.products.length
        if (!options.length) throw Error('请先选择要带入的商品')
        if (options.length > remaining)
          throw Error('最多还能加入 ' + remaining + ' 款，请减少所选商品（当前已选 ' + options.length + ' 款）')
        const result = await resolveLibraryOptions(options, {
          onProgress: (done, total, label) => setBusy(label + '（' + done + '/' + total + '）'),
        })
        let next = designRef.current
        const added: string[] = []
        const notes: string[] = [...result.skipped, ...result.warnings]
        for (const item of result.failed)
          notes.push(item.name + '：' + item.reason)
        for (const product of result.products) {
          if (next.products.length >= 20) {
            notes.push(product.name + '：已达 20 款上限')
            continue
          }
          if (
            next.products.some(
              (p) => p.sku.trim().toLowerCase() === product.sku.trim().toLowerCase(),
            )
          ) {
            notes.push(product.name + '：货号 ' + product.sku + ' 已在摄影棚中')
            continue
          }
          try {
            next = addProduct(next, product)
            added.push(product.name)
          } catch (caught) {
            notes.push(product.name + '：' + errorText(caught))
          }
        }
        if (notes.length) setStartupWarning(notes.join('；'))
        if (!added.length) throw Error('没有加入商品：' + (notes[0] || '请重新选择'))
        commitDesign(
          next,
          '已从商品库加入 ' +
            added.length +
            ' 款商品' +
            (notes.length ? '，有 ' + notes.length + ' 项提示见上方提示条' : '') +
            (next.expanded ? '' : '；确认试样前仅展示代表试样'),
        )
        return true
      })
    },
    [commitDesign, run],
  )

  const addProducts = useCallback(
    async (files: File[]) => {
      await run('正在导入本地商品', async () => {
        let next = designRef.current
        const added: string[] = []
        const failed: string[] = []
        const warnings: string[] = []
        for (const file of files) {
          if (next.products.length >= 20) {
            failed.push(file.name + '：最多 20 款')
            break
          }
          try {
            const prepared = await prepareFileImage(file, { stageFn: stage })
            if (prepared.warning) warnings.push(file.name + '：' + prepared.warning)
            const base = file.name.replace(/\.[^.]*$/, '').slice(0, 120) || '上传商品'
            let counter = next.products.length + 1
            let sku = 'UP-' + String(counter).padStart(2, '0')
            while (next.products.some((p) => p.sku.toLowerCase() === sku.toLowerCase())) {
              counter++
              sku = 'UP-' + String(counter).padStart(2, '0')
            }
            const product: Product = {
              id: nextId(),
              sku,
              name: base,
              image: prepared.image,
              original: prepared.original,
              shape: prepared.shape,
              unit: null,
              stamp: '本地上传 · ' + file.name.slice(0, 80) + (prepared.cut ? ' · 本机抠图' : ''),
              protect: null,
            }
            next = addProduct(next, product)
            added.push(base + '（' + SHAPE_LABEL[prepared.shape] + '）')
          } catch (caught) {
            failed.push(file.name + '：' + errorText(caught))
          }
        }
        const notes = [...warnings, ...failed]
        if (notes.length) setStartupWarning(notes.join('；'))
        if (added.length) {
          commitDesign(
            next,
            '已加入 ' +
              added.length +
              ' 款商品' +
              (notes.length ? '，有 ' + notes.length + ' 项提示见上方提示条' : '') +
              (next.expanded ? '' : '；确认试样前仅展示代表试样'),
          )
        }
        if (!added.length && failed.length) throw Error(failed[0])
        if (!added.length) throw Error('请选择 JPG、PNG 或 WebP 商品图片')
      })
    },
    [commitDesign, run],
  )

  const removeProductById = useCallback(
    (productId: string) => {
      if (mutex.current) return
      if (designRef.current.products.length <= 1) {
        setError('至少要保留 1 款商品')
        return
      }
      commitDesign(removeProduct(designRef.current, productId), '已移出商品，相关成片不再交付')
    },
    [commitDesign],
  )

  const toggleSample = useCallback(
    (productId: string) => {
      if (mutex.current) return
      const current = designRef.current
      const chosen = current.samples.includes(productId)
      if (chosen && current.samples.length <= 1) {
        setError('至少要保留 1 款代表试样')
        return
      }
      if (!chosen && current.samples.length >= 3) {
        setError('代表试样最多 3 款，请先取消一款')
        return
      }
      const next = setSamples(current, chosen ? current.samples.filter((id) => id !== productId) : [...current.samples, productId])
      commitDesign(next, chosen ? '已取消代表试样' : '已加入代表试样')
    },
    [commitDesign],
  )

  const confirmSample = useCallback(() => {
    if (mutex.current) return
    const current = designRef.current
    if (current.expanded) return
    if (!current.products.length) {
      setError('请先加入至少 1 款商品，再确认试样')
      return
    }
    const sample = sampleSummary(current)
    if (!sample.count) {
      setError('请先选择 1~3 款代表试样')
      return
    }
    const next = confirmSamples(current)
    commitDesign(
      next,
      sample.remaining
        ? '已确认试样，继续制作其余 ' +
            sample.remaining +
            ' 款，共 ' +
            next.products.length * 2 +
            ' 张'
        : '已确认试样，全部 ' +
            next.products.length +
            ' 款共 ' +
            next.products.length * 2 +
            ' 张进入整批审批与交付',
    )
    setCenterMode('review')
  }, [commitDesign])

  const applyIntentPlan = useCallback(
    (plan: IntentPlan) => {
      if (mutex.current) return
      const current = designRef.current
      const view =
        activeSlots(current).find((item) => item.slot === currentSlotRef.current) ||
        activeSlots(current)[0]
      const preview = previewIntent(current, plan, scope, view)
      if (preview.blocked.labels.length) {
        setNotice('这条指令包含共享布景或跨画面要求，需要先切换到「整套场景」重新计算后再应用')
        return
      }
      if (preview.hasChanges) {
        const detail = preview.changes.length
          ? '（' + preview.changes.map((item) => item.field + '→' + item.to).join('、') + '）'
          : ''
        const future =
          preview.impact.futureTotal > 0
            ? '；确认试样后其余 ' +
              preview.impact.futureTotal +
              ' 张：变动 ' +
              preview.impact.futureChanged +
              ' 张、保留 ' +
              preview.impact.futureKept +
              ' 张'
            : ''
        commitDesign(
          preview.design,
          '已应用建议：当前 ' +
            preview.impact.currentTotal +
            ' 张变动 ' +
            preview.impact.currentChanged +
            ' 张、保留 ' +
            preview.impact.currentKept +
            ' 张' +
            future +
            detail +
            (preview.manualNotes.length ? '；' + preview.manualNotes.join('；') : ''),
        )
      } else {
        setNotice(
          '没有改变任何画面，已保持原样，不会产生新版本' +
            (preview.notes.length ? '（' + preview.notes.slice(0, 3).join('；') + '）' : ''),
        )
      }
      if (preview.focus.format || preview.focus.productId) {
        const products = activeSlots(designRef.current)
        const cur = products.find((item) => item.slot === currentSlotRef.current)
        const targetProduct = preview.focus.productId || cur?.product.id
        const targetFormat = preview.focus.format || cur?.format || 'sq'
        const target =
          products.find(
            (item) => item.product.id === targetProduct && item.format === targetFormat,
          ) ||
          products.find((item) => item.product.id === targetProduct) ||
          products.find((item) => item.format === targetFormat)
        if (target) setSelectedSlot(target.slot)
      }
    },
    [commitDesign, scope],
  )

  const selectSlot = useCallback((slot: string) => {
    const exists = activeSlots(designRef.current).some((v) => v.slot === slot)
    if (!exists) return
    setSelectedSlot(slot)
  }, [])

  const selectProduct = useCallback((productId: string, format?: Format) => {
    const viewsNow = activeSlots(designRef.current)
    const currentFormat = currentSlotRef.current.endsWith('-pt') ? 'pt' : 'sq'
    const target = viewsNow.find((v) => v.product.id === productId && v.format === (format || currentFormat)) ||
      viewsNow.find((v) => v.product.id === productId)
    if (target) setSelectedSlot(target.slot)
  }, [])

  const [kitsLoading, setKitsLoading] = useState(false)
  const refreshKits = useCallback(async () => {
    setKitsLoading(true)
    try {
      const list = await loftApi.sets()
      setKits(list)
      return list
    } catch (caught) {
      setError(errorText(caught))
      return kitsRef.current
    } finally {
      setKitsLoading(false)
    }
  }, [setKits])

  useEffect(() => {
    void loftApi
      .sets()
      .then((list) => setKits(list))
      .catch(() => {})
  }, [setKits])

  const refreshPacks = useCallback(async () => {
    if (!serverRef.current || serverRef.current.revision < 1) {
      setPacks([])
      return []
    }
    try {
      const list = await loftApi.packs(boot.uid)
      setPacks(list)
      return list
    } catch (caught) {
      setError(errorText(caught))
      return []
    }
  }, [boot.uid])

  const saveKit = useCallback(
    async (name: string, asNewVersion: boolean) => {
      return await run('正在保存场景库', async () => {
        const current = designRef.current
        const trimmed = name.trim()
        if (!trimmed) throw Error('请填写摄影棚名称')
        if (trimmed.length > 120) throw Error('名称请控制在 120 字以内')
        let kitId: string
        let revision = 0
        if (asNewVersion && current.libraryId) {
          let latest = kitsRef.current.find((kit) => kit.id === current.libraryId)
          if (!latest) {
            const fresh = await loftApi.sets()
            setKits(fresh)
            latest = fresh.find((kit) => kit.id === current.libraryId)
          }
          if (!latest) throw Error('原场景库记录已不存在，请另存为新摄影棚')
          kitId = latest.id
          revision = latest.revision
        } else {
          kitId = nextId()
        }
        const saved = await loftApi.set(kitId, revision, trimmed, cloneDesign(current).scene)
        const merged = [saved, ...kitsRef.current.filter((kit) => kit.id !== saved.id)]
        setKits(merged)
        const next = cloneDesign(current)
        next.libraryId = saved.id
        next.libraryRevision = saved.revision
        commitDesign(next)
        await doSave()
        setNotice('已保存到场景库：' + saved.name + ' V' + saved.revision + '（只保存布景与摆放，不含商品）')
        return saved
      })
    },
    [commitDesign, doSave, run, setKits],
  )

  const loadKit = useCallback(
    async (kitId: string, revision: number) => {
      return await run('正在读取场景库版本', async () => {
        const kit = await loftApi.setVersion(kitId, revision)
        requestSceneChange(kit.scene, {
          title: '载入场景库「' + kit.name + '」V' + revision,
          library: { id: kit.id, revision, name: kit.name },
          summary: '只替换共享布景与摆放规则；商品、保护区与单张调整保留',
        })
        return kit
      })
    },
    [requestSceneChange, run],
  )

  const reloadServer = useCallback(async () => {
    await run('正在读取已保存的版本', async () => {
      const result = await loftApi.project(boot.uid)
      adoptServer(result, '已打开已保存的版本 V' + result.revision)
    })
  }, [boot.uid, run])

  function adoptServer(result: LoftState, message: string) {
    histRef.current = startHistory(result.design)
    setHistState(histRef.current)
    designRef.current = result.design
    setServer(result)
    setSavedFp(designFingerprint(result.design))
    setSavedSlots(slotFingerprintMapOf(result.design))
    setConflict(false)
    setError('')
    setNotice(message)
    setProofsState((previous) => {
      for (const entry of Object.values(previous)) revokeProof(entry.proof)
      return {}
    })
  }

  const overwriteWithLocal = useCallback(async () => {
    await run('正在保存本机草稿', async () => {
      let latest: LoftState | null = null
      try {
        latest = await loftApi.project(boot.uid)
      } catch (caught) {
        if (!(caught instanceof StudioError) || (caught.status !== 404 && caught.code !== 'LOFT_NOT_FOUND'))
          throw caught
      }
      const snapshot = designRef.current
      const problems = designProblems(snapshot)
      if (problems.length) throw Error(problems[0])
      const result = await loftApi.save(boot.uid, latest?.revision ?? 0, designSchema.parse(snapshot))
      setServer(result)
      setSavedFp(designFingerprint(snapshot))
      setSavedSlots(slotFingerprintMapOf(snapshot))
      setConflict(false)
      setNotice('已用本机草稿保存为新版本 V' + result.revision)
    })
  }, [boot.uid, run, setSavedFp, setServer])

  const discardDraft = useCallback(() => {
    removeDraft(boot.uid)
  }, [boot.uid])

  const loadVersion = useCallback(
    async (revision: number) => {
      return await run('正在读取历史版本', async () => loftApi.version(boot.uid, revision))
    },
    [boot.uid, run],
  )

  const restoreVersion = useCallback(
    (snapshot: LoftState, revision: number) => {
      if (mutex.current) return
      histRef.current = startHistory(snapshot.design)
      setHistState(histRef.current)
      designRef.current = snapshot.design
      setNotice('已把 V' + revision + ' 快照载入为草稿；保存后会生成新版本，旧版本保持不变')
    },
    [],
  )

  const approve = useCallback(
    async (proofsToSend: Record<string, string>, revoke: string[] = []) => {
      return await run('正在记录审批', async () => {
        await ensureSaved()
        const current = serverRef.current
        if (!current) throw Error('请先保存摄影棚，再提交审批')
        const result = await loftApi.review(boot.uid, current.revision, proofsToSend, revoke)
        setServer(result)
        if (Object.keys(proofsToSend).length) {
          setReuseInvalid((previous) => {
            if (!Object.keys(proofsToSend).some((slot) => slot in previous)) return previous
            const next = { ...previous }
            for (const slot of Object.keys(proofsToSend)) delete next[slot]
            return next
          })
        }
        setSavedFp(designFingerprint(designRef.current))
        setSavedSlots(slotFingerprintMapOf(designRef.current))
        const count = Object.keys(proofsToSend).length
        setNotice(
          count
            ? '已通过 ' + count + ' 张，审批已记录（可用 ' + Object.keys(result.approved).length + ' / ' + Object.keys(result.signatures).length + ' 张）'
            : '已撤回 ' + revoke.length + ' 张审批',
        )
        return result
      })
    },
    [boot.uid, ensureSaved, run, setSavedFp, setServer],
  )

  const approveSlots = useCallback(
    async (slots: string[]) => {
      return await run('正在核对并提交审批', async () => {
        const currentDesign = designRef.current
        const active = activeSlots(currentDesign)
        const proofsToSend: Record<string, string> = {}
        for (const slot of slots) {
          const view = active.find((item) => item.slot === slot)
          if (!view) throw Error('画面已变化，请重新核对后再审批')
          const fp = slotFingerprint(
            currentDesign.scene,
            view.product,
            view.format,
            view.override,
            productShadeOf(currentDesign, view.slot),
          )
          const entry = proofsRef.current[slot]
          if (!entry || entry.fingerprint !== fp || entry.status !== 'ready' || !entry.proof)
            throw Error('成片仍在生成或已变化，请稍候再确认通过')
          proofsToSend[slot] = entry.proof.hash
        }
        if (!slots.length) throw Error('请先选择要通过的画面')
        await ensureSaved()
        const saved = serverRef.current
        if (!saved) throw Error('请先保存摄影棚，再提交审批')
        const result = await loftApi.review(boot.uid, saved.revision, proofsToSend, [])
        setServer(result)
        setReuseInvalid((previous) => {
          if (!Object.keys(proofsToSend).some((slot) => slot in previous)) return previous
          const next = { ...previous }
          for (const slot of Object.keys(proofsToSend)) delete next[slot]
          return next
        })
        setSavedFp(designFingerprint(designRef.current))
        setSavedSlots(slotFingerprintMapOf(designRef.current))
        setNotice(
          '已通过 ' + slots.length + ' 张（' + Object.keys(result.approved).length + ' / ' + Object.keys(result.signatures).length + ' 张已通过）',
        )
        return result
      })
    },
    [boot.uid, ensureSaved, run, setSavedFp, setServer],
  )

  const revokeSlot = useCallback(
    async (slot: string) => {
      return await run('正在撤回审批', async () => {
        const current = serverRef.current
        if (!current) throw Error('还没有保存的审批记录')
        if (designFingerprint(designRef.current) !== savedFpRef.current) await doSave()
        const latest = serverRef.current!
        const result = await loftApi.review(boot.uid, latest.revision, {}, [slot])
        setServer(result)
        setSavedFp(designFingerprint(designRef.current))
        setSavedSlots(slotFingerprintMapOf(designRef.current))
        setNotice('已撤回这张的审批，需要重新确认通过')
        return result
      })
    },
    [boot.uid, doSave, run, setSavedFp, setServer],
  )

  const createPack = useCallback(
    async (mode: 'full' | 'delta') => {
      return await run(mode === 'full' ? '正在保存完整包' : '正在补发变化', async () => {
        await ensureSaved()
        const current = designRef.current
        const state = serverRef.current
        if (!state) throw Error('请先保存摄影棚')
        if (!current.expanded) throw Error('请先确认试样并展开整批画面，再生成交付包')
        const active = activeSlots(current)
        const missing = active.filter((view) => !state.approved[view.slot])
        if (missing.length) throw Error('还有 ' + missing.length + ' 张没有通过审批，请先复核')
        const result = await loftApi.pack(boot.uid, state.revision, mode)
        setServer(result)
        setSavedFp(designFingerprint(designRef.current))
        setSavedSlots(slotFingerprintMapOf(designRef.current))
        setPacks((list) => (result.last ? [result.last, ...list.filter((p) => p.id !== result.last!.id)] : list))
        setNotice(
          result.last
            ? (mode === 'full' ? '完整包已保存' : '补发包已保存') +
                ' · V' +
                result.last.version +
                ' · 本包 ' +
                (mode === 'full' ? Object.keys(result.last.files).length : result.last.changed.length) +
                ' 张 JPEG'
            : '打包完成',
        )
        return result
      })
    },
    [boot.uid, ensureSaved, run, setSavedFp, setServer],
  )

  const downloadPack = useCallback(
    async (pack: LoftPack) => {
      return await run('正在准备下载交付包', async () => {
        const blob = await loftApi.zip(boot.uid, pack.id)
        const message = await download(blob, packFileName(designRef.current.name, pack))
        setNotice(message)
      })
    },
    [boot.uid, run],
  )

  const quoteIntent = useCallback(
    async (text: string) => {
      return await run('正在整理本机建议与报价', async () => loftApi.intentQuote(text))
    },
    [run],
  )

  const submitIntent = useCallback(
    async (text: string, quote: IntentQuote, requestId: string) => {
      return await run('正在提交在线解析', async () =>
        loftApi.intentSubmit(text, quote, requestId),
      )
    },
    [run],
  )

  const queryIntent = useCallback(
    async (requestId: string): Promise<IntentResult | undefined> => {
      try {
        return await loftApi.intentResult(requestId)
      } catch (caught) {
        setError(errorText(caught))
        return undefined
      }
    },
    [],
  )

  // Load current canvas art for C's Stage (background, overlay, current product).
  const stageHashes = currentView
    ? [design.scene.background, design.scene.overlay, currentView.product.image, currentView.product.original]
    : []
  const stageHashKey = stageHashes.filter(Boolean).join('|')
  useEffect(() => {
    if (!currentView) return
    let live = true
    setArtError('')
    loadArt(stageHashes)
      .then((art) => {
        if (live) setStageArt(art)
      })
      .catch((caught) => {
        if (live) setArtError(errorText(caught))
      })
    return () => {
      live = false
    }
  }, [stageHashKey, artRetry])
  const artReady =
    !!currentView &&
    stageHashes.every((hash) => !hash || hasArt(stageArt, hash))

  // Generate clean JPEG proofs for the review board; cache per slot fingerprint.
  useEffect(() => {
    const token = ++proofRun.current
    if (centerMode !== 'review') return () => {
      proofRun.current++
    }
    const wanted = new Map<string, string>()
    for (const view of activeSlots(design)) {
      wanted.set(
        view.slot,
        slotFingerprint(
          design.scene,
          view.product,
          view.format,
          view.override,
          productShadeOf(design, view.slot),
        ),
      )
    }
    setProofsState((previous) => {
      let changed = false
      const next: Record<string, ProofEntry> = {}
      for (const [slot, entry] of Object.entries(previous)) {
        if (wanted.get(slot) === entry.fingerprint) next[slot] = entry
        else {
          revokeProof(entry.proof)
          changed = true
        }
      }
      return changed ? next : previous
    })
    let cancelled = false
    const work = async () => {
      for (const view of activeSlots(design)) {
        if (cancelled || proofRun.current !== token) return
        const fp = slotFingerprint(
          design.scene,
          view.product,
          view.format,
          view.override,
          productShadeOf(design, view.slot),
        )
        const existing = proofsRef.current[view.slot]
        if (existing && existing.fingerprint === fp && existing.status === 'ready') continue
        const approvedHash = serverRef.current?.approved[view.slot]
        const savedSlot = savedSlotsRef.current[view.slot]
        const retryingFailed = !!existing && existing.fingerprint === fp && existing.status === 'failed'
        // Only reuse an approved JPEG when this exact slot still matches the saved
        // snapshot and the server actually has an approval for it. A failed reuse
        // must not silently fall back: retrying renders fresh and requires review.
        const canReuse = !!approvedHash && savedSlot === fp && !retryingFailed
        setProofsState((previous) => {
          const prior = previous[view.slot]
          if (prior?.proof && prior.fingerprint !== fp) revokeProof(prior.proof)
          return {
            ...previous,
            [view.slot]: { fingerprint: fp, status: 'rendering' },
          }
        })
        try {
          const art = await loadArt([
            design.scene.background,
            design.scene.overlay,
            view.product.image,
            view.product.original,
          ])
          if (cancelled || proofRun.current !== token) return
          if (canReuse && approvedHash) {
            let proof: Proof
            try {
              proof = await loadApprovedProof({
                slot: view.slot,
                scene: design.scene,
                product: view.product,
                format: view.format,
                override: view.override,
                productShade: productShadeOf(design, view.slot),
                art,
                hash: approvedHash,
              })
            } catch (caught) {
              if (cancelled || proofRun.current !== token) return
              setReuseInvalid((previous) => ({
                ...previous,
                [view.slot]: fp + ':' + approvedHash,
              }))
              throw Error(
                '已通过的成片无法读取：' +
                  errorText(caught) +
                  '。点『重试』重新生成，再复审这一张。',
              )
            }
            if (cancelled || proofRun.current !== token) {
              revokeProof(proof)
              return
            }
            setReuseInvalid((previous) => {
              if (!(view.slot in previous)) return previous
              const next = { ...previous }
              delete next[view.slot]
              return next
            })
            setProofsState((previous) => ({
              ...previous,
              [view.slot]: { fingerprint: fp, status: 'ready', proof },
            }))
            continue
          }
          const proof = await renderProof({
            slot: view.slot,
            scene: design.scene,
            product: view.product,
            format: view.format,
            override: view.override,
            art,
            productShade: productShadeOf(design, view.slot),
          })
          if (cancelled || proofRun.current !== token) {
            revokeProof(proof)
            return
          }
          setProofsState((previous) => ({
            ...previous,
            [view.slot]: { fingerprint: fp, status: 'ready', proof },
          }))
        } catch (caught) {
          if (cancelled || proofRun.current !== token) return
          setProofsState((previous) => ({
            ...previous,
            [view.slot]: {
              fingerprint: fp,
              status: 'failed',
              error: errorText(caught),
            },
          }))
        }
      }
    }
    void work()
    return () => {
      cancelled = true
      proofRun.current++
    }
  }, [design, centerMode, proofRetry])

  useEffect(
    () => () => {
      for (const entry of Object.values(proofsRef.current)) revokeProof(entry.proof)
      clearArtCache()
    },
    [],
  )

  const slotStatusOf = useCallback(
    (view: SlotView): SlotStatus => {
      const fingerprint = slotFingerprint(
        design.scene,
        view.product,
        view.format,
        view.override,
        productShadeOf(design, view.slot),
      )
      const entry = proofs[view.slot]
      const matching = entry && entry.fingerprint === fingerprint ? entry : undefined
      const proof = matching?.status === 'ready' ? matching.proof : undefined
      const edited = savedSlots[view.slot] !== fingerprint
      const approvedHash = server?.approved[view.slot]
      const reuseKey = approvedHash ? fingerprint + ':' + approvedHash : ''
      const reuseFailed = !!approvedHash && reuseInvalid[view.slot] === reuseKey
      const approved =
        !!approvedHash &&
        !edited &&
        matching?.status !== 'failed' &&
        !reuseFailed &&
        (!proof || proof.hash === approvedHash)
      return {
        view,
        fingerprint,
        proof,
        proofStatus: matching?.status || 'pending',
        proofError: matching?.error || '',
        edited,
        approved,
        staleApproval: !!approvedHash && edited,
        approvedHash,
        changed: !!server?.changed.includes(view.slot),
      }
    },
    [design.scene, design.shadows, proofs, reuseInvalid, savedSlots, server],
  )

  const dirty = designFingerprint(design) !== savedFingerprint
  const activeSlotsList = views.map((view) => view.slot)
  const approvedCount = views.filter((view) => {
    if (!server?.approved[view.slot]) return false
    const fingerprint = slotFingerprint(
      design.scene,
      view.product,
      view.format,
      view.override,
      productShadeOf(design, view.slot),
    )
    if (savedSlots[view.slot] !== fingerprint) return false
    const approvedHash = server.approved[view.slot]
    const entry = proofs[view.slot]
    const matching = entry && entry.fingerprint === fingerprint ? entry : undefined
    if (matching?.status === 'failed') return false
    if (reuseInvalid[view.slot] === fingerprint + ':' + approvedHash) return false
    const proof = matching?.status === 'ready' ? matching.proof : undefined
    return !proof || proof.hash === approvedHash
  }).length
  const deltaSlots = useMemo(() => {
    if (!server?.last) return []
    const last = server.last
    return activeSlotsList.filter((slot) => {
      if (!server.approved[slot]) return false
      const lastHash = last.files[slot]
      if (lastHash !== server.approved[slot]) return true
      return server.changed.includes(slot)
    })
  }, [server, activeSlotsList, views])
  const deltaRemoved = useMemo(() => {
    if (!server?.last) return []
    const active = new Set(activeSlotsList)
    return Object.keys(server.last.files).filter((slot) => !active.has(slot))
  }, [server, activeSlotsList])
  const pendingLibrary = useMemo(() => {
    if (!design.libraryId) return undefined
    const kit = kits.find((item) => item.id === design.libraryId)
    if (!kit || kit.revision <= design.libraryRevision) return undefined
    return kit
  }, [design.libraryId, design.libraryRevision, kits])

  const loadedKit = useMemo(
    () => (design.libraryId ? kits.find((kit) => kit.id === design.libraryId) : undefined),
    [design.libraryId, kits],
  )

  const sceneDirtyFromLibrary = useMemo(() => {
    if (!loadedKit || loadedKit.revision !== design.libraryRevision) return false
    return appliedLibraryDiff(loadedKit.scene, design.scene)
  }, [loadedKit, design.libraryRevision, design.scene])

  return {
    uid: boot.uid,
    design,
    hist,
    server,
    busy,
    error,
    notice,
    conflict,
    dirty,
    savedFingerprint,
    views,
    currentView,
    currentSlot,
    selectedSlot: currentSlot,
    setSelectedSlot: selectSlot,
    selectProduct,
    scope,
    setScope,
    centerMode,
    setCenterMode,
    leftOpen,
    setLeftOpen,
    proofs,
    proofRetry: () => setProofRetry((n) => n + 1),
    slotStatusOf,
    stageArt,
    artReady,
    artError,
    artRetry: () => setArtRetry((n) => n + 1),
    pendingScene,
    setPendingScene,
    confirmPendingScene,
    pendingPose,
    setPendingPose,
    confirmPendingPose,
    kits,
    kitsLoading,
    refreshKits,
    pendingLibrary,
    loadedKit,
    sceneDirtyFromLibrary,
    packs,
    refreshPacks,
    setPacks,
    approvedCount,
    deltaSlots,
    deltaRemoved,
    canUndo: hist.past.length > 0,
    canRedo: hist.future.length > 0,
    undo,
    redo,
    commitDesign,
    renameDesign,
    updateProductField,
    updateProtect,
    updateShape,
    editPose,
    editProductShade,
    setProductShade: editProductShade,
    requestSceneChange,
    uploadSceneAsset,
    replaceImage,
    cutoutProduct,
    useOriginalImage,
    importLibrary,
    addProducts,
    removeProduct: removeProductById,
    toggleSample,
    confirmSample,
    applyIntentPlan,
    saveNow,
    reloadServer,
    overwriteWithLocal,
    discardDraft,
    loadVersion,
    restoreVersion,
    approve,
    approveSlots,
    revokeSlot,
    createPack,
    downloadPack,
    saveKit,
    loadKit,
    quoteIntent,
    submitIntent,
    queryIntent,
    notify,
    reportError,
    startupWarning,
    dismissStartupWarning: () => setStartupWarning(''),
    dismissError: () => setError(''),
    dismissNotice: () => setNotice(''),
  }
}

function hasArt(art: Art, hash: string) {
  return !!art[hash]
}

function appliedLibraryDiff(a: Scene, b: Scene) {
  return kitDiff(a, b).length > 0
}

export type LoftController = ReturnType<typeof useLoft>

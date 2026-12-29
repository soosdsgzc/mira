import { useEffect, useRef, useState } from 'react'
import { ArrowLeft, CircleAlert, LoaderCircle, RefreshCw } from 'lucide-react'
import type { DeskWindow } from '../desk'
import { nextId, stage } from '../desk'
import type { Studio as StudioState } from '../studio'
import { errMsg } from '../studio'
import { makeScene, type Product } from './model'
import type { LoftKit } from './api'
import { bootProject, slotFingerprintMap, type LoftBoot } from './boot'
import { designFingerprint } from './state'
import { writeBackup, removeDraft, writeDraft } from './drafts'
import { PRACTICE_UID, emptyDesign, loadPracticeScene } from './practice'
import { intakeDesign, prepareFileImage, resolveIntake } from './intake'
import { Landing } from './Landing'
import { Studio } from './Studio'
import './loft.css'

type Screen =
  | { kind: 'landing' }
  | { kind: 'loading'; label: string }
  | { kind: 'error'; message: string }
  | { kind: 'conflict' }
  | { kind: 'studio' }

type Progress = { label: string; done: number; total: number }

export default function LoftApp({
  s,
  win,
  close,
  onLeave,
}: {
  s: StudioState
  win?: DeskWindow
  close?: () => void
  onLeave?: () => void
}) {
  const windowMode = !!win
  const seedFile = win?.seed?.files?.[0]
  const [screen, setScreen] = useState<Screen>({ kind: 'landing' })
  const [boot, setBoot] = useState<LoftBoot | null>(null)
  const [progress, setProgress] = useState<Progress | null>(null)
  const retryRef = useRef<() => void>(() => {})
  const mounted = useRef(true)

  useEffect(
    () => () => {
      mounted.current = false
    },
    [],
  )

  const setUrlProject = (uid: string | null) => {
    if (windowMode) return
    const url = new URL(location.href)
    url.searchParams.set('home', 'loft')
    if (uid) url.searchParams.set('project', uid)
    else url.searchParams.delete('project')
    history.replaceState(history.state, '', url.href)
  }

  const launch = async (label: string, task: () => Promise<LoftBoot>, retry: () => void) => {
    setProgress(null)
    setScreen({ kind: 'loading', label })
    try {
      const result = await task()
      if (!mounted.current) return
      setProgress(null)
      setBoot(result)
      if (result.conflict) {
        setUrlProject(result.uid)
        setScreen({ kind: 'conflict' })
        return
      }
      setScreen({ kind: 'studio' })
      setUrlProject(result.uid)
    } catch (error) {
      if (!mounted.current) return
      setProgress(null)
      retryRef.current = retry
      setScreen({ kind: 'error', message: errMsg(error) })
    }
  }

  const goLanding = () => {
    setBoot(null)
    setProgress(null)
    setScreen({ kind: 'landing' })
    setUrlProject(null)
  }

  const startPractice = () => {
    void launch(
      '正在准备窗边石台练习素材…',
      () =>
        bootProject(PRACTICE_UID, {
          practice: true,
          practiceDeps: {
            onProgress: (done, total, label) => {
              if (mounted.current)
                setProgress({ label, done, total })
            },
          },
        }),
      startPractice,
    )
  }

  const startSeed = () => {
    if (!seedFile) return
    void launch(
      '正在准备这张商品图与窗边石台…',
      async () => {
        setProgress({ label: '正在读取窗边石台空景', done: 0, total: 2 })
        const scene = await loadPracticeScene()
        setProgress({ label: '正在读取这张商品图并准备试摆', done: 1, total: 2 })
        const prepared = await prepareFileImage(seedFile, { stageFn: stage })
        const name = seedFile.name.replace(/\.[^.]*$/, '').slice(0, 120) || '商品图试摆'
        const product: Product = {
          id: nextId(),
          sku: 'SEED-01',
          name,
          image: prepared.image,
          original: prepared.original,
          shape: prepared.shape,
          unit: null,
          stamp:
            '本机试摆 · ' +
            seedFile.name.slice(0, 80) +
            (prepared.cut ? ' · 本机抠图' : ''),
          protect: null,
        }
        const design = intakeDesign([product], scene.scene, name + ' · 摄影棚试摆')
        setProgress({ label: '正在建立全新摄影棚草稿', done: 2, total: 2 })
        return {
          uid: nextId(),
          design,
          state: null,
          savedFingerprint: designFingerprint(design),
          savedSlots: slotFingerprintMap(design),
          recoveredDraft: false,
          warning: prepared.warning
            ? '这张商品图已带入全新草稿；' + prepared.warning
            : '这张商品图已带入全新草稿，仅含当前 1 款商品与方图、竖版 2 张画面；旧摄影棚不受影响。',
          conflict: null,
        }
      },
      startSeed,
    )
  }

  const openProject = (uid: string) => {
    void launch(
      '正在打开摄影棚…',
      () => bootProject(uid, { practice: uid === PRACTICE_UID }),
      () => openProject(uid),
    )
  }

  const startIntake = () => {
    const intake = win?.loftIntake
    if (!intake || !intake.items.length) return
    void launch(
      '正在读取所选商品并准备摄影棚…',
      async () => {
        if (intake.items.length > 20)
          throw Error(
            '实景摄影棚最多 20 款，请先在入口减少选择（当前 ' + intake.items.length + ' 款）',
          )
        setProgress({ label: '正在准备默认空景与前景素材', done: 0, total: 2 })
        const scene = await loadPracticeScene()
        setProgress({ label: '正在读取所选商品', done: 0, total: intake.items.length })
        const resolved = await resolveIntake(intake, {
          onProgress: (done, total, label) => {
            if (mounted.current) setProgress({ label, done, total })
          },
        })
        const design = intakeDesign(
          resolved.products,
          scene.scene,
          (intake.kind === 'catalog' ? '商品中心' : intake.kind === 'series' ? '系列出图' : '商品库') +
            ' · 摄影棚',
        )
        const notes: string[] = []
        if (resolved.skipped.length) notes.push('已跳过重复货号：' + resolved.skipped.join('、'))
        if (resolved.warnings.length) notes.push(...resolved.warnings)
        if (resolved.failed.length)
          notes.push(
            '有 ' +
              resolved.failed.length +
              ' 款未导入（已标缺）：' +
              resolved.failed
                .slice(0, 5)
                .map((item) => item.name + '（' + item.reason + '）')
                .join('、') +
              (resolved.failed.length > 5 ? ' 等' : ''),
          )
        return {
          uid: nextId(),
          design,
          state: null,
          savedFingerprint: designFingerprint(design),
          savedSlots: slotFingerprintMap(design),
          recoveredDraft: false,
          warning: notes.join('；'),
          conflict: null,
        }
      },
      startIntake,
    )
  }

  const newStudio = (file: File) => {
    void launch(
      '正在读取空景照片…',
      async () => {
        const media = await stage(file)
        const scene = makeScene(media.key, null)
        const name = file.name.replace(/\.[^.]*$/, '').slice(0, 80) || '未命名摄影棚'
        const design = emptyDesign(scene, name)
        return {
          uid: nextId(),
          design,
          state: null,
          savedFingerprint: designFingerprint(design),
          savedSlots: {},
          recoveredDraft: false,
          warning: '已载入空景照片。请在左栏「商品」添加商品，或从商品库/商品中心带入选中的商品。',
          conflict: null,
        }
      },
      () => newStudio(file),
    )
  }

  const openKit = (kit: LoftKit) => {
    const uid = nextId()
    const design = {
      ...emptyDesign(kit.scene, kit.name + ' · 新摄影棚'),
      libraryId: kit.id,
      libraryRevision: kit.revision,
    }
    setBoot({
      uid,
      design,
      state: null,
      savedFingerprint: designFingerprint(design),
      savedSlots: {},
      recoveredDraft: false,
      warning:
        '已载入场景库「' +
        kit.name +
        '」V' +
        kit.revision +
        ' 的布景与摆放规则（不含商品）。请添加商品后试拍。',
      conflict: null,
    })
    setScreen({ kind: 'studio' })
    setUrlProject(uid)
  }

  const resolveLoadServer = () => {
    if (!boot?.conflict || !boot.state) return
    const conflict = boot.conflict
    writeBackup({
      id: boot.uid,
      design: conflict.draft,
      baseRevision: conflict.draftBaseRevision,
      updatedAt: new Date().toISOString(),
      savedAt: conflict.server.updated,
      savedFingerprint: conflict.draftSavedFingerprint,
      dirty: true,
    })
    removeDraft(boot.uid)
    const server = conflict.server
    setBoot({
      ...boot,
      design: server.design,
      state: server,
      savedFingerprint: designFingerprint(server.design),
      savedSlots: slotFingerprintMap(server.design),
      recoveredDraft: false,
      warning:
        '已打开已保存的版本 V' +
        server.revision +
        '；冲突前的草稿已保留备份，未覆盖较新版本',
      conflict: null,
    })
    setScreen({ kind: 'studio' })
  }

  const resolveSaveAsNew = () => {
    if (!boot?.conflict) return
    const conflict = boot.conflict
    const oldUid = boot.uid
    writeBackup({
      id: oldUid,
      design: conflict.draft,
      baseRevision: conflict.draftBaseRevision,
      updatedAt: new Date().toISOString(),
      savedAt: conflict.server.updated,
      savedFingerprint: conflict.draftSavedFingerprint,
      dirty: true,
    })
    removeDraft(oldUid)
    const uid = nextId()
    const design = conflict.draft
    const savedFp = conflict.draftSavedFingerprint || designFingerprint(design)
    const clean = designFingerprint(design) === savedFp
    const record = {
      id: uid,
      design,
      baseRevision: 0,
      updatedAt: new Date().toISOString(),
      savedAt: '',
      savedFingerprint: savedFp,
      dirty: true,
    }
    writeDraft(record)
    setBoot({
      uid,
      design,
      state: null,
      savedFingerprint: savedFp,
      savedSlots: clean ? slotFingerprintMap(design) : {},
      recoveredDraft: !clean,
      warning:
        '已把旧草稿另存为新摄影棚；原摄影棚仍保留本机已保存的版本 V' +
        conflict.server.revision +
        '，可在历史里找回',
      conflict: null,
    })
    setScreen({ kind: 'studio' })
    setUrlProject(uid)
  }

  const initialised = useRef(false)
  useEffect(() => {
    if (initialised.current) return
    initialised.current = true
    if (win?.loftIntake && win.loftIntake.items.length) {
      startIntake()
      return
    }
    const project = win?.loftProject || new URLSearchParams(location.search).get('project')
    if (project && /^[a-f0-9]{32}$/.test(project)) {
      openProject(project)
      return
    }
    if (win?.loftStart === 'studio') startPractice()
  }, [])

  const leave = () => {
    if (windowMode) {
      close?.()
      return
    }
    const url = new URL(location.href)
    url.searchParams.delete('home')
    url.searchParams.delete('project')
    history.replaceState(history.state, '', url.href)
    onLeave?.()
    s.showHome('start')
  }

  const backFromStudio = () => {
    if (windowMode) {
      close?.()
      return
    }
    goLanding()
  }

  if (screen.kind === 'studio' && boot && !boot.conflict) {
    return <Studio key={boot.uid} boot={boot} windowMode={windowMode} onExit={backFromStudio} />
  }
  if (screen.kind === 'conflict' && boot?.conflict) {
    const conflict = boot.conflict
    return (
      <div className="loft-root loft-gate" role="alert">
        <div className="loft-gate-card loft-conflict-card">
          <CircleAlert size={28} />
          <h2>本机草稿基于旧版本，尚未载入</h2>
          <p>
            本机已保存 <b>V{conflict.server.revision}</b>，这份草稿从{' '}
            <b>V{conflict.draftBaseRevision}</b> 开始编辑。打开 V{conflict.server.revision}{' '}
            会保留草稿备份，也可以把草稿另存为新摄影棚。
          </p>
          <p className="loft-quiet-line">
            为避免覆盖较新版本，编辑器已暂时锁定，草稿仍完整保留。
          </p>
          <div className="loft-gate-actions">
            <button type="button" className="loft-secondary-btn" onClick={leave}>
              <ArrowLeft size={15} />
              返回入口
            </button>
            <button type="button" className="loft-secondary-btn" onClick={resolveSaveAsNew}>
              <RefreshCw size={15} />
              把草稿另存为新摄影棚
            </button>
            <button type="button" className="loft-primary-btn" onClick={resolveLoadServer}>
              打开已保存的版本 V{conflict.server.revision}
            </button>
          </div>
        </div>
      </div>
    )
  }
  if (screen.kind === 'landing') {
    return (
      <Landing
        windowMode={windowMode}
        seedFile={seedFile}
        onUseSeed={seedFile ? startSeed : undefined}
        onPractice={startPractice}
        onOpen={openProject}
        onNew={newStudio}
        onOpenKit={openKit}
        onClose={leave}
      />
    )
  }
  if (screen.kind === 'loading') {
    const percent =
      progress && progress.total > 0
        ? Math.min(100, Math.round((progress.done / progress.total) * 100))
        : null
    return (
      <div className="loft-root loft-gate" role="status" aria-live="polite">
        <div className="loft-gate-card">
          <LoaderCircle size={28} className="spin" />
          <h2>{progress?.label || screen.label}</h2>
          {percent !== null && (
            <div className="loft-gate-progress" aria-label={'加载进度 ' + percent + '%'}>
              <div className="loft-progress-bar">
                <i style={{ width: percent + '%' }} />
              </div>
              <small>
                {progress?.done} / {progress?.total}
              </small>
            </div>
          )}
          <p>素材只在本机读取，原件保持只读，不会上传到店铺或在线服务；缺项会明确提示。</p>
          <button type="button" className="loft-secondary-btn" onClick={leave}>
            <ArrowLeft size={15} />
            返回
          </button>
        </div>
      </div>
    )
  }
  if (screen.kind !== 'error') return null
  return (
    <div className="loft-root loft-gate" role="alert">
      <div className="loft-gate-card is-error">
        <CircleAlert size={28} />
        <h2>暂时无法打开</h2>
        <p>{screen.message}</p>
        <div className="loft-gate-actions">
          <button type="button" className="loft-secondary-btn" onClick={leave}>
            <ArrowLeft size={15} />
            返回入口
          </button>
          {!windowMode && (
            <button type="button" className="loft-secondary-btn" onClick={goLanding}>
              回到摄影棚入口
            </button>
          )}
          <button
            type="button"
            className="loft-primary-btn"
            onClick={() => {
              retryRef.current()
            }}
          >
            <RefreshCw size={15} />
            重试
          </button>
        </div>
      </div>
    </div>
  )
}

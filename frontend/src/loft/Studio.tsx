import { useEffect, useMemo, useRef, useState } from 'react'
import {
  ArrowLeft,
  Boxes,
  Check,
  CheckCircle2,
  CircleAlert,
  Download,
  FileArchive,
  GalleryHorizontalEnd,
  History,
  ImagePlus,
  LoaderCircle,
  Package,
  PanelLeftClose,
  PanelLeftOpen,
  Pencil,
  Redo2,
  Save,
  ScanEye,
  ShieldCheck,
  Sparkles,
  Undo2,
  X,
} from 'lucide-react'
import { BrandName, StudioMark } from '../StudioMark'
import { activeSlots, FORMAT_LABEL, slotId, slotLabel } from './api'
import { SHAPE_LABEL, SCOPES, productShadeOf, sampleSummary, type Scope } from './state'
import { placement } from './render'
import Stage from './Stage'
import { Sheet, SourceImage, formatTime } from './bits'
import { DeliverPanel, ProductPanel, SceneLibraryPanel } from './Panels'
import { ReviewBoard } from './ReviewBoard'
import { IntentBox } from './IntentBox'
import { SceneVersionPreview } from './SceneVersionPreview'
import type { LoftController } from './useLoft'
import { useLoft } from './useLoft'
import type { LoftBoot } from './boot'

type LeftTab = 'products' | 'library' | 'deliver'
const TABS: { key: LeftTab; label: string; icon: typeof Boxes }[] = [
  { key: 'products', label: '商品', icon: Boxes },
  { key: 'library', label: '场景库', icon: Sparkles },
  { key: 'deliver', label: '交付', icon: Package },
]

export function Studio({
  boot,
  windowMode,
  onExit,
}: {
  boot: LoftBoot
  windowMode?: boolean
  onExit: () => void
}) {
  const c = useLoft(boot)
  const [tab, setTab] = useState<LeftTab>('products')
  const [historyOpen, setHistoryOpen] = useState(false)
  const [scopeOpen, setScopeOpen] = useState(false)
  const [nameDraft, setNameDraft] = useState(c.design.name)
  const sceneInput = useRef<HTMLInputElement>(null)
  const uploadWhich = useRef<'background' | 'overlay'>('background')
  const cancelName = useRef(false)
  const nameError = useRef('')

  useEffect(() => {
    setNameDraft(c.design.name)
  }, [c.design.name])

  useEffect(() => {
    if (!c.error) nameError.current = ''
  }, [c.error])

  const failName = (message: string) => {
    nameError.current = message
    c.reportError(message)
  }

  const clearNameError = () => {
    const previous = nameError.current
    nameError.current = ''
    // 只在当前错误确实是本字段上次的校验提示时清除；保存失败/版本冲突等真实错误保持原样
    if (previous && !c.conflict && c.error === previous) c.dismissError()
  }

  const commitName = (): boolean => {
    if (cancelName.current) {
      cancelName.current = false
      setNameDraft(c.design.name)
      return false
    }
    const trimmed = nameDraft.trim()
    if (!trimmed) {
      failName('摄影棚名称不能为空')
      setNameDraft(c.design.name)
      return false
    }
    if (trimmed.length > 120) {
      failName('摄影棚名称请控制在 120 字以内')
      setNameDraft(c.design.name)
      return false
    }
    if (trimmed !== c.design.name) c.renameDesign(trimmed)
    clearNameError()
    return true
  }

  const triggerUpload = (which: 'background' | 'overlay') => {
    if (c.busy) return
    uploadWhich.current = which
    sceneInput.current?.click()
  }

  const goEdit = () => {
    c.setCenterMode('edit')
  }
  const openReview = () => {
    c.setCenterMode('review')
  }
  const openTab = (next: LeftTab) => {
    setTab(next)
    c.setLeftOpen(true)
  }
  const step = c.centerMode === 'review' ? (c.design.expanded ? 4 : 2) : tab === 'deliver' ? 5 : 1

  const dialogOpen = !!c.pendingScene || !!c.pendingPose || historyOpen || scopeOpen

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.isComposing) return
      const target = event.target as HTMLElement | null
      const typing =
        !!target &&
        (target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.tagName === 'SELECT' ||
          target.isContentEditable)
      const mod = event.metaKey || event.ctrlKey
      const key = event.key.toLowerCase()
      if (mod && key === 's') {
        event.preventDefault()
        if (target?.getAttribute('data-loft-edit')) return
        if (!dialogOpen && !c.busy) void c.saveNow()
        return
      }
      if (mod && key === 'z' && !typing) {
        event.preventDefault()
        if (dialogOpen) return
        if (event.shiftKey) c.redo()
        else c.undo()
        return
      }
      if (mod && key === 'y' && !typing) {
        event.preventDefault()
        if (dialogOpen) return
        c.redo()
        return
      }
      if (event.key === 'Escape') {
        if (scopeOpen) {
          setScopeOpen(false)
          return
        }
        if (historyOpen) {
          setHistoryOpen(false)
          return
        }
        if (c.pendingPose) {
          c.setPendingPose(null)
          return
        }
        if (c.pendingScene) {
          c.setPendingScene(null)
          return
        }
        if (typing) (target as HTMLElement).blur()
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [c, dialogOpen, scopeOpen, historyOpen])

  const current = c.currentView
  const pendingNext = c.pendingScene?.next
  const pendingArtReady =
    !pendingNext ||
    [pendingNext.background, pendingNext.overlay].every((hash) => !hash || !!c.stageArt[hash])
  const displayScene = pendingNext && pendingArtReady ? pendingNext : c.design.scene
  const stageOverride = useMemo(() => {
    if (!current) return undefined
    if (c.pendingPose && c.pendingPose.slot === current.slot) return c.pendingPose.pose
    return current.override
  }, [c.pendingPose, current, c.design.scene])
  const stagePose = useMemo(() => {
    if (!current) return undefined
    return placement(displayScene, current.product, current.format, stageOverride)
  }, [displayScene, current, stageOverride])

  const sample = sampleSummary(c.design)
  const sampleCount = sample.count
  const pendingScene = c.pendingScene
  const pendingPose = c.pendingPose
  const [libraryPreview, setLibraryPreview] = useState<{ key: string; ready: boolean }>({
    key: '',
    ready: false,
  })
  useEffect(() => {
    if (!pendingScene) setLibraryPreview({ key: '', ready: false })
  }, [pendingScene])
  const pendingKit = pendingScene?.library
    ? c.kits.find((kit) => kit.id === pendingScene.library?.id)
    : undefined
  const pendingKitName =
    pendingScene?.library?.name || pendingKit?.name || '已保存场景'
  const libraryPreviewKey =
    pendingScene?.library && current
      ? [
          pendingScene.library.id,
          pendingScene.library.revision,
          current.slot,
          pendingScene.next.background,
          pendingScene.next.overlay ?? '',
          c.design.scene.background,
          c.design.scene.overlay ?? '',
        ].join('|')
      : ''
  const libraryPreviewReady = !pendingScene?.library
    ? true
    : !!libraryPreviewKey && libraryPreview.key === libraryPreviewKey && libraryPreview.ready
  const loadedKitMatchesBound =
    !!c.loadedKit && c.loadedKit.revision === c.design.libraryRevision
  const beforePreviewLabel = c.design.libraryId
    ? loadedKitMatchesBound
      ? '当前版本 · ' +
        (c.sceneDirtyFromLibrary
          ? '已在本机修改（基于 V' + c.design.libraryRevision + '）'
          : (c.loadedKit?.name || '已保存场景') + ' V' + c.design.libraryRevision)
      : '当前版本 · 基于 V' + c.design.libraryRevision
    : '当前版本 · 未绑定场景库'
  const afterPreviewLabel = pendingScene?.library
    ? '目标库版本 · 「' + pendingKitName + '」V' + pendingScene.library.revision
    : ''

  const scopeCounts = useMemo(() => {
    if (!current) return { slot: 1, shape: 0, scene: 0 }
    const views = c.views
    const shape = views.filter(
      (view) => view.product.shape === current.product.shape && view.format === current.format,
    ).length
    const shared = views.filter(
      (view) =>
        view.product.shape === current.product.shape &&
        view.format === current.format &&
        !c.design.overrides[view.slot],
    ).length
    return { slot: 1, shape, scene: shared }
  }, [c.views, c.design.overrides, current])

  const saveText = c.busy
    ? c.busy
    : c.conflict
      ? '版本冲突'
      : c.server && !c.dirty
        ? '已保存 V' + c.server.revision
        : c.dirty
          ? '有未保存的修改'
          : '新草稿 · 未保存到本机'

  return (
    <div className="loft-root loft-studio">
      <header className="loft-top">
        <button
          type="button"
          className="loft-icon-btn loft-back-btn"
          aria-label={windowMode ? '关闭摄影棚' : '返回摄影棚入口'}
          title={windowMode ? '返回工作区' : '返回摄影棚入口'}
          disabled={!!c.busy}
          onClick={onExit}
        >
          <ArrowLeft size={19} />
        </button>
        <button
          type="button"
          className="loft-icon-btn loft-fold-btn"
          aria-label={c.leftOpen ? '收起左栏' : '展开左栏'}
          title={c.leftOpen ? '收起左栏' : '展开左栏'}
          onClick={() => c.setLeftOpen(!c.leftOpen)}
        >
          {c.leftOpen ? <PanelLeftClose size={18} /> : <PanelLeftOpen size={18} />}
        </button>
        <div className="loft-brand compact">
          <StudioMark />
          <BrandName />
        </div>
        <i className="loft-brand-sep" />
        <div className="loft-title-wrap">
          <input
            className="loft-name-input"
            aria-label="摄影棚名称"
            title="摄影棚名称，点击可直接修改"
            value={nameDraft}
            maxLength={120}
            disabled={!!c.busy}
            onChange={(event) => setNameDraft(event.target.value)}
            data-loft-edit="name"
            onBlur={commitName}
            onKeyDown={(event) => {
              if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 's') {
                event.preventDefault()
                event.stopPropagation()
                if (c.busy) return
                if (!commitName()) return
                void c.saveNow()
                return
              }
              if (event.key === 'Enter') event.currentTarget.blur()
              if (event.key === 'Escape') {
                cancelName.current = true
                setNameDraft(c.design.name)
                event.currentTarget.blur()
                event.stopPropagation()
                window.setTimeout(() => {
                  cancelName.current = false
                }, 0)
              }
            }}
          />
          <span className="loft-title-sub">
            {!c.design.products.length
              ? '等待添加商品'
              : c.design.expanded
                ? '整批 ' + c.design.products.length + ' 款 · ' + c.views.length + ' 张'
                : '代表试样 ' + sampleCount + ' 款 · ' + c.views.length + ' 张试拍'}
            {current ? ' · ' + SHAPE_LABEL[current.product.shape] + ' · ' + FORMAT_LABEL[current.format] : ''}
          </span>
        </div>
        <span className={'loft-save-chip' + (c.busy ? ' is-busy' : '') + (c.server && !c.dirty ? ' is-ok' : '') + (c.dirty ? ' is-dirty' : '')} role="status">
          {c.busy ? (
            <LoaderCircle size={13} className="spin" />
          ) : c.conflict ? (
            <CircleAlert size={13} />
          ) : c.server && !c.dirty ? (
            <Check size={13} />
          ) : (
            <Pencil size={13} />
          )}
          {saveText}
        </span>
        <span className="grow" />
        <div className="loft-top-tools">
          <div className="loft-undo-group">
            <button
              type="button"
              className="loft-icon-btn"
              aria-label="撤销画布编辑 ⌘Z"
              title="撤销 ⌘Z"
              disabled={!c.canUndo || !!c.busy}
              onClick={c.undo}
            >
              <Undo2 size={17} />
            </button>
            <button
              type="button"
              className="loft-icon-btn"
              aria-label="重做画布编辑 ⇧⌘Z"
              title="重做 ⇧⌘Z"
              disabled={!c.canRedo || !!c.busy}
              onClick={c.redo}
            >
              <Redo2 size={17} />
            </button>
          </div>
          <button
            type="button"
            className={'loft-tool-btn' + (tab === 'library' && c.leftOpen ? ' is-on' : '')}
            aria-label="打开场景库"
            title="打开场景库：保存或载入布景版本"
            disabled={!!c.busy}
            onClick={() => openTab('library')}
          >
            <Sparkles size={15} />
            场景库
          </button>
          <button
            type="button"
            className="loft-tool-btn"
            aria-label="历史版本与交付包"
            title="历史版本快照、旧交付包重下"
            onClick={() => setHistoryOpen(true)}
          >
            <History size={15} />
            历史
          </button>
          <button
            type="button"
            className="loft-tool-btn"
            aria-label="选范围"
            title="当前修改作用范围"
            disabled={!!c.busy}
            onClick={() => setScopeOpen(true)}
          >
            <ScanEye size={15} />
            选范围
          </button>
          <button
            type="button"
            className={'loft-tool-btn' + (c.centerMode === 'review' ? ' is-on' : '')}
            aria-label={
              c.centerMode === 'review'
                ? '回到编辑画布'
                : (c.design.expanded ? '看成片 ' : '看试样 ') + c.views.length
            }
            title={c.centerMode === 'review' ? '回到编辑画布' : '集中查看成片、定位提醒和审批'}
            disabled={!!c.busy}
            onClick={() => (c.centerMode === 'review' ? goEdit() : openReview())}
          >
            {c.centerMode === 'review' ? <Pencil size={15} /> : <GalleryHorizontalEnd size={15} />}
            {c.centerMode === 'review'
              ? '回到编辑'
              : (c.design.expanded ? '看成片 ' : '看试样 ') + c.views.length}
          </button>
        </div>
        <button
          type="button"
          className="loft-primary-btn loft-save-btn"
          aria-label="保存摄影棚到本机"
          title="保存到本机（⌘S）"
          disabled={!!c.busy}
          onClick={() => void c.saveNow()}
        >
          {c.busy ? <LoaderCircle size={15} className="spin" /> : <Save size={15} />}
          <span className="loft-save-text">保存</span>
        </button>
      </header>

      {c.startupWarning && (
        <div className="loft-warning-bar" role="status">
          <CircleAlert size={16} />
          <span>{c.startupWarning}</span>
          <button
            type="button"
            className="loft-small-btn"
            aria-label="关闭素材提示"
            onClick={c.dismissStartupWarning}
          >
            知道了
          </button>
        </div>
      )}

      <div className="loft-body">
        {c.leftOpen && (
          <aside className="loft-left" aria-label="摄影棚侧栏">
            <div className="loft-left-head">
              <nav className="loft-left-tabs" aria-label="侧栏内容">
                {TABS.map((item) => {
                  const Icon = item.icon
                  return (
                    <button
                      type="button"
                      key={item.key}
                      aria-pressed={tab === item.key}
                      onClick={() => setTab(item.key)}
                    >
                      <Icon size={15} />
                      {item.label}
                    </button>
                  )
                })}
              </nav>
            </div>
            <div className="loft-left-body">
              {tab === 'products' && <ProductPanel c={c} />}
              {tab === 'library' && <SceneLibraryPanel c={c} />}
              {tab === 'deliver' && <DeliverPanel c={c} onGoReview={openReview} />}
            </div>
          </aside>
        )}

        <main
          className={'loft-center' + (c.centerMode === 'review' ? ' is-review' : '')}
          aria-label={c.centerMode === 'review' ? '成片审稿区' : '摄影棚编辑画布'}
        >
          {c.centerMode === 'review' ? (
            <ReviewBoard
              c={c}
              onEdit={() => {
                c.setCenterMode('edit')
              }}
              onDeliver={() => openTab('deliver')}
            />
          ) : !current ? (
            <div className="loft-empty-center loft-empty-scene">
              {displayScene.background ? (
                <figure className="loft-empty-preview">
                  <SourceImage hash={displayScene.background} alt="空景照片" fit="contain" />
                </figure>
              ) : (
                <span className="loft-empty-art">
                  <ImagePlus size={30} />
                </span>
              )}
              <div className="loft-empty-copy">
                <h2>{displayScene.background ? '空景照片已载入' : '先选择一张空景照片'}</h2>
                <p>
                  {displayScene.background
                    ? '再添加商品，就能在这张空景上开始试拍。'
                    : '选择空景后，再添加商品开始试拍。'}
                </p>
                <div className="loft-empty-actions">
                  {displayScene.background ? (
                    <button
                      type="button"
                      className="loft-primary-btn"
                      onClick={() => openTab('products')}
                    >
                      <ImagePlus size={16} />
                      添加商品
                    </button>
                  ) : (
                    <>
                      <button
                        type="button"
                        className="loft-primary-btn"
                        onClick={() => {
                          uploadWhich.current = 'background'
                          sceneInput.current?.click()
                        }}
                      >
                        <ImagePlus size={16} />
                        选择空景照片
                      </button>
                      <button
                        type="button"
                        className="loft-secondary-btn"
                        onClick={() => openTab('products')}
                      >
                        添加商品
                      </button>
                    </>
                  )}
                </div>
              </div>
            </div>
          ) : !c.artReady ? (
            <div className="loft-art-loading" role="status">
              {c.artError ? (
                <>
                  <CircleAlert size={24} />
                  <h3>素材载入失败</h3>
                  <p>{c.artError}</p>
                  <button type="button" className="loft-secondary-btn" onClick={c.artRetry}>
                    重新载入素材
                  </button>
                </>
              ) : (
                <>
                  <LoaderCircle size={24} className="spin" />
                  <p>正在载入空景、前景与商品素材…</p>
                </>
              )}
            </div>
          ) : (
            <div className="loft-stage-host">
              <Stage
                scene={displayScene}
                product={current.product}
                format={current.format}
                art={c.stageArt}
                pose={stagePose || { x: 0.5, y: 0, s: 0.5 }}
                onScene={(next) => c.requestSceneChange(next, { title: '应用到共享布景' })}
                onPose={(next) => c.editPose(next, c.scope)}
                onProtect={(rect) => c.updateProtect(current.product.id, rect)}
                onShape={(shape) => c.updateShape(current.product.id, shape)}
                onFormat={(format) => c.setSelectedSlot(slotId(current.product.id, format))}
                onUpload={triggerUpload}
                productShade={productShadeOf(c.design, current.slot)}
                onProductShade={c.editProductShade}
                disabled={!!c.busy || dialogOpen}
              />
            </div>
          )}
        </main>
      </div>

      <input
        ref={sceneInput}
        hidden
        type="file"
        accept="image/png,image/jpeg,image/webp"
        aria-label="选择空景照片或前景素材"
        onChange={(event) => {
          const file = event.target.files?.[0]
          event.target.value = ''
          if (file) void c.uploadSceneAsset(uploadWhich.current, file)
        }}
      />

      <footer className="loft-bottom">
        <ol className="loft-flow" aria-label="摄影棚流程">
          <li>
            <button
              type="button"
              aria-current={step === 1 ? 'step' : undefined}
              aria-label="布景与摆放：空景、光影、台面与三类外形"
              title="布景与摆放：空景、光影、台面与三类外形"
              disabled={!!c.busy}
              onClick={() => {
                openTab('products')
                goEdit()
              }}
            >
              <i>1</i>
              <span>
                <b>
                  <span className="loft-step-full">布景与摆放</span>
                  <span className="loft-step-short">布景</span>
                </b>
                <small>空景、光影、台面与三类外形</small>
              </span>
            </button>
          </li>
          <li>
            <button
              type="button"
              aria-current={step === 2 ? 'step' : undefined}
              aria-label={
                !c.design.products.length
                  ? '试拍（请先添加商品）'
                  : (c.design.expanded ? '整批成片 ' : '试拍 ') +
                    c.views.length +
                    ' 张，已通过 ' +
                    c.approvedCount +
                    ' 张'
              }
              title={
                !c.design.products.length
                  ? '请先添加商品'
                  : (c.design.expanded ? '整批成片 ' : '试拍 ') +
                    c.views.length +
                    ' 张，已通过 ' +
                    c.approvedCount +
                    ' 张'
              }
              disabled={!!c.busy || !c.design.products.length}
              onClick={openReview}
            >
              <i>2</i>
              <span>
                <b>
                  <span className="loft-step-full">
                    {c.design.products.length
                      ? c.design.expanded
                        ? '整批成片'
                        : '试拍 ' + c.views.length + ' 张'
                      : '试拍'}
                  </span>
                  <span className="loft-step-short">{c.design.expanded ? '成片' : '试拍'}</span>
                </b>
                <small>
                  {c.design.products.length
                    ? c.views.length + ' 张 · 已通过 ' + c.approvedCount + ' 张'
                    : ''}
                </small>
              </span>
            </button>
          </li>
          <li>
            <button
              type="button"
              aria-label="确认试样并展开全部商品"
              title={c.design.expanded ? '已确认试样' : '确认试样后展开整批画面'}
              disabled={!!c.busy || c.design.expanded || !c.design.products.length || !sampleCount || !c.views.length}
              onClick={c.confirmSample}
            >
              <i>{c.design.expanded ? <Check size={13} /> : 3}</i>
              <span>
                <b>
                  <span className="loft-step-full">确认试样</span>
                  <span className="loft-step-short">确认</span>
                </b>
                <small>
                  {c.design.expanded
                    ? '已展开全部 ' + c.design.products.length + ' 款'
                    : !c.design.products.length
                      ? '请先添加商品'
                      : !sample.count
                        ? '请先选择 1~3 款代表试样'
                        : sample.remaining
                        ? '展开其余 ' +
                          sample.remaining +
                          ' 款 · 共 ' +
                          c.design.products.length * 2 +
                          ' 张'
                        : '确认试样 · 全部 ' +
                          c.design.products.length +
                          ' 款共 ' +
                          c.design.products.length * 2 +
                          ' 张'}
                </small>
              </span>
            </button>
          </li>
          <li>
            <button
              type="button"
              aria-current={step === 4 ? 'step' : undefined}
              aria-label={
                !c.design.products.length
                  ? '审批成片（请先添加商品）'
                  : '审批成片 ' + c.approvedCount + ' / ' + c.views.length + ' 已通过'
              }
              title={
                !c.design.products.length
                  ? '请先添加商品'
                  : '审批成片 ' + c.approvedCount + ' / ' + c.views.length + ' 已通过'
              }
              disabled={!!c.busy || !c.design.products.length}
              onClick={openReview}
            >
              <i>4</i>
              <span>
                <b>
                  <span className="loft-step-full">审批成片</span>
                  <span className="loft-step-short">审批</span>
                </b>
                <small>
                  {c.design.products.length
                    ? c.approvedCount + ' / ' + c.views.length + ' 已通过'
                    : ''}
                </small>
              </span>
            </button>
          </li>
          <li>
            <button
              type="button"
              aria-current={step === 5 ? 'step' : undefined}
              aria-label="打包交付：完整包与单张补发"
              title="打包交付：完整包与单张补发"
              disabled={!!c.busy}
              onClick={() => openTab('deliver')}
            >
              <i>5</i>
              <span>
                <b>
                  <span className="loft-step-full">打包交付</span>
                  <span className="loft-step-short">打包</span>
                </b>
                <small>
                  {c.server?.last
                    ? '已保存 V' + c.server.last.version + ' 交付包'
                    : '完整包与单张补发'}
                </small>
              </span>
            </button>
          </li>
        </ol>
        <IntentBox c={c} />
      </footer>

      {c.conflict && (
        <div className="loft-alert is-conflict" role="alert">
          <CircleAlert size={17} />
          <div className="grow">
            <b>摄影棚已在其他窗口保存了新版本</b>
            <span>你的修改仍完整保留在本机草稿里，请先核对再决定。</span>
          </div>
          <button
            type="button"
            className="loft-small-btn"
            disabled={!!c.busy}
            onClick={() => void c.reloadServer()}
          >
            打开已保存的版本
          </button>
          <button
            type="button"
            className="loft-small-btn is-primary"
            disabled={!!c.busy}
            onClick={() => void c.overwriteWithLocal()}
          >
            用本机草稿保存为新版本
          </button>
        </div>
      )}
      {c.error && (
        <div className="loft-alert is-error" role="alert">
          <CircleAlert size={17} />
          <span className="grow">{c.error}</span>
          <button type="button" className="loft-small-btn" onClick={c.dismissError}>
            知道了
          </button>
        </div>
      )}
      {c.notice && !c.error && (
        <div className="loft-toast" role="status">
          <CheckCircle2 size={15} />
          <span>{c.notice}</span>
          <button type="button" aria-label="关闭提示" onClick={c.dismissNotice}>
            <X size={14} />
          </button>
        </div>
      )}

      {(pendingScene || pendingPose) && (
        <Sheet
          title={pendingScene ? pendingScene.title : pendingPose?.scope === 'shape' ? '确认同类商品调整' : '确认整套场景调整'}
          subtitle={
            pendingScene
              ? pendingScene.summary
              : pendingPose
                ? pendingPose.summary + '：先确认受影响范围，再一次应用'
                : ''
          }
          close={() => {
            if (pendingPose) c.setPendingPose(null)
            if (pendingScene) c.setPendingScene(null)
            setLibraryPreview({ key: '', ready: false })
          }}
          footer={
            <>
              <span className="loft-quiet-line">
                应用后可以随时用撤销（⌘Z）恢复
              </span>
              <span className="grow" />
              <button
                type="button"
                className="loft-secondary-btn"
                onClick={() => {
                  if (pendingPose) c.setPendingPose(null)
                  if (pendingScene) c.setPendingScene(null)
                  setLibraryPreview({ key: '', ready: false })
                }}
              >
                取消，不改动
              </button>
              <button
                type="button"
                className="loft-primary-btn"
                disabled={!!c.busy || (!!pendingScene?.library && !libraryPreviewReady)}
                onClick={() => {
                  if (pendingPose) c.confirmPendingPose()
                  if (pendingScene) c.confirmPendingScene()
                }}
              >
                <Check size={15} />
                {pendingScene
                  ? '确认应用共享布景'
                  : '确认应用到 ' + (pendingPose?.changed.length || 0) + ' 张'}
              </button>
            </>
          }
        >
          {pendingScene && (
            <>
              <div className="loft-impact-fields">
                <span className="loft-impact-label">布景改动</span>
                {pendingScene.fields.map((field) => (
                  <span key={field} className="loft-changed-chip">
                    {field}
                  </span>
                ))}
              </div>
              {pendingScene.library && (
                <p className="loft-tip">
                  将从场景库载入「{pendingKitName}」V{pendingScene.library.revision} 的布景；只替换共享布景，商品、单张位置与单张阴影保留。
                </p>
              )}
              {pendingScene.library && !current && (
                <p className="loft-tip" role="status">
                  当前摄影棚还没有商品，无法生成前后对照。请先添加商品，再切换场景库版本。
                </p>
              )}
              {pendingScene.library && current && (
                <SceneVersionPreview
                  key={libraryPreviewKey}
                  before={c.design.scene}
                  after={pendingScene.next}
                  product={current.product}
                  format={current.format}
                  override={current.override}
                  productShade={productShadeOf(c.design, current.slot)}
                  availableArt={c.stageArt}
                  beforeLabel={beforePreviewLabel}
                  afterLabel={afterPreviewLabel}
                  onStatusChange={(ready) =>
                    setLibraryPreview({ key: libraryPreviewKey, ready })
                  }
                />
              )}
              <ImpactLists
                c={c}
                changed={pendingScene.changed.map((view) => view.slot)}
                kept={pendingScene.kept.map((view) => view.slot)}
              />
            </>
          )}
          {pendingPose && (
            <>
              <div className="loft-impact-fields">
                <span className="loft-impact-label">作用范围</span>
                <span className="loft-changed-chip">
                  {SCOPES.find((item) => item.key === pendingPose.scope)?.label}
                </span>
                <span className="loft-note-chip">只调整摆放姿势</span>
              </div>
              <ImpactLists c={c} changed={pendingPose.changed} kept={pendingPose.kept} />
              <p className="loft-tip">
                选「只改这张」时只影响当前画幅；「同类商品」会同步同外形的同画幅画面；「整套场景」修改共享默认姿势，已有单张调整的画面保留。
              </p>
            </>
          )}
        </Sheet>
      )}

      {historyOpen && <HistoryPanel c={c} close={() => setHistoryOpen(false)} />}

      {scopeOpen && (
        <Sheet
          title="选择修改作用范围"
          subtitle="默认只改当前一张画面；扩大范围前会先列出受影响与保留的画面"
          close={() => setScopeOpen(false)}
          footer={
            <>
              <span className="loft-quiet-line">
                当前：{current ? current.product.name + ' · ' + FORMAT_LABEL[current.format] : '未选择画面'}
              </span>
              <span className="grow" />
              <button type="button" className="loft-primary-btn" onClick={() => setScopeOpen(false)}>
                完成
              </button>
            </>
          }
        >
          <div className="loft-scope-options" role="radiogroup" aria-label="修改作用范围">
            {SCOPES.map((item) => {
              const count = scopeCounts[item.key as Scope]
              return (
                <button
                  type="button"
                  key={item.key}
                  role="radio"
                  aria-checked={c.scope === item.key}
                  className={'loft-scope-option' + (c.scope === item.key ? ' is-on' : '')}
                  onClick={() => c.setScope(item.key)}
                >
                  <span className="loft-scope-radio" aria-hidden="true" />
                  <span>
                    <b>{item.label}</b>
                    <small>{item.hint}</small>
                    <em>
                      当前选择下将影响 {count} 张 / 共 {c.views.length} 张
                    </em>
                  </span>
                </button>
              )
            })}
          </div>
          <p className="loft-tip">
            指令解析与拖拽姿势共用同一个范围；共享布景（光向、前景、台面、留白）的修改会先列出全部受影响画面，单张调整（保护区、单张姿势）只影响当前商品。
          </p>
        </Sheet>
      )}
    </div>
  )
}

function ImpactLists({
  c,
  changed,
  kept,
}: {
  c: LoftController
  changed: string[]
  kept: string[]
}) {
  return (
    <div className="loft-impact-grid">
      <section className="loft-impact-col is-changed">
        <div className="loft-impact-head">
          <b>将变动 {changed.length} 张</b>
          <span>需要重新生成并复审</span>
        </div>
        {changed.length ? (
          <ul>
            {changed.map((slot) => (
              <li key={slot}>{slotLabel(slot, c.design)}</li>
            ))}
          </ul>
        ) : (
          <p className="loft-quiet-line">没有画面会被改动</p>
        )}
      </section>
      <section className="loft-impact-col">
        <div className="loft-impact-head">
          <b>保留 {kept.length} 张</b>
          <span>原位置、原成片与审批保持不变</span>
        </div>
        {kept.length ? (
          <ul>
            {kept.map((slot) => (
              <li key={slot}>{slotLabel(slot, c.design)}</li>
            ))}
          </ul>
        ) : (
          <p className="loft-quiet-line">没有画面被保留</p>
        )}
      </section>
    </div>
  )
}

function HistoryPanel({ c, close }: { c: LoftController; close: () => void }) {
  const [tab, setTab] = useState<'versions' | 'packs'>('versions')
  const [snapshot, setSnapshot] = useState<{
    revision: number
    loading: boolean
    error: string
    data?: Awaited<ReturnType<LoftController['loadVersion']>>
  } | null>(null)
  const maxRevision = c.server?.revision ?? 0
  const revisions = Array.from({ length: Math.min(maxRevision, 12) }, (_, i) => maxRevision - i)

  useEffect(() => {
    if (tab === 'packs') void c.refreshPacks()
  }, [tab, c.refreshPacks])

  const openVersion = async (revision: number) => {
    setSnapshot({ revision, loading: true, error: '' })
    const data = await c.loadVersion(revision)
    if (data) setSnapshot({ revision, loading: false, error: '', data })
    else setSnapshot({ revision, loading: false, error: '读取这个版本失败，请稍后重试' })
  }

  const packs = useMemo(() => {
    const list = [...c.packs]
    if (c.server?.last && !list.some((pack) => pack.id === c.server!.last!.id))
      list.unshift(c.server.last)
    return list
  }, [c.packs, c.server?.last])

  return (
    <Sheet
      title="历史版本与交付包"
      subtitle="历史版本保存在本机记录里；载入快照只会成为新草稿，不会改动旧版本与旧包"
      close={close}
      wide
      footer={
        <button type="button" className="loft-secondary-btn" onClick={close}>
          关闭
        </button>
      }
    >
      <div className="loft-history-tabs" role="tablist" aria-label="历史内容">
        <button
          type="button"
          role="tab"
          aria-selected={tab === 'versions'}
          onClick={() => setTab('versions')}
        >
          <History size={15} />
          版本快照
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={tab === 'packs'}
          onClick={() => setTab('packs')}
        >
          <FileArchive size={15} />
          交付包 {packs.length}
        </button>
        <span className="grow" />
        <span className="loft-quiet-line">
          可撤销 {c.hist.past.length} 步 · 可重做 {c.hist.future.length} 步
        </span>
      </div>

      {tab === 'versions' ? (
        !maxRevision ? (
          <div className="loft-empty small">
            <History size={24} />
            <h3>还没有保存过的版本</h3>
            <p>点右上角「保存」后，每次保存、复审和打包都会留下可回看的快照。当前编辑也保存在本机草稿里，刷新可找回。</p>
          </div>
        ) : (
          <div className="loft-history-layout">
            <ol className="loft-version-list" aria-label="版本列表">
              {revisions.map((revision) => (
                <li key={revision}>
                  <button
                    type="button"
                    aria-pressed={snapshot?.revision === revision}
                    disabled={!!c.busy}
                    onClick={() => void openVersion(revision)}
                  >
                    <b>V{revision}</b>
                    <small>
                      {revision === maxRevision ? '当前最新 · ' : ''}
                      {revision === maxRevision && c.server ? formatTime(c.server.updated) : '保存快照'}
                    </small>
                  </button>
                </li>
              ))}
            </ol>
            <div className="loft-version-detail">
              {!snapshot ? (
                <div className="loft-quiet-line">
                  <History size={15} />
                  选择左侧版本查看快照内容
                </div>
              ) : snapshot.loading ? (
                <div className="loft-quiet-line" role="status">
                  <LoaderCircle size={15} className="spin" />
                  正在读取 V{snapshot.revision} 快照…
                </div>
              ) : snapshot.error || !snapshot.data ? (
                <div className="loft-inline-alert" role="alert">
                  <span>{snapshot.error || '读取失败'}</span>
                  <button type="button" onClick={() => void openVersion(snapshot.revision)}>
                    重试
                  </button>
                </div>
              ) : (
                <SnapshotDetail
                  c={c}
                  revision={snapshot.revision}
                  state={snapshot.data}
                  onRestore={() => {
                    if (snapshot.data) c.restoreVersion(snapshot.data, snapshot.revision)
                    close()
                  }}
                />
              )}
            </div>
          </div>
        )
      ) : !packs.length ? (
        <div className="loft-empty small">
          <FileArchive size={24} />
          <h3>还没有交付包</h3>
          <p>完成全部审批后，在左侧「交付」保存完整包；之后每次改图可以只补发变化画面。</p>
        </div>
      ) : (
        <ul className="loft-pack-history">
          {packs.map((pack) => (
            <li key={pack.id}>
              <span className={'loft-mode-badge' + (pack.mode === 'full' ? ' is-full' : '')}>
                {pack.mode === 'full' ? '完整包' : '补发包'}
              </span>
              <div className="loft-pack-row-text">
                <b>V{pack.version} · {formatTime(pack.time)}</b>
                <small>
                  本包 {pack.mode === 'full' ? Object.keys(pack.files).length : pack.changed.length} 张 · 变化 {pack.changed.length}
                  {pack.removed.length ? ' · 移除 ' + pack.removed.length : ''} · 含 CSV 清单与替换说明
                </small>
              </div>
              <span className="grow" />
              <button
                type="button"
                className="loft-small-btn"
                disabled={!!c.busy}
                onClick={() => void c.downloadPack(pack)}
                aria-label={'重新下载 V' + pack.version + ' 交付包'}
              >
                <Download size={14} />
                重新下载 ZIP
              </button>
            </li>
          ))}
        </ul>
      )}
    </Sheet>
  )
}

function SnapshotDetail({
  c,
  revision,
  state,
  onRestore,
}: {
  c: LoftController
  revision: number
  state: {
    revision: number
    updated: string
    design: LoftBoot['design']
    approved: Record<string, string>
  }
  onRestore: () => void
}) {
  const views = activeSlots(state.design)
  const approved = views.filter((view) => !!state.approved[view.slot]).length
  const isCurrent = revision === c.server?.revision
  const [confirmRestore, setConfirmRestore] = useState(false)
  useEffect(() => {
    setConfirmRestore(false)
  }, [revision])
  return (
    <div className="loft-snapshot">
      <div className="loft-snapshot-head">
        <h3>V{revision} 快照</h3>
        {isCurrent && <span className="loft-count-pill">当前最新</span>}
        <span className="loft-quiet-line">{formatTime(state.updated)}</span>
      </div>
      <dl className="loft-slot-facts">
        <div>
          <dt>摄影棚</dt>
          <dd>{state.design.name}</dd>
        </div>
        <div>
          <dt>商品</dt>
          <dd>
            {state.design.products.length} 款 · {state.design.expanded ? '已展开整批' : '试拍阶段'}
          </dd>
        </div>
        <div>
          <dt>画面与审批</dt>
          <dd>
            共 {views.length} 张 · 已通过 {approved} 张
          </dd>
        </div>
        <div>
          <dt>布景</dt>
          <dd>
            光向 {state.design.scene.light < -0.15 ? '左侧' : state.design.scene.light > 0.15 ? '右侧' : '正面'} · 阴影强度{' '}
            {Math.round(state.design.scene.shade * 100)}% · 前景{' '}
            {state.design.scene.overlay ? '已放入素材' : '未放入'}
          </dd>
        </div>
        <div>
          <dt>场景库</dt>
          <dd>
            {state.design.libraryId
              ? '绑定 V' + state.design.libraryRevision
              : '未绑定场景库'}
          </dd>
        </div>
      </dl>
      <p className="loft-tip">
        快照只读展示。载入为草稿后，当前编辑会变成未保存修改；保存时生成新版本，旧版本仍可在这里找回。
      </p>
      {confirmRestore ? (
        <div className="loft-inline-alert" role="alert">
          <span>
            当前有未保存的修改。载入 V{revision} 会丢弃这些修改并重置撤销记录，已保存的版本仍保留。
          </span>
          <button type="button" disabled={!!c.busy} onClick={() => setConfirmRestore(false)}>
            取消
          </button>
          <button type="button" disabled={!!c.busy} onClick={onRestore}>
            放弃未保存修改并载入 V{revision}
          </button>
        </div>
      ) : (
        <button
          type="button"
          className="loft-primary-btn"
          disabled={!!c.busy}
          onClick={() => {
            if (c.dirty) setConfirmRestore(true)
            else onRestore()
          }}
        >
          <ShieldCheck size={15} />
          载入 V{revision} 为草稿
        </button>
      )}
    </div>
  )
}

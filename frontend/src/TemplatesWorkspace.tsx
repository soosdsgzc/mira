import { useEffect, useMemo, useRef, useState, type ChangeEvent } from 'react'
import {
  Archive,
  ArchiveRestore,
  BadgePercent,
  ArrowLeft,
  Check,
  Copy,
  Download,
  FolderOpen,
  ImagePlus,
  Images,
  Layers,
  LoaderCircle,
  Pencil,
  Plus,
  RefreshCw,
  Search,
  Trash2,
  Upload,
  X,
} from 'lucide-react'
import { api, getBlob } from './api'
import { nextId, stage } from './desk'
import { errMsg } from './studio'
import type { DeskProps } from './DeskWindows'
import { useModalFocus } from './SelectionWorkspace'
import { DeskDialog, DeskHeader } from './DeskUI'
import {
  RATIOS,
  cloneBoard,
  cloneDraft,
  fillSchema,
  formatBytes,
  initialBoardFromTemplate,
  newTemplateItem,
  ratioLabels,
  roleLabels,
  TemplateDraftWriter,
  saveSelectionExport,
  templateApi,
  templateErrorHint,
  veilSchema,
  type DraftProduct,
  type DraftSummary,
  type LibraryImport,
  type LibraryItem,
  type RatioKey,
  type Role,
  type SelectionExport,
  type SelectionSummary,
  type TemplateBoard,
  type TemplateDetail,
  type TemplateDraft,
  type TemplateDraftRecord,
  type TemplateItem,
  type TemplateSummary,
  type TemplateSnapshot,
} from './templates'
import { Base64Image, ApiImage } from './TemplateMedia'
import SaveTemplateDialog from './SaveTemplateDialog'
import './workspace-templates.css'

type PickerMode = 'append' | 'replace' | 'cross'
type ConfirmAction =
  | { kind: 'remove' }
  | { kind: 'restore' }
  | { kind: 'changeTemplate'; templateId: string }

const fieldsForProfile = (profile?: { name?: string; features?: string }) => ({
  product_name: profile?.name || '',
  selling_point: profile?.features || '',
  price: '',
  sku_id: '',
})

const EXAMPLE_DRAFT_NAME = '三款新品 · 主图试排'
const EXAMPLE_TEMPLATE_BY_NAME: Record<string, string> = {
  '冰蓝香氛': 'builtin-editorial',
  '暖光白瓶': 'builtin-linen',
  '水影白瓶': 'builtin-glacier',
}
function exampleTemplateFor(asset: { product_name: string; name: string }): string {
  if (EXAMPLE_TEMPLATE_BY_NAME[asset.product_name]) return EXAMPLE_TEMPLATE_BY_NAME[asset.product_name]
  if (asset.product_name.includes('冰蓝') || asset.name.includes('冰蓝')) return 'builtin-editorial'
  if (asset.product_name.includes('暖光') || asset.name.includes('暖光')) return 'builtin-linen'
  if (asset.product_name.includes('水影') || asset.name.includes('水影')) return 'builtin-glacier'
  return 'builtin-editorial'
}
type ExampleInput = {
  media_key: string
  media_name: string
  sku_id: string
  product_name: string
  selling_point: string
  price: string
  origin: DraftProduct['origin']
}

function productBase(
  media: { key: string; width?: number | null; height?: number | null; name?: string },
  name: string,
  templateId: string,
  snapshot: TemplateSnapshot,
  channels: RatioKey[],
  origin: DraftProduct['origin'],
): DraftProduct {
  const boards: Record<string, TemplateBoard> = {}
  for (const channel of channels) boards[channel] = initialBoardFromTemplate(snapshot, channel)
  return {
    id: nextId(),
    sku_id: '',
    product_name: '',
    selling_point: '',
    price: '',
    media_key: media.key,
    media_name: media.name || name,
    media_width: media.width ?? null,
    media_height: media.height ?? null,
    origin,
    template_id: templateId,
    boards,
  }
}

function LazyThumb({ item, alt }: { item: LibraryItem; alt: string }) {
  const [visible, setVisible] = useState(false)
  const ref = useRef<HTMLSpanElement>(null)
  useEffect(() => {
    if (typeof IntersectionObserver === 'undefined') {
      setVisible(true)
      return
    }
    const el = ref.current
    if (!el) return
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) {
          setVisible(true)
          observer.disconnect()
        }
      },
      { rootMargin: '180px' },
    )
    observer.observe(el)
    return () => observer.disconnect()
  }, [])
  return (
    <span ref={ref} className="tw-library-cover">
      {visible ? (
        <ApiImage url={item.thumbnail_url} alt={alt} />
      ) : (
        <span className="tw-thumb-placeholder" aria-hidden="true" />
      )}
    </span>
  )
}

function PickerOverlay({
  mode,
  templates,
  projectId,
  close,
  onImported,
  onProjectAssets,
  onTemplateDraft,
}: {
  mode: PickerMode
  templates: TemplateSummary[]
  projectId?: string
  close: () => void
  onImported: (imports: LibraryImport[], mode: PickerMode) => Promise<void>
  onProjectAssets?: (items: LibraryItem[]) => Promise<void>
  onTemplateDraft?: (templateId: string, imports: LibraryImport[]) => Promise<void>
}) {
  const [items, setItems] = useState<LibraryItem[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [query, setQuery] = useState('')
  const [selected, setSelected] = useState<Map<string, LibraryItem>>(new Map())
  const [busy, setBusy] = useState(false)
  const [templateId, setTemplateId] = useState(
    () => templates.find((t) => !t.builtin && !t.archived)?.id ?? templates.find((t) => !t.archived)?.id ?? '',
  )
  const pickerRef = useRef<HTMLDivElement>(null)
  useModalFocus(pickerRef)
  useEffect(() => {
    if (templates.length && !templates.some((t) => t.id === templateId && !t.archived)) {
      setTemplateId(
        templates.find((t) => !t.builtin && !t.archived)?.id ??
          templates.find((t) => !t.archived)?.id ??
          '',
      )
    }
  }, [templates, templateId])
  useEffect(() => {
    function escape(e: KeyboardEvent) {
      if (e.key === 'Escape' && !busy) {
        e.preventDefault()
        e.stopPropagation()
        close()
      }
    }
    window.addEventListener('keydown', escape, true)
    return () => window.removeEventListener('keydown', escape, true)
  }, [busy, close])
  useEffect(() => {
    let live = true
    setLoading(true)
    templateApi
      .library()
      .then((res) => {
        if (!live) return
        setItems(res.items)
        setLoading(false)
      })
      .catch((e) => {
        if (!live) return
        setError(templateErrorHint(e))
        setLoading(false)
      })
    return () => {
      live = false
    }
  }, [])
  const keyOf = (it: LibraryItem) => `${it.project_id}:${it.source_type}:${it.source_id}`
  const filtered = useMemo(() => {
    const term = query.trim().toLowerCase()
    return term
      ? items.filter((it) =>
          (it.project_name + ' ' + it.name + ' ' + it.title + ' ' + it.subtitle + ' ' + it.version_code + ' ' + it.kind + ' ' + it.source_type)
            .toLowerCase()
            .includes(term),
        )
      : items
  }, [items, query])
  const chosen = Array.from(selected.values())
  const activeTemplates = templates.filter((t) => !t.archived)
  function toggle(item: LibraryItem) {
    const key = keyOf(item)
    setSelected((old) => {
      const next = new Map(old)
      if (next.has(key)) next.delete(key)
      else next.set(key, item)
      return next
    })
  }
  async function importChosen() {
    const imports: LibraryImport[] = []
    for (const item of chosen) {
      imports.push(
        await templateApi.importLibrary({
          project_id: item.project_id,
          source_type: item.source_type,
          source_id: item.source_id,
        }),
      )
    }
    return imports
  }
  async function run(action: () => Promise<void>) {
    if (busy) return
    setBusy(true)
    setError('')
    try {
      await action()
    } catch (e) {
      setError(templateErrorHint(e))
    } finally {
      setBusy(false)
    }
  }
  const title =
    mode === 'cross'
      ? '跨项目选图'
      : mode === 'replace'
        ? '从项目素材库替换当前商品图片'
        : '从项目素材库添加新品图片'
  return (
    <div
      ref={pickerRef}
      className="tw-overlay"
      role="dialog"
      aria-modal="true"
      aria-label={title}
      tabIndex={-1}
      onKeyDown={(e) => {
        if (e.key === 'Escape') {
          e.preventDefault()
          e.stopPropagation()
          close()
        }
      }}
    >
      <div className="tw-overlay-card">
        <header className="tw-overlay-head">
          <h3>{title}</h3>
          <div className="grow" />
          <button aria-label="关闭素材库" className="btn icon" onClick={close} disabled={busy}>
            <X size={17} />
          </button>
        </header>
        <div className="tw-overlay-tools">
          <label className="tw-search">
            <Search size={16} />
            <input
              type="search"
              aria-label="搜索素材库"
              placeholder="搜索项目、原图或历史成片"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
            />
          </label>
          <small>从其他项目选图和历史成片，原项目不会改动。</small>
        </div>
        {mode === 'cross' && activeTemplates.length > 0 && (
          <div className="tw-overlay-template">
            <label className="tw-field inline">
              <span>用于这批图片的样板</span>
              <select
                aria-label="选择用于这批图片的样板"
                value={templateId}
                onChange={(e) => setTemplateId(e.target.value)}
                disabled={busy}
              >
                {activeTemplates.map((t) => (
                  <option value={t.id} key={t.id}>
                    {t.builtin ? '内置 · ' : ''}
                    {t.name}
                  </option>
                ))}
              </select>
            </label>
          </div>
        )}
        <div className="tw-overlay-list">
          {loading ? (
            <p role="status" className="tw-muted">
              <LoaderCircle className="spin" size={16} /> 正在读取本机素材库…
            </p>
          ) : error && !items.length ? (
            <p className="tw-error" role="alert">
              {error}
            </p>
          ) : !filtered.length ? (
            <p className="tw-muted">没有找到匹配的原图或历史成片。</p>
          ) : (
            <div className="tw-library-grid">
              {filtered.map((item) => {
                const key = keyOf(item)
                const checked = selected.has(key)
                return (
                  <label className={'tw-library-item' + (checked ? ' on' : '')} key={key}>
                    <input
                      type="checkbox"
                      aria-label={`选择 ${item.project_name} ${item.title} ${item.subtitle}`}
                      title={`${item.title} · ${item.subtitle}`}
                      checked={checked}
                      onChange={() => toggle(item)}
                      disabled={busy}
                    />
                    <LazyThumb item={item} alt={`${item.project_name} ${item.title}`} />
                    <strong className="truncate" title={`${item.title} · ${item.subtitle}`}>
                      {item.title}
                    </strong>
                    <small className="truncate" title={item.subtitle}>
                      {item.subtitle}
                    </small>
                    <small>
                      {item.source_type === 'asset' ? '原图' : '历史成片'} · {item.width}×{item.height}
                    </small>
                  </label>
                )
              })}
            </div>
          )}
        </div>
        {error && items.length > 0 && (
          <p className="tw-error" role="alert">
            {error}
          </p>
        )}
        <footer className="tw-overlay-foot">
          <span className="tw-muted">已选 {chosen.length} 张</span>
          <div className="grow" />
          <button className="btn bevel" onClick={close} disabled={busy}>
            取消
          </button>
          {mode === 'cross' ? (
            <>
              {projectId && onProjectAssets && (
                <button
                  className="btn bevel"
                  disabled={!chosen.length || busy}
                  onClick={() =>
                    void run(async () => {
                      await onProjectAssets(chosen)
                      close()
                    })
                  }
                >
                  导入到当前项目素材
                </button>
              )}
              {onTemplateDraft && (
                <button
                  className="btn primary"
                  disabled={!chosen.length || !templateId || busy}
                  onClick={() =>
                    void run(async () => {
                      const imports = await importChosen()
                      await onTemplateDraft(templateId, imports)
                      close()
                    })
                  }
                >
                  用所选图片换商品
                </button>
              )}
            </>
          ) : (
            <button
              className="btn primary"
              disabled={!chosen.length || busy}
              onClick={() =>
                void run(async () => {
                  const imports = await importChosen()
                  await onImported(imports, mode)
                  close()
                })
              }
            >
              {busy ? <LoaderCircle className="spin" size={15} /> : <Check size={15} />}
              {mode === 'replace' ? '替换当前商品图片' : '加入当前草稿'}
            </button>
          )}
        </footer>
      </div>
    </div>
  )
}

export default function TemplatesWorkspace({ s, win, close }: DeskProps) {
  const [templates, setTemplates] = useState<TemplateSummary[]>([])
  const [drafts, setDrafts] = useState<DraftSummary[]>([])
  const [selections, setSelections] = useState<SelectionSummary[]>([])
  const [exports, setExports] = useState<SelectionExport[]>([])
  const [search, setSearch] = useState('')
  const [showArchived, setShowArchived] = useState(false)
  const [view, setView] = useState<'library' | 'draft'>(win.draftId || win.templateId ? 'draft' : 'library')
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [busy, setBusy] = useState(false)
  const [renaming, setRenaming] = useState<{ id: string; name: string }>()
  const [saveTplOpen, setSaveTplOpen] = useState(false)
  const [picker, setPicker] = useState<PickerMode>()
  const [record, setRecord] = useState<TemplateDraftRecord>()
  const [draft, setDraft] = useState<TemplateDraft>()
  const [productIndex, setProductIndex] = useState(0)
  const [channel, setChannel] = useState<RatioKey>('1:1')
  const [panel, setPanel] = useState<'products' | 'preview' | 'editor'>('preview')
  const [preview, setPreview] = useState<Awaited<ReturnType<typeof templateApi.previewDraft>>>()
  const [previewLoading, setPreviewLoading] = useState(false)
  const [previewError, setPreviewError] = useState('')
  const [phase, setPhase] = useState<'empty' | 'saving' | 'saved' | 'failed' | 'conflict'>('empty')
  const [phaseError, setPhaseError] = useState('')
  const [confirm, setConfirm] = useState<ConfirmAction>()
  const [addRole, setAddRole] = useState<Role>('custom')
  const [exportBusy, setExportBusy] = useState('')
  const [exampleBusy, setExampleBusy] = useState(false)
  const [brandScope, setBrandScope] = useState<'product' | 'channel'>('product')
  const [pendingRemoveChannel, setPendingRemoveChannel] = useState<RatioKey>()
  const [confirmReload, setConfirmReload] = useState<{ summary: string[] } | null>(null)
  const [reloadingLatest, setReloadingLatest] = useState(false)
  const [showAll, setShowAll] = useState({ selections: false, drafts: false, exports: false })
  const [historyQuery, setHistoryQuery] = useState('')
  const stashRef = useRef<Record<string, TemplateBoard>>({})
  const writerRef = useRef<TemplateDraftWriter | undefined>(undefined)
  if (!writerRef.current)
    writerRef.current = new TemplateDraftWriter((p, e) => {
      setPhase(p)
      setPhaseError(e || '')
      if (p === 'saved') {
        setRecord((old) =>
          old && writerRef.current
            ? { ...old, revision: writerRef.current.revision }
            : old,
        )
        // Keep the library list current after every successful save.
        void loadLibrary()
      }
    })
  const writer = writerRef.current
  const live = useRef(true)
  const initial = useRef(false)
  const previewSeq = useRef(0)
  const openSeq = useRef(0)
  const draftRef = useRef<TemplateDraft | undefined>(undefined)
  const recordRef = useRef<TemplateDraftRecord | undefined>(undefined)
  const draftEpoch = useRef(0)
  const mediaBusyRef = useRef(0)
  const [mediaBusy, setMediaBusy] = useState(0)
  const [mediaMessage, setMediaMessage] = useState('')
  draftRef.current = draft
  recordRef.current = record

  function beginMedia(message: string) {
    mediaBusyRef.current += 1
    setMediaBusy(mediaBusyRef.current)
    setMediaMessage(message)
  }
  function endMedia() {
    mediaBusyRef.current = Math.max(0, mediaBusyRef.current - 1)
    setMediaBusy(mediaBusyRef.current)
    if (mediaBusyRef.current === 0) setMediaMessage('')
  }
  function currentDraftGuard(recordId: string, epoch: number) {
    return live.current && draftEpoch.current === epoch && recordRef.current?.id === recordId
  }
  const inputAdd = useRef<HTMLInputElement>(null)
  const inputReplace = useRef<HTMLInputElement>(null)
  const confirmReloadRef = useRef<HTMLDivElement>(null)
  useModalFocus(confirmReloadRef, !!confirmReload)
  useEffect(() => {
    live.current = true
    return () => {
      live.current = false
    }
  }, [])
  useEffect(() => {
    if (!notice) return
    const timer = window.setTimeout(() => setNotice(''), 4500)
    return () => window.clearTimeout(timer)
  }, [notice])
  useEffect(
    () => () => {
      writer.dispose()
    },
    [writer],
  )

  useEffect(() => {
    if (!pendingRemoveChannel) return
    function escape(e: KeyboardEvent) {
      if (e.key === 'Escape') {
        e.preventDefault()
        e.stopPropagation()
        setPendingRemoveChannel(undefined)
      }
    }
    window.addEventListener('keydown', escape, true)
    return () => window.removeEventListener('keydown', escape, true)
  }, [pendingRemoveChannel])

  async function loadLibrary() {
    try {
      const [tpls, draftList, selList, exportList] = await Promise.all([
        templateApi.templates(),
        templateApi.drafts(),
        templateApi.selections(),
        templateApi.exports(),
      ])
      if (!live.current) return
      setTemplates(tpls)
      setDrafts(draftList)
      setSelections(selList)
      setExports(exportList)
    } catch (e) {
      if (live.current) setError(templateErrorHint(e))
    } finally {
      if (live.current) setLoading(false)
    }
  }
  async function openRecord(id: string) {
    const seq = ++openSeq.current
    const rec = await templateApi.draft(id)
    if (!live.current || seq !== openSeq.current) return
    draftEpoch.current += 1
    recordRef.current = rec
    draftRef.current = rec.data
    const backup = writer.restoreBackup(id)
    writer.adopt(rec.id, rec.revision, rec.data)
    let data = rec.data
    let restored = false
    if (backup && backup.base !== rec.revision) writer.clearBackup(id)
    if (
      backup &&
      backup.base === rec.revision &&
      JSON.stringify(backup.draft) !== JSON.stringify(rec.data)
    ) {
      data = backup.draft
      writer.adopt(rec.id, rec.revision, data)
      writer.queue(data)
      restored = true
    }
    draftRef.current = data
    setRecord(rec)
    setDraft(data)
    setProductIndex(0)
    setChannel((data.channels[0] || '1:1') as RatioKey)
    setView('draft')
    setPanel('preview')
    setConfirm(undefined)
    if (restored) setNotice('已恢复上次未保存的本地草稿修改')
  }
  async function startFromTemplate(templateId: string, imports?: LibraryImport[], useSeed = true) {
    if (busy) return
    setBusy(true)
    setError('')
    try {
      const summary = templates.find((t) => t.id === templateId) ?? (await templateApi.template(templateId))
      const channels = summary.sizes as RatioKey[]
      const products: {
        media_key: string
        media_name: string
        sku_id: string
        product_name: string
        selling_point: string
        price: string
        origin?: DraftProduct['origin']
      }[] = []
      if (imports?.length) {
        for (const media of imports) {
          products.push({
            media_key: media.key,
            media_name: media.name,
            sku_id: '',
            product_name: '',
            selling_point: '',
            price: '',
            origin: {
              project_id: media.project_id,
              project_name: media.project_name,
              source_type:
                media.source_type === 'version' ? 'library_version' : 'library_asset',
              source_id: media.source_id,
              original_name: media.name,
            },
          })
        }
      } else if (useSeed && win.seed?.files?.length) {
        const files = win.seed.files.slice(0, 30)
        const profileFields = fieldsForProfile(win.seed.profile)
        for (const file of files) {
          try {
            const media = await stage(file)
            products.push({
              media_key: media.key,
              media_name: file.name,
              sku_id: profileFields.sku_id,
              product_name: profileFields.product_name,
              selling_point: profileFields.selling_point,
              price: profileFields.price,
              origin: { source_type: 'upload', original_name: file.name },
            })
          } catch (e) {
            setError(errMsg(e))
          }
        }
      }
      const created = await templateApi.createDraft({
        template_id: templateId,
        channels,
        products,
      })
      if (!live.current) return
      draftEpoch.current += 1
      recordRef.current = created
      draftRef.current = created.data
      writer.adopt(created.id, created.revision, created.data)
      setRecord(created)
      setDraft(created.data)
      setProductIndex(0)
      setChannel((created.data.channels[0] || '1:1') as RatioKey)
      setView('draft')
      setPanel('preview')
      setNotice(products.length ? `已带入 ${products.length} 张商品图，可逐件填写名称、卖点和价格` : '已新建样板草稿，请导入新品图片')
    } catch (e) {
      setError(templateErrorHint(e))
    } finally {
      if (live.current) setBusy(false)
    }
  }
  function exampleInputs(
    assets: Awaited<ReturnType<typeof templateApi.exampleAssets>>['items'],
  ): ExampleInput[] {
    // Strict DraftProductInput contract for POST /template-drafts: never send generated ids/boards.
    return assets.map((asset) => ({
      media_key: asset.key,
      media_name: asset.name,
      sku_id: asset.sku_id,
      product_name: asset.product_name,
      selling_point: asset.selling_point,
      price: asset.price,
      origin: { source_type: 'upload', original_name: asset.origin_label },
    }))
  }

  function exampleDraftProducts(
    assets: Awaited<ReturnType<typeof templateApi.exampleAssets>>['items'],
    templateId: string,
    channels: RatioKey[],
    snapshot: TemplateSnapshot,
  ): DraftProduct[] {
    return assets.map((asset) => {
      const base = productBase(
        { key: asset.key, width: asset.width, height: asset.height, name: asset.name },
        asset.name,
        templateId,
        snapshot,
        channels,
        { source_type: 'upload', original_name: asset.origin_label },
      )
      return {
        ...base,
        sku_id: asset.sku_id,
        product_name: asset.product_name,
        selling_point: asset.selling_point,
        price: asset.price,
      }
    })
  }

  async function startExampleBatch() {
    if (busy || exampleBusy) return
    setExampleBusy(true)
    setError('')
    try {
      // Default example batch: one product per matched built-in layout, shared 1:1, 3 outputs.
      const assets = await templateApi.exampleAssets()
      const matchedIds = Array.from(new Set(assets.items.map(exampleTemplateFor)))
      const detailsById: Record<string, TemplateDetail> = {}
      for (const id of matchedIds) detailsById[id] = await templateApi.template(id)
      const defaultTemplate = exampleTemplateFor(assets.items[0] ?? { product_name: '', name: '' })
      if (!detailsById[defaultTemplate]) {
        detailsById[defaultTemplate] = await templateApi.template(defaultTemplate)
      }
      const inputs = exampleInputs(assets.items)
      const created = await templateApi.createDraft({
        template_id: defaultTemplate,
        name: EXAMPLE_DRAFT_NAME,
        channels: ['1:1'],
        products: inputs,
      })
      if (!live.current) return
      const templatesMap: TemplateDraft['templates'] = {}
      for (const id of Object.keys(detailsById)) {
        const detail = detailsById[id]
        templatesMap[detail.id] = {
          template_id: detail.id,
          name: detail.name,
          snapshot: detail.snapshot,
        }
      }
      const products: DraftProduct[] = created.data.products.map((p, i) => {
        const asset = assets.items[i]
        const tid = asset ? exampleTemplateFor(asset) : defaultTemplate
        const detail = detailsById[tid] ?? detailsById[defaultTemplate]
        const snapshot = detail.snapshot
        const base = productBase(
          { key: p.media_key, width: p.media_width, height: p.media_height, name: p.media_name },
          p.media_name,
          tid,
          snapshot,
          ['1:1'],
          p.origin ?? { source_type: 'upload', original_name: p.media_name },
        )
        return {
          ...base,
          id: p.id,
          sku_id: asset?.sku_id ?? p.sku_id,
          product_name: asset?.product_name ?? p.product_name,
          selling_point: asset?.selling_point ?? p.selling_point,
          price: asset?.price ?? p.price,
          media_key: p.media_key,
          media_name: p.media_name,
          media_width: p.media_width,
          media_height: p.media_height,
          origin: p.origin,
          template_id: tid,
          boards: { '1:1': initialBoardFromTemplate(snapshot, '1:1') },
          brand_backup: undefined,
        }
      })
      const nextDraft: TemplateDraft = {
        ...created.data,
        name: EXAMPLE_DRAFT_NAME,
        channels: ['1:1'],
        templates: templatesMap,
        products,
      }
      const saved = await templateApi.saveDraft(created.id, created.revision, nextDraft)
      if (!live.current) return
      draftEpoch.current += 1
      recordRef.current = saved
      draftRef.current = saved.data
      writer.adopt(saved.id, saved.revision, saved.data)
      setRecord(saved)
      setDraft(saved.data)
      setProductIndex(0)
      setChannel('1:1')
      setView('draft')
      setPanel('preview')
      setNotice('已生成 3 张内置商品示例图成片（1:1），分别匹配留白、暖光、冰蓝版式，可直接进入批量选稿或逐件调整')
    } catch (e) {
      if (live.current) setError(templateErrorHint(e))
    } finally {
      if (live.current) setExampleBusy(false)
    }
  }

  async function loadExamplesIntoDraft() {
    if (!draft || exampleBusy || mediaBusyRef.current > 0) return
    if (draft.products.length) {
      setError('草稿已有商品，请先移除后再载入内置商品示例图，避免混入普通商品')
      return
    }
    const recordId = recordRef.current?.id
    const epoch = draftEpoch.current
    if (!recordId) return
    setExampleBusy(true)
    beginMedia('正在载入内置商品示例图…')
    setError('')
    try {
      const assets = await templateApi.exampleAssets()
      if (!live.current || !currentDraftGuard(recordId, epoch)) return
      mutate((copy) => {
        if (copy.products.length) return
        const templateId = Object.keys(copy.templates)[0]
        const snapshot = copy.templates[templateId]?.snapshot
        if (!snapshot) return
        // Build against the latest channels/template snapshot, never the stale closure draft.
        const products = exampleDraftProducts(assets.items, templateId, copy.channels, snapshot)
        copy.products.push(...products)
      })
      setProductIndex(0)
      setPanel('preview')
      setNotice('已载入三张内置商品示例图和示例字段，可逐件调整或进入批量选稿')
    } catch (e) {
      if (live.current) setError(templateErrorHint(e))
    } finally {
      if (live.current) setExampleBusy(false)
      endMedia()
    }
  }

  useEffect(() => {
    if (initial.current) return
    initial.current = true
    void loadLibrary()
    if (win.draftId) {
      void openRecord(win.draftId).catch((e) => {
        setError(templateErrorHint(e))
        setView('library')
      })
    } else if (win.templateId) {
      void startFromTemplate(win.templateId)
    }
    if (win.cross) setPicker('cross')
    // Initial routing only; later navigation uses local handlers.
  }, [])

  const currentProduct = draft?.products[productIndex]
  const currentBoard = currentProduct?.boards[channel]
  const currentRef = currentProduct
    ? (draft?.templates[currentProduct.template_id] ?? undefined)
    : undefined
  useEffect(() => {
    if (view !== 'draft' || !record || !draft || !currentProduct || !currentBoard) {
      setPreview(undefined)
      setPreviewError('')
      setPreviewLoading(false)
      return
    }
    const token = ++previewSeq.current
    setPreviewLoading(true)
    setPreviewError('')
    const timer = window.setTimeout(() => {
      templateApi
        .previewDraft(record.id, {
          revision: writer.revision,
          product: currentProduct,
          channel,
          brand: draft.templates[currentProduct.template_id]?.snapshot.brand ?? null,
        })
        .then((res) => {
          if (!live.current || token !== previewSeq.current) return
          setPreview(res)
          setPreviewLoading(false)
        })
        .catch((e) => {
          if (!live.current || token !== previewSeq.current) return
          setPreview(undefined)
          setPreviewError(templateErrorHint(e))
          setPreviewLoading(false)
        })
    }, 240)
    return () => window.clearTimeout(timer)
    // Current product identity and board changes trigger a fresh preview.
  }, [view, record?.id, productIndex, channel, JSON.stringify(currentProduct), draft?.templates])

  function mutate(fn: (copy: TemplateDraft) => void) {
    const latest = draftRef.current
    if (!latest) return
    const copy = cloneDraft(latest)
    fn(copy)
    draftRef.current = copy
    setDraft(copy)
    writer.queue(copy)
  }
  function updateField(field: 'sku_id' | 'product_name' | 'selling_point' | 'price', value: string) {
    mutate((copy) => {
      const product = copy.products[productIndex]
      if (product) product[field] = value.slice(0, field === 'selling_point' ? 300 : field === 'product_name' ? 160 : field === 'price' ? 80 : 64)
    })
  }
  function updateBoard(patch: Partial<TemplateBoard>) {
    mutate((copy) => {
      const product = copy.products[productIndex]
      if (!product) return
      product.boards[channel] = { ...product.boards[channel], ...patch }
    })
  }
  function updateItem(id: string, patch: Partial<TemplateItem>) {
    mutate((copy) => {
      const product = copy.products[productIndex]
      if (!product) return
      const board = product.boards[channel]
      board.items = board.items.map((it) => (it.id === id ? { ...it, ...patch } : it))
    })
  }
  function removeItem(id: string) {
    mutate((copy) => {
      const product = copy.products[productIndex]
      if (!product) return
      const board = product.boards[channel]
      board.items = board.items.filter((it) => it.id !== id)
    })
  }
  function addText() {
    if (!currentBoard) return
    if (currentBoard.items.length >= 40) {
      setError('每个画板最多 40 个文字层')
      return
    }
    const item = newTemplateItem(addRole, channel)
    if (addRole === 'brand' && currentRef?.snapshot.brand?.brand_name)
      item.sample_text = currentRef.snapshot.brand.brand_name
    mutate((copy) => {
      const product = copy.products[productIndex]
      product?.boards[channel].items.push(item)
    })
    setError('')
  }
  async function addFiles(files: File[]) {
    const latestDraft = draftRef.current
    if (!latestDraft || !files.length) return
    if (mediaBusyRef.current > 0) {
      setError('正在处理图片，请等待本次添加/替换完成后再继续，避免重复上传')
      return
    }
    if (latestDraft.products.length + files.length > 30) {
      setError('每批最多 30 张新商品原图，请分批处理')
      return
    }
    const recordId = recordRef.current?.id
    if (!recordId) return
    const epoch = draftEpoch.current
    const staged: { media: Awaited<ReturnType<typeof stage>>; name: string }[] = []
    const failures: string[] = []
    beginMedia(`正在导入 ${files.length} 张商品图片…`)
    try {
      for (const file of files) {
        if (!currentDraftGuard(recordId, epoch)) return
        try {
          const media = await stage(file)
          staged.push({ media, name: file.name })
        } catch (e) {
          failures.push(file.name + '：' + errMsg(e))
        }
      }
      if (!staged.length) {
        if (failures.length) setError(failures.join('；'))
        else setError('')
        return
      }
      if (!live.current || !currentDraftGuard(recordId, epoch)) return
      let start = -1
      // Merge into the latest draft snapshot so price/name/board edits made during upload survive.
      mutate((copy) => {
        const templateId = Object.keys(copy.templates)[0]
        const snapshot = copy.templates[templateId]?.snapshot
        if (!snapshot) return
        start = copy.products.length
        for (const item of staged) {
          copy.products.push(
            productBase(item.media, item.name, templateId, snapshot, copy.channels, {
              source_type: 'upload',
              original_name: item.name,
            }),
          )
        }
      })
      if (start >= 0) {
        setProductIndex(start)
        setPanel('preview')
        setNotice(`已加入 ${staged.length} 张新商品图片，请逐件填写名称、卖点和价格`)
      }
      if (failures.length) setError(failures.join('；'))
      else setError('')
    } finally {
      endMedia()
    }
  }
  async function replaceFiles(files: File[]) {
    const latestDraft = draftRef.current
    const target = currentProduct
    if (!latestDraft || !target || !files.length) return
    if (mediaBusyRef.current > 0) {
      setError('正在处理图片，请等待本次添加/替换完成后再继续，避免重复替换')
      return
    }
    const recordId = recordRef.current?.id
    if (!recordId) return
    const epoch = draftEpoch.current
    const targetProductId = target.id
    beginMedia('正在替换当前商品图片…')
    try {
      const file = files[0]
      const media = await stage(file)
      if (!live.current || !currentDraftGuard(recordId, epoch)) return
      let replaced = false
      // Locate the stable product id in the latest draft; never write into a stale productIndex.
      mutate((copy) => {
        const product = copy.products.find((p) => p.id === targetProductId)
        if (!product) return
        product.media_key = media.key
        product.media_name = file.name
        product.media_width = media.width
        product.media_height = media.height
        product.origin = { source_type: 'upload', original_name: file.name }
        replaced = true
      })
      if (replaced) {
        setNotice('已替换当前商品图片，文案与构图保留，仅影响这件商品')
        setError('')
      }
    } catch (e) {
      if (live.current) setError(errMsg(e))
    } finally {
      endMedia()
    }
  }
  function addImported(imports: LibraryImport[], mode: PickerMode) {
    const latestDraft = draftRef.current
    if (!latestDraft) return
    if (mediaBusyRef.current > 0) {
      setError('正在处理图片，请等待本次添加/替换完成后再继续')
      return
    }
    if (mode === 'replace') {
      const media = imports[0]
      const targetId = currentProduct?.id
      if (!media || !targetId) return
      mutate((copy) => {
        const product = copy.products.find((p) => p.id === targetId)
        if (!product) return
        product.media_key = media.key
        product.media_name = media.name
        product.media_width = media.width
        product.media_height = media.height
        product.origin = {
          project_id: media.project_id,
          project_name: media.project_name,
          source_type: media.source_type === 'version' ? 'library_version' : 'library_asset',
          source_id: media.source_id,
          original_name: media.name,
        }
      })
      setNotice('已从项目素材库替换当前商品图片')
      return
    }
    if (latestDraft.products.length + imports.length > 30) {
      setError('每批最多 30 张新商品原图，请减少选择')
      return
    }
    const start = latestDraft.products.length
    mutate((copy) => {
      const templateId = Object.keys(copy.templates)[0]
      const snapshot = copy.templates[templateId]?.snapshot
      if (!snapshot) return
      const added = imports.map((media) =>
        productBase(media, media.name, templateId, snapshot, copy.channels, {
          project_id: media.project_id,
          project_name: media.project_name,
          source_type: media.source_type === 'version' ? 'library_version' : 'library_asset',
          source_id: media.source_id,
          original_name: media.name,
        }),
      )
      copy.products.push(...added)
    })
    setProductIndex(start)
    setNotice(`已从项目素材库加入 ${imports.length} 张商品图`)
  }
  async function crossToProject(items: LibraryItem[]) {
    if (!s.id) return
    let count = 0
    for (const item of items) {
      const blob = await getBlob(item.preview_url)
      const type = /\.(jpe?g)$/i.test(item.name)
        ? 'image/jpeg'
        : /\.webp$/i.test(item.name)
          ? 'image/webp'
          : 'image/png'
      const file = new File([blob], item.name.replace(/[^A-Za-z0-9\u4e00-\u9fff._-]/g, '_'), {
        type: blob.type || type,
      })
      await api.upload(s.id, file)
      count++
    }
    await s.refresh()
    setNotice(`已复制 ${count} 张素材到当前项目，原项目未改动`)
  }
  async function crossToDraft(templateId: string, imports: LibraryImport[]) {
    await startFromTemplate(templateId, imports, false)
  }
  function toggleChannel(ch: RatioKey) {
    if (!draft) return
    if (draft.channels.includes(ch) && draft.channels.length === 1) {
      setNotice('至少保留一个输出规格')
      return
    }
    mutate((copy) => {
      const adding = !copy.channels.includes(ch)
      const next = adding ? [...copy.channels, ch] : copy.channels.filter((c) => c !== ch)
      copy.channels = RATIOS.filter((r) => next.includes(r))
      for (const product of copy.products) {
        if (adding) {
          const stash = stashRef.current[product.id + ':' + ch]
          if (stash) {
            product.boards[ch] = cloneBoard(stash)
            delete stashRef.current[product.id + ':' + ch]
          } else {
            const snapshot = copy.templates[product.template_id].snapshot
            product.boards[ch] =
              snapshot.channels.includes(ch)
                ? initialBoardFromTemplate(snapshot, ch)
                : cloneBoard(product.boards[copy.channels.find((c) => c !== ch) ?? channel] ?? product.boards[channel])
          }
        } else {
          stashRef.current[product.id + ':' + ch] = cloneBoard(product.boards[ch])
          delete product.boards[ch]
        }
      }
    })
    if (!draft.channels.includes(ch)) setChannel(ch)
    else if (channel === ch) {
      const remaining = RATIOS.filter((r) => draft.channels.includes(r) && r !== ch)
      setChannel(remaining[0] ?? '1:1')
    }
  }
  function requestToggleChannel(ch: RatioKey) {
    if (!draft) return
    const active = draft.channels.includes(ch)
    if (active && draft.channels.length === 1) {
      setNotice('至少保留一个输出规格')
      return
    }
    if (active) {
      setPendingRemoveChannel(ch)
      return
    }
    toggleChannel(ch)
  }
  function confirmRemoveChannel() {
    if (!pendingRemoveChannel) return
    const ch = pendingRemoveChannel
    setPendingRemoveChannel(undefined)
    toggleChannel(ch)
    setNotice(`已移除 ${ratioLabels[ch]} 输出；本次会话重新勾选会恢复刚保存的构图设置`)
  }
  async function applyTemplateToCurrent(templateId: string) {
    const latestDraft = draftRef.current
    const target = currentProduct
    if (!latestDraft || !target) return
    if (mediaBusyRef.current > 0) {
      setError('正在处理图片/异步操作，请等待完成后再切换样板构图')
      return
    }
    const summary = templates.find((t) => t.id === templateId)
    if (!summary) return
    const recordId = recordRef.current?.id
    if (!recordId) return
    const epoch = draftEpoch.current
    const targetProductId = target.id
    beginMedia('正在切换当前商品的样板构图…')
    try {
      const detail = await templateApi.template(templateId)
      if (!live.current || !currentDraftGuard(recordId, epoch)) return
      let applied = false
      mutate((copy) => {
        const product = copy.products.find((p) => p.id === targetProductId)
        if (!product) return
        if (!copy.templates[detail.id]) {
          copy.templates[detail.id] = {
            template_id: detail.id,
            name: detail.name,
            snapshot: detail.snapshot,
          }
        }
        product.template_id = detail.id
        product.brand_backup = undefined
        product.boards = Object.fromEntries(
          copy.channels.map((ch) => [ch, initialBoardFromTemplate(detail.snapshot, ch)]),
        )
        applied = true
      })
      if (applied) {
        setConfirm(undefined)
        setNotice('已仅更换当前商品的样板构图，其他商品和样板库未变')
      }
    } catch (e) {
      if (live.current) setError(templateErrorHint(e))
    } finally {
      endMedia()
    }
  }
  function restoreCurrent() {
    if (!draft || !currentProduct) return
    const ref = draft.templates[currentProduct.template_id]
    if (!ref) return
    mutate((copy) => {
      const product = copy.products[productIndex]
      if (!product) return
      product.brand_backup = undefined
      product.boards = Object.fromEntries(
        copy.channels.map((ch) => [ch, initialBoardFromTemplate(ref.snapshot, ch)]),
      )
    })
    setConfirm(undefined)
    setNotice('已恢复当前商品的样板构图，其他商品未受影响')
  }
  function applyBrand(mode: 'color' | 'text') {
    const brand = currentRef?.snapshot.brand
    if (!draft || !currentProduct || !brand) return
    const brandName = (brand.brand_name || '').trim()
    const slogan = (brand.slogan || '').trim()
    if (mode === 'text' && !brandName && !slogan) {
      setNotice('当前品牌快照没有品牌名或口号，未添加空文字层')
      return
    }
    const scopeText =
      brandScope === 'channel' ? `当前规格 ${ratioLabels[channel]}` : `当前商品全部 ${draft.channels.length} 个尺寸`
    const targets = brandScope === 'channel' ? [channel] : draft.channels
    if (mode === 'text') {
      for (const ch of targets) {
        const board = currentProduct.boards[ch]
        if (!board) continue
        let need = 0
        if (brandName && !board.items.some((it) => it.role === 'brand')) need += 1
        if (
          slogan &&
          !board.items.some((it) => it.role === 'custom' && /口号|slogan/i.test(it.name))
        )
          need += 1
        if (board.items.length + need > 40) {
          setError(
            `无法应用品牌文字：规格 ${ratioLabels[ch]} 已有 ${board.items.length} 个文字层，最多 40 个；原稿未改动，请先删除多余文字层`,
          )
          return
        }
      }
    }
    mutate((copy) => {
      const product = copy.products[productIndex]
      if (!product) return
      if (!product.brand_backup) product.brand_backup = {}
      for (const ch of targets) {
        const board = product.boards[ch]
        if (!board) continue
        if (!product.brand_backup[ch]) product.brand_backup[ch] = cloneBoard(board)
        if (mode === 'color') {
          board.paper = brand.primary_color
          for (const item of board.items) item.color = brand.text_color
        } else {
          if (brandName) {
            let brandItem = board.items.find((it) => it.role === 'brand')
            if (!brandItem) {
              brandItem = newTemplateItem('brand', ch)
              brandItem.name = '品牌'
              brandItem.color = brand.text_color
              board.items.push(brandItem)
            }
            brandItem.sample_text = brandName
          }
          if (slogan) {
            let sloganItem = board.items.find(
              (it) => it.role === 'custom' && /口号|slogan/i.test(it.name),
            )
            if (!sloganItem) {
              sloganItem = newTemplateItem('custom', ch)
              sloganItem.name = '品牌口号'
              sloganItem.x = 0.06
              sloganItem.y = 0.165
              sloganItem.w = 0.46
              sloganItem.h = 0.075
              sloganItem.size = 0.034
              sloganItem.color = brand.text_color
              sloganItem.font = '苹方'
              sloganItem.align = 'left'
              board.items.push(sloganItem)
            }
            sloganItem.sample_text = slogan
          }
        }
      }
    })
    setNotice(`已把品牌${mode === 'color' ? '色' : '文字'}应用到${scopeText}，可点「恢复品牌应用前」撤销；全局品牌设置不变`)
  }

  function restoreBrand() {
    if (!draft || !currentProduct?.brand_backup) return
    const brand = currentRef?.snapshot.brand
    mutate((copy) => {
      const product = copy.products[productIndex]
      if (!product?.brand_backup) return
      const backup = product.brand_backup
      // Restore only boards that still exist; new channels and later composition/custom layers stay intact.
      const fallbackOld = Object.values(backup)[0]
      for (const ch of Object.keys(product.boards)) {
        const board = product.boards[ch]
        if (!board) continue
        // Channels added after brand apply still restore brand colours via the product's saved
        // pre-brand palette, while keeping their own geometry and later custom layers.
        const old = backup[ch] ?? fallbackOld
        if (!old) continue
        if (!brand || board.paper === brand.primary_color) board.paper = old.paper
        const oldItems = new Map(old.items.map((it) => [it.id, it]))
        const nextItems: TemplateItem[] = []
        for (const item of board.items) {
          const before = oldItems.get(item.id)
          if (before) {
            if (!brand || item.color === brand.text_color) item.color = before.color
            if (item.role === 'brand' || /口号|slogan/i.test(item.name)) {
              const applied =
                item.role === 'brand' ? (brand?.brand_name || '').trim() : (brand?.slogan || '').trim()
              if (!brand || item.sample_text === applied) item.sample_text = before.sample_text
            }
            nextItems.push(item)
          } else {
            const untouchedBrand =
              !!brand &&
              item.role === 'brand' &&
              item.sample_text === (brand.brand_name || '').trim()
            const untouchedSlogan =
              !!brand &&
              item.name === '品牌口号' &&
              item.sample_text === (brand.slogan || '').trim()
            if (!untouchedBrand && !untouchedSlogan) nextItems.push(item)
          }
        }
        board.items = nextItems
      }
      product.brand_backup = undefined
    })
    setNotice('已恢复品牌应用前的底色与文字色；新增尺寸、之后调整的构图和自定义层保持不变')
  }

  function removeCurrent() {
    if (!draft || !currentProduct) return
    mutate((copy) => {
      copy.products.splice(productIndex, 1)
    })
    setProductIndex((i) => Math.max(0, Math.min(i, draft.products.length - 2)))
    setConfirm(undefined)
    setNotice('已从草稿移除当前商品，未删除任何原图或历史导出')
  }
  async function saveNow() {
    if (!draft || !record) return
    try {
      const saved = await writer.flush()
      if (live.current) {
        setRecord({ ...record, revision: saved.revision })
      }
    } catch (e) {
      setError(templateErrorHint(e))
    }
  }
  function draftUnsavedSummary(): string[] {
    const current = draftRef.current
    const base = recordRef.current?.data
    const items: string[] = []
    if (current && base) {
      const parts: string[] = []
      if (current.name !== base.name) parts.push(`草稿名称「${current.name || '未命名'}」`)
      if (JSON.stringify(current.channels) !== JSON.stringify(base.channels)) parts.push('输出尺寸勾选')
      for (const [idx, item] of current.products.entries()) {
        const old = base.products.find((p) => p.id === item.id)
        if (!old) {
          parts.push(`新增第 ${idx + 1} 件商品`)
          continue
        }
        const changed: string[] = []
        if (item.price !== old.price) changed.push(`价格「${item.price || '空'}」`)
        if (item.product_name !== old.product_name) changed.push('商品名称')
        if (item.sku_id !== old.sku_id) changed.push('SKU')
        if (item.selling_point !== old.selling_point) changed.push('卖点')
        if (item.media_key !== old.media_key) changed.push('替换图片')
        if (JSON.stringify(item.boards) !== JSON.stringify(old.boards)) changed.push('构图/文字层')
        if (changed.length) parts.push(`第 ${idx + 1} 件商品${changed.join('、')}`)
      }
      for (const old of base.products) {
        if (!current.products.some((p) => p.id === old.id)) parts.push('移除商品')
      }
      items.push(...parts.slice(0, 5))
    }
    if (writer.isConflict || phase === 'conflict') items.push('未处理的冲突修改与本地草稿备份')
    if (writer.dirty || phase === 'saving' || phase === 'failed') items.push('尚未成功保存的草稿修改')
    if (!items.length) items.push('本窗口当前草稿修改')
    return Array.from(new Set(items))
  }

  async function performReloadLatest() {
    if (!record || reloadingLatest) return
    const recordId = record.id
    setReloadingLatest(true)
    setError('')
    try {
      const rec = await templateApi.draft(recordId)
      if (!live.current || recordRef.current?.id !== recordId) return
      // Only clear the local draft/backup after the latest draft has been read successfully.
      draftEpoch.current += 1
      recordRef.current = rec
      draftRef.current = rec.data
      writer.adoptLatest(rec)
      setRecord(rec)
      setDraft(rec.data)
      setProductIndex((i) => Math.min(i, Math.max(0, rec.data.products.length - 1)))
      setChannel((ch) => (rec.data.channels.includes(ch) ? ch : rec.data.channels[0]))
      setConfirmReload(null)
      setNotice('已载入最新草稿，另一窗口的新版本未被覆盖')
      setError('')
    } catch (e) {
      if (!live.current) return
      setError(
        `读取最新草稿失败：${templateErrorHint(e)}；本地修改与备份仍保留，当前草稿不会切换，请稍后重试。`,
      )
      setConfirmReload(null)
    } finally {
      if (live.current) setReloadingLatest(false)
    }
  }

  function requestReloadLatest() {
    if (!record || mediaBusyRef.current > 0 || reloadingLatest) return
    const summary = draftUnsavedSummary()
    if (writer.isConflict || writer.dirty || phase === 'conflict' || phase === 'saving') {
      setConfirmReload({ summary })
      return
    }
    void performReloadLatest()
  }
  async function leaveDraft(next: 'library' | 'close' = 'library') {
    if (busy) return
    if (mediaBusyRef.current > 0) {
      setError(`正在处理图片/异步操作（${mediaMessage || '请稍候'}），完成后会自动保存，再离开草稿更安全`)
      return
    }
    if (writer.isConflict) {
      setError('草稿与另一窗口冲突，修改仍保留在本页和本地备份中；请先处理冲突（载入最新草稿或重试保存）后再离开')
      return
    }
    if (writer.dirty || phase === 'saving' || phase === 'failed') {
      try {
        await writer.flush()
      } catch (e) {
        setPhaseError(templateErrorHint(e))
        setError(templateErrorHint(e) + '；草稿未离开本页，修改已保留，请重试保存')
        return
      }
      if (writer.dirty || writer.isConflict) {
        setError('草稿仍有未保存修改或冲突，未离开当前草稿；请处理后重试')
        return
      }
    }
    await loadLibrary()
    if (!live.current) return
    draftEpoch.current += 1
    if (next === 'close') {
      close()
      return
    }
    draftRef.current = undefined
    recordRef.current = undefined
    setDraft(undefined)
    setRecord(undefined)
    setProductIndex(0)
    setPreview(undefined)
    setPreviewError('')
    setConfirm(undefined)
    setPendingRemoveChannel(undefined)
    setView('library')
  }
  async function enterSelection(campaign = false) {
    if (!draft || !record || busy) return
    if (mediaBusyRef.current > 0) {
      setError('正在处理图片/异步操作，请等待完成并自动保存后再进入批量选稿')
      return
    }
    if (!draft.products.length) {
      setError('请先导入至少一张新品图片，再进入批量选稿')
      return
    }
    if (writer.isConflict) {
      setError('草稿与另一窗口冲突，请先载入最新草稿或处理冲突后再进入选稿')
      return
    }
    setBusy(true)
    setError('')
    try {
      const saved = await writer.flush()
      if (campaign) {
        if (live.current) s.showWork({ view: 'campaign', draftId: record.id, sourceRevision: saved.revision })
        return
      }
      const sel = await templateApi.selectionFromDraft(record.id)
      if (!live.current) return
      s.showWork({ view: 'selection', selectionId: sel.id })
    } catch (e) {
      setError(templateErrorHint(e))
    } finally {
      if (live.current) setBusy(false)
    }
  }
  async function templateAction(action: () => Promise<unknown>, message: string) {
    if (busy) return
    setBusy(true)
    setError('')
    try {
      await action()
      if (live.current) setNotice(message)
      await loadLibrary()
    } catch (e) {
      if (live.current) setError(templateErrorHint(e))
    } finally {
      if (live.current) setBusy(false)
    }
  }
  async function downloadExport(item: SelectionExport) {
    if (!item.file_url || exportBusy) return
    setExportBusy(item.id)
    try {
      setNotice(await saveSelectionExport(item.id, item.download_name))
    } catch (e) {
      setError(templateErrorHint(e))
    } finally {
      setExportBusy('')
    }
  }
  const activeTemplates = templates.filter((t) => !t.archived)
  const visibleMine = templates.filter(
    (t) =>
      !t.builtin &&
      (showArchived ? t.archived : !t.archived) &&
      t.name.toLowerCase().includes(search.trim().toLowerCase()),
  )
  const builtins = templates.filter(
    (t) => t.builtin && t.name.toLowerCase().includes(search.trim().toLowerCase()),
  )
  const archivedCount = templates.filter((t) => !t.builtin && t.archived).length
  useEffect(() => {
    if (!confirmReload) return
    function escape(e: KeyboardEvent) {
      if (e.key === 'Escape' && !reloadingLatest) {
        e.preventDefault()
        e.stopPropagation()
        setConfirmReload(null)
      }
    }
    window.addEventListener('keydown', escape, true)
    return () => window.removeEventListener('keydown', escape, true)
  }, [confirmReload, reloadingLatest])

  const canSaveCurrent = !!s.id && !s.demo && !!s.selected
  const totalOutputs = draft ? draft.products.length * draft.channels.length : 0

  const renderCard = (t: TemplateSummary) => {
    const first = t.params[0]
    const roles = first
      ? Array.from(new Set(first.items.map((it) => roleLabels[it.role]))).join('、')
      : '暂无文字层'
    const isRenaming = renaming?.id === t.id
    return (
      <article key={t.id} className={'tw-card' + (t.archived ? ' archived' : '')}>
        <button
          className="tw-card-cover"
          aria-label={`用「${t.name}」换商品`}
          disabled={busy || t.archived}
          onClick={() => void startFromTemplate(t.id)}
        >
          <ApiImage url={t.cover_url} alt={t.name + ' 样板封面'} />
        </button>
        <div className="tw-card-body">
          {isRenaming ? (
            <div className="tw-rename">
              <input
                autoFocus
                aria-label="样板新名称"
                value={renaming.name}
                maxLength={80}
                onChange={(e) => setRenaming({ id: t.id, name: e.target.value })}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && renaming.name.trim()) {
                    const name = renaming.name.trim()
                    setRenaming(undefined)
                    void templateAction(
                      () => templateApi.updateTemplate(t.id, { revision: t.revision, name }),
                      '已重命名样板，已套用的旧稿不受影响',
                    )
                  }
                  if (e.key === 'Escape') {
                    e.stopPropagation()
                    setRenaming(undefined)
                  }
                }}
              />
              <button
                className="btn compact primary"
                disabled={!renaming.name.trim() || busy}
                onClick={() => {
                  const name = renaming.name.trim()
                  if (!name) return
                  setRenaming(undefined)
                  void templateAction(
                    () => templateApi.updateTemplate(t.id, { revision: t.revision, name }),
                    '已重命名样板，已套用的旧稿不受影响',
                  )
                }}
              >
                保存
              </button>
              <button className="btn compact" onClick={() => setRenaming(undefined)}>
                取消
              </button>
            </div>
          ) : (
            <h3 className="truncate">{t.name}</h3>
          )}
          <div className="tw-card-sizes" aria-label={`可用尺寸 ${t.sizes.join('、')}`}>
            {t.sizes.map((c) => (
              <span key={c} className="tw-card-size">
                {c}
              </span>
            ))}
            {t.brand_included && <span className="tw-card-brand">含品牌快照</span>}
          </div>
          {first && (
            <details className="tw-card-params">
              <summary>查看参数</summary>
              <p>
                位置 {Math.round(first.x * 100)}%·{Math.round(first.y * 100)}% · 缩放{' '}
                {Math.round(first.zoom * 100)}% ·{' '}
                {first.fill === 'extend' ? '延展' : first.fill === 'solid' ? '纯色' : '铺满'} ·
                文字层 {roles}
              </p>
            </details>
          )}
          <div className="tw-card-actions">
            <button
              className="btn compact primary"
              disabled={busy || t.archived}
              onClick={() => void startFromTemplate(t.id)}
            >
              换商品
            </button>
            <button
              className="btn compact bevel"
              disabled={busy}
              onClick={() =>
                void templateAction(
                  () => templateApi.copyTemplate(t.id),
                  '已复制为新样板，原样板保持不变',
                )
              }
            >
              <Copy size={14} /> 复制
            </button>
            {t.editable && !t.archived && (
              <>
                <button
                  className="btn compact bevel"
                  disabled={busy}
                  onClick={() => setRenaming({ id: t.id, name: t.name })}
                >
                  <Pencil size={14} /> 改名
                </button>
                <button
                  className="btn compact bevel"
                  disabled={busy}
                  onClick={() =>
                    void templateAction(
                      () => templateApi.updateTemplate(t.id, { revision: t.revision, archived: true }),
                      '已归档样板，已套用的旧稿和导出不受影响',
                    )
                  }
                >
                  <Archive size={14} /> 归档
                </button>
              </>
            )}
            {t.editable && t.archived && (
              <button
                className="btn compact bevel"
                disabled={busy}
                onClick={() =>
                  void templateAction(
                    () => templateApi.updateTemplate(t.id, { revision: t.revision, archived: false }),
                    '已恢复样板到我的样板',
                  )
                }
              >
                <ArchiveRestore size={14} /> 恢复
              </button>
            )}
          </div>
        </div>
      </article>
    )
  }

  return (
    <DeskDialog
      title="店铺样板"
      close={() => {
        if (view === 'draft') void leaveDraft('close')
        else close()
      }}
      className="tw-dialog templates-workspace"
      add={view === 'draft' && draft ? (files) => void addFiles(files) : undefined}
    >
      <DeskHeader
        title="店铺样板"
        disabled={busy || mediaBusy > 0}
        close={() => {
          if (view === 'draft') void leaveDraft('close')
          else close()
        }}
      >
        {view === 'draft' ? (
          <button
            className="btn bevel compact"
            onClick={() => void leaveDraft('library')}
            disabled={busy || mediaBusy > 0}
          >
            <ArrowLeft size={15} /> 样板库
          </button>
        ) : (
          <button className="btn bevel compact" disabled={busy} onClick={() => s.showWork({ view: 'campaign' })}>
            <BadgePercent size={15} /> 批量改图
          </button>
        )}
      </DeskHeader>
      {view === 'draft' && mediaBusy > 0 && (
        <div className="tw-media-progress" role="status">
          <LoaderCircle className="spin" size={14} /> {mediaMessage || '正在处理图片…'}
          <span>可继续填写文案，完成后自动保存；离开草稿与进入批量选稿会在完成前锁定。</span>
        </div>
      )}
      {view === 'library' ? (
        <div className="tw-library-page">
          <div className="tw-library-head">
            <div>
              <h2>店铺样板</h2>
              <p className="tw-muted">把做好的版式换到新品上，保存后可反复套用。</p>
            </div>
            <div className="tw-top-actions">
              <button
                className="btn bevel"
                disabled={busy}
                onClick={() => {
                  if (!canSaveCurrent) {
                    setNotice('请先在画布打开本机项目并选中一张成图或素材，再存为样板')
                    return
                  }
                  setSaveTplOpen(true)
                }}
              >
                <Plus size={15} /> 存为样板
              </button>
              <button className="btn bevel" disabled={busy} onClick={() => setPicker('cross')}>
                <Images size={15} /> 跨项目选图
              </button>
            </div>
          </div>
          {loading ? (
            <p role="status" className="tw-muted">
              <LoaderCircle className="spin" size={16} /> 正在读取本机样板…
            </p>
          ) : (
            <div className="tw-library-main">
              <div className="tw-library-col">
                {!showArchived && (
                  <section className="tw-section" aria-label="内置版式与内置商品示例图">
                    <div className="tw-section-head">
                      <h3>内置版式 · 内置商品示例图</h3>
                      <div className="grow" />
                      <button
                        className="btn compact primary"
                        disabled={busy || exampleBusy}
                        onClick={() => void startExampleBatch()}
                      >
                        {exampleBusy ? (
                          <LoaderCircle className="spin" size={14} />
                        ) : (
                          <ImagePlus size={14} />
                        )}
                        用示例试一批
                      </button>
                    </div>
                    <div className="tw-cards tw-builtin-cards">{builtins.map(renderCard)}</div>
                    <small className="tw-muted">点「用示例试一批」载入三张内置商品示例图和示例字段，默认 1:1，各自匹配留白/暖光/冰蓝版式。</small>
                  </section>
                )}
                <section className="tw-section" aria-label={showArchived ? '已归档样板' : '我的样板'}>
                  <div className="tw-section-head tw-mine-head">
                    <h3>{showArchived ? '已归档样板' : '我的样板'}</h3>
                    <small>{visibleMine.length} 个</small>
                    <div className="grow" />
                    <label className="tw-search tw-search-inline">
                      <Search size={15} />
                      <input
                        type="search"
                        aria-label="搜索我的样板"
                        placeholder="搜索我的样板"
                        value={search}
                        onChange={(e) => setSearch(e.target.value)}
                      />
                    </label>
                    <button
                      className="btn compact bevel"
                      aria-pressed={showArchived}
                      onClick={() => setShowArchived((v) => !v)}
                    >
                      {showArchived ? '查看使用中的样板' : `查看归档 (${archivedCount})`}
                    </button>
                    <button
                      className="btn icon compact"
                      aria-label="刷新样板与选稿"
                      onClick={() => void loadLibrary()}
                      disabled={busy}
                    >
                      <RefreshCw size={14} />
                    </button>
                  </div>
                  {visibleMine.length ? (
                    <div className="tw-cards">{visibleMine.map(renderCard)}</div>
                  ) : (
                    <p className="tw-empty">
                      {showArchived
                        ? '没有已归档的样板。'
                        : '还没有自己的样板。在已有项目画板点「存为样板」，或在选稿页把满意成片存为新样板。'}
                    </p>
                  )}
                </section>
              </div>
              {!showArchived && (
                <aside className="tw-library-side" aria-label="继续制作">
                  <div className="tw-side-search">
                    <label className="tw-search">
                      <Search size={15} />
                      <input
                        type="search"
                        aria-label="搜索历史记录"
                        placeholder="搜索选稿、草稿或导出"
                        value={historyQuery}
                        onChange={(e) => setHistoryQuery(e.target.value)}
                      />
                    </label>
                  </div>
                  <section className="tw-recent" aria-label="最近选稿">
                    <div className="tw-section-head">
                      <h3>最近选稿</h3>
                      <small>{selections.length} 批</small>
                      {selections.length > 8 && (
                        <button
                          className="btn compact bevel"
                          onClick={() =>
                            setShowAll((old) => ({ ...old, selections: !old.selections }))
                          }
                        >
                          {showAll.selections ? '收起' : `查看全部 (${selections.length})`}
                        </button>
                      )}
                    </div>
                    {selections.length ? (
                      <ul className={'tw-recent-list' + (showAll.selections ? ' scroll' : '')}>
                        {(showAll.selections
                          ? selections.filter((sel) =>
                              sel.name.toLowerCase().includes(historyQuery.trim().toLowerCase()),
                            )
                          : selections
                              .filter((sel) =>
                                sel.name.toLowerCase().includes(historyQuery.trim().toLowerCase()),
                              )
                              .slice(0, 8)
                        ).map((sel) => (
                          <li key={sel.id}>
                            <div className="grow">
                              <strong className="truncate">{sel.name}</strong>
                              <small>
                                {sel.source_kind === 'batch_job' ? '批量选稿' : sel.source_kind === 'campaign' ? '活动选稿' : '样板选稿'} ·{' '}
                                {sel.total} 张 · 通过 {sel.counts.approved ?? 0} · 待修改{' '}
                                {sel.counts.needs_revision ?? 0} · 淘汰 {sel.counts.rejected ?? 0}
                                {(sel.removed_count ?? 0) > 0
                                  ? ` · 已移除 ${sel.removed_count}`
                                  : ''}
                              </small>
                            </div>
                            <button
                              className="btn compact primary"
                              onClick={() => s.showWork({ view: 'selection', selectionId: sel.id })}
                            >
                              继续选稿
                            </button>
                          </li>
                        ))}
                        {showAll.selections &&
                          selections.filter((sel) =>
                            sel.name.toLowerCase().includes(historyQuery.trim().toLowerCase()),
                          ).length === 0 && <li className="tw-muted">没有匹配的选稿记录。</li>}
                      </ul>
                    ) : (
                      <p className="tw-empty">换好商品后点「进入批量选稿」，或在批量工作台「任务与结果」点「批量选稿」。</p>
                    )}
                  </section>
                  <section className="tw-recent" aria-label="最近草稿与导出">
                    <div className="tw-section-head">
                      <h3>继续制作</h3>
                      <small>自动保存</small>
                    </div>
                    <div className="tw-subhead">
                      <strong>草稿 {drafts.length}</strong>
                      {drafts.length > 4 && (
                        <button
                          className="btn compact bevel"
                          onClick={() => setShowAll((old) => ({ ...old, drafts: !old.drafts }))}
                        >
                          {showAll.drafts ? '收起' : `查看全部 (${drafts.length})`}
                        </button>
                      )}
                    </div>
                    {drafts.length > 0 && (
                      <ul className={'tw-recent-list' + (showAll.drafts ? ' scroll' : '')}>
                        {(showAll.drafts ? drafts : drafts.slice(0, 4))
                          .filter((d) =>
                            d.name.toLowerCase().includes(historyQuery.trim().toLowerCase()),
                          )
                          .map((d) => (
                            <li key={d.id}>
                              <div className="grow">
                                <strong className="truncate">{d.name}</strong>
                                <small>
                                  {d.product_count} 件 × {d.channels.length} 规格 = {d.output_count} 张
                                </small>
                              </div>
                              <button
                                className="btn compact bevel"
                                onClick={() =>
                                  void openRecord(d.id).catch((e) => setError(templateErrorHint(e)))
                                }
                              >
                                继续换商品
                              </button>
                            </li>
                          ))}
                      </ul>
                    )}
                    <div className="tw-subhead">
                      <strong>导出 {exports.length}</strong>
                      {exports.length > 5 && (
                        <button
                          className="btn compact bevel"
                          onClick={() => setShowAll((old) => ({ ...old, exports: !old.exports }))}
                        >
                          {showAll.exports ? '收起' : `查看全部 (${exports.length})`}
                        </button>
                      )}
                    </div>
                    {exports.length > 0 ? (
                      <ul className={'tw-recent-list' + (showAll.exports ? ' scroll' : '')}>
                        {(showAll.exports ? exports : exports.slice(0, 5))
                          .filter((ex) =>
                            ex.name.toLowerCase().includes(historyQuery.trim().toLowerCase()),
                          )
                          .map((ex) => (
                            <li key={ex.id}>
                              <div className="grow">
                                <strong className="truncate">{ex.name}</strong>
                                <small>
                                  {ex.status === 'succeeded'
                                    ? `ZIP · ${ex.file_count} 张 · ${formatBytes(ex.size)}`
                                    : ex.status === 'failed'
                                      ? '导出失败，未生成完整包'
                                      : ex.status === 'interrupted'
                                        ? '导出中断，请重新导出'
                                        : '正在导出'}
                                </small>
                              </div>
                              {ex.status === 'succeeded' && (
                                <button
                                  className="btn compact bevel"
                                  disabled={exportBusy === ex.id}
                                  onClick={() => void downloadExport(ex)}
                                >
                                  <Download size={14} /> 下载
                                </button>
                              )}
                            </li>
                          ))}
                      </ul>
                    ) : (
                      drafts.length === 0 && <p className="tw-empty">还没有草稿或导出记录。</p>
                    )}
                  </section>
                </aside>
              )}
            </div>
          )}
          {notice && (
            <div className="tw-toast" role="status">
              {notice}
            </div>
          )}
          {error && (
            <div className="tw-toast bad" role="alert">
              {error}
              <button aria-label="关闭错误提示" onClick={() => setError('')}>
                <X size={14} />
              </button>
            </div>
          )}
        </div>
      ) : draft && record ? (
        <div className={`tw-draft tw-panel-${panel}`}>
          <div className="tw-draft-top">
            <label className="tw-field inline grow">
              <span>草稿名称</span>
              <input
                aria-label="草稿名称"
                value={draft.name}
                maxLength={120}
                onChange={(e) =>
                  mutate((copy) => {
                    copy.name = e.target.value.slice(0, 120)
                  })
                }
              />
            </label>
            <span className="tw-draft-summary">
              图片数 <b>{draft.products.length}</b> · 规格数 <b>{draft.channels.length}</b> ·
              实际成片 <b>{totalOutputs}</b> 张
            </span>
            <span className={`bd-status tw-save-state`} role="status" data-state={phase}>
              {phase === 'saving' ? (
                <>
                  <LoaderCircle className="spin" size={14} /> 保存中
                </>
              ) : phase === 'saved' ? (
                <>
                  <Check size={14} /> 草稿已保存
                </>
              ) : phase === 'conflict' ? (
                '草稿冲突'
              ) : phase === 'failed' ? (
                '保存失败'
              ) : (
                '草稿'
              )}
            </span>
            {phase === 'failed' && (
              <button className="btn compact bevel" onClick={() => void saveNow()}>
                重试保存
              </button>
            )}
            {phase === 'conflict' && (
              <button
                className="btn compact bevel"
                disabled={mediaBusy > 0 || reloadingLatest}
                onClick={() => requestReloadLatest()}
              >
                载入最新草稿
              </button>
            )}
            {draft.products.length > 0 && (
              <>
                <button
                  className="btn bevel"
                  disabled={busy || mediaBusy > 0 || phase === 'conflict'}
                  onClick={() => inputAdd.current?.click()}
                >
                  <Upload size={15} /> 添加图片
                </button>
                <button
                  className="btn bevel"
                  disabled={busy || mediaBusy > 0 || phase === 'conflict'}
                  onClick={() => setPicker('append')}
                >
                  <FolderOpen size={15} /> 素材库
                </button>
              </>
            )}
            <button
              className="btn bevel"
              disabled={busy || mediaBusy > 0 || !draft.products.length || phase === 'conflict'}
              onClick={() => void enterSelection(true)}
            >
              <BadgePercent size={15} /> 批量改图
            </button>
            <button
              className="btn primary"
              disabled={busy || mediaBusy > 0 || !draft.products.length || phase === 'conflict'}
              onClick={() => void enterSelection()}
            >
              {busy ? <LoaderCircle className="spin" size={15} /> : <Layers size={15} />}
              进入批量选稿
            </button>
            <input
              hidden
              multiple
              type="file"
              accept="image/png,image/jpeg,image/webp"
              aria-label="导入新品图片"
              ref={inputAdd}
              disabled={busy || mediaBusy > 0 || phase === 'conflict'}
              onChange={(e: ChangeEvent<HTMLInputElement>) => {
                const files = Array.from(e.target.files || [])
                e.target.value = ''
                void addFiles(files)
              }}
            />
            <input
              hidden
              type="file"
              accept="image/png,image/jpeg,image/webp"
              aria-label="替换当前商品图片"
              ref={inputReplace}
              disabled={busy || mediaBusy > 0 || phase === 'conflict'}
              onChange={(e: ChangeEvent<HTMLInputElement>) => {
                const files = Array.from(e.target.files || [])
                e.target.value = ''
                void replaceFiles(files)
              }}
            />
          </div>
          {phase === 'conflict' && (
            <div className="tw-conflict" role="alert">
              另一窗口已保存了更新的草稿。本窗口修改仍保留在本地备份中，未覆盖服务器版本；请载入最新草稿后再合并修改。
            </div>
          )}
          {phase === 'failed' && phaseError && (
            <div className="tw-conflict" role="alert">
              {phaseError}。本窗口修改已保留，可点击「重试保存」，不会静默丢失。
            </div>
          )}
          {pendingRemoveChannel && (
            <div className="tw-confirm tw-remove-size" role="alertdialog" aria-label="取消输出尺寸确认">
              <p>
                取消 {ratioLabels[pendingRemoveChannel]}{' '}
                输出会从草稿移除该尺寸的画板；本次会话重新勾选可恢复刚调好的位置与尺寸，刷新后将从样板重置。是否取消该尺寸？
              </p>
              <div className="tw-actions">
                <button className="btn compact" onClick={() => setPendingRemoveChannel(undefined)}>
                  保留此尺寸
                </button>
                <button className="btn compact primary" onClick={confirmRemoveChannel}>
                  确认移除
                </button>
              </div>
            </div>
          )}
          <div className="tw-mobile-tabs" role="tablist" aria-label="样板工作区面板">
            {(
              [
                ['products', '商品列表'],
                ['preview', '预览'],
                ['editor', '调整'],
              ] as const
            ).map(([key, label]) => (
              <button
                key={key}
                role="tab"
                aria-selected={panel === key}
                aria-pressed={panel === key}
                onClick={() => setPanel(key)}
              >
                {label}
              </button>
            ))}
          </div>
          <div className="tw-draft-grid">
            <aside className="tw-products" aria-label="商品列表">
              <div className="tw-pane-head">
                <h3>商品图片</h3>
                <small>{draft.products.length} / 30</small>
                <div className="grow" />
              </div>
              {draft.products.length === 0 ? (
                <p className="tw-empty">
                  每批最多 30 张新品原图（PNG/JPEG/WebP，每张 ≤ 20 MB）。
                </p>
              ) : (
                <ol className="tw-product-list">
                  {draft.products.map((p, i) => (
                    <li key={p.id}>
                      <button
                        aria-label={`选择商品 ${i + 1}${p.product_name ? ' ' + p.product_name : ''}`}
                        aria-pressed={i === productIndex}
                        className={'tw-product' + (i === productIndex ? ' on' : '')}
                        onClick={() => {
                          setProductIndex(i)
                          setConfirm(undefined)
                          setPanel('preview')
                        }}
                      >
                        <span className="tw-product-thumb">
                          <ApiImage
                            url={'/api/v1/studio-batch/sources/' + p.media_key}
                            rev={p.media_key}
                            alt={`商品 ${i + 1} 图片`}
                          />
                        </span>
                        <span className="grow">
                          <strong className="truncate">
                            {i + 1}. {p.product_name || '未填写名称'}
                          </strong>
                          <small className="truncate">
                            {p.sku_id || '未填写 SKU'} · {p.media_width || '?'}×{p.media_height || '?'}
                          </small>
                        </span>
                      </button>
                    </li>
                  ))}
                </ol>
              )}
              {draft.products.length > 0 && (
                <small className="tw-hint">拖放到窗口可继续加入新品；替换单张请用右侧「替换图片」。</small>
              )}
            </aside>
            <section className="tw-preview-pane" aria-label="成片预览">
              <div className="tw-size-tabs" role="group" aria-label="输出尺寸">
                {RATIOS.map((ch) => {
                  const active = draft.channels.includes(ch)
                  return (
                    <span
                      key={ch}
                      className={
                        'tw-size-chip' +
                        (active ? ' on' : '') +
                        (active && channel === ch ? ' viewing' : '')
                      }
                    >
                      <input
                        type="checkbox"
                        aria-label={'选择输出尺寸 ' + ratioLabels[ch]}
                        checked={active}
                        disabled={active && draft.channels.length === 1}
                        onChange={() => requestToggleChannel(ch)}
                        title={active ? '取消此输出尺寸' : '增加此输出尺寸'}
                      />
                      <button
                        type="button"
                        aria-label={`查看 ${ratioLabels[ch]} 预览`}
                        aria-pressed={active && channel === ch}
                        onClick={() => {
                          if (!active) requestToggleChannel(ch)
                          else setChannel(ch)
                        }}
                      >
                        {ratioLabels[ch]}
                      </button>
                    </span>
                  )
                })}
              </div>
              {currentProduct && currentBoard ? (
                <>
                  <div
                    className="tw-preview-frame"
                    onDragOver={(e) => {
                      if (e.dataTransfer.types.includes('Files')) {
                        e.preventDefault()
                        e.stopPropagation()
                      }
                    }}
                    onDrop={(e) => {
                      e.preventDefault()
                      e.stopPropagation()
                      const files = Array.from(e.dataTransfer.files || [])
                      if (files.length) void replaceFiles(files)
                    }}
                  >
                    {preview?.product_id === currentProduct.id && preview.channel === channel ? (
                      <Base64Image
                        image={preview.image}
                        alt={`${currentProduct.product_name || '新品'} ${ratioLabels[channel]} 预览`}
                        className="tw-preview-image"
                      />
                    ) : previewLoading ? (
                      <span role="status" className="tw-muted">
                        <LoaderCircle className="spin" size={17} /> 正在生成预览…
                      </span>
                    ) : previewError ? (
                      <span className="tw-muted">调整后将重新生成预览</span>
                    ) : (
                      <span className="tw-muted">正在等待预览</span>
                    )}
                    {previewLoading && preview && (
                      <span className="tw-preview-busy" role="status">
                        <LoaderCircle className="spin" size={15} /> 更新中
                      </span>
                    )}
                  </div>
                  {previewError ? (
                    <p className="tw-error" role="alert">
                      {previewError}
                    </p>
                  ) : preview ? (
                    <p className="tw-muted tw-preview-caption">
                      预览 {preview.width}×{preview.height} · 与导出使用同一合成结果
                      {previewLoading ? ' · 更新中' : ''}
                    </p>
                  ) : null}
                  <p className="tw-muted">
                    当前：商品 {productIndex + 1}「{currentProduct.product_name || '未填写名称'}」·{' '}
                    {ratioLabels[channel]} · 可把新图片拖到此区域替换当前商品图片。
                  </p>
                </>
              ) : (
                <div className="tw-preview-empty">
                  <ImagePlus size={28} />
                  <h3>导入新品图片开始换商品</h3>
                  <p>沿用样板尺寸、构图与文字层；每件商品单独填写名称、卖点与价格。</p>
                  <div className="tw-actions">
                    <button
                      className="btn primary"
                      disabled={busy || mediaBusy > 0}
                      onClick={() => inputAdd.current?.click()}
                    >
                      <Upload size={15} /> 导入多张新品图片
                    </button>
                    <button
                      className="btn bevel"
                      disabled={busy || mediaBusy > 0}
                      onClick={() => setPicker('append')}
                    >
                      <FolderOpen size={15} /> 从项目素材库选择
                    </button>
                    <button
                      className="btn bevel"
                      disabled={busy || exampleBusy || mediaBusy > 0}
                      onClick={() => void loadExamplesIntoDraft()}
                    >
                      {exampleBusy ? (
                        <LoaderCircle className="spin" size={15} />
                      ) : (
                        <ImagePlus size={15} />
                      )}
                      用示例试一批
                    </button>
                  </div>
                </div>
              )}
            </section>
            <aside className="tw-editor-pane" aria-label="商品调整">
              {currentProduct && currentBoard ? (
                <>
                  <div className="tw-pane-head">
                    <h3>
                      调整商品 {productIndex + 1} / {draft.products.length}
                    </h3>
                    <div className="grow" />
                    <button
                      className="btn compact bevel"
                      disabled={busy || mediaBusy > 0 || phase === 'conflict'}
                      onClick={() => inputReplace.current?.click()}
                    >
                      替换图片
                    </button>
                  </div>
                  <div className="tw-fields">
                    <label className="tw-field">
                      <span>商品名称</span>
                      <input
                        aria-label="商品名称"
                        value={currentProduct.product_name}
                        maxLength={160}
                        onChange={(e) => updateField('product_name', e.target.value)}
                      />
                    </label>
                    <label className="tw-field">
                      <span>SKU</span>
                      <input
                        aria-label="SKU"
                        value={currentProduct.sku_id}
                        maxLength={64}
                        onChange={(e) => updateField('sku_id', e.target.value)}
                      />
                    </label>
                    <label className="tw-field">
                      <span>卖点</span>
                      <input
                        aria-label="卖点"
                        value={currentProduct.selling_point}
                        maxLength={300}
                        onChange={(e) => updateField('selling_point', e.target.value)}
                      />
                    </label>
                    <label className="tw-field">
                      <span>价格</span>
                      <input
                        aria-label="价格"
                        value={currentProduct.price}
                        maxLength={80}
                        onChange={(e) => updateField('price', e.target.value)}
                      />
                    </label>
                  </div>
                  <p className="tw-hint">
                    只修改当前商品；未填写的名称、卖点或价格会留空，不沿用旧商品文案。价格填 0 会正常显示。
                  </p>
                  {currentRef?.snapshot.brand && (
                    <div className="tw-brand-panel">
                      <h4>品牌套件快照</h4>
                      <p className="tw-hint tw-brand-note">
                        品牌名：{currentRef.snapshot.brand.brand_name || '未填写'}
                        {currentRef.snapshot.brand.slogan
                          ? ` · 口号：${currentRef.snapshot.brand.slogan}`
                          : ''}{' '}
                        · 主色 {currentRef.snapshot.brand.primary_color} · 文字色{' '}
                        {currentRef.snapshot.brand.text_color}（仅当前商品使用，不改全局设置）
                      </p>
                      <label className="tw-field compact">
                        <span>应用范围</span>
                        <select
                          aria-label="品牌应用范围"
                          value={brandScope}
                          onChange={(e) => setBrandScope(e.target.value as 'product' | 'channel')}
                        >
                          <option value="product">当前商品全部 {draft.channels.length} 个尺寸</option>
                          <option value="channel">仅当前规格 {ratioLabels[channel]}</option>
                        </select>
                      </label>
                      <div className="tw-actions">
                        <button
                          className="btn compact bevel"
                          disabled={busy}
                          onClick={() => applyBrand('color')}
                        >
                          应用品牌色
                        </button>
                        <button
                          className="btn compact bevel"
                          disabled={busy}
                          onClick={() => applyBrand('text')}
                        >
                          应用品牌文字
                        </button>
                        {currentProduct.brand_backup && (
                          <button
                            className="btn compact bevel"
                            disabled={busy}
                            onClick={restoreBrand}
                          >
                            恢复品牌应用前
                          </button>
                        )}
                      </div>
                      <small className="tw-hint">
                        作用范围：
                        {brandScope === 'channel'
                          ? `仅 ${ratioLabels[channel]}`
                          : `当前商品全部 ${draft.channels.length} 个尺寸`}
                        ；品牌主色用于底色，文字色用于文字层，品牌名/口号填入对应可编辑层，可一键恢复。
                      </small>
                    </div>
                  )}
                  <div className="tw-board-controls">
                    <h4>构图（仅 {ratioLabels[channel]}）</h4>
                    <label className="tw-range">
                      <span>水平位置 {Math.round(currentBoard.x * 100)}%</span>
                      <input
                        type="range"
                        aria-label="水平位置"
                        min={0}
                        max={100}
                        value={Math.round(currentBoard.x * 100)}
                        onChange={(e) => updateBoard({ x: Number(e.target.value) / 100 })}
                      />
                    </label>
                    <label className="tw-range">
                      <span>垂直位置 {Math.round(currentBoard.y * 100)}%</span>
                      <input
                        type="range"
                        aria-label="垂直位置"
                        min={0}
                        max={100}
                        value={Math.round(currentBoard.y * 100)}
                        onChange={(e) => updateBoard({ y: Number(e.target.value) / 100 })}
                      />
                    </label>
                    <label className="tw-range">
                      <span>缩放 {Math.round(currentBoard.zoom * 100)}%</span>
                      <input
                        type="range"
                        aria-label="缩放"
                        min={30}
                        max={300}
                        value={Math.round(currentBoard.zoom * 100)}
                        onChange={(e) => updateBoard({ zoom: Number(e.target.value) / 100 })}
                      />
                    </label>
                    <div className="tw-control-row">
                      <label className="tw-field compact">
                        <span>填充</span>
                        <select
                          aria-label="填充方式"
                          value={currentBoard.fill}
                          onChange={(e) =>
                            updateBoard({ fill: fillSchema.parse(e.target.value) })
                          }
                        >
                          <option value="extend">延展补边</option>
                          <option value="solid">纯色底</option>
                          <option value="cover">铺满裁切</option>
                        </select>
                      </label>
                      <label className="tw-field compact">
                        <span>底色</span>
                        <input
                          type="color"
                          aria-label="底色"
                          value={currentBoard.paper}
                          onChange={(e) => updateBoard({ paper: e.target.value })}
                        />
                      </label>
                      <label className="tw-field compact">
                        <span>淡色层</span>
                        <select
                          aria-label="背景淡色层"
                          value={currentBoard.veil}
                          onChange={(e) =>
                            updateBoard({ veil: veilSchema.parse(e.target.value) })
                          }
                        >
                          <option value="none">无</option>
                          <option value="cream">暖米色</option>
                          <option value="blue">冰蓝</option>
                          <option value="ice">冷白</option>
                        </select>
                      </label>
                    </div>
                  </div>
                  <div className="tw-items">
                    <h4>可编辑文字层 ({currentBoard.items.length}/40)</h4>
                    {currentBoard.items.length === 0 && (
                      <p className="tw-hint">画板暂无文字层，可添加标题、卖点、价格或自定义文字。</p>
                    )}
                    {currentBoard.items.map((item) => {
                      const bound =
                        item.role === 'title'
                          ? currentProduct.product_name
                          : item.role === 'selling'
                            ? currentProduct.selling_point
                            : item.role === 'price'
                              ? currentProduct.price
                              : item.sample_text
                      return (
                        <div className="tw-item-card" key={item.id}>
                          <div className="tw-item-head">
                            <strong>
                              {roleLabels[item.role]} · {item.name}
                            </strong>
                            <input
                              type="color"
                              aria-label={`${item.name}颜色`}
                              value={item.color}
                              onChange={(e) =>
                                updateItem(item.id, {
                                  color: /^#[0-9a-fA-F]{6}$/.test(e.target.value)
                                    ? e.target.value
                                    : item.color,
                                })
                              }
                            />
                            <input
                              type="number"
                              aria-label={`${item.name}字号`}
                              min={0.005}
                              max={2}
                              step={0.005}
                              value={item.size}
                              onChange={(e) => {
                                const v = Number(e.target.value)
                                if (Number.isFinite(v)) updateItem(item.id, { size: Math.max(0.005, Math.min(2, v)) })
                              }}
                            />
                            <button
                              className="btn icon compact"
                              aria-label={`移除文字层 ${item.name}`}
                              onClick={() => removeItem(item.id)}
                            >
                              <Trash2 size={14} />
                            </button>
                          </div>
                          <input
                            className="tw-item-text"
                            aria-label={`${item.name}文字`}
                            value={bound}
                            maxLength={item.role === 'title' || item.role === 'selling' || item.role === 'price' ? 300 : 300}
                            placeholder={
                              item.role === 'title'
                                ? '填写商品名称'
                                : item.role === 'selling'
                                  ? '填写卖点'
                                  : item.role === 'price'
                                    ? '填写价格，例如 0 或 ¥29'
                                    : '填写这件商品的文字'
                            }
                            onChange={(e) => {
                              if (item.role === 'title') updateField('product_name', e.target.value)
                              else if (item.role === 'selling') updateField('selling_point', e.target.value)
                              else if (item.role === 'price') updateField('price', e.target.value)
                              else updateItem(item.id, { sample_text: e.target.value })
                            }}
                          />
                          <div className="tw-item-grid">
                            {(
                              [
                                ['x', 'X 位置'],
                                ['y', 'Y 位置'],
                                ['w', '宽度'],
                                ['h', '高度'],
                              ] as const
                            ).map(([key, label]) => (
                              <label key={key}>
                                <span>{label}</span>
                                <input
                                  type="number"
                                  aria-label={`${item.name}${label}`}
                                  step={0.01}
                                  value={item[key]}
                                  onChange={(e) => {
                                    const v = Number(e.target.value)
                                    if (Number.isFinite(v))
                                      updateItem(item.id, {
                                        [key]:
                                          key === 'x' || key === 'y'
                                            ? Math.max(-2, Math.min(2, v))
                                            : Math.max(0.01, Math.min(3, v)),
                                      })
                                  }}
                                />
                              </label>
                            ))}
                          </div>
                        </div>
                      )
                    })}
                    <div className="tw-add-text">
                      <select
                        aria-label="添加文字类型"
                        value={addRole}
                        onChange={(e) => setAddRole(e.target.value as Role)}
                      >
                        <option value="title">标题（使用商品名称）</option>
                        <option value="selling">卖点（使用卖点）</option>
                        <option value="price">价格（使用价格）</option>
                        <option value="brand">品牌文字</option>
                        <option value="custom">自定义文字</option>
                      </select>
                      <button
                        className="btn compact bevel"
                        disabled={currentBoard.items.length >= 40}
                        onClick={addText}
                      >
                        <Plus size={14} /> 添加文字层
                      </button>
                    </div>
                  </div>
                  <div className="tw-compose-actions">
                    <button
                      className="btn compact bevel"
                      disabled={busy}
                      onClick={() => setPicker('replace')}
                    >
                      从素材库替换图片
                    </button>
                    <button
                      className="btn compact bevel"
                      disabled={busy}
                      onClick={() => setConfirm({ kind: 'restore' })}
                    >
                      <RefreshCw size={14} /> 恢复样板构图
                    </button>
                    <select
                      aria-label="更换当前商品样板"
                      value=""
                      disabled={busy}
                      onChange={(e) => {
                        if (e.target.value)
                          setConfirm({ kind: 'changeTemplate', templateId: e.target.value })
                      }}
                    >
                      <option value="">更换当前商品样板…</option>
                      {activeTemplates.map((t) => (
                        <option value={t.id} key={t.id}>
                          {t.builtin ? '内置 · ' : ''}
                          {t.name}
                        </option>
                      ))}
                    </select>
                    <button
                      className="btn compact bevel tw-danger"
                      disabled={busy}
                      onClick={() => setConfirm({ kind: 'remove' })}
                    >
                      <Trash2 size={14} /> 移除当前商品
                    </button>
                  </div>
                  {confirm && (
                    <div className="tw-confirm" role="alertdialog" aria-label="确认操作">
                      <p>
                        {confirm.kind === 'remove'
                          ? '仅从当前草稿移除这件商品，不删除原图、已套用的旧稿或已导出文件。'
                          : confirm.kind === 'restore'
                            ? '按当前商品所用样板恢复构图与文字层布局，只影响当前商品，不影响其他商品或样板库。'
                            : '只更换当前商品的样板构图与文字层布局，其他商品和样板库保持不变。'}
                      </p>
                      <div className="tw-actions">
                        <button className="btn compact" onClick={() => setConfirm(undefined)}>
                          取消
                        </button>
                        <button
                          className="btn compact primary"
                          onClick={() => {
                            if (confirm.kind === 'remove') removeCurrent()
                            else if (confirm.kind === 'restore') restoreCurrent()
                            else applyTemplateToCurrent(confirm.templateId)
                          }}
                        >
                          确认
                        </button>
                      </div>
                    </div>
                  )}
                </>
              ) : (
                <p className="tw-empty">导入或选择一件商品后，可在这里调整名称、卖点、价格、构图与文字层。</p>
              )}
            </aside>
          </div>
          {notice && (
            <div className="tw-toast" role="status">
              {notice}
            </div>
          )}
          {error && (
            <div className="tw-toast bad" role="alert">
              {error}
              <button aria-label="关闭错误提示" onClick={() => setError('')}>
                <X size={14} />
              </button>
            </div>
          )}
        </div>
      ) : (
        <div className="tw-loading">
          {loading ? (
            <p role="status" className="tw-muted">
              <LoaderCircle className="spin" size={16} /> 正在载入样板工作区…
            </p>
          ) : (
            <button className="btn bevel" onClick={() => void leaveDraft('library')}>
              返回样板库
            </button>
          )}
        </div>
      )}
      {confirmReload && (
        <div
          ref={confirmReloadRef}
          className="tw-overlay"
          role="alertdialog"
          aria-modal="true"
          aria-label="载入最新草稿会丢弃本地修改"
          tabIndex={-1}
        >
          <div className="tw-overlay-card tw-nav-card">
            <header className="tw-overlay-head">
              <h3>载入最新草稿会丢弃本地修改</h3>
            </header>
            <p>
              将先读取最新草稿，确认后再替换当前页面。以下本地内容尚未保存成功，载入后会丢失：
            </p>
            <ul className="tw-conflict-list">
              {confirmReload.summary.map((item) => (
                <li key={item}>{item}</li>
              ))}
            </ul>
            <p className="tw-muted">
              不会覆盖服务器版本，也不会先自动保存；如果读取失败，当前输入与本地备份都会保留。
            </p>
            <div className="tw-actions">
              <button
                className="btn bevel"
                disabled={reloadingLatest}
                onClick={() => setConfirmReload(null)}
              >
                继续编辑（保留本地修改）
              </button>
              <button
                className="btn primary tw-danger"
                disabled={reloadingLatest}
                onClick={() => void performReloadLatest()}
              >
                {reloadingLatest ? '正在读取最新草稿…' : '放弃本地修改并载入'}
              </button>
            </div>
          </div>
        </div>
      )}
      {picker && (
        <PickerOverlay
          mode={picker}
          templates={templates}
          projectId={s.id || undefined}
          close={() => setPicker(undefined)}
          onImported={async (imports, mode) => addImported(imports, mode)}
          onProjectAssets={s.id ? crossToProject : undefined}
          onTemplateDraft={crossToDraft}
        />
      )}
      {saveTplOpen && (
        <SaveTemplateDialog
          s={s}
          close={() => setSaveTplOpen(false)}
          onCreated={() => void loadLibrary()}
          onDone={() => {
            setSaveTplOpen(false)
            void loadLibrary()
          }}
          onUse={(tpl: TemplateDetail) => {
            setSaveTplOpen(false)
            void startFromTemplate(tpl.id)
          }}
        />
      )}
    </DeskDialog>
  )
}

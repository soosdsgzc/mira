import { useEffect, useLayoutEffect, useRef, useState, type ChangeEvent, type RefObject } from 'react'
import {
  Check,
  BadgePercent,
  Boxes,
  PackageCheck,
  Circle,
  CircleCheck,
  CircleX,
  Download,
  ImagePlus,
  LoaderCircle,
  Maximize2,
  Minus,
  PencilLine,
  Plus,
  Save,
  Trash2,
  X,
} from 'lucide-react'
import { StudioError, validateImage } from './api'
import { errMsg } from './studio'
import { stage } from './desk'
import type { DeskProps } from './DeskWindows'
import { DeskDialog, DeskHeader } from './DeskUI'
import {
  RATIOS,
  approvedCandidates,
  cloneBoard,
  countStatuses,
  filterCandidates,
  fillSchema,
  formatBytes,
  newTemplateItem,
  ratioLabels,
  roleLabels,
  saveSelectionExport,
  selectionCandidateSchema,
  statusLabels,
  statusOrder,
  SelectionWriter,
  templateApi,
  templateErrorHint,
  veilSchema,
  type ExportCheck,
  type FilterStatus,
  type RatioKey,
  type Role,
  type SelectionCandidate,
  type SelectionDetail,
  type SelectionExport,
  type Status,
  type TemplateBoard,
  type TemplateItem,
} from './templates'
import { ApiImage, Base64Image } from './TemplateMedia'
import SaveTemplateDialog from './SaveTemplateDialog'
import './workspace-templates.css'

type EditState = {
  fields: { sku_id: string; product_name: string; selling_point: string; price: string }
  board: TemplateBoard
  media?: { key: string; name: string }
}

const filterOptions: FilterStatus[] = ['all', ...statusOrder]
const filterLabel = (f: FilterStatus) => (f === 'all' ? '全部' : statusLabels[f])
const channelLabel = (ch: string) =>
  (RATIOS as readonly string[]).includes(ch) ? ratioLabels[ch as RatioKey] : ch
const PAGE_SIZE = 60

function exportTimeLabel(value: string) {
  const when = new Date(value)
  if (!Number.isFinite(when.getTime())) return value || '时间未知'
  const pad = (n: number) => String(n).padStart(2, '0')
  return (
    when.getFullYear() +
    '-' +
    pad(when.getMonth() + 1) +
    '-' +
    pad(when.getDate()) +
    ' ' +
    pad(when.getHours()) +
    ':' +
    pad(when.getMinutes()) +
    ':' +
    pad(when.getSeconds())
  )
}

function exportScopeLabel(ex: SelectionExport) {
  const base =
    ex.filter === 'all'
      ? '全部'
      : statusLabels[ex.filter as Status] || ex.filter.trim() || '范围未注明'
  return base + (ex.crosses_filter ? ' · 跨筛选' : '')
}

function exportStatusLabel(ex: SelectionExport) {
  return ex.status === 'succeeded'
    ? '已完成'
    : ex.status === 'failed'
      ? '失败'
      : ex.status === 'interrupted'
        ? '已中断'
        : ex.status
}
type PendingExport = {
  request_id: string
  revision: number
  candidate_ids: string[]
  filter: FilterStatus
}
const pendingKey = (selectionId: string) => `mira.selectionExport.${selectionId}`
const editDraftKey = (selectionId: string, candidateId: string) =>
  `mira.selectionEdit.${selectionId}.${candidateId}`

const MODAL_FOCUSABLE =
  'button:not([disabled]), a[href], summary, input:not([disabled]):not([type="hidden"]), select:not([disabled]), textarea:not([disabled]), [contenteditable="true"], [tabindex]:not([tabindex="-1"])'

type ModalFocusEntry = {
  token: object
  root: () => HTMLElement | null
  recover: () => void
}
const modalFocusStack: ModalFocusEntry[] = []
let lastModalTrigger: HTMLElement | null = null

if (typeof document !== 'undefined') {
  const rememberTrigger = (event: Event) => {
    const target =
      event.target instanceof Element
        ? event.target.closest<HTMLElement>(
            'button, a[href], input, select, textarea, [role="button"], [tabindex]',
          )
        : null
    if (target) lastModalTrigger = target
  }
  document.addEventListener('pointerdown', rememberTrigger, true)
  document.addEventListener('click', rememberTrigger, true)
}

function dialogIsOpen(dialog: HTMLDialogElement) {
  return dialog.open || dialog.hasAttribute('open')
}

function openDialogs() {
  return Array.from(document.querySelectorAll<HTMLDialogElement>('dialog')).filter(dialogIsOpen)
}

function dialogTouched(records: MutationRecord[]) {
  return records.some((record) => {
    if (record.type === 'attributes')
      return typeof HTMLDialogElement !== 'undefined' && record.target instanceof HTMLDialogElement
    const nodes = [...record.addedNodes, ...record.removedNodes]
    return nodes.some(
      (node) =>
        (typeof HTMLDialogElement !== 'undefined' && node instanceof HTMLDialogElement) ||
        (node instanceof Element && !!node.querySelector('dialog')),
    )
  })
}

function modalFocusable(root: HTMLElement) {
  return Array.from(root.querySelectorAll<HTMLElement>(MODAL_FOCUSABLE)).filter((el) => {
    const owner = el.closest('dialog')
    return (
      el.tabIndex >= 0 &&
      !el.hasAttribute('hidden') &&
      el.getAttribute('aria-hidden') !== 'true' &&
      !el.closest('[hidden], [inert], [aria-hidden="true"]') &&
      (!owner || dialogIsOpen(owner)) &&
      (el.tagName === 'SUMMARY' || !el.closest('details:not([open])'))
    )
  })
}

/**
 * Custom aria-modal overlays in these two workspaces are div layers inside the
 * native workspace dialog. Keep keyboard focus in the topmost layer, recover it
 * when async state replaces the focused control, and return it to the source.
 * Escape and all other shortcuts are intentionally left to existing handlers.
 */
export function useModalFocus<T extends HTMLElement>(ref: RefObject<T | null>, active = true) {
  const token = useRef({}).current
  const previous = useRef<HTMLElement | null>(null)
  const lastFocused = useRef<HTMLElement | null>(null)
  // Native dialogs already open below the workspace dialog that hosts this
  // custom layer are background, not dialogs stacked above this layer.
  const belowDialogs = useRef<Set<HTMLDialogElement>>(new Set())

  function isTop() {
    return modalFocusStack[modalFocusStack.length - 1]?.token === token
  }
  function nativeDialogAbove(root: HTMLElement) {
    const below = belowDialogs.current
    for (const dialog of Array.from(below)) {
      if (!dialog.isConnected || !dialogIsOpen(dialog)) below.delete(dialog)
    }
    return openDialogs().some(
      (dialog) => !dialog.contains(root) && !below.has(dialog),
    )
  }
  function recover() {
    if (!isTop()) return
    const root = ref.current
    if (!root || nativeDialogAbove(root)) return
    const current = document.activeElement
    if (current instanceof HTMLElement && root.contains(current)) {
      if (current !== root) lastFocused.current = current
      return
    }
    const items = modalFocusable(root)
    const preferred = lastFocused.current
    const target =
      preferred && root.contains(preferred) && items.includes(preferred)
        ? preferred
        : (items[0] ?? root)
    if (target === root) root.focus({ preventScroll: true })
    else target.focus({ preventScroll: true })
  }

  useLayoutEffect(() => {
    if (!active) return
    const root = ref.current
    if (!root) return
    if (!root.hasAttribute('tabindex')) root.setAttribute('tabindex', '-1')
    const host = root.closest('dialog')
    const baseline = new Set<HTMLDialogElement>()
    if (host && dialogIsOpen(host)) {
      for (const dialog of openDialogs()) {
        if (dialog.contains(root) || root.contains(dialog) || host.contains(dialog)) continue
        baseline.add(dialog)
      }
    }
    belowDialogs.current = baseline
    const activeElement = document.activeElement
    const fallback =
      activeElement instanceof HTMLElement && activeElement !== document.body
        ? activeElement
        : lastModalTrigger
    previous.current = fallback && fallback.isConnected ? fallback : null
    lastModalTrigger = null
    lastFocused.current = null
    const entry: ModalFocusEntry = {
      token,
      root: () => ref.current,
      recover: () => recover(),
    }
    modalFocusStack.push(entry)
    const focusInitial = () => {
      if (!isTop() || nativeDialogAbove(root)) return
      const items = modalFocusable(root)
      const target = items[0] ?? root
      if (target === root) root.focus({ preventScroll: true })
      else target.focus({ preventScroll: true })
      if (target !== root) lastFocused.current = target
    }
    focusInitial()
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Tab' || event.defaultPrevented) return
      if (event.isComposing || event.keyCode === 229) return
      if (event.altKey || event.ctrlKey || event.metaKey) return
      if (!isTop()) return
      const currentRoot = ref.current
      if (!currentRoot || nativeDialogAbove(currentRoot)) return
      const items = modalFocusable(currentRoot)
      if (!items.length) {
        event.preventDefault()
        event.stopPropagation()
        currentRoot.focus({ preventScroll: true })
        return
      }
      const activeNow =
        document.activeElement instanceof HTMLElement ? document.activeElement : null
      const index = activeNow ? items.indexOf(activeNow) : -1
      event.preventDefault()
      event.stopPropagation()
      const next =
        index === -1
          ? event.shiftKey
            ? items.length - 1
            : 0
          : (index + (event.shiftKey ? -1 : 1) + items.length) % items.length
      items[next].focus({ preventScroll: true })
      lastFocused.current = items[next]
    }
    const onFocusIn = (event: FocusEvent) => {
      if (!isTop()) return
      const currentRoot = ref.current
      if (!currentRoot || nativeDialogAbove(currentRoot)) return
      const target = event.target
      if (target instanceof Node && currentRoot.contains(target)) {
        if (target instanceof HTMLElement && target !== currentRoot)
          lastFocused.current = target
        return
      }
      recover()
    }
    document.addEventListener('keydown', onKeyDown, true)
    document.addEventListener('focusin', onFocusIn, true)
    const observer =
      typeof MutationObserver !== 'undefined'
        ? new MutationObserver(() => recover())
        : undefined
    observer?.observe(root, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ['disabled', 'hidden', 'aria-hidden', 'inert'],
    })
    const dialogObserver =
      typeof MutationObserver !== 'undefined'
        ? new MutationObserver((records) => {
            if (dialogTouched(records)) recover()
          })
        : undefined
    dialogObserver?.observe(document.body, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ['open'],
    })
    return () => {
      observer?.disconnect()
      dialogObserver?.disconnect()
      belowDialogs.current = new Set()
      document.removeEventListener('keydown', onKeyDown, true)
      document.removeEventListener('focusin', onFocusIn, true)
      const index = modalFocusStack.indexOf(entry)
      if (index >= 0) modalFocusStack.splice(index, 1)
      const top = modalFocusStack[modalFocusStack.length - 1]
      const topRoot = top?.root()
      const prev = previous.current
      if (top && (!topRoot || !prev || !topRoot.contains(prev))) {
        top.recover()
        return
      }
      if (
        prev &&
        prev.isConnected &&
        !prev.hasAttribute('disabled') &&
        !prev.closest('[hidden], [inert]')
      ) {
        prev.focus({ preventScroll: true })
      } else {
        top?.recover()
      }
    }
  }, [active, ref, token])

  useLayoutEffect(() => {
    if (active) recover()
  })
}
function loadPendingExport(selectionId: string): PendingExport | undefined {
  try {
    const raw = localStorage.getItem(pendingKey(selectionId))
    if (!raw) return
    const parsed = JSON.parse(raw) as Partial<PendingExport>
    if (
      typeof parsed.request_id !== 'string' ||
      !/^[a-f0-9]{32}$/.test(parsed.request_id) ||
      typeof parsed.revision !== 'number' ||
      !Array.isArray(parsed.candidate_ids) ||
      !parsed.candidate_ids.every((id) => typeof id === 'string') ||
      !['all', 'unselected', 'approved', 'needs_revision', 'rejected'].includes(
        parsed.filter ?? '',
      )
    )
      return
    return parsed as PendingExport
  } catch {
    return
  }
}
function savePendingExport(selectionId: string, pending: PendingExport) {
  try {
    localStorage.setItem(pendingKey(selectionId), JSON.stringify(pending))
  } catch {
    /* best effort; in-memory ref still protects this session */
  }
}
function clearPendingExport(selectionId: string) {
  try {
    localStorage.removeItem(pendingKey(selectionId))
  } catch {
    /* ignore */
  }
}

function StatusIcon({ status, size = 14 }: { status: Status; size?: number }) {
  if (status === 'approved') return <CircleCheck size={size} aria-hidden="true" />
  if (status === 'needs_revision') return <PencilLine size={size} aria-hidden="true" />
  if (status === 'rejected') return <CircleX size={size} aria-hidden="true" />
  return <Circle size={size} aria-hidden="true" />
}

const versionConflictCodes = new Set([
  'REVISION_CONFLICT',
  'DRAFT_CHANGED',
  'APPROVAL_CHANGED',
  'STALE_APPROVAL',
  'NO_APPROVED',
  'CANDIDATE_UNAVAILABLE',
  'ID_CONFLICT',
])
function isVersionConflictError(error: unknown): error is StudioError {
  return error instanceof StudioError && versionConflictCodes.has(error.code)
}

function fieldText(item: TemplateItem, fields: EditState['fields']) {
  if (item.role === 'title') return fields.product_name
  if (item.role === 'selling') return fields.selling_point
  if (item.role === 'price') return fields.price
  return item.sample_text
}

function LazyCandidateThumb({
  url,
  rev,
  alt,
}: {
  url: string
  rev: string
  alt: string
}) {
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
    <span ref={ref} className="tw-thumb-img">
      {visible ? (
        <ApiImage url={url} rev={rev} alt={alt} />
      ) : (
        <span className="tw-thumb-placeholder" aria-hidden="true" />
      )}
    </span>
  )
}

function InspectedImage({ item, close }: { item: SelectionCandidate; close: () => void }) {
  const stage = useRef<HTMLDivElement>(null)
  const [canEnlarge, setCanEnlarge] = useState(false)
  const [actual, setActual] = useState(false)
  const title = `${item.index}. ${item.product_name || '未填写名称'} · ${channelLabel(item.channel_key)}`

  useLayoutEffect(() => {
    const area = stage.current!
    const measure = () => {
      const photo = area.querySelector('img')
      if (!photo?.naturalWidth || !area.clientWidth || !area.clientHeight) return
      const larger = photo.naturalWidth > area.clientWidth || photo.naturalHeight > area.clientHeight
      setCanEnlarge(larger)
      if (!larger) setActual(false)
    }
    // ApiImage resolves the file after the dialog has opened.
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(measure)
    observer?.observe(area)
    area.addEventListener('load', measure, true)
    measure()
    return () => {
      observer?.disconnect()
      area.removeEventListener('load', measure, true)
    }
  }, [])

  useLayoutEffect(() => {
    const area = stage.current!
    area.scrollLeft = actual ? (area.scrollWidth - area.clientWidth) / 2 : 0
    area.scrollTop = actual ? (area.scrollHeight - area.clientHeight) / 2 : 0
  }, [actual])

  return (
    <>
      <header>
        <strong title={title}>{title}</strong>
        <span className="tw-image-size">{item.width}×{item.height}</span>
        {canEnlarge && (
          <button
            className="btn compact tw-scale"
            type="button"
            title={actual ? '显示整张成片' : '按原始尺寸显示，滚动查看细节'}
            onClick={() => setActual((value) => !value)}
          >
            {actual ? '适应窗口' : '原始尺寸'}
          </button>
        )}
        <button
          className="btn bevel compact"
          aria-label="关闭大图检查"
          onClick={close}
        >
          <X size={16} /> 关闭
        </button>
      </header>
      <div
        ref={stage}
        className="tw-lightbox-stage"
        data-scale={actual ? 'original' : 'fit'}
        tabIndex={actual ? 0 : undefined}
        role={actual ? 'region' : undefined}
        aria-label={actual ? '原始尺寸，使用方向键滚动查看成片' : undefined}
      >
        <ApiImage
          url={item.file_url}
          rev={item.sha256}
          alt={`${item.product_name || '商品'} 大图检查`}
          contain
        />
      </div>
    </>
  )
}

type HitGroup = { term: string; suggestion: string; locations: string[] }

function groupComplianceHits(hits: Record<string, unknown>[]): HitGroup[] {
  const map = new Map<string, { term: string; suggestion: string; map: Map<string, string> }>()
  for (const hit of hits) {
    const term = typeof hit.term === 'string' ? hit.term.trim() : ''
    if (!term) continue
    const suggestion =
      typeof hit.suggestion === 'string' && hit.suggestion.trim()
        ? hit.suggestion.trim()
        : '请修改该表述'
    let group = map.get(term)
    if (!group) {
      group = { term, suggestion, map: new Map() }
      map.set(term, group)
    }
    const index = typeof hit.index === 'number' ? hit.index : null
    const product = typeof hit.product_name === 'string' ? hit.product_name.trim() : ''
    const sku = typeof hit.sku_id === 'string' ? hit.sku_id.trim() : ''
    const channel = typeof hit.channel_key === 'string' ? hit.channel_key.trim() : ''
    const parts: string[] = []
    if (index !== null) parts.push(`第 ${index} 张`)
    if (product) parts.push(product)
    if (sku) parts.push(`SKU ${sku}`)
    if (channel) parts.push(channel)
    const location = parts.join(' · ') || '待导出清单成片'
    const candidateId = typeof hit.candidate_id === 'string' ? hit.candidate_id : ''
    const key = candidateId || `${index ?? ''}|${product}|${sku}|${channel}` || location
    if (!group.map.has(key)) group.map.set(key, location)
  }
  return Array.from(map.values()).map((g) => ({
    term: g.term,
    suggestion: g.suggestion,
    locations: Array.from(g.map.values()),
  }))
}

export default function SelectionWorkspace({ s, win }: DeskProps) {
  const [selection, setSelection] = useState<SelectionDetail>()
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [filter, setFilter] = useState<FilterStatus>('all')
  const [currentId, setCurrentId] = useState(win.focusId ?? '')
  const initialFocus = useRef(win.focusId)
  const [multi, setMulti] = useState<Set<string>>(new Set())
  const [tab, setTab] = useState<'review' | 'edit'>('review')
  const [mobilePanel, setMobilePanel] = useState<'thumbs' | 'big' | 'side'>('big')
  const [zoom, setZoom] = useState(1)
  const [inspecting, setInspecting] = useState(false)
  const [phase, setPhase] = useState<'empty' | 'saving' | 'saved' | 'failed' | 'conflict'>('empty')
  const [phaseError, setPhaseError] = useState('')
  const [edit, setEdit] = useState<EditState>()
  const [editBusy, setEditBusy] = useState(false)
  const [editError, setEditError] = useState('')
  const [addRole, setAddRole] = useState<Role>('custom')
  const [saveTplOpen, setSaveTplOpen] = useState(false)
  const [exportsList, setExportsList] = useState<SelectionExport[]>([])
  const [historyExpanded, setHistoryExpanded] = useState(false)
  const [exportOpen, setExportOpen] = useState(false)
  const [exportCheck, setExportCheck] = useState<ExportCheck>()
  const [exportLoading, setExportLoading] = useState(false)
  const [exportError, setExportError] = useState('')
  const [exportConfirm, setExportConfirm] = useState(false)
  const [exportRecord, setExportRecord] = useState<SelectionExport>()
  const [exporting, setExporting] = useState(false)
  const [exportBusyId, setExportBusyId] = useState('')
  const [viewRemoved, setViewRemoved] = useState(false)
  const [page, setPage] = useState(1)
  const [editCandidateId, setEditCandidateId] = useState('')
  const [editPreview, setEditPreview] = useState<
    Awaited<ReturnType<typeof templateApi.editPreview>>
  >()
  const [editPreviewLoading, setEditPreviewLoading] = useState(false)
  const [editPreviewError, setEditPreviewError] = useState('')
  const [navConfirm, setNavConfirm] = useState<{ label: string; action: () => void } | null>(
    null,
  )
  const [compareOriginal, setCompareOriginal] = useState(false)
  const [conflictNotice, setConflictNotice] = useState<
    { kind: 'selection' | 'draft'; message: string } | null
  >(null)
  const [confirmLatest, setConfirmLatest] = useState<{
    kind: 'selection' | 'draft'
    draftId?: string
    summary: string[]
  } | null>(null)
  const [reloadingLatest, setReloadingLatest] = useState(false)
  const [exportCanRetry, setExportCanRetry] = useState(false)
  const [exportRetrySameId, setExportRetrySameId] = useState(false)
  const [replaceBusy, setReplaceBusy] = useState(false)
  const rootRef = useRef<HTMLDivElement>(null)
  const thumbListRef = useRef<HTMLOListElement>(null)
  const editPreviewSeq = useRef(0)
  const replaceBusyRef = useRef(false)
  const replaceSeq = useRef(0)
  const editSession = useRef(0)
  const leaveLock = useRef(false)
  const pendingExport = useRef<
    { request_id: string; revision: number; candidate_ids: string[]; filter: FilterStatus } | undefined
  >(undefined)
  const live = useRef(true)
  const selectionRef = useRef<SelectionDetail | undefined>(undefined)
  const writerRef = useRef<SelectionWriter | undefined>(undefined)
  if (!writerRef.current)
    writerRef.current = new SelectionWriter(
      (p, e) => {
        setPhase(p)
        setPhaseError(e || '')
      },
      (record) => {
        if (!live.current) return
        setSelection((prev) => (prev && prev.id === record.id ? record : prev))
        selectionRef.current = record
      },
    )
  const writer = writerRef.current
  const [writerReady, setWriterReady] = useState(false)
  const fileInput = useRef<HTMLInputElement>(null)
  const shortcutGuard = useRef({ inspecting: false, exportOpen: false, saveTplOpen: false })
  const booted = useRef(false)
  const requestToken = () =>
    typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
      ? crypto.randomUUID().replaceAll('-', '')
      : Array.from({ length: 32 }, () => Math.floor(Math.random() * 16).toString(16)).join('')

  useEffect(() => {
    live.current = true
    return () => {
      live.current = false
    }
  }, [])
  useLayoutEffect(() => {
    const g = shortcutGuard.current
    g.inspecting = inspecting
    g.exportOpen = exportOpen
    g.saveTplOpen = saveTplOpen
  }, [inspecting, exportOpen, saveTplOpen])
  useEffect(() => {
    if (!notice) return
    const timer = window.setTimeout(() => setNotice(''), 4500)
    return () => window.clearTimeout(timer)
  }, [notice])
  useEffect(() => {
    if (!navConfirm) return
    function escape(e: KeyboardEvent) {
      if (e.key === 'Escape' && !editBusy) {
        e.preventDefault()
        e.stopPropagation()
        setNavConfirm(null)
      }
    }
    window.addEventListener('keydown', escape, true)
    return () => window.removeEventListener('keydown', escape, true)
  }, [navConfirm, editBusy])
  useEffect(() => {
    if (!confirmLatest) return
    function escape(e: KeyboardEvent) {
      if (e.key === 'Escape' && !reloadingLatest) {
        e.preventDefault()
        e.stopPropagation()
        setConfirmLatest(null)
      }
    }
    window.addEventListener('keydown', escape, true)
    return () => window.removeEventListener('keydown', escape, true)
  }, [confirmLatest, reloadingLatest])
  useEffect(() => {
    if (!exportOpen) return
    function escape(e: KeyboardEvent) {
      if (e.key === 'Escape' && !exporting) {
        e.preventDefault()
        e.stopPropagation()
        closeExport()
      }
    }
    window.addEventListener('keydown', escape, true)
    return () => window.removeEventListener('keydown', escape, true)
  }, [exportOpen, exporting])
  selectionRef.current = selection

  async function refreshExports() {
    try {
      const all = await templateApi.exports()
      if (live.current && selectionRef.current)
        setExportsList(all.filter((e) => e.selection_id === selectionRef.current?.id))
    } catch {
      /* export history is optional */
    }
  }
  async function adoptRecord(record: SelectionDetail) {
    setConflictNotice(null)
    setExportCanRetry(false)
    setExportRetrySameId(false)
    let current = record
    setSelection(record)
    selectionRef.current = record
    if (initialFocus.current) {
      const index = record.candidates.filter((c) => c.available).findIndex((c) => c.id === initialFocus.current)
      if (index >= 0) setPage(Math.floor(index / PAGE_SIZE) + 1)
      initialFocus.current = undefined
    }
    setCurrentId((old) =>
      record.candidates.some((c) => c.id === old) ? old : (record.candidates[0]?.id ?? ''),
    )
    writer.adopt(record.id, record.revision)
    const pending = writer.restorePending(record.revision)
    if (pending.length) {
      const map = new Map(pending.map((d) => [d.candidate_id, d]))
      const candidates = record.candidates.map((c) => {
        const d = map.get(c.id)
        return d ? { ...c, status: d.status, note: d.note } : c
      })
      const counts = countStatuses(candidates.filter((c) => c.available))
      current = { ...record, candidates, counts: { ...record.counts, ...counts } }
      setSelection(current)
      selectionRef.current = current
      writer.queue(pending)
      setNotice('已恢复上次未保存的选稿标记，正在继续保存')
    }
    setPhase('saved')
    setWriterReady(true)
    setLoading(false)
  }
  useEffect(() => {
    if (booted.current) return
    booted.current = true
    const run = async () => {
      try {
        let record: SelectionDetail
        let syncConflict: unknown = null
        if (win.jobId) {
          record = await templateApi.selectionFromJob(win.jobId)
        } else if (win.selectionId) {
          record = await templateApi.syncSelection(win.selectionId).catch(async (e) => {
            if (isVersionConflictError(e)) {
              syncConflict = e
            } else if (live.current) {
              setError(templateErrorHint(e))
            }
            return templateApi.selection(win.selectionId!)
          })
        } else {
          throw Error('缺少选稿批次编号，请从批量工作台或最近选稿重新打开')
        }
        if (!live.current) return
        await adoptRecord(record)
        if (syncConflict) {
          setError('')
          registerConflictError(syncConflict, record)
        }
        void refreshExports()
      } catch (e) {
        if (live.current) {
          setError(templateErrorHint(e))
          setLoading(false)
        }
      }
    }
    void run()
    // Load once for the window's source.
  }, [])

  useEffect(() => {
    if (!writerReady || !selection || writer.revision === selection.revision) return
    // Keep the writer's revision in sync when the server record is replaced by edit/sync.
    if (!writer.dirty && !writer.isConflict) writer.adopt(selection.id, selection.revision)
  }, [selection?.revision, writerReady])

  useLayoutEffect(() => {
    setZoom(1)
    setInspecting(false)
    setCompareOriginal(false)
    if (edit && editCandidateId && editCandidateId !== currentId) {
      invalidateEditAsync()
      setEdit(undefined)
      setEditCandidateId('')
      setEditError('')
      setEditPreview(undefined)
      setEditPreviewError('')
      if (tab === 'edit') setTab('review')
    }
    // Reset synchronously with the candidate change, before a click can open
    // a new layer and be swallowed by a late passive effect from initial load.
  }, [currentId])

  const candidates = selection?.candidates ?? []
  const activeCandidates = candidates.filter((c) => c.available)
  const removedCandidates = candidates.filter((c) => !c.available)
  const counts = countStatuses(activeCandidates)
  const approved = approvedCandidates(candidates)
  const visible = selection
    ? viewRemoved
      ? removedCandidates
      : filterCandidates(activeCandidates, filter)
    : []
  const totalPages = Math.max(1, Math.ceil(visible.length / PAGE_SIZE))
  const safePage = Math.min(Math.max(1, page), totalPages)
  const pageItems = visible.slice((safePage - 1) * PAGE_SIZE, safePage * PAGE_SIZE)
  const current = selection
    ? visible.find((c) => c.id === currentId) ?? visible[0] ?? undefined
    : undefined
  const currentIndexInVisible = current ? visible.findIndex((c) => c.id === current.id) : -1
  const lightboxRef = useRef<HTMLDivElement>(null)
  const exportModalRef = useRef<HTMLDivElement>(null)
  const confirmLatestRef = useRef<HTMLDivElement>(null)
  const navConfirmRef = useRef<HTMLDivElement>(null)
  useModalFocus(lightboxRef, !!inspecting && !!current)
  useModalFocus(exportModalRef, exportOpen && !!exportCheck)
  useModalFocus(confirmLatestRef, !!confirmLatest)
  useModalFocus(navConfirmRef, !!navConfirm)
  const multiTargets = multi.size
    ? visible.filter((c) => multi.has(c.id) && c.available)
    : current
      ? [current]
      : []
  const hasUnsavedEdit = !!(
    edit &&
    current &&
    editCandidateId === current.id &&
    (JSON.stringify(edit.fields) !==
      JSON.stringify({
        sku_id: current.sku_id,
        product_name: current.product_name,
        selling_point: current.selling_point,
        price: current.price,
      }) ||
      JSON.stringify(edit.board) !== JSON.stringify(current.board) ||
      !!edit.media)
  )

  useEffect(() => {
    if (page > totalPages) setPage(totalPages)
  }, [page, totalPages])

  // Keep the highlighted row visible inside the thumbnail list only; never scroll the dialog/page.
  useEffect(() => {
    const list = thumbListRef.current
    if (!list || !current) return
    const row = list.querySelector<HTMLElement>(`li[data-candidate-id="${current.id}"]`)
    if (!row) return
    const listRect = list.getBoundingClientRect()
    const rowRect = row.getBoundingClientRect()
    if (!listRect.height || !rowRect.height) return
    if (rowRect.top < listRect.top) list.scrollTop += rowRect.top - listRect.top - 4
    else if (rowRect.bottom > listRect.bottom) list.scrollTop += rowRect.bottom - listRect.bottom + 4
  }, [current?.id, safePage, filter, viewRemoved, pageItems.length])

  function invalidateEditAsync() {
    editSession.current += 1
    replaceSeq.current += 1
    replaceBusyRef.current = false
    editPreviewSeq.current += 1
    setReplaceBusy(false)
  }

  function conflictLabel(info: { kind: 'selection' | 'draft' } | null) {
    return info?.kind === 'draft' && selection?.draft_id ? '回到最新草稿' : '载入最新选稿'
  }

  function registerConflictError(error: unknown, record?: SelectionDetail): boolean {
    if (!isVersionConflictError(error)) return false
    const draft =
      error.code === 'DRAFT_CHANGED' ||
      (error.code === 'REVISION_CONFLICT' && /草稿/.test(error.message))
    const activeSelection = record ?? selection
    const kind: 'selection' | 'draft' = draft && activeSelection?.draft_id ? 'draft' : 'selection'
    const actionTip =
      kind === 'draft'
        ? '。请点击「回到最新草稿」查看最新草稿并重新进入选稿，原有修改不会自动覆盖或重试。'
        : '。请点击「载入最新选稿」获取最新结论后再操作，不会自动覆盖或重试。'
    setConflictNotice({ kind, message: error.message + actionTip })
    return true
  }

  function localUnsavedSummary(): string[] {
    const items: string[] = []
    if (edit && current && editCandidateId === current.id) {
      const changes: string[] = []
      if (edit.fields.price !== current.price)
        changes.push(`价格「${current.price || '空'}」→「${edit.fields.price || '空'}」`)
      if (edit.fields.product_name !== current.product_name) changes.push('商品名称')
      if (edit.fields.sku_id !== current.sku_id) changes.push('SKU')
      if (edit.fields.selling_point !== current.selling_point) changes.push('卖点')
      if (JSON.stringify(edit.board) !== JSON.stringify(current.board)) changes.push('构图/文字层')
      if (edit.media) changes.push(`替换图片「${edit.media.name}」`)
      if (changes.length) items.push(`成片第 ${current.index} 张的未保存编辑（${changes.join('、')}）`)
    } else if (selection && current) {
      try {
        if (localStorage.getItem(editDraftKey(selection.id, current.id)))
          items.push(`成片第 ${current.index} 张的本机未保存编辑草稿备份`)
      } catch {
        /* ignore */
      }
    }
    if (writer.dirty || writer.isConflict) {
      items.push('尚未保存成功的选稿判定/意见')
    } else if (selection) {
      try {
        if (localStorage.getItem(`mira.selectionPending.${selection.id}`))
          items.push('本机保存的未保存选稿判定/意见备份')
      } catch {
        /* ignore */
      }
    }
    return items
  }

  async function performResolveLatest(kind: 'selection' | 'draft', draftId?: string) {
    if (!selection || reloadingLatest) return
    setReloadingLatest(true)
    setError('')
    try {
      if (kind === 'draft' && draftId) {
        // Read the latest draft before leaving this page or clearing any local edit/backup.
        try {
          await templateApi.draft(draftId)
        } catch (e) {
          if (!live.current) return
          setError(
            `读取最新草稿失败：${templateErrorHint(e)}；本地修改与备份仍保留，当前页面不会切换，请稍后重试。`,
          )
          setConfirmLatest(null)
          return
        }
        if (!live.current) return
        discardEdit()
        try {
          clearPendingExport(selection.id)
        } catch {
          /* ignore */
        }
        pendingExport.current = undefined
        setExportOpen(false)
        setExportCheck(undefined)
        setExportRecord(undefined)
        setExportConfirm(false)
        setExportError('')
        setExportCanRetry(false)
        setExportRetrySameId(false)
        writer.resetRevision(selection.revision)
        setConflictNotice(null)
        setConfirmLatest(null)
        s.showWork({ view: 'templates', draftId })
        return
      }
      try {
        const rec = await templateApi.selection(selection.id)
        if (!live.current) return
        // Fetch succeeded: only now clear local unsaved edit/pending/backup and apply the latest record.
        discardEdit()
        writer.resetRevision(rec.revision)
        selectionRef.current = rec
        setSelection(rec)
        setPhase('saved')
        setMulti(new Set())
        setConflictNotice(null)
        setConfirmLatest(null)
        setError('')
        setExportOpen(false)
        setExportCheck(undefined)
        setExportRecord(undefined)
        setExportConfirm(false)
        setExportError('')
        setExportCanRetry(false)
        setExportRetrySameId(false)
        pendingExport.current = undefined
        try {
          clearPendingExport(selection.id)
        } catch {
          /* ignore */
        }
        setNotice('已载入最新选稿结论，服务器版本未被覆盖；请重新核对后再操作')
      } catch (e) {
        if (!live.current) return
        setError(
          `读取最新选稿失败：${templateErrorHint(e)}；本地修改与备份仍保留，当前页面不会切换，请稍后重试。`,
        )
        setConfirmLatest(null)
      }
    } finally {
      if (live.current) setReloadingLatest(false)
    }
  }

  function requestResolveConflict() {
    if (!conflictNotice) return
    const summary = localUnsavedSummary()
    if (summary.length) {
      setConfirmLatest({
        kind: conflictNotice.kind,
        draftId: conflictNotice.kind === 'draft' ? (selection?.draft_id ?? undefined) : undefined,
        summary,
      })
      return
    }
    void performResolveLatest(conflictNotice.kind, selection?.draft_id ?? undefined)
  }

  function requestReloadLatest() {
    const summary = localUnsavedSummary()
    if (summary.length) {
      setConfirmLatest({ kind: 'selection', summary })
      return
    }
    void performResolveLatest('selection')
  }

  async function confirmDiscardLatest() {
    if (!confirmLatest || reloadingLatest) return
    await performResolveLatest(confirmLatest.kind, confirmLatest.draftId)
  }

  function guardEdit(action: () => void, label: string) {
    if (hasUnsavedEdit) {
      setNavConfirm({ label, action })
      return
    }
    action()
  }

  function discardEdit() {
    invalidateEditAsync()
    if (selection && current) {
      try {
        localStorage.removeItem(editDraftKey(selection.id, current.id))
      } catch {
        /* ignore */
      }
    }
    setEdit(undefined)
    setEditCandidateId('')
    setEditError('')
    setEditPreview(undefined)
    setEditPreviewError('')
    setTab('review')
  }

  function selectFilter(next: FilterStatus) {
    setFilter(next)
    setViewRemoved(false)
    setMulti(new Set())
    setPage(1)
    const list = filterCandidates(activeCandidates, next)
    setCurrentId(list[0]?.id ?? '')
    if (tab === 'review') {
      setEdit(undefined)
      setEditCandidateId('')
    }
  }
  function selectRemoved(items: SelectionCandidate[], next: boolean) {
    setViewRemoved(next)
    if (!next) setFilter('all')
    setMulti(new Set())
    setPage(1)
    setCurrentId(next ? (items[0]?.id ?? '') : (activeCandidates[0]?.id ?? ''))
  }
  function moveStep(delta: number) {
    if (!visible.length) return
    const index = currentIndexInVisible >= 0 ? currentIndexInVisible : 0
    const next = Math.max(0, Math.min(visible.length - 1, index + delta))
    const nextPage = Math.floor(next / PAGE_SIZE) + 1
    if (nextPage !== safePage) setMulti(new Set())
    setCurrentId(visible[next].id)
    setPage(nextPage)
  }
  function step(delta: number) {
    if (hasUnsavedEdit) {
      setNavConfirm({
        label: '切换到其他成片',
        action: () => {
          discardEdit()
          moveStep(delta)
        },
      })
      return
    }
    if (tab === 'edit') {
      setEdit(undefined)
      setEditCandidateId('')
      setEditError('')
      setEditPreview(undefined)
      setEditPreviewError('')
      setCompareOriginal(false)
      setTab('review')
    }
    moveStep(delta)
  }
  function toggleMulti(id: string) {
    setMulti((old) => {
      const next = new Set(old)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  }
  function optimistic(decisions: { candidate_id: string; status: Status; note: string }[]) {
    setSelection((prev) => {
      if (!prev) return prev
      const map = new Map(decisions.map((d) => [d.candidate_id, d]))
      const nextCandidates = prev.candidates.map((c) => {
        const d = map.get(c.id)
        return d ? { ...c, status: d.status, note: d.note } : c
      })
      const nextCounts = countStatuses(nextCandidates.filter((c) => c.available))
      const next: SelectionDetail = {
        ...prev,
        candidates: nextCandidates,
        counts: { ...prev.counts, ...nextCounts },
      }
      selectionRef.current = next
      return next
    })
  }
  function mark(ids: string[], status: Status) {
    if (!selection) return
    if (!ids.length) return
    const targetIds = new Set(ids)
    let blockedUnavailable = false
    const decisions = candidates
      .filter((c) => targetIds.has(c.id))
      .map((c) => {
        if (status === 'approved' && !c.available) blockedUnavailable = true
        return {
          candidate_id: c.id,
          status,
          note: c.note,
        }
      })
    if (blockedUnavailable) {
      setError('这张成片对应的商品或规格已移除，不能标记为通过')
      return
    }
    setError('')
    optimistic(decisions)
    writer.queue(decisions)
  }
  function saveNote(id: string, value: string) {
    if (!selection) return
    const candidate = candidates.find((c) => c.id === id)
    if (!candidate) return
    const note = value.slice(0, 500)
    optimistic([{ candidate_id: id, status: candidate.status, note }])
    writer.queue([{ candidate_id: id, status: candidate.status, note }])
  }
  function markCurrent(status: Status) {
    if (!current) return
    if (!current.available) {
      setError('已移除的成片不能标记状态；请切回全部成片查看有效项')
      return
    }
    const ids = multi.size ? multiTargets.map((c) => c.id) : [current.id]
    mark(ids.filter((id) => candidates.find((c) => c.id === id)?.available), status)
    setMulti(new Set())
  }

  // Capture-phase keyboard strategy: works inside the real DeskDialog even though it stops bubbling;
  // only the topmost selection dialog responds, and inputs/popups/IME/edit mode never misfire.
  useEffect(() => {
    function keys(e: KeyboardEvent) {
      if (e.isComposing || e.keyCode === 229 || e.ctrlKey || e.metaKey || e.altKey) return
      if (e.key === 'Escape' && shortcutGuard.current.inspecting) {
        e.preventDefault()
        e.stopPropagation()
        setInspecting(false)
        return
      }
      const openDialogs = Array.from(document.querySelectorAll('dialog[open]'))
      const topDialog = openDialogs[openDialogs.length - 1]
      if (topDialog && rootRef.current && !topDialog.contains(rootRef.current)) return
      const target = e.target instanceof Element ? e.target : null
      if (
        target &&
        (target.closest('input,textarea,select,[contenteditable="true"]') ||
          target.getAttribute('role') === 'dialog' ||
          target.getAttribute('role') === 'alertdialog')
      )
        return
      if (
        navConfirm ||
        shortcutGuard.current.inspecting ||
        shortcutGuard.current.exportOpen ||
        shortcutGuard.current.saveTplOpen
      )
        return
      if (!selection || !current) return
      if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
        e.preventDefault()
        e.stopPropagation()
        step(e.key === 'ArrowRight' ? 1 : -1)
        return
      }
      if (tab !== 'review' || hasUnsavedEdit) return
      if (e.key === '1' || e.key === '2' || e.key === '3' || e.key === '0') {
        e.preventDefault()
        e.stopPropagation()
        markCurrent(
          e.key === '1'
            ? 'approved'
            : e.key === '2'
              ? 'needs_revision'
              : e.key === '3'
                ? 'rejected'
                : 'unselected',
        )
      }
    }
    window.addEventListener('keydown', keys, true)
    return () => window.removeEventListener('keydown', keys, true)
  })

  useEffect(() => {
    if (!hasUnsavedEdit) return
    const protect = (e: BeforeUnloadEvent) => {
      e.preventDefault()
      e.returnValue = true
    }
    window.addEventListener('beforeunload', protect)
    return () => window.removeEventListener('beforeunload', protect)
  }, [hasUnsavedEdit])

  useEffect(
    () => () => {
      // Closing/unmounting keeps the local backup, but must not fire a late debounce into a later window.
      writer.dispose()
    },
    [writer],
  )

  useEffect(() => {
    if (!selection || !current || !edit || !editCandidateId) return
    if (!hasUnsavedEdit) return
    try {
      localStorage.setItem(
        editDraftKey(selection.id, current.id),
        JSON.stringify({ sha: current.sha256, edit }),
      )
    } catch {
      /* ignore quota */
    }
  }, [selection, current, edit, tab, hasUnsavedEdit, editCandidateId])

  // Live server preview using the exact same renderer as save/export; stale responses are ignored.
  useEffect(() => {
    if (!selection || !current || !edit || tab !== 'edit' || !current.editable) {
      editPreviewSeq.current += 1
      setEditPreview(undefined)
      setEditPreviewError('')
      setEditPreviewLoading(false)
      return
    }
    const token = ++editPreviewSeq.current
    setEditPreviewLoading(true)
    setEditPreviewError('')
    const timer = window.setTimeout(() => {
      const body: Record<string, unknown> = {
        candidate_id: current.id,
        fields: edit.fields,
        board: edit.board,
      }
      if (edit.media) {
        body.media_key = edit.media.key
        body.media_name = edit.media.name
      }
      templateApi
        .editPreview(selection.id, body)
        .then((res) => {
          if (!live.current || token !== editPreviewSeq.current) return
          setEditPreview(res)
          setEditPreviewLoading(false)
        })
        .catch((e) => {
          if (!live.current || token !== editPreviewSeq.current) return
          setEditPreview(undefined)
          setEditPreviewError(templateErrorHint(e))
          setEditPreviewLoading(false)
        })
    }, 260)
    return () => window.clearTimeout(timer)
    // edit/current references are intentionally tracked through their serialized state below.
  }, [
    tab,
    selection?.id,
    current?.id,
    current?.sha256,
    current?.editable,
    JSON.stringify(edit?.fields),
    JSON.stringify(edit?.board),
    edit?.media?.key,
    edit?.media?.name,
  ])

  function initEdit(candidate: SelectionCandidate) {
    let next: EditState = {
      fields: {
        sku_id: candidate.sku_id,
        product_name: candidate.product_name,
        selling_point: candidate.selling_point,
        price: candidate.price,
      },
      board: cloneBoard(candidate.board),
    }
    let restored = false
    if (selection) {
      try {
        const raw = localStorage.getItem(editDraftKey(selection.id, candidate.id))
        if (raw) {
          const parsed = JSON.parse(raw) as { sha?: string; edit?: EditState }
          if (parsed.sha === candidate.sha256 && parsed.edit?.fields && parsed.edit?.board) {
            next = parsed.edit
            restored = true
          } else {
            localStorage.removeItem(editDraftKey(selection.id, candidate.id))
          }
        }
      } catch {
        /* ignore corrupt local edit backup */
      }
    }
    invalidateEditAsync()
    setEdit(next)
    setEditCandidateId(candidate.id)
    setEditError('')
    setEditPreview(undefined)
    setEditPreviewError('')
    if (restored) setNotice('已恢复上次未保存的编辑草稿，保存后才会生效')
  }
  function enterEdit() {
    if (!current) return
    if (edit && editCandidateId === current.id) {
      setTab('edit')
      return
    }
    initEdit(current)
    setTab('edit')
  }
  async function retrySave() {
    try {
      await writer.retry()
    } catch (e) {
      setError(templateErrorHint(e))
    }
  }
  async function saveEdit(after?: () => void) {
    if (!selection || !current || !edit || editBusy || replaceBusyRef.current) return
    const targetId = current.id
    const targetIndex = current.index
    const fieldsDiff: Partial<EditState['fields']> = {}
    for (const key of ['sku_id', 'product_name', 'selling_point', 'price'] as const) {
      if (edit.fields[key] !== current[key]) fieldsDiff[key] = edit.fields[key]
    }
    const boardChanged = JSON.stringify(edit.board) !== JSON.stringify(current.board)
    if (!Object.keys(fieldsDiff).length && !boardChanged && !edit.media) {
      setNotice('没有需要保存的修改')
      setNavConfirm(null)
      if (after) after()
      return
    }
    setEditBusy(true)
    setEditError('')
    setError('')
    try {
      if (writer.dirty) await writer.flush()
      if (writer.isConflict)
        throw new StudioError(
          'REVISION_CONFLICT',
          '选稿结论保存冲突，请先载入最新选稿结论后再编辑',
        )
      const body: Record<string, unknown> = {
        revision: writer.revision,
        candidate_id: current.id,
      }
      if (Object.keys(fieldsDiff).length) body.fields = fieldsDiff
      if (boardChanged) body.board = edit.board
      if (edit.media) {
        body.media_key = edit.media.key
        body.media_name = edit.media.name
      }
      const rec = await templateApi.editSelection(selection.id, body)
      if (!live.current) return
      try {
        localStorage.removeItem(editDraftKey(selection.id, current.id))
      } catch {
        /* ignore */
      }
      invalidateEditAsync()
      setSelection(rec)
      selectionRef.current = rec
      writer.resetRevision(rec.revision)
      setPhase('saved')
      setConflictNotice(null)
      setEdit(undefined)
      setEditCandidateId('')
      setEditError('')
      setEditPreview(undefined)
      setEditPreviewError('')
      setCompareOriginal(false)
      setTab('review')
      setNavConfirm(null)
      if (!after) {
        // Ordinary save: keep the edited candidate in view instead of silently showing another item
        // that happened to remain in the old status filter (e.g. 待修改/通过/淘汰).
        const updated = rec.candidates.find((c) => c.id === targetId)
        const available = updated?.available ?? false
        let nextFilter: FilterStatus = filter
        let nextRemoved = viewRemoved
        if (!available) {
          nextFilter = 'all'
          nextRemoved = true
        } else if (viewRemoved) {
          nextFilter = filter === 'all' ? 'unselected' : filter
          nextRemoved = false
        } else if (filter !== 'all' && filter !== 'unselected') {
          nextFilter = 'unselected'
          nextRemoved = false
        }
        const active = rec.candidates.filter((c) => c.available)
        const listed = nextRemoved
          ? rec.candidates.filter((c) => !c.available)
          : nextFilter === 'all'
            ? active
            : filterCandidates(active, nextFilter)
        const idx = listed.findIndex((c) => c.id === targetId)
        setFilter(nextFilter)
        setViewRemoved(nextRemoved)
        setMulti(new Set())
        setCurrentId(targetId)
        if (idx >= 0) setPage(Math.floor(idx / PAGE_SIZE) + 1)
        setNotice(
          `已保存修改；第 ${updated?.index ?? targetIndex} 张已退回未选稿，当前定位在这张成片，请核对后再操作`,
        )
      } else {
        setMulti(new Set())
        setNotice('已保存修改；受影响成片已退回未选稿，请核对后再操作')
        after()
      }
    } catch (e) {
      if (live.current) {
        setEditError(templateErrorHint(e))
        registerConflictError(e)
        setNavConfirm(null)
      }
    } finally {
      if (live.current) setEditBusy(false)
    }
  }
  async function pickReplace(file?: File) {
    if (!file || !edit || editBusy || replaceBusyRef.current) return
    const targetId = editCandidateId
    const session = editSession.current
    const seq = ++replaceSeq.current
    replaceBusyRef.current = true
    setReplaceBusy(true)
    setEditError('')
    try {
      await validateImage(file)
      const media = await stage(file)
      if (
        !live.current ||
        seq !== replaceSeq.current ||
        session !== editSession.current ||
        targetId !== editCandidateId
      )
        return
      setEdit((old) => (old ? { ...old, media: { key: media.key, name: file.name } } : old))
    } catch (e) {
      if (live.current && seq === replaceSeq.current && session === editSession.current)
        setEditError(errMsg(e))
    } finally {
      if (live.current && seq === replaceSeq.current && session === editSession.current) {
        replaceBusyRef.current = false
        setReplaceBusy(false)
      }
    }
  }
  function editInteractionLocked() {
    return editBusy || replaceBusyRef.current
  }
  function updateEditField(field: keyof EditState['fields'], value: string) {
    if (editInteractionLocked()) return
    setEdit((old) => (old ? { ...old, fields: { ...old.fields, [field]: value } } : old))
  }
  function updateEditBoard(patch: Partial<TemplateBoard>) {
    if (editInteractionLocked()) return
    setEdit((old) => (old ? { ...old, board: { ...old.board, ...patch } } : old))
  }
  function updateEditItem(id: string, patch: Partial<TemplateItem>) {
    if (editInteractionLocked()) return
    setEdit((old) =>
      old
        ? {
            ...old,
            board: {
              ...old.board,
              items: old.board.items.map((it) => (it.id === id ? { ...it, ...patch } : it)),
            },
          }
        : old,
    )
  }
  function removeEditItem(id: string) {
    if (editInteractionLocked()) return
    setEdit((old) =>
      old
        ? { ...old, board: { ...old.board, items: old.board.items.filter((it) => it.id !== id) } }
        : old,
    )
  }
  function addEditText() {
    if (!edit || editInteractionLocked()) return
    if (edit.board.items.length >= 40) {
      setEditError('每个画板最多 40 个文字层')
      return
    }
    const item = newTemplateItem(addRole, current?.channel_key as RatioKey)
    setEdit((old) => (old ? { ...old, board: { ...old.board, items: [...old.board.items, item] } } : old))
  }

  const deliveryLock = useRef(false)
  const [openingDelivery, setOpeningDelivery] = useState(false)
  async function openDelivery(toCatalog = false) {
    if (!selection || deliveryLock.current || writer.isConflict || hasUnsavedEdit || !approved.length) return
    deliveryLock.current = true
    setOpeningDelivery(true)
    setError('')
    try {
      if (writer.dirty) await writer.flush()
      if (!live.current || writer.isConflict) return
      if (toCatalog) {
        const item = approved.find((candidate) => candidate.id === current?.id) ?? approved[0]
        s.showWork({ view: 'catalog', selectionId: selection.id, focusId: item.id })
        return
      }
      const chosen = approved.filter((item) => multi.has(item.id))
      s.showWork({
        view: 'delivery',
        selectionId: selection.id,
        sourceRevision: writer.revision,
        candidateIds: multi.size ? chosen.map((c) => c.id) : undefined,
        focusId: current?.id,
      })
    } catch (e) {
      if (live.current) setError(templateErrorHint(e))
    } finally {
      deliveryLock.current = false
      if (live.current) setOpeningDelivery(false)
    }
  }

  async function openExport() {
    if (!selection || exportLoading) return
    if (hasUnsavedEdit) {
      setError('当前成片有未保存的编辑修改，请先保存或放弃修改后再导出，避免使用旧成片')
      return
    }
    if (!approved.length) {
      setError('还没有标记为通过的成片，不能导出。请先核对并标记通过。')
      return
    }
    if (writer.isConflict) {
      setConflictNotice({
        kind: 'selection',
        message:
          '另一窗口已更新选稿结论，请点击「载入最新选稿」获取最新结论后再操作，不会自动覆盖或重试。',
      })
      return
    }
    setExportLoading(true)
    setError('')
    setConflictNotice(null)
    setExportCanRetry(false)
    setExportRetrySameId(false)
    try {
      if (writer.dirty) await writer.flush()
      if (writer.isConflict) {
        setConflictNotice({
          kind: 'selection',
          message:
            '另一窗口已更新选稿结论，请点击「载入最新选稿」获取最新结论后再操作，不会自动覆盖或重试。',
        })
        return
      }
      const ids = approved.map((c) => c.id)
      const check = await templateApi.exportCheck(selection.id, {
        revision: writer.revision,
        candidate_ids: ids,
        filter,
      })
      if (!live.current) return
      const stored = pendingExport.current ?? loadPendingExport(selection.id)
      const requestId =
        stored &&
        stored.revision === writer.revision &&
        JSON.stringify(stored.candidate_ids) === JSON.stringify(ids) &&
        stored.filter === filter
          ? stored.request_id
          : requestToken()
      const nextPending: PendingExport = {
        request_id: requestId,
        revision: writer.revision,
        candidate_ids: ids,
        filter,
      }
      pendingExport.current = nextPending
      savePendingExport(selection.id, nextPending)
      setExportCheck(check)
      setExportError('')
      setExportConfirm(false)
      setExportRecord(undefined)
      setHistoryExpanded(false)
      setExportOpen(true)
    } catch (e) {
      if (!live.current) return
      if (!registerConflictError(e)) setError(templateErrorHint(e))
    } finally {
      if (live.current) setExportLoading(false)
    }
  }
  async function runExport() {
    if (!selection || !exportCheck || exporting) return
    if (conflictNotice) return
    if (!pendingExport.current) return
    const pending = pendingExport.current
    if (!exportConfirm) return
    setExporting(true)
    setExportError('')
    setExportCanRetry(false)
    setExportRetrySameId(false)
    try {
      const record = await templateApi.exportSelection(selection.id, {
        request_id: pending.request_id,
        revision: pending.revision,
        candidate_ids: pending.candidate_ids,
        filter: pending.filter,
        confirmed: true,
      })
      if (!live.current) return
      if (record.status === 'succeeded') {
        setExportRecord(record)
        setExportConfirm(false)
        clearPendingExport(selection.id)
        pendingExport.current = undefined
        setNotice(`已生成 ZIP：${record.file_count} 张 · ${formatBytes(record.size)}`)
        void refreshExports()
      } else if (record.status === 'queued' || record.status === 'running') {
        // A pending job keeps the same request id so retries cannot create a second package.
        setExportRecord(record)
        setExportError(
          `导出仍在处理中（${record.status === 'queued' ? '排队中' : '生成中'}）。请稍后用同一请求编号重试，不会新建第二个包。`,
        )
        setExportCanRetry(true)
        setExportRetrySameId(true)
        if (selection && pendingExport.current) savePendingExport(selection.id, pendingExport.current)
      } else {
        // Definitive failed/interrupted record: a new attempt needs a new request id.
        setExportRecord(record)
        const reason =
          record.error || (record.status === 'interrupted' ? '进程中断' : '打包失败')
        setExportError(
          `上次导出未完成：${reason}。请按提示处理后重新导出（会生成新的请求编号，不会混入旧包）。`,
        )
        setExportCanRetry(true)
        setExportRetrySameId(false)
        const nextPending = { ...pending, request_id: requestToken() }
        pendingExport.current = nextPending
        savePendingExport(selection.id, nextPending)
      }
    } catch (e) {
      if (!live.current) return
      if (registerConflictError(e)) {
        // Version/approval conflicts are never retried automatically with a stale id.
        clearPendingExport(selection.id)
        pendingExport.current = undefined
        setExportError('')
        setExportCanRetry(false)
        setExportRetrySameId(false)
        return
      }
      const offline = e instanceof StudioError && e.code === 'OFFLINE'
      if (!offline && e instanceof StudioError) {
        clearPendingExport(selection.id)
        pendingExport.current = undefined
        setExportError(
          templateErrorHint(e) + '。请返回核对清单，按提示处理后再重新发起导出（不会自动重试）。',
        )
        setExportCanRetry(false)
        setExportRetrySameId(false)
      } else {
        // Only transient network failures may reuse the same request id.
        if (selection && pendingExport.current) savePendingExport(selection.id, pendingExport.current)
        setExportError(
          '网络连接暂时中断，未收到导出结果。可用同一请求编号重试，不会新建第二个包。',
        )
        setExportCanRetry(true)
        setExportRetrySameId(true)
      }
    } finally {
      if (live.current) setExporting(false)
    }
  }
  async function downloadRecord(record: SelectionExport) {
    if (exportBusyId) return
    setExportBusyId(record.id)
    setExportError('')
    try {
      setNotice((await saveSelectionExport(record.id, record.download_name)) || '已开始下载选稿 ZIP')
    } catch (e) {
      setExportError(templateErrorHint(e))
    } finally {
      setExportBusyId('')
    }
  }
  function closeExport() {
    if (exporting) return
    setExportOpen(false)
    setExportCheck(undefined)
    setExportError('')
    setExportRecord(undefined)
    setExportConfirm(false)
    setHistoryExpanded(false)
  }
  const campaign = selection?.source_kind === 'campaign'
  const [openingCampaign, setOpeningCampaign] = useState(false)
  const campaignLock = useRef(false)
  async function openCampaign(skipEditCheck = false) {
    if (
      !selection ||
      (!skipEditCheck && hasUnsavedEdit) ||
      writer.isConflict ||
      openingCampaign ||
      campaignLock.current
    )
      return
    campaignLock.current = true
    setOpeningCampaign(true)
    try {
      await writer.flush()
      if (!live.current || writer.isConflict) return
      if (writer.dirty) {
        setError('选稿结论仍有未保存修改，未离开当前页面；请处理后重试')
        return
      }
      const returnFlags = {
        ...(win.catalogId ? { catalogId: win.catalogId } : {}),
        ...(win.fromCatalog || win.fromPricing || win.fromFinals ? { fromCatalog: true } : {}),
        ...(win.fromPricing
          ? { fromPricing: true, priceQuery: win.priceQuery, deliveryId: win.deliveryId }
          : {}),
        ...(win.fromFinals ? { fromFinals: true, finalUnit: win.finalUnit } : {}),
      }
      if (campaign) {
        s.showWork({
          view: 'campaign',
          campaignId: selection.source_id,
          focusId: current?.id,
          ...returnFlags,
        })
      } else {
        s.showWork({
          view: 'campaign', selectionId: selection.id, sourceRevision: writer.revision,
          candidateIds: multi.size ? multiTargets.map((c) => c.id) : undefined,
          ...returnFlags,
        })
      }
    } catch (e) {
      setError(templateErrorHint(e))
    } finally {
      campaignLock.current = false
      if (live.current) setOpeningCampaign(false)
    }
  }
  function sideBack() {
    if (!campaign) {
      back()
      return
    }
    if (hasUnsavedEdit) {
      setNavConfirm({
        label: '回到批量改图',
        action: () => {
          discardEdit()
          void openCampaign(true)
        },
      })
      return
    }
    void openCampaign()
  }
  async function returnToCatalog() {
    if (deliveryLock.current) return
    deliveryLock.current = true
    setOpeningDelivery(true)
    try {
      if (!writer.isConflict && writer.dirty) await writer.flush()
      if (!live.current) return
      const item = approved.find((c) => c.id === current?.id) ?? approved[0]
      if (win.fromFinals) {
        s.showWork({view:'finals',finalUnit:win.finalUnit,catalogId:win.catalogId})
      } else if (win.fromPricing) {
        s.showWork({ view:'pricing', catalogId:win.catalogId, priceQuery:win.priceQuery, deliveryId:win.deliveryId })
      } else if (item && selection && !writer.isConflict) {
        s.showWork({ view: 'catalog', selectionId: selection.id, focusId: item.id })
      } else {
        s.showWork({ view: 'catalog', catalogId: win.catalogId })
      }
    } catch (e) {
      if (live.current) setError(templateErrorHint(e))
    } finally {
      if (live.current) setOpeningDelivery(false)
      deliveryLock.current = false
    }
  }
  function backImmediate() {
    if (win.fromCatalog) {
      void returnToCatalog()
      return
    }
    if (campaign) {
      if (writer.isConflict || phase === 'failed') s.showWork(undefined)
      else void openCampaign()
      return
    }
    if (selection?.source_kind === 'template_draft' && selection.draft_id) {
      s.showWork({ view: 'templates', draftId: selection.draft_id })
      return
    }
    if (selection?.source_kind === 'batch_job' && selection.job_id) {
      try {
        localStorage.setItem('studio.batch.last', selection.job_id)
      } catch {
        /* ignore */
      }
      s.showWork(undefined)
      if (typeof s.setPage === 'function') s.setPage('batch')
      return
    }
    s.showWork(undefined)
  }
  function leave(proceed: () => void) {
    if (leaveLock.current) return
    if (!writer.dirty) {
      proceed()
      return
    }
    leaveLock.current = true
    void (async () => {
      try {
        await writer.flush()
        if (!live.current) return
        if (writer.dirty || writer.isConflict) {
          setError('选稿结论仍有未保存修改或冲突，未离开当前页面；请处理后重试')
          return
        }
        proceed()
      } catch (e) {
        if (live.current) setError(templateErrorHint(e))
      } finally {
        leaveLock.current = false
      }
    })()
  }
  function back() {
    if (hasUnsavedEdit) {
      setNavConfirm({
        label: '关闭选稿',
        action: () => {
          discardEdit()
          leave(backImmediate)
        },
      })
      return
    }
    leave(backImmediate)
  }

  // ---- Render ----
  const board = edit?.board
  const editFields = edit?.fields
  const editLocked = editBusy || replaceBusy
  const blockedByCompliance = exportCheck ? !exportCheck.compliance.passed : false
  const conflictActionLabel = conflictLabel(conflictNotice)
  const hitGroups = groupComplianceHits(exportCheck?.compliance.hits ?? [])
  return (
    <DeskDialog title="批量选稿" close={back} className="tw-dialog selection-workspace">
      <DeskHeader title="批量选稿" close={back}>
        <button className="btn bevel compact tw-source-back" onClick={back} disabled={exporting}>
          {win.fromFinals ? '返回商品定稿' : win.fromPricing ? '返回商品核价' : win.fromCatalog ? '返回商品中心' : campaign ? (writer.isConflict || phase === 'failed' ? '关闭选稿' : '返回批量改图') : selection?.source_kind === 'batch_job' ? '返回原批次' : '返回样板草稿'}
        </button>
        {!campaign && (
          <button className="btn bevel compact" onClick={() => void openCampaign()}
            disabled={!selection || !selection.total || (multi.size > 0 && !multiTargets.length) || hasUnsavedEdit ||
              openingCampaign || editBusy || writer.isConflict || exporting}>
            <BadgePercent size={15} /> 批量改图{multi.size ? ' (' + multiTargets.length + ')' : ''}
          </button>
        )}
        {!campaign && <button
          className="btn bevel compact"
          disabled={!current || !current.available || !selection || editBusy || hasUnsavedEdit}
          title={hasUnsavedEdit ? '请先保存或放弃当前编辑，再用最新成片保存样板' : '用当前成片保存为新样板'}
          onClick={() => {
            if (hasUnsavedEdit) {
              setError('当前成片有未保存的编辑修改，请先保存或放弃修改后再存为新样板')
              return
            }
            setSaveTplOpen(true)
          }}
        >
          <Save size={15} /> 存为新样板
        </button>}
        <button
          className="btn bevel compact"
          aria-label="导出通过稿"
          title={
            hasUnsavedEdit
              ? '请先保存或放弃当前编辑，避免导出旧成片'
              : approved.length
                ? '导出明确通过的成片'
                : '还没有标记通过的成片，不能导出'
          }
          disabled={
            !selection || approved.length === 0 || exportLoading || writer.isConflict || hasUnsavedEdit
          }
          onClick={() => void openExport()}
        >
          {exportLoading ? <LoaderCircle className="spin" size={15} /> : <Download size={15} />}
          导出通过稿 ({approved.length})
        </button>
        <button
          className="btn primary compact"
          disabled={!selection || !approved.length || openingDelivery || exportLoading || exporting ||
            writer.isConflict || !!hasUnsavedEdit || editBusy || (multi.size > 0 && !approved.some((c) => multi.has(c.id)))}
          aria-label="上架交付"
          title={multi.size ? '只带入勾选中已通过的成片，可再调整范围' : '通过稿多尺寸检查、按商品打包并附清单'}
          onClick={() => void openDelivery()}
        >
          {openingDelivery ? <LoaderCircle className="spin" size={15} /> : <PackageCheck size={15} />}
          上架交付
        </button>
      </DeskHeader>
      {loading ? (
        <div className="tw-loading">
          <p role="status" className="tw-muted">
            <LoaderCircle className="spin" size={16} /> 正在读取选稿批次…
          </p>
        </div>
      ) : !selection ? (
        <div className="tw-loading">
          {error && (
            <p className="tw-error" role="alert">
              {error}
            </p>
          )}
          <button className="btn bevel" onClick={back}>
            返回
          </button>
        </div>
      ) : (
        <div className="tw-selection" ref={rootRef}>
          <div className="tw-sel-top">
            <div className="tw-sel-title">
              <h2 className="truncate">{selection.name}</h2>
              <small>
                {campaign ? '批量改图' : selection.source_kind === 'batch_job' ? '批量任务成果' : '样板换商品'} ·{' '}
                {activeCandidates.length} 张有效成片
                {removedCandidates.length > 0 ? ` · 另有 ${removedCandidates.length} 张已移除` : ''}
              </small>
            </div>
            {approved.length > 0 && !win.fromCatalog && (
              <button className="md-soft tw-catalog" onClick={() => void openDelivery(true)}
                title="查看该商品的通过稿与交付记录"
                disabled={openingDelivery || exporting || editBusy || !!hasUnsavedEdit || writer.isConflict}>
                <Boxes size={15} /> 商品中心
              </button>
            )}
            <div className="tw-sel-shortcuts" aria-label="快捷键提示">
              <kbd>1</kbd> 通过 <kbd>2</kbd> 待修改 <kbd>3</kbd> 淘汰 <kbd>←</kbd>
              <kbd>→</kbd> 翻阅
              <small>输入或弹窗时不触发</small>
            </div>
            <div className="tw-filter-row" role="group" aria-label="按状态筛选">
              {filterOptions.map((f) => {
                const n = f === 'all' ? activeCandidates.length : counts[f]
                return (
                  <button
                    key={f}
                    aria-pressed={!viewRemoved && filter === f}
                    className={!viewRemoved && filter === f ? 'on' : ''}
                    onClick={() => guardEdit(() => selectFilter(f), '切换筛选')}
                  >
                    {filterLabel(f)} {n}
                  </button>
                )
              })}
              {removedCandidates.length > 0 && (
                <button
                  aria-pressed={viewRemoved}
                  className={viewRemoved ? 'on' : ''}
                  onClick={() =>
                    guardEdit(
                      () => selectRemoved(removedCandidates, !viewRemoved),
                      '查看已移除项',
                    )
                  }
                >
                  已移除 {removedCandidates.length}
                </button>
              )}
            </div>
          </div>
          {writer.isConflict && (
            <div className="tw-conflict" role="alert">
              另一窗口已更新选稿结论。本窗口修改已保留在本地且未覆盖服务器；请重新载入最新结论后再继续。
              <button className="btn compact bevel" onClick={() => requestReloadLatest()}>
                载入最新选稿
              </button>
            </div>
          )}
          {conflictNotice && !(exportOpen && exportCheck) && !(tab === 'edit' && editError) && (
            <div className="tw-conflict tw-version-conflict" role="alert">
              <span>{conflictNotice.message}</span>
              <button className="btn compact bevel" onClick={() => requestResolveConflict()}>
                {conflictActionLabel}
              </button>
            </div>
          )}
          {phase === 'failed' && (
            <div className="tw-conflict" role="alert">
              {phaseError || '选稿结论保存失败'}。本窗口修改仍保留，请重试保存，不会静默丢失。
              <button className="btn compact bevel" onClick={() => void retrySave()}>
                重试保存
              </button>
            </div>
          )}
          <div className="tw-mobile-tabs tw-sel-mobile-tabs" role="tablist" aria-label="选稿面板">
            {(
              [
                ['thumbs', '成片列表'],
                ['big', '大图'],
                ['side', '选稿与调整'],
              ] as const
            ).map(([key, label]) => (
              <button
                key={key}
                role="tab"
                aria-selected={mobilePanel === key}
                aria-pressed={mobilePanel === key}
                onClick={() => setMobilePanel(key)}
              >
                {label}
              </button>
            ))}
          </div>
          <div className="tw-sel-grid" data-panel={mobilePanel}>
            <aside className="tw-thumbs" aria-label="成片缩略图">
              {visible.length === 0 ? (
                <div className="tw-empty">
                  <p>
                    {viewRemoved
                      ? '没有已移除的成片。'
                      : filter === 'all'
                        ? '还没有可审的成片。'
                        : `当前筛选「${filterLabel(filter)}」下没有成片。`}
                  </p>
                  {(viewRemoved || filter !== 'all') && (
                    <button
                      className="btn compact bevel"
                      onClick={() => guardEdit(() => selectFilter('all'), '查看全部成片')}
                    >
                      查看全部成片
                    </button>
                  )}
                </div>
              ) : (
                <>
                  {visible.length > PAGE_SIZE && (
                    <div className="tw-pager" role="group" aria-label="成片分页">
                      <button
                        className="btn compact bevel"
                        aria-label="上一页"
                        disabled={safePage <= 1}
                        onClick={() =>
                          guardEdit(
                            () => {
                              const next = Math.max(1, safePage - 1)
                              setPage(next)
                              setMulti(new Set())
                              setCurrentId(visible[(next - 1) * PAGE_SIZE]?.id ?? currentId)
                            },
                            '翻到上一页',
                          )
                        }
                      >
                        ‹ 上一页
                      </button>
                      <small>
                        第 {safePage} / {totalPages} 页 · 共 {visible.length} 张
                      </small>
                      <button
                        className="btn compact bevel"
                        aria-label="下一页"
                        disabled={safePage >= totalPages}
                        onClick={() =>
                          guardEdit(
                            () => {
                              const next = Math.min(totalPages, safePage + 1)
                              setPage(next)
                              setMulti(new Set())
                              setCurrentId(visible[(next - 1) * PAGE_SIZE]?.id ?? currentId)
                            },
                            '翻到下一页',
                          )
                        }
                      >
                        下一页 ›
                      </button>
                    </div>
                  )}
                  <ol ref={thumbListRef}>
                    {pageItems.map((c) => {
                      const active = c.id === current?.id
                      const choose = () => {
                        if (c.id !== currentId) {
                          setCurrentId(c.id)
                          if (tab === 'edit') {
                            invalidateEditAsync()
                            setEdit(undefined)
                            setEditCandidateId('')
                            setEditPreview(undefined)
                            setEditPreviewError('')
                            setCompareOriginal(false)
                            setTab('review')
                          }
                        } else if (tab === 'edit' && !hasUnsavedEdit) {
                          setTab('review')
                          setEdit(undefined)
                          setEditCandidateId('')
                        }
                      }
                      const shortMeta =
                        c.shot && c.shot !== c.product_name
                          ? `${c.channel_key} · ${c.shot}`
                          : `${c.channel_key} · ${c.sku_id || '成片'}`
                      return (
                        <li
                          key={c.id}
                          data-candidate-id={c.id}
                          className={(active ? 'on' : '') + (c.available ? '' : ' removed')}
                        >
                          {c.available && (
                            <label className="tw-multi-check" title="多选后一起标记">
                              <input
                                type="checkbox"
                                aria-label={`多选第 ${c.index} 张`}
                                checked={multi.has(c.id)}
                                onChange={() => toggleMulti(c.id)}
                              />
                            </label>
                          )}
                          <button
                            className="tw-thumb-btn"
                            aria-label={`查看第 ${c.index} 张 ${c.product_name || c.sku_id || ''} ${c.sku_id || ''} ${channelLabel(c.channel_key)} ${c.shot}`}
                            title={`${c.index}. ${c.product_name || c.sku_id || '未命名商品'} · ${c.sku_id || '无 SKU'} · ${channelLabel(c.channel_key)} · ${c.shot} · ${statusLabels[c.status]}${c.available ? '' : ' · 已移除'}`}
                            aria-pressed={active}
                            onClick={() => guardEdit(choose, '切换成片')}
                          >
                            <LazyCandidateThumb
                              url={c.thumbnail_url}
                              rev={c.sha256}
                              alt={`第 ${c.index} 张 ${c.product_name || c.sku_id || '成片'} 缩略图`}
                            />
                            <span className="tw-thumb-meta">
                              <strong title={c.product_name || c.sku_id || '未命名商品'}>
                                {c.index}. {c.product_name || c.sku_id || '未命名商品'}
                              </strong>
                              <small className="tw-thumb-line" title={`${shortMeta} · ${c.sku_id || '无 SKU'}`}>
                                {shortMeta}
                              </small>
                              <small className={'tw-status-text st-' + c.status}>
                                <StatusIcon status={c.status} size={13} /> {statusLabels[c.status]}
                                {!c.available ? ' · 已移除' : ''}
                              </small>
                            </span>
                          </button>
                        </li>
                      )
                    })}
                  </ol>
                </>
              )}
            </aside>
            <section className="tw-big" aria-label="成片大图">
              {current ? (
                <>
                  <div className="tw-big-tools">
                    <button
                      className="btn compact bevel"
                      aria-label="缩小"
                      disabled={zoom <= 1}
                      onClick={() => setZoom((z) => Math.max(1, Math.round((z - 0.25) * 100) / 100))}
                    >
                      <Minus size={14} />
                    </button>
                    <span className="tw-zoom-label">{Math.round(zoom * 100)}%</span>
                    <button
                      className="btn compact bevel"
                      aria-label="放大"
                      disabled={zoom >= 2.5}
                      onClick={() => setZoom((z) => Math.min(2.5, Math.round((z + 0.25) * 100) / 100))}
                    >
                      <Plus size={14} />
                    </button>
                    <button className="btn compact bevel" onClick={() => setZoom(1)}>
                      适应
                    </button>
                    <button
                      className="btn compact bevel"
                      aria-label="放大检查"
                      onClick={() => setInspecting(true)}
                    >
                      <Maximize2 size={14} /> 放大检查
                    </button>
                    <div className="grow" />
                    <span className="tw-muted">
                      {Math.max(1, currentIndexInVisible + 1)} / {visible.length}
                    </span>
                    <button
                      className="btn compact icon"
                      aria-label="上一张"
                      disabled={currentIndexInVisible <= 0}
                      onClick={() => step(-1)}
                    >
                      ‹
                    </button>
                    <button
                      className="btn compact icon"
                      aria-label="下一张"
                      disabled={currentIndexInVisible < 0 || currentIndexInVisible >= visible.length - 1}
                      onClick={() => step(1)}
                    >
                      ›
                    </button>
                  </div>
                  {tab === 'edit' && current && current.editable && edit && editFields && board && (
                    <div className="tw-edit-live-bar" role="status">
                      <span className={'tw-edit-live-badge' + (hasUnsavedEdit ? ' dirty' : '')}>
                        {hasUnsavedEdit ? '预览 · 未保存' : '预览 · 编辑中'}
                      </span>
                      <button
                        className="btn compact bevel"
                        aria-pressed={compareOriginal}
                        onClick={() => setCompareOriginal((v) => !v)}
                      >
                        {compareOriginal ? '看新预览' : '对比原稿'}
                      </button>
                      <span className="tw-muted">
                        {editPreviewError
                          ? '预览生成失败'
                          : editPreviewLoading
                            ? '正在更新预览…'
                            : '与导出同一合成；保存前不会改选稿成片'}
                      </span>
                    </div>
                  )}
                  <div className="tw-big-stage">
                    {tab === 'edit' && current.editable && edit && editFields && board ? (
                      editPreviewError ? (
                        <div className="tw-big-empty tw-edit-error" role="alert">
                          <strong>当前编辑无法生成预览</strong>
                          <p>{editPreviewError}</p>
                          <small className="tw-muted">修改未保存，原成片保持不变；请调整文案、字号或构图。</small>
                        </div>
                      ) : compareOriginal ? (
                        <div
                          className="tw-big-image"
                          style={{ width: `${Math.round(zoom * 100)}%`, height: `${Math.round(zoom * 100)}%` }}
                        >
                          <ApiImage
                            url={current.file_url}
                            rev={current.sha256}
                            alt="原稿成片"
                            contain
                          />
                          <span className="tw-compare-badge">原稿</span>
                        </div>
                      ) : editPreview ? (
                        <div
                          className="tw-big-image"
                          style={{ width: `${Math.round(zoom * 100)}%`, height: `${Math.round(zoom * 100)}%` }}
                        >
                          <Base64Image
                            image={editPreview.image}
                            alt="预览 · 未保存"
                            className="tw-live-image"
                          />
                          {editPreviewLoading && (
                            <span className="tw-preview-busy" role="status">
                              <LoaderCircle className="spin" size={14} /> 更新中
                            </span>
                          )}
                          <span className="tw-compare-badge live">预览 · 未保存</span>
                        </div>
                      ) : (
                        <div className="tw-big-empty">
                          <span role="status" className="tw-muted">
                            <LoaderCircle className="spin" size={16} /> 正在生成新排版预览…
                          </span>
                        </div>
                      )
                    ) : (
                      <div
                        className="tw-big-image"
                        style={{ width: `${Math.round(zoom * 100)}%`, height: `${Math.round(zoom * 100)}%` }}
                      >
                        <ApiImage
                          url={current.file_url}
                          rev={current.sha256}
                          alt={`${current.product_name || '商品'} ${channelLabel(current.channel_key)} 成片`}
                          contain
                        />
                      </div>
                    )}
                  </div>
                  <div className="tw-big-info">
                    <strong>
                      {current.index}. {current.product_name || '未填写名称'}
                    </strong>
                    <span>{current.sku_id || '无 SKU'}</span>
                    <span>镜头 {current.shot}</span>
                    <span>{channelLabel(current.channel_key)}</span>
                    <span>
                      {current.width} × {current.height}
                    </span>
                    <span className={'tw-status-badge st-' + current.status}>
                      <StatusIcon status={current.status} size={13} /> {statusLabels[current.status]}
                    </span>
                  </div>
                  {!current.available && (
                    <p className="tw-update-note" role="status">
                      这张成片已从有效列表移除，保留用于查看历史。
                    </p>
                  )}
                  {current.update_note && (
                    <p className="tw-update-note" role="status">
                      {current.update_note}
                    </p>
                  )}
                  {error && (
                    <p className="tw-error" role="alert">
                      {error}
                    </p>
                  )}
                </>
              ) : (
                <div className="tw-big-empty tw-empty">
                  <p>
                    {viewRemoved
                      ? '没有已移除的成片。'
                      : filter === 'all'
                        ? '还没有可审的成片。请返回样板草稿添加或同步成片。'
                        : `当前筛选「${filterLabel(filter)}」下没有成片；可回到全部成片或继续处理其他状态。`}
                  </p>
                  {(viewRemoved || filter !== 'all') && (
                    <button
                      className="btn primary compact"
                      onClick={() => guardEdit(() => selectFilter('all'), '查看全部成片')}
                    >
                      返回全部成片
                    </button>
                  )}
                </div>
              )}
            </section>
            <aside className="tw-sel-side" aria-label="选稿与编辑">
              <div className="tw-side-tabs" role="tablist" aria-label="右侧面板">
                <button
                  role="tab"
                  aria-selected={tab === 'review'}
                  aria-pressed={tab === 'review'}
                  onClick={() => {
                    if (tab === 'edit' && hasUnsavedEdit) {
                      setNavConfirm({
                        label: '回到选稿',
                        action: () => {
                          discardEdit()
                          setTab('review')
                        },
                      })
                      return
                    }
                    setTab('review')
                  }}
                >
                  选稿
                </button>
                <button
                  role="tab"
                  aria-selected={tab === 'edit'}
                  aria-pressed={tab === 'edit'}
                  disabled={!current}
                  onClick={() => {
                    if (tab !== 'edit') enterEdit()
                  }}
                >
                  编辑
                </button>
              </div>
              {current && tab === 'review' && (
                <div className="tw-review-panel">
                  <div className="tw-current-summary">
                    <strong>{current.product_name || '未填写名称'}</strong>
                    <small>
                      {current.sku_id || '无 SKU'} · {current.shot} · {channelLabel(current.channel_key)} ·{' '}
                      {current.width}×{current.height}
                    </small>
                  </div>
                  {!current.available ? (
                    <>
                      <div className="tw-guide" role="note">
                        <h4>已移除的成片</h4>
                        <p>
                          这张成片对应的商品或规格已从样板草稿移除，不计入待审/通过数量，也不能标记状态。可在已移除项查看历史，返回样板草稿重新加入后再同步。
                        </p>
                      </div>
                      <button
                        className="btn bevel"
                        onClick={() => guardEdit(() => selectFilter('all'), '查看全部成片')}
                      >
                        返回全部成片
                      </button>
                    </>
                  ) : (
                    <>
                      {multi.size > 0 && (
                        <div className="tw-multi-bar" role="status">
                          已选 {multi.size} 张成片，下方状态将同时标记。
                          <button className="btn compact bevel" onClick={() => setMulti(new Set())}>
                            清空多选
                          </button>
                        </div>
                      )}
                      <div className="tw-status-buttons" role="group" aria-label="标记选稿状态">
                        {statusOrder.map((status) => (
                          <button
                            key={status}
                            className={
                              'tw-status-btn st-' +
                              status +
                              (current.status === status && !multi.size ? ' on' : '')
                            }
                            aria-pressed={!multi.size && current.status === status}
                            disabled={
                              status === 'approved' && multiTargets.some((c) => !c.available)
                            }
                            onClick={() => markCurrent(status)}
                          >
                            <StatusIcon status={status} size={16} /> {statusLabels[status]}
                          </button>
                        ))}
                      </div>
                      <p className="tw-hint">
                        {multi.size
                          ? `将作用于已选的 ${multi.size} 张成片（仅当前筛选内）。`
                          : '可随时改判；淘汰只标记不删除；通过稿才会进入导出。'}
                      </p>
                      {!current.editable && (
                        <div className="tw-guide" role="note">
                          <h4>锁定原片 · 保留原样与原像素</h4>
                          <p>{current.locked_reason || '这是锁定原片，不提供改字或换图。'}</p>
                          <div className="tw-actions">
                            <button className="btn bevel compact" onClick={sideBack}>
                              {campaign ? '回到批量改图' : '返回原批次修改'}
                            </button>
                            <button
                              className="btn bevel compact"
                              onClick={() =>
                                leave(() => s.showWork({ view: 'templates', cross: true }))
                              }
                            >
                              从项目素材库新建样板草稿
                            </button>
                          </div>
                          {!campaign && <p className="tw-hint">存为新样板只复用空白画布与封面参考。</p>}
                        </div>
                      )}
                      {current.status === 'needs_revision' && (
                        <div className="tw-guide">
                          <h4>待修改后怎么改、怎样回到选稿</h4>
                          {current.editable ? (
                            <>
                              <ol>
                                <li>点「编辑」，调整名称、卖点、价格、构图或替换图片，中央实时查看新排版预览。</li>
                                <li>保存后，仅受影响的成片会退回未选稿，不能保留过期通过结论。</li>
                                <li>核对更新后的成片，再回到这里重新标为通过。</li>
                              </ol>
                              <button className="btn bevel compact" onClick={enterEdit}>
                                去编辑
                              </button>
                            </>
                          ) : (
                            <p>{campaign ? '返回批量改图修改，保存后再核对当前成片。' : '记录改稿意见后返回原批次修改，或新建独立样板草稿。'}</p>
                          )}
                        </div>
                      )}
                      {current.status === 'approved' && (
                        <div className="tw-guide ok">
                          已通过：导出只包含明确通过且未过期的成片。如果再编辑或替换这张图片对应的商品，本张会退回未选稿，需要重新核对。
                        </div>
                      )}
                      {current.status === 'rejected' && (
                        <div className="tw-guide">
                          已淘汰：成片仍保留在本机，可随时改判，不会进入导出。
                        </div>
                      )}
                      {current.status === 'unselected' && (
                        <div className="tw-guide">
                          未选稿：核对大图后，用上方按钮或快捷键 1 通过 / 2 待修改 / 3 淘汰。
                        </div>
                      )}
                      <label className="tw-field">
                        <span>改稿意见（待修改时记录）</span>
                        <textarea
                          aria-label="改稿意见"
                          rows={3}
                          maxLength={500}
                          value={current.note}
                          placeholder="例如：价格改成 0，重新调整构图，保留包装文字"
                          onChange={(e) => saveNote(current.id, e.target.value)}
                        />
                      </label>
                      <div className="tw-side-actions">
                        <button className="btn bevel" onClick={enterEdit}>
                          <PencilLine size={15} /> {current.editable ? '编辑这张' : '查看锁定说明'}
                        </button>
                      </div>
                    </>
                  )}
                </div>
              )}
              {current && tab === 'edit' && (
                <div className="tw-edit-panel">
                  {!current.editable || !current.available ? (
                    <>
                      <div className="tw-guide" role="note">
                        <h4>
                          {!current.available ? '已移除的成片，无法编辑' : campaign ? '在批量改图中编辑' : '锁定原片，不提供改字或换图'}
                        </h4>
                        <p>
                          {current.locked_reason ||
                            (campaign
                              ? '保留原样与原像素；请回到批量改图修改，或新建样板草稿。'
                              : '保留原样与原像素；请返回原批次修改，或新建样板草稿。')}
                        </p>
                      </div>
                      <div className="tw-side-actions">
                        <button className="btn bevel" onClick={sideBack}>
                          {campaign ? '回到批量改图' : '返回原批次修改'}
                        </button>
                        <button
                          className="btn bevel"
                          onClick={() =>
                            leave(() => s.showWork({ view: 'templates', cross: true }))
                          }
                        >
                          从项目素材库新建样板草稿
                        </button>
                      </div>
                    </>
                  ) : edit && editFields && board ? (
                    <>
                      <p className="tw-hint">
                        保存后仅受影响成片退回未选稿；改文案或图片影响该商品全部规格，改构图只影响当前尺寸。参数变化后中央显示新排版预览。
                      </p>
                      <div className="tw-fields">
                        <label className="tw-field">
                          <span>商品名称</span>
                          <input
                            aria-label="编辑商品名称"
                            disabled={editLocked}
                            value={editFields.product_name}
                            maxLength={160}
                            onChange={(e) => updateEditField('product_name', e.target.value)}
                          />
                        </label>
                        <label className="tw-field">
                          <span>SKU</span>
                          <input
                            aria-label="编辑 SKU"
                            disabled={editLocked}
                            value={editFields.sku_id}
                            maxLength={64}
                            onChange={(e) => updateEditField('sku_id', e.target.value)}
                          />
                        </label>
                        <label className="tw-field">
                          <span>卖点</span>
                          <input
                            aria-label="编辑卖点"
                            disabled={editLocked}
                            value={editFields.selling_point}
                            maxLength={300}
                            onChange={(e) => updateEditField('selling_point', e.target.value)}
                          />
                        </label>
                        <label className="tw-field">
                          <span>价格</span>
                          <input
                            aria-label="编辑价格"
                            disabled={editLocked}
                            value={editFields.price}
                            maxLength={80}
                            onChange={(e) => updateEditField('price', e.target.value)}
                          />
                        </label>
                      </div>
                      <div className="tw-replace-row">
                        <button
                          className="btn bevel compact"
                          disabled={editLocked}
                          onClick={() => fileInput.current?.click()}
                        >
                          <ImagePlus size={14} /> 替换当前图片
                        </button>
                        <input
                          hidden
                          type="file"
                          accept="image/png,image/jpeg,image/webp"
                          aria-label="替换选稿成片图片"
                          ref={fileInput}
                          disabled={editLocked}
                          onChange={(e: ChangeEvent<HTMLInputElement>) => {
                            if (editLocked) return
                            const files = Array.from(e.target.files || [])
                            e.target.value = ''
                            void pickReplace(files[0])
                          }}
                        />
                        {edit.media && (
                          <span className="tw-media-chip">
                            将替换为：{edit.media.name}
                            <button
                              aria-label="取消替换图片"
                              disabled={editLocked}
                              onClick={() => {
                                if (editInteractionLocked()) return
                                setEdit((old) => (old ? { ...old, media: undefined } : old))
                              }}
                            >
                              <X size={13} />
                            </button>
                          </span>
                        )}
                        {replaceBusy && (
                          <span role="status" className="tw-muted">
                            <LoaderCircle className="spin" size={13} /> 正在处理替换图片…
                          </span>
                        )}
                      </div>
                      <div className="tw-board-controls">
                        <h4>构图（仅 {channelLabel(current.channel_key)}）</h4>
                        <label className="tw-range">
                          <span>水平位置 {Math.round(board.x * 100)}%</span>
                          <input
                            type="range"
                            aria-label="编辑水平位置"
                            disabled={editLocked}
                            min={0}
                            max={100}
                            value={Math.round(board.x * 100)}
                            onChange={(e) => updateEditBoard({ x: Number(e.target.value) / 100 })}
                          />
                        </label>
                        <label className="tw-range">
                          <span>垂直位置 {Math.round(board.y * 100)}%</span>
                          <input
                            type="range"
                            aria-label="编辑垂直位置"
                            disabled={editLocked}
                            min={0}
                            max={100}
                            value={Math.round(board.y * 100)}
                            onChange={(e) => updateEditBoard({ y: Number(e.target.value) / 100 })}
                          />
                        </label>
                        <label className="tw-range">
                          <span>缩放 {Math.round(board.zoom * 100)}%</span>
                          <input
                            type="range"
                            aria-label="编辑缩放"
                            disabled={editLocked}
                            min={30}
                            max={300}
                            value={Math.round(board.zoom * 100)}
                            onChange={(e) => updateEditBoard({ zoom: Number(e.target.value) / 100 })}
                          />
                        </label>
                        <div className="tw-control-row">
                          <label className="tw-field compact">
                            <span>填充</span>
                            <select
                              aria-label="编辑填充方式"
                              disabled={editLocked}
                              value={board.fill}
                              onChange={(e) =>
                                updateEditBoard({ fill: fillSchema.parse(e.target.value) })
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
                              aria-label="编辑底色"
                              disabled={editLocked}
                              value={board.paper}
                              onChange={(e) => updateEditBoard({ paper: e.target.value })}
                            />
                          </label>
                          <label className="tw-field compact">
                            <span>淡色层</span>
                            <select
                              aria-label="编辑背景淡色层"
                              disabled={editLocked}
                              value={board.veil}
                              onChange={(e) =>
                                updateEditBoard({ veil: veilSchema.parse(e.target.value) })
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
                        <h4>文字层 ({board.items.length}/40)</h4>
                        {board.items.map((item) => (
                          <div className="tw-item-card" key={item.id}>
                            <div className="tw-item-head">
                              <strong>
                                {roleLabels[item.role]} · {item.name}
                              </strong>
                              <input
                                type="color"
                                aria-label={`编辑${item.name}颜色`}
                                disabled={editLocked}
                                value={item.color}
                                onChange={(e) =>
                                  updateEditItem(item.id, {
                                    color: /^#[0-9a-fA-F]{6}$/.test(e.target.value)
                                      ? e.target.value
                                      : item.color,
                                  })
                                }
                              />
                              <button
                                className="btn icon compact"
                                aria-label={`移除编辑文字层 ${item.name}`}
                                disabled={editLocked}
                                onClick={() => removeEditItem(item.id)}
                              >
                                <Trash2 size={14} />
                              </button>
                            </div>
                            <input
                              className="tw-item-text"
                              aria-label={`编辑${item.name}文字`}
                              disabled={editLocked}
                              value={fieldText(item, editFields)}
                              maxLength={300}
                              onChange={(e) => {
                                if (item.role === 'title')
                                  updateEditField('product_name', e.target.value)
                                else if (item.role === 'selling')
                                  updateEditField('selling_point', e.target.value)
                                else if (item.role === 'price')
                                  updateEditField('price', e.target.value)
                                else updateEditItem(item.id, { sample_text: e.target.value })
                              }}
                            />
                          </div>
                        ))}
                        <div className="tw-add-text">
                          <select
                            aria-label="添加编辑文字类型"
                            disabled={editLocked}
                            value={addRole}
                            onChange={(e) => {
                              if (editInteractionLocked()) return
                              setAddRole(e.target.value as Role)
                            }}
                          >
                            <option value="title">标题</option>
                            <option value="selling">卖点</option>
                            <option value="price">价格</option>
                            <option value="brand">品牌文字</option>
                            <option value="custom">自定义文字</option>
                          </select>
                          <button
                            className="btn compact bevel"
                            disabled={editLocked || board.items.length >= 40}
                            onClick={addEditText}
                          >
                            <Plus size={14} /> 添加文字层
                          </button>
                        </div>
                      </div>
                      {editError && (
                        <div className="tw-error tw-edit-error-box" role="alert">
                          <p>{editError}</p>
                          {conflictNotice && (
                            <button
                              className="btn compact bevel"
                              disabled={editBusy || replaceBusy}
                              onClick={() => requestResolveConflict()}
                            >
                              {conflictActionLabel}
                            </button>
                          )}
                        </div>
                      )}
                      <div className="tw-side-actions sticky">
                        <button
                          className="btn bevel"
                          disabled={editBusy}
                          onClick={() => {
                            if (hasUnsavedEdit) {
                              setNavConfirm({
                                label: '取消编辑',
                                action: discardEdit,
                              })
                            } else {
                              discardEdit()
                            }
                          }}
                        >
                          取消编辑
                        </button>
                        <button
                          className="btn primary"
                          disabled={editLocked}
                          onClick={() => void saveEdit()}
                        >
                          {editBusy ? (
                            <LoaderCircle className="spin" size={15} />
                          ) : (
                            <Check size={15} />
                          )}
                          {editBusy ? '正在保存修改…' : '保存修改并回到选稿'}
                        </button>
                      </div>
                    </>
                  ) : null}
                </div>
              )}
            </aside>
          </div>
          {phase === 'saving' && (
            <span className="tw-side-saving" role="status">
              <LoaderCircle className="spin" size={14} /> 正在保存选稿结论…
            </span>
          )}
          {notice && (
            <div className="tw-toast" role="status">
              {notice}
            </div>
          )}
        </div>
      )}
      {inspecting && current && (
        <div
          ref={lightboxRef}
          className="tw-lightbox"
          role="dialog"
          aria-modal="true"
          aria-label="大图检查"
          onKeyDown={(e) => {
            if (e.key === 'Escape' && !e.nativeEvent.isComposing && e.keyCode !== 229) {
              e.preventDefault()
              e.stopPropagation()
              setInspecting(false)
            }
          }}
          tabIndex={-1}
        >
          <InspectedImage key={current.id} item={current} close={() => setInspecting(false)} />
        </div>
      )}
      {exportOpen && exportCheck && (
        <div
          ref={exportModalRef}
          className="tw-overlay"
          role="dialog"
          aria-modal="true"
          aria-label="导出核对与确认"
          tabIndex={-1}
          onKeyDown={(e) => {
            if (e.key === 'Escape' && !exporting) {
              e.preventDefault()
              e.stopPropagation()
              closeExport()
            }
          }}
        >
          <div className="tw-overlay-card tw-export-card">
            <header className="tw-overlay-head">
              <h3>导出通过稿 · 人工核对</h3>
              <div className="grow" />
              <button
                aria-label="关闭导出核对"
                className="btn icon"
                onClick={closeExport}
                disabled={exporting}
              >
                <X size={17} />
              </button>
            </header>
            {exportRecord?.status === 'succeeded' ? (
              <>
                <div className="tw-export-success" role="status">
                  <Check size={20} />
                  <h4>已生成 ZIP：{exportRecord.file_count} 张成片</h4>
                  <p>
                    大小 {formatBytes(exportRecord.size)}。导出记录已保存快照，之后修改草稿、样板或成片不会改变这个包，可随时重新下载。
                  </p>
                  <ul>
                    {exportRecord.items.map((it) => (
                      <li key={it.candidate_id}>
                        {it.filename} · {it.width}×{it.height}
                      </li>
                    ))}
                  </ul>
                  <div className="tw-actions">
                    <button className="btn bevel" onClick={closeExport}>
                      完成
                    </button>
                    <button
                      className="btn primary"
                      disabled={exportBusyId === exportRecord.id}
                      onClick={() => void downloadRecord(exportRecord)}
                    >
                      <Download size={15} /> 下载 ZIP
                    </button>
                  </div>
                </div>
                {exportError && (
                  <div className="tw-error tw-export-error" role="alert">
                    <p>{exportError}</p>
                  </div>
                )}
              </>
            ) : (
              <>
                <div className="tw-export-summary">
                  <p>
                    待导出清单：<b>{exportCheck.file_count} 张</b>（已批准 {exportCheck.approved_count}{' '}
                    张）· 当前筛选：{filterLabel(exportCheck.filter)}
                  </p>
                  <p className="tw-muted">
                    {exportCheck.crosses_filter
                      ? `跨筛选导出：当前筛选「${filterLabel(exportCheck.filter)}」之外还有通过稿，清单包含全部明确通过的成片。`
                      : '导出范围与当前筛选一致：只包含明确标记为通过的成片。'}
                  </p>
                </div>
                <div className="tw-export-list">
                  <ol>
                    {exportCheck.items.map((it) => (
                      <li key={it.candidate_id}>
                        <span className="tw-export-index">{it.index}</span>
                        <span className="grow">
                          <strong>
                            {it.product_name || '未填写名称'} {it.sku_id ? `· ${it.sku_id}` : ''}
                          </strong>
                          <small>
                            镜头 {it.shot} · {channelLabel(it.channel_key)} · {it.width}×{it.height} ·{' '}
                            {it.filename}
                          </small>
                        </span>
                      </li>
                    ))}
                  </ol>
                </div>
                <div
                  className={'tw-compliance ' + (exportCheck.compliance.passed ? 'ok' : 'bad')}
                  role={exportCheck.compliance.passed ? 'status' : 'alert'}
                >
                  {exportCheck.compliance.passed ? (
                    <p>
                      <Check size={15} /> 文案检查通过：已检查 {exportCheck.file_count}{' '}
                      张成片上的可编辑文案（每张稿内重复字段/绑定文字层已去重，词库{' '}
                      {exportCheck.compliance.wordlist_version}）。{exportCheck.compliance.note}。
                    </p>
                  ) : (
                    <>
                      <p>
                        <CircleX size={15} /> 文案检查未通过：命中违禁词/广告法词库，不能导出。请返回编辑修改后重新核对并标记通过。
                      </p>
                      <ul className="tw-hit-list">
                        {hitGroups.map((group) => (
                          <li key={group.term}>
                            <strong>「{group.term}」</strong> — {group.suggestion}
                            <small>
                              影响 {group.locations.length} 张：{group.locations.join('；')}
                            </small>
                          </li>
                        ))}
                      </ul>
                      <p className="tw-muted">
                        共检查 {exportCheck.file_count} 张成片的可编辑文案（每张稿内重复字段/绑定文字层已去重）；{exportCheck.compliance.note}。
                      </p>
                    </>
                  )}
                </div>
                <label className="tw-check-line">
                  <input
                    type="checkbox"
                    aria-label="确认导出清单"
                    checked={exportConfirm}
                    disabled={
                      blockedByCompliance ||
                      exporting ||
                      !!exportError ||
                      !!conflictNotice ||
                      !!exportRecord
                    }
                    onChange={(e) => setExportConfirm(e.target.checked)}
                  />
                  <span>
                    我已核对清单，确认只导出以上 {exportCheck.file_count} 张明确通过的成片
                    <small>零通过禁止导出；导出不修改样板、旧配方、原批次结果或原项目。</small>
                  </span>
                </label>
                {conflictNotice && (
                  <div className="tw-conflict tw-export-conflict" role="alert">
                    <p>{conflictNotice.message}</p>
                    <button
                      className="btn compact bevel"
                      disabled={exporting}
                      onClick={() => requestResolveConflict()}
                    >
                      {conflictActionLabel}
                    </button>
                  </div>
                )}
                {!conflictNotice && exportError && (
                  <div className="tw-error tw-export-error" role="alert">
                    <p>{exportError}</p>
                    {exportCanRetry && (
                      <button
                        className="btn compact bevel"
                        disabled={exporting}
                        onClick={() => void runExport()}
                      >
                        {exportRetrySameId
                          ? '重试导出（同一请求编号不会重复打包）'
                          : '重新导出（新的请求编号）'}
                      </button>
                    )}
                  </div>
                )}
                <div className="tw-actions">
                  <button className="btn bevel" disabled={exporting} onClick={closeExport}>
                    返回选稿
                  </button>
                  <button
                    className="btn primary"
                    disabled={
                      !exportConfirm ||
                      blockedByCompliance ||
                      exporting ||
                      !!exportError ||
                      !!conflictNotice ||
                      !!exportRecord
                    }
                    onClick={() => void runExport()}
                  >
                    {exporting ? <LoaderCircle className="spin" size={15} /> : <Download size={15} />}
                    {exporting ? '正在生成 ZIP…' : `确认导出 ZIP（${exportCheck.file_count} 张）`}
                  </button>
                </div>
              </>
            )}
            {exportsList.length > 0 && exportRecord?.status !== 'succeeded' && (
              <div className="tw-export-history">
                <div className="tw-export-history-head">
                  <h4>本批历史导出（可重新下载当时的文件）</h4>
                  {exportsList.length > 4 && (
                    <button
                      type="button"
                      className="btn compact bevel tw-export-history-toggle"
                      aria-expanded={historyExpanded}
                      aria-controls="selection-export-history"
                      onClick={() => setHistoryExpanded((open) => !open)}
                    >
                      {historyExpanded
                        ? '收起，只看最近 4 条'
                        : `展开已加载历史（${exportsList.length} 条）`}
                    </button>
                  )}
                </div>
                <ul id="selection-export-history">
                  {(historyExpanded ? exportsList : exportsList.slice(0, 4)).map((ex, index) => {
                    const order = index + 1
                    const time = exportTimeLabel(ex.created_at)
                    const scope = exportScopeLabel(ex)
                    const status = exportStatusLabel(ex)
                    const downloadLabel =
                      `下载第 ${order} 条历史导出：${time} · 选稿 v${ex.revision} · 范围 ${scope} · ${ex.file_count} 张 · ${formatBytes(ex.size)} · ${status}` +
                      (ex.download_name ? ' · ' + ex.download_name : '')
                    return (
                      <li
                        key={ex.id}
                        data-export-id={ex.id}
                        title={ex.download_name || `第 ${order} 条历史导出`}
                      >
                        <span className="tw-export-history-index" aria-label={`第 ${order} 条`}>
                          #{order}
                        </span>
                        <span className="grow tw-export-history-main">
                          <strong>
                            <span className="tw-export-history-time">{time}</span>
                            <span className="tw-export-history-ver">选稿 v{ex.revision}</span>
                          </strong>
                          <small>
                            范围 {scope} · {ex.file_count} 张 · {formatBytes(ex.size)} · {status}
                          </small>
                        </span>
                        {ex.status === 'succeeded' && (
                          <button
                            type="button"
                            className="btn compact bevel tw-export-history-download"
                            disabled={exportBusyId === ex.id}
                            aria-label={downloadLabel}
                            title={ex.download_name ? '下载原文件：' + ex.download_name : downloadLabel}
                            onClick={() => void downloadRecord(ex)}
                          >
                            <Download size={14} /> 下载
                          </button>
                        )}
                      </li>
                    )
                  })}
                </ul>
              </div>
            )}
          </div>
        </div>
      )}
      {confirmLatest && (
        <div
          ref={confirmLatestRef}
          className="tw-overlay"
          role="alertdialog"
          aria-modal="true"
          aria-label="载入最新会丢弃本地修改"
          tabIndex={-1}
        >
          <div className="tw-overlay-card tw-nav-card">
            <header className="tw-overlay-head">
              <h3>载入最新会丢弃本地修改</h3>
            </header>
            <p>
              {confirmLatest.kind === 'draft'
                ? '将先读取最新草稿，确认后再回到最新草稿。'
                : '将先读取最新选稿结论，确认后再载入最新结论。'}
              以下本地内容尚未保存成功，载入后会丢失：
            </p>
            <ul className="tw-conflict-list">
              {confirmLatest.summary.map((item) => (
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
                onClick={() => setConfirmLatest(null)}
              >
                继续编辑（保留本地修改）
              </button>
              <button
                className="btn primary tw-danger"
                disabled={reloadingLatest}
                onClick={() => void confirmDiscardLatest()}
              >
                {reloadingLatest ? '正在读取最新版本…' : '放弃本地修改并载入'}
              </button>
            </div>
          </div>
        </div>
      )}
      {navConfirm && (
        <div
          ref={navConfirmRef}
          className="tw-overlay"
          role="alertdialog"
          aria-modal="true"
          aria-label="未保存的编辑修改"
          tabIndex={-1}
          onKeyDown={(e) => {
            if (e.key === 'Escape' && !editBusy) {
              e.preventDefault()
              e.stopPropagation()
              setNavConfirm(null)
            }
          }}
        >
          <div className="tw-overlay-card tw-nav-card">
            <header className="tw-overlay-head">
              <h3>有未保存的编辑修改</h3>
            </header>
            <p>
              即将「{navConfirm.label}」。当前这张成片的编辑修改还没有保存；保存后受影响成片会退回未选稿，也可以放弃修改或继续留在编辑中。
            </p>
            <div className="tw-actions">
              <button
                className="btn bevel"
                disabled={editBusy || replaceBusy}
                onClick={() => setNavConfirm(null)}
              >
                继续编辑
              </button>
              <button
                className="btn bevel tw-danger"
                disabled={editBusy || replaceBusy}
                onClick={() => {
                  const action = navConfirm.action
                  setNavConfirm(null)
                  discardEdit()
                  action()
                }}
              >
                放弃修改并继续
              </button>
              <button
                className="btn primary"
                disabled={editBusy || replaceBusy}
                onClick={() => void saveEdit(navConfirm.action)}
              >
                {editBusy ? '正在保存…' : '保存并继续'}
              </button>
            </div>
          </div>
        </div>
      )}
      {saveTplOpen && current && selection && (
        <SaveTemplateDialog
          s={s}
          selectionId={selection.id}
          candidate={selectionCandidateSchema.parse(current)}
          close={() => setSaveTplOpen(false)}
          onCreated={() => setNotice('已存为新样板，旧样板保持不动')}
          onDone={() => {
            setSaveTplOpen(false)
            setNotice('已存为新样板，旧样板保持不动')
          }}
          onUse={(tpl) => {
            setSaveTplOpen(false)
            leave(() => s.showWork({ view: 'templates', templateId: tpl.id }))
          }}
        />
      )}
    </DeskDialog>
  )
}

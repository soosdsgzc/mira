import { useEffect, useMemo, useRef, useState } from 'react'
import {
  Check,
  CircleAlert,
  Cloud,
  LoaderCircle,
  ShieldCheck,
  Sparkles,
  Wrench,
  X,
} from 'lucide-react'
import { nextId } from '../desk'
import { FORMAT_LABEL, type IntentQuote, type IntentSuggestion } from './api'
import { SCOPES, previewIntent, type Scope } from './state'
import type { LoftController } from './useLoft'
import {
  buildOnlinePlan,
  clearPendingIntent,
  describeDirectives,
  parseLocalIntent,
  planFromSuggestion,
  readPendingIntent,
  writePendingIntent,
  type IntentPlan,
  type LocalParse,
} from './intent'
import { Sheet, formatPrice } from './bits'

type OnlineStatus =
  | 'idle'
  | 'submitting'
  | 'queued'
  | 'running'
  | 'succeeded'
  | 'failed'
  | 'stopped'
  | 'error'

type Recovery = {
  id: string
  digest: string
  status: 'checking' | 'queued' | 'running' | 'failed' | 'stopped' | 'error'
  error: string
  cost: number | null
  attempts: number
}

const hasFocus = (suggestion: IntentSuggestion) =>
  suggestion.light !== null ||
  suggestion.align !== null ||
  suggestion.head ||
  suggestion.format !== null ||
  suggestion.shape !== null

export function IntentBox({ c }: { c: LoftController }) {
  const [text, setText] = useState('')
  const [analyzedText, setAnalyzedText] = useState('')
  const [local, setLocal] = useState<LocalParse | null>(null)
  const [plan, setPlan] = useState<IntentPlan | null>(null)
  const [suggestion, setSuggestion] = useState<IntentSuggestion | null>(null)
  const [source, setSource] = useState<'local' | 'online' | null>(null)
  const [quote, setQuote] = useState<IntentQuote | null>(null)
  const [quoteState, setQuoteState] = useState<'idle' | 'loading' | 'done' | 'failed'>('idle')
  const [open, setOpen] = useState(false)
  const [confirmOnline, setConfirmOnline] = useState(false)
  const [online, setOnline] = useState<{
    id: string
    status: OnlineStatus
    error: string
    cost: number | null
    attempts: number
  } | null>(null)
  const [recovery, setRecovery] = useState<Recovery | null>(null)
  const area = useRef<HTMLTextAreaElement>(null)
  const rootRef = useRef<HTMLDivElement>(null)
  const previewRef = useRef<HTMLElement>(null)
  const closePreviewRef = useRef<() => void>(() => {})
  const lastOutsideClick = useRef(false)
  const manual = useRef(false)
  const pollTimer = useRef(0)
  const pollToken = useRef(0)
  const recoverTimer = useRef(0)
  const recoverToken = useRef(0)
  const orderRef = useRef<{ key: string; id: string; digest: string } | null>(null)
  const onlineRef = useRef(online)
  onlineRef.current = online
  const textRef = useRef(text)
  textRef.current = text
  const quoteRef = useRef(quote)
  quoteRef.current = quote
  const localRef = useRef(local)
  localRef.current = local
  const analyzedRef = useRef(analyzedText)
  analyzedRef.current = analyzedText
  const baseScopeRef = useRef<Scope>(c.scope)
  const switchedScopeRef = useRef(false)
  const recoveredUid = useRef('')
  const submitLock = useRef(false)

  const currentView = c.currentView
  const preview = useMemo(
    () => (plan ? previewIntent(c.design, plan, c.scope, currentView) : null),
    [plan, c.design, c.scope, currentView],
  )

  const orderBusy =
    online?.status === 'submitting' || online?.status === 'queued' || online?.status === 'running'
  const recoveryBusy =
    recovery?.status === 'checking' || recovery?.status === 'queued' || recovery?.status === 'running'
  const remoteBusy = orderBusy || recoveryBusy
  const stale = open && text.trim() !== analyzedText
  const blocked = !!preview && preview.blocked.labels.length > 0
  const noteList = preview ? Array.from(new Set(preview.notes)) : []
  const currentScope = SCOPES.find((item) => item.key === c.scope)?.label || '只改这张'
  const previewOpen = !!(open && suggestion && plan && preview)

  const stopPolling = () => {
    window.clearTimeout(pollTimer.current)
    pollToken.current++
  }
  const stopRecoveryWait = () => {
    window.clearTimeout(recoverTimer.current)
    recoverToken.current++
  }

  useEffect(
    () => () => {
      stopPolling()
      stopRecoveryWait()
    },
    [],
  )

  useEffect(() => {
    if (!previewOpen) return
    const onPointer = (event: Event) => {
      const root = rootRef.current
      const target = event.target instanceof Node ? event.target : null
      lastOutsideClick.current = !!target && !!root && !root.contains(target)
    }
    const onFocusIn = (event: FocusEvent) => {
      const root = rootRef.current
      const target = event.target instanceof Node ? event.target : null
      if (target && root?.contains(target)) lastOutsideClick.current = false
    }
    window.addEventListener('pointerdown', onPointer, true)
    window.addEventListener('click', onPointer, true)
    document.addEventListener('focusin', onFocusIn, true)
    return () => {
      window.removeEventListener('pointerdown', onPointer, true)
      window.removeEventListener('click', onPointer, true)
      document.removeEventListener('focusin', onFocusIn, true)
      lastOutsideClick.current = false
    }
  }, [previewOpen])

  useEffect(() => {
    if (!previewOpen) return
    const editable = (el: HTMLElement | null) =>
      !!el &&
      (el.tagName === 'INPUT' ||
        el.tagName === 'TEXTAREA' ||
        el.tagName === 'SELECT' ||
        el.isContentEditable)
    const bodyLike = (el: HTMLElement | null) =>
      !el || el === document.body || el === document.documentElement
    const onKey = (event: KeyboardEvent) => {
      if (event.isComposing || event.keyCode === 229) return
      if (
        document.querySelector(
          '.loft-sheet-backdrop, [role="dialog"][aria-modal="true"]',
        )
      )
        return
      const root = rootRef.current
      const preview = previewRef.current
      if (!root || !preview) return
      const targetEl = event.target instanceof HTMLElement ? event.target : null
      const activeEl =
        document.activeElement instanceof HTMLElement ? document.activeElement : null
      const targetInPreview = !!targetEl && preview.contains(targetEl)
      const activeInPreview = !!activeEl && preview.contains(activeEl)
      const targetInRoot = !!targetEl && root.contains(targetEl)
      const activeInRoot = !!activeEl && root.contains(activeEl)
      const explicitOutside =
        lastOutsideClick.current && !targetInRoot && !targetInPreview
      if (explicitOutside) return
      const atBody =
        bodyLike(targetEl) && bodyLike(activeEl) && !lastOutsideClick.current
      // Only take shortcuts from the intent area/preview, or when the focused
      // preview button unmounted and focus fell to the document body. An
      // explicitly focused canvas or another control keeps its own keys.
      if (
        !(
          targetInPreview ||
          activeInPreview ||
          targetInRoot ||
          activeInRoot ||
          atBody
        )
      )
        return
      const mod = event.metaKey || event.ctrlKey
      const key = event.key.toLowerCase()
      const typing = editable(targetEl) || editable(activeEl)
      if (mod && key === 's') {
        event.preventDefault()
        event.stopImmediatePropagation()
        return
      }
      if (mod && (key === 'z' || key === 'y')) {
        if (typing) {
          // Keep native textarea/input undo & redo. If a test/environment
          // dispatches the combo to window, stop it before the loft listener.
          if (!editable(targetEl)) event.stopImmediatePropagation()
          return
        }
        event.preventDefault()
        event.stopImmediatePropagation()
        return
      }
      if (event.key === 'Escape') {
        event.preventDefault()
        event.stopImmediatePropagation()
        closePreviewRef.current()
      }
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [previewOpen])

  // 输入长文自动增高，避免首行被固定 24px 高度裁掉半截
  useEffect(() => {
    const el = area.current
    if (!el) return
    el.style.height = 'auto'
    const height = Math.min(120, Math.max(24, el.scrollHeight || 24))
    el.style.height = height + 'px'
  }, [text, open])

  function acceptOnline(out: {
    status: string
    suggestion: IntentSuggestion | null
    error: string
    cost?: number | null
  }) {
    if (out.status === 'succeeded') {
      if (out.suggestion) {
        manual.current = false
        const parse = localRef.current
        setSuggestion(out.suggestion)
        setPlan(parse ? buildOnlinePlan(parse, out.suggestion) : planFromSuggestion(out.suggestion))
        setSource('online')
        setOpen(true)
        setOnline((prev) =>
          prev ? { ...prev, status: 'succeeded', error: '', cost: out.cost ?? null } : prev,
        )
      } else {
        setOnline((prev) =>
          prev
            ? {
                ...prev,
                status: 'failed',
                error: '在线解析完成但没有返回有效建议，请改用本机解析或手动选择。',
              }
            : prev,
        )
      }
      return true
    }
    if (out.status === 'failed' || out.status === 'interrupted') {
      setOnline((prev) =>
        prev
          ? {
              ...prev,
              status: 'failed',
              error: out.error || '没有收到有效建议，可能已计费，不会自动重试',
            }
          : prev,
      )
      return true
    }
    return false
  }

  const poll = (id: string, token: number, attempts: number) => {
    if (pollToken.current !== token) return
    pollTimer.current = window.setTimeout(async () => {
      if (pollToken.current !== token) return
      const out = await c.queryIntent(id)
      if (pollToken.current !== token) return
      if (!out) {
        setOnline((prev) =>
          prev
            ? {
                ...prev,
                status: 'error',
                error: '查询原任务失败，请稍后再点「查询原任务」核对，不要重复提交。',
              }
            : prev,
        )
        return
      }
      const order = orderRef.current
      if (order && out.digest && out.digest !== order.digest) {
        stopPolling()
        setOnline((prev) =>
          prev
            ? {
                ...prev,
                status: 'error',
                error: '返回的记录与本次请求摘要不一致，已停止应用；不会重复提交或扣费。',
              }
            : prev,
        )
        return
      }
      if (acceptOnline(out)) return
      if (attempts >= 70) {
        setOnline((prev) =>
          prev
            ? {
                ...prev,
                status: 'stopped',
                error: '解析仍在进行，已停止等待；可稍后点「查询原任务」查看结果，不会自动再次提交。',
              }
            : prev,
        )
        return
      }
      setOnline((prev) =>
        prev ? { ...prev, status: out.status === 'running' ? 'running' : 'queued', attempts } : prev,
      )
      poll(id, token, attempts + 1)
    }, 420)
  }

  async function runRecovery(pending: { id: string; digest: string }, attempts: number, token: number) {
    const out = await c.queryIntent(pending.id)
    if (token !== recoverToken.current) return
    if (!out) {
      setRecovery((prev) =>
        prev && prev.id === pending.id
          ? {
              ...prev,
              status: 'error',
              error: '查询原任务失败，可能网络断开或任务尚未建立；不会自动重新提交。',
            }
          : prev,
      )
      return
    }
    if (out.digest && out.digest !== pending.digest) {
      setRecovery({
        ...pending,
        status: 'error',
        error: '返回的记录摘要与原请求不一致，已停止，不会应用到当前内容。',
        cost: null,
        attempts,
      })
      return
    }
    if (out.status === 'succeeded') {
      if (out.suggestion) {
        manual.current = false
        setSuggestion(out.suggestion)
        setPlan(
          planFromSuggestion(out.suggestion, [], [
            '已找回上次在线解析结果，请核对影响范围后再应用',
          ]),
        )
        setSource('online')
        setOpen(true)
        baseScopeRef.current = c.scope
        switchedScopeRef.current = false
        setOnline({ id: out.id, status: 'succeeded', error: '', cost: out.cost ?? null, attempts: 0 })
        setRecovery(null)
      } else {
        setRecovery({
          ...pending,
          status: 'failed',
          error: '在线解析完成但没有返回有效建议，请重新解析或手动选择。',
          cost: out.cost ?? null,
          attempts,
        })
      }
      return
    }
    if (out.status === 'failed' || out.status === 'interrupted') {
      setRecovery({
        ...pending,
        status: 'failed',
        error: out.error || '上次在线解析失败，可能已计费，不会自动重试。',
        cost: out.cost ?? null,
        attempts,
      })
      return
    }
    setRecovery({
      ...pending,
      status: out.status === 'running' ? 'running' : 'queued',
      error: '',
      cost: null,
      attempts,
    })
    if (attempts < 12) {
      const next = recoverToken.current
      recoverTimer.current = window.setTimeout(() => {
        if (recoverToken.current === next) void runRecovery(pending, attempts + 1, next)
      }, 800)
    }
  }

  useEffect(() => {
    if (recoveredUid.current === c.uid) return
    recoveredUid.current = c.uid
    const saved = readPendingIntent(c.uid)
    if (!saved) {
      return () => {
        stopRecoveryWait()
        recoveredUid.current = ''
      }
    }
    setRecovery({ ...saved, status: 'checking', error: '', cost: null, attempts: 0 })
    const token = ++recoverToken.current
    void runRecovery(saved, 0, token)
    return () => {
      stopRecoveryWait()
      recoveredUid.current = ''
    }
  }, [c.uid])

  const submitOnline = async () => {
    const value = textRef.current.trim()
    const current = quoteRef.current
    if (!value || !current || !current.available || current.estimate <= 0) return
    if (value !== analyzedRef.current) {
      setConfirmOnline(false)
      c.reportError('文字已修改，当前报价已过期；请重新点「本机解析」后再确认')
      return
    }
    if (remoteBusy || submitLock.current) return
    if (recovery) {
      setConfirmOnline(false)
      c.reportError('本机还有上次未确定的在线解析记录，请先查询或清除后再提交，避免重复计费')
      return
    }
    const key = value + '|' + current.digest
    const requestId = orderRef.current?.key === key ? orderRef.current.id : nextId()
    const existing = readPendingIntent(c.uid)
    if (existing && existing.id !== requestId) {
      setConfirmOnline(false)
      c.reportError('本机已有另一笔未确定的在线解析请求，请先查询或清除后再提交，避免重复计费')
      return
    }
    submitLock.current = true
    setConfirmOnline(false)
    orderRef.current = { key, id: requestId, digest: current.digest }
    stopPolling()
    writePendingIntent(c.uid, { id: requestId, digest: current.digest })
    setOpen(true)
    setOnline({ id: requestId, status: 'submitting', error: '', cost: null, attempts: 0 })
    const out = await c.submitIntent(value, current, requestId).finally(() => {
      submitLock.current = false
    })
    if (!out) {
      setOnline({
        id: requestId,
        status: 'error',
        error: '没有收到提交结果，不会自动再次提交；请点「查询原任务」核对，避免重复计费。',
        cost: null,
        attempts: 0,
      })
      return
    }
    if (out.digest && out.digest !== current.digest) {
      setOnline({
        id: out.id,
        status: 'error',
        error: '返回的报价摘要与确认时不一致，已停止应用；不会自动重试或重复提交。',
        cost: null,
        attempts: 0,
      })
      return
    }
    if (out.id !== requestId) {
      writePendingIntent(c.uid, { id: out.id, digest: current.digest })
      orderRef.current = { key, id: out.id, digest: current.digest }
    }
    if (acceptOnline(out)) return
    setOnline({
      id: out.id,
      status: out.status === 'running' ? 'running' : 'queued',
      error: '',
      cost: out.cost ?? null,
      attempts: 0,
    })
    const token = ++pollToken.current
    poll(out.id, token, 0)
  }

  const queryOrder = () => {
    const order = onlineRef.current
    if (!order) return
    stopPolling()
    setOnline({ ...order, status: 'queued', error: '' })
    const token = ++pollToken.current
    poll(order.id, token, 0)
  }

  const stopWaiting = () => {
    stopPolling()
    setOnline((prev) =>
      prev
        ? {
            ...prev,
            status: 'stopped',
            error: '已停止等待；请求仍在后台处理，稍后可点「查询原任务」。不会自动重试或再次计费。',
          }
        : prev,
    )
  }

  const queryRecovery = () => {
    if (!recovery) return
    stopRecoveryWait()
    setRecovery({ ...recovery, status: 'checking', error: '' })
    const token = ++recoverToken.current
    void runRecovery({ id: recovery.id, digest: recovery.digest }, 0, token)
  }

  const stopRecovery = () => {
    stopRecoveryWait()
    setRecovery((prev) =>
      prev
        ? {
            ...prev,
            status: 'stopped',
            error: '已停止等待；可稍后点「查询原任务」。不会自动重试或重复提交。',
          }
        : prev,
    )
  }

  const clearRecovery = () => {
    stopRecoveryWait()
    clearPendingIntent(c.uid)
    setRecovery(null)
  }

  const runLocal = async () => {
    const value = text.trim()
    if (!value) {
      c.reportError('请先输入一句摆放要求，例如：光从左边来，方图居中，竖版上方留标题')
      return
    }
    if (remoteBusy) {
      c.reportError('在线解析任务仍在处理中，请先等待、停止或查询原任务，再重新解析')
      return
    }
    stopPolling()
    const parse = parseLocalIntent(value)
    analyzedRef.current = value
    setAnalyzedText(value)
    baseScopeRef.current = c.scope
    switchedScopeRef.current = false
    setLocal(parse)
    setPlan(parse.plan)
    manual.current = false
    setSuggestion(parse.suggestion)
    setSource('local')
    setOpen(true)
    setQuote(null)
    setQuoteState('loading')
    setConfirmOnline(false)
    setOnline(null)
    const result = await c.quoteIntent(value)
    if (result) {
      setQuote(result)
      setQuoteState('done')
      if (!manual.current) {
        setSuggestion(result.local)
        setPlan(buildOnlinePlan(parse, result.local))
      }
    } else {
      setQuoteState('failed')
    }
  }

  const editSuggestion = (patch: Partial<IntentSuggestion>) => {
    if (!suggestion) return
    manual.current = true
    const next: IntentSuggestion = { ...suggestion, ...patch }
    setSuggestion(next)
    setPlan(planFromSuggestion(next, local?.manualNotes ?? [], local?.notes ?? []))
  }

  const switchToScene = () => {
    if (c.scope === 'scene') return
    switchedScopeRef.current = true
    c.setScope('scene')
  }

  const closePreview = () => {
    stopPolling()
    const current = onlineRef.current
    if (current && ['submitting', 'queued', 'running', 'stopped', 'error'].includes(current.status)) {
      const saved = readPendingIntent(c.uid)
      if (saved) {
        setRecovery({
          ...saved,
          status: current.status === 'error' ? 'error' : 'stopped',
          error:
            current.error ||
            '已关闭预览；在线请求仍在后台处理，可点「查询原任务」恢复结果，不会自动重试或重复提交。',
          cost: current.cost,
          attempts: 0,
        })
      }
    } else if (current && ['succeeded', 'failed'].includes(current.status)) {
      clearPendingIntent(c.uid)
    }
    if (switchedScopeRef.current && c.scope !== baseScopeRef.current) {
      c.setScope(baseScopeRef.current)
    }
    switchedScopeRef.current = false
    setOpen(false)
    setConfirmOnline(false)
    setSuggestion(null)
    setPlan(null)
    setLocal(null)
    setQuote(null)
    setQuoteState('idle')
    setSource(null)
    setOnline(null)
    setAnalyzedText('')
    analyzedRef.current = ''
    const focusInput = () => {
      const el = area.current
      if (el && !el.disabled) el.focus({ preventScroll: true })
    }
    focusInput()
    window.setTimeout(() => {
      if (document.activeElement === document.body) focusInput()
    }, 0)
  }
  closePreviewRef.current = closePreview

  const apply = () => {
    if (!plan || !preview) return
    if (stale || preview.blocked.labels.length > 0) return
    if (!preview.hasChanges && !preview.focus.format && !preview.focus.productId) return
    clearPendingIntent(c.uid)
    switchedScopeRef.current = false
    c.applyIntentPlan(plan)
    stopPolling()
    setOpen(false)
    setConfirmOnline(false)
    setSuggestion(null)
    setPlan(null)
    setLocal(null)
    setQuote(null)
    setQuoteState('idle')
    setSource(null)
    setOnline(null)
    setAnalyzedText('')
    analyzedRef.current = ''
    setText('')
  }

  const ready =
    !!plan &&
    (plan.directives.length > 0 ||
      !!plan.formatFocus ||
      !!plan.shapeFocus ||
      (suggestion ? hasFocus(suggestion) : false))
  const hasFocusTarget = !!preview && (!!preview.focus.format || !!preview.focus.productId)
  const canApply = !!preview && !blocked && !stale && (preview.hasChanges || hasFocusTarget)

  return (
    <div className="loft-intent" ref={rootRef}>
      {recovery && (
        <div
          className="loft-recovery-bar"
          role={recovery.error ? 'alert' : 'status'}
          data-status={recovery.status}
        >
          <Cloud size={15} />
          <div className="loft-recovery-text">
            <b>上次在线解析任务 · 单号尾号 {recovery.id.slice(-4)}</b>
            <span>
              {recoveryBusy
                ? '正在查询原任务，只读取结果，不会自动重新提交或重复计费。'
                : recovery.error ||
                  '已停止等待；可点「查询原任务」恢复结果，不会自动重试或重复计费。'}
            </span>
          </div>
          {recoveryBusy ? (
            <>
              <LoaderCircle size={15} className="spin" />
              <button type="button" className="loft-small-btn" onClick={stopRecovery}>
                停止等待
              </button>
            </>
          ) : (
            <>
              <button type="button" className="loft-small-btn" onClick={queryRecovery}>
                查询原任务
              </button>
              <button type="button" className="loft-small-btn" onClick={clearRecovery}>
                清除记录
              </button>
            </>
          )}
        </div>
      )}

      {open && suggestion && plan && preview && (
        <section
          ref={previewRef}
          className="loft-intent-preview"
          role="region"
          aria-label="指令建议预览"
        >
          <header className="loft-intent-preview-head">
            <span className="loft-eyebrow">
              {source === 'online' ? <Cloud size={13} /> : <Sparkles size={13} />}
              {source === 'online' ? '在线解析建议（已约束到明确要求）' : '本机解析建议'}
            </span>
            <span className="grow" />
            <span className="loft-intent-keep">未指定的项目保持原样</span>
            <button
              type="button"
              className="loft-icon-btn is-small"
              aria-label="关闭建议预览"
              title="关闭预览"
              onClick={closePreview}
            >
              <X size={15} />
            </button>
          </header>

          <div className="loft-intent-preview-body">
            {stale && (
              <div className="loft-stale-notice" role="alert">
                <CircleAlert size={15} />
                <span>
                  文字已修改，当前建议与报价对应之前的输入；请重新点「本机解析」后再应用或在线解析。
                </span>
              </div>
            )}

            {blocked && (
              <div className="loft-blocked-notice" role="alert">
                <div>
                  <b>以下要求需要切换到「整套场景」</b>
                  <ul>
                    {preview.blocked.labels.map((label) => (
                      <li key={label}>{label}</li>
                    ))}
                  </ul>
                  <p>
                    当前范围「{currentScope}」只作用于已授权的画面，不会悄悄扩大到其它画幅、外形或共享布景；
                    点下方「切换到整套场景并重新计算」会按原指令重新计算变动与保留数量，再确认应用。
                  </p>
                </div>
              </div>
            )}

            <div className="loft-intent-fields">
              <label>
                <span>光向</span>
                <select
                  aria-label="建议光向"
                  value={suggestion.light ?? ''}
                  disabled={!!c.busy || stale || remoteBusy}
                  onChange={(event) =>
                    editSuggestion({
                      light: (event.target.value || null) as IntentSuggestion['light'],
                    })
                  }
                >
                  <option value="">保持原样</option>
                  <option value="left">左侧来光</option>
                  <option value="right">右侧来光</option>
                  <option value="center">正面光</option>
                </select>
              </label>
              <label>
                <span>水平摆放</span>
                <select
                  aria-label="建议水平摆放"
                  value={suggestion.align ?? ''}
                  disabled={!!c.busy || stale || remoteBusy}
                  onChange={(event) =>
                    editSuggestion({
                      align: (event.target.value || null) as IntentSuggestion['align'],
                    })
                  }
                >
                  <option value="">保持原样</option>
                  <option value="left">靠左对齐</option>
                  <option value="center">水平居中</option>
                  <option value="right">靠右对齐</option>
                </select>
              </label>
              <label>
                <span>画幅</span>
                <select
                  aria-label="建议画幅"
                  value={suggestion.format ?? ''}
                  disabled={!!c.busy || stale || remoteBusy}
                  onChange={(event) =>
                    editSuggestion({
                      format: (event.target.value || null) as IntentSuggestion['format'],
                    })
                  }
                >
                  <option value="">保持当前</option>
                  <option value="sq">方图 1:1</option>
                  <option value="pt">竖版 3:4</option>
                </select>
              </label>
              <label>
                <span>优先外形</span>
                <select
                  aria-label="建议优先外形"
                  value={suggestion.shape ?? ''}
                  disabled={!!c.busy || stale || remoteBusy}
                  onChange={(event) =>
                    editSuggestion({
                      shape: (event.target.value || null) as IntentSuggestion['shape'],
                    })
                  }
                >
                  <option value="">保持当前</option>
                  <option value="tall">高瓶</option>
                  <option value="jar">矮罐</option>
                  <option value="box">盒装</option>
                </select>
              </label>
              <label className="loft-check-field">
                <input
                  type="checkbox"
                  aria-label="建议上方留白"
                  checked={suggestion.head}
                  disabled={!!c.busy || stale || remoteBusy}
                  onChange={(event) => editSuggestion({ head: event.target.checked })}
                />
                <span>上方留出标题空间</span>
              </label>
            </div>

            <div className="loft-intent-result">
              <div className="loft-intent-lines">
                {describeDirectives(plan).length ? (
                  describeDirectives(plan).map((line) => (
                    <span key={line} className="loft-changed-chip">
                      <Check size={13} />
                      {line}
                    </span>
                  ))
                ) : (
                  <span className="loft-quiet-line">没有识别到可自动应用的布景改动。</span>
                )}
              </div>
              {plan.manualNotes.length > 0 && (
                <div className="loft-manual-notes" role="note">
                  {preview.manualNotes.map((note) => (
                    <span key={note} className="loft-manual-note">
                      <Wrench size={13} />
                      {note}
                    </span>
                  ))}
                </div>
              )}
              <div className="loft-impact-line">
                <b data-impact="counts">
                  当前 {preview.impact.currentTotal} 张：将变动 {preview.impact.currentChanged} 张，保留{' '}
                  {preview.impact.currentKept} 张
                </b>
                {preview.impact.futureTotal > 0 && (
                  <b data-impact="future">
                    确认试样后其余 {preview.impact.futureTotal} 张：将变动 {preview.impact.futureChanged} 张，保留{' '}
                    {preview.impact.futureKept} 张
                  </b>
                )}
                {preview.changes.length > 0 ? (
                  <span>
                    {preview.changes
                      .map((change) => change.field + '：' + change.from + ' → ' + change.to)
                      .join('；')}
                  </span>
                ) : preview.hasChanges ? (
                  <span>共享摆法已更新，当前活跃画面没有变化（主改确认试样后的同类画面）。</span>
                ) : blocked ? (
                  <span>当前范围「{currentScope}」下没有可应用的改动。</span>
                ) : (
                  <span>不会改变任何画面，保持原样。</span>
                )}
              </div>
              {noteList.length > 0 && (
                <div className="loft-intent-notes">
                  {noteList.map((note) => (
                    <span key={note} className="loft-note-chip is-muted">
                      {note}
                    </span>
                  ))}
                </div>
              )}
              {!preview.hasChanges && !blocked && (
                <p className="loft-tip">
                  这条指令与实际布景一致，没有需要应用的改动；取消或再次调整都不会写入新版本。
                </p>
              )}
            </div>

            <div className="loft-intent-online">
              {quoteState === 'loading' && (
                <span className="loft-quiet-line" role="status">
                  <LoaderCircle size={14} className="spin" />
                  正在核对在线解析报价…
                </span>
              )}
              {quoteState === 'done' && quote && (
                quote.available && quote.estimate > 0 ? (
                  <div className="loft-online-offer">
                    <Cloud size={15} />
                    <span>
                      可选在线解析：{quote.model || '已配置模型'} · 预计 {formatPrice(quote.estimate)}
                      <small>
                        确认后将发送下方整段文字及固定解析指令。请先删去货号、价格等敏感信息；不会自动附加照片、商品档案或项目文件。
                      </small>
                    </span>
                    <button
                      type="button"
                      className="loft-small-btn"
                      disabled={!!c.busy || orderBusy || stale || !!recovery}
                      title={
                        recovery
                          ? '请先查询或清除上次未确定的在线解析记录，避免重复计费'
                          : stale
                            ? '文字已修改，请重新本机解析后再报价'
                            : '需单独确认后发送文字'
                      }
                      onClick={() => setConfirmOnline(true)}
                    >
                      在线解析（需确认）
                    </button>
                  </div>
                ) : (
                  <p className="loft-quiet-line">
                    <CircleAlert size={14} />
                    在线解析暂不可用
                    {quote.reason && !quote.reason.includes('本机解析') ? '：' + quote.reason : ''}
                    ，仍可使用本机解析和手动调整。
                  </p>
                )
              )}
              {quoteState === 'failed' && (
                <p className="loft-quiet-line">
                  <CircleAlert size={14} />
                  在线报价暂不可用，仍可使用本机解析和手动调整，不会产生费用。
                </p>
              )}
              {online && (
                <div
                  className="loft-online-status"
                  role={online.error ? 'alert' : 'status'}
                  data-status={online.status}
                >
                  {orderBusy ? (
                    <>
                      <LoaderCircle size={15} className="spin" />
                      <span>
                        在线解析进行中（{online.status === 'submitting' ? '正在确认提交' : '正在解析'}）…
                        已发送的文字及固定解析指令不会自动附加照片或商品档案。
                      </span>
                      {online.status !== 'submitting' && (
                        <button type="button" className="loft-small-btn" onClick={stopWaiting}>
                          停止等待
                        </button>
                      )}
                    </>
                  ) : online.status === 'succeeded' ? (
                    <>
                      <ShieldCheck size={15} />
                      <span>
                        在线解析完成{online.cost !== null ? ' · 本次约 ' + formatPrice(online.cost) : ''}。请核对上方建议后再应用。
                      </span>
                    </>
                  ) : (
                    <>
                      <CircleAlert size={15} />
                      <span>{online.error || '在线解析未完成，可改用本机解析。'}</span>
                      <button type="button" className="loft-small-btn" onClick={queryOrder}>
                        查询原任务
                      </button>
                      {local && (
                        <button
                          type="button"
                          className="loft-small-btn"
                          onClick={() => {
                            manual.current = false
                            setSuggestion(local.suggestion)
                            setPlan(local.plan)
                            setSource('local')
                          }}
                        >
                          改用本机解析
                        </button>
                      )}
                    </>
                  )}
                </div>
              )}
            </div>
          </div>

          <footer className="loft-intent-preview-foot">
            <span className="loft-quiet-line">
              <ShieldCheck size={14} />
              {blocked ? '先切换整套场景，再确认应用' : '建议只是预览，确认后才会应用到布景'}
            </span>
            <span className="grow" />
            <button type="button" className="loft-secondary-btn" onClick={closePreview}>
              不应用
            </button>
            {blocked && (
              <button
                type="button"
                className="loft-primary-btn"
                disabled={!!c.busy || stale || recoveryBusy}
                onClick={switchToScene}
                title="明确切换为整套场景并按原输入重新计算"
              >
                <Sparkles size={15} />
                切换到「整套场景」并重新计算
              </button>
            )}
            <button
              type="button"
              className={blocked ? 'loft-secondary-btn' : 'loft-primary-btn'}
              disabled={!!c.busy || !ready || !canApply || stale || remoteBusy}
              onClick={apply}
              title={
                blocked
                  ? '请先切换到整套场景并重新计算'
                  : preview.hasChanges
                    ? '应用到布景，可随时撤销'
                    : '只切换查看的画幅或商品，不改变布景'
              }
            >
              <Sparkles size={15} />
              应用到布景
            </button>
          </footer>
        </section>
      )}

      <div className="loft-intent-bar">
        <div className="loft-scope">
          <span className="loft-scope-label">修改范围</span>
          <div className="loft-segmented" role="group" aria-label="修改范围">
            {SCOPES.map((item) => (
              <button
                type="button"
                key={item.key}
                aria-pressed={c.scope === item.key}
                disabled={!!c.busy}
                title={item.hint}
                onClick={() => c.setScope(item.key)}
              >
                {item.label}
              </button>
            ))}
          </div>
          <small title={SCOPES.find((item) => item.key === c.scope)?.hint}>
            {currentView
              ? SCOPES.find((item) => item.key === c.scope)?.hint +
                ' · ' +
                currentView.product.name +
                ' · ' +
                FORMAT_LABEL[currentView.format]
              : '请先选择画面'}
          </small>
        </div>
        <form
          className="loft-intent-form"
          onSubmit={(event) => {
            event.preventDefault()
            void runLocal()
          }}
        >
          <Sparkles size={16} className="loft-intent-icon" />
          <textarea
            ref={area}
            rows={1}
            aria-label="摆放指令"
            placeholder="例如：光从左边来，方图居中，竖版上方留标题"
            maxLength={400}
            value={text}
            disabled={!!c.busy || remoteBusy}
            onChange={(event) => setText(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
                event.preventDefault()
                void runLocal()
              }
            }}
          />
          <span className="loft-intent-count">{text.length}/400</span>
          <button
            type="submit"
            className="loft-primary-btn"
            disabled={!!c.busy || remoteBusy || !text.trim()}
            title={
              remoteBusy
                ? '在线解析任务正在处理中，请先等待、停止或查询原任务'
                : '只在本机解析这段文字，不调用在线模型、不产生费用'
            }
          >
            本机解析
          </button>
        </form>
      </div>

      {confirmOnline && quote && (
        <Sheet
          title="确认使用在线解析"
          subtitle="这一步会产生费用，需确认后发送下方整段文字及固定解析指令"
          close={() => setConfirmOnline(false)}
          footer={
            <>
              <button
                type="button"
                className="loft-secondary-btn"
                onClick={() => setConfirmOnline(false)}
              >
                取消
              </button>
              <button
                type="button"
                className="loft-primary-btn"
                disabled={!!c.busy || stale || !!recovery || !quote.available || quote.estimate <= 0}
                onClick={() => void submitOnline()}
              >
                <Cloud size={15} />
                确认发送并解析（{formatPrice(quote.estimate)}）
              </button>
            </>
          }
        >
          <div className="loft-confirm-online">
            <dl className="loft-slot-facts">
              <div>
                <dt>发送内容</dt>
                <dd>
                  「{text.trim()}」
                  <small>整段原样发送；文字中手输的货号、价格等也会随文字一起发送，请先删去敏感信息。</small>
                </dd>
              </div>
              <div>
                <dt>不自动附加</dt>
                <dd>不会自动附加照片、空景照片、商品档案、价格表或项目文件。</dd>
              </div>
              <div>
                <dt>模型</dt>
                <dd>{quote.model || '已配置模型'}</dd>
              </div>
              <div>
                <dt>预计费用</dt>
                <dd>
                  <b>{formatPrice(quote.estimate)}</b>（以服务商实际账单为准）
                </dd>
              </div>
              <div>
                <dt>重试规则</dt>
                <dd>失败或中断不会自动重试；可先用本机解析，确认后只执行这一次。</dd>
              </div>
            </dl>
            <p className="loft-tip">
              解析结果只给出光向、对齐、上方留白、画幅和外形的文字建议，不会自动改动任何画面，也不会生成图片。
            </p>
          </div>
        </Sheet>
      )}
    </div>
  )
}

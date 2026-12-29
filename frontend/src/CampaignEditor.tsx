import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react'
import {
  ArrowLeft,
  ArrowRight,
  BadgePercent,
  Check,
  CheckCheck,
  ChevronRight,
  CircleHelp,
  FileCheck2,
  History,
  Languages,
  Layers,
  LoaderCircle,
  Palette,
  RefreshCw,
  RotateCcw,
  ScanText,
  Search,
  Undo2,
  X,
} from 'lucide-react'
import { DeskHeader } from './DeskUI'
import { localTime } from './desk'
import { errMsg } from './studio'
import { StudioError } from './api'
import {
  campaignApi,
  frameImage,
  languages,
  type Campaign,
  type Change,
  type Comparison,
  type Edition,
  type Frame,
  type Line,
  type Tool,
  type Workspace,
} from './campaign'
import {
  affected,
  changeFocus,
  frameLabel,
  fromLine,
  localKey,
  newWorkspace,
  phrases,
  readWorkspace,
  requestFor,
  saleSummary,
  tools,
  written,
  type Gesture,
} from './campaignDraft'
import { CampaignReview } from './CampaignReview'
import { CampaignCanvas } from './CampaignCanvas'
import { CampaignPromo } from './CampaignPromo'
import { CampaignText } from './CampaignText'
import { CampaignTint } from './CampaignTint'
import { CampaignLanguage } from './CampaignLanguage'
import { Message, Popup, Thumb } from './CampaignControls'

const icons = { batch: BadgePercent, retouch: ScanText, translate: Languages, variant: Palette }
const keyList = Object.keys(tools) as Tool[]
const tips: Record<Tool, string> = {
  batch: '选择价格、文案或活动贴纸',
  retouch: '选择文字或在图上框选区域',
  translate: '填写或选择要应用的译文',
  variant: '在商品上点击取色，再选目标色',
}

function sourceTitle(f: Frame) {
  return f.fields.title || f.name || f.sku || '未命名商品'
}
function describe(change: Change | undefined, w: Workspace, c: Comparison | undefined) {
  if (!change) return tips[w.tool]
  switch (change.kind) {
    case 'restore':
      return '恢复整个批次'
    case 'batch':
      return saleSummary(w.sale)
    case 'remove_patch':
      return '移除改字区域'
    case 'retouch':
      return change.patch.text ? '替换选区内的文字' : '清除选区内的文字'
    case 'translate':
      return languages[change.locale] + ' · ' + change.pairs.length + ' 条译文'
    case 'variant':
      return `新增 ${change.colors.length} 款${c?.match_pixels ? ' · 预览匹配 ' + c.match_pixels.toLocaleString() + ' 像素' : ''}`
  }
}
function modeFor(w: Workspace): Gesture {
  if (w.tool === 'retouch') return 'patch'
  if (w.tool === 'batch' && w.sale.panel === 'sticker' && w.sale.mark === 'add') return 'stamp'
  if (w.tool === 'variant' && !w.tint.origin) return 'sample'
  return 'idle'
}

function usePreview(item: Campaign, change: Change | undefined, focus: string, variant: number) {
  const key = change ? JSON.stringify({ id: item.id, revision: item.revision, change, focus, variant }) : ''
  const [check, set] = useState<{ key: string; result?: Comparison; error?: string; stale?: boolean }>()
  const [count, retry] = useState(0)
  useEffect(() => {
    if (!key) return
    let active = true
    const timer = setTimeout(() => {
      const request = JSON.parse(key) as { change: Change; focus: string; variant: number }
      void campaignApi
        .compare(item, request.change, request.focus, request.variant)
        .then((result) => {
          if (active) set({ key, result })
        })
        .catch((e) => {
          if (active)
            set({
              key,
              error: errMsg(e),
              stale: e instanceof StudioError && e.code === 'REVISION_CONFLICT',
            })
        })
    }, 210)
    return () => {
      active = false
      clearTimeout(timer)
    }
  }, [item, key, count])
  const fresh = check?.key === key
  // Never submit a previous preview after the user changes a field or the selected scope.
  return {
    key,
    loading: !!key && !fresh,
    comparison: fresh ? check.result : undefined,
    error: fresh ? check.error : undefined,
    stale: fresh && check.stale,
    again: () => {
      set(undefined)
      retry((v) => v + 1)
    },
  }
}

type Props = {
  item: Campaign
  focus?: string
  tool?: Tool
  note?: string
  issue: string
  busy: boolean
  clear: () => void
  close: () => void
  library: () => void
  fromCatalog?: boolean
  fromPricing?: boolean
  fromFinals?: boolean
  refresh: () => void
  selection: (focusId: string) => void
  scope?: string[]
  save: (change: Change, focus: string, tool: Tool) => void
}

export function CampaignEditor(props: Props) {
  const { item, busy, issue, clear, library, save, selection, refresh, close } = props
  const [w, set] = useState(() => readWorkspace(item, props.focus, props.tool, props.scope))
  const [gesture, draw] = useState<Gesture>(() => modeFor(w))
  const [history, browse] = useState(false)
  const [undo, restore] = useState<Edition>()
  const [confirm, ask] = useState('')
  const [query, search] = useState('')
  const [error, fail] = useState('')
  const [info, tell] = useState(props.note ?? '')
  const [reading, load] = useState(false)
  const [help, guide] = useState(false)
  const [narrow, showPane] = useState<'film' | 'controls'>('controls')
  const [battery, storageError] = useState(false)
  const [leaving, leave] = useState<(() => void) | null>(null)
  const [reset, resetPrompt] = useState(false)
  const [selectionPrompt, askSelection] = useState(false)
  const side = useRef<HTMLDivElement>(null)
  const rail = useRef<HTMLDivElement>(null)
  const scanTicket = useRef(0)
  const frame = item.frames.find((f) => f.id === w.focus) ?? item.frames[0]
  const currentIndex = item.frames.indexOf(frame)
  const chosen = useMemo(() => affected(w, item), [w.tool, w.selected, w.focus, w.scan.regions, item])
  const local =
    w.tool === 'retouch' || w.tool === 'variant' || (w.tool === 'translate' && w.scan.regions.length > 0)
  const request = useMemo<Change | undefined>(
    () => (undo ? { kind: 'restore', version: undo.id } : requestFor(w, chosen)),
    [w, chosen, undo],
  )
  const check = usePreview(item, request, frame.id, request?.kind === 'variant' ? w.tint.active : 0)
  const { comparison, loading } = check
  const selected = new Set(w.selected)
  const shown = query.trim()
    ? item.frames.filter((f) =>
        [f.name, f.sku, f.channel, frameLabel(f)]
          .join(' ')
          .toLowerCase()
          .includes(query.toLowerCase().trim()),
      )
    : item.frames
  const onScreen = shown.every((f) => selected.has(f.id))
  const pending = !!w.translate.pending
  const blocked = busy || reading || pending
  const status = issue || error || check.error
  const differs = request && comparison && !loading
  const description = describe(request, w, comparison)
  const added = comparison ? comparison.total - item.count : 0
  const title = undo
    ? '恢复到 V' + undo.revision
    : added > 0
      ? '新增 ' + added + ' 张'
      : '应用到 ' + (comparison?.impact.length ?? chosen.length) + ' 张'
  const countTrans = w.tool === 'translate' ? phrases(chosen, w.scan.regions) : []
  const notTranslated =
    countTrans.filter((s) => !w.translate.omit.includes(s)).length - written(w.translate, countTrans).length
  const otherDrafts = Object.values(w.locals).some(
    (l) => l.patch || l.remove || l.tint.origin || l.scan.regions.length,
  )
  const changeScope =
    otherDrafts ||
    !!saleSummary(w.sale) ||
    !!w.patch ||
    !!w.translate.values.length ||
    !!w.tint.origin ||
    !!w.scan.regions.length
  const hasUnapplied = changeScope || !!undo
  const invisibleStamp =
    w.sale.mark === 'add' && w.sale.sticker.ink.toLowerCase() === w.sale.sticker.color.toLowerCase()
  const canSave = !blocked && !!differs && !(w.tool === 'batch' && !undo && invisibleStamp)

  useEffect(() => {
    try {
      localStorage.setItem(localKey(item), JSON.stringify(w))
      storageError(false)
    } catch {
      storageError(true)
    }
  }, [w, item])
  useEffect(() => {
    if (!info) return
    const timer = setTimeout(() => tell(''), 4400)
    return () => clearTimeout(timer)
  }, [info])
  useEffect(() => {
    if (side.current) side.current.scrollTop = 0
  }, [w.tool, history, w.sale.panel, !!w.patch])
  useEffect(() => {
    rail.current
      ?.querySelector('[aria-current="true"]')
      ?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
  }, [frame.id, narrow])
  useEffect(() => {
    if (!battery || !changeScope) return
    const warn = (e: BeforeUnloadEvent) => {
      e.preventDefault()
      e.returnValue = ''
    }
    window.addEventListener('beforeunload', warn)
    return () => window.removeEventListener('beforeunload', warn)
  }, [battery, changeScope])

  function update(next: Partial<Workspace>) {
    set((old) => ({ ...old, ...next }))
    fail('')
    tell('')
    clear()
  }
  function switchTool(tool: Tool) {
    if (blocked) return
    browse(false)
    restore(undefined)
    showPane('controls')
    update({ tool })
    draw(modeFor({ ...w, tool }))
  }
  function jump(id: string) {
    if (blocked || id === frame.id) return
    if (!item.frames.some((f) => f.id === id)) return
    scanTicket.current++
    const next = changeFocus(w, id)
    set(next)
    draw(modeFor(next))
    fail('')
    tell('')
    clear()
  }
  function toggle(id: string) {
    if (selected.has(id)) selected.delete(id)
    else selected.add(id)
    update({ selected: [...selected] })
  }
  function toggleAll() {
    for (const f of shown) {
      if (onScreen) selected.delete(f.id)
      else selected.add(f.id)
    }
    update({ selected: [...selected] })
  }
  function historyMode(on: boolean, edition?: Edition) {
    if (blocked) return
    showPane('controls')
    browse(on)
    restore(edition)
    fail('')
    clear()
    draw(on ? 'idle' : modeFor(w))
  }
  async function scan() {
    if (blocked) return
    fail('')
    load(true)
    const task = ++scanTicket.current
    try {
      const result = await campaignApi.ocr(item, frame, w.scan.locale)
      if (task === scanTicket.current) {
        update({ scan: { ...w.scan, lines: result.lines, regions: [], completed: true } })
        if (result.lines.length) tell(result.engine + ' 找到 ' + result.lines.length + ' 行，请核对小字')
      }
    } catch (e) {
      if (task === scanTicket.current) fail(errMsg(e))
    } finally {
      if (task === scanTicket.current) load(false)
    }
  }
  function pickLine(line: Line) {
    if (blocked) return
    const patch = fromLine(line, frame)
    if (w.tool === 'translate') {
      const old = w.scan.regions
      const has = old.find((p) => p.box.x === patch.box.x && p.box.y === patch.box.y)
      if (!has && old.length >= 40) {
        fail('一张图片最多选择 40 个区域')
        return
      }
      update({
        scan: {
          ...w.scan,
          regions: has ? old.filter((p) => p !== has) : [...old, { ...patch, role: 'custom' }],
        },
      })
    } else {
      update({ patch, index: null, remove: false })
      draw('patch')
      showPane('controls')
    }
  }
  function resetCurrent() {
    const defaults = newWorkspace(item, frame.id, w.tool)
    if (w.tool === 'batch') update({ sale: defaults.sale })
    if (w.tool === 'retouch') update({ patch: null, index: null, remove: false })
    if (w.tool === 'translate') update({ translate: defaults.translate, scan: { ...w.scan, regions: [] } })
    if (w.tool === 'variant') update({ tint: defaults.tint })
    draw(modeFor(defaults))
    resetPrompt(false)
  }
  function exit(action: () => void) {
    if (battery && changeScope) {
      leave(() => action)
      return
    }
    action()
  }
  function openSelection() {
    if (hasUnapplied) {
      askSelection(true)
      return
    }
    exit(() => selection(frame.id))
  }
  function keys(e: KeyboardEvent) {
    if (
      blocked ||
      e.nativeEvent.isComposing ||
      e.altKey ||
      e.ctrlKey ||
      e.metaKey ||
      (e.target instanceof Element && e.target.closest('input,select,textarea,button,dialog.cp-popup'))
    )
      return
    const move =
      e.key === 'ArrowRight' || e.key === 'ArrowDown'
        ? 1
        : e.key === 'ArrowLeft' || e.key === 'ArrowUp'
          ? -1
          : 0
    const next = item.frames[currentIndex + move]
    if (move && next) {
      e.preventDefault()
      jump(next.id)
    }
  }
  const common = { frame, w, update, gesture, draw, picked: pickLine, scan: () => void scan(), reading }
  return (
    <div className="cp-editor" tabIndex={-1} onKeyDown={keys} inert={busy}>
      <DeskHeader
        title="批量改图"
        close={() => exit(props.fromCatalog || props.fromFinals ? close : library)}
      >
        <span className="cp-title" title={item.name}>
          {item.name}
        </span>
        <span className="cp-version">
          <CheckCheck size={14} />V{item.revision} 已保存
        </span>
        <button className="cp-plain cp-help" aria-label="操作说明" onClick={() => guide(true)}>
          <CircleHelp size={17} />
        </button>
        <button
          className="cp-plain cp-undo"
          aria-label="撤销到上一版本"
          title="撤销到上一版本"
          disabled={item.history.length < 2 || blocked}
          onClick={() => historyMode(true, item.history[1])}
        >
          <Undo2 size={16} />
        </button>
        <button
          className="cp-text-button cp-history-button"
          aria-label="版本历史"
          aria-pressed={history}
          disabled={blocked}
          onClick={() => historyMode(!history)}
        >
          <History size={16} />
          <span>版本历史</span>
        </button>
        <button
          className="md-primary cp-selection"
          disabled={busy || reading}
          onClick={openSelection}
        >
          <FileCheck2 size={16} />
          <span>进入选稿</span>
          <ArrowRight size={14} />
        </button>
        <button className="cp-plain" onClick={() => exit(close)} aria-label={props.fromFinals ? "返回商品定稿" : props.fromPricing ? "返回商品核价" : props.fromCatalog ? "返回商品中心" : "关闭改图工作区"}>
          <X size={17} />
        </button>
      </DeskHeader>
      <div className={'cp-layout cp-show-' + narrow}>
        <aside className="cp-film">
          <div className="cp-film-head">
            <div className="cp-row">
              <h3>
                商品图 <span>{item.count}</span>
              </h3>
              <button
                className="cp-plain cp-mobile"
                onClick={() => showPane('controls')}
                aria-label="收起商品列表"
              >
                <ChevronRight size={15} />
              </button>
            </div>
            {item.count > 5 && (
              <div className="cp-search">
                <Search size={14} />
                <input
                  placeholder="搜索商品或 SKU"
                  aria-label="搜索商品或 SKU"
                  value={query}
                  onChange={(e) => search(e.target.value)}
                />
              </div>
            )}
            {!history && !local ? (
              <div className="cp-row">
                <label>
                  <input
                    type="checkbox"
                    disabled={!shown.length || pending}
                    checked={!!shown.length && onScreen}
                    onChange={toggleAll}
                  />
                  {query ? '全选结果' : '全选'} · {w.selected.length}
                </label>
                <button
                  className="cp-link"
                  disabled={pending}
                  onClick={() => update({ selected: [frame.id] })}
                >
                  仅当前
                </button>
              </div>
            ) : (
              <small>{history ? '恢复将作用于整个批次' : '单图操作，点选切换'}</small>
            )}
          </div>
          <div className="cp-scroll cp-roll" ref={rail}>
            {shown.map((f) => (
              <div key={f.id} className="cp-frame" aria-current={f.id === frame.id}>
                {!local && !history && (
                  <input
                    type="checkbox"
                    checked={selected.has(f.id)}
                    aria-label={'选择商品图 ' + sourceTitle(f) + ' ' + frameLabel(f)}
                    disabled={pending}
                    onChange={() => toggle(f.id)}
                  />
                )}
                <button
                  onClick={() => jump(f.id)}
                  disabled={blocked}
                  aria-label={'查看 ' + sourceTitle(f) + ' ' + frameLabel(f) + ' ' + f.channel}
                >
                  <Thumb url={frameImage(item.id, f, true)} alt="" />
                  <span>
                    <strong title={sourceTitle(f)}>{sourceTitle(f)}</strong>
                    <small>{[f.sku, f.channel].filter(Boolean).join(' · ')}</small>
                    <small>{frameLabel(f)}</small>
                  </span>
                  {comparison?.impact.some((entry) => entry.id === f.id) && <i />}
                </button>
              </div>
            ))}
            {!shown.length && <p>没有匹配的商品</p>}
          </div>
          <div className="cp-film-bottom">
            <button onClick={() => exit(library)}>
              <ArrowLeft size={14} />
              返回改图列表
            </button>
          </div>
        </aside>
        <CampaignCanvas
          item={item}
          frame={frame}
          comparison={comparison}
          loading={loading}
          w={w}
          update={update}
          draw={draw}
          gesture={gesture}
          pickLine={pickLine}
          go={jump}
          review={history ? (undo ? 'V' + undo.revision : '当前版本') : undefined}
        />
        <aside className="cp-panel">
          <div className="cp-mobile-bar cp-mobile">
            <button className="cp-text-button" aria-label="商品图列表" onClick={() => showPane('film')}>
              <Layers size={14} />
              商品图 {item.count}
            </button>
            <small>
              {frame.sku || frame.channel} · {sourceTitle(frame)}
            </small>
          </div>
          {history ? (
            <div className="cp-panel-history">
              <div className="cp-row">
                <h3>
                  <History size={16} />
                  历史版本
                </h3>
                <button className="cp-link" onClick={() => historyMode(false)}>
                  回到编辑
                </button>
              </div>
              <p>选择历史图查看效果。恢复会创建新版本，之前的记录和导出仍可找回。</p>
            </div>
          ) : (
            <nav className="cp-tools" aria-label="改图工具">
              {keyList.map((tool) => {
                const Icon = icons[tool]
                return (
                  <button
                    key={tool}
                    aria-pressed={w.tool === tool}
                    disabled={blocked && w.tool !== tool}
                    onClick={() => switchTool(tool)}
                  >
                    <Icon size={19} />
                    {tools[tool]}
                  </button>
                )
              })}
            </nav>
          )}
          <div className="cp-scroll cp-options" ref={side}>
            {history ? (
              <div className="cp-editions">
                {item.history.map((e, i) => (
                  <button
                    key={e.id}
                    aria-pressed={undo?.id === e.id || (!i && !undo)}
                    onClick={() => historyMode(true, i ? e : undefined)}
                  >
                    <span>V{e.revision}</span>
                    <span>
                      <strong>{e.title}</strong>
                      <small>
                        {localTime(e.updated)} · {e.count} 张
                      </small>
                    </span>
                    {i === 0 ? (
                      <small>当前</small>
                    ) : undo?.id === e.id ? (
                      <Check size={15} />
                    ) : (
                      <ChevronRight size={14} />
                    )}
                  </button>
                ))}
              </div>
            ) : (
              <>
                {w.tool === 'batch' && (
                  <CampaignPromo
                    sale={w.sale}
                    chosen={chosen}
                    frame={frame}
                    gesture={gesture}
                    draw={draw}
                    change={(patch) => update({ sale: { ...w.sale, ...patch } })}
                    retouch={() => switchTool('retouch')}
                  />
                )}
                {w.tool === 'retouch' && <CampaignText {...common} />}
                {w.tool === 'translate' && <CampaignLanguage {...common} chosen={chosen} />}
                {w.tool === 'variant' && (
                  <CampaignTint
                    tint={w.tint}
                    gesture={gesture}
                    draw={draw}
                    change={(patch) => update({ tint: { ...w.tint, ...patch } })}
                  />
                )}
              </>
            )}
          </div>
          <footer className="cp-panel-foot">
            {battery && <Message>本机暂时不能暂存面板输入，请应用后再离开。</Message>}
            {status ? (
              <Message
                close={
                  issue || error
                    ? () => {
                        fail('')
                        clear()
                      }
                    : undefined
                }
              >
                {status}
                {(check.stale || issue) && (
                  <button className="cp-link" onClick={refresh}>
                    <RefreshCw size={13} />
                    载入最新版
                  </button>
                )}
                {!issue && !check.stale && check.error && (
                  <button className="cp-link" onClick={check.again}>
                    重新预览
                  </button>
                )}
              </Message>
            ) : info ? (
              <Message ok close={() => tell('')}>
                {info}
              </Message>
            ) : (
              <div className="cp-summary">
                <span>
                  {loading ? (
                    <>
                      <LoaderCircle size={13} className="spin" />
                      正在预览…
                    </>
                  ) : history ? (
                    undo ? (
                      '预览 V' + undo.revision
                    ) : (
                      '选择版本后可预览'
                    )
                  ) : !chosen.length ? (
                    '请先勾选要修改的商品图'
                  ) : (
                    description
                  )}
                </span>
                {!!comparison?.skipped.length && <small>有 {comparison.skipped.length} 项跳过</small>}
              </div>
            )}
            <div className="cp-row">
              {!history && (
                <button
                  className="cp-plain"
                  aria-label="重置当前工具"
                  title="重置当前工具"
                  disabled={blocked}
                  onClick={() => resetPrompt(true)}
                >
                  <RotateCcw size={16} />
                </button>
              )}
              <button className="md-primary" disabled={!canSave} onClick={() => ask(check.key)}>
                {canSave ? '核对并' + title : history ? '核对恢复' : loading ? '正在预览' : '核对修改'}
                <ChevronRight size={16} />
              </button>
            </div>
          </footer>
        </aside>
      </div>
      {confirm && confirm === check.key && comparison && request && (
        <CampaignReview
          item={item}
          change={request}
          title={title}
          description={description}
          total={comparison.total}
          skipped={comparison.skipped}
          canSave={canSave}
          cancel={() => ask('')}
          confirm={() => {
            if (canSave && confirm === check.key) {
              ask('')
              save(request, comparison.target, w.tool)
            }
          }}
        >
          {request.kind === 'translate' && notTranslated > 0 && (
            <p>另有 {notTranslated} 条未修改的原文会保留。请确认语种和单位。</p>
          )}
          {request.kind === 'variant' && <p>按预览配色复制成新款。请核对实物颜色、材质和保护区。</p>}
          {request.kind === 'retouch' && !request.patch.text.trim() && (
            <p>选区只修补背景，不添加新文字。</p>
          )}
          {changeScope &&
            (undo ||
              otherDrafts ||
              (w.tool !== 'batch' && saleSummary(w.sale)) ||
              (w.tool !== 'variant' && w.tint.origin) ||
              (w.tool !== 'translate' && (w.translate.values.length > 0 || w.scan.regions.length > 0)) ||
              (w.tool !== 'retouch' && w.patch)) && (
              <p className="cp-caution">
                {undo
                  ? '恢复后，未应用的输入将重置。'
                  : '只保存本次核对的修改。其他图片或工具中未应用的输入将重置。'}
              </p>
            )}
          <p>
            {undo ? '恢复后多出的图片会留在历史中。' : ''}
            新增或内容有变动的图片需重新选稿。原始图片、旧版本和已导出的包将保留。
          </p>
        </CampaignReview>
      )}
      {help && (
        <Popup title="批量改图操作说明" close={() => guide(false)}>
          <p>
            左侧勾选影响范围，点缩略图切换预览。「仅当前」可单独调整一件。改字、换色与图片识别只作用于当前图。
          </p>
          <p>
            改价、文案和贴纸可以一起应用。选中图片内的文字后，可改成可复用的价格层。外语版与配色默认保留原图。
          </p>
          <p>点击「前后对比」并拖动滑块，或按住空格查看修改前。确认后生成本机版本，历史记录可以回退。</p>
          <p>「进入选稿」读取已保存的成片。请确认各张文字和商品颜色，只有标为通过的成片能进入 ZIP。</p>
        </Popup>
      )}
      {reset && (
        <Popup
          title={'重置' + tools[w.tool] + '工具'}
          close={() => resetPrompt(false)}
          footer={
            <>
              <button className="md-secondary" onClick={() => resetPrompt(false)}>
                取消
              </button>
              <button className="md-primary" onClick={resetCurrent}>
                确认重置
              </button>
            </>
          }
        >
          <p>清除当前工具未应用的修改，保留已保存版本。</p>
        </Popup>
      )}
      {selectionPrompt && (
        <Popup
          title="有未应用的修改"
          close={() => askSelection(false)}
          footer={
            <>
              <button className="md-secondary" onClick={() => askSelection(false)}>
                返回继续改
              </button>
              <button
                className="md-primary"
                onClick={() => {
                  askSelection(false)
                  selection(frame.id)
                }}
              >
                仍看已保存的 V{item.revision}
              </button>
            </>
          }
        >
          <p>
            当前有尚未应用的修改。进入选稿只查看已保存的 V{item.revision}；暂存修改不会进入选稿，也不会写入成片。
          </p>
          <p>可先返回继续改并核对应用，或仍进入选稿查看已保存版本。</p>
        </Popup>
      )}
      {leaving && (
        <Popup
          title="输入尚未暂存"
          close={() => leave(null)}
          footer={
            <>
              <button className="md-secondary" onClick={() => leave(null)}>
                继续编辑
              </button>
              <button className="md-primary" onClick={leaving}>
                仍然离开
              </button>
            </>
          }
        >
          <p>关闭后未应用的输入可能丢失，已保存版本不受影响。</p>
        </Popup>
      )}
    </div>
  )
}

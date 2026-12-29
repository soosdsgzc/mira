import { useEffect, useMemo, useState } from 'react'
import {
  AlertTriangle,
  Check,
  ChevronLeft,
  ChevronRight,
  CircleAlert,
  ImageOff,
  LoaderCircle,
  Maximize2,
  Pencil,
  RefreshCw,
  RotateCcw,
  ScanEye,
  ShieldCheck,
  ZoomIn,
} from 'lucide-react'
import { FORMATS, FORMAT_LABEL, FORMAT_SIZE, slotId, type SlotView } from './api'
import { SHAPE_LABEL, sampleSummary } from './state'
import type { LoftController, SlotStatus } from './useLoft'
import { Sheet, SourceImage } from './bits'

type FilterKey = 'all' | 'issues' | 'pending' | 'approved' | 'changed'
const FILTERS: { key: FilterKey; label: string }[] = [
  { key: 'all', label: '全部' },
  { key: 'issues', label: '有提醒' },
  { key: 'pending', label: '待审' },
  { key: 'approved', label: '已通过' },
  { key: 'changed', label: '待补发' },
]

type Row = { view: SlotView; status: SlotStatus }

function badgeOf(status: SlotStatus) {
  if (status.proofStatus === 'rendering' || status.proofStatus === 'pending')
    return { key: 'rendering', label: '生成成片中', tone: 'wait' }
  if (status.proofStatus === 'failed') return { key: 'failed', label: '生成失败', tone: 'bad' }
  if (status.approved) return { key: 'approved', label: '已通过', tone: 'ok' }
  if (status.staleApproval) return { key: 'stale', label: '已修改 · 需复审', tone: 'warn' }
  if (status.proof && status.proof.issues.length)
    return { key: 'issues', label: '有提醒 · 待确认', tone: 'warn' }
  return { key: 'pending', label: '待审', tone: 'idle' }
}

function ProofCard({
  row,
  c,
  active,
  onOpen,
  onEdit,
}: {
  row: Row
  c: LoftController
  active: boolean
  onOpen: (slot: string) => void
  onEdit: (slot: string) => void
}) {
  const { view, status } = row
  const badge = badgeOf(status)
  const proof = status.proof
  const issues = proof?.issues || []
  return (
    <article
      className={'loft-proof-card' + (active ? ' is-current' : '')}
      data-tone={badge.tone}
      data-slot={view.slot}
      data-format={view.format}
    >
      <button
        type="button"
        className="loft-proof-open"
        onClick={() => onOpen(view.slot)}
        aria-label={'放大查看 ' + view.product.name + ' ' + FORMAT_LABEL[view.format]}
      >
        <div className="loft-proof-media" data-format={view.format}>
          {proof?.url ? (
            <img
              src={proof.url}
              alt={view.product.name + ' ' + FORMAT_LABEL[view.format] + ' 成片'}
              draggable={false}
            />
          ) : status.proofStatus === 'failed' ? (
            <span className="loft-proof-placeholder is-bad">
              <CircleAlert size={20} />
              生成失败
            </span>
          ) : (
            <span className="loft-proof-placeholder">
              <LoaderCircle size={20} className="spin" />
              正在生成成片
            </span>
          )}
          <span className="loft-proof-badge">{badge.label}</span>
          {issues.length > 0 && (
            <span className="loft-proof-flag">
              <AlertTriangle size={12} />
              {issues.length} 项提醒
            </span>
          )}
          <span className="loft-proof-zoom">
            <Maximize2 size={14} />
            定位
          </span>
        </div>
      </button>
      <div className="loft-proof-meta">
        <div className="loft-proof-name">
          <b title={view.product.name}>{view.product.name}</b>
          <span>
            {SHAPE_LABEL[view.product.shape]} · {FORMAT_LABEL[view.format]}
          </span>
        </div>
        <div className="loft-proof-actions">
          <button
            type="button"
            className="loft-mini-btn"
            onClick={() => onEdit(view.slot)}
            disabled={!!c.busy}
            title="只改这张的位置、大小；标签保护区会同时作用于这款商品的两幅画面"
          >
            <Pencil size={13} />
            编辑
          </button>
          {status.approved ? (
            <button
              type="button"
              className="loft-mini-btn"
              disabled={!!c.busy}
              onClick={() => void c.revokeSlot(view.slot)}
              title="撤回这张的通过记录"
            >
              <RotateCcw size={13} />
              撤回
            </button>
          ) : (
            <button
              type="button"
              className="loft-mini-btn is-primary"
              disabled={!!c.busy || status.proofStatus !== 'ready' || !proof}
              onClick={() => void c.approveSlots([view.slot])}
            >
              <Check size={13} />
              通过
            </button>
          )}
        </div>
      </div>
      {issues.length > 0 ? (
        <ul className="loft-proof-issues">
          {issues.slice(0, 2).map((issue) => (
            <li key={issue}>
              <AlertTriangle size={12} />
              <span>{issue}</span>
            </li>
          ))}
          {issues.length > 2 && (
            <li className="loft-more-issue">还有 {issues.length - 2} 项，点开定位查看</li>
          )}
        </ul>
      ) : status.proofStatus === 'failed' ? (
        <p className="loft-proof-fail">{status.proofError || '成片生成失败'}</p>
      ) : null}
    </article>
  )
}

export function ReviewBoard({
  c,
  onEdit,
  onDeliver,
}: {
  c: LoftController
  onEdit: (slot: string) => void
  onDeliver: () => void
}) {
  const [filter, setFilter] = useState<FilterKey>('all')
  const [zoomSlot, setZoomSlot] = useState<string | null>(null)
  const [confirmAll, setConfirmAll] = useState<{
    slots: string[]
    scope: 'all' | 'filtered'
    total: number
    issues: number
  } | null>(null)
  const [zoomIn, setZoomIn] = useState(true)

  const rows = useMemo<Row[]>(
    () => c.views.map((view) => ({ view, status: c.slotStatusOf(view) })),
    [c.views, c.slotStatusOf],
  )

  // 没有首个完整包时 server.changed 会把全部画面列为变化，不能算成“待补发”
  const changedSlots = c.server?.last ? c.server.changed : []
  const removedSlots = c.server?.last ? c.deltaRemoved : []
  const counts: Record<FilterKey, number> = useMemo(
    () => ({
      all: rows.length,
      issues: rows.filter((row) => !!row.status.proof?.issues.length).length,
      pending: rows.filter((row) => !row.status.approved).length,
      approved: rows.filter((row) => row.status.approved).length,
      changed:
        rows.filter(
          (row) => row.status.approved && !!changedSlots.includes(row.view.slot),
        ).length + removedSlots.length,
    }),
    [rows, changedSlots, removedSlots],
  )

  const visible = useMemo(() => {
    if (filter === 'all') return rows
    if (filter === 'issues') return rows.filter((row) => !!row.status.proof?.issues.length)
    if (filter === 'pending') return rows.filter((row) => !row.status.approved)
    if (filter === 'approved') return rows.filter((row) => row.status.approved)
    return rows.filter(
      (row) => row.status.approved && !!changedSlots.includes(row.view.slot),
    )
  }, [rows, filter, changedSlots])

  const byFormat = useMemo(
    () =>
      FORMATS.map((format) => ({
        format,
        rows: visible.filter((row) => row.view.format === format),
      })).filter((group) => group.rows.length > 0),
    [visible],
  )

  // 试拍页：横向展示实际代表试样，纵向方图与竖版两行，方便按同一画幅横向比较。
  const trialMatrix = !c.design.expanded && filter === 'all' && rows.length > 0
  const matrixProducts = useMemo(() => {
    const products: { id: string; name: string }[] = []
    for (const view of c.views) {
      if (!products.some((item) => item.id === view.product.id))
        products.push({ id: view.product.id, name: view.product.name })
    }
    return products
  }, [c.views])

  const rendering = rows.filter(
    (row) => row.status.proofStatus === 'pending' || row.status.proofStatus === 'rendering',
  ).length
  const failed = rows.filter((row) => row.status.proofStatus === 'failed')
  // 批量通过只作用于当前筛选下可见的待审画面，避免顺手通过被筛选隐藏的稿件。
  const readyPending = visible.filter(
    (row) => row.status.proof && row.status.proofStatus === 'ready' && !row.status.approved,
  )
  const clean = readyPending.filter((row) => !(row.status.proof?.issues.length))
  const withIssues = readyPending.length - clean.length
  const zoomed =
    zoomSlot !== null ? rows.find((row) => row.view.slot === zoomSlot) : undefined

  useEffect(() => {
    setZoomIn(true)
  }, [zoomSlot])

  const openSlot = (slot: string) => {
    c.setSelectedSlot(slot)
  }
  const editSlot = (slot: string) => {
    openSlot(slot)
    c.setScope('slot')
    setZoomSlot(null)
    onEdit(slot)
  }
  const approveAndClose = async (slot: string) => {
    const result = await c.approveSlots([slot])
    if (result) setZoomSlot(null)
  }
  const sample = sampleSummary(c.design)
  const sampleShapes = sample.shapes.map((shape) => SHAPE_LABEL[shape]).join('、')
  const uncoveredShapes = sample.uncoveredShapes.map((shape) => SHAPE_LABEL[shape]).join('、')
  const trialTitle =
    c.design.products.length === 0
      ? '还没有商品'
      : sample.count === 0
        ? '尚未选择试样'
        : sample.count === 3 && sample.missingShapes.length === 0
          ? '三类试拍'
          : sample.count + ' 款试拍'

  return (
    <div className="loft-review" data-mode={trialMatrix ? 'trial-matrix' : 'format-groups'}>
      <div className="loft-review-head">
        <div className="loft-review-title">
          <h2>{c.design.expanded ? '整批成片' : trialTitle}</h2>
          <p>
            {c.design.expanded
              ? c.design.products.length + ' 款 × 方图 / 竖版 = ' + c.design.products.length * 2 + ' 张'
              : sample.count === 0
                ? c.design.products.length
                  ? '还没有代表试样；请先在左栏选择 1~3 款商品'
                  : '请先在左栏添加商品，再选择代表试样'
                : '代表试样 ' +
                  sample.count +
                  ' 款 · 已覆盖 ' +
                  sample.shapes.length +
                  '/3 类外形 · 方图与竖版各一行，共 ' +
                  c.views.length +
                  ' 张'}
          </p>
        </div>
        <div className="grow" />
        {rendering > 0 && (
          <span className="loft-render-state" role="status">
            <LoaderCircle size={15} className="spin" />
            正在生成成片 · 还剩 {rendering} 张
          </span>
        )}
        {failed.length > 0 && (
          <button
            type="button"
            className="loft-small-btn is-warn"
            onClick={c.proofRetry}
            title="重新生成失败的成片"
          >
            <RefreshCw size={14} />
            {failed.length} 张生成失败 · 重试
          </button>
        )}
        {readyPending.length > 0 && (
          <div className="loft-batch-actions">
            {clean.length > 0 && (
              <button
                type="button"
                className="loft-small-btn is-primary"
                disabled={!!c.busy}
                title={
                  filter === 'all'
                    ? '只通过无提醒且已生成好的待审画面'
                    : '只通过当前筛选下无提醒且已生成好的待审画面，隐藏画面保持不变'
                }
                onClick={() => void c.approveSlots(clean.map((row) => row.view.slot))}
              >
                <ShieldCheck size={15} />
                {filter === 'all'
                  ? '通过无提醒的 ' + clean.length + ' 张'
                  : '通过当前筛选无提醒的 ' + clean.length + ' 张'}
              </button>
            )}
            {withIssues > 0 && (
              <button
                type="button"
                className="loft-small-btn"
                disabled={!!c.busy}
                title={
                  filter === 'all'
                    ? '只通过这 ' + readyPending.length + ' 张可见待审中的无提醒与含提醒画面'
                    : '只通过当前筛选下可见的 ' + readyPending.length + ' 张待审，隐藏画面保持不变'
                }
                onClick={() =>
                  setConfirmAll({
                    slots: readyPending.map((row) => row.view.slot),
                    scope: filter === 'all' ? 'all' : 'filtered',
                    total: readyPending.length,
                    issues: withIssues,
                  })
                }
              >
                <Check size={15} />
                {filter === 'all'
                  ? '通过全部待审 ' + readyPending.length + ' 张（含 ' + withIssues + ' 张提醒）'
                  : '通过当前筛选 ' + readyPending.length + ' 张（含 ' + withIssues + ' 张提醒）'}
              </button>
            )}
          </div>
        )}
      </div>

      <div className="loft-filter-row">
        <nav className="loft-filter-tabs" aria-label="成片筛选">
          {FILTERS.map((item) => (
            <button
              type="button"
              key={item.key}
              aria-pressed={filter === item.key}
              onClick={() => setFilter(item.key)}
            >
              {item.label}
              <span>{counts[item.key]}</span>
            </button>
          ))}
        </nav>
        <span className="grow" />
        <span className="loft-review-hint">
          {c.design.expanded
            ? '按画幅分组查看；点开画面放大提醒位置，默认「只改这张」不会影响其他成片。'
            : sample.count === 0
              ? c.design.products.length
                ? '请先在左栏选择 1~3 款代表试样，再进行试拍、审批与交付。'
                : '请先在左栏添加商品，再进行试拍、审批与交付。'
              : '方图与竖版各一行、横向对比 ' +
                sample.count +
                ' 款；试拍阶段可先通过，' +
                (sample.remaining
                  ? '确认试样后展开其余 ' + sample.remaining + ' 款'
                  : '确认试样后进入整批审批与交付') +
                (sample.uncoveredShapes.length
                  ? '；未入样的' + uncoveredShapes + '按默认摆法生成。'
                  : '。')}
        </span>
      </div>

      {!c.design.expanded && (
        <div className="loft-trial-banner">
          <div>
            <b>
              {sample.count
                ? '当前是 ' + c.views.length + ' 张试拍'
                : c.design.products.length
                  ? '还没有代表试样'
                  : '还没有商品'}
            </b>
            <span>
              {sample.count === 0
                ? c.design.products.length
                  ? '请先在左栏选择 1~3 款代表试样；当前 ' +
                    c.design.products.length +
                    ' 款商品尚未进入试拍。'
                  : '请先在左栏添加商品并选择代表试样。'
                : sample.remaining === 0
                  ? '已选代表试样 ' +
                    sample.count +
                    ' 款：' +
                    sampleShapes +
                    '（' +
                    c.views.length +
                    ' 张），已包含全部 ' +
                    c.design.products.length +
                    ' 款商品；确认试样后进入整批审批与交付，共 ' +
                    c.design.products.length * 2 +
                    ' 张成片' +
                    (sample.uncoveredShapes.length
                      ? '；未入样的' + uncoveredShapes + '按默认摆法生成。'
                      : '。')
                  : '已选代表试样 ' +
                    sample.count +
                    ' 款：' +
                    sampleShapes +
                    '（' +
                    c.views.length +
                    ' 张）。确认' +
                    sampleShapes +
                    '的位置与留白后，展开其余 ' +
                    sample.remaining +
                    ' 款商品，共 ' +
                    c.design.products.length * 2 +
                    ' 张成片' +
                    (sample.uncoveredShapes.length
                      ? '；未入样的' + uncoveredShapes + '按默认摆法生成。'
                      : '。')}
            </span>
          </div>
          <button
            type="button"
            className="loft-small-btn"
            disabled={!!c.busy || !sample.count || !c.views.length}
            onClick={c.confirmSample}
          >
            已看过试拍，确认试样 · 展开全部
          </button>
        </div>
      )}

      {!rows.length ? (
        <div className="loft-empty">
          <ImageOff size={26} />
          <h3>还没有可试拍的画面</h3>
          <p>
            {c.design.products.length
              ? '请先在左栏加入商品并选择代表试样。'
              : '请先在左栏添加商品。'}
          </p>
        </div>
      ) : !visible.length && !(filter === 'changed' && removedSlots.length > 0) ? (
        <div className="loft-empty">
          <Check size={26} />
          <h3>这个筛选下没有画面</h3>
          <p>切换到「全部」查看其他成片。</p>
          <button type="button" className="loft-small-btn" onClick={() => setFilter('all')}>
            查看全部
          </button>
        </div>
      ) : (
        <>
          {filter === 'changed' && removedSlots.length > 0 && (
            <div className="loft-removed-note" role="status">
              <div>
                <b>已删除画面 {removedSlots.length} 项，已计入待补发</b>
                <span>
                  这些画面已不在当前摄影棚里，不会补图；保存补发包时会写入清单并标注为移除，其余成片沿用上一包，旧包保持不变。
                </span>
                <ul>
                  {removedSlots.slice(0, 6).map((slot) => (
                    <li key={slot}>{c.server?.last?.names?.[slot] || slot}</li>
                  ))}
                  {removedSlots.length > 6 && <li>还有 {removedSlots.length - 6} 项移除，详见补发包清单</li>}
                </ul>
              </div>
              <button
                type="button"
                className="loft-small-btn"
                disabled={!!c.busy}
                onClick={onDeliver}
              >
                去交付面板
              </button>
            </div>
          )}
          {visible.length === 0 ? null : trialMatrix ? (
        <div className="loft-matrix-scroll">
          <div
            className="loft-matrix"
            data-testid="trial-matrix"
            style={{ ['--loft-cols' as string]: matrixProducts.length }}
          >
            {FORMATS.map((format) => (
              <div className="loft-matrix-row" data-format={format} key={format}>
                <div className="loft-matrix-label">
                  <b>{format === 'sq' ? '方图' : '竖版'}</b>
                  <small>{format === 'sq' ? '1:1' : '3:4'}</small>
                  <small>{matrixProducts.length} 款</small>
                </div>
                {matrixProducts.map((product) => {
                  const row = rows.find((item) => item.view.slot === slotId(product.id, format))
                  if (!row) return <span key={product.id} className="loft-matrix-gap" />
                  return (
                    <ProofCard
                      key={row.view.slot}
                      row={row}
                      c={c}
                      active={c.currentSlot === row.view.slot}
                      onOpen={setZoomSlot}
                      onEdit={editSlot}
                    />
                  )
                })}
              </div>
            ))}
          </div>
        </div>
      ) : (
        <div className="loft-format-groups">
          {byFormat.map((group) => (
            <section
              className="loft-format-section"
              data-testid={'format-row-' + group.format}
              key={group.format}
            >
              <header className="loft-format-label">
                <h3>{FORMAT_LABEL[group.format]}</h3>
                <span>
                  {group.rows.length} 张 · {group.format === 'sq' ? '1080×1080' : '1080×1440'}
                </span>
              </header>
              <div className="loft-proof-grid">
                {group.rows.map((row) => (
                  <ProofCard
                    key={row.view.slot}
                    row={row}
                    c={c}
                    active={c.currentSlot === row.view.slot}
                    onOpen={setZoomSlot}
                    onEdit={editSlot}
                  />
                ))}
              </div>
            </section>
          ))}
        </div>
      )}
        </>
      )}

      {zoomed && (
        <Sheet
          title={zoomed.view.product.name + ' · ' + FORMAT_LABEL[zoomed.view.format]}
          subtitle={
            SHAPE_LABEL[zoomed.view.product.shape] +
            ' · ' +
            FORMAT_SIZE[zoomed.view.format].width +
            '×' +
            FORMAT_SIZE[zoomed.view.format].height +
            ' · ' +
            (zoomed.status.approved ? '已通过审批' : badgeOf(zoomed.status).label)
          }
          close={() => setZoomSlot(null)}
          wide
          footer={
            <>
              <div className="loft-sheet-nav">
                <button
                  type="button"
                  className="loft-small-btn"
                  aria-label="上一张成片"
                  onClick={() => {
                    const index = rows.findIndex((row) => row.view.slot === zoomed.view.slot)
                    const next = rows[(index - 1 + rows.length) % rows.length]
                    if (next) openSlot(next.view.slot)
                    setZoomSlot(next?.view.slot || null)
                  }}
                >
                  <ChevronLeft size={15} />
                  上一张
                </button>
                <button
                  type="button"
                  className="loft-small-btn"
                  aria-label="下一张成片"
                  onClick={() => {
                    const index = rows.findIndex((row) => row.view.slot === zoomed.view.slot)
                    const next = rows[(index + 1) % rows.length]
                    if (next) openSlot(next.view.slot)
                    setZoomSlot(next?.view.slot || null)
                  }}
                >
                  下一张
                  <ChevronRight size={15} />
                </button>
              </div>
              <span className="grow" />
              <button type="button" className="loft-secondary-btn" onClick={() => setZoomSlot(null)}>
                关闭
              </button>
              {zoomed.status.approved ? (
                <button
                  type="button"
                  className="loft-secondary-btn"
                  disabled={!!c.busy}
                  onClick={() => void c.revokeSlot(zoomed.view.slot)}
                >
                  <RotateCcw size={15} />
                  撤回审批
                </button>
              ) : (
                <button
                  type="button"
                  className="loft-secondary-btn"
                  disabled={!!c.busy || zoomed.status.proofStatus !== 'ready' || !zoomed.status.proof}
                  onClick={() => void approveAndClose(zoomed.view.slot)}
                >
                  <ShieldCheck size={15} />
                  通过这张
                </button>
              )}
              <button
                type="button"
                className="loft-primary-btn"
                disabled={!!c.busy}
                onClick={() => editSlot(zoomed.view.slot)}
              >
                <Pencil size={15} />
                只改这张
              </button>
            </>
          }
        >
          <div className="loft-slot-layout">
            <div className="loft-slot-visual">
              {zoomed.status.proof?.url ? (
                <>
                  <div
                    className={'loft-zoom-frame' + (zoomIn ? ' is-zoom' : '')}
                    data-format={zoomed.view.format}
                  >
                    <img
                      src={zoomed.status.proof.url}
                      alt={zoomed.view.product.name + ' 成片'}
                      draggable={false}
                      style={
                        zoomIn && zoomed.status.proof.box
                          ? {
                              transformOrigin:
                                ((zoomed.status.proof.box.x + zoomed.status.proof.box.w / 2) * 100).toFixed(1) +
                                '% ' +
                                ((zoomed.status.proof.box.y + zoomed.status.proof.box.h / 2) * 100).toFixed(1) +
                                '%',
                            }
                          : undefined
                      }
                    />
                  </div>
                  <div className="loft-zoom-tools">
                    {zoomed.status.proof.issues.length > 0 && (
                      <button
                        type="button"
                        className={'loft-mini-btn' + (zoomIn ? ' is-on' : '')}
                        aria-pressed={zoomIn}
                        onClick={() => setZoomIn((value) => !value)}
                      >
                        <ZoomIn size={13} />
                        {zoomIn ? '看整张' : '放大重叠处'}
                      </button>
                    )}
                    <span className="loft-quiet-line">
                      <ScanEye size={14} />
                      成片不带辅助线，辅助线只在编辑画布显示
                    </span>
                  </div>
                </>
              ) : (
                <div className="loft-slot-empty">
                  {zoomed.status.proofStatus === 'failed' ? (
                    <>
                      <CircleAlert size={22} />
                      <p>{zoomed.status.proofError || '成片生成失败'}</p>
                      <button type="button" className="loft-small-btn" onClick={c.proofRetry}>
                        重试生成
                      </button>
                    </>
                  ) : (
                    <>
                      <LoaderCircle size={22} className="spin" />
                      <p>正在生成成片…</p>
                    </>
                  )}
                </div>
              )}
            </div>
            <aside className="loft-slot-side">
              <div className="loft-slot-card">
                <h4>提醒与定位</h4>
                {zoomed.status.proof?.issues.length ? (
                  <ul className="loft-issue-list">
                    {zoomed.status.proof.issues.map((issue) => (
                      <li key={issue}>
                        <AlertTriangle size={14} />
                        <span>{issue}</span>
                      </li>
                    ))}
                  </ul>
                ) : (
                  <p className="loft-quiet-line">
                    <Check size={15} />
                    {zoomed.status.proof ? '没有发现悬空、越界、遮标或挤占留白' : '成片生成后自动检查'}
                  </p>
                )}
                {zoomed.status.proof && (
                  <dl className="loft-slot-facts">
                    <div>
                      <dt>商品落点</dt>
                      <dd>
                        横向 {Math.round((zoomed.status.proof.box.x + zoomed.status.proof.box.w / 2) * 100)}% · 下沿{' '}
                        {Math.round((zoomed.status.proof.box.y + zoomed.status.proof.box.h) * 100)}%
                      </dd>
                    </div>
                    <div>
                      <dt>保护区</dt>
                      <dd>
                        {zoomed.view.product.protect
                          ? '已圈选 · 属于这款商品，方图与竖版都会重新核对'
                          : '未圈选（可选）'}
                      </dd>
                    </div>
                    <div>
                      <dt>审批记录</dt>
                      <dd>
                        {zoomed.status.approved
                          ? '已通过'
                          : zoomed.status.staleApproval
                            ? '画面已改动，需要复审'
                            : '尚未通过'}
                      </dd>
                    </div>
                  </dl>
                )}
              </div>
              <div className="loft-slot-card">
                <h4>原图对照（只读）</h4>
                <div className="loft-original-box">
                  <SourceImage hash={zoomed.view.product.original} alt={zoomed.view.product.name + ' 原图'} />
                </div>
                <p className="loft-quiet-line">原件保持只读；成片与换品都使用本机素材副本，不改动原记录。</p>
              </div>
              {zoomed.status.proof && zoomed.status.proof.issues.length > 0 && (
                <p className="loft-tip">
                  点「只改这张」会把修改范围切回只改当前画幅，把这张里的商品挪开一点，其余画面保持原位置；
                  标签保护区属于这款商品的两幅画面，修改后它的方图与竖版都会重新核对，不是只改这一张保护区。
                </p>
              )}
            </aside>
          </div>
        </Sheet>
      )}

      {confirmAll && (
        <Sheet
          title="确认通过含提醒的画面"
          subtitle={
            confirmAll.scope === 'filtered'
              ? '本次仅通过当前筛选可见待审 ' +
                confirmAll.total +
                ' 张（含 ' +
                confirmAll.issues +
                ' 张提醒），只作用于当前筛选下的这 ' +
                confirmAll.total +
                ' 张，其他隐藏画面保持不变；通过前请先逐张定位核对'
              : '本次仅通过全部待审 ' +
                confirmAll.total +
                ' 张（含 ' +
                confirmAll.issues +
                ' 张提醒），只作用于这 ' +
                confirmAll.total +
                ' 张，其他画面保持不变；通过前请先逐张定位核对'
          }
          close={() => setConfirmAll(null)}
          footer={
            <>
              <button type="button" className="loft-secondary-btn" onClick={() => setConfirmAll(null)}>
                返回继续核对
              </button>
              <button
                type="button"
                className="loft-primary-btn"
                disabled={!!c.busy}
                onClick={() => {
                  const slots = confirmAll.slots
                  setConfirmAll(null)
                  void c.approveSlots(slots)
                }}
              >
                <ShieldCheck size={15} />
                我已逐张核对，仅通过这 {confirmAll.total} 张
              </button>
            </>
          }
        >
          <div className="loft-confirm-list">
            {rows
              .filter(
                (row) =>
                  confirmAll.slots.includes(row.view.slot) &&
                  !!row.status.proof?.issues.length,
              )
              .map((row) => (
                <div key={row.view.slot} className="loft-confirm-row">
                  <b>
                    {row.view.product.name} · {FORMAT_LABEL[row.view.format]}
                  </b>
                  <span>{row.status.proof?.issues.join('；')}</span>
                </div>
              ))}
          </div>
          <p className="loft-tip">
            通过记录对应这张成片；成片不带辅助线，辅助线只在编辑画布显示。之后改动商品、位置、大小、阴影、保护区、场景或换图，都需要重新复审；仅查看或重下旧包不会改变通过记录。
          </p>
        </Sheet>
      )}
    </div>
  )
}

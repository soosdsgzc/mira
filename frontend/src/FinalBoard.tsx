import { useEffect, useRef, useState } from 'react'
import {
  ArrowUpRight,
  ArrowLeft,
  ArrowRight,
  Check,
  ChevronLeft,
  ChevronRight,
  CircleAlert,
  Crown,
  GripVertical,
  ImageOff,
  Images,
  Maximize2,
  Minus,
  Plus,
  Redo2,
  RotateCw,
  Undo2,
  X,
} from 'lucide-react'
import { DeskDialog } from './DeskUI'
import { Art, Pages } from './CatalogMedia'
import { price, sourceNames, stamp, type Shot } from './catalog'
import { fromChoice, gallerySize, problems, roleName, shotKey, statusText } from './finals'
import type { FinalEditor } from './finalState'
import { priceNeedsReview } from './priceCheck'

type EditorProps = { edit: FinalEditor }
function Zoom({ shot, close }: { shot: Shot; close: () => void }) {
  const [original, toggle] = useState(false)
  return (
    <DeskDialog title="定稿大图" close={close} className="mc-dialog mf-zoom">
      <header className="md-header">
        <h2>{shot.sku}</h2>
        <small>
          {shot.width} × {shot.height}
        </small>
        <div className="grow" />
        <button className="md-soft" onClick={() => toggle(!original)}>
          {original ? '适应窗口' : '实际尺寸'}
        </button>
        <button aria-label="关闭大图" className="md-icon" onClick={close}>
          <X size={17} />
        </button>
      </header>
      <div className="mf-original" data-actual={original}>
        <Art key={shotKey(shot)} full shot={shot} alt={shot.name} />
      </div>
    </DeskDialog>
  )
}

export function StateLabel({ state }: { state: keyof typeof statusText }) {
  return (
    <span className="mf-state" data-state={state}>
      {statusText[state]}
    </span>
  )
}

function Sequence({ edit: e }: EditorProps) {
  const [drag, track] = useState<number>()
  const [over, target] = useState<number>()
  const list = useRef<HTMLOListElement>(null)
  const { rows, index, move } = e
  const busy = !!e.busy
  useEffect(() => {
    if (index >= 0)
      list.current?.children[index]?.scrollIntoView?.({ block: 'nearest', inline: 'nearest' })
  }, [index, rows])
  function shift(i: number, to: number) {
    if (to < 0 || to >= rows.length || busy) return
    const follow = list.current?.contains(document.activeElement)
    move(i, to)
    if (follow)
      requestAnimationFrame(() => list.current?.children[to]?.querySelector('button')?.focus())
  }
  return (
    <section className="mf-sequence" aria-label="定稿顺序">
      <div className="mf-row mf-seq-title">
        <h3>
          定稿顺序 <span>{rows.length}</span>
        </h3>
        <small>首张为主图，拖动可排序</small>
        <div className="grow" />
        <button
          aria-label="撤销"
          title="撤销 ⌘ Z"
          disabled={busy || !e.undo}
          onClick={() => e.step()}
        >
          <Undo2 size={16} />
        </button>
        <button
          aria-label="重做"
          title="重做 ⇧ ⌘ Z"
          disabled={busy || !e.redo}
          onClick={() => e.step(true)}
        >
          <Redo2 size={16} />
        </button>
      </div>
      <ol
        ref={list}
        className="mf-strip"
        aria-label="主图与副图"
        data-dragging={drag !== undefined}
      >
        {rows.map((line, i) => {
          const label = roleName(i)
          return (
            <li
              key={shotKey(line.shot)}
              data-at={index === i}
              data-over={over === i}
              data-lift={drag === i}
              data-alert={!!line.issue}
              data-cover={!i}
              onDragOver={(ev) => {
                if (drag === undefined) return
                ev.preventDefault()
                ev.dataTransfer.dropEffect = 'move'
                target(i)
              }}
              onDrop={(ev) => {
                if (drag === undefined) return
                ev.preventDefault()
                shift(drag, i)
                track(undefined)
                target(undefined)
              }}
            >
              <button
                draggable={!busy}
                disabled={busy}
                aria-label={
                  label + ' · ' + line.shot.batch + (line.issue ? ' · ' + problems[line.issue] : '')
                }
                aria-pressed={index === i}
                title={line.issue ? problems[line.issue] : '拖动排序，或按住 Option 并按方向键移动'}
                onDragStart={(ev) => {
                  if (busy) {
                    ev.preventDefault()
                    return
                  }
                  ev.dataTransfer.setData('text/plain', String(i + 1))
                  ev.dataTransfer.effectAllowed = 'move'
                  track(i)
                }}
                onDragEnd={() => {
                  track(undefined)
                  target(undefined)
                }}
                onKeyDown={(ev) => {
                  if (!['ArrowLeft', 'ArrowRight'].includes(ev.key)) return
                  ev.preventDefault()
                  const to = i + (ev.key === 'ArrowLeft' ? -1 : 1)
                  if (!rows[to]) return
                  if (ev.altKey) shift(i, to)
                  else {
                    e.focus(rows[to])
                    list.current?.children[to]?.querySelector('button')?.focus()
                  }
                }}
                onClick={() => e.focus(line)}
              >
                <span className="mf-strip-image">
                  {line.issue ? <CircleAlert size={20} /> : <Art shot={line.shot} />}
                  <GripVertical size={15} />
                </span>
                <span>
                  {!i && <Crown size={12} />}
                  {label}
                </span>
              </button>
            </li>
          )
        })}
        {!rows.length && (
          <li className="mf-slot">
            <Crown size={18} />
            主图
          </li>
        )}
        {!rows.length && (
          <li className="mf-empty-note">先选一张通过稿作为主图，再按展示顺序加入副图。</li>
        )}
      </ol>
    </section>
  )
}

function Toolbar({ edit: e }: EditorProps) {
  const { index: i, rows, focused } = e
  const lineCount = rows.length
  const current = focused?.current
  const busy = !!e.busy
  const canAdd = !!current?.available && !busy && lineCount < (e.data?.limit || 0)
  return (
    <div className="mf-row mf-tools">
      {i < 0 && current && (
        <button className="md-soft" disabled={!canAdd} onClick={() => e.place(current, true)}>
          <Crown size={16} />
          设为主图
        </button>
      )}
      {i < 0 && !!lineCount && current && (
        <button className="md-secondary" disabled={!canAdd} onClick={() => e.place(current)}>
          <Plus size={16} />
          加入副图
        </button>
      )}
      {i < 0 && e.data && lineCount >= e.data.limit && <small>已达 {lineCount} 张上限</small>}
      {i >= 0 && (
        <>
          {focused?.issue === 'changed' && current?.available ? (
            <button className="md-soft" disabled={busy} onClick={() => e.place(current)}>
              <RotateCw size={15} />
              采用当前稿
            </button>
          ) : i > 0 ? (
            <button
              className="md-soft"
              disabled={busy || !!focused?.issue}
              onClick={() => e.move(i, 0)}
            >
              <Crown size={16} />
              设为主图
            </button>
          ) : null}
          <div className="mf-pair">
            <button
              disabled={busy || i === 0}
              onClick={() => e.move(i, i - 1)}
              aria-label="前移"
              title="前移"
            >
              <ArrowLeft size={15} />
              <span>前移</span>
            </button>
            <button
              disabled={busy || i === rows.length - 1}
              onClick={() => e.move(i, i + 1)}
              aria-label="后移"
              title="后移"
            >
              <span>后移</span>
              <ArrowRight size={15} />
            </button>
          </div>
          <button className="mf-remove" disabled={busy} onClick={() => e.remove(i)}>
            <Minus size={14} />
            移出
          </button>
        </>
      )}
    </div>
  )
}

export function Board({
  edit: e,
  source,
  priceBook,
}: EditorProps & { source: (s: Shot) => void; priceBook: () => void }) {
  const { item, focused: f, index, rows } = e
  const [zoom, enlarge] = useState(false)
  if (!item) return null
  const c = f?.current
  const s = c?.shot || f?.shot
  const priceChanged = !!item.count && item.saved_target !== item.target
  const warning = priceNeedsReview(c?.check)
  const role = index >= 0 ? roleName(index) : '候选稿'
  const prev = rows[index - 1],
    next = rows[index + 1]
  return (
    <main className="mf-editor" aria-label="商品定稿编辑区">
      <div className="mf-head">
        <div className="mf-row">
          <h2 title={item.name}>{item.name}</h2>
          <StateLabel state={item.state} />
        </div>
        <div className="mf-row">
          <span className="mf-sku" title={item.sku}>
            {item.sku}
          </span>
          <span className="mf-dot" />
          <button onClick={priceBook} className="mc-link" disabled={!!e.busy} title="去商品核价">
            {item.target ? '目标价 ' + item.target : '未设目标价'}
          </button>
        </div>
      </div>
      {item.state === 'review' && (
        <div className="mf-review" role="status">
          <CircleAlert size={16} />
          <div>
            {priceChanged && (
              <span>
                {item.saved_target
                  ? '目标价从 ' + item.saved_target + ' 变为 ' + (item.target || '未设置')
                  : '已新增目标价 ' + item.target}
                。请核对图片价格。
              </span>
            )}
            {!!item.issues && (
              <span>
                {e.invalid ? e.invalid + ' 张待处理。请核对更新或移出失效稿。' : '已处理失效稿。'}
              </span>
            )}
            {!item.approved
              ? ' 暂无通过稿，可去原选稿重新确认或解除定稿。'
              : !rows.length
                ? ' 请选择新主图或解除定稿。'
                : !e.invalid && ' 保存后方可交付。'}
          </div>
          {!!e.invalid && (
            <button disabled={!!e.busy} onClick={() => e.focus(rows.find((l) => l.issue)!)}>
              定位
            </button>
          )}
        </div>
      )}
      <div className="mf-proof" data-primary={index === 0}>
        <div className="mf-floating">
          <span>
            {index === 0 ? <Crown size={14} /> : <Images size={14} />}
            {role}
          </span>
          {s && c?.available && (
            <button aria-label="放大查看" title="放大查看" onClick={() => enlarge(true)}>
              <Maximize2 size={16} />
            </button>
          )}
        </div>
        {s && c?.available ? (
          <Art
            key={shotKey(s) + s.ref.revision}
            full
            shot={s}
            alt={item.name + ' · ' + role}
            className="mf-hero"
          />
        ) : (
          <div className="mc-quiet">
            <ImageOff size={29} />
            <b>{f?.issue ? problems[f.issue] : '暂无可用通过稿'}</b>
            <small>{f?.issue ? '原定稿不会自动替换' : '通过选稿后可在这里定稿'}</small>
            {s && f?.issue === 'withdrawn' && (
              <button className="md-secondary" disabled={!!e.busy} onClick={() => source(s)}>
                回原选稿
                <ArrowUpRight size={14} />
              </button>
            )}
          </div>
        )}
        {index >= 0 && rows.length > 1 && (
          <>
            <button
              className="mf-travel"
              aria-label="上一张定稿"
              disabled={!prev || !!e.busy}
              onClick={() => e.focus(prev)}
            >
              <ChevronLeft size={19} />
            </button>
            <button
              className="mf-travel mf-next"
              aria-label="下一张定稿"
              disabled={!next || !!e.busy}
              onClick={() => e.focus(next)}
            >
              <ChevronRight size={19} />
            </button>
          </>
        )}
      </div>
      {s && (
        <div className="mf-row mf-detail">
          <div className="mf-origin">
            <button
              title={s.batch + ' · 查看来源选稿'}
              disabled={!!e.busy}
              onClick={() => source(s)}
            >
              {s.batch || sourceNames[s.source]}
              <ArrowUpRight size={12} />
            </button>
            <small title={stamp(s.updated, true)}>
              {[s.width + ' × ' + s.height, s.language, s.color].filter(Boolean).join(' · ')}
            </small>
          </div>
          <div className="mf-row mf-money" data-risk={!!warning}>
            {warning && <CircleAlert size={14} aria-label={c?.check.reason || '价格不同'} />}
            <span title={warning ? c?.check.reason || '请核对价格' : s.price}>
              {price(s.price) || '未标价'}
            </span>
          </div>
          <Toolbar edit={e} />
        </div>
      )}
      {f?.issue === 'changed' && (
        <p className="mf-version">
          正在预览新版，采用当前稿后再保存。
          {f.shot.price !== s?.price ? '原稿价格 ' + (price(f.shot.price) || '未标价') : ''}
        </p>
      )}
      <Sequence edit={e} />
      {zoom && s && <Zoom shot={s} close={() => enlarge(false)} />}
    </main>
  )
}

export function Gallery({ edit: e }: EditorProps) {
  const d = e.data
  const gallery = useRef<HTMLDivElement>(null)
  useEffect(() => {
    gallery.current?.scrollTo?.({ top: 0 })
  }, [d?.item.id, d?.offset])
  if (!d) return null
  const busy = !!e.busy
  return (
    <aside className="mf-gallery" aria-label="可选通过稿">
      <div className="mf-row mf-gallery-head">
        <h3>
          通过稿 <span>{d.item.approved}</span>
        </h3>
        <small>最近通过优先</small>
      </div>
      {!d.choices.length ? (
        <div className="mc-quiet">
          <Images size={24} />
          <span>暂无通过稿</span>
        </div>
      ) : (
        <div ref={gallery} className="mf-grid">
          {d.choices.map((c, i) => {
            const s = c.shot
            const key = shotKey(s)
            const pos = e.rows.findIndex((l) => shotKey(l.shot) === key)
            const used = pos >= 0
            const selected = !!e.focused && shotKey(e.focused.shot) === key
            const needs = priceNeedsReview(c.check)
            const label = [s.batch, stamp(s.updated), s.language, s.color]
              .filter(Boolean)
              .join(' · ')
            const number = i + 1 + d.offset
            return (
              <article key={key} data-selected={selected} data-used={used}>
                <button
                  className="mf-choice"
                  aria-label={'预览通过稿 ' + number + ' ' + label}
                  title={label}
                  aria-pressed={selected}
                  disabled={busy}
                  onClick={() => e.focus(fromChoice(c))}
                >
                  <span className="mf-thumb">
                    {c.available ? <Art shot={s} /> : <ImageOff size={22} />}
                    {used && (
                      <span className="mf-used">
                        {pos === 0 ? <Crown size={11} /> : <Check size={11} />}
                        {roleName(pos)}
                      </span>
                    )}
                  </span>
                  <span className="mf-batch">{s.batch || sourceNames[s.source]}</span>
                  <small data-risk={needs} title={c.check.reason || label}>
                    {needs && <CircleAlert size={12} />}
                    {c.available
                      ? [
                          price(s.price),
                          needs
                            ? c.check.state === 'manual'
                              ? '人工核价'
                              : '价格不同'
                            : s.language || s.color || s.shot,
                        ]
                          .filter(Boolean)
                          .join(' · ')
                      : '文件不可用'}
                  </small>
                </button>
                {!used && c.available && (
                  <button
                    className="mf-add"
                    title={e.rows.length ? '加入副图' : '设为主图'}
                    aria-label={'将通过稿 ' + number + (e.rows.length ? ' 加入副图' : ' 设为主图')}
                    disabled={busy || e.rows.length >= d.limit}
                    onClick={() => e.place(c)}
                  >
                    <Plus size={16} />
                  </button>
                )}
              </article>
            )
          })}
        </div>
      )}
      <Pages
        total={d.item.approved}
        offset={d.offset}
        size={gallerySize}
        label="通过稿"
        go={(n) => {
          if (!busy) void e.gallery(n)
        }}
      />
    </aside>
  )
}

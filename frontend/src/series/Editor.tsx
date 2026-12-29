import { useEffect, useRef, useState } from 'react'
import {
  ArrowRight,
  Check,
  ChevronLeft,
  ChevronRight,
  Columns2 as Compare,
  Focus as Target,
  Image,
  MessageSquarePlus,
  PencilLine,
  RotateCcw,
  ScanText,
} from 'lucide-react'
import { useCatalogRead as useRead } from '../catalogState'
import { useBlobImage } from '../TemplateMedia'
import { source } from '../launch/model'
import { series, type Box, type Edit, type Frame, type Line, type Note, type Project } from './api'
import { dims, ErrorLine, FlagList, Icon, Loading, Modal, Picture, short, type Space } from './shared'
import { canLink, notesFor, same } from './model'
import { Board, centerBox, Zoom } from './Surface'
import { Correction } from './Correction'

type Queue = { line: Line; frame: Frame }
type Args = {
  space: Space
  project: Project
  accept: (p: Project) => void
  sequence: Queue[]
  view: (q: Queue) => void
  close: () => void
  line: Line
  f: Frame
}
type Mode = 'read' | 'note' | 'edit'
export function Editor({ space, project, accept, sequence, view, line, f, close }: Args) {
  const { ui } = space
  const id = project.id,
    unit = line.unit,
    version = line.version
  const loc = { unit, version, key: f.key, format: f.format }
  const [mode, set] = useState<Mode>('read')
  const [zoom, z] = useState(1)
  const [box, mark] = useState<Box>()
  const [notice, write] = useState('')
  const [picked, choose] = useState<Note>()
  const [compare, prior] = useState(0)
  const [original, show] = useState(false)
  const [slide, move] = useState(50)
  const [changed, dirty] = useState(false)
  const [pending, defer] = useState<{ run: () => void }>()
  const [restore, ask] = useState(false)
  const panel = useRef<HTMLDivElement>(null)
  const take = useRead(id + unit + version, () => series.take(id, unit, version))
  const older = useRead(compare ? id + unit + compare : '', () => series.take(id, unit, compare))
  const previous = older.data?.frames.find((v) => same(f, v))
  const active = useBlobImage(f.width ? series.image(id, unit, version, f) : undefined)
  const past = useBlobImage(previous?.width ? series.image(id, unit, compare, previous) : undefined)
  const asset = take.data?.assets[f.key]
  const raw = useBlobImage(original && asset ? source(asset.source) : undefined)
  const writing = changed || !!notice.trim()
  const frozen = project.status === 'running' || line.stale
  const busy = ui.busy || frozen
  const notes = notesFor(f, line)
  const unresolved = notes.filter((n) => !n.resolved)
  const index = sequence.findIndex((q) => q.line.unit === unit && same(q.frame, f))
  const later = sequence.slice(index + 1).concat(sequence.slice(0, index))
  const next =
    later.find(
      (q) =>
        q.frame.flags.some((v) => v.level === 'error') ||
        notesFor(q.frame, q.line).some((n) => !n.resolved),
    ) || later.find((q) => q.frame.flags.length)
  const image = original ? raw : active
  useEffect(() => {
    space.cache(writing)
    return () => space.cache(false)
  }, [writing])
  useEffect(() => {
    if (panel.current) panel.current.scrollTop = 0
  }, [mode, version])
  const guard = (run: () => void) => {
    if (ui.busy) return
    if (writing) {
      defer({ run })
      return
    }
    run()
  }
  function setup(m: Mode) {
    set(m)
    mark(undefined)
    write('')
    dirty(false)
    show(false)
    choose(undefined)
    prior(0)
    move(50)
    z(1)
    ui.fail('')
  }
  const locate = (b?: Box | null) => {
    if (!b) return
    show(false)
    prior(0)
    mark(b)
    choose(undefined)
    z(Math.min(3, Math.max(1.25, 0.66 / Math.max(b.w, b.h))))
  }
  const saveNote = () =>
    void ui.act(async () => {
      if (!notice.trim() || !box) return
      accept(await series.add(project, loc, box, notice.trim()))
      setup('read')
      mark(box)
    })
  const revise = (edit: Edit) =>
    void ui.act(async () => {
      const record = picked && canLink(picked, line, f) ? picked.id : undefined
      const next = await series.change(project, line, f.key, {
        ...edit,
        note: record,
        note_format: record ? f.format : undefined,
      })
      accept(next)
      setup('read')
      prior(version)
      // A split down the middle can otherwise show the old price under a new version label.
      if (edit.price !== undefined || edit.heading !== undefined || edit.subtitle !== undefined) move(0)
      ask(false)
    })
  const selectNote = (n: Note) => {
    locate(n.box)
    choose(n)
    if (n.version !== version) {
      prior(n.version)
      move(100)
    }
  }
  const compareVersion = (v: number) => {
    prior(v)
    show(false)
    move(50)
    z(1)
    mark(undefined)
    choose(undefined)
  }
  const originalOn = () => {
    compareVersion(0)
    show(!original)
  }
  const edit = () => {
    const saved = picked
    setup('edit')
    if (saved && canLink(saved, line, f)) choose(saved)
  }
  const current = picked && notes.find((v) => v.id === picked.id)
  const review = mode === 'read'
  const note = mode === 'note'
  const fileError = image?.error || past?.error
  const stop = () => guard(close)
  const setMode = (m: Mode) => guard(() => setup(m))
  const label = '成片复审 · ' + line.sku + ' / ' + f.label
  return (
    <Modal title={label} full wide close={stop} blocked={ui.busy}>
      <div className="sr-editor">
        <section className="sr-viewer">
          <div className="sr-split">
            <div className="sr-inline">
              <Icon
                label="上一张成片"
                click={() => guard(() => view(sequence[index - 1]))}
                disabled={index < 1}
              >
                <ChevronLeft size={16} />
              </Icon>
              <strong>{index < 0 ? line.sku : index + 1 + ' / ' + sequence.length}</strong>
              <Icon
                label="下一张成片"
                click={() => guard(() => view(sequence[index + 1]))}
                disabled={index < 0 || index >= sequence.length - 1}
              >
                <ChevronRight size={16} />
              </Icon>
            </div>
            <div className="sr-inline">
              {asset && review && (
                <Icon label="对照商品原图" pressed={original} click={originalOn}>
                  <Image size={16} />
                </Icon>
              )}
              {version > 1 && review && (
                <select
                  value={compare}
                  aria-label="版本对照"
                  onChange={(e) => compareVersion(+e.target.value)}
                >
                  <option value={0}>只看第 {version} 版</option>
                  {Array.from({ length: version - 1 }, (_, i) => version - i - 1).map((v) => (
                    <option key={v} value={v}>
                      对照第 {v} 版
                    </option>
                  ))}
                </select>
              )}
              <small>{original ? '原图' : dims(f)}</small>
            </div>
          </div>
          <div className="sr-stage" data-mark={note}>
            {f.width ? (
              fileError ? (
                <ErrorLine message="原始成片已变化或不可用，无法按此版本预览" />
              ) : image?.url ? (
                <Board
                  url={image.url}
                  alt={original ? '商品原图' : f.label + '第 ' + version + ' 版'}
                  zoom={zoom}
                  box={note ? box : undefined}
                  overlay={!note ? box : undefined}
                  mark={note ? mark : undefined}
                  previous={past?.url}
                  slide={slide}
                  compare={move}
                />
              ) : (
                <Loading>正在读取成片</Loading>
              )
            ) : (
              <div className="sr-article">
                {previous && (
                  <pre>
                    <b>第 {compare} 版</b>
                    {previous.words}
                  </pre>
                )}
                <pre>
                  <b>第 {version} 版</b>
                  {f.words}
                </pre>
              </div>
            )}
          </div>
          <div className="sr-viewbar sr-split">
            {compare > 0 ? (
              <div className="sr-compare" role="group" aria-label="新旧版本对比">
                {f.width ? (
                  <button
                    type="button"
                    aria-label={'整张查看旧版 · 第 ' + compare + ' 版'}
                    title="查看旧版，再点恢复分屏"
                    aria-pressed={slide === 100}
                    onClick={() => move(slide === 100 ? 50 : 100)}
                  >
                    旧版 {compare}
                  </button>
                ) : (
                  <span>第 {compare} 版</span>
                )}
                {f.width ? (
                  <input
                    type="range"
                    min={0}
                    max={100}
                    value={slide}
                    aria-label="前后对比"
                    onChange={(e) => move(+e.target.value)}
                  />
                ) : (
                  <Compare size={15} />
                )}
                {f.width ? (
                  <button
                    type="button"
                    aria-label={'整张查看新版 · 第 ' + version + ' 版'}
                    title="查看新版，再点恢复分屏"
                    aria-pressed={slide === 0}
                    onClick={() => move(slide === 0 ? 50 : 0)}
                  >
                    新版 {version}
                  </button>
                ) : (
                  <span>第 {version} 版</span>
                )}
              </div>
            ) : (
              <small>
                {note
                  ? '在画面上拖出问题区域'
                  : original
                    ? '商品原图 · 只读'
                    : mode === 'edit'
                      ? '当前版预览 · 另存后对照'
                      : '第 ' + version + ' 版 · ' + line.reason}
              </small>
            )}
            {!!f.width && <Zoom zoom={zoom} set={z} />}
          </div>
          {compare > 0 && (!older.data || !previous) && (
            <small>{older.issue || (!older.data ? '正在找回历史版' : '历史版本中没有这张成片')}</small>
          )}
        </section>
        <aside>
          <div className="sr-split sr-audit-title">
            <strong>{mode === 'read' ? '检查与批注' : note ? '添加批注' : '调整当前图文'}</strong>
            {review ? (
              <span className="sr-pill">第 {version} 版</span>
            ) : (
              <button className="la-link" onClick={() => setMode('read')}>
                返回检查
              </button>
            )}
          </div>
          <div className="sr-scroll" ref={panel}>
            <ErrorLine message={ui.error || take.issue} retry={take.issue ? take.retry : undefined} />
            {frozen && (
              <p className="sr-callout">
                {line.stale
                  ? '商品资料已变化，此批次只读。请回检查表重新核对。'
                  : '正在制作，暂停后可以编辑与批注。'}
              </p>
            )}
            {mode === 'edit' ? (
              take.data ? (
                <Correction
                  comment={current && canLink(current, line, f) ? current.text : undefined}
                  space={space}
                  project={project}
                  line={line}
                  f={f}
                  take={take.data}
                  dirty={dirty}
                  apply={revise}
                />
              ) : (
                !take.issue && <Loading>正在读取编辑参数</Loading>
              )
            ) : note ? (
              <div className="sr-noteinput">
                <p>
                  {f.width
                    ? '框选后写下意见。用方向键移动，按住 Shift 调整大小。'
                    : '此条批注关联本版完整文案。'}
                </p>
                <label className="sr-input">
                  批注意见
                  <textarea
                    autoFocus
                    rows={5}
                    maxLength={300}
                    value={notice}
                    placeholder="例如，瓶标被文字挡住了"
                    onChange={(e) => write(e.target.value)}
                  />
                </label>
                <small>
                  {line.sku} · {f.label} · {dims(f)} · 第 {version} 版
                </small>
                <button
                  className="md-primary"
                  disabled={busy || !box || !notice.trim()}
                  onClick={saveNote}
                >
                  <MessageSquarePlus size={15} />
                  保存批注
                </button>
              </div>
            ) : (
              <>
                {line.affected.length > 0 && (
                  <div className="sr-callout">
                    <b>本次改动</b>
                    <small>{line.affected.join('、')}</small>
                  </div>
                )}
                {compare > 0 && previous && (
                  <div className="sr-rescue">
                    <b>第 {compare} 版</b>
                    <small>
                      {short(older.data!.created)} · {older.data?.reason}
                    </small>
                    <button
                      className="la-link"
                      disabled={busy || !f.editable || previous.digest === f.digest}
                      onClick={() => ask(true)}
                    >
                      <RotateCcw size={13} />
                      从这版恢复当前项
                    </button>
                  </div>
                )}
                <div className="sr-actions">
                  <button
                    className="md-secondary"
                    disabled={busy || (!!f.width && !active?.url)}
                    onClick={() => {
                      setup('note')
                      mark(f.width ? centerBox : { x: 0, y: 0, w: 1, h: 1 })
                    }}
                  >
                    <Target size={15} />
                    {f.width ? '圈选问题' : '批注文案'}
                  </button>
                  <button
                    className="md-primary"
                    disabled={busy || !f.editable || !take.data}
                    onClick={edit}
                  >
                    <PencilLine size={14} />
                    修改这项
                  </button>
                </div>
                {!f.editable && <p>这项没有独立可编辑的图层，请到方案原稿核对。</p>}
                <div className="sr-notes">
                  <div className="sr-split">
                    <b>批注 · {unresolved.length} 条待处理</b>
                    {box && (
                      <button className="la-link" onClick={() => compareVersion(0)}>
                        取消定位
                      </button>
                    )}
                  </div>
                  {!notes.length && <small>没有批注</small>}
                  {[...notes].reverse().map((n) => (
                    <div className="sr-note" data-picked={n.id === picked?.id} key={n.id}>
                      <button onClick={() => selectNote(n)}>
                        <small>
                          第 {n.version} 版 · {short(n.created)}
                          {n.resolved ? ' · 已处理' : n.version !== version ? ' · 历史批注' : ''}
                        </small>
                        <span>{n.text}</span>
                      </button>
                      {!n.resolved && (
                        <div className="sr-split">
                          <button className="la-link" onClick={() => selectNote(n)}>
                            {n.version !== version ? '对照原批注' : '定位'}
                          </button>
                          <button
                            className="la-link"
                            disabled={busy}
                            onClick={() =>
                              void ui.act(async () => {
                                accept(await series.resolve(project, n))
                                setup('read')
                              })
                            }
                          >
                            <Check size={13} />
                            标为已处理
                          </button>
                        </div>
                      )}
                    </div>
                  ))}
                  {current && current.version !== version && (
                    <small>
                      批注标在第 {current.version} 版。修改时只使用当前稿件，不会附带旧批注。
                    </small>
                  )}
                </div>
                <div className="sr-tests">
                  <div className="sr-split">
                    <b>成片检查</b>
                    {!!f.width && (
                      <button
                        className="la-link"
                        disabled={busy}
                        onClick={() => void ui.act(async () => accept(await series.ocr(project, loc)))}
                      >
                        <ScanText size={14} />
                        本机识字
                      </button>
                    )}
                  </div>
                  {f.flags.length ? (
                    <>
                      <FlagList
                        flags={f.flags.filter((w) => w.level !== 'manual')}
                        choose={(w) => locate(w.box)}
                      />
                      {f.flags.some((w) => w.level === 'manual') && (
                        <>
                          <small>人工复核与识字疑点</small>
                          <FlagList
                            flags={f.flags.filter((w) => w.level === 'manual')}
                            choose={(w) => locate(w.box)}
                          />
                        </>
                      )}
                    </>
                  ) : (
                    <small>未发现明确冲突，请留意文字和商品细节。</small>
                  )}
                </div>
                {next && (
                  <button className="sr-next" onClick={() => view(next)}>
                    下一张待核对
                    <ArrowRight size={15} />
                  </button>
                )}
              </>
            )}
          </div>
        </aside>
        <div className="sr-ribbon sr-scroll">
          {line.frames.map((t) => (
            <button
              key={t.key + t.format}
              aria-label={'查看 ' + t.label + ' ' + dims(t)}
              aria-pressed={same(t, f)}
              onClick={() => {
                if (!same(t, f)) guard(() => view({ line, frame: t }))
              }}
            >
              {t.thumb && <Picture media={t.thumb} />}
              <span>
                {t.label}
                <small>{dims(t)}</small>
              </span>
            </button>
          ))}
        </div>
      </div>
      {restore && (
        <Modal
          title={'恢复第 ' + compare + ' 版的' + f.label}
          blocked={ui.busy}
          close={() => ask(false)}
          footer={
            <>
              <button className="md-secondary" disabled={ui.busy} onClick={() => ask(false)}>
                取消
              </button>
              <button
                className="md-primary"
                disabled={ui.busy}
                onClick={() => revise({ restore: compare })}
              >
                另存恢复版
              </button>
            </>
          }
        >
          <p>该图位的所有尺寸将重新检查。其他图文和历史版本保留，需再次复审。</p>
          <ErrorLine message={ui.error} />
        </Modal>
      )}
      {pending && (
        <Modal
          title="放弃当前未保存的修改？"
          close={() => defer(undefined)}
          footer={
            <>
              <button
                className="md-secondary"
                onClick={() => {
                  defer(undefined)
                  setup('read')
                  pending.run()
                }}
              >
                放弃修改
              </button>
              <button className="md-primary" onClick={() => defer(undefined)}>
                继续编辑
              </button>
            </>
          }
        >
          已保存的版本和批注都会保留。
        </Modal>
      )}
    </Modal>
  )
}

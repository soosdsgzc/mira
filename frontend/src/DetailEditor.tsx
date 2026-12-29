import { useEffect, useRef, useState, type KeyboardEvent } from 'react'
import {
  ArrowLeft,
  ArrowRight,
  Check,
  ChevronRight,
  Download,
  Eye,
  FolderOpen,
  HardDrive,
  History,
  LoaderCircle,
  Plus,
  Redo2,
  Undo2,
} from 'lucide-react'
import { DeskDialog, DeskHeader, Feedback, useAction } from './DeskUI'
import type { DeskProps } from './DeskWindows'
import { move } from './story'
import { StudioError } from './api'
import {
  addPhotos,
  applyText,
  blankSheet,
  details,
  duplicate,
  edit,
  fromInput,
  fromProduct,
  kinds,
  makeBlock,
  names,
  replacePhoto,
  revise,
  skuOptions,
  sources,
  step,
  timeline,
  type Kind,
  type PageBlock,
  type Photo,
  type Sheet,
  type Timeline,
} from './detail'
import {
  lastDetail,
  loaded,
  PageWriter,
  rememberDetail,
  type Session,
  type SaveState,
} from './detailWriter'
import { DetailCanvas, Ribbon, usePictures } from './DetailCanvas'
import { Inspector, MediaBank, Panel, StyleControls, Switches } from './DetailControls'
import { CopiesDialog, fresh, NewDialog, OutputDialog, RecordsDialog } from './DetailOutputs'
import './detail.css'

async function initial(win: DeskProps['win']): Promise<Session> {
  if (win.approved || win.seed?.files.length || win.seed?.profile)
    return fresh(await fromInput(win.seed, win.approved))
  const id = lastDetail()
  if (id) {
    try {
      return loaded(await details.read(id))
    } catch (e) {
      if (!(e instanceof StudioError && e.status === 404)) throw e
    }
  }
  return fresh(await (await import('./detailSample')).sampleSheet(), 'sample')
}

export default function DetailEditor({ win, close }: DeskProps) {
  const [session, load] = useState<Session>()
  const state = useAction()
  const [library, choose] = useState<'records' | 'new' | 'copy'>('records')
  const libraryRef = useRef(library)
  const libraryToken = useRef(0)
  function setLibrary(next: 'records' | 'new' | 'copy') {
    libraryRef.current = next
    libraryToken.current++
    choose(next)
  }
  const products = win.job ? skuOptions(win.job) : []
  function fromSku(sku: string) {
    void state.act(async () => {
      const product = await details.product(win.job!.id, sku)
      load(fresh(fromProduct(product)))
    })
  }
  function start() {
    if (win.job) {
      if (products.length === 1) fromSku(products[0].sku)
      if (!products.length) state.fail('这批商品还没有可用的成片')
    } else void state.act(async () => load(await initial(win)))
  }
  useEffect(() => {
    if (!win.records) start()
  }, [])
  if (session)
    return (
      <Editor key={session.id + session.revision} session={session} load={load} close={close} />
    )
  if (win.records) {
    if (library === 'new')
      return (
        <NewDialog
          open={load}
          close={() => setLibrary('records')}
          copy={() => setLibrary('copy')}
        />
      )
    if (library === 'copy')
      return (
        <CopiesDialog
          close={() => setLibrary('new')}
          accept={async (source) => {
            const token = libraryToken.current
            const page = fresh(await fromInput(undefined, source))
            if (libraryRef.current === 'copy' && libraryToken.current === token) load(page)
          }}
        />
      )
    return (
      <RecordsDialog
        initial="drafts"
        open={load}
        close={close}
        create={() => setLibrary('new')}
      />
    )
  }
  if (win.job && products.length > 1)
    return (
      <Panel title="选择一件商品" close={close} className="dp-records">
        <p>一次只带入一个商品的成片、规格和已确认文案。同一镜头使用第一种尺寸。</p>
        <div className="dp-list">
          {products.map((row) => (
            <button
              className="dp-summary"
              key={row.sku}
              disabled={state.busy}
              onClick={() => fromSku(row.sku)}
            >
              <div>
                <strong>{row.name}</strong>
                <small>
                  {row.sku} · {row.count} 个镜头
                </small>
              </div>
              <ChevronRight size={16} />
            </button>
          ))}
        </div>
        <Feedback state={state} />
      </Panel>
    )
  return (
    <DeskDialog title="商品详情页" close={close} className="dp">
      <DeskHeader title="商品详情页" close={close} />
      <div className="md-blank">
        {state.error ? (
          <>
            <p role="alert" className="dp-warning">
              {state.error}
            </p>
            <button className="md-secondary" onClick={start}>
              重新读取
            </button>
            <button className="md-tertiary" onClick={() => load(fresh(blankSheet(), 'blank'))}>
              打开空白页
            </button>
          </>
        ) : (
          <>
            <LoaderCircle size={24} className="spin" />
            <p role="status">正在整理图片和文字…</p>
          </>
        )}
      </div>
    </DeskDialog>
  )
}
type Dialog =
  'export' | 'drafts' | 'outputs' | 'new' | 'add' | 'copy' | 'startCopy' | 'discard' | 'reload'
const saveNames = {
  sample: '示例 · 编辑后保存',
  empty: '编辑后自动保存',
  pending: '待保存',
  saving: '保存中',
  clean: '已保存到本机',
  error: '保存失败',
  conflict: '版本冲突',
}
function Editor({
  session,
  load,
  close,
}: {
  session: Session
  load: (v: Session) => void
  close: () => void
}) {
  const [list, change] = useState<Timeline>(() => timeline(session.page))
  const current = useRef(list)
  const { page, focus } = list.now
  const block = page.blocks.find((b) => b.id === focus)!
  const [side, selectSide] = useState<'structure' | 'media'>('structure')
  const [panel, showPanel] = useState<'block' | 'style'>('block')
  const [narrow, tab] = useState<'ribbon' | 'canvas' | 'controls'>('canvas')
  const [review, view] = useState(false)
  const [modal, setModal] = useState<Dialog>()
  const modalRef = useRef<Dialog | undefined>(undefined)
  const modalToken = useRef(0)
  function show(next: Dialog | undefined) {
    modalRef.current = next
    modalToken.current++
    setModal(next)
  }
  const dialogToken = modalToken.current
  const [version, setVersion] = useState(0)
  const [saving, report] = useState<SaveState>({
    mode:
      session.origin === 'sample'
        ? 'sample'
        : session.origin === 'blank'
          ? 'empty'
          : session.revision
            ? 'clean'
            : 'pending',
  })
  const [writer] = useState(() => new PageWriter(session, report))
  const scroll = useRef<HTMLDivElement>(null)
  const inspector = useRef<HTMLElement>(null)
  const state = useAction()
  const { images, reload } = usePictures(page)
  const sample = session.origin === 'sample'
  const failed = saving.mode === 'conflict' || saving.mode === 'error'
  useEffect(() => {
    if (session.revision) rememberDetail(session.id)
    if (session.origin === 'incoming') writer.schedule(session.page)
    function onHide() {
      void writer.flush().catch(() => {})
    }
    function onLeave(e: BeforeUnloadEvent) {
      if (writer.dirty) {
        onHide()
        e.preventDefault()
        e.returnValue = true
      }
    }
    window.addEventListener('pagehide', onHide)
    window.addEventListener('beforeunload', onLeave)
    return () => {
      window.removeEventListener('pagehide', onHide)
      window.removeEventListener('beforeunload', onLeave)
    }
  }, [writer, session])
  function draw(next: Timeline) {
    current.current = next
    change(next)
  }
  function update(next: Timeline, scrollTo = false) {
    if (current.current === next) return
    draw(next)
    writer.schedule(next.now.page)
    if (scrollTo) go(next.now.focus)
  }
  function modify(changes: Partial<Sheet>, key?: string) {
    const last = current.current
    update(edit(last, { ...last.now.page, ...changes }, last.now.focus, key))
  }
  function patch(id: string, delta: Partial<PageBlock>, field?: string) {
    const last = current.current
    update(edit(last, revise(last.now.page, id, delta), last.now.focus, field))
  }
  function go(id: string) {
    requestAnimationFrame(() => {
      const canvas = scroll.current
      const row = canvas?.querySelector<HTMLElement>('[data-block="' + id + '"]')
      if (canvas && row) {
        const offset = row.getBoundingClientRect().top - canvas.getBoundingClientRect().top
        canvas.scrollTo?.({
          top: canvas.scrollTop + offset - 28,
          behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth',
        })
      }
    })
  }
  function select(id: string, where: 'canvas' | 'ribbon' | 'media') {
    const last = current.current
    draw({ ...last, now: { ...last.now, focus: id }, field: undefined })
    showPanel('block')
    tab(where === 'media' ? 'ribbon' : where === 'canvas' ? 'controls' : 'canvas')
    if (where === 'media') selectSide('media')
    if (where === 'ribbon') {
      if (last.now.page.blocks.find((b) => b.id === id)?.hidden) tab('controls')
      go(id)
    }
    inspector.current?.scrollTo?.(0, 0)
  }
  function undo(forward = false) {
    const next = step(current.current, forward)
    update(next, next.now.focus !== current.current.now.focus)
  }
  function keys(e: KeyboardEvent) {
    if (modal || review || e.nativeEvent.isComposing || !(e.metaKey || e.ctrlKey)) return
    if (e.key.toLowerCase() === 's') {
      e.preventDefault()
      void state.act(async () => {
        await writer.flush(current.current.now.page, true)
        state.tell('已保存到本机')
      })
    } else if (
      e.key.toLowerCase() === 'z' &&
      !(e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement)
    ) {
      e.preventDefault()
      undo(e.shiftKey)
    }
  }
  function reorder(from: number, to: number) {
    const blocks = move(page.blocks, from, to)
    if (blocks !== page.blocks) update(edit(list, { ...page, blocks }, page.blocks[from].id), true)
  }
  function add(kind: Kind) {
    if (page.blocks.length >= 12) return
    const b = makeBlock(kind, {
      title: names[kind],
      layout:
        kind === 'specs' || kind === 'benefits'
          ? 'type'
          : kind === 'scene'
            ? 'stack'
            : kind === 'hero'
              ? 'poster'
              : 'left',
    })
    const blocks = page.blocks.toSpliced(page.blocks.indexOf(block) + 1, 0, b)
    update(edit(list, { ...page, blocks }, b.id), true)
    show(undefined)
    showPanel('block')
    tab('controls')
    inspector.current?.scrollTo?.(0, 0)
  }
  function clone() {
    const result = duplicate(page, focus)
    update(edit(list, result.page, result.id), true)
    state.tell('已复制模块，可随时撤销')
  }
  function remove() {
    if (page.blocks.length === 1) return
    const blocks = page.blocks.filter((b) => b !== block)
    const next = blocks[Math.min(blocks.length - 1, page.blocks.indexOf(block))]
    update(edit(list, { ...page, blocks }, next.id), true)
    state.tell('已删除「' + names[block.kind] + '」，可撤销')
  }
  function choose(photo: Photo, added: Photo[] = [], id = focus) {
    const last = current.current
    const base = last.now.page
    const target = base.blocks.find((b) => b.id === id)
    if (!target) throw Error('模块已移除，请重新选择')
    const photos = addPhotos(base.photos, added)
    const changed = revise({ ...base, photos }, id, replacePhoto(target, photo.key))
    update(edit(last, changed, id), true)
    showPanel('block')
    tab('canvas')
  }
  function drop(id: string, key: string, files: File[]) {
    const photo = current.current.now.page.photos.find((p) => p.key === key)
    if (photo) choose(photo, [], id)
    else if (files.length) upload(files, true, id)
  }
  function upload(files: File[], replace = false, id = focus) {
    void state.act(async () => {
      const added = await sources(files)
      if (!added.length) return
      if (replace) {
        choose(added[0], added, id)
        if (added.length > 1) state.tell('已替换配图，其他照片可在素材中选择')
      } else {
        modify({ photos: addPhotos(current.current.now.page.photos, added) })
        selectSide('media')
        tab('ribbon')
        state.tell('已加入素材，点选图片即可替换当前配图')
      }
    })
  }
  function flushOpen(action: 'new' | 'drafts' | 'outputs' | 'export') {
    void state.act(async () => {
      const version = await writer.flush(action === 'export' ? current.current.now.page : undefined)
      setVersion(version)
      show(action)
    })
  }
  function leave() {
    if (review) {
      view(false)
      return
    }
    if (state.busy) return
    if (failed) {
      show('discard')
      return
    }
    void state.act(async () => {
      await writer.flush()
      close()
    })
  }
  function swap(next: Session) {
    show(undefined)
    if (next.id === session.id && next.revision === writer.revision) state.tell('已在编辑这份草稿')
    else load(next)
  }
  const hide = () => show(undefined)
  const header = (
    <>
      {!review && (
        <button
          className="dp-name"
          onClick={() => {
            showPanel('style')
            tab('controls')
            inspector.current?.scrollTo?.(0, 0)
          }}
          title="编辑详情页名称与样式"
        >
          {page.name || '未命名详情页'}
        </button>
      )}
      <span
        className={'md-saved' + (failed ? ' dp-warning' : '')}
        role="status"
        aria-label={saveNames[saving.mode]}
        title={saveNames[saving.mode]}
      >
        {saving.mode === 'saving' ? (
          <LoaderCircle className="spin" size={14} />
        ) : (
          <HardDrive size={15} />
        )}
        <span className="dp-full-status">{saveNames[saving.mode]}</span>
        <span className="dp-small-status" aria-hidden="true">
          {
            {
              sample: '示例',
              empty: '新稿',
              pending: '待保存',
              saving: '保存中',
              clean: '已保存',
              error: '未保存',
              conflict: '有冲突',
            }[saving.mode]
          }
        </span>
      </span>
      <span className="grow" />
      {!review ? (
        <div className="dp-line dp-history">
          <button
            className="dp-action"
            aria-label="撤销"
            title="撤销 ⌘Z"
            disabled={!list.past.length}
            onClick={() => undo()}
          >
            <Undo2 size={17} />
          </button>
          <button
            className="dp-action"
            aria-label="重做"
            title="重做 ⇧⌘Z"
            disabled={!list.future.length}
            onClick={() => undo(true)}
          >
            <Redo2 size={17} />
          </button>
          <i />
          <button
            className="dp-action"
            title="详情页草稿"
            aria-label="详情页草稿"
            disabled={failed || state.busy}
            onClick={() => flushOpen('drafts')}
          >
            <FolderOpen size={17} />
            <span>草稿</span>
          </button>
          <button
            className="dp-action"
            title="导出记录"
            aria-label="导出记录"
            disabled={failed || state.busy}
            onClick={() => flushOpen('outputs')}
          >
            <History size={17} />
            <span>导出记录</span>
          </button>
        </div>
      ) : null}
      <button
        className="md-secondary"
        aria-label={review ? '返回编辑' : '预览'}
        onClick={() => {
          view(!review)
          tab('canvas')
          scroll.current?.scrollTo?.(0, 0)
        }}
      >
        {review ? (
          <>
            <ArrowLeft size={15} />
            返回编辑
          </>
        ) : (
          <>
            <Eye size={16} />
            <span>预览</span>
          </>
        )}
      </button>
      <button
        className="md-primary"
        disabled={failed || state.busy}
        onClick={() => flushOpen('export')}
      >
        <Download size={16} />
        导出
      </button>
    </>
  )
  return (
    <DeskDialog
      title="商品详情页"
      close={leave}
      className={'dp' + (review ? ' dp-review' : '')}
      add={review ? undefined : (files) => upload(files)}
    >
      <div className="dp-frame" onKeyDown={keys}>
        <DeskHeader title="商品详情页" close={leave}>
          {header}
        </DeskHeader>
        {failed && (
          <div role="alert" className="dp-failed">
            <strong>{saving.problem}</strong>
            {saving.mode === 'conflict' ? (
              <button onClick={() => show('reload')}>打开最新版本</button>
            ) : (
              <button onClick={() => void state.act(() => writer.flush(page, true))}>
                重试保存
              </button>
            )}
            <button
              onClick={() =>
                void state.act(async () => {
                  const id = fresh(page).id
                  const row = await details.save(id, 0, {
                    ...page,
                    name: page.name.slice(0, 95) + ' 副本',
                  })
                  swap(loaded(row))
                })
              }
            >
              另存副本
            </button>
          </div>
        )}
        {!review && (
          <nav className="dp-narrow">
            <Switches
              name="编辑区域"
              labels={{ ribbon: '结构与素材', canvas: '画布', controls: '编辑' }}
              current={narrow}
              change={tab}
            />
            <button
              className="dp-action"
              aria-label="窄屏撤销"
              disabled={!list.past.length}
              onClick={() => undo()}
            >
              <Undo2 size={15} />
            </button>
            <button
              className="dp-action"
              aria-label="窄屏重做"
              disabled={!list.future.length}
              onClick={() => undo(true)}
            >
              <Redo2 size={15} />
            </button>
          </nav>
        )}
        <div className={'dp-grid show-' + narrow}>
          {!review && (
            <aside className="dp-left">
              <div className="dp-left-title">
                <Switches
                  name="左侧面板"
                  labels={{ structure: '页面结构', media: '素材 · ' + page.photos.length }}
                  current={side}
                  change={selectSide}
                />
              </div>
              {side === 'structure' ? (
                <Ribbon
                  {...{ page, images, focus, reorder, remove }}
                  select={(id) => select(id, 'ribbon')}
                  toggle={(b) => patch(b.id, { hidden: !b.hidden })}
                  duplicate={clone}
                  add={() => show('add')}
                />
              ) : (
                <MediaBank
                  {...{ page, block, choose }}
                  remove={(p) => modify({ photos: page.photos.filter((v) => v.key !== p.key) })}
                  add={(files) => upload(files)}
                />
              )}
              <footer>
                <button
                  className={sample ? 'md-soft' : 'md-secondary'}
                  disabled={failed || state.busy}
                  onClick={() => flushOpen('new')}
                >
                  {sample ? (
                    <>
                      <ArrowRight size={15} />
                      换成我的商品
                    </>
                  ) : (
                    <>
                      <Plus size={15} />
                      新建详情页
                    </>
                  )}
                </button>
              </footer>
            </aside>
          )}
          <DetailCanvas
            {...{ page, focus, images, review, scroll, reload, drop }}
            select={(id) => select(id, 'canvas')}
            replace={(id) => select(id, 'media')}
          />
          {!review && (
            <aside className="dp-right">
              <div className="dp-right-title">
                <Switches
                  name="右侧面板"
                  labels={{ block: '模块编辑', style: '整页样式' }}
                  current={panel}
                  change={(k) => {
                    showPanel(k)
                    inspector.current?.scrollTo?.(0, 0)
                  }}
                />
              </div>
              <section className="dp-inspector" key={focus + panel} ref={inspector}>
                {panel === 'style' ? (
                  <StyleControls page={page} patch={modify} />
                ) : (
                  <Inspector
                    {...{ block, page }}
                    patch={modify}
                    update={(v, key) => patch(focus, v, key)}
                    library={() => select(focus, 'media')}
                    upload={(files) => upload(files, true)}
                    copy={() => show('copy')}
                  />
                )}
              </section>
            </aside>
          )}
        </div>
      </div>
      <Feedback state={state} />
      {modal === 'export' && (
        <OutputDialog
          id={session.id}
          revision={version}
          page={page}
          close={hide}
          onReturn={() => view(false)}
        />
      )}
      {(modal === 'drafts' || modal === 'outputs') && (
        <RecordsDialog
          initial={modal}
          open={(next) => {
            if (modalRef.current === modal && modalToken.current === dialogToken) swap(next)
          }}
          close={hide}
        />
      )}
      {modal === 'new' && (
        <NewDialog
          open={(next) => {
            if (modalRef.current === 'new' && modalToken.current === dialogToken) swap(next)
          }}
          close={hide}
          copy={() => show('startCopy')}
        />
      )}
      {(modal === 'copy' || modal === 'startCopy') && (
        <CopiesDialog
          block={modal === 'copy' ? block : undefined}
          close={hide}
          accept={async (source) => {
            if (modal === 'startCopy') {
              const token = modalToken.current
              const next = fresh(await fromInput(undefined, source))
              if (modalRef.current === 'startCopy' && modalToken.current === token) swap(next)
            }
            else {
              patch(focus, applyText(block, source))
              hide()
              state.tell('已填入本段，可撤销')
            }
          }}
        />
      )}
      {modal === 'add' && (
        <Panel title="添加模块" close={hide}>
          <p>插入到「{names[block.kind]}」下方，稍后可拖动排序。</p>
          <div className="dp-list">
            {kinds.map((kind, i) => (
              <button
                key={kind}
                aria-label={'添加' + names[kind]}
                className="dp-summary"
                onClick={() => add(kind)}
              >
                <span className="dp-swatch">0{i + 1}</span>
                <div>
                  <strong>{names[kind]}</strong>
                </div>
                <Plus size={16} />
              </button>
            ))}
          </div>
        </Panel>
      )}
      {(modal === 'discard' || modal === 'reload') && (
        <Panel title="本地修改尚未保存" close={hide}>
          <p>继续会放弃这个窗口里尚未写入的修改。也可以返回并另存副本。</p>
          <div className="dp-line">
            <button className="md-secondary" onClick={hide}>
              返回
            </button>
            <div className="grow" />
            <button
              className="md-primary"
              disabled={state.busy}
              onClick={() => {
                if (modal === 'discard') close()
                else {
                  const token = modalToken.current
                  void state.act(async () => {
                    const latest = loaded(await details.read(session.id))
                    if (modalRef.current === 'reload' && modalToken.current === token) load(latest)
                  })
                }
              }}
            >
              <Check size={15} />
              {modal === 'discard' ? '放弃并离开' : '放弃并重新读取'}
            </button>
          </div>
          <Feedback state={state} />
        </Panel>
      )}
    </DeskDialog>
  )
}

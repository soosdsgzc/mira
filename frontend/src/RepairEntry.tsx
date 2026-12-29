import { useEffect, useRef, useState, type DragEvent } from 'react'
import { ImageUp, LoaderCircle, Sparkles, Trash2, Wand2 } from 'lucide-react'
import { validateImage } from './api'
import { errMsg } from './studio'
import { makeRepairDemo } from './repairDemo'
import type { RepairRect } from './repair'
import { ChooseButton, DeskDialog, DeskHeader, Feedback, useAction } from './DeskUI'
import type { DeskProps } from './DeskWindows'
import './repair.css'

type Picked = { file: File; url: string }
type Slot = 'target' | 'reference'

export default function RepairEntry({ s, close }: DeskProps) {
  const [target, setTarget] = useState<Picked>()
  const [reference, setReference] = useState<Picked>()
  const [demoZones, setDemoZones] = useState<RepairRect[]>()
  const [demoName, setDemoName] = useState('')
  const [loadingDemo, setLoadingDemo] = useState(false)
  const [localError, setLocalError] = useState('')
  const [dragOver, setDragOver] = useState<Slot | null>(null)
  const action = useAction()
  const targetRef = useRef<Picked | undefined>(undefined)
  const refRef = useRef<Picked | undefined>(undefined)
  const live = useRef(true)
  const seq = useRef<Record<Slot, number>>({ target: 0, reference: 0 })
  const owned = useRef<Set<Picked>>(new Set())
  useEffect(() => {
    live.current = true
    return () => {
      live.current = false
      for (const item of owned.current) URL.revokeObjectURL(item.url)
      owned.current.clear()
    }
  }, [])
  function release(item: Picked | undefined) {
    if (!item) return
    URL.revokeObjectURL(item.url)
    owned.current.delete(item)
  }
  function assign(where: Slot, item?: Picked) {
    const previous = where === 'target' ? targetRef.current : refRef.current
    if (previous && previous !== item) release(previous)
    if (where === 'target') {
      targetRef.current = item
      setTarget(item)
    } else {
      refRef.current = item
      setReference(item)
    }
    setDemoZones(undefined)
    setDemoName('')
  }
  async function pick(file: File | undefined, where: Slot) {
    if (!file) return
    const token = ++seq.current[where]
    setLocalError('')
    try {
      await validateImage(file)
      if (!live.current || token !== seq.current[where]) return
      const item: Picked = { file, url: URL.createObjectURL(file) }
      owned.current.add(item)
      assign(where, item)
      action.fail('')
    } catch (e) {
      if (live.current && token === seq.current[where]) setLocalError(errMsg(e))
    }
  }
  function remove(where: Slot) {
    seq.current[where]++
    assign(where, undefined)
    setLocalError('')
    action.fail('')
  }
  function dropFiles(where: Slot | 'auto', files: File[]) {
    if (!files.length || loadingDemo || action.busy) return
    setLocalError('')
    if (files.length >= 2) {
      void pick(files[0], 'target')
      void pick(files[1], 'reference')
      return
    }
    const slot: Slot =
      where === 'target' || where === 'reference'
        ? where
        : !targetRef.current
          ? 'target'
          : !refRef.current
            ? 'reference'
            : 'target'
    void pick(files[0], slot)
  }
  function slotDrag(ev: DragEvent<HTMLElement>, where: Slot | null) {
    ev.preventDefault()
    ev.stopPropagation()
    if (!ev.dataTransfer.types.includes('Files')) return
    if (where) setDragOver(where)
  }
  function slotDrop(ev: DragEvent<HTMLElement>, where: Slot) {
    // Do not stop propagation: DeskDialog's onDrop sees defaultPrevented and clears its overlay
    // without calling add() a second time.
    ev.preventDefault()
    setDragOver(null)
    dropFiles(where, Array.from(ev.dataTransfer?.files ?? []))
  }
  async function loadDemo() {
    if (loadingDemo || action.busy) return
    const t = ++seq.current.target
    const r = ++seq.current.reference
    setLoadingDemo(true)
    setLocalError('')
    try {
      const demo = await makeRepairDemo()
      if (!live.current || t !== seq.current.target || r !== seq.current.reference) return
      const nextTarget: Picked = { file: demo.target, url: URL.createObjectURL(demo.target) }
      const nextRef: Picked = { file: demo.reference, url: URL.createObjectURL(demo.reference) }
      owned.current.add(nextTarget)
      owned.current.add(nextRef)
      const previousTarget = targetRef.current
      const previousRef = refRef.current
      if (previousTarget) release(previousTarget)
      if (previousRef) release(previousRef)
      targetRef.current = nextTarget
      refRef.current = nextRef
      setTarget(nextTarget)
      setReference(nextRef)
      setDemoZones(demo.zones)
      setDemoName(demo.name)
      action.tell('示例有两处待修复：商标和容量。')
    } catch (e) {
      if (live.current) setLocalError(errMsg(e))
    } finally {
      if (live.current) setLoadingDemo(false)
    }
  }
  async function start() {
    const targetItem = targetRef.current
    const refItem = refRef.current
    if (!targetItem || !refItem) {
      setLocalError('请先选择待修成图和参考原图，或载入本机示例。')
      return
    }
    await action.act(async () => {
      await s.createRepair(
        targetItem.file,
        refItem.file,
        demoZones
          ? { name: demoName || '原图修复示例', zones: demoZones, trustedSource: true }
          : undefined,
      )
    })
  }
  const locked = loadingDemo || action.busy
  function safeClose() {
    if (locked) return
    close()
  }
  return (
    <DeskDialog
      title="商品图还原"
      close={safeClose}
      className="repair-entry-dialog"
      add={(files) => dropFiles('auto', files)}
    >
      <DeskHeader title="商品图还原" close={safeClose} disabled={locked} />
      <div className="repair-entry">
        <section className="repair-entry-intro">
          <h3>
            <Wand2 size={20} /> 框出错处，用原图里的细节替换
          </h3>
          <p>原稿会保留。选择待修成图和参考原图，或直接载入示例。</p>
          <div className="row">
            <button
              type="button"
              className="md-secondary"
              disabled={loadingDemo || action.busy}
              onClick={() => void loadDemo()}
            >
              {loadingDemo ? (
                <LoaderCircle className="spin" size={15} />
              ) : (
                <Sparkles size={15} />
              )}
              {loadingDemo ? '正在载入…' : '载入示例'}
            </button>
            <small>可一次拖入两张（第一张成图，第二张参考图），支持 PNG / JPG / WebP，最大 20 MB。</small>
          </div>
        </section>
        <div className="repair-entry-slots">
          <article
            className={
              'repair-entry-slot' +
              (target ? ' filled' : '') +
              (dragOver === 'target' ? ' drag-over' : '')
            }
            onDragOver={(ev) => slotDrag(ev, 'target')}
            onDragLeave={(ev) => {
              if (!(ev.relatedTarget instanceof Node && ev.currentTarget.contains(ev.relatedTarget)))
                setDragOver(null)
            }}
            onDrop={(ev) => slotDrop(ev, 'target')}
          >
            <header>
              <strong>1. 待修成图</strong>
              {target && (
                <button
                  type="button"
                  className="slot-remove"
                  aria-label="移除待修成图"
                  disabled={action.busy || loadingDemo}
                  onClick={() => remove('target')}
                >
                  <Trash2 size={14} />
                </button>
              )}
            </header>
            <div className="repair-entry-preview">
              {target ? (
                <img src={target.url} alt="待修成图预览" draggable={false} />
              ) : (
                <span>
                  <ImageUp size={26} />
                  还没有选择成图
                </span>
              )}
            </div>
            {target && <p className="repair-hint">{target.file.name}</p>}
            <ChooseButton
              label="选择待修成图"
              disabled={action.busy || loadingDemo}
              select={(files) => void pick(files[0], 'target')}
            >
              <ImageUp size={15} /> {target ? '更换待修成图' : '选择待修成图'}
            </ChooseButton>
          </article>
          <article
            className={
              'repair-entry-slot' +
              (reference ? ' filled' : '') +
              (dragOver === 'reference' ? ' drag-over' : '')
            }
            onDragOver={(ev) => slotDrag(ev, 'reference')}
            onDragLeave={(ev) => {
              if (!(ev.relatedTarget instanceof Node && ev.currentTarget.contains(ev.relatedTarget)))
                setDragOver(null)
            }}
            onDrop={(ev) => slotDrop(ev, 'reference')}
          >
            <header>
              <strong>2. 参考原图</strong>
              {reference && (
                <button
                  type="button"
                  className="slot-remove"
                  aria-label="移除参考原图"
                  disabled={action.busy || loadingDemo}
                  onClick={() => remove('reference')}
                >
                  <Trash2 size={14} />
                </button>
              )}
            </header>
            <div className="repair-entry-preview">
              {reference ? (
                <img src={reference.url} alt="参考原图预览" draggable={false} />
              ) : (
                <span>
                  <ImageUp size={26} />
                  还没有选择参考原图
                </span>
              )}
            </div>
            {reference && <p className="repair-hint">{reference.file.name}</p>}
            <ChooseButton
              label="选择参考原图"
              disabled={action.busy || loadingDemo}
              select={(files) => void pick(files[0], 'reference')}
            >
              <ImageUp size={15} /> {reference ? '更换参考原图' : '选择参考原图'}
            </ChooseButton>
          </article>
        </div>
        <footer className="repair-entry-actions">
          <div className="grow">
            {localError && (
              <p role="alert" className="repair-error">
                {localError}
              </p>
            )}
            {!localError && demoZones && (
              <p role="status" className="repair-ok">
                示例有两处待修复：商标和容量。
              </p>
            )}
          </div>
          <button type="button" className="md-secondary" disabled={action.busy} onClick={close}>
            返回
          </button>
          <button
            type="button"
            className="md-primary"
            disabled={action.busy || loadingDemo || !target || !reference}
            onClick={() => void start()}
          >
            {action.busy ? (
              <>
                <LoaderCircle className="spin" size={15} /> 正在创建修复项目…
              </>
            ) : (
              '开始修复'
            )}
          </button>
        </footer>
        <Feedback state={action} />
      </div>
    </DeskDialog>
  )
}

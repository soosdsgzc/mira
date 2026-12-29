import {
  ArrowUp,
  Camera,
  FilePenLine,
  ChevronDown,
  ImagePlus,
  Images,
  ChevronLeft,
  ChevronRight,
  Undo2,
  X,
  Check,
  Ratio,
  ArrowUpRight,
} from 'lucide-react'
import { useEffect, useRef, useState, type CSSProperties } from 'react'
import type { Doc } from './document'
import { scenes } from './scenes'

export const whiteBackdrop =
  '纯白无缝背景，商品居中完整展示，柔和棚拍光与自然接触阴影，保持包装、颜色与标识不变。'
const ice = {
  name: '冰川水境',
  category: '香氛美妆',
  spot: '90% 50%',
  prompt: '浅冰蓝山景与通透冰块，清澈水面映出柔和折射光，保留商品原有包装和材质。',
}

export function Look({ scene }: { scene: typeof ice }) {
  return (
    <span
      className={
        'hs-photo' +
        (scene === ice ? ' hs-glacier' : scene === water || scene === cream ? ' hs-lune' : '')
      }
      style={{ backgroundPosition: scene.spot }}
    />
  )
}
const water = {
  name: '水影蓝调',
  category: '美妆护肤',
  spot: '100% 50%',
  prompt: '深蓝水面映出银白波纹，保留瓶身真实材质和自然倒影。',
}
const cream = {
  name: '窗边米白',
  category: '护肤日用',
  spot: '0% 50%',
  prompt: '米白色窗边展台，柔和叶影投在背景上，画面干净留白。',
}
export const gallery = [scenes[1], scenes[2], scenes[3], scenes[0], water, cream, ice]
export const looks = [scenes[0], scenes[1], ice, ...scenes.slice(2), water, cream]
export const covers = [ice, scenes[1], scenes[2]]
const accents = ['#e79bac', '#f0c999', '#6fb8f8', '#90a1c6', '#ffb15a', '#75bbe9', '#f1cfa9']

function useDotGrid(shell: React.RefObject<HTMLDivElement | null>) {
  const root = useRef<HTMLElement>(null)
  useEffect(() => {
    const el = root.current
    const box = shell.current
    if (!el || !box || !window.matchMedia) return
    const reduce = window.matchMedia('(prefers-reduced-motion: reduce)')
    let frame = 0
    const move = (ev: PointerEvent) => {
      if (reduce.matches || ev.pointerType === 'touch') return
      cancelAnimationFrame(frame)
      frame = requestAnimationFrame(() => {
        const rect = el.getBoundingClientRect()
        const bounds = box.getBoundingClientRect()
        el.style.setProperty('--dot-x', ev.clientX - rect.left + 'px')
        el.style.setProperty('--dot-y', ev.clientY - rect.top + 'px')
        el.style.setProperty('--dot-active', '1')
        box.style.setProperty('--at', ev.clientX - bounds.left + 'px')
      })
    }
    const reset = () => {
      cancelAnimationFrame(frame)
      // Keep the last position until the dots fade out.
      el.style.removeProperty('--dot-active')
      box.style.removeProperty('--at')
    }
    el.addEventListener('pointermove', move)
    el.addEventListener('pointerleave', reset)
    el.addEventListener('pointercancel', reset)
    window.addEventListener('blur', reset)
    reduce.addEventListener('change', reset)
    return () => {
      reset()
      el.removeEventListener('pointermove', move)
      el.removeEventListener('pointerleave', reset)
      el.removeEventListener('pointercancel', reset)
      window.removeEventListener('blur', reset)
      reduce.removeEventListener('change', reset)
    }
  }, [shell])
  return root
}
type Props = {
  source?: { file: File; url: string }
  hoverLook?: typeof ice
  slide: number
  browse: (n?: number) => void
  dropping: boolean
  busy: boolean
  remove: () => void
  pick: () => void
  start: () => void
  trial: () => void
  write?: () => void
  prompt: string
  edit: (v: string) => void
  apply: (v: string) => void
  undo?: () => void
  ratio: Doc['ratio']
  resize: (r: Doc['ratio']) => void
  editor: React.RefObject<HTMLTextAreaElement | null>
}
export function Brief({
  source,
  hoverLook,
  slide: index,
  browse,
  dropping,
  busy,
  remove,
  pick,
  start,
  trial,
  write,
  prompt,
  edit,
  apply,
  undo,
  ratio,
  resize,
  editor,
}: Props) {
  const [show, toggle] = useState(false)
  const [cursor, move] = useState(0)
  const container = useRef<HTMLDivElement>(null)
  const root = useDotGrid(container)
  const active = looks.find((s) => prompt.startsWith(s.prompt))
  function menu(open: boolean) {
    move(0)
    toggle(open)
    if (open) editor.current?.focus({ preventScroll: true })
  }
  useEffect(() => {
    if (!show) return
    function close(e: Event) {
      const target = e.target
      if (target === editor.current) return
      if (target instanceof Element && target.closest('.brief-menu, .brief-look')) return
      toggle(false)
    }
    document.addEventListener('pointerdown', close)
    document.addEventListener('focusin', close)
    return () => {
      document.removeEventListener('pointerdown', close)
      document.removeEventListener('focusin', close)
    }
  }, [show, editor])
  useEffect(() => {
    if (show) container.current?.querySelector('.highlight')?.scrollIntoView?.({ block: 'nearest' })
  }, [cursor, show])
  function insert(text: string) {
    toggle(false)
    browse(undefined)
    apply(text)
  }
  const preview = show ? looks[cursor] : hoverLook
  const cover = covers[index]
  function flip(step: number) {
    browse((index + step + covers.length) % covers.length)
  }
  const theme = preview ?? active
  const tint = theme ? accents[looks.indexOf(theme)] : undefined
  return (
    <section
      ref={root}
      className="brief showcase"
      data-cover={index}
      style={{ '--accent': tint } as CSSProperties}
      data-peek={!!preview}
    >
      <div className="panorama" aria-hidden="true">
        {covers.map((scene, i) => (
          <div
            key={scene.name}
            className={'panorama-shot ' + ['ice', 'warm', 'cool'][i]}
            data-active={index === i}
          />
        ))}
        <div className="brief-grid" />
      </div>
      <div className="lead">
        <h2>{source ? '想为这件商品拍什么场景？' : '今天，想创作什么？'}</h2>
        <div ref={container} className="brief-shell">
          <div className="brief-field">
            <div className="brief-input">
              {source && (
                <div className="brief-thumb">
                  <img src={source.url} alt={source.file.name} />
                  <button aria-label="移除商品图" onClick={remove}>
                    <X size={13} />
                  </button>
                </div>
              )}
              <textarea
                ref={editor}
                aria-label="场景描述"
                aria-controls={show ? 'scene-menu' : undefined}
                aria-haspopup="listbox"
                aria-activedescendant={show ? 'scene-' + cursor : undefined}
                rows={3}
                maxLength={500}
                placeholder={
                  preview ? preview.prompt : '描述你想要的画面，输入 / 选场景，@ 添加商品图'
                }
                value={prompt}
                onChange={(e) => {
                  edit(e.target.value)
                  toggle(false)
                }}
                onInput={(e) => {
                  const el = container.current?.querySelector('.brief-field')
                  if (
                    el?.animate &&
                    !window.matchMedia?.('(prefers-reduced-motion: reduce)').matches
                  ) {
                    const i = e.currentTarget.value.length % 22
                    el.animate(
                      [
                        { boxShadow: '0 0 0 1px #ffffff00' },
                        { boxShadow: '0 0 0 1px hsl(' + (206 + i * 1.8) + ' 89% 75% / .55)' },
                        { boxShadow: '0 0 0 1px #ffffff00' },
                      ],
                      { duration: 500, easing: 'ease-out' },
                    )
                  }
                }}
                onKeyDown={(e) => {
                  if (e.nativeEvent.isComposing || busy) return
                  if (show) {
                    if (e.key === 'Escape') {
                      e.preventDefault()
                      menu(false)
                      return
                    }
                    if (['ArrowDown', 'ArrowUp'].includes(e.key)) {
                      e.preventDefault()
                      move(
                        (i) => (i + (e.key === 'ArrowDown' ? 1 : -1) + looks.length) % looks.length,
                      )
                      return
                    }
                    if (e.key === 'Enter') {
                      e.preventDefault()
                      insert(looks[cursor].prompt)
                      return
                    }
                  }
                  if (e.key === 'Enter' && !e.shiftKey) {
                    e.preventDefault()
                    start()
                    return
                  }
                  if (e.ctrlKey || e.metaKey || e.altKey) return
                  if (
                    e.currentTarget.selectionStart > 0 &&
                    /[a-zA-Z0-9.:/]/.test(prompt[e.currentTarget.selectionStart - 1])
                  )
                    return
                  if (e.key === '/') {
                    e.preventDefault()
                    menu(true)
                  }
                  if (e.key === '@') {
                    e.preventDefault()
                    menu(false)
                    pick()
                  }
                }}
              />
            </div>
            <div className="brief-controls">
              <button className="brief-upload" onClick={pick} disabled={busy}>
                <ImagePlus size={18} />
                {source ? '替换图片' : '上传商品图'}
              </button>
              <button
                className="brief-look"
                aria-label="选择场景"
                aria-expanded={show}
                onClick={() => menu(!show)}
              >
                {active ? (
                  <span className="brief-swatch">
                    <Look scene={active} />
                  </span>
                ) : (
                  <Images size={17} />
                )}
                {active?.name || (prompt.startsWith(whiteBackdrop) ? '白底主图' : '场景')}
                <ChevronDown size={14} />
              </button>
              <label>
                <Ratio size={17} />
                <select
                  aria-label="画布比例"
                  value={ratio}
                  onChange={(e) => resize(e.target.value as Doc['ratio'])}
                >
                  {['1:1', '3:4', '9:16', '16:9'].map((v) => (
                    <option key={v}>{v}</option>
                  ))}
                </select>
                <ChevronDown size={14} />
              </label>
              <div className="grow" />
              {preview ? (
                <small className="brief-count" aria-live="polite">
                  {preview.name} · 预览
                </small>
              ) : (
                prompt.length > 0 && <small className="brief-count">{prompt.length} / 500</small>
              )}
              {undo && (
                <button
                  className="brief-undo"
                  title="恢复上一段描述"
                  aria-label="恢复上一段描述"
                  onClick={undo}
                >
                  <Undo2 size={16} />
                </button>
              )}
              {write && (
                <button
                  className="brief-write"
                  aria-label="商品文案"
                  title="撰写商品标题、卖点、描述与搜索词"
                  disabled={busy}
                  onClick={write}
                >
                  <FilePenLine size={17} />
                  <span>商品文案</span>
                </button>
              )}
              <button
                className="brief-trial"
                title={source ? '用这张商品图试拍，不计费' : '用示例免费试拍，也可更换图片'}
                aria-label="本机试拍"
                onClick={trial}
                disabled={busy}
              >
                <Camera size={17} />
                <span>本机试拍</span>
              </button>
              <button
                aria-label="开始创作"
                className="brief-go"
                title={source ? '进入画布 · Enter' : '选择商品图并进入画布'}
                disabled={busy}
                onClick={start}
              >
                <span>{busy ? '处理中' : '开始创作'}</span>
                <ArrowUp size={20} />
              </button>
            </div>
          </div>
          {dropping && (
            <div className="brief-drop">
              <ImagePlus size={32} />
              松开以添加一张商品图
            </div>
          )}
          {show && !dropping && (
            <div
              className="brief-menu"
              onKeyDown={(e) => {
                if (e.key === 'Escape') {
                  e.stopPropagation()
                  menu(false)
                  editor.current?.focus()
                }
              }}
            >
              <div className="menu-head">
                <strong>选择场景</strong>
                <small>↑ ↓ 选择　↵ 套用</small>
                <button aria-label="关闭场景" onClick={() => menu(false)}>
                  <X size={16} />
                </button>
              </div>
              <div id="scene-menu" role="listbox" aria-label="场景列表">
                {looks.map((s, i) => (
                  <button
                    role="option"
                    aria-selected={i === cursor}
                    id={'scene-' + i}
                    key={s.name}
                    className={cursor === i ? 'highlight' : ''}
                    onPointerMove={() => move(i)}
                    onClick={() => insert(s.prompt)}
                  >
                    <span className="brief-swatch">
                      <Look scene={s} />
                    </span>
                    <b>{s.name}</b>
                    <small className="truncate">{s.prompt}</small>
                    {s === active ? <Check size={16} /> : <ArrowUpRight size={16} />}
                  </button>
                ))}
              </div>
            </div>
          )}
        </div>
        {source && (
          <small className="brief-note">
            <Check size={14} />
            已添加商品图，可免费试拍，进入画布后再确认生成
          </small>
        )}
      </div>
      <div className="photo-actions" role="group" aria-label="场景示例">
        <button aria-label="上一张示例" onClick={() => flip(-1)}>
          <ChevronLeft size={17} />
        </button>
        <button className="take" onClick={() => insert(cover.prompt)} aria-live="polite">
          <span>{'使用' + cover.name}</span>
          <ArrowUpRight size={15} />
        </button>
        <button aria-label="下一张示例" onClick={() => flip(1)}>
          <ChevronRight size={17} />
        </button>
      </div>
    </section>
  )
}

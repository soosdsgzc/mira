import { useEffect, useRef, useState } from 'react'
import {
  Gift,
  BadgePercent,
  Boxes,
  Layers3,
  Aperture,
  PackageCheck,
  CircleHelp,
  FolderOpen,
  Frame,
  Grid2X2,
  Camera,
  House,
  Images,
  ImageUp,
  LayoutTemplate,
  ListChecks,
  Palette,
  PanelsTopLeft,
  PanelLeftClose,
  PanelLeftOpen,
  Pin,
  PinOff,
  Plus,
  ScanLine,
  ScanSearch,
  Wrench,
  SlidersHorizontal,
  type LucideIcon,
} from 'lucide-react'
import { BrandName, StudioMark } from './StudioMark'
import type { Studio } from './studio'

type RailMode = 'auto' | 'hidden' | 'pinned'
const key = 'mira.home.rail'
function preference(): RailMode {
  const value = localStorage.getItem(key)
  return value === 'hidden' || value === 'pinned' ? value : 'auto'
}
export function HomeRail({
  s,
  create,
  blocked,
}: {
  s: Studio
  create: () => void
  blocked: boolean
}) {
  const [mode, remember] = useState(preference)
  const [peek, show] = useState(false)
  const [narrow, compact] = useState(() => window.innerWidth < 960)
  const nav = useRef<HTMLElement>(null),
    wake = useRef<HTMLButtonElement>(null),
    brand = useRef<HTMLButtonElement>(null)
  const openTimer = useRef(0),
    closeTimer = useRef(0)
  const pinned = mode === 'pinned' && !narrow
  const hidden = mode === 'hidden'
  const expanded = !hidden && (pinned || peek)
  function clear() {
    window.clearTimeout(openTimer.current)
    window.clearTimeout(closeTimer.current)
  }
  function setMode(value: RailMode) {
    clear()
    remember(value)
    localStorage.setItem(key, value)
  }
  useEffect(() => {
    function resize() {
      compact(window.innerWidth < 960)
    }
    window.addEventListener('resize', resize)
    return () => {
      clear()
      window.removeEventListener('resize', resize)
    }
  }, [])
  useEffect(() => {
    if (!expanded || blocked) return
    function close(e: PointerEvent) {
      if (!pinned && !nav.current?.contains(e.target as Node)) {
        clear()
        show(false)
      }
    }
    function escape(e: KeyboardEvent) {
      if (
        e.key !== 'Escape' ||
        e.isComposing ||
        (pinned && !(e.target instanceof Node && nav.current?.contains(e.target))) ||
        e.target instanceof HTMLTextAreaElement ||
        e.target instanceof HTMLInputElement
      )
        return
      e.stopPropagation()
      if (pinned) setMode('auto')
      clear()
      brand.current?.focus({ preventScroll: true })
      show(false)
    }
    document.addEventListener('pointerdown', close)
    document.addEventListener('keydown', escape)
    return () => {
      document.removeEventListener('pointerdown', close)
      document.removeEventListener('keydown', escape)
    }
  }, [expanded, blocked, pinned])
  function item(
    Icon: LucideIcon,
    label: string,
    action: () => void,
    current = false,
    disabled = false,
  ) {
    return (
      <button
        className="rail-link"
        aria-current={current ? 'page' : undefined}
        aria-label={label}
        disabled={disabled || !!s.busy}
        onClick={() => {
          clear()
          show(false)
          action()
        }}
      >
        <i>
          <Icon size={19} />
          {label === '任务队列' && s.running && <em />}
        </i>
        <span>{label}</span>
      </button>
    )
  }
  const all = s.home === 'projects'
  return (
    <>
      <button
        hidden={!hidden}
        ref={wake}
        className="rail-wake"
        aria-label="显示侧栏"
        onClick={() => {
          setMode('auto')
          show(true)
          requestAnimationFrame(() => {
            if (nav.current?.dataset.expanded === 'true') brand.current?.focus()
          })
        }}
      >
        <PanelLeftOpen size={18} />
        <img src="/mira-lockup.svg" alt="映造" />
      </button>
      <aside
        ref={nav}
        className="hs-side"
        aria-label="功能侧栏"
        data-expanded={expanded}
        data-pinned={pinned}
        hidden={hidden}
        onPointerEnter={(e) => {
          if (e.pointerType === 'touch') return
          clear()
          openTimer.current = window.setTimeout(() => show(true), 85)
        }}
        onPointerLeave={() => {
          clear()
          closeTimer.current = window.setTimeout(() => {
            if (!nav.current?.querySelector(':focus-visible')) show(false)
          }, 165)
        }}
        onFocus={(e) => {
          if (e.target.matches(':focus-visible')) {
            clear()
            show(true)
          }
        }}
        onBlur={(e) => {
          if (
            !(e.relatedTarget instanceof Node && e.currentTarget.contains(e.relatedTarget)) &&
            !e.currentTarget.matches(':hover')
          )
            show(false)
        }}
      >
        <div className="rail-head">
          <button
            className="hs-brand"
            ref={brand}
            aria-label={narrow && !expanded ? '展开侧栏' : '创作首页'}
            onClick={() => {
              show(true)
              if (!narrow || expanded) s.showHome('start')
            }}
          >
            <StudioMark />
            <BrandName />
          </button>
          {!narrow && expanded && (
            <button
              className="rail-pin"
              aria-label={pinned ? '取消固定' : '固定侧栏'}
              title={pinned ? '取消固定' : '固定侧栏'}
              onClick={() => {
                setMode(pinned ? 'auto' : 'pinned')
                show(true)
              }}
            >
              {pinned ? <PinOff size={16} /> : <Pin size={16} />}
            </button>
          )}
        </div>
        <nav aria-label="工作空间">
          <button
            className="rail-link rail-new"
            aria-label="新建项目"
            disabled={!!s.busy}
            onClick={() => {
              clear()
              show(false)
              create()
            }}
          >
            <i>
              <Plus size={21} />
            </i>
            <span>新建项目</span>
          </button>
          {item(House, '首页', () => s.showHome('start'), !all)}
          {item(FolderOpen, '我的项目', () => s.showHome('projects'), all)}
          {item(Boxes, '查看商品中心', () => s.showWork({ view: 'catalog' }))}
          {item(Camera, '实景摄影棚', () => s.showWork({ view: 'loft' }))}
          {item(Gift, '活动创作台', () => s.showWork({ view:'event' }))}
          {item(Aperture, '系列出图', () => s.showWork({ view: 'launch', launchPane: 'series' }))}
          {item(Layers3, '批量上新', () => s.showWork({ view: 'launch' }))}
          {item(Grid2X2, '批量工作台', () => s.openBatch())}
          {item(ImageUp, '商品图还原', () => s.showWork({ view: 'repair' }))}
          {item(BadgePercent, '活动批量改图', () => s.showWork({ view: 'campaign' }))}
          {item(PackageCheck, '上架交付中心', () => s.showWork({ view: 'delivery' }))}
          {item(LayoutTemplate, '店铺样板', () => s.showWork({ view: 'templates' }))}
          {item(Wrench, '本机图片工具箱', () => s.showWork({ view: 'tools' }))}
          {item(ScanSearch, '分析商品资料', () => s.showWork({ view: 'analysis' }))}
          {item(ListChecks, '任务队列', () => s.setPage('queue'))}
          <hr />
          {item(PanelsTopLeft, s.data?.info.name || '精华液主图', () => s.setPage(null))}
          {item(Images, '项目素材', () => s.setPage('assets'))}
          {item(Frame, '当前画布排版', () => s.setPage('boards'), false, !s.selected)}
          {item(ScanLine, '当前画布修边', () => s.setPage('mask'), false, !s.selected)}
          {item(Palette, '管理品牌套件', () => s.openBatch('brand'))}
        </nav>
        <footer>
          {item(CircleHelp, '快捷键与帮助', () => s.setPage('help'))}
          {item(SlidersHorizontal, '模型与设备', () => s.setPage('models'))}
          {item(PanelLeftClose, '隐藏侧栏', () => {
            setMode('hidden')
            show(false)
            requestAnimationFrame(() => wake.current?.focus())
          })}
        </footer>
      </aside>
    </>
  )
}

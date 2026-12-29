import { invoke, isTauri } from '@tauri-apps/api/core'
import { createRoot } from 'react-dom/client'
import { useEffect, useState, useRef, lazy, Suspense } from 'react'
import {
  Check,
  ChevronDown,
  Cloud,
  Layers,
  Grid2X2,
  LayoutTemplate,
  LoaderCircle,
  PanelRight,
  Redo2,
  Undo2,
  Upload,
  WifiOff,
} from 'lucide-react'
import { api } from './api'
import {
  useStudio,
  type Startup,
  type CanvasEntry,
  type Studio,
  loadProject,
  startOnHome,
  rememberView,
  errMsg,
  shortcutContext,
} from './studio'
import { Button } from './ui'
import { Canvas, Composer, Tools } from './Canvas'
import { Home } from './Home'
import { Views } from './Views'
import { ActionDock } from './Layers'
import { ChatDock } from './Conversation'
import './style.css'
// Board previews use .print and .composed before the lazy editor is opened.
import './room.css'
import './design.css'
import './home.css'
import './assistant.css'
import { BrandName, StudioMark } from './StudioMark'

const DeskWindows = lazy(() => import('./DeskWindows'))
const LoftApp = lazy(() => import('./loft/LoftApp'))
const SaveTemplateDialog = lazy(() => import('./SaveTemplateDialog'))

function Header({ s, saveTemplate }: { s: Studio; saveTemplate: () => void }) {
  const model = s.service.model
  return (
    <header className="topbar row">
      <button
        className="brand row"
        aria-label="项目首页"
        title="项目首页"
        onClick={() => s.setPage('home')}
      >
        <StudioMark />
        <BrandName />
      </button>
      <i className="vr" />
      <Button
        label="打开项目"
        className="project-name"
        onClick={() => {
          s.setPage('home')
          s.showHome('projects')
        }}
      >
        <span className="truncate">{s.data?.info.name || '精华液主图'}</span>
        <ChevronDown size={16} />
      </Button>
      <button
        className="row status"
        disabled={!['未保存', '版本冲突'].includes(s.status)}
        onClick={() => (s.status === '未保存' ? s.writer.flush() : s.setPage('conflict'))}
      >
        {s.status === '保存中' ? (
          <LoaderCircle size={14} className="spin" />
        ) : s.status === '已保存' ? (
          <Check size={15} />
        ) : null}
        {s.status}
      </button>
      <div className="undo row">
        <Button
          icon={Undo2}
          label="撤销画布编辑 ⌘Z"
          disabled={!s.canUndo}
          onClick={() => s.undo()}
        />
        <Button
          icon={Redo2}
          label="重做画布编辑 ⇧⌘Z"
          disabled={!s.canRedo}
          onClick={() => s.undo(true)}
        />
      </div>
      <div className="grow" />
      {!s.inspector && (
        <Button icon={PanelRight} label="展开检查器" onClick={() => s.showInspector(true)} />
      )}
      <Button
        icon={s.offline ? WifiOff : Cloud}
        label="模型状态"
        onClick={() => s.setPage('models')}
      >
        <span>
          {s.offline
            ? '重连中'
            : model.mode === 'mock'
              ? '模拟模式'
              : model.mode === 'api'
                ? '云端模型'
                : '本地模型'}
        </span>
      </Button>
      <i className="vr" />
      <Button
        icon={Grid2X2}
        label="批量工作台"
        className="batch-trigger"
        onClick={() => s.setPage('batch')}
      >
        <span>批量</span>
      </Button>
      <Button
        icon={Layers}
        label="任务队列"
        className="queuebtn"
        onClick={() => s.setPage('queue')}
      >
        <span>队列</span>
        {s.running && <b>{Math.round(s.running.progress * 100)}%</b>}
      </Button>
      <Button
        icon={LayoutTemplate}
        label="存为样板"
        className="template-save"
        onClick={saveTemplate}
      >
        <span>存为样板</span>
      </Button>
      <Button
        icon={Upload}
        className="primary exportbtn"
        label="导出"
        onClick={() => s.setPage('export')}
      >
        <span>导出</span>
      </Button>
    </header>
  )
}

function Workspace(props: Startup) {
  const s = useStudio(props)
  useEffect(() => rememberView(!!s.home, s.demo), [s.home, s.demo])
  useEffect(() => {
    if (isTauri()) void invoke('window_ready')
  }, [])
  const [drag, setDrag] = useState(false)
  const [saveTpl, setSaveTpl] = useState(false)
  const [loftClosed, setLoftClosed] = useState(false)
  const depth = useRef(0)
  useEffect(() => {
    const resize = () => {
      if (window.innerWidth <= 900) s.showInspector(false)
    }
    window.addEventListener('resize', resize)
    const keys = (e: KeyboardEvent) => {
      if (s.page || s.work || e.isComposing || e.defaultPrevented) return
      const key = e.key.toLowerCase(),
        mod = e.metaKey || e.ctrlKey
      const focus = shortcutContext(e.target)
      if (mod && key === 'enter') {
        if (focus.control) return
        e.preventDefault()
        if (s.design.ids.length) s.design.finish()
        else s.send()
        return
      }
      if (mod && key === 'z') {
        if (focus.nativeUndo) return
        e.preventDefault()
        s.undo(e.shiftKey)
        return
      }
      if (focus.control) return
      const d = s.design
      if (d.ids.length) {
        if (key === 'escape') {
          d.finish(true)
          return
        }
        if (key === 'enter') {
          if (focus.interactive) return
          d.finish()
          return
        }
        if (mod && key === 'g') {
          e.preventDefault()
          d.group(e.shiftKey)
          return
        }
        if (mod && key === 'd') {
          e.preventDefault()
          d.clone()
          return
        }
        if (['backspace', 'delete'].includes(key)) {
          e.preventDefault()
          d.drop()
          return
        }
        if (key.startsWith('arrow')) {
          e.preventDefault()
          const step = e.shiftKey ? 10 : 1
          d.replace(
            d.chosen.map((l) => ({
              ...l,
              x: Math.min(
                1,
                Math.max(
                  0,
                  l.x +
                    ((key === 'arrowright' ? 1 : key === 'arrowleft' ? -1 : 0) * step) /
                      d.channel.width,
                ),
              ),
              y: Math.min(
                1,
                Math.max(
                  0,
                  l.y +
                    ((key === 'arrowdown' ? 1 : key === 'arrowup' ? -1 : 0) * step) /
                      d.channel.height,
                ),
              ),
            })),
            'nudge',
          )
          return
        }
      }
      if (key === 'escape') {
        s.showInspector(false)
        s.setTool('pick')
      }
      if (key === 'v') s.setTool('pick')
      if (key === 'h') s.setTool('hand')
      if (key === 'i') s.choose()
      if (key === 'c') s.setPage('compare')
      if (key === '1' || key === '2') s.design.select([], key === '1' ? 'a' : 'b')
      if (key === '?') s.setPage('help')
    }
    window.addEventListener('keydown', keys)
    return () => {
      window.removeEventListener('keydown', keys)
      window.removeEventListener('resize', resize)
    }
  }, [s])
  const upload = (
    <input
      type="file"
      hidden
      accept="image/png,image/jpeg,image/webp"
      ref={s.input}
      onChange={(e) => {
        const file = e.target.files?.[0]
        e.target.value = ''
        if (!file) return
        if (s.busy) {
          s.toastFor('正在处理中，请稍后再导入图片')
          return
        }
        s.add(file)
      }}
    />
  )
  const desk = s.work && (
    <Suspense
      fallback={
        <div role="status" className="drop">
          正在打开工作区…
        </div>
      }
    >
      <DeskWindows s={s} win={s.work} />
    </Suspense>
  )
  if (s.home) {
    const loftHome = !loftClosed && new URLSearchParams(location.search).get('home') === 'loft'
    return (
      <main className="studio-start">
        {upload}
        {loftHome && !s.work ? (
          <Suspense
            fallback={
              <div role="status" className="drop">
                正在打开实景摄影棚…
              </div>
            }
          >
            <LoftApp s={s} onLeave={() => setLoftClosed(true)} />
          </Suspense>
        ) : (
          <Home s={s} />
        )}
        {s.page !== 'home' && <Views s={s} />}
        {desk}
      </main>
    )
  }
  return (
    <main
      className={'workspace ' + (s.inspector ? 'with-inspector ' : '') + (drag ? 'dragging' : '')}
      onDragEnter={(e) => {
        if (s.page || s.work || s.busy) return
        if (e.dataTransfer.types.includes('Files')) {
          depth.current++
          setDrag(true)
        }
      }}
      onDragLeave={() => {
        if (--depth.current <= 0) setDrag(false)
      }}
      onDragOver={(e) => e.preventDefault()}
      onDrop={(e) => {
        e.preventDefault()
        depth.current = 0
        setDrag(false)
        if (s.page || s.work) return
        if (s.busy) {
          s.toastFor('正在处理中，请稍后再导入图片')
          return
        }
        if (e.dataTransfer.files[0]) s.add(e.dataTransfer.files[0], 'product')
      }}
    >
      {upload}
      <Header s={s} saveTemplate={() => setSaveTpl(true)} />
      <Canvas s={s} />
      <Tools s={s} />
      {s.design.ids.length ? (
        <ActionDock s={s} />
      ) : s.doc.chat ? (
        <ChatDock s={s} />
      ) : (
        <Composer s={s} />
      )}
      {s.offline && (
        <button className="banner" onClick={() => s.setPage('queue')}>
          连接中断，正在重新查询任务
        </button>
      )}
      {s.status === '版本冲突' && (
        <button className="banner" onClick={() => s.setPage('conflict')}>
          画布有更新 · 处理冲突
        </button>
      )}
      {s.page && <Views s={s} />}
      {desk}
      {s.toast && !s.page && (
        <div role="status" className="toast glass">
          {s.toast}
        </div>
      )}
      {drag && <div className="drop">松开以导入一张商品图</div>}
      {saveTpl && (
        <Suspense fallback={null}>
          <SaveTemplateDialog
            s={s}
            close={() => setSaveTpl(false)}
            onCreated={() => s.toastFor('已存为样板，可立即换商品')}
            onDone={(tpl) => {
              setSaveTpl(false)
              s.toastFor('已存为样板 · ' + tpl.name)
            }}
            onUse={(tpl) => {
              setSaveTpl(false)
              s.showWork({ view: 'templates', templateId: tpl.id })
            }}
          />
        </Suspense>
      )}
    </main>
  )
}
function App() {
  const [start, set] = useState<Startup>()
  const [error, fail] = useState('')
  async function open(id: string, startAtHome = false, entry?: CanvasEntry) {
    fail('')
    for (let i = 0; i < 45; i++) {
      try {
        const [service, projects, project] = await Promise.all([
          api.service(),
          api.projects(),
          loadProject(id),
        ])
        if (project.id) localStorage.setItem('studio.active', project.id)
        else if (!id || localStorage.getItem('studio.active') === id)
          localStorage.removeItem('studio.active')
        set({
          ...project,
          service,
          projects,
          open,
          startAtHome: project.missing || startAtHome,
          entry,
        })
        return
      } catch (e) {
        if (i === 44 || errMsg(e) !== '本机服务暂时无法连接') {
          fail(errMsg(e))
          return
        }
        await new Promise((done) => setTimeout(done, 400))
      }
    }
  }
  useEffect(() => {
    const id = localStorage.getItem('studio.active') || ''
    void open(id, startOnHome(id))
  }, [])
  if (error || !start)
    return (
      <div className="startup">
        <img src="/mark.svg" alt="映造 MIRA" />
        {error || '正在连接本机工作台…'}
        {error && (
          <div className="row">
            <button className="btn bevel" onClick={() => open('')}>
              打开示例
            </button>
            <button
              className="btn primary"
              onClick={() => open(localStorage.getItem('studio.active') || '')}
            >
              重新连接
            </button>
          </div>
        )}
      </div>
    )
  return <Workspace key={start.id} {...start} />
}
createRoot(document.querySelector('#root')!).render(<App />)

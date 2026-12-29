import { Trial } from './TrialWindow'
import { Proof } from './Proof'
import { lazy, Suspense, useState, type ReactNode } from 'react'
import {
  ArrowRight,
  Check,
  ChevronRight,
  Cloud,
  HardDrive,
  Images,
  Layers,
  LoaderCircle,
  Pause,
  Play,
  RefreshCw,
  Square,
  Upload,
} from 'lucide-react'
import { api, type Task } from './api'
import { active, fromAsset, names, samples } from './document'
import { Button, Modal, Photo, Select } from './ui'
import { Light } from './Inspector'
import type { Studio, Page } from './studio'
import './batch.css'
import './templates.css'

const EditorRoom = lazy(() =>
  import('./EditorRoom').then(({ EditorRoom }) => ({ default: EditorRoom })),
)
const Compare = lazy(() => import('./Output').then(({ Compare }) => ({ default: Compare })))
const ExportView = lazy(() =>
  import('./Output').then(({ ExportView }) => ({ default: ExportView })),
)
const Gallery = lazy(() => import('./Gallery').then(({ Gallery }) => ({ default: Gallery })))
const BatchStudio = lazy(() =>
  import('./BatchStudio').then(({ BatchStudio }) => ({ default: BatchStudio })),
)

type Props = { s: Studio }
const titles: Record<NonNullable<Page>, string> = {
  home: '项目',
  queue: '任务队列',
  batch: '批量工作台',
  models: '模型与设备',
  compare: '版本对比',
  export: '多尺寸导出',
  assets: '项目素材',
  settings: 'AI 创作设置',
  help: '快捷键与帮助',
  rename: '重命名项目',
  text: '文案图层',
  confirm: '请确认',
  mask: '主体修边',
  paint: '局部重绘',
  boards: '画板排版',
  conflict: '画布版本冲突',
  proof: '商品保真 · 细节核对',
  scene: '智能换景',
  trial: '本机试拍',
  gallery: '沉浸选稿',
}
function Models({ s }: Props) {
  const { model, device, spending } = s.service
  const mock = model.mode === 'mock'
  return (
    <>
      <div className="info row">
        <Cloud size={28} />
        <div className="grow">
          <h3>{mock ? '模拟模式' : model.mode === 'api' ? '云端模型' : '本地模型'}</h3>
          <p>
            {mock
              ? '用商品原图和预设布景在本机合成。模拟生成带 MOCK 标记，不发送素材、不计费。首页的「本机试拍」可直接调整构图。'
              : '调用前将单独确认需要发送的图像和提示词。'}
          </p>
        </div>
        <span className="ice">{model.ready ? '可用' : '未就绪'}</span>
      </div>
      {!model.ready &&
        model.blocked_reasons.map((t) => (
          <p className="warn" key={t}>
            {t}
          </p>
        ))}
      {!mock &&
        Object.entries(model.api_models)
          .filter(([, v]) => v)
          .map(([k, v]) => (
            <div className="entry row" key={k}>
              {k}
              <span className="grow" />
              {v}
            </div>
          ))}
      <div className="row sub">
        <HardDrive size={20} />
        <h3>本机设备</h3>
      </div>
      <div className="entry row">
        {device.chip}
        <div className="grow" />
        {device.total_memory_gb.toFixed(0)} GB 内存
      </div>
      <div className="entry row">
        可用磁盘
        <div className="grow" />
        {device.disk_free_gb.toFixed(1)} GB
      </div>
      <h3 className="sub">本月用量</h3>
      <div className="entry row">
        本机估算
        <div className="grow" />
        {spending ? '¥ ' + spending.spent_cny.toFixed(4) : '暂不可用'}
      </div>
      {spending && !mock && (
        <div className="entry row">
          本机估算上限
          <div className="grow" />
          {spending.budget_cny ? '¥ ' + spending.budget_cny : '未限制'}
        </div>
      )}
      {spending && (
        <p>
          图像 {spending.counts.image_units} 张 · 视觉分析 {spending.counts.vlm_calls}{' '}
          次。仅统计本工作区。实际费用以服务商账单为准。
        </p>
      )}
      <footer>
        <button className="btn bevel" onClick={() => s.setPage('queue')}>
          查看队列
          <ChevronRight size={16} />
        </button>
      </footer>
    </>
  )
}
const statuses: Record<string, string> = {
  queued: '排队中',
  running: '进行中',
  paused: '已暂停',
  succeeded: '已完成',
  failed: '失败',
  canceling: '正在取消',
  canceled: '已取消',
  pending: '待处理',
  skipped: '已跳过',
}
export function taskStatus(t: Task) {
  return t.pause_requested && t.status === 'running'
    ? '正在暂停'
    : statuses[t.status] || '正在确认状态'
}
function Queue({ s }: Props) {
  const [all, set] = useState(true)
  const list = all ? s.tasks : s.tasks.filter((t) => active(t) || t.status === 'paused')
  return (
    <>
      <div className="row filters">
        <div className="segment row bevel">
          <button aria-pressed={all} onClick={() => set(true)}>
            全部
          </button>
          <button aria-pressed={!all} onClick={() => set(false)}>
            待完成
          </button>
        </div>
        <span className="grow" />
        <small>{s.offline ? '正在重连' : s.data?.info.name || '精华液主图 · 示例'}</small>
      </div>
      {!list.length && (
        <div className="blank">
          <Layers />
          <h3>{all ? '还没有任务' : '没有待完成的任务'}</h3>
          <p>提交生成后，可以在这里查看每一步的进度。</p>
          <button className="btn bevel" onClick={s.close}>
            返回画布
          </button>
        </div>
      )}
      {list.map((t) => {
        const v = t.steps
          .flatMap((step) => String(step.output?.version_id || ''))
          .reverse()
          .find(Boolean)
        const pic = s.history.find((p) => p.id === v)
        const prompt = t.steps[0]?.output?.prompt_zh
        const go = (action: string) => s.command(t, action)
        const img = s.data?.assets.find((a) => a.id === t.payload.asset_id)
        return (
          <article className="job" key={t.id}>
            <div className="row">
              {(pic || img) && <Photo pic={pic ?? fromAsset(img!)} />}
              <div className="grow">
                <h3>{names[t.type] || t.type}</h3>
                <small>
                  {new Date(t.created_at).toLocaleTimeString()} · {taskStatus(t)} ·{' '}
                  {Math.round(t.progress * 100)}%
                </small>
              </div>
              {(t.status === 'running' || t.status === 'queued') && (
                <Button
                  icon={Pause}
                  label="暂停任务"
                  disabled={s.busy || t.pause_requested}
                  onClick={() => go('pause')}
                />
              )}
              {t.status === 'paused' && (
                <Button icon={Play} label="继续任务" disabled={s.busy} onClick={() => go('resume')}>
                  继续
                </Button>
              )}
              {['queued', 'running', 'paused'].includes(t.status) && (
                <Button
                  icon={Square}
                  label="取消当前任务"
                  disabled={s.busy}
                  onClick={() => go('cancel')}
                />
              )}
              {t.status === 'failed' && (
                <Button
                  icon={RefreshCw}
                  label="重试任务"
                  disabled={s.busy}
                  onClick={() => go('retry')}
                >
                  重试
                </Button>
              )}
              {pic && (
                <Button
                  icon={ArrowRight}
                  label="查看结果"
                  disabled={s.busy}
                  onClick={() => {
                    s.preview(pic)
                    s.close()
                  }}
                >
                  查看
                </Button>
              )}
            </div>
            <progress value={t.progress} max={1} />
            <div className="row steps">
              {t.steps.map((step, i) => (
                <small title={statuses[step.status]} key={i} className={'row ' + step.status}>
                  {step.status === 'succeeded' ? (
                    <Check size={13} />
                  ) : step.status === 'running' ? (
                    <LoaderCircle size={13} className="spin" />
                  ) : (
                    i + 1
                  )}
                  {names[step.tool_name] || step.tool_name}
                </small>
              ))}
            </div>
            {t.error_message && <p className="warn">{t.error_message}</p>}
            {typeof prompt === 'string' && (
              <details>
                <summary>查看识图提示词</summary>
                <p>{prompt}</p>
                <button
                  className="btn bevel"
                  disabled={s.busy}
                  onClick={() => {
                    s.edit({ prompt })
                    s.close()
                  }}
                >
                  填入创作栏
                </button>
              </details>
            )}
          </article>
        )
      })}
    </>
  )
}
function Assets({ s }: Props) {
  return (
    <>
      <div className="row filters">
        <Button icon={Upload} label="导入原图" className="bevel" onClick={() => s.choose()}>
          导入原图
        </Button>
        <button className="btn bevel" onClick={() => s.choose('reference')}>
          上传参考图
        </button>
        <button
          className="btn bevel"
          onClick={() => s.showWork({ view: 'templates', cross: true })}
        >
          <Images size={16} />
          跨项目选图
        </button>
        {s.refAsset && (
          <button className="btn" onClick={() => s.edit({ ref: '' })}>
            移除参考
          </button>
        )}
      </div>
      {s.demo && <p>选择画布上的示例，点击生成时会单独创建项目。</p>}
      <div className="gallery">
        {s.demo
          ? [samples[1], samples[3]].map((p, i) => (
              <button
                key={p.id}
                className="project"
                onClick={() => {
                  s.edit({ selected: i ? 'b' : 'a', right: samples[3].id })
                  s.close()
                }}
              >
                <div className="cover">
                  <Photo pic={p} />
                </div>
                {p.name}
              </button>
            ))
          : s.data?.assets.map((asset) => (
              <div key={asset.id} className="project">
                <div className="cover">
                  <Photo pic={fromAsset(asset)} />
                </div>
                <strong>{asset.original_filename}</strong>
                <small>
                  {asset.width} × {asset.height}
                </small>
                <div className="row">
                  <button
                    className="btn bevel"
                    disabled={asset.id === s.asset?.id}
                    onClick={() => s.useAsset(asset)}
                  >
                    {asset.id === s.asset?.id ? '原图' : '用作原图'}
                  </button>
                  <button
                    className="btn"
                    disabled={asset.id === s.asset?.id || asset.id === s.doc.ref}
                    onClick={() => s.useAsset(asset, true)}
                  >
                    {asset.id === s.doc.ref ? '参考图' : '设为参考'}
                  </button>
                </div>
              </div>
            ))}
      </div>
    </>
  )
}
function Editor({ s }: Props) {
  const rename = s.page === 'rename'
  const [text, set] = useState(rename ? s.data?.info.name || '' : s.textLayer?.text_content || '')
  if (s.demo)
    return (
      <div className="blank">
        <p>文案需要保存到本机项目。可以先导入商品，或用示例生成一版。</p>
        <button className="btn bevel" onClick={() => s.setPage('home')}>
          打开项目
        </button>
      </div>
    )
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault()
        s.act(async () => {
          if (rename) await api.rename(s.id, text.trim())
          else
            await api.layer(
              s.id,
              { name: '文案', layer_type: 'text', text_content: text.trim() },
              s.textLayer?.id,
            )
          await s.refresh()
          s.close()
        })
      }}
    >
      {!rename && <p>文案随画板导出，可在排版时隐藏。所有文字层都会经过检查。</p>}
      <input
        placeholder={rename ? '输入项目名' : '输入画布文案'}
        maxLength={rename ? 200 : 2000}
        value={text}
        onChange={(e) => set(e.target.value)}
      />
      <footer>
        <button className="btn primary" disabled={!text.trim() || s.busy}>
          保存
        </button>
      </footer>
    </form>
  )
}
function Content({ s }: Props): ReactNode {
  const { page, confirm: q, doc, edit } = s
  switch (page) {
    case 'assets':
      return <Assets s={s} />
    case 'models':
      return <Models s={s} />
    case 'queue':
      return <Queue s={s} />
    case 'compare':
      return <Compare s={s} />
    case 'export':
      return <ExportView s={s} />
    case 'text':
    case 'rename':
      return <Editor s={s} />
    case 'settings':
      return (
        <>
          <Light s={s} />
          <div className="row entry">
            超分目标
            <div className="grow" />
            <Select
              value={doc.upscale}
              label="超分目标"
              items={[
                ['2K', '2K'],
                ['4K', '4K'],
              ]}
              change={(v) => edit({ upscale: v as '2K' | '4K' })}
            />
          </div>
          <p>
            在修边和重绘中用 [ 和 ] 调整笔径，按 ⌘Z
            撤销。画板导出会合成已启用的光影、透明度和文字，辅助线仅用于预览。
          </p>
          <footer>
            <button className="btn primary" onClick={s.close}>
              回到画布
            </button>
          </footer>
        </>
      )
    case 'help':
      return (
        <>
          {[
            ['选择图片 / 平移', 'V / H'],
            ['切换 A / B', '1 / 2'],
            ['游览画布 / 缩放', '滚动 / 双指捏合'],
            ['导入 / 对比', 'I / C'],
            ['撤销 / 重做画布编辑', '⌘ Z / ⇧ ⌘ Z'],
            ['生成或提交对话', '⌘ ↵'],
            ['加选、编组、解组', 'Shift 点击 / ⌘ G / ⇧ ⌘ G'],
            ['复制、移动、完成、取消', '⌘ D / 方向键 / 回车 / Esc'],
            ['收起面板或关闭弹窗', 'Esc'],
          ].map(([k, v]) => (
            <div className="row entry" key={k}>
              {k}
              <div className="grow" />
              <kbd>{v}</kbd>
            </div>
          ))}
          <p>拖动检查器顶部可移动，双击把手可复位。拖入一张图可直接导入。</p>
        </>
      )
    case 'gallery':
      return s.selected ? (
        <Suspense fallback={<p role="status">正在载入选稿预览…</p>}>
          <Gallery s={s} />
        </Suspense>
      ) : (
        <p>请先导入商品图。</p>
      )
    case 'proof':
    case 'scene':
      return s.selected ? <Proof s={s} /> : <p>请先导入商品图。</p>
    case 'mask':
    case 'paint':
    case 'boards':
      return <EditorRoom s={s} />
    case 'conflict':
      return (
        <>
          <p>另一个窗口保存了新版本。本机仍保留你的草稿。请选择要继续使用的画布布局。</p>
          <footer>
            <button
              className="btn bevel"
              disabled={s.busy}
              onClick={() =>
                s.act(async () => {
                  await s.resolveConflict(false)
                  s.design.finish()
                  s.close()
                })
              }
            >
              载入服务端版本
            </button>
            <button
              className="btn primary"
              disabled={s.busy}
              onClick={() =>
                s.act(async () => {
                  await s.resolveConflict(true)
                  if (s.writer.status === '已保存') s.close()
                  else
                    s.toastFor(
                      s.writer.status === '版本冲突'
                        ? '已有新的版本，请重新核对'
                        : '保存未完成，本机草稿已保留，请稍后重试',
                    )
                })
              }
            >
              用本机草稿覆盖
            </button>
          </footer>
        </>
      )
    case 'confirm':
      return (
        q && (
          <>
            <p>{q.detail}</p>
            <footer>
              <button className="btn bevel" disabled={s.busy} onClick={s.close}>
                返回
              </button>
              <button className="btn primary" disabled={s.busy} onClick={() => s.act(q.run)}>
                {q.accept}
              </button>
            </footer>
          </>
        )
      )
  }
}
export function Views({ s }: Props) {
  if (!s.page) return null
  if (s.page === 'trial' && s.asset) {
    const meta = s.selected?.version?.meta
    const source = s.data?.assets.find((a) => a.id === meta?.source_asset_id) ?? s.asset
    return (
      <Trial
        channels={s.service.channels}
        ratio={s.design.ratio}
        prompt={s.doc.prompt}
        asset={source}
        initial={meta?.trial}
        busy={s.busy}
        close={s.close}
        accept={s.reviseTrial}
      />
    )
  }
  if (s.page === 'batch')
    return (
      <Suspense
        fallback={
          <Modal title={titles.batch} close={s.close}>
            <p role="status">正在载入批量工作台…</p>
          </Modal>
        }
      >
        <BatchStudio s={s} />
      </Suspense>
    )
  return (
    <Modal
      title={s.page === 'confirm' ? s.confirm!.title : titles[s.page]}
      close={s.close}
      kind={
        ['mask', 'paint', 'boards'].includes(s.page)
          ? 'editor-room'
          : s.page === 'gallery'
            ? 'immersive'
            : s.page
      }
      back={!s.busy}
    >
      <Suspense fallback={<p role="status">正在载入工具…</p>}>
        <Content s={s} />
      </Suspense>
      {s.toast && (
        <div className="notice" role="status">
          {s.toast}
        </div>
      )}
    </Modal>
  )
}

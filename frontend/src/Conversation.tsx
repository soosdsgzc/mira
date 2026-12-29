import { useEffect, useRef } from 'react'
import {
  ArrowUp,
  ArrowUpRight,
  Camera,
  GalleryHorizontalEnd,
  PanelsTopLeft,
  Image,
  Plus,
  Scan,
  ShieldCheck,
  Check,
  MessageCircle,
  ChevronDown,
  Undo2,
} from 'lucide-react'
import { Button, Photo, Range } from './ui'
import { fromAsset } from './document'
import type { Studio } from './studio'
import type { Version } from './api'
import { ratios, type Side } from './design'
import { suggestTone } from './layout'
import { StudioMark } from './StudioMark'
import { ToneLooks } from './ToneLooks'
import type { Artwork } from './Artwork'

export function creationHint(
  version: Pick<Version, 'kind' | 'meta'> | undefined,
  running: boolean,
  hasScene: boolean,
  hasRegion: boolean,
) {
  if (running) return '任务已提交，可以在队列中查看进度。'
  if (hasRegion) return '正在引用选区 01。在下方描述想改动的细节。'
  if (version?.kind === 'trial') return '原图保留在画板 A。可以继续调整布景，也可以直接排版、导出。'
  if (version?.meta?.mock) return '这是带 MOCK 标记的本机模拟图。可以试调光影、核对版式或导出。'
  if (version) return '可以对比原图，核对包装文字和商品轮廓。满意后直接导出。'
  if (hasScene) return '场景描述已带入画布。确认构图后，点击下方「生成」。'
  return '想怎么调整这张图？可以先试试光影，再决定是否应用。'
}
export function ChatDock({ s }: { s: Studio }) {
  const d = s.design,
    t = d.draft
  const pic = [s.a, s.b, ...s.history, ...(s.data?.assets.map(fromAsset) || [])].find(
    (o) => o?.id === t.id,
  )
  const bound = t.local ? '选区 01' : pic?.name === '水影' ? '水面背景' : (pic?.name ?? '当前画板')
  const local = suggestTone(t.prompt, d.tone, t.local)
  return (
    <section className="composer glass assistant-dock">
      <div className="prompt row">
        <StudioMark />
        <label className="target row">
          {pic && <Photo pic={pic} />}
          <span className="row bevel">
            @<span className="truncate">{bound}</span>
            <ChevronDown size={14} />
            <select
              aria-label="指定对话画板"
              value=""
              onChange={(ev) => {
                const side = ev.target.value as Side
                const target = side === 'a' ? s.a : s.b
                if (!target) return
                d.select([], side)
                s.edit(
                  {
                    draft: {
                      id: target.id,
                      ratio: ratios(s.doc)[side],
                      side,
                      local: false,
                      prompt: t.prompt,
                    },
                  },
                  'silent',
                )
                s.inspect(2)
              }}
            >
              <option value="" disabled>
                指定画板
              </option>
              {s.a && (
                <option value="a">
                  A · {s.a.name} · {ratios(s.doc).a}
                </option>
              )}
              {s.b && (
                <option value="b">
                  B · {s.b.name} · {ratios(s.doc).b}
                </option>
              )}
            </select>
          </span>
        </label>
        <i className="vr" />
        <textarea
          aria-label="对话要求"
          placeholder="继续描述想改的地方…"
          rows={1}
          maxLength={2000}
          value={t.prompt}
          onChange={(e) => d.updateDraft(e.target.value)}
          onKeyDown={(e) => {
            if (
              e.key !== 'Enter' ||
              e.nativeEvent.isComposing ||
              e.shiftKey ||
              e.altKey
            )
              return
            e.preventDefault()
            e.stopPropagation()
            if (!s.busy) s.send()
          }}
        />
      </div>
      <div className="compose-actions row">
        <Button icon={Plus} className="bevel add" label="添加商品图" onClick={() => s.choose()} />
        <Button
          icon={s.refAsset ? undefined : Image}
          label="参考图"
          className="bevel reference"
          onClick={() => (s.refAsset ? s.setPage('assets') : s.choose('reference'))}
        >
          {s.refAsset && <Photo pic={fromAsset(s.refAsset)} />}
          <span>参考图</span>
        </Button>
        <Button
          icon={Scan}
          label="圈选局部"
          className="bevel"
          active={t.local}
          onClick={() => {
            d.updateDraft(t.prompt, !t.local, true)
            if (!t.local) s.setPage('paint')
          }}
        >
          {t.local ? '取消圈选' : '圈选'}
        </Button>
        <Button
          icon={MessageCircle}
          label="展开 AI 对话"
          className="bevel"
          onClick={() => s.inspect(2)}
        >
          AI 对话
        </Button>
        <Button label="切换到单图生成" onClick={() => s.edit({ chat: false }, 'silent')}>
          生成
        </Button>
        <div className="grow" />
        <Button
          label={
            s.running ? '查看进度' : s.doc.preview ? '查看调整' : local ? '预览调整' : '提交对话'
          }
          icon={ArrowUp}
          className="primary generate"
          disabled={s.busy || (!s.running && !s.doc.preview && !t.prompt.trim())}
          onClick={s.doc.preview && !s.running ? () => s.inspect(2) : s.send}
        >
          {s.running ? '进度' : s.doc.preview ? '查看调整' : local ? '预览调整' : '发送'}
        </Button>
      </div>
    </section>
  )
}
export function Chat({ s, art }: { s: Studio; art: Artwork }) {
  const d = s.design,
    e = d.edition,
    p = d.preview,
    log = e.log
  const end = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (log.length || p) end.current?.scrollIntoView?.({ block: 'nearest' })
  }, [log.length, !!p, d.id, d.side])
  function hold(value: boolean) {
    d.compare(value)
  }
  function cancel() {
    s.edit({ preview: undefined }, 'silent')
    hold(false)
  }
  const selected = s.selected
  if (!selected)
    return (
      <Button icon={Plus} label="导入商品图" onClick={() => s.choose()}>
        导入商品图
      </Button>
    )
  return (
    <div className="thread">
      <div className="row binding">
        <Photo pic={selected} />
        <div className="grow min-w-0">
          <strong className="truncate block">{selected.name}</strong>
          <small>
            画板 {d.side.toUpperCase()} · {d.ratio}
          </small>
        </div>
        <Button small label="版本对比" onClick={() => s.setPage('compare')}>
          对比
        </Button>
      </div>
      {s.refAsset && (
        <div className="row">
          <Photo pic={fromAsset(s.refAsset)} />
          <small className="truncate grow">参考 · {s.refAsset.original_filename}</small>
          <Button small label="移除本次参考图" onClick={() => s.edit({ ref: '' })}>
            移除
          </Button>
        </div>
      )}
      {!log.length && !s.doc.preview && (
        <>
          <div className="assistant-greeting">
            <div className="row">
              <StudioMark />
              <strong>映造助手</strong>
            </div>
            <p>
              {creationHint(
                selected.version,
                !!s.running,
                !s.doc.chat && !!s.doc.prompt,
                !!(d.matches && d.draft.local),
              )}
            </p>
            <small className="row">
              <ShieldCheck size={15} />
              {e.protect ? '保护商品与独立文字' : '已解除主体保护'}
            </small>
          </div>
          <div className="row tone-heading">
            <strong>光影试调</strong>
            <small>本机预览</small>
          </div>
          <ToneLooks s={s} art={art} />
          <div className="assistant-ideas">
            {s.asset && !s.demo && (
              <button onClick={() => s.setPage('trial')}>
                <Camera size={17} />
                {selected.version?.kind === 'trial' ? '调整试拍布景' : '用原图本机试拍'}
                <ArrowUpRight size={15} />
              </button>
            )}
            <button onClick={() => s.setPage('gallery')}>
              <GalleryHorizontalEnd size={17} />
              试试三种排版
              <ArrowUpRight size={15} />
            </button>
            <button onClick={() => s.setPage('boards')}>
              <PanelsTopLeft size={17} />
              适配其他画幅
              <ArrowUpRight size={15} />
            </button>
            <button
              onClick={() => {
                d.updateDraft(d.draft.prompt, true, true)
                s.setPage('paint')
              }}
            >
              <Scan size={17} />
              圈选一处细节
              <ArrowUpRight size={15} />
            </button>
            {!s.demo && (
              <button onClick={() => d.updateDraft('换成深蓝色的水面', false, true)}>
                <Image size={17} />
                换成深蓝色的水面
                <ArrowUpRight size={15} />
              </button>
            )}
          </div>
        </>
      )}
      {log.map((entry, i) => {
        const job = s.tasks.find((t) => t.id === entry.task)
        const version =
          entry.candidate ?? job?.steps.find((step) => step.output?.version_id)?.output?.version_id
        const pic = s.history.find((h) => h.id === version)
        return (
          <div key={i} className="turn">
            <div className="bubble">{entry.prompt}</div>
            <div className="row">
              <StudioMark />
              <strong>映造助手</strong>
              <small>{entry.ratio}</small>
            </div>
            <p>{entry.reply}</p>
            {entry.tone && (
              <Button
                small
                icon={Undo2}
                label="从该次调光继续"
                onClick={() => {
                  if (entry.ratio !== d.ratio) d.setRatio(entry.ratio)
                  s.edit(
                    {
                      preview: {
                        id: d.id,
                        side: d.side,
                        ratio: entry.ratio,
                        tone: entry.tone!,
                        prompt: entry.prompt,
                      },
                    },
                    'silent',
                  )
                }}
              >
                从此版继续
              </Button>
            )}
            {pic ? (
              <div className="row">
                <Photo pic={pic} />
                <Button
                  small
                  label="预览这张候选"
                  onClick={() => {
                    s.inspectCandidate(pic.id, entry.local)
                  }}
                >
                  查看合成
                </Button>
                <Button
                  small
                  label="以该版本继续创作"
                  onClick={() => {
                    s.preview(pic)
                    s.edit({ draft: undefined }, 'silent')
                  }}
                >
                  继续创作
                </Button>
              </div>
            ) : (
              entry.task && (
                <button className="btn bevel" onClick={() => s.setPage('queue')}>
                  {job?.status === 'failed'
                    ? '失败 · 查看队列'
                    : job?.status === 'canceled'
                      ? '已取消'
                      : job
                        ? '查看任务 ' + Math.round(job.progress * 100) + '%'
                        : '刷新任务'}
                </button>
              )
            )}
          </div>
        )
      })}
      {s.doc.preview && !p && (
        <button className="btn bevel" onClick={cancel}>
          放弃另一张画板的预览
        </button>
      )}
      {!d.matches && d.draft.prompt && (
        <button className="btn bevel" onClick={() => d.updateDraft(d.draft.prompt, false, true)}>
          将草稿改为引用当前画板
        </button>
      )}
      {p && (
        <>
          <div className="bubble">{p.prompt}</div>
          <div className="row">
            <StudioMark />
            <strong>映造助手</strong>
          </div>
          <p>
            {p.tone.local ? '只调选区 01' : '调整画面高光'}，
            {e.protect ? '保留蒙版内商品与独立文字。' : '商品保护已关闭。'}
          </p>
          <div className="adjust bevel">
            <strong>本机预览</strong>
            <label className="range">
              <span>高光</span>
              <input
                aria-label="高光"
                min={-100}
                max={100}
                type="range"
                value={p.tone.high}
                style={{
                  background: `linear-gradient(to right,var(--blue) ${(p.tone.high + 100) / 2}%,var(--line) ${(p.tone.high + 100) / 2}%)`,
                }}
                onChange={(ev) =>
                  s.edit(
                    { preview: { ...p, tone: { ...p.tone, high: +ev.target.value } } },
                    'silent',
                  )
                }
              />
              <output className="bevel">{p.tone.high}%</output>
            </label>
            <Range
              label="柔和度"
              value={Math.round(p.tone.soft * 100)}
              change={(v) =>
                s.edit({ preview: { ...p, tone: { ...p.tone, soft: v / 100 } } }, 'silent')
              }
            />
            <div className="row">
              <ShieldCheck size={15} />
              {e.protect ? '商品与文字已锁定' : '未锁定商品'}
            </div>
          </div>
          <button
            className="btn bevel"
            onPointerDown={(ev) => {
              ev.currentTarget.setPointerCapture(ev.pointerId)
              hold(true)
            }}
            onLostPointerCapture={() => hold(false)}
            onKeyDown={(ev) => {
              if (ev.key === ' ') hold(true)
            }}
            onKeyUp={() => hold(false)}
            onBlur={() => hold(false)}
          >
            按住看原图
          </button>
          <div className="row">
            <Button label="取消调光" className="bevel grow" onClick={cancel}>
              取消
            </Button>
            <Button label="应用调整" className="primary grow" icon={Check} onClick={d.apply}>
              应用调整
            </Button>
          </div>
        </>
      )}
      {!s.doc.chat && (
        <Button
          label="开始对话"
          className="primary"
          onClick={() => (d.draft.prompt ? s.inspect(2) : d.updateDraft(s.doc.prompt, false, true))}
        >
          开始对话
        </Button>
      )}
      {s.demo && !p && <small>内置示例仅支持本机调整</small>}
      <div ref={end} />
    </div>
  )
}

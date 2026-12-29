import { useRef, useState, type PointerEvent } from 'react'
import {
  Camera,
  Check,
  ChevronDown,
  ChevronRight,
  Eye,
  EyeOff,
  Folder,
  LockKeyhole,
  Plus,
  RotateCcw,
  Sun,
  UnlockKeyhole,
} from 'lucide-react'
import { ObjectList, Properties, Shortcuts } from './Layers'
import { Chat } from './Conversation'
import type { Artwork } from './Artwork'
import { Protection } from './Proof'
import type { Ratio } from './layout'
import { api, type Layer } from './api'
import { clamp, labelDirection, light, origin, type Doc } from './document'
import type { Studio } from './studio'
import { Button, Photo, Range, Select } from './ui'

export function Light({ s }: { s: Studio }) {
  const { lightSettings: doc, adjustLight: edit } = s.design
  const turn = (e: PointerEvent) => {
    const box = e.currentTarget.getBoundingClientRect()
    const angle =
      Math.round(
        (Math.atan2(e.clientY - box.y - box.height / 2, e.clientX - box.x - box.width / 2) * 180) /
          Math.PI +
          450,
      ) % 360
    edit({ angle, previewLight: true }, 'angle')
  }
  return (
    <div className="light row">
      <div
        className="dial"
        title={'光源方向 · ' + labelDirection(doc.angle)}
        role="slider"
        tabIndex={0}
        aria-label="光源方向"
        aria-valuemin={0}
        aria-valuemax={359}
        aria-valuenow={doc.angle}
        aria-valuetext={labelDirection(doc.angle)}
        style={{ transform: 'rotate(' + doc.angle + 'deg)' }}
        onPointerDown={(e) => {
          e.currentTarget.setPointerCapture(e.pointerId)
          turn(e)
        }}
        onPointerMove={(e) => {
          if (e.currentTarget.hasPointerCapture(e.pointerId)) turn(e)
        }}
        onKeyDown={(e) => {
          if (e.nativeEvent.isComposing) return
          if (e.key.startsWith('Arrow')) {
            e.preventDefault()
            e.stopPropagation()
            edit({
              angle: (doc.angle + (['ArrowRight', 'ArrowUp'].includes(e.key) ? 375 : 345)) % 360,
              previewLight: true,
            })
          }
        }}
      >
        <span />
        <b />
      </div>
      <div className="grow space-y-3">
        <Range
          value={doc.power}
          label="强度"
          change={(power) => edit({ power, previewLight: true }, 'power')}
        />
        <Range
          value={doc.soft}
          label="柔和度"
          change={(soft) => edit({ soft, previewLight: true }, 'soft')}
        />
      </div>
    </div>
  )
}
function Layers({ s }: { s: Studio }) {
  const { doc, edit, selected, demo } = s
  const [active, set] = useState('b')
  const side = s.design.side
  const toggle = (key: string) =>
    edit({
      hidden: doc.hidden.includes(key) ? doc.hidden.filter((v) => v !== key) : [...doc.hidden, key],
    })
  const layer = (key: string, label: string, locked = false, real?: Layer) => {
    const visible = real ? real.visible : !doc.hidden.includes(key)
    const patch = (body: Partial<Layer>) =>
      s.act(async () => {
        await api.layer(s.id, body, key)
        await s.refresh()
      })
    return (
      <div
        className={
          'layer row ' + (active === key || (!demo && key === side && !real) ? 'focus' : '')
        }
        key={key}
      >
        <Button
          icon={visible ? Eye : EyeOff}
          label={(visible ? '隐藏' : '显示') + label}
          onClick={() => (real ? patch({ visible: !visible }) : toggle(key))}
        />
        <button
          className="row grow min-w-0"
          onClick={() => {
            set(key)
            if (real?.mask_url) s.setPage('mask', real)
            if (real?.layer_type === 'text') {
              if (real.locked) s.toastFor('请先解锁文案')
              else s.setPage('text', real)
            }
            if (key === 'light') s.design.adjustLight({ previewLight: true })
          }}
        >
          {selected && (
            <Photo
              pic={real?.mask_url ? { ...selected, side: undefined, url: real.mask_url } : selected}
              className={key === 'subject' ? 'subject' : key === 'light' ? 'shadow' : ''}
            />
          )}
          <span className="truncate">{label}</span>
        </button>
        {real && real.layer_type !== 'product' ? (
          <Button
            small
            icon={locked ? LockKeyhole : UnlockKeyhole}
            label={locked ? '解锁' : '锁定'}
            onClick={() => patch({ locked: !locked })}
          />
        ) : locked ? (
          <LockKeyhole size={16} />
        ) : null}
      </div>
    )
  }
  return (
    <>
      <div className="layer-title row">
        <Folder size={17} />
        <span className="grow truncate">
          {selected
            ? (s.design.ratio === '1:1'
                ? '主图 · '
                : s.design.ratio === '16:9'
                  ? '横版 · '
                  : '竖版 · ') + selected.name
            : '空白画布'}
        </span>
        <Button icon={Plus} label="添加文字层" onClick={() => s.setPage('text')} />
      </div>
      <div className="layer-list">
        <ObjectList s={s} />
        {demo && (
          <button className="layer row w-full" onClick={() => s.setPage('mask')}>
            <Eye size={16} />
            {selected && <Photo pic={selected} />}
            <span className="grow text-left">商品主体</span>
            {s.design.edition.protect && <LockKeyhole size={15} />}
          </button>
        )}
        {s.data?.layers.map((l) => layer(l.id, l.text_content || l.name, l.locked, l))}
        {selected && s.design.lighting && layer('light', '光影预览')}
        {selected &&
          layer(
            side,
            demo
              ? side === 'a'
                ? '晨光背景'
                : '水面背景'
              : selected.asset
                ? '商品原图'
                : '版本图像',
            !!selected.asset,
          )}
        {!selected && (
          <button className="muted" onClick={() => s.choose()}>
            从商品图开始
          </button>
        )}
      </div>
      {selected && (
        <>
          {s.asset && !s.demo && (
            <Button label="本机试拍" icon={Camera} small onClick={() => s.setPage('trial')}>
              {selected.version?.kind === 'trial' ? '调整试拍布景' : '本机试拍'}
            </Button>
          )}
          <Shortcuts s={s} />
          <Protection s={s} />
        </>
      )}
      <div className="blend row">
        <Select
          label="画布预览混合模式"
          value={doc.blend}
          change={(v) => edit({ blend: v as Doc['blend'] })}
          items={[
            ['normal', '正常'],
            ['multiply', '正片叠底'],
            ['screen', '滤色'],
          ]}
        />
        <Range
          value={doc.opacity}
          label="不透明度"
          change={(opacity) => edit({ opacity }, 'opacity')}
        />
      </div>
    </>
  )
}
function History({ s, full }: { s: Studio; full: boolean }) {
  if (!s.history.length) return <p className="muted">生成后可在这里回看每一步</p>
  return (
    <div className={'history ' + (full ? 'full' : '')}>
      {(full ? s.history.slice().reverse() : s.history.slice(-4)).map((pic) => {
        const selected = pic.id === s.selected?.id
        return (
          <button
            key={pic.id}
            aria-pressed={selected}
            title={pic.name}
            onClick={() => s.preview(pic)}
          >
            <Photo pic={pic} />
            {selected && (
              <i>
                <Check size={13} strokeWidth={3} />
              </i>
            )}
            {full && (
              <div>
                <strong>{pic.name}</strong>
                <small>
                  {pic.width} × {pic.height}
                  {pic.version?.is_current ? ' · 当前版本' : ''}
                </small>
              </div>
            )}
          </button>
        )
      })}
    </div>
  )
}
export function Inspector({ s, art }: { s: Studio; art: Artwork }) {
  const [position, set] = useState(origin)
  const drag = useRef<typeof origin | null>(null)
  const [lighting, showLight] = useState(true),
    [history, showHistory] = useState(false)
  const { selected, doc, edit } = s
  return (
    <aside
      className="inspector glass"
      style={{ transform: 'translate(' + position.x + 'px,' + position.y + 'px)' }}
    >
      <div
        className="handle"
        title="拖动检查器，双击复位"
        onDoubleClick={() => set(origin)}
        onPointerDown={(e) => {
          drag.current = { x: e.clientX - position.x, y: e.clientY - position.y }
          e.currentTarget.setPointerCapture(e.pointerId)
        }}
        onPointerMove={(e) => {
          if (!drag.current) return
          const el = e.currentTarget.parentElement!
          set({
            x: clamp(
              e.clientX - drag.current.x,
              8 - el.offsetLeft,
              window.innerWidth - el.offsetLeft - el.offsetWidth - 8,
            ),
            y: clamp(
              e.clientY - drag.current.y,
              50 - el.offsetTop,
              window.innerHeight - el.offsetTop - el.offsetHeight - 6,
            ),
          })
        }}
        onLostPointerCapture={() => (drag.current = null)}
      >
        <span />
      </div>
      <div className="tabs row">
        {['图层', '属性', 'AI 对话', '历史'].map((label, i) => (
          <button key={i} aria-pressed={s.tab === i} onClick={() => s.inspect(i)}>
            {label}
          </button>
        ))}
        <Button icon={ChevronDown} label="收起检查器" onClick={() => s.showInspector(false)} />
      </div>
      <div className="inspector-body">
        {s.tab === 0 ? (
          <Layers s={s} />
        ) : s.tab === 1 ? (
          s.design.current ? (
            <Properties s={s} />
          ) : (
            <div className="details">
              {selected ? (
                <>
                  <Photo pic={selected} fit="contain" />
                  <strong>{selected.name}</strong>
                  <Select
                    label="当前画板规格"
                    items={s.service.channels.map((c) => [c.key, c.key + ' · ' + c.label])}
                    value={s.design.ratio}
                    change={(r) => s.design.setRatio(r as Ratio)}
                  />
                  <Button
                    label="切换同图双画板"
                    className="bevel"
                    disabled={!s.a}
                    onClick={() => {
                      if (doc.pair)
                        edit({ pair: false, selected: 'a', ratio: doc.ratios?.a ?? '1:1' })
                      else
                        edit({
                          pair: true,
                          selected: 'a',
                          ratio: '1:1',
                          ratios: { a: '1:1', b: '9:16' },
                        })
                    }}
                  >
                    {doc.pair ? '返回原图与版本' : '同图双画板'}
                  </Button>
                  <Shortcuts s={s} />
                  <div className="row">
                    <button className="btn bevel" onClick={() => s.design.create('text')}>
                      添加卖点
                    </button>
                    <button className="btn bevel" onClick={() => s.design.create('tag')}>
                      添加标签
                    </button>
                  </div>
                  <span>
                    {selected.width} × {selected.height} px
                  </span>
                  <span>
                    {s.demo
                      ? '内置示例'
                      : selected.asset
                        ? '原始素材 · 只读'
                        : selected.version?.kind === 'trial'
                          ? '本机试拍 · 未调用模型'
                          : selected.version?.meta?.mock
                            ? '模拟生成'
                            : '生成版本'}
                  </span>
                  {selected.version && (
                    <button className="btn bevel" onClick={() => s.submit('upscale_image')}>
                      超分放大
                    </button>
                  )}
                  {selected.version && (
                    <button className="btn bevel" onClick={() => s.activate(selected)}>
                      使用这个版本
                    </button>
                  )}
                </>
              ) : (
                <p>尚未导入商品</p>
              )}
              <button className="btn bevel" onClick={() => s.setPage(s.demo ? 'home' : 'rename')}>
                {s.demo ? '新建项目' : '修改项目名称'}
              </button>
            </div>
          )
        ) : s.tab === 2 ? (
          <Chat s={s} art={art} />
        ) : (
          <>
            {s.design.edition.archive.length > 0 && <h3>排版历史</h3>}
            {s.design.edition.archive.map(({ key, board }, i) => (
              <Button
                key={i}
                label={'恢复排版 ' + (i + 1)}
                onClick={() => {
                  const d = s.design
                  const cur = d.edition.boards[key]
                  d.change({
                    boards: { ...d.edition.boards, [key]: board },
                    archive: cur ? [...d.edition.archive, { key, board: cur }] : d.edition.archive,
                  })
                  d.setRatio(key)
                  s.inspect(0)
                }}
              >
                采用前 · {key} · {i + 1}
              </Button>
            ))}
            <History full s={s} />
            <button className="btn bevel w-full mt-3" onClick={() => s.setPage('compare')}>
              对比选稿
            </button>
          </>
        )}
        {s.tab < 2 && !(s.tab === 1 && s.design.current) && (
          <>
            <div className="section-name row">
              <button className="row grow" onClick={() => showLight(!lighting)}>
                {lighting ? <ChevronDown /> : <ChevronRight />}光影调节
              </button>
              <Button
                small
                icon={RotateCcw}
                label="重置光影"
                onClick={() => s.design.adjustLight({ ...light, previewLight: false })}
              >
                重置
              </Button>
            </div>
            {lighting && (
              <>
                <Light s={s} />
                {s.design.lighting && (
                  <div className="soft-note row">
                    <small>{labelDirection(s.design.lightSettings.angle)}光 · 画布预览</small>
                    {selected?.version && (
                      <Button
                        icon={Sun}
                        small
                        label="生成光影版本"
                        onClick={() => s.submit('relight_image')}
                      >
                        应用光向与强度
                      </Button>
                    )}
                  </div>
                )}
              </>
            )}
            {s.tab === 1 && (
              <div className="section-name row">
                <button className="row" onClick={() => showHistory(!history)}>
                  {history ? <ChevronDown /> : <ChevronRight />}历史版本
                </button>
              </div>
            )}
            {s.tab === 1 && history && <History s={s} full={false} />}
          </>
        )}
      </div>
    </aside>
  )
}

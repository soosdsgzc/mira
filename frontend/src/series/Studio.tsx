import { useEffect, useState } from 'react'
import {
  Aperture,
  ArrowRight,
  Bookmark,
  BookmarkPlus,
  Check,
  Columns3,
  ImagePlus,
  Layers,
  LoaderCircle,
  LockKeyhole,
  Maximize2,
  Move,
  Paintbrush,
  PanelLeftOpen,
  ScanLine,
  SlidersHorizontal,
} from 'lucide-react'
import { useCatalogRead as useRead } from '../catalogState'
import { useBlobImage } from '../TemplateMedia'
import { api, type Row } from '../launch/api'
import { ALL, dataSrc, source } from '../launch/model'
import {
  series,
  type Proof,
  type Cut,
  type Trial,
  type Style,
  type Sample,
  type Suggestion,
} from './api'
import {
  defaultStyle,
  Empty,
  emptyCut,
  ErrorLine,
  FlagList,
  Icon,
  Loading,
  Modal,
  Picture,
  sections,
  type Space,
} from './shared'
import { matching, prioritized, tone } from './model'
import { StyleTools, styleName } from './StyleTools'
import { MaskEditor, Board, Zoom, limit } from './Surface'
import { Command } from './Command'
import { ProductRail } from './ProductRail'
import { ReferenceCard, type Reference } from './Reference'
import { Presets, Preview, Targets } from './Scope'

const methods = {
  vision: '智能分离',
  alpha: '原生透明',
  whole: '保留整图',
  manual: '已修边',
  solid: '自动分离',
}
const titles = ['柔光留白', '暖砂展台', '薄雾拱廊']
const pic = (v: Sample) => dataSrc(v.picture.jpeg)
function Suggestions({
  sample,
  choose,
  wide,
  variants,
}: {
  sample: number
  choose: (i: number) => void
  wide: boolean
  variants: Sample[]
}) {
  return (
    <div className="sr-samples" data-wide={wide}>
      {variants.map((v, i) => (
        <button
          key={i}
          aria-label={'选择第 ' + (i + 1) + ' 版'}
          aria-pressed={sample === i}
          onClick={() => choose(i)}
        >
          <img alt={'试样 ' + (i + 1)} src={pic(v)} draggable={false} />
          <span>
            <b>
              <small>0{i + 1}</small>
              {['soft', 'stage', 'arch'][i] === v.style.set ? titles[i] : styleName(v.style)}
            </b>
            <i>
              <i style={{ background: v.style.paper }} />
              <i style={{ background: v.style.accent }} />
            </i>
          </span>
          {sample === i && (
            <em>
              <Check size={11} strokeWidth={3} />
            </em>
          )}
        </button>
      ))}
    </div>
  )
}
function Welcome({ space }: { space: Space }) {
  return (
    <div className="sr-welcome">
      <div className="sr-welcome-art">
        {[0, 1, 2].map((i) => (
          <div key={i}>
            <img src="/mira-trial.png" draggable={false} alt="" />
          </div>
        ))}
      </div>
      <h2>先定一款，再做一组</h2>
      <p>
        选择一件商品，本机对比三种拍法。
        <br />
        决定风格后，把构图和排版用到整批图文。
      </p>
      <button className="md-primary" onClick={space.beginImport}>
        <ImagePlus size={16} />
        导入商品
      </button>
    </div>
  )
}
// Keep the edited version of each look, including when another SKU is in focus.
function useLook(key: string, proof: Proof, base: Sample | undefined, style: Style | undefined) {
  const changed = !!base && !!style && JSON.stringify(style) !== JSON.stringify(base.style)
  const resp = useRead(
    key && changed ? JSON.stringify([key, style]) : '',
    () => series.proof({ ...proof, style }),
    180,
  )
  return { ...resp, ready: changed ? resp.data?.variants[0] : base }
}
export function Studio({ space, turn }: { space: Space; turn: number }) {
  const { ui, rows, select, cache } = space
  const { plan } = ui
  const [focused, focus] = useState<Row | undefined>(rows[0])
  const [collapsed, fold] = useState(() => window.innerWidth <= 800)
  const [tools, show] = useState(() => window.innerWidth > 800)
  useEffect(() => {
    if (!window.matchMedia) return
    const mq = window.matchMedia('(max-width: 800px)')
    const resize = () => {
      fold(mq.matches)
      if (!mq.matches || !document.querySelector('.sr-float dialog[open]')) show(!mq.matches)
    }
    mq.addEventListener('change', resize)
    return () => mq.removeEventListener('change', resize)
  }, [])
  const [reference, refer] = useState<Reference>()
  const [styles, edit] = useState<Record<number, Style>>({})
  const [sample, pick] = useState(0)
  const [cuts, mask] = useState<Record<string, Cut>>({})
  const [title, rename] = useState('')
  const [targets, choose] = useState(() => sections(plan).map((v) => v.key))
  const [zoom, z] = useState(1)
  const [wide, compare] = useState(false)
  const [original, see] = useState(false)
  const [modal, open] = useState<
    'save' | 'library' | 'mask' | 'preview' | 'targets' | 'photo' | 'large'
  >()
  const [last, keep] = useState<{ key: string; item: Sample }>()
  const [hand, touch] = useState(false)
  const seed = useRead(!focused && !rows.length ? plan.id + turn : '', () => api.board(plan.id, ALL))
  useEffect(() => {
    if (!focused && !rows.length && seed.data?.rows.length) {
      const f = seed.data.rows[0]
      focus(f)
      select([f])
    }
  }, [seed.data])
  const row = rows.find((r) => r.unit === focused?.unit) || focused || rows[0]
  const unit = row?.unit
  const priv = useRead(unit ? plan.id + unit + turn : '', () => api.read(plan.id, unit!))
  const product = priv.data
  const photos = product?.profile.card.photos
  const cut = unit && cuts[unit] ? cuts[unit] : emptyCut()
  const chooseSlot = plan.scheme.slots.find(
    (s) => targets.includes(s.key) && !product?.edition.images[s.key],
  )?.key
  const proof: Proof = {
    plan: plan.id,
    unit: unit || '',
    stamp: product?.row.stamp || '',
    cut,
    reference: reference?.source.key,
    subject: reference?.box,
    slot: chooseSlot,
  }
  const key = photos?.length ? JSON.stringify(proof) : ''
  const base = useRead(key, () => series.proof(proof), 80)
  const trial: Trial | undefined = base.data
  const baseStyle = trial?.variants[sample]?.style
  const style = styles[sample] || baseStyle || defaultStyle
  const looks = [
    useLook(key, proof, trial?.variants[0], styles[0]),
    useLook(key, proof, trial?.variants[1], styles[1]),
    useLook(key, proof, trial?.variants[2], styles[2]),
  ]
  const altered = looks[sample]
  const exact = altered.ready
  const active = key + sample
  useEffect(() => {
    if (exact) keep({ key: active, item: exact })
  }, [active, exact])
  const view = exact || (last?.key === active ? last.item : trial?.variants[sample])
  const origin = useBlobImage(original && trial ? source(trial.source.key) : undefined)
  const variants =
    trial?.variants.map((v, i) => (i === sample && view ? view : looks[i].ready || v)) || []
  const selected = rows.some((r) => r.unit === unit)
  const clean = () => {
    ui.fail('')
    open(undefined)
  }
  const change = (v: Style) => {
    edit((prev) => ({ ...prev, [sample]: v }))
    cache(true)
    see(false)
  }
  const saveCut = (v: Cut) => {
    if (unit) {
      mask({ ...cuts, [unit]: v })
      cache(true)
      clean()
    }
  }
  const current = trial ? { ...proof, cut: { ...cut, source: trial.source.key }, style } : undefined
  function setRow(r: Row) {
    if (window.innerWidth <= 800) fold(true)
    focus(r)
    touch(true)
    z(1)
    see(false)
    ui.fail('')
  }
  function selectSample(i: number) {
    pick(i)
    see(false)
    cache(true)
    z(1)
  }
  const apply = (s: Suggestion, text: string) => {
    const keys = matching(plan, s)
    if (keys.length) choose(keys)
    const index = s.sample ? s.sample - 1 : sample
    const v = styles[index] || trial?.variants[index]?.style || style
    edit({ ...styles, [index]: tone(text, v) })
    selectSample(index)
    ui.tell('已应用试样设置，确认清单前可继续调整')
  }
  const name = title || styleName(style) + ' · ' + plan.scheme.name.slice(0, 36) + '系列'
  const noPhotos = !!photos && !photos.length
  const pickable = !!rows.length && (!!exact || noPhotos) && !!targets.length
  const currentItems = unit ? prioritized(rows, unit) : rows
  const error = priv.issue || base.issue || seed.issue
  const retry = () => {
    if (priv.issue) priv.retry()
    else if (base.issue) base.retry()
    else seed.retry()
  }
  const caption = original
    ? '商品原图'
    : wide
      ? '并排选样'
      : trial && view
        ? methods[view.method]
        : '试样'
  const mainImage = original ? origin?.url : view && pic(view)
  const move = (dx: number, dy: number) => {
    if (dx || dy)
      change({ ...style, x: limit(style.x + dx, 0.12, 0.88), y: limit(style.y + dy, 0.12, 0.88) })
  }
  const busy = !!trial && !exact && !altered.issue
  return (
    <>
      <main className="sr-studio" data-rail={!collapsed} data-tools={tools}>
        {!collapsed && (
          <ProductRail space={space} turn={turn} current={unit} set={setRow} hide={() => fold(true)} />
        )}
        <section className="sr-bay">
          <div className="sr-baybar sr-split">
            <div className="sr-inline">
              {collapsed && (
                <Icon
                  label="展开商品栏"
                  click={() => {
                    if (window.innerWidth <= 800) show(false)
                    fold(false)
                  }}
                >
                  <PanelLeftOpen size={17} />
                </Icon>
              )}
              <div className="sr-crumb">
                {row ? (
                  <>
                    <b title={row.name}>{row.name || row.sku}</b>
                    <small>{row.sku}</small>
                  </>
                ) : (
                  <b>参考试样</b>
                )}
              </div>
            </div>
            <div className="sr-inline">
              {trial && (
                <>
                  <div className="sr-group">
                    <button
                      aria-pressed={!wide && !original}
                      onClick={() => {
                        compare(false)
                        see(false)
                      }}
                      title="单张试样"
                    >
                      <Aperture size={15} />
                      <span>试样</span>
                    </button>
                    <button
                      aria-pressed={wide}
                      onClick={() => {
                        compare(true)
                        see(false)
                      }}
                      title="并排看三版"
                    >
                      <Columns3 size={15} />
                      <span>三版</span>
                    </button>
                    <button
                      aria-pressed={original}
                      onClick={() => {
                        compare(false)
                        see(true)
                      }}
                      title="查看原图"
                    >
                      <ScanLine size={15} />
                      <span>原图</span>
                    </button>
                  </div>
                  <Icon label="放大查看试样" click={() => open('large')} disabled={!exact}>
                    <Maximize2 size={15} />
                  </Icon>
                </>
              )}
              <Icon
                label={tools ? '收起调整面板' : '打开调整面板'}
                pressed={tools}
                click={() => {
                  if (window.innerWidth <= 800) fold(true)
                  show(!tools)
                }}
              >
                <SlidersHorizontal size={16} />
              </Icon>
            </div>
          </div>
          {error ? (
            <ErrorLine message={error} retry={retry} />
          ) : !row && seed.data ? (
            <Welcome space={space} />
          ) : noPhotos ? (
            <Empty
              title="这款商品还没有照片"
              desc="添加一张商品原图就能试样，也可以先核对整套清单并补文案。"
            >
              <button
                className="md-primary"
                onClick={() => space.leave(() => ui.go({ type: 'card', unit }))}
              >
                补充商品档案
              </button>
            </Empty>
          ) : !trial || !view ? (
            <Loading>{row ? '本机正在试排三版' : '正在读取商品库'}</Loading>
          ) : (
            <>
              <div className="sr-stage" data-wide={wide}>
                {wide ? (
                  <Suggestions variants={variants} sample={sample} choose={selectSample} wide />
                ) : mainImage ? (
                  <Board
                    url={mainImage}
                    alt={original ? '商品原图' : '第 ' + (sample + 1) + ' 版构图'}
                    zoom={zoom}
                    move={original ? undefined : move}
                  />
                ) : origin?.error ? (
                  <ErrorLine message="原图不可用" />
                ) : (
                  <Loading>正在读取原图</Loading>
                )}
                {busy && (
                  <span className="sr-rebuilding">
                    <LoaderCircle size={15} className="spin" />
                    更新试样
                  </span>
                )}
                {altered.issue && (
                  <span className="sr-rebuilding">
                    <ErrorLine message={altered.issue} retry={altered.retry} />
                  </span>
                )}
              </div>
              <div className="sr-canvasbar sr-split">
                <div className="sr-inline">
                  <button className="sr-source" onClick={() => open('photo')} title={trial.source.name}>
                    <Picture media={trial.source.key} />
                    {photos?.length && photos.length > 1 ? '换原图' : caption}
                  </button>
                  {!wide && !original && !hand && (
                    <small>
                      <Move size={13} />
                      拖动商品
                    </small>
                  )}
                </div>
                {!wide && <Zoom zoom={zoom} set={z} />}
                <button className="la-link" onClick={() => open('mask')}>
                  <Paintbrush size={14} />
                  修边
                </button>
              </div>
              {!wide && (
                <Suggestions variants={variants} sample={sample} choose={selectSample} wide={false} />
              )}
            </>
          )}
          <div className="sr-direct">
            <Command ui={ui} apply={apply} disabled={busy || !trial} />
          </div>
        </section>
        {tools && (
          <aside className="sr-float">
            <header className="sr-split">
              <strong>试样调整</strong>
              <button className="la-link" onClick={() => open('library')}>
                <Bookmark size={14} />
                我的样板
              </button>
            </header>
            <div className="sr-scroll">
              <ReferenceCard
                ui={ui}
                current={product}
                value={reference}
                box={trial?.subject}
                set={(r) => {
                  refer(r)
                  edit({})
                  cache(true)
                  see(false)
                }}
              />
              {!!view?.warnings.length && <FlagList flags={view.warnings} />}
              <StyleTools
                value={style}
                scene={plan.scheme.slots.some((s) => s.kind === 'scene' && targets.includes(s.key))}
                change={change}
                colors={reference ? trial?.colors : []}
                mask={current ? () => open('mask') : undefined}
                reset={() => {
                  if (baseStyle) change(baseStyle)
                }}
              />
            </div>
            <footer>
              <button className="md-secondary" disabled={!exact} onClick={() => open('save')}>
                <BookmarkPlus size={15} />
                存为整套样板
              </button>
            </footer>
          </aside>
        )}
      </main>
      <footer className="sr-footer">
        <div className="sr-inline">
          <span className="sr-lock">
            <LockKeyhole size={13} />
            仅在本机合成
          </span>
          {row && !selected ? (
            <button
              className="la-link"
              disabled={rows.length === 30}
              onClick={() => select([...rows, row])}
            >
              把当前款加入制作
            </button>
          ) : (
            <small>使用各自的原图、文字与售价</small>
          )}
        </div>
        <div className="sr-inline">
          <button className="md-secondary" onClick={() => open('targets')}>
            <Layers size={15} />
            制作范围 · {targets.length} 项
          </button>
          <button className="md-primary" disabled={!pickable || ui.busy} onClick={() => open('preview')}>
            预览清单 · {rows.length} 款 <ArrowRight size={15} />
          </button>
        </div>
      </footer>
      {modal === 'large' && view && (
        <Modal title={'试样对照 · ' + row?.sku} wide close={clean}>
          <div className="sr-region">
            <Board url={pic(view)} alt="放大试样" zoom={zoom} />
          </div>
          <Zoom zoom={zoom} set={z} />
        </Modal>
      )}
      {modal === 'photo' && photos && trial && (
        <Modal title="选择这款商品的原图" close={clean}>
          <p>手选后，这款的图位都使用选中照片。切换原图会清除当前未保存的修边。</p>
          <div className="sr-refgrid">
            {photos.map((p) => (
              <button
                key={p.key}
                aria-pressed={p.key === trial.source.key}
                onClick={() => saveCut(p.key === cut.source ? cut : { ...emptyCut(), source: p.key })}
              >
                <Picture media={p.key} />
                <small>{p.name}</small>
              </button>
            ))}
          </div>
          <button className="md-secondary" onClick={() => saveCut(emptyCut())}>
            按图位自动选原图
          </button>
        </Modal>
      )}
      {modal === 'mask' && current && <MaskEditor proof={current} close={clean} save={saveCut} />}
      {modal === 'targets' && (
        <Modal
          title="制作范围"
          close={clean}
          footer={
            <button className="md-primary" disabled={!targets.length} onClick={clean}>
              完成选择
            </button>
          }
        >
          <Targets
            plan={plan}
            targets={targets}
            set={(v) => {
              choose(v)
              cache(true)
            }}
          />
          <p>来自「{plan.scheme.name}」的图文要求。已填项目继续沿用，白底图会使用无文字的白色背景。</p>
        </Modal>
      )}
      {(modal === 'library' || modal === 'save') && (
        <Presets
          ui={ui}
          name={name}
          style={style}
          targets={targets}
          saving={modal === 'save'}
          close={clean}
          apply={(v) => {
            const presetIndex =
              modal === 'save'
                ? sample
                : (trial?.variants.findIndex((s) => s.style.set === v.style.set) ?? -1)
            const idx = presetIndex < 0 ? sample : presetIndex
            rename(v.name)
            choose(v.targets)
            pick(idx)
            see(false)
            edit({ ...styles, [idx]: v.style })
            cache(Object.keys(cuts).length > 0)
            clean()
          }}
        />
      )}
      {modal === 'preview' && (
        <Preview
          space={space}
          items={currentItems}
          name={name}
          style={style}
          targets={targets}
          cuts={cuts}
          close={clean}
          edit={(name, keys, items) => {
            rename(name)
            choose(keys)
            select(items)
            if (!items.some((r) => r.unit === unit)) setRow(items[0])
            cache(true)
          }}
        />
      )}
    </>
  )
}

import { useEffect, useState, type ReactNode } from 'react'
import {
  ArrowLeftRight,
  Check,
  ChevronRight,
  FilePenLine,
  ImagePlus,
  Plus,
  RotateCcw,
  Trash2,
  Upload,
  X,
} from 'lucide-react'
import { BlobImage, ChooseButton, DeskDialog } from './DeskUI'
import {
  details,
  photoDrag,
  layouts,
  names,
  themes,
  widths,
  type PageBlock,
  type Sheet,
  type Photo,
} from './detail'

type FieldChange = (values: Partial<PageBlock>, key?: string) => void
type PageChange = (values: Partial<Sheet>, key?: string) => void
export function Switches<T extends string>({
  labels,
  current,
  change,
  name,
}: {
  labels: Record<T, string>
  current: T
  change: (key: T) => void
  name: string
}) {
  return (
    <div className="dp-switch" role="group" aria-label={name}>
      {(Object.keys(labels) as T[]).map((k) => (
        <button key={k} onClick={() => change(k)} aria-pressed={current === k}>
          {labels[k]}
        </button>
      ))}
    </div>
  )
}
export function Panel({
  title,
  close,
  children,
  className = '',
}: {
  title: string
  close: () => void
  children: ReactNode
  className?: string
}) {
  return (
    <DeskDialog small title={title} close={close} className={'dp-panel ' + className}>
      <div className="dp-heading">
        <h2>{title}</h2>
        <button type="button" aria-label={'关闭' + title} className="dp-action" onClick={close}>
          <X size={18} />
        </button>
      </div>
      {children}
    </DeskDialog>
  )
}
function Thumb({ photo }: { photo: Photo }) {
  const [file, show] = useState<{ key: string; data: Blob }>()
  const [missing, warn] = useState(false)
  useEffect(() => {
    let current = true
    warn(false)
    void details
      .thumbnail(photo.key)
      .then((data) => {
        if (current) show({ key: photo.key, data })
      })
      .catch(() => {
        if (current) warn(true)
      })
    return () => {
      current = false
    }
  }, [photo.key, photo.name])
  return file?.key === photo.key ? (
    <BlobImage blob={file.data} />
  ) : (
    <small>{missing ? '已丢失' : '…'}</small>
  )
}
export function MediaBank({
  page,
  block,
  choose,
  remove,
  add,
}: {
  page: Sheet
  block: PageBlock
  choose: (photo: Photo) => void
  remove: (photo: Photo) => void
  add: (files: File[]) => void
}) {
  return (
    <div className="dp-bank">
      <ChooseButton label="添加图片到素材" multiple select={add} className="dp-insert">
        <Upload size={15} />
        添加图片
      </ChooseButton>
      <p>点选图片替换「{names[block.kind]}」的配图，也可拖到画布的指定模块。</p>
      <div className="dp-gallery">
        {page.photos.map((photo) => {
          const selected = photo.key === block.photo
          const used = page.blocks.some((b) => b.photo === photo.key)
          return (
            <div key={photo.key} className="dp-asset">
              <button
                draggable
                onDragStart={(e) => {
                  e.dataTransfer.effectAllowed = 'copy'
                  e.dataTransfer.setData(photoDrag, photo.key)
                }}
                aria-pressed={selected}
                aria-label={'使用 ' + photo.name}
                onClick={() => choose(photo)}
                title={photo.name}
              >
                <span>
                  <Thumb photo={photo} />
                  {selected && (
                    <em>
                      <Check size={14} />
                    </em>
                  )}
                </span>
                <small>{photo.name}</small>
              </button>
              {!used && (
                <button
                  className="dp-asset-remove"
                  title="移出本稿"
                  aria-label={'移出 ' + photo.name}
                  onClick={() => remove(photo)}
                >
                  <Trash2 size={13} />
                </button>
              )}
            </div>
          )
        })}
      </div>
      {!page.photos.length && <p className="dp-muted">可导入 PNG、JPG、WebP，每张最多 20 MB。</p>}
    </div>
  )
}

function Slider({
  name,
  value,
  change,
  min = 0,
  max = 100,
  suffix = '%',
}: {
  name: string
  value: number
  change: (n: number) => void
  min?: number
  max?: number
  suffix?: string
}) {
  return (
    <label className="dp-slider">
      <span>{name}</span>
      <input
        type="range"
        aria-label={name}
        min={min}
        max={max}
        value={value}
        onChange={(e) => change(e.target.valueAsNumber)}
        style={{
          background:
            'linear-gradient(to right,var(--accent) ' +
            ((value - min) * 100) / (max - min) +
            '%,#e2e9f3 0%)',
        }}
      />
      <span>
        {value}
        {suffix}
      </span>
    </label>
  )
}
function Price({ page, patch }: { page: Sheet; patch: PageChange }) {
  return (
    <label className="dp-field">
      统一价格
      <input
        aria-label="统一价格"
        maxLength={40}
        placeholder="数字默认显示 ¥，也可自填"
        value={page.price}
        onChange={(e) => patch({ price: e.target.value }, 'price')}
      />
    </label>
  )
}
export function StyleControls({ page, patch }: { page: Sheet; patch: PageChange }) {
  return (
    <>
      <section className="dp-form">
        <label className="dp-field">
          详情页名称
          <input
            aria-label="详情页名称"
            maxLength={100}
            value={page.name}
            onChange={(e) => patch({ name: e.target.value }, 'name')}
          />
        </label>
        {page.sku && <p>商品编号　{page.sku}</p>}
        <div className="dp-field">
          导出宽度
          <select
            aria-label="导出宽度"
            value={page.width}
            onChange={(e) => patch({ width: Number(e.target.value) as Sheet['width'] })}
          >
            {widths.map((w) => (
              <option key={w} value={w}>
                {w} px
              </option>
            ))}
          </select>
        </div>
      </section>
      <section className="dp-form">
        <h3>整页配色</h3>
        <div className="dp-tones">
          {(Object.keys(themes) as Sheet['theme'][]).map((t) => {
            const [label, bg, text] = themes[t]
            return (
              <button key={t} aria-pressed={page.theme === t} onClick={() => patch({ theme: t })}>
                <span style={{ background: bg, color: text }}>
                  <b aria-hidden="true">Aa</b>
                  {t === page.theme && <Check size={14} />}
                </span>
                {label}
              </button>
            )
          })}
        </div>
        <h3>标题字体</h3>
        <div className="dp-typefaces">
          {(['modern', 'song'] as const).map((t) => (
            <button
              key={t}
              aria-pressed={page.font === t}
              onClick={() => patch({ font: t })}
              className={t}
            >
              {t === 'modern' ? '现代黑体' : '雅致宋体'}
            </button>
          ))}
        </div>
      </section>
      <section className="dp-form">
        <Price page={page} patch={patch} />
        <p>只更新已开启价格的段落。图片上原有的文字会保留。</p>
      </section>
    </>
  )
}
export function Inspector({
  block: b,
  page,
  update,
  patch,
  library,
  upload,
  copy,
}: {
  block: PageBlock
  page: Sheet
  update: FieldChange
  patch: PageChange
  library: () => void
  upload: (f: File[]) => void
  copy: () => void
}) {
  const photo = page.photos.find((p) => p.key === b.photo)
  const visible = b.layout !== 'photo'
  const spec = b.kind === 'specs',
    features = b.kind === 'benefits'
  const [expanded, expand] = useState(false)
  return (
    <>
      {b.hidden && (
        <button className="dp-reveal" onClick={() => update({ hidden: false })}>
          本段已隐藏，点击显示
        </button>
      )}
      <section className="dp-form">
        <div className="dp-heading">
          <h3>{names[b.kind]}</h3>
          <small>{Math.round((page.width * b.height) / 100)} px</small>
        </div>
        <div className="dp-layouts" aria-label="图文布局">
          {(Object.keys(layouts) as PageBlock['layout'][]).map((layout) => (
            <button
              key={layout}
              aria-pressed={layout === b.layout}
              title={layouts[layout]}
              onClick={() => update({ layout })}
            >
              <span aria-hidden="true" className={'dp-glyph ' + layout}>
                <i />
                <i />
              </span>
              {layouts[layout]}
            </button>
          ))}
        </div>
        <Slider
          name="模块高度"
          min={45}
          max={145}
          value={b.height}
          change={(height) => update({ height }, 'height')}
        />
      </section>
      {b.layout === 'type' && (
        <section className="dp-form dp-photo">
          <div className="dp-photo-row">
            <button className="md-secondary" onClick={library}>
              <ImagePlus size={14} />
              从素材选择
            </button>
            <ChooseButton label="为文字添加配图" select={upload}>
              <Upload size={14} />
              上传配图
            </ChooseButton>
          </div>
        </section>
      )}
      {b.layout !== 'type' && (
        <section className="dp-form dp-photo">
          <div className="dp-heading">
            <h3>配图</h3>
            {photo && (
              <button
                className="dp-link"
                aria-expanded={expanded}
                onClick={() => expand(!expanded)}
              >
                {expanded ? '收起调整' : '调整位置'}
                <ChevronRight size={13} />
              </button>
            )}
          </div>
          <div className="dp-photo-row">
            <button className="dp-source" aria-label="从素材选择配图" onClick={library}>
              {photo ? <Thumb photo={photo} /> : <ImagePlus size={19} />}
            </button>
            <button className="md-secondary" onClick={library}>
              <ArrowLeftRight size={14} />
              素材
            </button>
            <ChooseButton label="上传替换配图" select={upload}>
              <Upload size={14} />
              {photo ? '换图' : '上传'}
            </ChooseButton>
          </div>
          {photo && (
            <>
              <Switches
                name="配图模式"
                labels={{ fit: '完整显示', fill: '裁剪铺满' }}
                current={b.fit}
                change={(fit) => update({ fit })}
              />
              {expanded && (
                <div className="dp-position">
                  {b.layout === 'poster' && (
                    <p>完整显示会为文字留出空间。裁剪铺满会把文字叠在照片上。</p>
                  )}
                  <Slider
                    name="图片缩放"
                    min={100}
                    max={220}
                    value={b.zoom}
                    change={(zoom) => update({ zoom }, 'zoom')}
                  />
                  <Slider name="水平位置" value={b.x} change={(x) => update({ x }, 'x')} />
                  <Slider name="垂直位置" value={b.y} change={(y) => update({ y }, 'y')} />
                  <button className="dp-link" onClick={() => update({ zoom: 100, x: 50, y: 50 })}>
                    <RotateCcw size={13} />
                    复位位置
                  </button>
                </div>
              )}
            </>
          )}
        </section>
      )}
      {visible ? (
        <section className="dp-form">
          <div className="dp-heading">
            <h3>文字</h3>
            <button className="dp-link" onClick={copy}>
              <FilePenLine size={14} />
              已存文案
            </button>
          </div>
          <label className="dp-field">
            眉题
            <input
              aria-label="眉题"
              maxLength={36}
              value={b.tag}
              onChange={(e) => update({ tag: e.target.value }, 'tag')}
              placeholder="可选 · 品牌或系列名"
            />
          </label>
          <label className="dp-field">
            标题
            <input
              aria-label="模块标题"
              maxLength={100}
              value={b.title}
              onChange={(e) => update({ title: e.target.value }, 'title')}
              placeholder="输入标题"
            />
          </label>
          <label className="dp-field">
            {spec ? '已核实规格' : features ? '核心卖点' : '正文'}
            <textarea
              aria-label="模块正文"
              maxLength={500}
              value={b.body}
              rows={spec || features ? 5 : 3}
              onChange={(e) => update({ body: e.target.value }, 'body')}
              placeholder={
                spec ? '每行一项，例如 容量｜50 ml' : features ? '每行一个卖点' : '输入正文'
              }
            />
            {spec && <small>每行一项，用「｜」分隔参数名和内容。</small>}
            {features && <small>每行一条，自动添加编号。</small>}
          </label>
          <label className="dp-check">
            <input
              type="checkbox"
              checked={b.price}
              onChange={(e) => update({ price: e.target.checked })}
            />
            在本段显示价格
          </label>
          {b.price && <Price page={page} patch={patch} />}
        </section>
      ) : (
        <section className="dp-form">
          <p>纯图片版式会保留当前文字，切换图文版式即可显示。</p>
          <button className="md-secondary" onClick={() => update({ layout: 'stack' })}>
            <Plus size={16} />
            添加文字
          </button>
        </section>
      )}
    </>
  )
}

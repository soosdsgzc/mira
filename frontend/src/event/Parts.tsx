import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { X, Upload, LoaderCircle } from 'lucide-react'
import { stage, types } from '../desk'
import {
  events,
  mediaPath,
  cash,
  amount,
  label,
  slots,
  type Design,
  type Art,
  type Stroke,
  type Option,
  type Kit,
  type Product,
  type Brand,
} from './api'
import { paint } from './render'
import { batchApi } from '../batch'
export type Run = (fn: () => Promise<void>, text?: string) => void
export function Modal({
  heading,
  hint,
  close,
  children,
  footer,
  kind = '',
}: {
  heading: string
  hint?: string
  close: () => void
  children: ReactNode
  footer?: ReactNode
  kind?: string
}) {
  const ref = useRef<HTMLDialogElement>(null)
  useLayoutEffect(() => {
    const node = ref.current!
    node.showModal()
    return () => node.close()
  }, [])
  return (
    <dialog
      ref={ref}
      className={kind}
      aria-label={heading}
      onCancel={(e) => {
        e.preventDefault()
        close()
      }}
    >
      <div className="dlgTop">
        <div>
          <h2>{heading}</h2>
          <p>{hint}</p>
        </div>
        <button className="icon" aria-label="关闭窗口" onClick={close}>
          <X />
        </button>
      </div>
      <div className="dlgContent">{children}</div>
      {footer && <div className="dlgFoot">{footer}</div>}
    </dialog>
  )
}
export function Busy({ msg, clear, progress }: { msg: string; clear: () => void; progress: string }) {
  if (!progress && !msg) return null
  return (
    <Modal
      heading={progress || '请先检查'}
      close={clear}
      kind="helper"
      footer={
        !progress && (
          <button className="button" onClick={clear}>
            知道了
          </button>
        )
      }
    >
      {progress ? (
        <div className="line">
          <LoaderCircle className="spinner" />
          　正在处理，请保持窗口打开
        </div>
      ) : (
        <p>{msg}</p>
      )}
    </Modal>
  )
}
export function Pic({ hash }: { hash: string }) {
  const [url, set] = useState('')
  useEffect(() => {
    let live = true,
      src = ''
    set('')
    mediaPath(hash)
      .then((b) => {
        if (live) {
          src = URL.createObjectURL(b)
          set(src)
        }
      })
      .catch(() => set(''))
    return () => {
      live = false
      if (src) URL.revokeObjectURL(src)
    }
  }, [hash])
  return url ? <img alt="" src={url} /> : <span>…</span>
}
export function Poster({ d, k, art, size = 450 }: { d: Design; k: string; art: Art; size?: number }) {
  const cv = useRef<HTMLCanvasElement>(null)
  useLayoutEffect(() => {
    paint(cv.current!, d, k, art, size)
  }, [d, k, art, size])
  return <canvas ref={cv} aria-label={label(d, k)} />
}
export function ReadMoney({
  value,
  set,
  placeholder = '待填',
}: {
  value: number | null
  set: (n: number | null) => void
  placeholder?: string
}) {
  const [v, change] = useState(cash(value))
  useEffect(() => {
    change((last) => (amount(last) === value ? last : cash(value)))
  }, [value])
  return (
    <input
      className="field"
      inputMode="decimal"
      value={v}
      placeholder={placeholder}
      aria-invalid={!!v && !amount(v)}
      onChange={(e) => {
        change(e.target.value)
        set(amount(e.target.value))
      }}
      onBlur={() => {
        if (!amount(v)) change('')
      }}
    />
  )
}
export function SelectFile({
  run,
  apply,
  children,
}: {
  run: Run
  apply: (v: string) => void
  children: ReactNode
}) {
  return (
    <label className="button upload">
      <Upload />
      {children}
      <input
        type="file"
        accept={types}
        onChange={(e) => {
          const f = e.target.files?.[0]
          e.target.value = ''
          if (f) run(async () => apply((await stage(f)).key), '校验并保存原图')
        }}
      />
    </label>
  )
}
export function ProductPicker({
  options,
  run,
  add,
  chosen,
  close,
}: {
  options: Option[]
  run: Run
  chosen: string[]
  add: (p: Product) => void
  close: () => void
}) {
  const [q, search] = useState(''),
    [option, pick] = useState<Option>(),
    [sku, code] = useState(''),
    [name, rename] = useState(''),
    [photo, select] = useState(''),
    [whole, keep] = useState(false)
  const list = options.filter(
    (x) => !chosen.includes(x.sku) && (x.name + x.sku).toLowerCase().includes(q.toLowerCase()),
  )
  return (
    <Modal
      heading="选择商品"
      hint="只使用你选定的货号和图片。通过稿可能已有价格，使用前请检查。"
      close={close}
      footer={
        <button
          className="button primary"
          disabled={!name.trim() || !sku.trim() || !photo || chosen.includes(sku.trim())}
          onClick={() =>
            run(async () => {
              const source =
                photo.startsWith('@') && option ? (await events.source(option, +photo.slice(1))).image : photo
              const img = await events.cut(source, [], whole ? 'whole' : 'auto')
              add({
                image: img.image,
                original: source,
                sub: '',
                unit: option?.unit ?? null,
                stamp: option?.stamp ?? '',
                sku: sku.trim(),
                name: name.trim(),
                role: '搭配',
                price: null,
              })
            }, '准备商品主体')
          }
        >
          使用这款商品
        </button>
      }
    >
      <input
        className="field"
        placeholder="搜索商品中心的名称或 SKU"
        value={q}
        onChange={(e) => search(e.target.value)}
      />
      <div className="skuList">
        {list.map((o) => (
          <button
            key={o.unit}
            aria-pressed={option === o}
            onClick={() => {
              pick(o)
              code(o.sku)
              rename(o.name)
              select(o.photos[0] || (o.shots ? '@0' : ''))
            }}
          >
            <b>{o.name}</b>
            <small>
              {o.sku} · {o.photos.length} 原图 · {o.shots} 通过稿
            </small>
          </button>
        ))}
        {!list.length && <p>暂无其他匹配商品，可以从本机添加。</p>}
      </div>
      <div className="between">
        <h3>{option ? '已选商品' : '本次活动专用商品'}</h3>
        {option && (
          <button
            className="quiet"
            onClick={() => {
              pick(undefined)
              code('')
              rename('')
              select('')
            }}
          >
            改用本机商品
          </button>
        )}
      </div>
      <div className="cols">
        <input
          className="field"
          placeholder="货号"
          maxLength={80}
          value={sku}
          disabled={!!option}
          onChange={(e) => code(e.target.value)}
        />
        <input
          className="field"
          placeholder="商品展示名"
          maxLength={50}
          value={name}
          onChange={(e) => rename(e.target.value)}
        />
      </div>
      <div className="strip">
        {option?.photos.map((k, i) => (
          <button key={i} aria-pressed={k === photo} onClick={() => select(k)}>
            <Pic hash={k} />
          </button>
        ))}
        {option &&
          Array.from({ length: option.shots }, (_, i) => (
            <button
              key={i}
              className="button"
              aria-pressed={photo === '@' + i}
              onClick={() => run(async () => select((await events.source(option, i)).image))}
            >
              通过稿 {i + 1}
            </button>
          ))}
        {photo && !photo.startsWith('@') && !option?.photos.includes(photo) && <Pic hash={photo} />}
        <SelectFile run={run} apply={select}>
          选择图片
        </SelectFile>
      </div>
      <label>
        <input type="checkbox" checked={whole} onChange={(e) => keep(e.target.checked)} />{' '}
        保留整图，不自动抠图
      </label>
    </Modal>
  )
}
export function Trim({
  item,
  close,
  done,
  run,
}: {
  item: Product
  close: () => void
  done: (hash: string) => void
  run: Run
}) {
  const [strokes, set] = useState<Stroke[]>([]),
    [tool, pen] = useState<'keep' | 'erase'>('erase'),
    [size, radius] = useState(3),
    [whole, keep] = useState(false)
  const ref = useRef<HTMLCanvasElement>(null),
    drawing = useRef(false)
  const [img, show] = useState<HTMLImageElement>()
  useEffect(() => {
    let ok = true
    mediaPath(item.original)
      .then(async (b) => {
        const im = new Image()
        im.src = URL.createObjectURL(b)
        try {
          await im.decode()
          if (ok) show(im)
        } finally {
          URL.revokeObjectURL(im.src)
        }
      })
      .catch(() => {})
    return () => {
      ok = false
    }
  }, [item])
  useLayoutEffect(() => {
    if (!img) return
    const c = ref.current!,
      ctx = c.getContext('2d')!,
      f = Math.min(1, 900 / Math.max(img.width, img.height))
    c.width = img.width * f
    c.height = img.height * f
    ctx.drawImage(img, 0, 0, c.width, c.height)
    for (const s of strokes) {
      ctx.strokeStyle = s.tool === 'erase' ? '#ee5555aa' : '#218effaa'
      ctx.lineWidth = s.radius * 2 * Math.min(c.width, c.height)
      ctx.lineCap = 'round'
      ctx.lineJoin = 'round'
      ctx.beginPath()
      s.dots.forEach(({ x, y }, i) => {
        if (!i) ctx.moveTo(x * c.width, y * c.height)
        ctx.lineTo(x * c.width + 0.01, y * c.height)
      })
      ctx.stroke()
    }
  }, [img, strokes])
  function draw(e: React.PointerEvent<HTMLCanvasElement>, start = false) {
    const b = e.currentTarget.getBoundingClientRect(),
      clamp = (n: number) => Math.max(0, Math.min(1, n)),
      dot = { x: clamp((e.clientX - b.left) / b.width), y: clamp((e.clientY - b.top) / b.height) }
    set((old) => {
      const prev = old.at(-1)
      if (old.reduce((a, s) => a + s.dots.length, 0) >= 4000) return old
      if (start || !prev || prev.dots.length >= 256)
        return old.length >= 60 ? old : [...old, { tool, radius: size / 100, dots: [dot] }]
      return [...old.slice(0, -1), { ...prev, dots: [...prev.dots, dot] }]
    })
  }
  return (
    <Modal
      heading={'修边 · ' + item.name}
      hint="在原图上涂抹。红色去除，蓝色保留。重新修边从原图开始。"
      close={close}
      footer={
        <button
          className="button primary"
          disabled={!img}
          onClick={() =>
            run(
              async () => done((await events.cut(item.original, strokes, whole ? 'whole' : 'auto')).image),
              '处理商品边缘',
            )
          }
        >
          预览修边结果
        </button>
      }
    >
      <div className="strip">
        <button className="button" aria-pressed={tool === 'erase'} onClick={() => pen('erase')}>
          去除
        </button>
        <button className="button" aria-pressed={tool === 'keep'} onClick={() => pen('keep')}>
          保留
        </button>
        <input
          aria-label="画笔大小"
          type="range"
          style={{ ['--range-fill' as string]: Math.round(((size - 1) / 15) * 100) + '%' }}
          min={1}
          max={16}
          value={size}
          onChange={(e) => radius(+e.target.value)}
        />
        <button className="quiet" onClick={() => set(strokes.slice(0, -1))}>
          撤销笔画
        </button>
      </div>
      <canvas
        className="trim"
        ref={ref}
        onPointerDown={(e) => {
          e.currentTarget.setPointerCapture(e.pointerId)
          drawing.current = true
          draw(e, true)
        }}
        onPointerMove={(e) => {
          if (drawing.current) draw(e)
        }}
        onLostPointerCapture={() => (drawing.current = false)}
      />
      <label>
        <input type="checkbox" checked={whole} onChange={(e) => keep(e.target.checked)} /> 从整图开始修边
      </label>
    </Modal>
  )
}
export function BrandShelf({
  kits,
  d,
  run,
  close,
  done,
}: {
  kits: Kit[]
  d: Design
  run: Run
  close: () => void
  done: (kit: Kit) => void
}) {
  const [b, update] = useState<Brand>(d.brand),
    [id, pick] = useState(d.brandId)
  const current = kits.find((v) => v.id === id)
  const edit = (m: Partial<Brand>) => update({ ...b, ...m })
  return (
    <Modal
      heading="品牌素材库"
      hint="保存后预览整场活动，再决定是否使用。原有活动保留自己的品牌快照。"
      close={close}
      footer={
        <>
          <button
            className="button"
            disabled={!b.name.trim()}
            onClick={() => run(async () => done(await events.writeKit(b)))}
          >
            另存为新品牌
          </button>
          {current && (
            <button
              className="button primary"
              onClick={() =>
                run(async () =>
                  done(
                    JSON.stringify(b) === JSON.stringify(current.data)
                      ? current
                      : await events.writeKit(b, current),
                  ),
                )
              }
            >
              预览使用{JSON.stringify(b) !== JSON.stringify(current.data) ? '新版本' : ''}
            </button>
          )}
        </>
      }
    >
      <div className="strip">
        {kits.map((v) => (
          <button
            key={v.id}
            className="button"
            aria-pressed={v.id === id}
            onClick={() => {
              pick(v.id)
              update(v.data)
            }}
          >
            {v.data.name} · V{v.revision}
          </button>
        ))}
        <button
          className="quiet"
          onClick={() =>
            run(async () => {
              const x = await batchApi.brandKit()
              let logo = null
              if (x.logo_url) {
                const blob = await batchApi.logoBlob()
                logo = (
                  await stage(
                    new File([blob], 'logo.' + (blob.type.split('/')[1] || 'png'), { type: blob.type }),
                  )
                ).key
              }
              pick(null)
              update({
                name: x.brand_name || '我的品牌',
                logo,
                background: null,
                ink: x.text_color,
                accent: x.primary_color,
                font: x.font_family === 'songti' ? 'song' : 'modern',
                badge: x.price_prefix || '礼盒价',
              })
            })
          }
        >
          导入原品牌套件
        </button>
      </div>
      {id && current && d.brandId === id && d.brandVersion !== current.revision && (
        <p>
          当前活动使用 V{d.brandVersion}。点击上方品牌名载入 V{current.revision} 后再预览。
        </p>
      )}
      <div className="cols">
        <label>
          品牌文字
          <input
            className="field"
            maxLength={40}
            value={b.name}
            onChange={(e) => edit({ name: e.target.value })}
          />
        </label>
        <label>
          组合价格贴
          <input
            className="field"
            maxLength={8}
            value={b.badge}
            onChange={(e) => edit({ badge: e.target.value })}
          />
        </label>
      </div>
      <div className="strip">
        <select className="field" value={b.font} onChange={(e) => edit({ font: e.target.value })}>
          <option value="song">宋体标题 · 黑体正文</option>
          <option value="modern">现代黑体</option>
        </select>
        <label>
          文字{' '}
          <input type="color" value={b.ink ?? '#35291e'} onChange={(e) => edit({ ink: e.target.value })} />
        </label>
        <label>
          价格{' '}
          <input
            type="color"
            value={b.accent ?? '#35291e'}
            onChange={(e) => edit({ accent: e.target.value })}
          />
        </label>
        <button className="quiet" onClick={() => edit({ ink: null, accent: null })}>
          自动配色
        </button>
      </div>
      {(['logo', 'background'] as const).map((a) => (
        <div key={a} className="strip">
          {b[a] && <Pic hash={b[a]} />}
          <SelectFile run={run} apply={(k) => edit({ [a]: k })}>
            {a === 'logo' ? '品牌标志' : '自有背景'}
          </SelectFile>
          {b[a] && (
            <button className="quiet" onClick={() => edit({ [a]: null })}>
              移除
            </button>
          )}
        </div>
      ))}
    </Modal>
  )
}
export function Proposal({
  old,
  after,
  art,
  prev,
  keys,
  confirm,
  cancel,
  heading,
}: {
  old: Design
  after: Design
  art: Art
  prev: Art
  keys: string[]
  confirm: () => void
  cancel: () => void
  heading: string
}) {
  const [k, set] = useState(keys[0])
  return (
    <Modal
      heading={heading}
      hint={'预计涉及 ' + keys.length + ' 张，保存后按实际引用重新核对'}
      close={cancel}
      kind="approval"
      footer={
        <>
          <button className="button" onClick={cancel}>
            取消
          </button>
          <button className="button primary" onClick={confirm}>
            确认应用
          </button>
        </>
      }
    >
      <select className="field" value={k} onChange={(e) => set(e.target.value)}>
        {keys.map((id) => (
          <option key={id} value={id}>
            {label(after, id)}
          </option>
        ))}
      </select>
      <div className="pair">
        {[old, after].map((d, i) => (
          <div key={i}>
            <div className="tileImg">
              {slots(d).includes(k) ? (
                <Poster d={d} k={k} art={i ? art : prev} size={850} />
              ) : (
                <p>新增图位</p>
              )}
            </div>
            <div className="tileLabel">{i ? '修改后' : '修改前'}</div>
          </div>
        ))}
      </div>
    </Modal>
  )
}

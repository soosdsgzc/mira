import { useEffect, useMemo, useState } from 'react'
import { Check, ChevronLeft, ChevronRight, Layers, Search, Type } from 'lucide-react'
import { Print, useArtwork } from './Artwork'
import { type Board, defaultBoard } from './recipe'
import { item, price, type Item, type Ratio } from './layout'
import { Button, Select } from './ui'
import type { Studio } from './studio'
import { ratios } from './design'

export function templates(b: Board, brand: string, title: string, subtitle: string, cost: string) {
  const volume = b.items.find((l) => l.name === '容量')?.text ?? ''
  const extra = b.items.filter(
    (l) => !['品牌', '标题', '卖点', '价格', '新品价', '分隔线', '容量'].includes(l.name),
  )
  const label = (
    i: string,
    t: string,
    str: string,
    x: number,
    y: number,
    w: number,
    z: number,
    o: Partial<Item> = {},
  ) => item('suggest-' + i, t, str, x, y, w, z, o)
  const costGroup = price('suggest-c', 0.495, 0.57)
  costGroup[2].text = cost
  const valid = (items: Item[]) => [...items.filter((l) => l.text), ...extra]
  const left: Board = {
    ...b,
    x: 0.738,
    y: 0.5,
    zoom: 1,
    veil: 'cream',
    items: valid([
      label('brand', '品牌', brand, 0.095, 0.14, 0.41, 0.051, { tracking: 0.28, font: '苹方' }),
      label('title', '标题', title, 0.09, 0.297, 0.495, 0.098),
      label('info', '卖点', subtitle, 0.095, 0.43, 0.46, 0.045),
      label('volume', '容量', volume, 0.094, 0.768, 0.26, 0.033),
      label('price', '价格', cost, 0.09, 0.609, 0.41, 0.1, { font: 'Bodoni 72' }),
    ]),
  }
  const c = '#fff8e9'
  const magazine: Board = {
    ...b,
    x: 0.674,
    y: 0.57,
    zoom: 0.894,
    backdrop: 'water',
    veil: 'blue',
    items: valid([
      label('brand', '品牌', brand, 0.032, 0.014, 0.936, 0.222, {
        align: 'center',
        font: 'Bodoni 72',
        color: c,
        tracking: 0.07,
      }),
      label(
        'title',
        '标题',
        Array.from(title).join('\n'),
        0.066,
        0.31,
        0.14,
        Math.min(0.099, 0.363 / Math.max(1, Array.from(title).length)),
        { h: 0.46, leading: 1.12, align: 'center', color: c },
      ),
      label('info', '卖点', subtitle, 0.08, 0.774, 0.37, 0.038, { font: '苹方', color: c }),
      label('volume', '容量', volume, 0.081, 0.936, 0.26, 0.031, { color: c }),
      label('price', '价格', cost, 0.074, 0.822, 0.35, 0.081, { color: c, font: 'Bodoni 72' }),
    ]),
  }
  const ice: Board = {
    ...b,
    x: 0.265,
    y: 0.506,
    zoom: 1,
    backdrop: 'ice',
    veil: 'none',
    items: valid([
      label('brand', '品牌', brand, 0.493, 0.18, 0.46, 0.046, { font: '苹方', tracking: 0.32 }),
      label('title', '标题', title, 0.491, 0.29, 0.464, 0.084, { font: '苹方', bold: true }),
      label('volume', '容量', volume, 0.498, 0.704, 0.26, 0.033),
      label('info', '卖点', subtitle, 0.498, 0.435, 0.424, 0.045, { font: '苹方' }),
      ...(cost ? costGroup : []),
    ]),
  }
  return [left, magazine, ice]
}
export function Gallery({ s }: { s: Studio }) {
  const d = s.design,
    e = d.edition,
    pic = s.selected!
  const [spec, setSpec] = useState<string>(d.ratio)
  const c = s.service.channels.find((o) => o.key === spec) ?? d.channel
  const b = e.boards[c.key] ?? defaultBoard
  const inputBoard = b.items.length ? b : d.board
  const art = useArtwork(s, pic)
  const [index, set] = useState(1),
    [zoom, toggle] = useState(false),
    [layers, list] = useState(false),
    [edit, show] = useState(!s.demo && !b.items.length)
  const [custom, change] = useState<string[]>()
  const dirty = !!custom
  const fields = ['品牌', '标题', '卖点', '价格']
  const analysis = s.tasks
    .find(
      (t) =>
        t.status === 'succeeded' &&
        t.payload.asset_id === (art.source?.id ?? pic.id) &&
        t.steps.some((p) => p.tool_name === 'analyze_product_image'),
    )
    ?.steps.find((p) => p.tool_name === 'analyze_product_image')?.output
  const category = typeof analysis?.category === 'string' ? analysis.category : ''
  const values = useMemo(
    () =>
      custom ??
      fields.map(
        (k, i) =>
          inputBoard.items.find((l) => l.name === k)?.text.replaceAll('\n', '') ??
          (s.demo
            ? ['LUNE', '晨露沁润', '保湿精华液', '¥299'][i]
            : ['', category || '产品名称', '', ''][i]),
      ),
    [custom, inputBoard.items, s.demo, category],
  )
  const proposals = useMemo(() => {
    const out = templates(b, values[0], values[1], values[2], values[3])
    if (b.items.length && !dirty) out[0] = b
    return out
  }, [values, b, dirty])
  const cycle = (n: number) => set((v) => (v + n + 3) % 3)
  useEffect(() => {
    const key = (ev: KeyboardEvent) => {
      if (
        ev.defaultPrevented ||
        ev.isComposing ||
        ev.altKey ||
        ev.ctrlKey ||
        ev.metaKey
      )
        return
      const target = ev.target instanceof Element ? ev.target : null
      if (target?.closest('input,textarea,select,[contenteditable]')) return
      if (ev.key === 'ArrowLeft') cycle(-1)
      if (ev.key === 'ArrowRight') cycle(1)
    }
    window.addEventListener('keydown', key)
    return () => window.removeEventListener('keydown', key)
  }, [])
  const chosen = proposals[index]
  function apply() {
    if (chosen.items.length > 120) {
      s.toastFor('图层数量过多，请精简后再试')
      return
    }
    const archive = [...e.archive, { key: c.key as Ratio, board: b }]
    const next = { ...e, archive, boards: { ...e.boards, [c.key]: chosen } }
    s.edit({
      editions: { ...s.doc.editions, [pic.id]: next },
      ratio: c.key as Ratio,
      ratios: { ...ratios(s.doc), [d.side]: c.key as Ratio },
    })
    d.finish()
    s.close()
    if (innerWidth > 900) s.inspect(0)
    s.toastFor('已采用 ' + 'ABC'[index] + ' · 原版保留在历史')
  }
  return (
    <section className="review">
      <div className="row">
        <Button icon={ChevronLeft} label="返回画布" onClick={s.close}>
          返回画布
        </Button>
        <div className="grow" />
        <small>{category ? '沿用识图结果 · ' : ''}本机排版</small>
        <Select
          label="当前规格"
          items={s.service.channels.map((o) => [o.key, o.key + ' · ' + o.width + ' × ' + o.height])}
          value={c.key}
          change={setSpec}
        />
      </div>
      <div
        className={'proofs ' + (zoom ? 'magnified' : '')}
        style={{ maxWidth: (zoom ? 60 : 184) * (c.width / c.height) + 'vh' }}
      >
        {proposals.map((board, i) => (
          <button
            key={i}
            aria-label={'选择方案 ' + 'ABC'[i]}
            aria-pressed={index === i}
            onClick={() => set(i)}
            onDoubleClick={() => toggle(!zoom)}
          >
            <div className="row">
              {index === i ? <Check /> : <Layers />}
              {['A · ' + (b.items.length && !dirty ? '当前稿' : '晨光'), 'B · 水影', 'C · 冰透'][i]}
              <span className="grow" />
              <Search size={17} />
            </div>
            <div style={{ aspectRatio: c.width / c.height }}>
              <Print
                a={art}
                channel={c}
                recipe={{ ...e, boards: { ...e.boards, [c.key]: board } }}
              />
            </div>
          </button>
        ))}
      </div>
      {layers && (
        <div className="inspect-list">
          {chosen.items.map((l) => (
            <span key={l.id}>
              {l.name} · {l.text.replaceAll('\n', '')}
            </span>
          ))}
        </div>
      )}
      {edit && (
        <div className="review-fields">
          {fields.map((k, i) => (
            <label key={k}>
              {k}
              <input
                aria-label={'方案' + k}
                maxLength={i === 1 ? 24 : 60}
                value={values[i]}
                onChange={(ev) => {
                  change(values.map((v, j) => (i === j ? ev.target.value : v)))
                }}
              />
            </label>
          ))}
        </div>
      )}
      {art.error && (
        <p className="warn" role="alert">
          {art.error}
        </p>
      )}
      <div className="review-bar glass row">
        <Button label="上一稿" icon={ChevronLeft} onClick={() => cycle(-1)} />
        {index + 1} / 3<Button label="下一稿" icon={ChevronRight} onClick={() => cycle(1)} />
        <i className="vr" />
        <Button icon={Search} label="放大预览" active={zoom} onClick={() => toggle(!zoom)}>
          {zoom ? '三稿并排' : '放大预览'}
        </Button>
        <Button icon={Layers} label="查看图层" active={layers} onClick={() => list(!layers)}>
          查看图层
        </Button>
        <Button icon={Type} label="修改文案" active={edit} onClick={() => show(!edit)}>
          文案
        </Button>
        <Button
          className="primary"
          label={'采用 ' + 'ABC'[index]}
          disabled={!art.merged || !!art.error}
          icon={Check}
          onClick={apply}
        >
          采用 {'ABC'[index]}
        </Button>
      </div>
    </section>
  )
}

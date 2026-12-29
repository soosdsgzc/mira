import { useState } from 'react'
import {
  ChevronLeft,
  ChevronRight,
  FileInput,
  Image,
  ImagePlus,
  PanelLeftClose,
  Search,
} from 'lucide-react'
import { api, type Row } from '../launch/api'
import { ALL, toggle } from '../launch/model'
import { Thumb } from '../launch/Common'
import { useCatalogRead as useRead } from '../catalogState'
import { Check, ErrorLine, Loading, Icon, Picture, type Space } from './shared'
import { mergeRows } from './model'

export function ProductRail({
  space,
  turn,
  current,
  set,
  hide,
}: {
  space: Space
  turn: number
  current?: string
  set: (r: Row) => void
  hide: () => void
}) {
  const { ui, rows, select } = space
  const [query, write] = useState('')
  const [offset, page] = useState(0)
  const [only, subset] = useState(!!rows.length)
  const plan = ui.plan.id
  const q = query.trim()
  const data = useRead(
    !only ? JSON.stringify([plan, turn, offset, q]) : '',
    () => api.board(plan, { ...ALL, query: q, offset }),
    q ? 170 : 0,
  )
  const list = only
    ? rows.filter((r) => (r.name + ' ' + r.sku).toLowerCase().includes(q.toLowerCase()))
    : data.data?.rows
  const lookup = (k: string) => rows.some((x) => x.unit === k)
  function pick(r: Row) {
    if (!lookup(r.unit) && rows.length === 30) {
      ui.fail('每批最多 30 款，请先取消部分选择')
      return
    }
    const next = toggle(rows, r)
    if (!next.length) subset(false)
    if (!current || (!lookup(r.unit) && !rows.length)) set(r)
    select(next)
  }
  const all = !!list?.length && list.every((x) => lookup(x.unit))
  return (
    <aside className="sr-rail">
      <header className="sr-split">
        <b>
          商品库 <small>{rows.length} / 30</small>
        </b>
        <Icon label="收起商品栏" click={hide}>
          <PanelLeftClose size={16} />
        </Icon>
      </header>
      <div className="sr-railtools">
        <label className="sr-search">
          <Search size={15} />
          <input
            type="search"
            aria-label="搜索商品"
            value={query}
            onChange={(e) => {
              write(e.target.value)
              page(0)
            }}
            placeholder="货号或商品名"
          />
        </label>
        <div className="sr-split">
          <Check
            label="选择本页"
            value={all}
            disabled={!list?.length}
            onChange={(v) => {
              const next = v
                ? mergeRows(rows, list!)
                : rows.filter((r) => !list?.some((x) => x.unit === r.unit))
              if (next.length > 30) {
                ui.fail('本页与已选商品合计超过 30 款，请逐款勾选')
                return
              }
              if (!next.length) subset(false)
              if (!current && next.length) set(next[0])
              select(next)
            }}
          >
            本页
          </Check>
          <button
            className="la-link"
            onClick={() => {
              subset(!only)
              write('')
              page(0)
            }}
            disabled={!only && !rows.length}
          >
            {only ? '看全部' : '只看已选'}
          </button>
        </div>
      </div>
      <div className="sr-railrows sr-scroll">
        {list?.map((r) => (
          <div key={r.unit} className="sr-row" data-current={current === r.unit}>
            <Check label={'选择 ' + r.sku} value={lookup(r.unit)} onChange={() => pick(r)} />
            <button
              onClick={() => {
                set(r)
                if (!rows.length) select([r])
              }}
              aria-pressed={current === r.unit}
              title={'试样 · ' + r.name + ' ' + r.sku}
            >
              {r.source_photo ? (
                <Picture media={r.source_photo} />
              ) : r.cover ? (
                <Thumb plan={plan} unit={r.unit} value={r.cover} />
              ) : (
                <span className="sr-placeholder">
                  <Image size={17} />
                </span>
              )}
              <span>
                <strong>{r.name || r.sku}</strong>
                <small>{r.sku}</small>
              </span>
            </button>
          </div>
        ))}
        {!list?.length &&
          (!list ? (
            data.issue ? (
              <ErrorLine message={data.issue} retry={data.retry} />
            ) : (
              <Loading>正在找回</Loading>
            )
          ) : (
            <small className="sr-nothing">{q ? '没有匹配的商品' : '尚无商品档案'}</small>
          ))}
      </div>
      {!only && data.data && data.data.total > 30 && (
        <div className="sr-split sr-pager">
          <Icon label="上一页商品" click={() => page(offset - 30)} disabled={!offset}>
            <ChevronLeft size={15} />
          </Icon>
          <small>
            {offset / 30 + 1} / {Math.ceil(data.data.total / 30)}
          </small>
          <Icon
            label="下一页商品"
            click={() => page(offset + 30)}
            disabled={offset + 30 >= data.data.total}
          >
            <ChevronRight size={15} />
          </Icon>
        </div>
      )}
      <footer>
        <button className="md-secondary" onClick={space.beginImport}>
          <FileInput size={15} />
          导入商品
        </button>
        <Icon label="新建单款档案" click={() => space.leave(() => ui.go({ type: 'card' }))}>
          <ImagePlus size={17} />
        </Icon>
      </footer>
    </aside>
  )
}

import { useMemo, useState } from 'react'
import { ArrowLeft, ArrowRight, Maximize2 } from 'lucide-react'
import {
  catalogApi,
  DETAIL_SIZE,
  initialPosition,
  identity,
  price,
  stamp,
  type Position,
  type Focus,
} from './catalog'
import { useCatalogRead, type Picks } from './catalogState'
import { Art, CheckPick, Pages, Preview, ReadError, Wait } from './CatalogMedia'
import type { DeskWindow } from './desk'

// Both views use the exact same page of approvals and the same group revision.
export function useProductView(
  uid: string | undefined,
  scope: string,
  index = 0,
  target?: Exclude<Focus, string>,
) {
  const history = !!target && 'delivery_id' in target
  const key = scope + ':' + uid
  const [at, set] = useState<{ key: string; position: Position }>()
  const first = useMemo(
    () => ({
      ...initialPosition,
      [history ? 'deliveries' : 'shots']: Math.floor(index / DETAIL_SIZE) * DETAIL_SIZE,
    }),
    [index, history],
  )
  const position = at?.key === key ? at.position : first
  const to = (pos: Position) => set({ key, position: pos })
  const query = useCatalogRead(uid ? key + ':' + JSON.stringify(position) : '', () =>
    catalogApi.product(uid!, position),
  )
  return { position, to, target, history, ...query }
}
export type ProductView = ReturnType<typeof useProductView>
export function Compare({
  detail,
  picks,
  open,
  show,
  collapse,
}: {
  detail: ProductView
  picks: Picks
  open: (win: DeskWindow) => void
  show: () => void
  collapse: () => void
}) {
  const [preview, zoom] = useState<number>()
  const { position, to, data, issue, retry } = detail
  if (issue) return <ReadError issue={issue} retry={retry} />
  if (!data) return <Wait>正在读取通过稿</Wait>
  const { shots, item } = data
  if (!shots.length)
    return (
      <div className="mc-quiet">
        该页通过稿已变化
        <button className="md-secondary" onClick={collapse}>
          返回列表
        </button>
      </div>
    )
  return (
    <>
      <div className="mc-line mc-compare-title">
        <button className="mc-link" onClick={collapse}>
          <ArrowLeft size={15} />
          列表
        </button>
        <b>{item.name}</b>
        <small>{item.approved} 张通过稿</small>
        <span className="grow" />
        <button className="mc-link mc-open-info" onClick={show}>
          商品详情
          <ArrowRight size={14} />
        </button>
      </div>
      <div className="mc-compare" data-count={Math.min(3, shots.length)}>
        {shots.map((s, i) => {
          const on = picks.selected(s)
          return (
            <article key={identity(s.ref)} className="mc-version-tile" data-picked={on}>
              <button
                className="mc-version-photo"
                aria-label={'放大第 ' + (position.shots + i + 1) + ' 张 ' + s.batch}
                onClick={() => zoom(i)}
              >
                <Art shot={s} original={shots.length <= 2 && s.width * s.height <= 4_000_000} />
                <Maximize2 size={16} />
              </button>
              <div className="mc-line">
                <CheckPick
                  on={on}
                  label={'勾选第 ' + (position.shots + i + 1) + ' 张 ' + s.batch}
                  disabled={picks.blocked}
                  change={() => picks.change([s], !on)}
                />
                <div className="mc-clip">
                  <b title={s.batch}>{s.batch}</b>
                  <small>
                    {s.sku || '无 SKU'} · {s.shot} · {stamp(s.updated)}
                  </small>
                </div>
                <span className="grow" />
                <b title={price(s.price)}>{price(s.price) || '未标价'}</b>
              </div>
            </article>
          )
        })}
      </div>
      <Pages
        total={item.approved}
        offset={position.shots}
        size={DETAIL_SIZE}
        go={(shots) => to({ ...position, shots })}
        label="对照"
      />
      {preview !== undefined && shots[preview] && (
        <Preview
          items={shots}
          initial={preview}
          picks={picks}
          close={() => zoom(undefined)}
          source={(s) =>
            open({
              view: 'selection',
              selectionId: s.ref.selection_id,
              focusId: s.ref.candidate_id,
              fromCatalog: true,
              catalogId: item.id,
            })
          }
        />
      )}
    </>
  )
}

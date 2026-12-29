import { useEffect, useRef, useState } from 'react'
import {
  ArrowLeft,
  ArrowUpRight,
  Check,
  ChevronRight,
  CircleAlert,
  Columns2,
  Download,
  FolderArchive,
  GitMerge,
  Images,
  Layers3,
  LoaderCircle,
  PackageCheck,
  Split,
  X,
} from 'lucide-react'
import { DeskDialog, useAction } from './DeskUI'
import { nextId, type DeskWindow } from './desk'
import { deliveryApi, type ProductFile } from './delivery'
import { formatBytes } from './templates'
import {
  catalogApi,
  DETAIL_SIZE,
  identity,
  price,
  prices,
  stamp,
  sourceNames,
  type Detail,
  type HistoryItem,
  type Product,
  type Shot,
} from './catalog'
import type { Picks } from './catalogState'
import type { ProductView } from './CatalogCompare'
import {
  Art,
  BriefProduct,
  CheckPick,
  Magnify,
  Pages,
  Preview,
  ReadError,
  Wait,
} from './CatalogMedia'

type Props = {
  item: Product
  detail: ProductView
  compare: () => void
  comparing: boolean
  picks: Picks
  back: () => void
  open: (win: DeskWindow) => void
  changed: (id: string) => void
}
function Join({
  detail,
  other,
  close,
  done,
}: {
  detail: Detail
  other?: Product
  close: () => void
  done: (id: string) => void
}) {
  const { busy, act, error } = useAction()
  const [requestId] = useState(nextId)
  const action = other ? '确认归组' : '确认拆分'
  const run = () =>
    act(async () => {
      const group = await catalogApi.group(requestId, detail.revision, detail.item.id, other?.id)
      done(group.id)
    })
  return (
    <DeskDialog
      title={other ? '同名商品归组' : '拆分商品'}
      small
      className="mc-dialog mc-confirm"
      close={() => {
        if (!busy) close()
      }}
    >
      <div className="mc-line">
        <h3>{other ? '把这两项归在一起？' : '恢复分开显示？'}</h3>
        <span className="grow" />
        <button
          className="md-icon"
          aria-label="关闭归组核对"
          title="关闭"
          disabled={busy}
          onClick={close}
        >
          <X size={16} />
        </button>
      </div>
      <div className="mc-group-pair">
        {(other ? [detail.item, other] : detail.members).map((x) => (
          <BriefProduct p={x} key={x.id} />
        ))}
      </div>
      {!other && detail.members.length < detail.item.aliases && (
        <p>同时解除另外 {detail.item.aliases - detail.members.length} 件暂无记录商品的关联。</p>
      )}
      <p>
        {other ? '仅在商品中心一起展示，之后可拆分。' : '每个货号会重新独立显示。'}
        原图、价格和已选清单保持不变，交付仍按原货号分包。
      </p>
      {error && (
        <p className="mc-problem" role="alert">
          {error}
        </p>
      )}
      <div className="mc-line mc-end">
        <button className="md-secondary" disabled={busy} onClick={close}>
          取消
        </button>
        <button className="md-primary" disabled={busy} onClick={run}>
          {busy && <LoaderCircle className="spin" size={15} />}
          {action}
        </button>
      </div>
    </DeskDialog>
  )
}

function HistoryRow({
  item,
  open,
  highlighted,
}: {
  item: HistoryItem
  open: () => void
  highlighted: boolean
}) {
  const { act, busy, error, notice, tell } = useAction()
  const [down, set] = useState('')
  const save = (file: ProductFile) =>
    act(async () => {
      set(file.id)
      tell(await deliveryApi.save(file))
    })
  return (
    <article className="mc-history" data-highlight={highlighted}>
      <button
        className="mc-line mc-history-main"
        onClick={open}
        aria-label={'打开交付 ' + item.name + ' ' + stamp(item.updated)}
        title="打开完整交付记录"
      >
        <Art history={item} />
        <div className="mc-clip">
          <b>{item.name}</b>
          <small>
            {stamp(item.updated, true)} · {item.count}{' '}
            {item.launch ? '项图文' : '张 ' + item.format.toUpperCase()}
          </small>
        </div>
        <ChevronRight size={16} />
      </button>
      <div className="mc-history-detail">
        <p>
          {item.skus.join(' · ') || '无 SKU'}　{prices(item.prices)}
        </p>
        <small>{item.targets.map((t) => t.width + ' × ' + t.height).join('　/　')}</small>
      </div>
      {item.files.map((file) => (
        <button
          className="mc-download"
          onClick={() => save(file)}
          key={file.id}
          disabled={busy}
          title={file.download_name}
          aria-label={'下载 ' + file.download_name}
        >
          {busy && down === file.id ? (
            <LoaderCircle size={15} className="spin" />
          ) : (
            <Download size={15} />
          )}
          <span>
            {item.launch
              ? item.launch.mode === 'delta'
                ? '下载整批补发包'
                : '下载整批完整包'
              : item.files.length === 1
                ? '下载该商品'
                : file.download_name}
          </span>
          <small>{formatBytes(file.size)}</small>
        </button>
      ))}
      {notice && <p role="status">{notice}</p>}
      {error && (
        <p className="mc-problem" role="alert">
          {error}
        </p>
      )}
    </article>
  )
}

type Tab = 'shots' | 'deliveries' | 'matches'
export function Inspector({ item, detail, comparing, compare, picks, back, open, changed }: Props) {
  const { position, to, data, issue, retry } = detail
  const [tab, select] = useState<Tab>(
    (item.approved || !item.delivered) && !detail.history ? 'shots' : 'deliveries',
  )
  const [preview, zoom] = useState<number>()
  const [joining, join] = useState<Product | 'split'>()
  const ref = useRef<HTMLDivElement>(null)
  const p = data?.item || item
  const all = (data?.shots.length || 0) > 0 && data?.shots.every(picks.selected)
  const multiple = p.prices.length > 1
  const both = p.similar || p.aliases > 1
  const id = p.id
  const launch = (unit: string) =>
    open({
      view: 'launch',
      launchPane: 'product',
      launchUnit: unit,
      fromCatalog: true,
      catalogId: id,
    })
  const single = p.aliases === 1 && p.skus.length === 1 && (p.has_profile || p.approved)
  const showSource = (shot: Shot) =>
    open({
      view: 'selection',
      selectionId: shot.ref.selection_id,
      focusId: shot.ref.candidate_id,
      fromCatalog: true,
      catalogId: id,
    })
  const tabs: [Tab, string, number][] = [
    ['shots', '通过稿', p.approved],
    ['deliveries', '交付记录', p.delivered],
  ]
  if (both) tabs.push(['matches', '归组', p.similar])
  useEffect(() => {
    ref.current?.scrollTo?.({ top: 0 })
    ref.current?.querySelector('[data-highlight="true"]')?.scrollIntoView?.({ block: 'nearest' })
  }, [tab, position, data])
  function groupDone(key: string) {
    join(undefined)
    changed(key)
  }
  return (
    <aside className="mc-inspector" aria-label="商品详情">
      <div className="mc-summary">
        <button className="mc-narrow-back" onClick={back}>
          <ArrowLeft size={16} />
          商品列表
        </button>
        <div className="mc-line">
          <h2 title={p.name}>{p.name}</h2>
          {p.aliases > 1 && (
            <button className="mc-gather" onClick={() => select('matches')} title="查看归组">
              <Layers3 size={13} />
              已归组
            </button>
          )}
          <span className="grow" />
          <button
            className="mc-close md-icon"
            title="收起详情"
            aria-label="收起详情"
            onClick={back}
          >
            <X size={16} />
          </button>
        </div>
        <div className="mc-meta" title={p.skus.join(' · ')}>
          {p.skus.join(' · ') || '未填写 SKU'}
        </div>
        {p.approved > 0 ? (
          <div className="mc-line mc-price">
            <b title={prices(p.prices)}>{prices(p.prices)}</b>
            {multiple && (
              <span className="mc-mark">
                <CircleAlert size={13} />
                价格不同
              </span>
            )}
            {p.skus.length === 1 && (
              <button
                className="mc-link mc-price-link"
                onClick={() => open({ view: 'pricing', priceQuery: p.skus[0], catalogId: id })}
                disabled={!!picks.busy}
              >
                核价
              </button>
            )}
            {p.cover?.sku && p.skus.length === 1 && (
              <button
                className="mc-link mc-final-link"
                onClick={() => open({ view: 'finals', finalUnit: p.cover?.unit, catalogId: id })}
                disabled={!!picks.busy}
              >
                {p.pinned ? '查看定稿' : '选主图'}
              </button>
            )}
          </div>
        ) : (
          <p className="mc-retired">
            {p.has_profile ? '已建档，当前还没有通过稿。' : '只保留交付记录，当前没有有效通过稿。'}
          </p>
        )}
        {single && (p.delivered > 0 || p.approved > 0) && (
          <button className="mc-profile-link" disabled={!!picks.busy} onClick={() => launch(id)}>
            <Layers3 size={14} /> 商品档案与上新进度 <ChevronRight size={14} />
          </button>
        )}
        {p.latest && p.approved > 0 && (
          <button
            type="button"
            className="mc-last-price"
            onClick={() => {
              select('deliveries')
              if (position.deliveries) to({ ...position, deliveries: 0 })
              ref.current?.scrollTo?.({ top: 0 })
            }}
            title={
              '查看上次交付 · ' + stamp(p.latest.updated, true) + ' · ' + prices(p.latest.prices)
            }
          >
            <span>上次交付</span>
            <b>{prices(p.latest.prices)}</b>
            <span>{stamp(p.latest.updated).slice(0, 5)}</span>
            <ChevronRight size={13} />
          </button>
        )}
        {p.names.length > 1 && (
          <details className="mc-alias">
            <summary>其他标题 · {p.names.length - 1}</summary>
            {p.names.slice(1).map((n) => (
              <p key={n}>{n}</p>
            ))}
          </details>
        )}
        {!!p.similar && tab !== 'matches' && (
          <button className="mc-match" onClick={() => select('matches')}>
            <GitMerge size={15} />
            <span>另有 {p.similar} 件同名商品</span>
            <b>核对归组</b>
            <ChevronRight size={14} />
          </button>
        )}
      </div>
      <nav className="mc-tabs" aria-label="商品资料">
        {tabs.map(([key, label, count]) => (
          <button type="button" key={key} aria-pressed={tab === key} onClick={() => select(key)}>
            {label}
            {!!count && <span>{count}</span>}
          </button>
        ))}
      </nav>
      <div className="mc-versions" ref={ref}>
        {issue ? (
          <ReadError issue={issue} retry={retry} />
        ) : !data ? (
          <Wait>正在读取商品资料</Wait>
        ) : tab === 'shots' ? (
          <>
            {data.shots.length ? (
              <>
                <div className="mc-line mc-source-count">
                  <small>来自 {p.batches} 个批次</small>
                  <span className="grow" />
                  {p.approved > 1 && (
                    <button type="button" onClick={compare} aria-pressed={comparing}>
                      <Columns2 size={14} />
                      {comparing ? '收起对照' : '并排对照'}
                    </button>
                  )}
                  <button disabled={picks.blocked} onClick={() => picks.change(data.shots, !all)}>
                    {all && <Check size={14} />}
                    {all ? '取消全选' : p.approved > DETAIL_SIZE ? '选择本页' : '全选通过稿'}
                  </button>
                </div>
                {data.shots.map((s, i) => {
                  const chosen = picks.selected(s)
                  return (
                    <article
                      className="mc-shot"
                      key={identity(s.ref)}
                      data-checked={chosen}
                      data-highlight={
                        !!detail.target &&
                        'candidate_id' in detail.target &&
                        s.ref.selection_id === detail.target.selection_id &&
                        s.ref.candidate_id === detail.target.candidate_id
                      }
                    >
                      <div className="mc-line">
                        <Magnify shot={s} open={() => zoom(i)} />
                        <button
                          className="mc-clip mc-shot-text"
                          title={'查看 ' + s.batch + ' · ' + s.shot}
                          onClick={() => zoom(i)}
                        >
                          <b>{s.batch}</b>
                          <small>
                            {s.sku || '无 SKU'}
                            {s.language && !s.shot.includes(s.language)
                              ? ' · ' + s.language
                              : ''} · {s.shot}
                          </small>
                          <small>
                            {s.width} × {s.height} · {stamp(s.updated)}
                          </small>
                        </button>
                        <CheckPick
                          label={'通过稿 ' + s.sku + ' ' + s.batch + ' ' + s.shot}
                          on={chosen}
                          disabled={picks.blocked}
                          change={() => picks.change([s], !chosen)}
                        />
                      </div>
                      {s.note && <p className="mc-note">{s.note}</p>}
                      <div className="mc-line mc-origin">
                        <b>{price(s.price) || '未标价'}</b>
                        <small>{sourceNames[s.source]}</small>
                        <span className="grow" />
                        <button disabled={!!picks.busy} onClick={() => showSource(s)}>
                          原选稿
                          <ArrowUpRight size={13} />
                        </button>
                      </div>
                    </article>
                  )
                })}
                <Pages
                  label="通过稿"
                  size={DETAIL_SIZE}
                  total={p.approved}
                  offset={position.shots}
                  go={(shots) => to({ ...position, shots })}
                />
              </>
            ) : (
              <div className="mc-quiet">
                <Images size={25} />
                没有可复用的通过稿
                {p.delivered > 0 ? (
                  <button className="md-secondary" onClick={() => select('deliveries')}>
                    查看历史交付
                  </button>
                ) : single ? (
                  <button className="md-primary" onClick={() => launch(id)} disabled={!!picks.busy}>
                    打开商品档案
                  </button>
                ) : p.aliases > 1 ? (
                  <button className="md-secondary" onClick={() => select('matches')}>
                    按货号查看档案
                  </button>
                ) : null}
              </div>
            )}
          </>
        ) : tab === 'deliveries' ? (
          <>
            {!data.deliveries.length ? (
              <div className="mc-quiet">
                <FolderArchive size={24} />
                这件商品还没有交付记录<p>打包成功后可以在这里重新下载。</p>
              </div>
            ) : (
              <>
                <div className="mc-line mc-source-count">
                  <PackageCheck size={15} />
                  <small>价格记录于每次打包时</small>
                </div>
                {data.deliveries.map((d) => (
                  <HistoryRow
                    highlighted={
                      !!detail.target &&
                      'delivery_id' in detail.target &&
                      detail.target.delivery_id === d.id
                    }
                    item={d}
                    key={d.id}
                    open={() =>
                      d.launch
                        ? open({
                            view: 'launch',
                            launchPlan: d.launch.plan,
                            launchPack: d.id,
                            fromCatalog: true,
                            catalogId: id,
                          })
                        : open({
                            view: 'delivery',
                            deliveryId: d.id,
                            fromCatalog: true,
                            catalogId: id,
                          })
                    }
                  />
                ))}
                <Pages
                  label="交付记录"
                  size={DETAIL_SIZE}
                  total={p.delivered}
                  offset={position.deliveries}
                  go={(deliveries) => to({ ...position, deliveries })}
                />
              </>
            )}
          </>
        ) : (
          <>
            {data.members.length > 0 && (
              <div className="mc-joined">
                <div className="mc-line">
                  <h3>已归组 · {p.aliases}</h3>
                  <span className="grow" />
                  <button className="mc-link" disabled={!!picks.busy} onClick={() => join('split')}>
                    <Split size={14} />
                    拆分
                  </button>
                </div>
                {p.aliases > data.members.length && (
                  <p>另有 {p.aliases - data.members.length} 件暂无通过稿或历史交付，仍可拆分。</p>
                )}
                {data.members.map((m) => (
                  <div key={m.id}>
                    <BriefProduct p={m} />
                    {m.skus.length === 1 && (m.has_profile || m.approved > 0) && (
                      <button
                        className="mc-profile-link"
                        disabled={!!picks.busy}
                        onClick={() => launch(m.id)}
                      >
                        查看 {m.skus[0]} 档案 <ChevronRight size={14} />
                      </button>
                    )}
                  </div>
                ))}
              </div>
            )}
            {data.matches.length > 0 && (
              <>
                <h3>同名待核对</h3>
                <p>核对图片和货号后，再决定是否归为同款。</p>
                {data.matches.map((m) => (
                  <div className="mc-pair" key={m.id}>
                    <BriefProduct p={m} />
                    <button className="md-soft" onClick={() => join(m)} disabled={!!picks.busy}>
                      归为同款
                    </button>
                  </div>
                ))}
                <Pages
                  label="同名商品"
                  size={DETAIL_SIZE}
                  total={p.similar}
                  offset={position.matches}
                  go={(matches) => to({ ...position, matches })}
                />
              </>
            )}
          </>
        )}
      </div>
      {data && preview !== undefined && data.shots[preview] && (
        <Preview
          items={data.shots}
          initial={preview}
          picks={picks}
          close={() => zoom(undefined)}
          source={showSource}
        />
      )}
      {data && joining && (
        <Join
          detail={data}
          other={joining === 'split' ? undefined : joining}
          close={() => join(undefined)}
          done={groupDone}
        />
      )}
    </aside>
  )
}

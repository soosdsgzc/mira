import { useState } from 'react'
import {
  ChevronUp,
  CircleAlert,
  ImageOff,
  Layers3,
  ListChecks,
  LoaderCircle,
  PackageOpen,
  PencilRuler,
  Camera,
  X,
} from 'lucide-react'
import { DeskDialog } from './DeskUI'
import { identity, price, title } from './catalog'
import { Art } from './CatalogMedia'
import type { Picks } from './catalogState'

type Props = { picks: Picks; refresh: () => void; toLoft?: () => void; outside?: number }
export function Status({ picks: p, refresh }: Props) {
  if (p.busy)
    return (
      <div role="status" className="mc-alert mc-working">
        <LoaderCircle size={15} className="spin" />
        {p.busy}
      </div>
    )
  if (p.pending)
    return (
      <div className="mc-alert" role="alert">
        <CircleAlert size={16} />
        <span>
          {p.issue ||
            '刚才的' + (p.pending.action === 'campaign' ? '批量改图' : '上架交付') + '结果待核对'}
        </span>
        <button onClick={p.checkAction}>重新查询</button>
        <button onClick={() => void p.continueAction()}>继续这次操作</button>
        <button onClick={p.discard} title="只关闭提示，不取消已创建的任务">
          停止等待
        </button>
      </div>
    )
  if (!p.issue) return null
  return (
    <div className="mc-alert" role="alert">
      <CircleAlert size={16} />
      <span>{p.issue}</span>
      {p.failedEdit && !p.conflict && <button onClick={p.retryEdit}>重试保存</button>}
      {p.conflict || p.offline || p.failedEdit ? (
        <button onClick={refresh}>读取最新选择</button>
      ) : (
        <button onClick={p.discard}>知道了</button>
      )}
    </div>
  )
}

function Basket({ picks: p, refresh, close, outside = 0 }: Props & { close: () => void }) {
  const [confirm, ask] = useState(false)
  const back = () => {
    if (!p.busy) close()
  }
  return (
    <DeskDialog title="已选通过稿" className="mc-dialog mc-basket" close={back}>
      <div className="mc-line mc-basket-head">
        <ListChecks size={20} />
        <h2>已选通过稿</h2>
        <small>
          {p.lines.length} / {p.cart?.limit}
        </small>
        <span className="grow" />
        <button
          className="md-icon"
          disabled={!!p.busy}
          title="关闭已选清单"
          aria-label="关闭已选清单"
          onClick={back}
        >
          <X size={17} />
        </button>
      </div>
      <Status picks={p} refresh={refresh} />
      {outside > 0 && (
        <div className="mc-alert" role="status">
          <CircleAlert size={16} />
          <span>其中 {outside} 张不在当前列表，仍保留在已选清单，可在下方逐张移除。</span>
        </div>
      )}
      {!!p.missing && (
        <div className="mc-alert">
          <CircleAlert size={16} />
          <span>{p.missing} 张已失效，需回到商品重新选择。</span>
          <button disabled={p.blocked} onClick={() => p.clear(true)}>
            移除失效项
          </button>
        </div>
      )}
      <div className="mc-basket-rows">
        {p.lines.length ? (
          p.lines.map(({ ref, item: s, valid }, i) => (
            <div className="mc-line mc-row" key={identity(ref)} data-invalid={!valid}>
              {valid ? (
                <Art shot={s} />
              ) : (
                <span className="mc-art mc-fallback">
                  <ImageOff size={17} />
                </span>
              )}
              <div className="mc-clip">
                <b>{title(s)}</b>
                <small>
                  {s.sku || '无 SKU'} · {s.shot}
                </small>
                <small>{s.batch}</small>
              </div>
              <span className="grow" />
              <b className={!valid ? 'mc-problem' : ''}>
                {valid ? price(s.price) || '未标价' : '已失效'}
              </b>
              <button
                className="md-icon"
                title="移出已选"
                aria-label={'移除第 ' + (i + 1) + ' 张 ' + title(s)}
                disabled={p.blocked}
                onClick={() => p.change([s], false)}
              >
                <X size={15} />
              </button>
            </div>
          ))
        ) : (
          <div className="mc-quiet">
            <Layers3 size={24} />
            暂未选择通过稿
          </div>
        )}
      </div>
      <div className="mc-line mc-basket-foot">
        <button
          className="mc-link"
          disabled={!p.lines.length || p.blocked}
          onClick={() => ask(true)}
        >
          清空已选
        </button>
        <span className="grow" />
        <button className="md-primary" onClick={back} disabled={!!p.busy}>
          返回商品中心
        </button>
      </div>
      {confirm && (
        <DeskDialog
          title="清空已选"
          small
          className="mc-dialog mc-confirm"
          close={() => ask(false)}
        >
          <h3>清空这 {p.lines.length} 张选择？</h3>
          <p>通过稿和已打包的交付记录都会保留。</p>
          <div className="mc-line mc-end">
            <button className="md-secondary" onClick={() => ask(false)}>
              取消
            </button>
            <button
              className="md-primary"
              disabled={p.blocked}
              onClick={() => {
                ask(false)
                p.clear(false)
              }}
            >
              确认清空
            </button>
          </div>
        </DeskDialog>
      )}
    </DeskDialog>
  )
}
export function PickBar({ picks: p, refresh, toLoft, outside = 0 }: Props) {
  const [visible, show] = useState(false)
  const n = p.lines.length
  const disabled = p.blocked || !!p.missing || !n
  const valid = p.lines.filter((l) => l.valid).slice(-4)
  return (
    <>
      <footer className="mc-line mc-bar">
        <button
          className="mc-bag"
          aria-label={'已选 ' + n + ' 张，查看清单'}
          disabled={!n && !visible}
          onClick={() => show(true)}
        >
          {valid.length ? (
            <span className="mc-stack">
              {valid.map((l) => (
                <Art shot={l.item} key={identity(l.ref)} />
              ))}
            </span>
          ) : (
            <ListChecks size={19} />
          )}
          <b>已选 {n} 张</b>
          {!!n && <ChevronUp size={15} />}
        </button>
        {p.missing ? (
          <button className="mc-problem" onClick={() => show(true)}>
            {p.missing} 张失效
          </button>
        ) : (
          <small>{n ? '已保存在本机，改图将创建副本' : '勾选封面，或在详情中选择多张通过稿'}</small>
        )}
        {outside > 0 && (
          <button type="button" className="mc-link" onClick={() => show(true)}>
            当前列表外 {outside} 张 · 查看或移除
          </button>
        )}
        <span className="grow" />
        <button
          className="md-secondary"
          aria-label={`用已选 ${n} 张搭棚`}
          title="用已选中的通过稿进入实景摄影棚，不改动原商品记录"
          disabled={disabled}
          onClick={() => toLoft?.()}
        >
          <Camera size={16} />
          用已选 {n} 张搭棚
        </button>
        <button
          className="md-secondary"
          aria-label="批量改图"
          title="创建独立副本，修改后重新选稿"
          disabled={disabled}
          onClick={() => void p.submit('campaign')}
        >
          <PencilRuler size={16} />
          批量改图
        </button>
        <button
          className="md-primary"
          aria-label="上架交付"
          title="选择尺寸，核对后再打包"
          disabled={disabled}
          onClick={() => void p.submit('delivery')}
        >
          <PackageOpen size={17} />
          上架交付
        </button>
      </footer>
      {visible && (
        <Basket picks={p} refresh={refresh} close={() => show(false)} outside={outside} />
      )}
    </>
  )
}

import { useRef, useState } from 'react'
import {
  ArrowLeft,
  Check,
  ChevronRight,
  Download,
  FileSpreadsheet,
  LoaderCircle,
  RefreshCw,
  Trash2,
  Upload,
  X,
} from 'lucide-react'
import { DeskDialog } from './DeskUI'
import { download, StudioError } from './api'
import { nextId } from './desk'
import { errMsg } from './studio'
import { readPrices } from './campaignDraft'
import { price } from './catalog'
import { Art } from './CatalogMedia'
import {
  pricingApi,
  rowTitle,
  worksheet,
  type PriceDraft,
  type PricePage,
  type PricePreview,
  type PriceRow,
  type PriceSave,
  type PriceSearch,
} from './pricing'

type Props = {
  page: PricePage
  search: PriceSearch
  row?: PriceRow
  close: () => void
  saved: (message: string, focus?: string) => void
  refresh: () => void
}
type Ready = { result: PricePreview; request: PriceSave }
function Changes({ result }: { result: PricePreview }) {
  const count = result.items.reduce((x, i) => x + i.changes, 0)
  const manual = result.items.reduce((x, i) => x + i.manual, 0)
  const total = result.items.reduce((x, i) => x + i.approved, 0)
  const removed = result.items.length === 1 && !result.items[0].after
  return (
    <>
      <div className="pr-intro">
        <h3>
          {!result.changed
            ? '目标价没有变化'
            : removed
              ? '清除这件商品的目标价？'
              : '更新 ' + result.changed + ' 个 SKU 的目标价'}
        </h3>
        {removed ? (
          <p>清除后，交付前将不再按这个目标价核对。原稿和历史包会保留。</p>
        ) : (
          <p>
            共 {total} 张通过稿，<b>{count} 张待改价</b>，{manual}{' '}
            张需人工核对。保存目标价不会修改原稿。
          </p>
        )}
      </div>
      <div className="pr-changes" tabIndex={0} aria-label="目标价变更明细">
        <div className="pr-impact pr-th">
          <span>商品 / SKU</span>
          <span>原目标价</span>
          <span>新目标价</span>
          <span>涉及通过稿</span>
        </div>
        {result.items.map((i) => (
          <div className="pr-impact" key={i.sku}>
            <div className="pr-names">
              <b>{i.name || '未命名商品'}</b>
              <small title={i.sku}>{i.sku}</small>
            </div>
            <span>{i.before || '未设置'}</span>
            <strong data-changed={i.before !== i.after}>{i.after || '清除'}</strong>
            <small>
              {!i.approved
                ? '暂无通过稿'
                : i.manual || i.changes
                  ? [i.changes ? i.changes + ' 待改价' : '', i.manual ? i.manual + ' 需核对' : '']
                      .filter(Boolean)
                      .join(' · ')
                  : i.after
                    ? i.approved + ' 张一致'
                    : i.approved + ' 张'}
            </small>
          </div>
        ))}
      </div>
    </>
  )
}

export default function PricingEditor({ page, row, search, close, saved, refresh }: Props) {
  const [value, write] = useState(row?.check.target || '')
  const [sheet, fill] = useState('')
  const [filename, name] = useState('')
  const [busy, lock] = useState('')
  const [error, fail] = useState('')
  const [notice, tell] = useState('')
  const [ready, review] = useState<Ready>()
  const [outdated, stale] = useState(false)
  const [updated, rebase] = useState(false)
  const [dragging, hover] = useState(false)
  const mutex = useRef(false)
  const attempted = useRef(false)
  const file = useRef<HTMLInputElement>(null)
  const book = worksheet(page.items)
  const clear = !!(ready && 'entry' in ready.request && ready.request.entry.price === null)

  async function run(label: string, fn: () => Promise<void>) {
    if (mutex.current) return
    mutex.current = true
    lock(label)
    fail('')
    tell('')
    try {
      await fn()
    } catch (e) {
      if (e instanceof StudioError && e.code === 'PRICES_CHANGED') {
        stale(true)
        rebase(true)
      }
      fail(errMsg(e))
    } finally {
      lock('')
      mutex.current = false
    }
  }
  function exit() {
    if (busy) return
    if (updated || attempted.current) refresh()
    close()
  }
  function reset() {
    review(undefined)
    fail('')
    tell('')
  }
  async function load(files: File[]) {
    if (!files.length) return
    await run('正在读取价格表', async () => {
      name('')
      fill('')
      if (files.length !== 1) throw Error('请一次选择一份 CSV 价格表')
      const text = await readPrices(files[0])
      if (text.includes('\0')) throw Error('文件不是 UTF-8 文本，请重新导出 CSV')
      fill(text)
      name(files[0].name)
    })
  }
  function preview(remove = false) {
    void run('正在核对 SKU', async () => {
      // Keep the unsaved draft in this dialog. Only rebase on explicit preview after a conflict.
      const revision = updated ? (await pricingApi.query(search)).revision : page.revision
      const draft: PriceDraft = row
        ? { revision, entry: { sku: row.sku, price: remove ? null : value.trim() } }
        : { revision, sheet }
      const result = await pricingApi.preview(draft)
      if (result.revision !== revision) throw Error('价格表已更新，请重新预览')
      review({
        result,
        request: { ...draft, request_id: nextId(), proof: result.proof, confirmed: true },
      })
      stale(false)
    })
  }
  function commit() {
    if (!ready || !ready.result.changed || outdated) return
    attempted.current = true
    void run('正在保存', async () => {
      const result = await pricingApi.save(ready.request)
      saved(
        clear
          ? '已清除目标价'
          : row
            ? '已保存 ' + row.sku + ' 的目标价'
            : '已更新 ' + result.changed + ' 个 SKU 的目标价',
        row?.sku,
      )
    })
  }
  function sample() {
    void run('正在准备模板', async () => {
      tell(
        await download(
          new Blob([book.csv()], { type: 'text/csv;charset=utf-8' }),
          '映造-商品价格表.csv',
        ),
      )
    })
  }
  const title = ready
    ? '核对目标价'
    : row
      ? row.check.target
        ? '修改目标价'
        : '设置目标价'
      : '导入价格表'
  return (
    <DeskDialog
      title={title}
      className={'mc-dialog pr-modal pr-editor' + (row && !ready ? ' pr-single' : '')}
      close={exit}
    >
      <header className="mc-line pr-modal-head">
        {ready && (
          <button className="md-icon" aria-label="返回编辑" disabled={!!busy} onClick={reset}>
            <ArrowLeft size={16} />
          </button>
        )}
        <h2>{title}</h2>
        <span className="grow" />
        <button className="md-icon" aria-label="关闭编辑" onClick={exit} disabled={!!busy}>
          <X size={17} />
        </button>
      </header>
      <div className="pr-form">
        {ready ? (
          <Changes result={ready.result} />
        ) : row ? (
          <form
            id="pr-one-price"
            onSubmit={(e) => {
              e.preventDefault()
              if (value.trim() && !busy) preview()
            }}
          >
            <div className="mc-line pr-product">
              {row.shot && <Art shot={row.shot} />}
              <div className="mc-clip">
                <b>{rowTitle(row)}</b>
                <small>{row.sku}</small>
              </div>
              <span className="grow" />
              {row.check.current && <small>本稿 {price(row.check.current)}</small>}
            </div>
            <label className="pr-field">
              <b>目标单价</b>
              <input
                autoFocus
                value={value}
                aria-label="目标单价"
                inputMode="decimal"
                maxLength={32}
                placeholder="例如 159.90"
                autoComplete="off"
                disabled={!!busy}
                onFocus={(e) => e.currentTarget.select()}
                onChange={(e) => {
                  write(e.target.value)
                  fail('')
                }}
              />
            </label>
            <small>
              作用于相同 SKU 的所有通过稿。不带符号按人民币核对，也支持 $、€、£、₩。最多两位小数。
            </small>
          </form>
        ) : (
          <>
            <div className="mc-line pr-help">
              <div>
                <b>每个 SKU 填一行</b>
                <p>本页模板会带上已设的目标价，空白处请填写单价或删除整行。</p>
              </div>
              <span className="grow" />
              <button className="md-secondary" disabled={!book.count || !!busy} onClick={sample}>
                <Download size={16} />
                下载本页模板{book.count ? ' · ' + book.count : ''}
              </button>
            </div>
            <input
              hidden
              type="file"
              aria-label="选择 CSV 文件"
              accept=".csv,text/csv"
              ref={file}
              onChange={(e) => {
                const files = Array.from(e.target.files || [])
                e.target.value = ''
                void load(files)
              }}
            />
            <button
              className="pr-drop"
              data-drag={dragging}
              disabled={!!busy}
              onClick={() => file.current?.click()}
              onDragOver={(e) => {
                e.preventDefault()
                hover(true)
              }}
              onDragLeave={() => hover(false)}
              onDrop={(e) => {
                e.stopPropagation()
                e.preventDefault()
                hover(false)
                if (!busy) void load(Array.from(e.dataTransfer.files))
              }}
            >
              {filename ? <FileSpreadsheet size={24} /> : <Upload size={22} />}
              <b>{filename || '点击选择或拖入 CSV 文件'}</b>
              <small>UTF-8 编码 · 最多 360 个 SKU · 192 KB 以内</small>
            </button>
            <label className="pr-field">
              <b>也可以粘贴或修改 CSV 内容</b>
              <textarea
                aria-label="价格表内容"
                placeholder={'SKU,价格\nEX-01,159\nEX-02,139.90'}
                disabled={!!busy}
                spellCheck={false}
                value={sheet}
                onChange={(e) => {
                  name('')
                  fill(e.target.value)
                  fail('')
                }}
              />
            </label>
            <small>
              货号区分大小写，请保留前导零。无货币符号按人民币核对。遇到重复或未知货号时，整份表都不会写入。
            </small>
          </>
        )}
      </div>
      {error && (
        <div className="pr-error" role="alert">
          {error}
        </div>
      )}
      {notice && (
        <div className="pr-notice" role="status">
          {notice}
        </div>
      )}
      <footer className="mc-line pr-modal-foot">
        {row?.check.target && !ready ? (
          <button className="mc-link mc-problem" disabled={!!busy} onClick={() => preview(true)}>
            <Trash2 size={15} />
            清除目标价
          </button>
        ) : (
          <small className="pr-local">仅保存在本机</small>
        )}
        <span className="grow" />
        <button className="md-secondary" disabled={!!busy} onClick={ready ? reset : exit}>
          {ready ? '返回修改' : '取消'}
        </button>
        <button
          className="md-primary"
          disabled={
            !!busy ||
            (!ready && !(row ? value : sheet).trim()) ||
            !!(ready && !ready.result.changed && !outdated)
          }
          onClick={() => (ready && !outdated ? commit() : preview(clear))}
        >
          {busy ? (
            <>
              <LoaderCircle size={16} className="spin" />
              {busy}
            </>
          ) : outdated ? (
            <>
              <RefreshCw size={15} />
              重新预览
            </>
          ) : ready ? (
            <>
              <Check size={16} />
              {clear ? '确认清除' : '确认保存'}
            </>
          ) : (
            <>
              预览变更
              <ChevronRight size={16} />
            </>
          )}
        </button>
      </footer>
    </DeskDialog>
  )
}

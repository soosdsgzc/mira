import { useRef, useState } from 'react'
import {
  ArrowRight,
  Check,
  ChevronDown,
  ChevronRight,
  FileSpreadsheet,
  FolderInput,
  ImagePlus,
  Info,
  ListFilter,
  LoaderCircle,
  RotateCcw,
  UploadCloud,
} from 'lucide-react'
import { templateApi } from '../templates'
import { StudioError } from '../api'
import { nextId } from '../desk'
import { series, type Batch, type Table, type Photo, type Input, type Match, type Matches } from './api'
import { type Space, Modal, Picture, ErrorLine, Check as Pick } from './shared'
import {
  mapTable,
  angles,
  fields,
  titles,
  allowed,
  dropped,
  picked,
  readFiles,
  remap,
  patchInput,
  photoGroups,
  mergePhotos,
} from './importModel'

type Review = { batch: Batch; matches: Matches }
export function Intake({
  space: { ui, cache, sync },
  done,
}: {
  space: Space
  done: (ids: string[]) => Promise<void>
}) {
  const tableEl = useRef<HTMLInputElement>(null),
    folderEl = useRef<HTMLInputElement>(null),
    photosEl = useRef<HTMLInputElement>(null)
  const [table, setTable] = useState<Table>()
  const [filename, setName] = useState('')
  const [media, save] = useState<Photo[]>([])
  const [progress, count] = useState('')
  const [over, drag] = useState(false)
  const [checked, choose] = useState<number[]>([])
  const [fix, setFix] = useState<number>()
  const [review, show] = useState<Review>()
  const [only, filter] = useState(false)
  const [fixedRows, retain] = useState<number[]>([])
  const [confirm, ask] = useState(false)
  const [imported, complete] = useState<string[]>([])
  const [sent, remember] = useState('')
  const [returned, setReturned] = useState(false)
  const { act, busy, plan } = ui
  const open = (v: Review, keep?: number[]) => {
    show(v)
    ask(false)
    setFix(undefined)
    remember('')
    setReturned(false)
    if (!keep?.length) retain([])
    choose(
      v.matches.rows.filter((m) => allowed(m) && (!keep || keep.includes(m.index))).map((m) => m.index),
    )
  }
  const inspect = async (b: Batch, keep?: number[]) => {
    const matches = await series.match(b)
    open({ batch: b, matches }, keep)
    if (fix !== undefined && keep?.includes(fix)) retain((ids) => Array.from(new Set([...ids, fix])))
  }
  const resetStale = (keepReturned = false) => {
    choose([])
    filter(false)
    setFix(undefined)
    ask(false)
    retain([])
    remember('')
    if (!keepReturned) setReturned(false)
    ui.fail('')
    ui.tell('')
  }
  const files = (promise: ReturnType<typeof dropped>, mode: 'replace' | 'append' = 'replace') =>
    void act(async () => {
      if (busy) return
      if (sent || imported.length) {
        ui.tell(
          imported.length
            ? '本批已有导入结果；如需调整表格或照片，请先点「去试样」离开本批'
            : '上次导入结果待确认；请先重试确认导入，暂不更换表格或照片',
        )
        return
      }
      try {
        const list = await promise
        const items = await readFiles(list, (n, max) =>
          count(max ? '正在读取照片 ' + n + ' / ' + max : '正在读取表格'),
        )
        let nextMedia: Photo[] = items.media
        let note = ''
        if (mode === 'append') {
          const merged = mergePhotos(media, items.media)
          nextMedia = merged.photos
          if (merged.duplicates) note += '已跳过 ' + merged.duplicates + ' 张重复照片'
          if (merged.collisions.length) {
            if (note) note += '；'
            note +=
              '同名但内容不同的照片已全部保留：' +
              merged.collisions.join('、') +
              '，请在预览中确认使用哪张'
          }
        }
        if (items.table) {
          setTable(items.table)
          setName(list.find((f) => /\.(xlsx|csv)$/i.test(f.file.name))!.file.name)
        }
        if (items.media.length) save(nextMedia)
        resetStale(false)
        cache(true)
        show(undefined)
        if (note) ui.tell(note)
        else if (items.skipped) ui.tell('已跳过 ' + items.skipped + ' 个其他文件')
      } finally {
        count('')
      }
    })
  function pick(el: HTMLInputElement, mode: 'replace' | 'append' = 'replace') {
    const list = Array.from(el.files || [])
    el.value = ''
    if (list.length) files(Promise.resolve(picked(list)), mode)
  }
  function backToSetup() {
    if (busy || sent || imported.length) return
    show(undefined)
    resetStale(true)
    setReturned(true)
    setFix(undefined)
    choose([])
    filter(false)
    ask(false)
    retain([])
  }
  const sample = () =>
    void act(async () => {
      if (busy || sent || imported.length) return
      const { items } = await templateApi.exampleAssets()
      const t: Table = {
        columns: ['货号', '商品名', '卖点', '售价', '正面图'],
        rows: items.map((a, i) => [
          'MIRA-S0' + (i + 1),
          a.product_name,
          a.selling_point,
          a.price,
          a.name,
        ]),
        mapping: { sku: 0, name: 1, selling: 2, price: 3, front: 4 },
      }
      const photos = items.map(({ key, name }) => ({ key, name }))
      setTable(t)
      setName('内置香氛示例 · 3 款')
      save(photos)
      cache(true)
      await inspect(mapTable(t, plan.id, photos))
    })
  const matches = review?.matches
  const problem = matches?.rows.filter((r) => r.result === 'conflict').length || 0
  const rows =
    matches?.rows.filter((m) => !only || m.result === 'conflict' || fixedRows.includes(m.index)) || []
  const hidden = checked.filter((i) => !rows.some((m) => m.index === i)).length
  const possible = matches?.rows.filter(allowed).map((x) => x.index) || []
  const fixed = fix !== undefined ? matches?.rows[fix] : undefined
  const finished = matches?.rows.filter((m) => m.result === 'same' && m.unit).map((m) => m.unit!) || []
  const pending = !!sent
  const locked = busy || pending
  const continueWith = () => void act(() => done([...new Set([...imported, ...finished])].slice(0, 30)))
  const apply = () =>
    void act(async () => {
      if (!review) return
      const key = sent || nextId()
      remember(key)
      try {
        const res = await series.apply(review.batch, review.matches.token, checked, key)
        remember('')
        const all = [...new Set([...imported, ...res.units])]
        complete(all)
        ask(false)
        sync()
        const next = await series.match(review.batch)
        open({ batch: review.batch, matches: next }, [])
        filter(next.rows.some((m) => m.result === 'conflict'))
        ui.tell('已新建 ' + res.added + ' 款，补全 ' + res.filled + ' 款')
        cache(next.rows.some((m) => m.result === 'conflict' || allowed(m)))
      } catch (error) {
        // 明确的 4xx 拒绝说明没有写入，可安全换新请求；断网/5xx 结果未知时保留
        // 原请求编号，只允许用同一编号重试，避免重复写入。
        if (
          error instanceof StudioError &&
          error.status !== undefined &&
          error.status >= 400 &&
          error.status < 500
        )
          remember('')
        throw error
      }
    })
  return (
    <>
      <input
        ref={tableEl}
        hidden
        type="file"
        aria-label="选择商品表"
        accept=".csv,.xlsx"
        onChange={(e) => pick(e.target, 'replace')}
      />
      <input
        hidden
        multiple
        type="file"
        aria-label="选择照片文件夹"
        ref={(el) => {
          folderEl.current = el
          el?.setAttribute('webkitdirectory', '')
        }}
        onChange={(e) => pick(e.target, 'replace')}
      />
      <input
        ref={photosEl}
        hidden
        multiple
        type="file"
        aria-label="选择多张照片"
        accept="image/png,image/jpeg,image/webp"
        onChange={(e) => pick(e.target, 'append')}
      />
      {!review ? (
        <main
          className="sr-intake"
          data-over={over}
          onDragOver={(e) => {
            e.preventDefault()
            drag(true)
          }}
          onDragLeave={(e) => {
            if (!e.currentTarget.contains(e.relatedTarget as Node)) drag(false)
          }}
          onDrop={(e) => {
            e.preventDefault()
            drag(false)
            if (!busy) files(dropped(e.dataTransfer), 'replace')
          }}
        >
          <section className="sr-import-body">
            <div className="sr-intro">
              <span className="sr-tag">
                <UploadCloud size={14} />
                本机导入
              </span>
              <h2>把一批新品放在一起</h2>
              <p>将商品表和照片文件夹拖到这里，或分别选择文件。先看匹配结果，再确认建档。</p>
              {returned && (
                <p className="sr-return-note" role="status">
                  已保留当前商品表、表头对应关系和 {media.length} 张照片；调整后点「预览匹配」会重新预览，并重置之前逐行调整的匹配。
                </p>
              )}
            </div>
            <div className="sr-drops">
              <button disabled={busy} onClick={() => tableEl.current?.click()}>
                <span className="sr-docart">
                  <FileSpreadsheet size={28} />
                </span>
                <b>{filename || '选择商品表'}</b>
                <small>
                  {table
                    ? table.rows.length + ' 款商品 · ' + table.columns.length + ' 列'
                    : 'CSV 或 XLSX · 首张可见工作表'}
                </small>
                <span className="sr-faux">
                  {table ? '更换表格' : '浏览文件'} <ArrowRight size={14} />
                </span>
              </button>
              <div className="sr-photodrop">
                {media.length ? (
                  <div className="sr-photo-stack">
                    {media.slice(0, 3).map((p, i) => (
                      <Picture key={i} media={p.key} />
                    ))}
                  </div>
                ) : (
                  <span className="sr-docart">
                    <FolderInput size={28} />
                  </span>
                )}
                <b>{media.length ? media.length + ' 张商品照' : '匹配商品照片'}</b>
                <small>PNG、JPG 或 WebP · 每款最多 6 张</small>
                <div className="sr-inline">
                  <button
                    disabled={busy}
                    title={
                      media.length
                        ? '重新选择整个文件夹，替换当前照片组'
                        : '选择照片文件夹'
                    }
                    onClick={() => folderEl.current?.click()}
                  >
                    {media.length ? '更换整组照片' : '选择文件夹'}
                  </button>
                  <button
                    disabled={busy}
                    title={
                      media.length
                        ? '把新照片追加到当前照片，保留已有照片并跳过完全重复的文件'
                        : '选择多张照片'
                    }
                    onClick={() => photosEl.current?.click()}
                  >
                    <ImagePlus size={14} />
                    {media.length ? '补选照片' : '选多张'}
                  </button>
                </div>
                {media.length > 0 && (
                  <small className="sr-photo-help">
                    已有 {media.length} 张：「补选照片」只追加并跳过完全重复的文件；「更换整组照片」或拖入新照片会替换整组。同名但内容不同的照片会全部保留，并在预览中确认使用哪张。
                  </small>
                )}
              </div>
            </div>
            {table ? (
              <details open className="sr-mapping">
                <summary>
                  <ChevronDown size={15} />
                  核对表头对应关系
                </summary>
                <div>
                  {Object.entries(fields).map(([field, title]) => (
                    <label key={field}>
                      {title}
                      {['sku', 'name'].includes(field) ? ' *' : ''}
                      <select
                        disabled={busy}
                        value={table.mapping[field] ?? ''}
                        onChange={(e) => setTable(remap(table, field, e.target.value))}
                      >
                        <option value="">
                          {Object.hasOwn(angles, field) ? '按照片名匹配' : '不导入'}
                        </option>
                        {table.columns.map((h, i) => (
                          <option value={i} key={i}>
                            {h || '第 ' + (i + 1) + ' 列'}
                          </option>
                        ))}
                      </select>
                    </label>
                  ))}
                </div>
              </details>
            ) : (
              <div className="sr-example">
                <div className="sr-split">
                  <strong>表格与文件名示例</strong>
                  <button
                    className="la-link"
                    disabled={busy || pending || imported.length > 0}
                    onClick={sample}
                  >
                    用 3 款示例预览 <ChevronRight size={14} />
                  </button>
                </div>
                <div className="sr-tabwrap">
                  <table>
                    <thead>
                      <tr>
                        {['货号', '商品名', '规格', '卖点', '售价', '正面图'].map((x) => (
                          <th key={x}>{x}</th>
                        ))}
                      </tr>
                    </thead>
                    <tbody>
                      <tr>
                        {['M-001', '冰蓝香氛', '50ml', '清新木调', '199', 'M-001_正面.png'].map((x) => (
                          <td key={x}>{x}</td>
                        ))}
                      </tr>
                    </tbody>
                  </table>
                </div>
              </div>
            )}
            <small className="sr-hint">
              <Info size={14} />
              按货号精确匹配。照片可命名为「货号_正面」「货号_侧面」「货号_细节」，也可以在表中填写完整文件名。请将公式粘贴为值，货号建议用文本格式。
            </small>
            {over && (
              <div className="sr-drop">
                <UploadCloud size={38} />
                松开读取商品表和照片
              </div>
            )}
          </section>
        </main>
      ) : (
        <main className="sr-intake-result">
          <header className="sr-split">
            <div>
              <h2>核对商品与照片</h2>
              <small>
                {review.batch.rows.length} 款 · {review.batch.files.length} 张照片 · {problem} 款需要处理
              </small>
              <p className="sr-return-note">
                返回「调整表格与照片」会保留当前表格、表头对应关系和照片；重新预览会重新匹配并重置逐行调整。
              </p>
            </div>
            <div className="sr-inline">
              <button className="md-secondary" aria-pressed={only} onClick={() => filter(!only)}>
                <ListFilter size={15} />
                {only ? '显示全部' : '仅看冲突'}
              </button>
              <button
                className="md-secondary"
                aria-label="重新选表"
                disabled={busy || pending || imported.length > 0}
                title={
                  pending
                    ? '上次导入结果待确认，请先重试确认导入'
                    : imported.length
                      ? '本批已导入，先点「去试样」继续'
                      : '返回录入页调整表格与照片；重新预览会重置逐行调整'
                }
                onClick={backToSetup}
              >
                <RotateCcw size={14} />
                调整表格与照片
              </button>
            </div>
          </header>
          <div className="sr-sheet sr-scroll">
            <table>
              <thead>
                <tr>
                  <th>
                    <Pick
                      label="选择可导入的全部商品"
                      disabled={!possible.length || only || locked}
                      value={!!possible.length && checked.length === possible.length}
                      onChange={(v) => {
                        choose(v ? possible : [])
                        remember('')
                      }}
                    />
                  </th>
                  <th>商品 / 货号</th>
                  <th>匹配照片</th>
                  <th>规格</th>
                  <th>方案价</th>
                  <th>核对结果</th>
                  <th>操作</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((m) => (
                  <tr key={m.index} data-warning={m.result === 'conflict'}>
                    <td>
                      <Pick
                        label={'选择第 ' + (m.index + 1) + ' 款'}
                        disabled={!allowed(m) || locked}
                        value={checked.includes(m.index)}
                        onChange={(v) => {
                          remember('')
                          choose(v ? [...checked, m.index] : checked.filter((x) => x !== m.index))
                        }}
                      />
                    </td>
                    <td>
                      <b>{m.card?.name || review.batch.rows[m.index].name || '待补商品名'}</b>
                      <small>{m.sku || '待补货号'}</small>
                    </td>
                    <td>
                      <button
                        className="sr-minirow"
                        disabled={locked}
                        onClick={() => setFix(m.index)}
                        aria-label={'核对 ' + m.sku + ' 的照片'}
                      >
                        {Object.values(m.matched).map((j, i) => (
                          <Picture key={i} media={review.batch.files[j].key} />
                        ))}
                        {!Object.keys(m.matched).length && '未选照片'}
                      </button>
                    </td>
                    <td>{m.card?.facts || '—'}</td>
                    <td>{m.price || '—'}</td>
                    <td>
                      <span className="sr-pill" data-kind={m.result}>
                        {titles[m.result]}
                      </span>
                      {[...m.reasons, ...m.retain].map((x, i) => (
                        <small key={i}>{x}</small>
                      ))}
                    </td>
                    <td>
                      <button
                        className="la-link"
                        disabled={locked}
                        onClick={() => setFix(m.index)}
                      >
                        核对
                        <ChevronRight size={13} />
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
            {!rows.length && (
              <div className="sr-loading">
                <Check size={18} />
                没有需要处理的冲突
              </div>
            )}
          </div>
          {review.matches.unused.length > 0 && (
            <details className="sr-unused">
              <summary>{review.matches.unused.length} 张照片未使用</summary>
              <p>{review.matches.unused.map((i) => review.batch.files[i].name).join('、')}</p>
            </details>
          )}
        </main>
      )}
      <footer className="sr-footer">
        <small>
          {progress ||
            (pending
              ? '上次导入请求的结果尚未确认；请重试确认导入（会沿用同一请求，不会重复写入），确认前不能更换表格、照片或调整选择。'
              : imported.length
                ? '本批已导入 ' +
                  imported.length +
                  ' 款。可点「去试样」继续；如需调整表格或照片，请先离开本批。'
                : hidden
                  ? '另有 ' + hidden + ' 款已选商品未显示，切换「显示全部」即可查看。'
                  : review
                    ? '已有资料只补空白。原图、核价表和其他店铺不会改变。'
                    : returned
                      ? '已保留表格、表头对应关系和 ' +
                        media.length +
                        ' 张照片；调整后点「预览匹配」会重新预览并重置逐行调整。'
                      : '每批最多 30 款，表格不超过 2 MB。允许先建档再补照片。')}
        </small>
        <div className="sr-inline">
          {review && (imported.length || finished.length) ? (
            <button
              className={checked.length ? 'md-secondary' : 'md-primary'}
              disabled={busy || pending}
              onClick={continueWith}
            >
              去试样 <ArrowRight size={15} />
            </button>
          ) : null}
          {review ? (
            <button className="md-primary" disabled={busy || !checked.length} onClick={() => ask(true)}>
              导入选中 {checked.length} 款
            </button>
          ) : (
            <button
              disabled={!table || busy}
              className="md-primary"
              onClick={() => void act(() => inspect(mapTable(table!, plan.id, media)))}
            >
              预览匹配 <ArrowRight size={15} />
            </button>
          )}
        </div>
      </footer>
      {review && fixed && !locked && (
        <Correct
          key={fix}
          uiError={ui.error}
          busy={busy}
          batch={review.batch}
          match={fixed}
          unused={review.matches.unused}
          close={() => {
            ui.fail('')
            setFix(undefined)
          }}
          commit={(b) => void act(() => inspect(b, [...checked, fixed.index]))}
        />
      )}
      {confirm && review && (
        <Modal
          title="确认写入商品档案"
          blocked={busy}
          close={() => ask(false)}
          footer={
            <>
              <button disabled={busy} onClick={() => ask(false)} className="md-secondary">
                返回核对
              </button>
              <button disabled={busy} onClick={apply} className="md-primary">
                {busy && <LoaderCircle className="spin" size={14} />}确认导入
              </button>
            </>
          }
        >
          <p>
            将 {checked.length} 款商品加入「{plan.scheme.name}
            」。基础档案各店铺共用，售价只填本方案空位。已有内容全部保留。
          </p>
          <div className="sr-resume">
            {review.matches.rows
              .filter((m) => checked.includes(m.index))
              .map((m) => (
                <div key={m.index}>
                  <span>
                    <b>{m.sku}</b> {m.card?.name || review.batch.rows[m.index].name}
                  </span>
                  <small>{titles[m.result]}</small>
                </div>
              ))}
          </div>
          <ErrorLine message={ui.error} />
        </Modal>
      )}
    </>
  )
}

function Correct({
  batch,
  match,
  uiError,
  busy,
  close,
  commit,
  unused,
}: {
  batch: Batch
  match: Match
  unused: number[]
  uiError: string
  busy: boolean
  close: () => void
  commit: (b: Batch) => void
}) {
  const [entry, set] = useState<Input>(batch.rows[match.index])
  const patch = (v: Partial<Input>) => set({ ...entry, ...v })
  const keys = ['sku', 'name', 'price', 'facts', 'selling'] as const
  const options = Object.entries(angles)
  const [active, target] = useState(options.find(([k]) => match.matched[k] == null)?.[0] || 'front')
  const title = options.find(([k]) => k === active)![1]
  const groups = photoGroups(batch.files, unused, entry, match.matched)
  const suggestions = groups.flatMap((g) => g.items).filter((t) => t.group < 2)
  function assign(k: string, v: string) {
    const choices = { ...entry.choices }
    if (v === 'auto') delete choices[k]
    else choices[k] = v === 'skip' ? null : Number(v)
    patch({ choices })
  }
  const slot = (k: string) => (Object.hasOwn(entry.choices, k) ? entry.choices[k] : match.matched[k])
  const taken = new Set(options.map(([k]) => slot(k)))
  const pending = suggestions.filter((t) => !taken.has(t.i)).length
  const edited = entry !== batch.rows[match.index]
  return (
    <Modal
      title={'核对商品 · 第 ' + (match.index + 1) + ' 行'}
      blocked={busy}
      close={close}
      wide
      footer={
        <>
          <button className="md-secondary" disabled={busy} onClick={close}>
            取消
          </button>
          <button
            className="md-primary"
            disabled={busy}
            onClick={() => commit(patchInput(batch, match.index, entry))}
          >
            更新匹配
          </button>
        </>
      }
    >
      {edited && !uiError ? (
        <div role="status" className="sr-await">
          <Info size={16} />
          已调整本行，点「更新匹配」重新检查。
        </div>
      ) : (
        <ErrorLine message={uiError || match.reasons.join(' · ')} />
      )}
      <div className="sr-correct">
        {keys.map((k) => (
          <label key={k}>
            {fields[k]}
            <input
              aria-label={fields[k]}
              value={entry[k]}
              onChange={(e) => patch({ [k]: e.target.value })}
              maxLength={k === 'price' ? 32 : k === 'sku' ? 100 : k === 'name' ? 120 : 300}
            />
          </label>
        ))}
      </div>
      <div className="sr-label">选择对应的商品照片</div>
      {!!suggestions.length && (
        <div className="sr-suggest">
          <div>
            <label>
              点选照片填入
              <select
                aria-label="快速分配角度"
                value={active}
                disabled={busy}
                onChange={(e) => target(e.target.value)}
              >
                {options.map(([k, name]) => (
                  <option key={k} value={k}>
                    {name}
                  </option>
                ))}
              </select>
            </label>
            <small>{pending ? pending + ' 张未分配' : '已全部分配'}，优先显示同货号照片</small>
          </div>
          <div className="sr-suggestions sr-scroll">
            {suggestions.map(({ i, file, path }) => {
              const used = options.find(([k]) => slot(k) === i)
              return (
                <button
                  type="button"
                  key={i}
                  title={path}
                  aria-label={'将 ' + path + ' 用作' + title}
                  aria-pressed={slot(active) === i}
                  disabled={busy || (!!used && used[0] !== active)}
                  onClick={() => assign(active, String(i))}
                >
                  <Picture media={file.key} />
                  <span>
                    {file.name}
                    {file.folder && <small>{file.folder}</small>}
                  </span>
                  {used && (
                    <strong>
                      <Check size={12} />
                      {used[1]}
                    </strong>
                  )}
                </button>
              )
            })}
          </div>
        </div>
      )}
      <div className="sr-relink">
        {options.map(([k, title]) => {
          const picked = entry.choices[k],
            idx = slot(k)
          const preview =
            idx != null ? (
              <Picture media={batch.files[idx].key} />
            ) : (
              <span className="sr-placeholder">
                <ImagePlus size={17} />
              </span>
            )
          return (
            <div key={k}>
              {suggestions.length ? (
                <button
                  className="sr-choose-slot"
                  aria-label={'快速分配至' + title}
                  aria-pressed={k === active}
                  disabled={busy}
                  onClick={() => target(k)}
                >
                  {preview}
                </button>
              ) : (
                preview
              )}
              <label>
                {title}
                <select
                  aria-label={title + '对应照片'}
                  value={picked === undefined ? 'auto' : picked === null ? 'skip' : picked}
                  disabled={busy}
                  onFocus={() => target(k)}
                  onChange={(e) => assign(k, e.target.value)}
                >
                  <option value="auto">
                    自动匹配
                    {match.matched[k] != null && !Object.hasOwn(batch.rows[match.index].choices, k)
                      ? ' · ' + batch.files[match.matched[k]].name
                      : ''}
                  </option>
                  <option value="skip">跳过这个角度</option>
                  {groups.map((g) => (
                    <optgroup key={g.title} label={g.title}>
                      {g.items.map(({ i, path }) => (
                        <option key={i} value={i}>
                          {path}
                        </option>
                      ))}
                    </optgroup>
                  ))}
                </select>
              </label>
            </div>
          )
        })}
      </div>
      {!!match.retain.length && <p>{match.retain.join(' · ')}</p>}
      <small>仅更新本次导入预览。要修改已有资料，请回到商品档案。</small>
    </Modal>
  )
}

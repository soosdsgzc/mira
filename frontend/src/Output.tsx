import { copyText } from './layout'
import { download } from './api'
import { Print, renderPNG, useArtwork } from './Artwork'
import { placement, defaultBoard } from './recipe'
import { useRef, useState, type CSSProperties } from 'react'
import {
  Check,
  ArrowDownToLine,
  AlertTriangle,
  ChevronRight,
  Columns2,
  SplitSquareHorizontal,
  Wrench,
} from 'lucide-react'
import { api, getBlob, StudioError, type Channel, type Output } from './api'
import { fromAsset } from './document'
import { Button, Photo, Select } from './ui'
import { errMsg, type Studio } from './studio'

export function Compare({ s }: { s: Studio }) {
  const options = [...s.history]
  if (!s.demo && s.asset) options.unshift(fromAsset(s.asset))
  const [left, L] = useState(s.a?.id)
  const [right, R] = useState(s.b?.id)
  const [split, setSplit] = useState(true)
  const [percent, set] = useState(50)
  const a = options.find((p) => p.id === left),
    b = options.find((p) => p.id === right)
  if (!a || !b)
    return (
      <div className="blank">
        <Columns2 />
        <h3>需要两张图进行比较</h3>
        <p>导入原图并生成后，可以在这里比较不同版本。</p>
        <button className="btn bevel" onClick={s.close}>
          回到画布
        </button>
      </div>
    )
  const items: [string, string][] = options.map((p) => [p.id, p.name])
  return (
    <>
      <div className="row filters">
        <strong>A</strong>
        <Select label="版本 A" items={items} value={a.id} change={L} />
        <div className="grow" />
        <div className="segment bevel row">
          <Button
            icon={SplitSquareHorizontal}
            label="滑动对比"
            active={split}
            onClick={() => setSplit(true)}
          />
          <Button
            icon={Columns2}
            label="并排对比"
            active={!split}
            onClick={() => setSplit(false)}
          />
        </div>
        <div className="grow" />
        <strong>B</strong>
        <Select label="版本 B" items={items} value={b.id} change={R} />
      </div>
      <div
        className={'comparison ' + (split ? 'split' : 'pair')}
        style={{ '--pct': percent + '%' } as CSSProperties}
      >
        <Photo pic={a} fit="contain" />
        <Photo pic={b} fit="contain" />
        {split && (
          <>
            <span className="divider">
              <i>‹　›</i>
            </span>
            <input
              type="range"
              aria-label="对比分割线"
              value={percent}
              onChange={(e) => set(+e.target.value)}
            />
          </>
        )}
      </div>
      <footer>
        <small>
          {a.id === b.id
            ? '两侧是同一张图片'
            : split
              ? '拖动中线检查主体细节'
              : '并排检查构图与色调'}
        </small>
        <div className="grow" />
        <button className="btn primary" disabled={s.busy} onClick={() => s.activate(b)}>
          {b.asset ? '查看原图' : '使用版本 B'}
          <ChevronRight size={18} />
        </button>
      </footer>
    </>
  )
}
type Result = { key: string; output?: Output; example?: Blob; error?: string; conflict?: boolean }
export function originalRepairFilename(name: string | undefined, width: number, height: number) {
  const cleaned = Array.from(
    String(name || '商品图')
      .normalize('NFC')
      .replace(/[\p{Extended_Pictographic}\u{FE0F}\u{200D}]/gu, '')
      .replace(/[\\/:*?"<>|\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]+/g, '_')
      .replace(/\.{2,}/g, '_')
      .replace(/\s+/g, '_'),
  )
    .slice(0, 40)
    .join('')
    .replace(/^[._]+|[._]+$/g, '')
  const stem = cleaned || '商品图'
  return stem + '-原尺寸修复-' + width + 'x' + height + '.png'
}

export function ExportView({ s }: { s: Studio }) {
  const { channels } = s.service
  const [picked, pick] = useState([s.doc.ratio as string])
  const [version, select] = useState(s.focusId || s.selected?.id || s.b?.id)
  const [text, change] = useState('')
  const [results, set] = useState<Result[]>([])
  const [warning, warn] = useState('')
  const [stage, step] = useState<'select' | 'confirm' | 'done'>('select')
  const [originalPick, setOriginalPick] = useState(false)
  const [originalDone, setOriginalDone] = useState<{ name: string; message: string }>()
  const originalBusy = useRef(false)
  const options = [...s.history, ...(s.data?.assets.map(fromAsset) ?? [])]
  const pic = options.find((p) => p.id === version) ?? s.selected
  const art = useArtwork(s, pic)
  const chosen = channels.filter((c) => picked.includes(c.key))
  const [archive, view] = useState(false)
  const outputs = s.data?.exports ?? []
  const texts = [...chosen.map((c) => copyText(art.recipe.boards[c.key])), text.trim()].filter(
    Boolean,
  )
  const repairOriginal = !s.demo && pic?.version?.kind === 'repair'
  const originalMode = repairOriginal && originalPick
  const originalTexts = Array.from(
    new Set(
      [
        ...(art.style.texts ?? []),
        ...channels.map((c) => copyText(art.recipe.boards[c.key])),
        text.trim(),
      ].filter(Boolean),
    ),
  )
  if (!pic)
    return (
      <div className="blank">
        <ArrowDownToLine />
        <h3>还没有可导出的图片</h3>
        <p>请先导入一张商品图。</p>
        <button className="btn bevel" onClick={s.close}>
          回到画布
        </button>
      </div>
    )
  function save(out: Output) {
    void s.act(async () => {
      warn(await download(await getBlob(out.file_url), out.filename))
    })
  }
  const precheck = () =>
    s.act(async () => {
      warn('')
      const checkTexts = originalMode ? originalTexts : texts
      if (!s.demo || checkTexts.length) {
        const check = s.demo
          ? await api.checkSample(checkTexts)
          : await api.check(s.id, pic.version?.id, checkTexts)
        if (!check.passed) {
          warn(
            '请修改命中的文案 · ' +
              check.hits.map((h) => h.term + '（' + h.suggestion + '）').join('、'),
          )
          return
        }
      }
      step('confirm')
    })
  function writeOriginal() {
    if (!pic?.version || pic.version.kind !== 'repair' || originalBusy.current) return
    const versionUrl = pic.version.file_url
    const width = pic.width,
      height = pic.height
    const filename = originalRepairFilename(s.data?.info.name, width, height)
    originalBusy.current = true
    setOriginalDone(undefined)
    void s
      .act(async () => {
        const blob = await getBlob(versionUrl)
        const message = await download(blob, filename)
        setOriginalDone({ name: filename, message })
        warn(message)
        step('done')
      })
      .finally(() => {
        originalBusy.current = false
      })
  }
  function write(list: Channel[], overwrite = false) {
    void s.act(async () => {
      const items: Result[] = overwrite ? results.filter((r) => !r.conflict) : []
      for (const c of list) {
        const key = c.key
        try {
          if (s.demo) items.push({ key, example: await renderPNG(art, c) })
          else
            items.push({
              key,
              output: await api.export(s.id, pic!.version?.id, key, texts, overwrite, {
                asset_id: pic!.asset?.id,
                render: () => renderPNG(art, c),
              }),
            })
        } catch (e) {
          items.push({
            key,
            error: errMsg(e),
            conflict: e instanceof StudioError && e.code === 'OVERWRITE_CONFIRMATION_REQUIRED',
          })
        }
      }
      set(items)
      step('done')
      if (!s.demo) await s.refresh()
    })
  }
  const conflicts = channels.filter((c) => results.some((r) => r.key === c.key && r.conflict))
  if (stage === 'done' && originalDone)
    return (
      <>
        <h3>
          {originalDone.message.startsWith('已存到')
            ? '原尺寸修复图已保存'
            : '原尺寸修复图已开始下载'}
        </h3>
        <div className="entry row">
          <strong>原尺寸</strong>
          <span className="grow truncate">{originalDone.name}</span>
          <span>{originalDone.message}</span>
        </div>
        <p>此文件直接来自已确认的本机修复版本，不含后来画布的文案、光影及排版。</p>
        <footer>
          <span className="grow" />
          <button className="btn primary" onClick={s.close} disabled={s.busy}>
            完成
          </button>
        </footer>
      </>
    )
  if (stage === 'done')
    return (
      <>
        <h3>
          {s.demo
            ? '示例 PNG 已就绪'
            : results.some((r) => r.output)
              ? '成功写入 ' + results.filter((r) => r.output).length + ' 个本地文件'
              : conflicts.length
                ? '同名文件需要确认'
                : '导出未完成'}
        </h3>
        {results.map((r) => (
          <div className="entry row" key={r.key}>
            <strong>{r.key}</strong>
            {r.error ? (
              <span className="warn">{r.conflict ? '文件已存在，尚未覆盖' : r.error}</span>
            ) : (
              <>
                <span className="grow truncate">{r.output?.filename ?? 'LUNE 示例'}</span>
                <Button
                  icon={Wrench}
                  label={'本机处理 ' + r.key}
                  className="bevel"
                  disabled={s.busy}
                  onClick={() =>
                    void s.act(() =>
                      s.processOutputs([
                        {
                          name: r.output?.filename ?? 'LUNE.png',
                          ratio: r.key,
                          data: r.output?.file_url ?? r.example!,
                        },
                      ]),
                    )
                  }
                />
                <Button
                  icon={ArrowDownToLine}
                  label={'下载 ' + r.key}
                  className="bevel"
                  disabled={s.busy}
                  onClick={() =>
                    r.output
                      ? save(r.output)
                      : void s.act(async () =>
                          warn(
                            await download(r.example!, 'LUNE-' + r.key.replace(':', 'x') + '.png'),
                          ),
                        )
                  }
                >
                  下载 PNG
                </Button>
              </>
            )}
          </div>
        ))}
        {warning && <p role="status">{warning}</p>}
        <footer>
          {conflicts.length > 0 && (
            <button className="btn bevel" disabled={s.busy} onClick={() => write(conflicts, true)}>
              确认覆盖 {conflicts.length} 个同名文件
            </button>
          )}
          <button className="btn primary" onClick={s.close} disabled={s.busy}>
            完成
          </button>
        </footer>
      </>
    )
  return (
    <>
      <div className="row filters">
        <Select
          label="导出版本"
          items={options.map((v) => [v.id, v.name])}
          value={pic.id}
          change={(v) => {
            select(v)
            setOriginalPick(false)
            setOriginalDone(undefined)
            step('select')
            warn('')
          }}
        />
        <small>
          {pic.width} × {pic.height} px
        </small>
        <div className="grow" />
        <button
          className="btn bevel"
          disabled={s.busy}
          onClick={() => {
            s.focus(pic.id)
            s.setView('boards')
          }}
        >
          调整画板
        </button>
        {!!outputs.length && (
          <button className="btn bevel" onClick={() => view(!archive)}>
            {archive ? '返回裁切' : '已导出 ' + outputs.length}
          </button>
        )}
      </div>
      {archive && warning && <p role="status">{warning}</p>}
      {archive ? (
        outputs.map((out) => (
          <div className="entry row" key={out.id}>
            <span className="grow truncate">{out.filename}</span>
            <Button
              icon={Wrench}
              label={'本机处理 ' + out.filename}
              className="bevel"
              disabled={s.busy}
              onClick={() =>
                void s.act(() =>
                  s.processOutputs([
                    { name: out.filename, ratio: out.channel_key, data: out.file_url },
                  ]),
                )
              }
            />
            <button className="btn bevel" disabled={s.busy} onClick={() => save(out)}>
              下载 PNG
            </button>
          </div>
        ))
      ) : (
        <>
          {repairOriginal && pic.version && (
            <button
              type="button"
              className={'original-export-option' + (originalMode ? ' active' : '')}
              aria-pressed={originalMode}
              disabled={s.busy}
              onClick={() => {
                setOriginalPick(true)
                pick([])
                setOriginalDone(undefined)
                step('select')
                warn('')
              }}
            >
              <div className="row">
                <strong>
                  原尺寸修复图 {pic.width} × {pic.height}
                </strong>
                <span className="grow" />
                <i>{originalMode && <Check size={15} />}</i>
              </div>
              <small>
                直接采用已确认的本机修复版本文件（PNG），不含后来画布的文案、光影及排版；下载不会自动覆盖同名文件。
              </small>
            </button>
          )}
          <div className="crops">
            {channels.map((c) => {
              const chosen = picked.includes(c.key)
              const cropped = placement(pic, c, art.recipe.boards[c.key] ?? defaultBoard).cropped
              const style = {
                aspectRatio: c.width + '/' + c.height,
                width: c.width >= c.height ? '100%' : 'auto',
                height: c.width >= c.height ? 'auto' : '100%',
              }
              return (
                <button
                  key={c.key}
                  disabled={s.busy}
                  aria-pressed={chosen}
                  onClick={() => {
                    setOriginalDone(undefined)
                    if (originalPick) {
                      setOriginalPick(false)
                      pick([c.key])
                    } else {
                      pick(chosen ? picked.filter((key) => key !== c.key) : [...picked, c.key])
                    }
                    step('select')
                    warn('')
                  }}
                >
                  <div className="row">
                    <strong>{c.key}</strong>
                    <span className="grow" />
                    <i>{chosen && <Check size={15} />}</i>
                  </div>
                  <div className="crop">
                    <div style={style}>
                      <Print a={art} channel={c} />
                    </div>
                  </div>
                  <span>
                    {c.width} × {c.height}
                  </span>
                  <small>
                    {cropped ? (
                      <>
                        <AlertTriangle size={13} />
                        存在裁切
                      </>
                    ) : (
                      '完整构图'
                    )}
                  </small>
                </button>
              )
            })}
          </div>
          <p>
            {originalMode
              ? '当前选择原尺寸修复图：直接下载已确认的本机修复版本 PNG，不含后来画布的文案、光影及排版；仍需检查文案并人工确认。'
              : s.demo
                ? '示例会按画板设置合成 PNG，直接下载到本机。'
                : '当前为画板导出：按画板合成图像、可见文案和光影。检查所有文字层、所选画板文案与补充文案，未识别图中原有文字。'}
          </p>
          {!s.demo && (
            <input
              aria-label="补充检查文案"
              placeholder="输入补充文案进行检查（可选）"
              maxLength={2000}
              value={text}
              onChange={(e) => {
                change(e.target.value)
                step('select')
                warn('')
              }}
            />
          )}
          {art.error && (
            <p role="alert" className="warn">
              {art.error}
            </p>
          )}
          {warning && <p className="warn">{warning}</p>}
          <footer>
            <small>
              {stage === 'confirm'
                ? s.demo
                  ? '确认生成示例文件'
                  : originalMode
                    ? '文案检查通过，请确认下载原尺寸修复图'
                    : '文案检查通过，请确认裁切'
                : originalMode
                  ? '已选原尺寸修复图 ' + pic.width + ' × ' + pic.height
                  : '已选 ' + picked.length + ' 种规格'}
            </small>
            <span className="grow" />
            <button
              className="btn primary"
              disabled={s.busy || (!originalMode && !picked.length)}
              onClick={() =>
                stage === 'select' ? precheck() : originalMode ? writeOriginal() : write(chosen)
              }
            >
              {s.busy
                ? '处理中…'
                : stage === 'confirm'
                  ? originalMode
                    ? '确认下载原尺寸修复图'
                    : '确认导出 PNG'
                  : s.demo
                    ? '预览确认'
                    : '检查文案'}
            </button>
          </footer>
        </>
      )}
    </>
  )
}

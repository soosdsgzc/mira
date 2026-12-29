import { useEffect, useRef, useState } from 'react'
import {
  Check,
  ChevronLeft,
  ChevronRight,
  FileSpreadsheet,
  ImagePlus,
  Images,
  Layers,
  Save,
  ScanText,
  ScanSearch,
  Trash2,
  X,
} from 'lucide-react'
import {
  defaults,
  displayProduct,
  newBoard,
  renderCopy,
  template,
  type BoardFit,
  type Entry,
  type Recipe,
} from './batch'
import { drawExtended } from './render'
import { direction, labelDirection } from './document'
import { brandConfigured, type BrandKit, type SceneTemplate, type Suite } from './batch'
import { TemplateSwitch, SuitePicker, SceneCards } from './BatchTemplates'
import type { Studio } from './studio'

// Preview the original only. Final rendering uses the server's generated image.
function Original({ file, fit, aspect = 1 }: { file: File; fit?: BoardFit; aspect?: number }) {
  const [src, set] = useState<{ file: File; url: string }>()
  const preview = useRef<HTMLCanvasElement>(null)
  useEffect(() => {
    const url = URL.createObjectURL(file)
    set({ file, url })
    return () => URL.revokeObjectURL(url)
  }, [file])
  const url = src?.file === file ? src.url : undefined
  const { fill, paper, zoom, x, y } = fit || {}
  useEffect(() => {
    const target = preview.current
    if (!target || !url || !zoom || x === undefined || y === undefined) return
    const image = new Image()
    image.onload = () => {
      const g = target.getContext('2d')
      if (!g) return
      const { width: W, height: H } = target
      const scale = Math.min(W / image.width, H / image.height) * zoom
      const w = Math.max(1, Math.round(image.width * scale)),
        h = Math.max(1, Math.round(image.height * scale))
      const px = Math.round(W * x - w / 2),
        py = Math.round(H * y - h / 2)
      g.imageSmoothingQuality = 'high'
      // 提供了画板参数时，透明源留白与后端 layout_board 使用同一底色；不透明照片由图像/延展覆盖底色，体验不变。
      g.fillStyle = paper || '#fff'
      g.fillRect(0, 0, W, H)
      if (fill === 'extend') drawExtended(g, image, px, py, w, h)
      else g.drawImage(image, px, py, w, h)
    }
    image.src = url
    return () => {
      image.onload = null
    }
  }, [url, aspect, fill, paper, x, y, zoom])
  if (!fit || !url) return <img alt="" src={url} />
  if (fit.fill === 'cover')
    return <img alt="" src={url} style={paper ? { backgroundColor: paper } : undefined} />
  return (
    <canvas
      key={url}
      ref={preview}
      width={Math.round(780 * Math.min(1, aspect))}
      height={Math.round(780 / Math.max(1, aspect))}
      className="bt-layout"
      aria-label="尺寸适配预览"
    />
  )
}
const fields = [
  ['sku_id', 'SKU 编号', 64],
  ['product_name', '商品名', 120],
  ['selling_point', '卖点', 160],
  ['price', '价格', 40],
] as const
type EditorProps = {
  s: Studio
  recipe: Recipe
  scenes: SceneTemplate[]
  suites: Suite[]
  suite?: Suite
  brief?: string
  chooseBrief?: (value: string) => void
  suiteRatio?: string
  chooseRatio?: (value: string) => void
  analyze?: (index: number) => void
  revert?: () => void
  onSuite: (suite?: Suite) => void
  brand?: BrandKit
  logo?: string
  unavailable: string
  recipes: Recipe[]
  choose: (r: Recipe) => void
  pickRecipe: (r: Recipe) => void
  styleIds: string[]
  toggleStyle: (id: string) => void
  save: () => void
  rows: Entry[]
  edit: (rows: Entry[]) => void
  read: (files: File[], csv?: File) => void
  demo: () => void
  csv: string
}
export function BatchEditor({
  s,
  recipe,
  scenes,
  suites,
  suite,
  brief,
  chooseBrief,
  suiteRatio,
  chooseRatio,
  analyze,
  revert,
  onSuite,
  brand,
  logo,
  unavailable,
  recipes,
  choose,
  pickRecipe,
  styleIds,
  toggleStyle,
  save,
  rows,
  edit,
  read,
  demo,
  csv,
}: EditorProps) {
  const kit = brandConfigured(brand) ? brand : undefined
  const r: Recipe = suite
    ? {
        ...suite,
        channels: suiteRatio && suite.channels.includes(suiteRatio) ? [suiteRatio] : suite.channels,
        state: {},
        scene_description: null,
        overlay: { ...suite.overlay, ink: suite.overlay.ink ?? kit?.text_color ?? '#ffffff' },
      }
    : recipe
  const [index, select] = useState(0),
    [section, show] = useState(s.batchStart === 'sizes' ? 2 : 0),
    [over, highlight] = useState(false)
  const images = useRef<HTMLInputElement>(null),
    sheet = useRef<HTMLInputElement>(null)
  const active = Math.min(index, rows.length - 1),
    current = rows[active]
  function patch(values: Partial<Recipe>) {
    choose({ ...r, ...values, id: '' })
  }
  const overlay = r.overlay
  const change = (value: Partial<Recipe['overlay']>) => patch({ overlay: { ...overlay, ...value } })
  const blankBoard: BoardFit = { fill: 'cover', x: 0.5, y: 0.5, zoom: 1, paper: '#e8e4dc' }
  const boardOf = (key: string) => r.boards?.[key] ?? blankBoard
  const setBoard = (key: string, value: Partial<BoardFit>) => {
    pick(key)
    patch({ boards: { ...(r.boards || {}), [key]: { ...boardOf(key), ...value } } })
  }
  const [ratio, pick] = useState('')
  const key = r.channels.includes(ratio) ? ratio : r.channels[0]
  const [w, h] = key.split(':').map(Number)
  const meta = s.service.channels.find((c) => c.key === key)
  const pct = (n: number) => 100 * n + '%'
  const attached = !!(r.state.studio as { batchBoards?: unknown })?.batchBoards
  const boards = s.design.edition.boards
  const copy = (field: keyof NonNullable<Recipe['texts']>) => {
    let value = r.texts?.[field]
    if (field === 'brand' && !value?.trim()) value = kit?.brand_name
    if (
      field === 'price' &&
      kit?.price_prefix &&
      value?.includes('{price}') &&
      !value.startsWith(kit.price_prefix) &&
      !(/^[¥￥]$/.test(kit.price_prefix) && /^[¥￥]/.test(value))
    )
      value = kit.price_prefix + value
    return renderCopy(value, current, field === 'price', kit?.price_prefix)
  }
  const hasText = !!(
    kit?.slogan ||
    copy('brand') ||
    copy('headline') ||
    copy('selling_point') ||
    copy('price')
  )
  return (
    <div className="bt-editor">
      <div className="bt-work">
        <div className="bt-line">
          <h3>
            商品素材 <em>{rows.length} / 30</em>
          </h3>
          <div className="grow" />
          {!!rows.length && (
            <>
              <button className="btn compact" onClick={() => images.current?.click()}>
                <ImagePlus size={15} />
                添加图片
              </button>
              <button className="btn bevel" onClick={() => sheet.current?.click()}>
                <FileSpreadsheet size={16} />
                {csv ? '替换 CSV' : '导入 CSV'}
              </button>
            </>
          )}
        </div>
        <input
          ref={images}
          type="file"
          multiple
          hidden
          aria-label="商品图片"
          accept="image/png,image/jpeg,image/webp"
          onChange={(e) => {
            const files = Array.from(e.target.files || [])
            e.target.value = ''
            if (files.length) read(files)
          }}
        />
        <input
          ref={sheet}
          type="file"
          hidden
          aria-label="变量 CSV"
          accept=".csv,text/csv"
          onChange={(e) => {
            const file = e.target.files?.[0]
            e.target.value = ''
            if (file) {
              select(0)
              read([], file)
            }
          }}
        />
        <div
          className={'bt-stage ' + (over ? 'is-over' : '')}
          onDragOver={(e) => {
            e.preventDefault()
            highlight(true)
          }}
          onDragLeave={(e) => {
            if (!e.currentTarget.contains(e.relatedTarget as Node)) highlight(false)
          }}
          onDrop={(e) => {
            e.preventDefault()
            highlight(false)
            const files = Array.from(e.dataTransfer.files)
            const table = files.find((f) => /\.csv$/i.test(f.name))
            read(
              files.filter((f) => f !== table),
              table,
            )
          }}
        >
          {!current ? (
            <div className="bt-empty">
              <div className="bt-deck" aria-hidden>
                <i />
                <i />
                <i />
              </div>
              <h2>拖入一组商品图</h2>
              <p>每张图对应一个 SKU，可一起拖入 CSV 表格</p>
              <div className="bt-line">
                <button className="btn primary" onClick={() => images.current?.click()}>
                  <ImagePlus size={17} />
                  选择图片
                </button>
                {s.service.model.mode === 'mock' && (
                  <button className="btn bevel" onClick={demo}>
                    <Images size={16} />
                    试用示例
                  </button>
                )}
              </div>
              <small>PNG · JPG · WebP　每张最多 20 MB</small>
            </div>
          ) : (
            <>
              <div className="bt-stage-top">
                <span>原图排版预览 · {key}</span>
                <span>
                  {meta?.width} × {meta?.height} px
                </span>
              </div>
              <div className="bt-center">
                <button
                  className="btn icon"
                  aria-label="上一件商品"
                  disabled={!active}
                  onClick={() => select(active - 1)}
                >
                  <ChevronLeft />
                </button>
                <div
                  className="bt-proof"
                  style={{ aspectRatio: w / h, width: 'min(100%, ' + (100 * w) / h + 'cqh)' }}
                >
                  <Original file={current.file} fit={boardOf(key)} aspect={w / h} />
                  {overlay.enabled && (
                    <div
                      style={{
                        background: 'rgb(0 0 0 / ' + (hasText ? overlay.veil : 0) + ')',
                        color: overlay.ink,
                        fontFamily: kit?.font_family === 'songti' ? 'Songti SC, serif' : undefined,
                      }}
                    >
                      {logo && <img className="bt-proof-logo" src={logo} alt="品牌 Logo" />}
                      <div
                        style={{
                          position: 'absolute',
                          left: pct(overlay.x),
                          right: pct(overlay.x),
                          top: pct(overlay.top),
                        }}
                      >
                        {kit && copy('brand') && (
                          <div
                            className="bt-accent"
                            style={{ backgroundColor: kit.primary_color }}
                          />
                        )}
                        {(['brand', 'slogan', 'headline', 'selling_point'] as const).map((f) =>
                          f === 'slogan'
                            ? kit?.slogan && (
                                <div
                                  key={f}
                                  className="bt-copy"
                                  style={{
                                    fontSize: overlay.brand_size * 0.78 + 'cqh',
                                    WebkitLineClamp: 1,
                                  }}
                                >
                                  {kit.slogan}
                                </div>
                              )
                            : copy(f) && (
                                <div
                                  className="bt-copy"
                                  key={f}
                                  style={{
                                    fontSize:
                                      overlay[
                                        (f + '_size') as
                                          'brand_size' | 'headline_size' | 'selling_point_size'
                                      ] + 'cqh',
                                    WebkitLineClamp: f === 'brand' ? 1 : 2,
                                  }}
                                >
                                  {copy(f)}
                                </div>
                              ),
                        )}
                      </div>
                      <div
                        className="bt-copy"
                        style={{
                          position: 'absolute',
                          top: pct(overlay.price_y),
                          left: pct(overlay.x),
                          fontSize: overlay.price_size + 'cqh',
                          WebkitLineClamp: 1,
                        }}
                      >
                        {copy('price')}
                      </div>
                    </div>
                  )}
                </div>
                <button
                  className="btn icon"
                  aria-label="下一件商品"
                  disabled={active === rows.length - 1}
                  onClick={() => select(active + 1)}
                >
                  <ChevronRight />
                </button>
              </div>
              <div className="bt-preview-tabs">
                {r.channels.map((c) => (
                  <button key={c} aria-pressed={key === c} onClick={() => pick(c)}>
                    {c}
                  </button>
                ))}
              </div>
            </>
          )}
        </div>
        {current ? (
          <div className="bt-tablebox">
            <div className="bt-line">
              <h3>商品信息</h3>
              <small className="truncate">
                {current && !displayProduct(current) && overlay.enabled
                  ? '文件名仅用于识别，可修改商品名作为标题'
                  : csv || '可直接编辑表格'}
              </small>
              <div className="grow" />
              {revert && (
                <button className="btn compact" onClick={revert}>
                  撤回资料
                </button>
              )}
              {analyze && (
                <button className="btn bevel bd-profile" onClick={() => analyze(active)}>
                  <ScanSearch size={15} />
                  商品分析
                </button>
              )}
              <em>
                {active + 1} / {rows.length}
              </em>
            </div>
            <div className="bt-scroll">
              <div className="bt-grid">
                <div className="bt-entry bt-heading">
                  <span>原图</span>
                  {fields.map((f) => (
                    <span key={f[0]}>{f[1]}</span>
                  ))}
                </div>
                {rows.map((row, i) => (
                  <div
                    className={'bt-entry ' + (i === active ? 'is-on' : '')}
                    key={row.index + '-' + i}
                    onFocus={() => select(i)}
                    onClick={() => select(i)}
                  >
                    <button
                      className="bt-preview-row"
                      title={row.file.name}
                      aria-label={'预览 ' + row.file.name + ' · 第 ' + (i + 1) + ' 行'}
                    >
                      <span aria-hidden="true">{i + 1}</span>
                      <Original file={row.file} />
                    </button>
                    {fields.map(([field, label, max]) => (
                      <label key={field}>
                        <span>{label}</span>
                        <input
                          maxLength={max}
                          placeholder="—"
                          aria-label={i + 1 + ' ' + label}
                          value={row[field]}
                          onChange={(e) =>
                            edit(
                              rows.map((old, n) =>
                                i === n ? { ...old, [field]: e.target.value } : old,
                              ),
                            )
                          }
                        />
                      </label>
                    ))}
                    <button
                      aria-label={'移除 ' + row.file.name + ' · 第 ' + (i + 1) + ' 行'}
                      onClick={(e) => {
                        e.stopPropagation()
                        edit(rows.filter((_, n) => i !== n))
                      }}
                    >
                      <Trash2 size={15} />
                    </button>
                  </div>
                ))}
              </div>
            </div>
          </div>
        ) : (
          <div className="bt-guide">
            <FileSpreadsheet size={24} />
            <div>
              <h3>用 CSV 填入商品信息</h3>
              <p>
                表头可用「SKU 编号、文件名、商品名、卖点、价格」。文件名需含扩展名，也可用 SKU
                对应不含扩展名的图片名。未匹配的图片沿用文件名。
              </p>
            </div>
          </div>
        )}
      </div>
      <aside className="bt-settings glass">
        <TemplateSwitch
          suites={suites}
          suite={suite}
          onChange={onSuite}
          unavailable={unavailable}
        />
        {suite ? (
          <SuitePicker
            suites={suites}
            suite={suite}
            onChange={onSuite}
            count={rows.length}
            {...{ brief, chooseBrief, suiteRatio, chooseRatio }}
          />
        ) : (
          <>
            <div className="bt-line">
              <h3>生成配方</h3>
              <div className="grow" />
              <button className="btn compact" disabled={!r.name.trim()} onClick={save}>
                <Save size={15} />
                {r.id ? '另存副本' : '保存配方'}
              </button>
            </div>
            <div className="bt-select">
              <select
                aria-label="选择配方"
                value={r.id}
                onChange={(e) =>
                  pickRecipe(recipes.find((x) => x.id === e.target.value) ?? defaults)
                }
              >
                <option value="">自定义配方</option>
                {recipes.map((v) => (
                  <option value={v.id} key={v.id}>
                    {v.name}
                  </option>
                ))}
              </select>
              <input
                value={r.name}
                maxLength={120}
                aria-label="配方名称"
                placeholder="配方名称"
                onChange={(e) => patch({ name: e.target.value })}
              />
            </div>
            <details className="bt-combine" open={s.batchStart === 'styles'}>
              <summary>
                本批风格 <small>已选 {styleIds.length} / 3</small>
              </summary>
              <div className="bt-styles">
                {recipes.length ? (
                  recipes.map((v) => {
                    const checked = styleIds.includes(v.id)
                    const compatible = v.channels.join() === r.channels.join()
                    return (
                      <label
                        key={v.id}
                        className="bt-style-check"
                        title={compatible ? undefined : '导出规格不同，请先统一渠道后再组合风格'}
                      >
                        <input
                          type="checkbox"
                          checked={checked}
                          disabled={
                            v.id === r.id || (!checked && (!compatible || styleIds.length >= 3))
                          }
                          onChange={() => toggleStyle(v.id)}
                        />
                        <span className="truncate">{v.name}</span>
                        {v.id === r.id && <small>当前</small>}
                        {!compatible && <small>规格不同</small>}
                      </label>
                    )
                  })
                ) : (
                  <small>保存配方后可再添加两种同规格风格。</small>
                )}
                {!r.id && <small>当前配方将保存为首个风格。</small>}
              </div>
            </details>
            <h4>
              输出规格 <small>PNG · {r.channels.length} 种</small>
            </h4>
            <div className="bt-channels">
              {defaults.channels.map((k) => {
                const on = r.channels.includes(k),
                  [a, b] = k.split(':').map(Number)
                return (
                  <button
                    key={k}
                    aria-label={'输出 ' + k}
                    aria-pressed={on}
                    disabled={on && r.channels.length === 1}
                    onClick={() => {
                      const channels = defaults.channels.filter((x) =>
                        x === k ? !on : r.channels.includes(x),
                      )
                      patch({
                        channels,
                        boards: Object.fromEntries(
                          channels.map((ck) => [ck, ck === k ? newBoard() : boardOf(ck)]),
                        ),
                      })
                    }}
                  >
                    {on && <Check size={12} />}
                    <i style={{ aspectRatio: a / b, height: a > b ? '13px' : '22px' }} />
                    {k}
                  </button>
                )
              })}
            </div>
            <div className="bt-tabs">
              {['场景与光影', '变量文案', '画板'].map((label, i) => (
                <button aria-pressed={i === section} key={label} onClick={() => show(i)}>
                  {label}
                </button>
              ))}
            </div>
            {section === 0 ? (
              <div className="bt-stack">
                {s.batchStart === 'consistent' && (
                  <p className="bt-tip">
                    多 SKU 共用版式与光影，已随机生成本批种子，可在下方更改或清空。
                  </p>
                )}
                <SceneCards scenes={scenes} recipe={r} patch={patch} />
                <label>
                  场景描述
                  <textarea
                    rows={3}
                    aria-describedby="batch-scene-help"
                    maxLength={500}
                    placeholder="描述环境、背景与氛围"
                    value={r.scene_description || ''}
                    onChange={(e) => patch({ scene_description: e.target.value })}
                  />
                </label>
                <div className="bt-scene-hint" id="batch-scene-help">
                  <ScanText size={17} aria-hidden />
                  <span>AI 会逐件识图，自动生成提示词。可在「任务与结果」查看。</span>
                </div>
                <div className="bt-cols">
                  <label>
                    模式
                    <select
                      value={r.mode}
                      onChange={(e) =>
                        patch({ mode: e.target.value === 'draft' ? 'draft' : 'refine' })
                      }
                    >
                      <option value="draft">草图 · {r.upscale_target}</option>
                      <option value="refine">精修 · {r.upscale_target}</option>
                    </select>
                  </label>
                  <label>
                    光源方向
                    <select
                      value={r.relight_direction}
                      onChange={(e) => patch({ relight_direction: e.target.value })}
                    >
                      {Array.from({ length: 8 }, (_, i) => (
                        <option key={i} value={direction(i * 45)}>
                          {labelDirection(i * 45)}
                        </option>
                      ))}
                    </select>
                  </label>
                </div>
                <label>
                  光照强度 <em>{Math.round(r.relight_intensity * 100)}%</em>
                  <input
                    type="range"
                    value={r.relight_intensity * 100}
                    onChange={(e) => patch({ relight_intensity: +e.target.value / 100 })}
                  />
                </label>
                <label>
                  固定种子 · 可选
                  <input
                    type="number"
                    min={0}
                    max={4294967295}
                    aria-label="固定种子"
                    placeholder="留空不锁定"
                    value={r.seed ?? ''}
                    onChange={(e) =>
                      patch({
                        seed:
                          e.target.value === ''
                            ? null
                            : Math.max(0, Math.min(4294967295, Math.floor(+e.target.value || 0))),
                      })
                    }
                  />
                </label>
                <small>同一批商品使用相同种子，减少风格差异。</small>
              </div>
            ) : section === 1 ? (
              <div className="bt-stack">
                <label className="bt-line">
                  <input
                    type="checkbox"
                    checked={overlay.enabled}
                    onChange={(e) => change({ enabled: e.target.checked })}
                  />
                  在成图上叠加文字和品牌 Logo
                </label>
                {overlay.enabled && (
                  <>
                    <small>支持 {'{sku_id} {product_name} {selling_point} {price}'}</small>
                    {(['brand', 'headline', 'selling_point', 'price'] as const).map((key, i) => (
                      <label key={key}>
                        {['品牌', '标题', '卖点', '价格'][i]}
                        <input
                          maxLength={[80, 120, 160, 40][i]}
                          value={r.texts?.[key] || ''}
                          placeholder="留空不显示"
                          onChange={(e) =>
                            patch({
                              texts: { ...defaults.texts!, ...r.texts, [key]: e.target.value },
                            })
                          }
                        />
                      </label>
                    ))}
                    <div className="bt-cols">
                      <label>
                        字色
                        <input
                          type="color"
                          value={overlay.ink}
                          onChange={(e) => change({ ink: e.target.value })}
                        />
                      </label>
                      <label>
                        压暗背景 <em>{Math.round(overlay.veil * 100)}%</em>
                        <input
                          type="range"
                          max={80}
                          value={overlay.veil * 100}
                          onChange={(e) => change({ veil: +e.target.value / 100 })}
                        />
                      </label>
                    </div>
                  </>
                )}
                <small>预览仅用于核对文案，最终位置、换行与裁切以导出文件为准。</small>
              </div>
            ) : (
              <div className="bt-stack">
                <h3>按渠道智能适配</h3>
                <p>选择比例预览构图。边缘延展保留完整画面，居中裁切可能切掉商品边缘。</p>
                {r.channels.map((channelKey) => {
                  const b = boardOf(channelKey)
                  return (
                    <div
                      className="bt-board"
                      data-preview={key === channelKey}
                      key={channelKey}
                      data-channel={channelKey}
                    >
                      <div className="bt-line">
                        <button
                          className="bt-ratio"
                          aria-label={'预览 ' + channelKey}
                          onClick={() => pick(channelKey)}
                        >
                          {channelKey}
                        </button>
                        <div className="grow" />
                        <select
                          aria-label={channelKey + ' 适配方式'}
                          value={b.fill}
                          onChange={(e) =>
                            setBoard(channelKey, { fill: e.target.value as BoardFit['fill'] })
                          }
                        >
                          <option value="cover">居中裁切</option>
                          <option value="extend">边缘延展</option>
                          <option value="solid">纯色补边</option>
                        </select>
                      </div>
                      {b.fill !== 'cover' && (
                        <>
                          <div className="bt-cols">
                            <label>
                              缩放 <em>{b.zoom.toFixed(2)}×</em>
                              <input
                                type="range"
                                min={0.15}
                                max={4}
                                step={0.05}
                                aria-label={channelKey + ' 缩放'}
                                value={b.zoom}
                                onChange={(e) => setBoard(channelKey, { zoom: +e.target.value })}
                              />
                            </label>
                            {b.fill === 'solid' && (
                              <label>
                                补边底色
                                <input
                                  type="color"
                                  aria-label={channelKey + ' 补边底色'}
                                  value={b.paper}
                                  onChange={(e) => setBoard(channelKey, { paper: e.target.value })}
                                />
                              </label>
                            )}
                          </div>
                          <div className="bt-cols">
                            <label>
                              水平位置 <em>{Math.round(b.x * 100)}%</em>
                              <input
                                type="range"
                                min={0}
                                max={1}
                                step={0.01}
                                aria-label={channelKey + ' 水平位置'}
                                value={b.x}
                                onChange={(e) => setBoard(channelKey, { x: +e.target.value })}
                              />
                            </label>
                            <label>
                              垂直位置 <em>{Math.round(b.y * 100)}%</em>
                              <input
                                type="range"
                                min={0}
                                max={1}
                                step={0.01}
                                aria-label={channelKey + ' 垂直位置'}
                                value={b.y}
                                onChange={(e) => setBoard(channelKey, { y: +e.target.value })}
                              />
                            </label>
                          </div>
                        </>
                      )}
                    </div>
                  )
                })}
                <h3>单图精修起点</h3>
                <p>
                  将当前素材的画板布局存进配方。每个单图项目会替换标题、卖点与价格，保留其他图层文字。批量成图使用上方「按渠道智能适配」与「变量文案」。
                </p>
                <button
                  className="btn bevel"
                  disabled={!attached && !Object.keys(boards).length}
                  onClick={() =>
                    patch({
                      state: {
                        ...r.state,
                        studio: {
                          ...(r.state.studio as object),
                          batchBoards: attached ? undefined : template(boards),
                        },
                      },
                    })
                  }
                >
                  {attached ? <X size={16} /> : <Layers size={16} />}
                  {attached
                    ? '解除画板模板'
                    : Object.keys(boards).length
                      ? '套用当前画板'
                      : '当前素材暂无画板'}
                </button>
              </div>
            )}
          </>
        )}
      </aside>
    </div>
  )
}

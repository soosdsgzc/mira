import { useEffect, useMemo, useRef, useState, type ChangeEvent } from 'react'
import { Images, RotateCcw, Upload, X } from 'lucide-react'
import Stage from '../../src/loft/Stage'
import {
  DEFAULT_OVERLAY_BOX,
  SIZES,
  makeScene,
  productSchema,
  sceneSchema,
  type Format,
  type Pose,
  type Product,
  type Rect,
  type Scene,
  type Shape,
} from '../../src/loft/model'
import { diagnose, paint, placement } from '../../src/loft/render'
import type { Art } from '../../src/event/api'
import {
  brandUrls,
  decodeImage,
  loadEmbeddedAssets,
  localHash,
  type DemoHashes,
  type PreparedDemo,
} from './assets'
import css from './shell.css?inline'

const BOTTLE_ID = 'a'.repeat(32)
const JAR_ID = 'b'.repeat(32)
const BOX_ID = 'c'.repeat(32)

const SHAPE_LABEL: Record<Shape, string> = { tall: '高瓶', jar: '矮罐', box: '盒装' }
const FORMAT_LABEL: Record<Format, string> = { sq: '方图 1:1', pt: '竖版 3:4' }

/** 示例标签保护区：相对各自源图整图坐标，取自真实标签位置（瓶身纸标 / 罐身文字 / 礼盒烫金标） */
const PROTECT: Record<'bottle' | 'jar' | 'box', Rect> = {
  bottle: { x: 0.31, y: 0.445, w: 0.36, h: 0.18 },
  jar: { x: 0.35, y: 0.59, w: 0.29, h: 0.18 },
  box: { x: 0.425, y: 0.455, w: 0.15, h: 0.07 },
}

export type DemoReadImage = (file: File) => Promise<{ url: string; image: HTMLImageElement }>
export type DemoSaveBlob = (blob: Blob, name: string) => void

export type DemoDeps = {
  readImage?: DemoReadImage
  saveBlob?: DemoSaveBlob
}

export type LoftDemoProps = {
  ready?: PreparedDemo
  deps?: DemoDeps
}

function initialProducts(hashes: DemoHashes): Product[] {
  const list: Product[] = [
    {
      id: BOTTLE_ID,
      sku: 'LFT-01',
      name: '山雾香氛',
      image: hashes.bottle,
      original: hashes.bottle,
      shape: 'tall',
      unit: null,
      stamp: '演示素材',
      protect: { ...PROTECT.bottle },
    },
    {
      id: JAR_ID,
      sku: 'LFT-02',
      name: '栖木面霜',
      image: hashes.jar,
      original: hashes.jar,
      shape: 'jar',
      unit: null,
      stamp: '演示素材',
      protect: { ...PROTECT.jar },
    },
    {
      id: BOX_ID,
      sku: 'LFT-03',
      name: '冬杉礼盒',
      image: hashes.box,
      original: hashes.box,
      shape: 'box',
      unit: null,
      stamp: '演示素材',
      protect: { ...PROTECT.box },
    },
  ]
  return list.map((p) => productSchema.parse(p))
}

async function defaultReadImage(file: File): Promise<{ url: string; image: HTMLImageElement }> {
  const url = await new Promise<string>((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(String(reader.result || ''))
    reader.onerror = () => reject(new Error('读取图片失败'))
    reader.readAsDataURL(file)
  })
  if (!url.startsWith('data:image/')) throw new Error('不是有效的图片文件')
  const image = await decodeImage(url)
  return { url, image }
}

function defaultSaveBlob(blob: Blob, name: string) {
  const url = URL.createObjectURL(blob)
  const link = document.createElement('a')
  link.href = url
  link.download = name
  link.rel = 'noopener'
  document.body.appendChild(link)
  link.click()
  link.remove()
  window.setTimeout(() => URL.revokeObjectURL(url), 1500)
}

const slotOf = (product: Product, format: Format) => product.id + '-' + format
const shadeText = (value: number) => `${Math.round(value * 1000) / 10}%`

function ProductThumb({ url, alt }: { url: string; alt: string }) {
  return (
    <span className="demoThumb">
      <img src={url} alt={alt} draggable={false} />
    </span>
  )
}

function ProofCell(props: {
  scene: Scene
  product: Product
  format: Format
  art: Art
  override?: Pose
  productShade?: number
  onPick: (product: Product, format: Format) => void
}) {
  const { scene, product, format, art, override, productShade, onPick } = props
  const ref = useRef<HTMLCanvasElement | null>(null)
  const width = 360
  const height = format === 'sq' ? 360 : 480
  const result = useMemo(
    () => diagnose(scene, product, format, art, override),
    [scene, product, format, art, override],
  )
  useEffect(() => {
    const cv = ref.current
    if (!cv) return
    let ctx: CanvasRenderingContext2D | null = null
    try {
      ctx = cv.getContext('2d')
    } catch {
      ctx = null
    }
    if (!ctx) return
    try {
      ctx.setTransform(1, 0, 0, 1, 0, 0)
      ctx.clearRect(0, 0, width, height)
      paint(ctx, scene, product, format, art, override, productShade)
    } catch {
      /* 单张预览失败不影响试看其他稿件 */
    }
  }, [scene, product, format, art, override, productShade])
  return (
    <button
      type="button"
      className="demoProof"
      data-format={format}
      onClick={() => onPick(product, format)}
      aria-label={`${product.name} ${FORMAT_LABEL[format]}，${override ? '单张覆盖' : '共享摆法'}${productShade !== undefined ? '，独立阴影' : ''}，${result.issues.length ? '有提醒' : '通过'}，点击定位编辑`}
    >
      <span className="demoProofCanvasWrap">
        <canvas ref={ref} width={width} height={height} aria-hidden="true" />
      </span>
      <span className="demoProofMeta">
        <span className="demoProofName">
          <strong>{product.name}</strong>
          <small>
            {FORMAT_LABEL[format]}
            {override ? ' · 单张覆盖' : ' · 共享摆法'}
            {productShade !== undefined ? ' · 独立阴影' : ''}
          </small>
        </span>
        {result.issues.length ? (
          <span className="demoProofWarn" title={result.issues.join('；')}>
            {result.issues.length} 个提醒
          </span>
        ) : (
          <span className="demoProofOk">通过</span>
        )}
      </span>
    </button>
  )
}

export function LoftDemo({ ready, deps }: LoftDemoProps) {
  const [prepared, setPrepared] = useState<PreparedDemo | null>(ready ?? null)
  const [loadError, setLoadError] = useState('')
  useEffect(() => {
    if (prepared) return
    let alive = true
    loadEmbeddedAssets().then(
      (value) => {
        if (alive) setPrepared(value)
      },
      () => {
        if (alive) setLoadError('示例素材载入失败，请刷新页面重试')
      },
    )
    return () => {
      alive = false
    }
  }, [prepared])
  if (!prepared) {
    return (
      <div className="demoApp demoSplash">
        <div className="demoSplashCard" role="status">
          <span className="demoSplashMark" aria-hidden="true" />
          <h1>映造 mira · 实景摄影棚示例</h1>
          <p>{loadError || '正在准备内嵌的本机素材（无需联网、无需登录）…'}</p>
        </div>
      </div>
    )
  }
  return <DemoWorkspace prepared={prepared} deps={deps} />
}

function DemoWorkspace({ prepared, deps }: { prepared: PreparedDemo; deps?: DemoDeps }) {
  const base = useMemo(() => {
    const products = initialProducts(prepared.hashes)
    const scene = sceneSchema.parse(makeScene(prepared.hashes.stone, prepared.hashes.pine))
    const previews: Record<string, string> = {
      [BOTTLE_ID]: prepared.urls.bottle,
      [JAR_ID]: prepared.urls.jar,
      [BOX_ID]: prepared.urls.box,
    }
    return { products, scene, previews }
  }, [prepared])

  const [scene, setScene] = useState<Scene>(() => base.scene)
  const [products, setProducts] = useState<Product[]>(() => base.products)
  const [art, setArt] = useState<Art>(() => ({ ...prepared.art }))
  const [overrides, setOverrides] = useState<Record<string, Pose>>({})
  const [shades, setShades] = useState<Record<string, number>>({})
  const [previews, setPreviews] = useState<Record<string, string>>(() => ({ ...base.previews }))
  const [currentId, setCurrentId] = useState(BOTTLE_ID)
  const [format, setFormat] = useState<Format>('sq')
  const [scope, setScope] = useState<'slot' | 'shape'>('slot')
  const [samplesOpen, setSamplesOpen] = useState(false)
  const [confirmDownload, setConfirmDownload] = useState(false)
  const [busy, setBusy] = useState<'upload' | 'download' | null>(null)
  const [feedback, setFeedback] = useState('')

  const productInputRef = useRef<HTMLInputElement | null>(null)
  const bgInputRef = useRef<HTMLInputElement | null>(null)
  const overlayInputRef = useRef<HTMLInputElement | null>(null)
  const toastTimer = useRef<number | null>(null)

  useEffect(() => {
    if (!feedback) return
    if (toastTimer.current) window.clearTimeout(toastTimer.current)
    toastTimer.current = window.setTimeout(() => setFeedback(''), 3800)
    return () => {
      if (toastTimer.current) window.clearTimeout(toastTimer.current)
    }
  }, [feedback])

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || busy) return
      if (confirmDownload) setConfirmDownload(false)
      else if (samplesOpen) setSamplesOpen(false)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [confirmDownload, samplesOpen, busy])

  const current = products.find((p) => p.id === currentId) ?? products[0]
  const currentSlot = slotOf(current, format)
  const currentOverride = overrides[currentSlot]
  const currentShade = shades[currentSlot]
  const currentPose = placement(scene, current, format, currentOverride)
  const hasAnyOverride = (p: Product) => !!overrides[slotOf(p, 'sq')] || !!overrides[slotOf(p, 'pt')]
  const dialogOpen = samplesOpen || confirmDownload
  const locked = busy !== null

  function say(message: string) {
    setFeedback(message)
  }

  function handleScene(next: Scene) {
    setScene(next)
  }

  function handlePose(next: Pose) {
    if (locked) return
    if (scope === 'shape') {
      setScene((prev) => ({
        ...prev,
        frames: {
          ...prev.frames,
          [format]: {
            ...prev.frames[format],
            poses: { ...prev.frames[format].poses, [current.shape]: next },
          },
        },
      }))
      say(`已把「${SHAPE_LABEL[current.shape]}」的摆法写入共享布景，同类商品的${FORMAT_LABEL[format]}稿一起更新`)
      return
    }
    const shared = scene.frames[format].poses[current.shape]
    const same =
      Math.abs(next.x - shared.x) < 1e-4 &&
      Math.abs(next.y - shared.y) < 1e-4 &&
      Math.abs(next.s - shared.s) < 1e-4
    setOverrides((prev) => {
      const out = { ...prev }
      if (same) delete out[currentSlot]
      else out[currentSlot] = next
      return out
    })
    if (same) say(`「${current.name}」已回到共享摆法`)
  }

  function handleProtect(rect: Rect | null) {
    if (locked) return
    setProducts((prev) => prev.map((p) => (p.id === current.id ? { ...p, protect: rect } : p)))
    say(rect ? '已更新这张商品的标签保护区，只作用于这一款' : '已清除这张商品的标签保护区')
  }

  function handleProductShade(value: number | null) {
    if (locked) return
    const slot = currentSlot
    const label = `${current.name} · ${FORMAT_LABEL[format]}`
    setShades((prev) => {
      const out = { ...prev }
      if (value === null) delete out[slot]
      else out[slot] = Math.min(1, Math.max(0, value))
      return out
    })
    say(
      value === null
        ? `「${label}」已恢复跟随场景光影`
        : `已单独设置「${label}」阴影 ${shadeText(value)}，只改本张，原共享光影与松枝不变`,
    )
  }

  function handleShape(shape: Shape) {
    if (locked) return
    setProducts((prev) => prev.map((p) => (p.id === current.id ? { ...p, shape } : p)))
    setOverrides((prev) => {
      const out = { ...prev }
      delete out[slotOf(current, 'sq')]
      delete out[slotOf(current, 'pt')]
      return out
    })
    say(`已把「${current.name}」归为${SHAPE_LABEL[shape]}，并改用该外形的共享摆法`)
  }

  function handleFormat(next: Format) {
    if (locked) return
    setFormat(next)
  }

  function handleUpload(which: 'background' | 'overlay') {
    if (locked || dialogOpen) return
    if (which === 'background') bgInputRef.current?.click()
    else overlayInputRef.current?.click()
  }

  function clearOverride() {
    if (locked) return
    setOverrides((prev) => {
      const out = { ...prev }
      delete out[currentSlot]
      return out
    })
    say(`已取消「${current.name}」${FORMAT_LABEL[format]}的单张覆盖，恢复使用共享摆法`)
  }

  function selectProduct(id: string) {
    if (locked) return
    setCurrentId(id)
  }

  function pickProof(product: Product, nextFormat: Format) {
    setCurrentId(product.id)
    setFormat(nextFormat)
    setSamplesOpen(false)
  }

  function resetExample() {
    if (locked) return
    setScene(sceneSchema.parse(makeScene(prepared.hashes.stone, prepared.hashes.pine)))
    setProducts(base.products)
    setArt({ ...prepared.art })
    setPreviews({ ...base.previews })
    setOverrides({})
    setShades({})
    setCurrentId(BOTTLE_ID)
    setFormat('sq')
    setScope('slot')
    setSamplesOpen(false)
    setConfirmDownload(false)
    say('已还原初始示例：三款商品、默认构图与默认光影')
  }

  async function readLocalFile(file: File) {
    if (!/^image\/(png|jpeg|webp)$/i.test(file.type)) {
      say('请选择 PNG、JPG 或 WebP 图片')
      return null
    }
    if (file.size > 25 * 1024 * 1024) {
      say('图片超过 25 MB，请换一张小一些的图片')
      return null
    }
    try {
      return await (deps?.readImage || defaultReadImage)(file)
    } catch {
      say('无法读取这张图片，请换一张 PNG、JPG 或 WebP 图片')
      return null
    }
  }

  async function onProductFile(e: ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0]
    e.target.value = ''
    if (!file || locked) return
    setBusy('upload')
    try {
      const read = await readLocalFile(file)
      if (!read) return
      const hash = localHash(read.url)
      const id = current.id
      setArt((prev) => ({ ...prev, [hash]: read.image }))
      setProducts((prev) =>
        prev.map((p) =>
          p.id === id
            ? {
                ...p,
                image: hash,
                original: hash,
                protect: null,
                stamp: '本地换图 ' + new Date().toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' }),
              }
            : p,
        ),
      )
      setOverrides((prev) => {
        const out = { ...prev }
        delete out[id + '-sq']
        delete out[id + '-pt']
        return out
      })
      setPreviews((prev) => ({ ...prev, [id]: read.url }))
      say(`已把「${current.name}」换成这张本地图片，保护区已清空；三款外形按有效像素重新落地（仅本机演示，不上传）`)
    } finally {
      setBusy(null)
    }
  }

  async function onSceneFile(which: 'background' | 'overlay', e: ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0]
    e.target.value = ''
    if (!file || locked) return
    setBusy('upload')
    try {
      const read = await readLocalFile(file)
      if (!read) return
      const hash = localHash(read.url)
      setArt((prev) => ({ ...prev, [hash]: read.image }))
      if (which === 'background') {
        setScene((prev) => ({ ...prev, background: hash }))
        say('已更换共享背景照片（仅本机演示，不上传）')
      } else {
        setScene((prev) => ({ ...prev, overlay: hash, overlayBox: { ...DEFAULT_OVERLAY_BOX } }))
        say('已更换共享前景素材，并回到右下角默认构图（仅本机演示，不上传）')
      }
    } finally {
      setBusy(null)
    }
  }

  async function confirmDownloadNow() {
    if (locked) return
    setBusy('download')
    try {
      const [W, H] = SIZES[format]
      const canvas = document.createElement('canvas')
      canvas.width = W
      canvas.height = H
      // 成片下载画布固定用 willReadFrequently 走 CPU 光栅化，避免同配方多次导出出现像素漂移
      const ctx = canvas.getContext('2d', { willReadFrequently: true })
      if (!ctx) throw new Error('无法创建成片画布，请重试')
      ctx.setTransform(1, 0, 0, 1, 0, 0)
      ctx.clearRect(0, 0, W, H)
      paint(ctx, scene, current, format, art, currentOverride, currentShade)
      if (typeof canvas.toBlob !== 'function') throw new Error('当前环境无法导出图片，请换一台设备重试')
      const blob = await new Promise<Blob>((resolve, reject) => {
        canvas.toBlob((value) => (value ? resolve(value) : reject(new Error('成片生成失败，请重试'))), 'image/jpeg', 0.93)
      })
      const name = `映造演示-${current.name}-${format === 'sq' ? '方图' : '竖版'}.jpg`
      ;(deps?.saveBlob || defaultSaveBlob)(blob, name)
      setConfirmDownload(false)
      say(`已生成并开始下载当前成片：${name}（演示临时成片，不存档）`)
    } catch (error) {
      say(error instanceof Error ? error.message : '成片生成失败，请重试')
    } finally {
      setBusy(null)
    }
  }

  return (
    <div className="demoApp">
      <style>{css}</style>
      <header className="demoTop">
        <div className="demoBrand">
          <img className="demoBrandMark" src={brandUrls.mark} alt="" draggable={false} />
          <span className="demoBrandWordmark">
            <strong>映造</strong>
            <img src={brandUrls.word} alt="MIRA" draggable={false} />
          </span>
          <span className="demoBrandRoom">实景摄影棚 · 0.7.0</span>
          <span className="demoBadge" title="演示示例只保存在当前页面的临时状态，刷新即恢复；不连接业务接口，不上传图片">
            演示 · 临时状态不存档
          </span>
        </div>
        <div className="demoTopActions">
          <button type="button" className="demoBtn" disabled={locked || dialogOpen} onClick={resetExample}>
            <RotateCcw size={15} strokeWidth={1.9} aria-hidden="true" />
            还原示例
          </button>
          <button
            type="button"
            className="demoBtn"
            disabled={locked || confirmDownload}
            onClick={() => setSamplesOpen(true)}
          >
            <Images size={15} strokeWidth={1.9} aria-hidden="true" />
            并排试样
          </button>
          <button
            type="button"
            className="demoBtn demoBtnPrimary"
            disabled={locked || samplesOpen}
            onClick={() => setConfirmDownload(true)}
          >
            {busy === 'download' ? '正在生成成片…' : '下载当前成片'}
          </button>
        </div>
      </header>

      <div className="demoMain">
        <aside className="demoLeft" aria-label="示例控制区">
          <section className="demoCard" aria-label="示例商品">
            <div className="demoCardHead">
              <h2>示例商品</h2>
              <span>3 款 · 高瓶 / 矮罐 / 盒装</span>
            </div>
            <div className="demoProducts">
              {products.map((p) => (
                <button
                  key={p.id}
                  type="button"
                  className="demoProduct"
                  aria-pressed={p.id === current.id}
                  disabled={locked || dialogOpen}
                  onClick={() => selectProduct(p.id)}
                >
                  <ProductThumb url={previews[p.id] || ''} alt={`${p.name} 缩略图`} />
                  <span className="demoProductInfo">
                    <strong>{p.name}</strong>
                    <small>
                      {p.sku} · {SHAPE_LABEL[p.shape]}
                    </small>
                  </span>
                  {hasAnyOverride(p) ? <span className="demoTag">单张</span> : null}
                </button>
              ))}
            </div>
            <button
              type="button"
              className="demoBtn demoBtnWide"
              disabled={locked || dialogOpen}
              onClick={() => productInputRef.current?.click()}
            >
              <Upload size={14} strokeWidth={1.9} aria-hidden="true" />
              {busy === 'upload' ? '正在读取本地图片…' : '更换当前商品图（本地换图）'}
            </button>
            <p className="demoHint">支持 PNG / JPG / WebP，换图后按有效像素重新落地；只在本机页面内处理。</p>
          </section>

          <section className="demoCard" aria-label="画幅与作用范围">
            <div className="demoCardHead">
              <h2>画幅</h2>
              <span>1080 × 1080 / 1440</span>
            </div>
            <div className="demoSeg" role="group" aria-label="切换画幅">
              <button
                type="button"
                aria-pressed={format === 'sq'}
                disabled={locked || dialogOpen}
                onClick={() => handleFormat('sq')}
              >
                方图 1:1
              </button>
              <button
                type="button"
                aria-pressed={format === 'pt'}
                disabled={locked || dialogOpen}
                onClick={() => handleFormat('pt')}
              >
                竖版 3:4
              </button>
            </div>
            <div className="demoCardHead demoCardHeadGap">
              <h2>摆放范围</h2>
              <span>位置与大小</span>
            </div>
            <div className="demoSeg" role="group" aria-label="切换摆放范围">
              <button
                type="button"
                aria-pressed={scope === 'slot'}
                disabled={locked || dialogOpen}
                onClick={() => setScope('slot')}
              >
                只改这张
              </button>
              <button
                type="button"
                aria-pressed={scope === 'shape'}
                disabled={locked || dialogOpen}
                onClick={() => setScope('shape')}
              >
                同类共用
              </button>
            </div>
            <p className="demoHint">
              {scope === 'slot'
                ? '位置只改这张，灯光和前景由整组共用。'
                : '同外形、同画幅一起调整，单独改过的图保持原样。'}
            </p>
            {currentOverride ? (
              <div className="demoOverride" role="status">
                <span>
                  本张已使用单图覆盖：{current.name} · {FORMAT_LABEL[format]}
                </span>
                <button type="button" className="demoChip" disabled={locked} onClick={clearOverride}>
                  取消本张覆盖
                </button>
              </div>
            ) : (
              <div className="demoSharedTag">
                本张沿用共享摆法：{SHAPE_LABEL[current.shape]} · {FORMAT_LABEL[format]}
              </div>
            )}
          </section>

          <section className="demoCard demoGuideCard" aria-label="体验说明">
            <div className="demoCardHead">
              <h2>这样体验</h2>
              <span>无需登录 · 无需联网</span>
            </div>
            <ol className="demoSteps">
              <li>选「栖木面霜」，切到竖版，向右下拖动罐身，看看松枝有没有挡住标签。</li>
              <li>点「落回摆放线」，再调低「这张的阴影」，让罐身贴住石台。</li>
              <li>点「并排试样」看六张构图，选中喜欢的一张，下载 JPG。</li>
            </ol>
            <p className="demoTempNote">
              所有修改仅保存在当前页面的临时状态，刷新后重置。图片在本机处理。存档和批量交付请使用本地工作台。
            </p>
          </section>
        </aside>

        <main className="demoStageHost" aria-label="摄影棚画布工作区">
          <Stage
            scene={scene}
            product={current}
            format={format}
            art={art}
            pose={currentPose}
            onScene={handleScene}
            onPose={handlePose}
            onProtect={handleProtect}
            onShape={handleShape}
            onFormat={handleFormat}
            onUpload={handleUpload}
            productShade={currentShade}
            onProductShade={handleProductShade}
            disabled={locked || dialogOpen}
          />
        </main>
      </div>

      <input
        ref={productInputRef}
        hidden
        type="file"
        accept="image/png,image/jpeg,image/webp"
        aria-label="选择本地商品图片"
        onChange={(e) => void onProductFile(e)}
      />
      <input
        ref={bgInputRef}
        hidden
        type="file"
        accept="image/png,image/jpeg,image/webp"
        aria-label="选择本地背景照片"
        onChange={(e) => void onSceneFile('background', e)}
      />
      <input
        ref={overlayInputRef}
        hidden
        type="file"
        accept="image/png,image/jpeg,image/webp"
        aria-label="选择本地前景素材"
        onChange={(e) => void onSceneFile('overlay', e)}
      />

      <div className={`demoToast${feedback ? ' isShow' : ''}`} role="status" aria-live="polite">
        {feedback}
      </div>

      {samplesOpen ? (
        <div
          className="demoModalBack"
          role="presentation"
          onMouseDown={(e) => {
            if (e.target === e.currentTarget && !locked) setSamplesOpen(false)
          }}
        >
          <div className="demoModal demoModalWide" role="dialog" aria-modal="true" aria-label="并排试样">
            <div className="demoModalHead">
              <div>
                <h3>并排试样 · 3 款 × 2 画幅</h3>
                <p>横向三款、纵向方图与竖版；点击任意一张定位到画布继续编辑。</p>
              </div>
              <button
                type="button"
                className="demoIconBtn"
                aria-label="关闭并排试样"
                onClick={() => setSamplesOpen(false)}
              >
                <X size={18} strokeWidth={2} aria-hidden="true" />
              </button>
            </div>
            <div className="demoProofGrid" role="list">
              {(['sq', 'pt'] as Format[]).map((f) =>
                products.map((p) => (
                  <div role="listitem" key={p.id + '-' + f} className="demoProofItem">
                    <ProofCell
                      scene={scene}
                      product={p}
                      format={f}
                      art={art}
                      override={overrides[slotOf(p, f)]}
                      productShade={shades[slotOf(p, f)]}
                      onPick={pickProof}
                    />
                  </div>
                )),
              )}
            </div>
            <div className="demoModalFoot">
              <span>演示临时预览，不含辅助线与保护区框，不写入存档。</span>
              <button type="button" className="demoBtn" onClick={() => setSamplesOpen(false)}>
                关闭并排试样
              </button>
            </div>
          </div>
        </div>
      ) : null}

      {confirmDownload ? (
        <div
          className="demoModalBack"
          role="presentation"
          onMouseDown={(e) => {
            if (e.target === e.currentTarget && !locked) setConfirmDownload(false)
          }}
        >
          <div className="demoModal" role="dialog" aria-modal="true" aria-labelledby="demoDownloadTitle">
            <div className="demoModalHead">
              <div>
                <h3 id="demoDownloadTitle">下载当前成片？</h3>
                <p>
                  将按当前共享布景和这张的单张调整，导出「{current.name} · {FORMAT_LABEL[format]}」
                  {SIZES[format][0]}×{SIZES[format][1]} 的 JPEG 成片。
                </p>
              </div>
              <button
                type="button"
                className="demoIconBtn"
                aria-label="关闭下载确认"
                disabled={locked}
                onClick={() => setConfirmDownload(false)}
              >
                <X size={18} strokeWidth={2} aria-hidden="true" />
              </button>
            </div>
            <div className="demoConfirmPreview">
              <ProductThumb url={previews[current.id] || ''} alt={`${current.name} 缩略图`} />
              <div>
                <strong>{current.name}</strong>
                <small>
                  {SHAPE_LABEL[current.shape]} · {FORMAT_LABEL[format]} · {currentOverride ? '含单张覆盖' : '沿用共享摆法'}
                  {currentShade !== undefined ? ` · 独立阴影 ${shadeText(currentShade)}` : ' · 阴影跟随场景'}
                </small>
                <small>
                  当前落点 {Math.round((scene.frames[format].floor + currentPose.y) * 1000) / 10}% · 光源
                  {scene.light < -0.02 ? '偏左' : scene.light > 0.02 ? '偏右' : '居中'}
                </small>
              </div>
            </div>
            <p className="demoHint">演示版只在当前页面临时生成并下载，不存档、不上传、不连接业务接口；批量交付请使用正式版。</p>
            <div className="demoModalFoot demoModalFootEnd">
              <button type="button" className="demoBtn" disabled={locked} onClick={() => setConfirmDownload(false)}>
                先不下载
              </button>
              <button
                type="button"
                className="demoBtn demoBtnPrimary"
                disabled={locked}
                aria-busy={busy === 'download' || undefined}
                onClick={() => void confirmDownloadNow()}
              >
                {busy === 'download' ? '正在生成成片…' : '确认下载当前成片'}
              </button>
            </div>
          </div>
        </div>
      ) : null}
    </div>
  )
}

export default LoftDemo

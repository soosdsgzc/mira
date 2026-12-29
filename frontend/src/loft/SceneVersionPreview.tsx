import { useLayoutEffect, useRef, useState } from 'react'
import { AlertTriangle, ImageOff, LoaderCircle, RefreshCw } from 'lucide-react'
import css from './scene-version-preview.css?inline'
import type { Art } from '../event/api'
import { FORMAT_LABEL, type Format, type Pose, type Product, type Scene } from './api'
import { loadArt } from './art'
import { paint } from './render'
import { stableStringify } from './state'

type Status = 'loading' | 'ready' | 'error'

export type SceneVersionPreviewProps = {
  before: Scene
  after: Scene
  product: Product
  format: Format
  override?: Pose
  productShade?: number
  availableArt?: Art
  beforeLabel: string
  afterLabel: string
  onStatusChange?: (ready: boolean) => void
}

const errorText = (error: unknown) =>
  error instanceof Error && error.message ? error.message : '素材暂时无法读取'

function neededHashes(scene: Scene, product: Product) {
  return Array.from(
    new Set([scene.background, scene.overlay, product.image].filter((h): h is string => !!h)),
  )
}

/**
 * Renders two clean thumbnails of the current product with the before/after
 * shared scenes. Both runs use the real paint() renderer, the same product,
 * single-slot pose override and single-slot product shade, without staging or
 * touching any saved proof.
 */
export function SceneVersionPreview({
  before,
  after,
  product,
  format,
  override,
  productShade,
  availableArt,
  beforeLabel,
  afterLabel,
  onStatusChange,
}: SceneVersionPreviewProps) {
  const [status, setStatus] = useState<Status>('loading')
  const [error, setError] = useState('')
  const [attempt, setAttempt] = useState(0)
  const beforeRef = useRef<HTMLCanvasElement | null>(null)
  const afterRef = useRef<HTMLCanvasElement | null>(null)
  const statusRef = useRef(onStatusChange)
  statusRef.current = onStatusChange

  const needed = Array.from(new Set([...neededHashes(before, product), ...neededHashes(after, product)]))
  const renderKey = stableStringify({
    before,
    after,
    image: product.image,
    format,
    override: override ?? null,
    productShade: productShade ?? null,
  })

  useLayoutEffect(() => {
    let live = true
    const report = (ready: boolean) => {
      if (statusRef.current) statusRef.current(ready)
    }
    const base = availableArt || {}
    const missing = needed.filter((hash) => !base[hash])

    const finish = (art: Art) => {
      if (!live) return
      const stillMissing = needed.filter((hash) => !art[hash])
      if (stillMissing.length) {
        report(false)
        setStatus('error')
        setError('缺少素材：仍有 ' + stillMissing.length + ' 项图片无法载入')
        return
      }
      try {
        const draw = (canvas: HTMLCanvasElement | null, scene: Scene, label: string) => {
          if (!canvas) throw Error('预览画布不可用')
          const width = 360
          const height = format === 'pt' ? 480 : 360
          if (canvas.width !== width) canvas.width = width
          if (canvas.height !== height) canvas.height = height
          let ctx: CanvasRenderingContext2D | null = null
          try {
            ctx = canvas.getContext('2d')
          } catch (caught) {
            throw Error('当前环境无法创建预览画布上下文：' + errorText(caught))
          }
          if (!ctx) throw Error('当前环境无法创建预览画布上下文')
          paint(ctx, scene, product, format, art, override, productShade)
          canvas.setAttribute('aria-label', label)
        }
        draw(beforeRef.current, before, '使用前预览：' + beforeLabel)
        draw(afterRef.current, after, '使用后预览：' + afterLabel)
        report(true)
        setError('')
        setStatus('ready')
      } catch (caught) {
        report(false)
        setStatus('error')
        setError('预览生成失败：' + errorText(caught))
      }
    }

    report(false)
    setStatus('loading')
    setError('')
    if (!missing.length) {
      finish(base)
      return () => {
        live = false
      }
    }
    loadArt(missing)
      .then((loaded) => finish({ ...base, ...loaded }))
      .catch((caught) => {
        if (!live) return
        report(false)
        setStatus('error')
        setError('缺少素材或无法载入：' + errorText(caught))
      })
    return () => {
      live = false
    }
    // `renderKey` captures every input that changes the rendered pixels.
  }, [renderKey, availableArt, attempt])

  const frameClass = 'svp-frame' + (format === 'pt' ? ' is-pt' : '')
  return (
    <section className="svp" aria-label="当前商品使用前后对照">
      <style>{css}</style>
      <div className="svp-head">
        <div>
          <b className="svp-title">当前商品使用前后对照</b>
          <span className="svp-product">
            {product.name} · {product.sku} · {FORMAT_LABEL[format]}
          </span>
        </div>
        <small className="svp-note">保留当前商品、单张位置与单张阴影，只对比共享布景两版。</small>
      </div>
      <div className="svp-grid">
        <figure className="svp-side svp-before">
          <figcaption className="svp-version">
            <span className="svp-dot" aria-hidden="true" />
            <span>使用前</span>
            <em>{beforeLabel}</em>
          </figcaption>
          <div className={frameClass}>
            <canvas
              ref={beforeRef}
              className="svp-canvas"
              role="img"
              width={360}
              height={format === 'pt' ? 480 : 360}
              aria-label={'使用前预览：' + beforeLabel}
              data-preview="before"
            />
            {status === 'loading' && (
              <span className="svp-overlay">
                <LoaderCircle size={16} className="spin" />
                生成中
              </span>
            )}
            {status === 'error' && (
              <span className="svp-overlay svp-overlay-error">
                <ImageOff size={16} />
                缺素材
              </span>
            )}
          </div>
        </figure>
        <figure className="svp-side svp-after">
          <figcaption className="svp-version">
            <span className="svp-dot" aria-hidden="true" />
            <span>使用后</span>
            <em>{afterLabel}</em>
          </figcaption>
          <div className={frameClass}>
            <canvas
              ref={afterRef}
              className="svp-canvas"
              role="img"
              width={360}
              height={format === 'pt' ? 480 : 360}
              aria-label={'使用后预览：' + afterLabel}
              data-preview="after"
            />
            {status === 'loading' && (
              <span className="svp-overlay">
                <LoaderCircle size={16} className="spin" />
                生成中
              </span>
            )}
            {status === 'error' && (
              <span className="svp-overlay svp-overlay-error">
                <ImageOff size={16} />
                缺素材
              </span>
            )}
          </div>
        </figure>
      </div>
      {status === 'loading' && (
        <p className="svp-status" role="status">
          <LoaderCircle size={13} className="spin" />
          正在生成两版真实成片预览…
        </p>
      )}
      {status === 'error' && (
        <div className="svp-alert" role="alert">
          <AlertTriangle size={16} />
          <div>
            <b>缺少素材，暂时无法预览两版成片</b>
            <span>{error}</span>
          </div>
          <button type="button" className="svp-retry" onClick={() => setAttempt((value) => value + 1)}>
            <RefreshCw size={13} />
            重试
          </button>
        </div>
      )}
    </section>
  )
}

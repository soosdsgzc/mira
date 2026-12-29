import { useEffect, useRef, useState } from 'react'
import { Check, ImagePlus, Palette, RefreshCw, Trash2, X } from 'lucide-react'
import { batchApi, checkLogo, type BrandKit, type BrandInput } from './batch'
import { errMsg } from './studio'

export function useBrandLogo(kit?: BrandKit) {
  const [image, setImage] = useState<{ kit: BrandKit; url?: string; failed?: boolean }>()
  useEffect(() => {
    if (!kit?.logo_url) return
    let live = true,
      url = ''
    batchApi
      .logoBlob()
      .then((blob) => {
        if (!live) return
        url = URL.createObjectURL(blob)
        setImage({ kit, url })
      })
      .catch(() => {
        if (live) setImage({ kit, failed: true })
      })
    return () => {
      live = false
      if (url) URL.revokeObjectURL(url)
    }
  }, [kit])
  return image?.kit === kit ? image : undefined
}

const validColor = (text: string) => /^#[0-9a-f]{6}$/i.test(text)
function ColorField({
  label,
  value,
  edit,
}: {
  label: string
  value: string
  edit: (v: string) => void
}) {
  return (
    <div className="bt-color-field">
      <span>{label}</span>
      <div>
        <input
          aria-label={label + '取色器'}
          type="color"
          value={validColor(value) ? value : '#000000'}
          onChange={(e) => edit(e.target.value)}
        />
        <input
          aria-label={label}
          maxLength={7}
          value={value}
          aria-invalid={!validColor(value)}
          onChange={(e) => edit(e.target.value)}
          spellCheck={false}
        />
      </div>
    </div>
  )
}

export function BrandPanel({
  kit,
  logo,
  missing,
  close,
  update,
  done,
  busy,
  setBusy,
}: {
  kit: BrandKit
  logo?: string
  missing?: boolean
  close: () => void
  update: (next: BrandKit) => void
  done: () => void
  busy: boolean
  setBusy: (v: boolean) => void
}) {
  const [form, setForm] = useState<BrandInput>({
    ...kit,
    price_prefix: kit.updated_at ? kit.price_prefix : '¥',
  })
  const [change, stage] = useState<File | null>()
  const [local, preview] = useState<string>()
  const [error, fail] = useState('')
  const input = useRef<HTMLInputElement>(null)
  const lock = useRef(false)
  const active = change === undefined ? logo : change ? local : undefined
  const hasLogo = change === undefined ? !!kit.logo_url : !!change
  const valid = validColor(form.primary_color) && validColor(form.text_color)
  const baseline: BrandInput = {
    brand_name: kit.brand_name,
    slogan: kit.slogan,
    primary_color: kit.primary_color,
    text_color: kit.text_color,
    price_prefix: kit.updated_at ? kit.price_prefix : '¥',
    font_family: kit.font_family,
  }
  const logoDirty = change === undefined ? false : change === null ? !!kit.logo_url : true
  const dirty =
    logoDirty ||
    (Object.keys(baseline) as (keyof BrandInput)[]).some(
      (key) => String(form[key] ?? '') !== String(baseline[key] ?? ''),
    )
  useEffect(() => {
    if (!change) return
    const url = URL.createObjectURL(change)
    preview(url)
    return () => URL.revokeObjectURL(url)
  }, [change])
  function patch(value: Partial<BrandInput>) {
    setForm((old) => ({ ...old, ...value }))
  }
  async function chooseLogo(file: File) {
    if (lock.current) return
    lock.current = true
    setBusy(true)
    try {
      await checkLogo(file)
      stage(file)
      fail('')
    } catch (e) {
      fail(errMsg(e))
    } finally {
      lock.current = false
      setBusy(false)
    }
  }
  async function save() {
    if (lock.current || !valid) return
    lock.current = true
    setBusy(true)
    fail('')
    let saved: BrandKit | undefined
    try {
      saved = await batchApi.saveBrandKit(form)
      if (change) saved = await batchApi.uploadBrandLogo(change)
      else if (change === null && saved.logo_url) saved = await batchApi.deleteBrandLogo()
      update(saved)
      done()
    } catch (e) {
      if (saved) update(saved)
      fail((saved ? '文字和颜色已保存，Logo 未更新。' : '') + errMsg(e))
    } finally {
      lock.current = false
      setBusy(false)
    }
  }
  return (
    <form
      className="bt-brand-panel"
      onSubmit={(e) => {
        e.preventDefault()
        void save()
      }}
    >
      <div className="bt-line">
        <Palette size={20} />
        <h2>品牌套件</h2>
        <div className="grow" />
        {dirty && (
          <small className="bt-brand-dirty" role="status">
            未保存，关闭将放弃修改
          </small>
        )}
        <button
          type="button"
          className="btn icon"
          aria-label="关闭品牌套件"
          disabled={busy}
          title={dirty ? '关闭将放弃未保存修改' : undefined}
          onClick={close}
        >
          <X size={18} />
        </button>
      </div>
      <div className="bt-brand-grid">
        <div className="bt-brand-preview">
          <div
            className="bt-brand-poster"
            style={{
              color: form.text_color,
              fontFamily: form.font_family === 'songti' ? 'Songti SC, serif' : undefined,
            }}
          >
            {active && <img src={active} alt="Logo 预览" className="bt-proof-logo" />}
            {!!form.brand_name?.trim() && (
              <>
                <div className="bt-accent" style={{ backgroundColor: form.primary_color }} />
                <strong>{form.brand_name}</strong>
              </>
            )}
            <span>{form.slogan}</span>
            <b>晨露沁润</b>
            <span>保湿精华液</span>
            <b>{form.price_prefix}299</b>
          </div>
          <small>品牌排版示意 · 配方或模板指定的品牌名和文字色优先。</small>
        </div>
        <div className="bt-brand-fields">
          <div className="bt-brand-upload">
            <input
              hidden
              aria-label="品牌 Logo 文件"
              ref={input}
              type="file"
              accept="image/png,image/jpeg,image/webp"
              onChange={(e) => {
                const file = e.target.files?.[0]
                e.target.value = ''
                if (file) void chooseLogo(file)
              }}
            />
            <button
              type="button"
              className="bt-logo-button"
              disabled={busy}
              onClick={() => input.current?.click()}
            >
              <span>{active ? <img alt="" src={active} /> : <ImagePlus size={20} />}</span>
              <span>
                <strong>{hasLogo ? '更换 Logo' : '上传 Logo'}</strong>
                <small>PNG、JPG、WebP · 5 MB 内</small>
              </span>
            </button>
            {hasLogo && (
              <button
                className="btn icon"
                type="button"
                disabled={busy}
                aria-label="移除 Logo"
                title="移除 Logo"
                onClick={() => {
                  stage(null)
                  fail('')
                }}
              >
                <Trash2 size={16} />
              </button>
            )}
          </div>
          {missing && change === undefined && (
            <small role="alert">Logo 预览读取失败，请关闭面板后刷新批量数据。</small>
          )}
          {change === null && kit.logo_url && (
            <small role="status">保存后将移除 Logo，已有任务不受影响。</small>
          )}
          <label>
            品牌名
            <input
              placeholder="例如 LUNE"
              maxLength={120}
              value={form.brand_name ?? ''}
              onChange={(e) => patch({ brand_name: e.target.value })}
            />
          </label>
          <label>
            品牌口号
            <input
              placeholder="选填"
              maxLength={160}
              value={form.slogan ?? ''}
              onChange={(e) => patch({ slogan: e.target.value })}
            />
          </label>
          <div className="bt-brand-pair">
            <ColorField
              label="品牌主色"
              value={form.primary_color}
              edit={(primary_color) => patch({ primary_color })}
            />
            <ColorField
              label="文字色"
              value={form.text_color}
              edit={(text_color) => patch({ text_color })}
            />
          </div>
          <div className="bt-brand-pair">
            <label>
              价格前缀
              <input
                maxLength={8}
                value={form.price_prefix}
                placeholder="留空不添加"
                onChange={(e) => patch({ price_prefix: e.target.value })}
              />
            </label>
            <label>
              字体
              <select
                value={form.font_family}
                onChange={(e) =>
                  patch({ font_family: e.target.value === 'songti' ? 'songti' : 'pingfang' })
                }
              >
                <option value="pingfang">苹方 · 黑体</option>
                <option value="songti">宋体</option>
              </select>
            </label>
          </div>
        </div>
      </div>
      {(!valid || error) && (
        <p role="alert" className="bt-bad">
          {valid ? error : '颜色请填写 # 和六位十六进制数字'}
        </p>
      )}
      <div className="bt-brand-actions">
        <small>仅用于保存后新建的批量与套图任务，单图导出不变。</small>
        <button className="btn primary" disabled={busy || !valid} type="submit">
          {busy ? <RefreshCw className="spin" size={15} /> : <Check size={16} />}保存品牌套件
        </button>
      </div>
    </form>
  )
}

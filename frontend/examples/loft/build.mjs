/**
 * 构建映造 0.7.0 实景摄影棚离线功能示例：
 * 以项目现有 Vite（configFile:false）独立打包，复用真实 Stage / model / render，
 * 内嵌本机素材，输出单文件 tmp/loft-demo.html（无需服务、无需联网）。
 *
 * 用法（在 frontend 目录下）：
 *   node examples/loft/build.mjs
 */
import { build } from 'vite'
import react from '@vitejs/plugin-react'
import { mkdirSync, writeFileSync, statSync } from 'node:fs'
import { dirname, normalize, posix, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const frontend = resolve(here, '../..')
const project = resolve(frontend, '..')
const entry = resolve(here, 'loft-demo.html')
const outFile = resolve(project, 'tmp/loft-demo.html')

function resolveRef(htmlName, ref) {
  if (!ref || /^(data:|https?:|blob:|#)/.test(ref)) return ''
  const clean = decodeURIComponent(ref.split('?')[0].split('#')[0])
  if (clean.startsWith('/')) return posix.normalize(clean.slice(1))
  return posix.normalize(posix.join(posix.dirname(htmlName), clean))
}

const result = await build({
  configFile: false,
  root: frontend,
  base: './',
  publicDir: false,
  logLevel: 'warn',
  plugins: [react()],
  build: {
    write: false,
    target: 'es2020',
    assetsInlineLimit: 100_000_000,
    cssCodeSplit: false,
    modulePreload: false,
    minify: true,
    rolldownOptions: {
      input: entry,
      output: { codeSplitting: false },
    },
  },
})

const outputs = (Array.isArray(result) ? result : [result]).flatMap((item) =>
  item && 'output' in item ? item.output : [],
)
const assets = new Map()
let htmlItem = null
for (const item of outputs) {
  if (item.type === 'asset' && String(item.fileName).endsWith('.html')) htmlItem = item
  else if (item.type === 'asset') assets.set(item.fileName, String(item.source))
  else if (item.type === 'chunk') assets.set(item.fileName, item.code)
}
if (!htmlItem) throw Error('未生成示例 HTML 入口，请检查 Vite 构建输出')

const htmlName = htmlItem.fileName
let html = String(htmlItem.source)
let scripts = 0
let styles = 0

html = html.replace(/<script\b[^>]*\bsrc="([^"]+)"[^>]*><\/script>/g, (tag, ref) => {
  const key = resolveRef(htmlName, ref)
  const code = key ? assets.get(key) : undefined
  if (code == null) return tag
  scripts++
  return `<script type="module">${code.replace(/<\/script/gi, '<\\/script')}</script>`
})

html = html.replace(/<link\b[^>]*>/g, (tag) => {
  const href = /href="([^"]+)"/.exec(tag)?.[1]
  const rel = /rel="([^"]+)"/.exec(tag)?.[1] || ''
  const key = resolveRef(htmlName, href || '')
  const code = key ? assets.get(key) : undefined
  if (code == null) return rel.includes('modulepreload') ? '' : tag
  if (rel.includes('stylesheet') || key.endsWith('.css')) {
    styles++
    return `<style>${code}</style>`
  }
  return tag
})

// 去掉未内联的开发式模块引用，确保单文件离线可用
const leftovers = html.match(/\b(?:src|href)="(?!data:|#)[^"]+\.(?:js|css|png|jpg|jpeg|webp|svg|mjs)"/g)
if (leftovers && leftovers.length) {
  throw Error('单文件构建仍有外部资源引用：' + leftovers.join(', '))
}
if (!scripts) throw Error('单文件构建未找到可内联的脚本')
if (!html.includes('data:image/png;base64,')) throw Error('内嵌素材未以 data URL 打包')
if (!html.includes('data:image/svg+xml') && !html.includes('data:image/svg+xml;base64')) {
  throw Error('品牌标志未以 data URL 内嵌')
}

const banner = '<!-- 映造 mira · 实景摄影棚离线功能示例（单文件演示，由 frontend/examples/loft/build.mjs 生成；临时状态不存档） -->\n'
html = html.replace(/^<!doctype html>/i, '<!doctype html>\n' + banner)
mkdirSync(dirname(outFile), { recursive: true })
writeFileSync(outFile, html, 'utf8')
const size = statSync(outFile).size
const embeds = (html.match(/data:image\/(?:png;base64|svg\+xml)/g) || []).length
console.log(
  `已生成单文件示例 ${normalize(outFile)}（${(size / 1024 / 1024).toFixed(2)} MB，内联脚本 ${scripts} 个、样式 ${styles} 段、内嵌图片 ${embeds} 处）`,
)

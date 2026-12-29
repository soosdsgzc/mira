// 单文件发布版。渲染和导出使用工作台的 Stage 与 render，图片不经过服务器。
import { createHash } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { readFileSync, writeFileSync, mkdtempSync, rmSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'

const root = fileURLToPath(new URL('../../../', import.meta.url))
const publicDir = resolve(root, 'frontend/public')
const hash = (input, format = 'hex') => createHash('sha256').update(input).digest(format)
let html = readFileSync(resolve(root, 'tmp/loft-demo.html'), 'utf8')
const pngOnly = process.argv.includes('--png')
const temp = mkdtempSync(join(tmpdir(), 'mira-encode-'))
try {
  if (!pngOnly) {
    for (const name of ['bottle', 'jar', 'box', 'pine', 'stone']) {
      const input = resolve(publicDir, 'loft', name + '.png')
      const output = join(temp, name + '.webp')
      const oldData = 'data:image/png;base64,' + readFileSync(input).toString('base64')
      if (!html.includes(oldData)) throw new Error('缺少内嵌素材 ' + name)
      execFileSync('ffmpeg', ['-nostdin', '-v', 'error', '-i', input, '-frames:v', '1',
        '-c:v', 'libwebp', '-lossless', '1', '-compression_level', '6', '-pix_fmt', 'bgra', output])
      html = html.replaceAll(oldData, 'data:image/webp;base64,' + readFileSync(output).toString('base64'))
    }
  }
} finally {
  rmSync(temp, { recursive: true, force: true })
}
const tag = /<script type="module">([\s\S]*?)<\/script>/
const matches = html.match(tag)
if (!matches || /<script\b/i.test(html.replace(tag, '')) || /\b(?:fetch|WebSocket|EventSource|XMLHttpRequest|sendBeacon)\s*\(/.test(matches[1])) {
  throw new Error('请核对脚本和联网依赖')
}
const digest = hash(matches[1].replace(/\r\n?/g, '\n'), 'base64')
const policy = `default-src 'none'; script-src 'sha256-` + digest +
  `'; style-src 'unsafe-inline'; img-src data: blob:; connect-src 'none'; object-src 'none'; form-action 'none'; base-uri 'none'`
const favicon = 'data:image/svg+xml;base64,' + readFileSync(resolve(publicDir, 'mark.svg')).toString('base64')
const meta = `<meta http-equiv="Content-Security-Policy" content="` + policy + `" />
    <meta name="referrer" content="no-referrer">
    <meta name="theme-color" content="#f6f8fb">
    <meta name="description" content="把香氛、面霜和礼盒放进窗边石台。调整位置、前景和阴影，比较六张样片，下载当前成片。图片只在设备上处理。">
    <link rel="icon" href="` + favicon + `">`
const loading = `<main id="preparing" role="status" style="display:grid;place-content:center;text-align:center;min-height:100svh;font:15px/1.8 system-ui,sans-serif;color:#415976;background:#f3f6fa"><img src="`+favicon+`" width="59" height="40" alt="" style="margin:0 auto 22px"><strong style="font-size:20px;color:#1d334f">映造 MIRA · 实景摄影棚</strong><span>正在载入窗边石台和三款商品…</span><noscript>请启用 JavaScript 以打开摄影棚。</noscript></main>`
// React 在挂载时会替换容器内的等待画面。脚本位于正文后，慢速连接也能先看到状态。
html = html.replace(tag, '').replace(/^[ \t]+$/gm, '')
  .replace('<meta charset="UTF-8" />', '<meta charset="UTF-8" />\n    '+meta)
  .replace('<title>映造 mira · 实景摄影棚示例</title>', '<title>映造 MIRA · 实景摄影棚｜0.7.0 试摆</title>')
  .replace('<div id="loft-demo-root"></div>', () => '<div id="loft-demo-root">'+loading+'</div>')
  .replace('</body>', () => matches[0]+'\n  </body>')
if (!html.includes('Content-Security-Policy') || !html.includes('id="preparing"')) throw new Error('发布模板不匹配')
const dest = resolve(root, 'index.html')
writeFileSync(dest, html)
console.log('映造 0.7.0 试摆', Buffer.byteLength(html), 'bytes', hash(html))

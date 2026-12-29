import {
  type Art,
  type Design,
  type Page,
  type Move,
  sizes,
  standard,
  title,
  cost,
  cash,
  initialPage,
} from './api'
import { drawBase, drawFront, drawShade, measureContent } from '../loft/render'
import { loftFormat } from './loft'
export type Rect = { x: number; y: number; w: number; h: number }
type Ctx = CanvasRenderingContext2D
type numberString = [number, string]
const INKS = ['#3d291b', '#123d5c', '#fff4df', '#30293e']
const fontSerif = '"Songti SC","STSong","Noto Serif CJK SC","SimSun",serif'
const fontSans = '"PingFang SC","Microsoft YaHei","Heiti SC",sans-serif'
const fontLatin = '"Didot","Bodoni 72","Baskerville","Times New Roman",serif'
const fontLabel = '"Avenir Next","Helvetica Neue",Arial,sans-serif'
function grd(ctx: Ctx, x: number, y: number, u: number, v: number, stops: numberString[]) {
  const g = ctx.createLinearGradient(x, y, u, v)
  for (const [pos, color] of stops) g.addColorStop(pos, color)
  return g
}
function bg(
  ctx: Ctx,
  w: number,
  h: number,
  theme: number,
  layout: number,
  r: number,
  SOURCES: Art,
  custom: HTMLImageElement | null,
) {
  const sheet = SOURCES.sets,
    tile = sheet.width / 2,
    margin = 4
  const square = tile - 2 * margin,
    tx = tile * ((theme === 0 ? 1 : theme === 1 ? 0 : theme) % 2) + margin,
    ty = tile * (theme >= 2 ? 1 : 0) + margin
  ctx.save()
  if (theme === 0) {
    ctx.translate(w, 0)
    ctx.scale(-1, 1)
  }
  const pos = r === 2 ? 0.24 : r === 1 ? 0.28 : 0
  if (custom) {
    const f = Math.max(w / custom.width, h / custom.height)
    ctx.resetTransform()
    ctx.setTransform(ctx.canvas.width / w, 0, 0, ctx.canvas.height / h, 0, 0)
    ctx.drawImage(
      custom,
      (w - custom.width * f) / 2,
      (h - custom.height * f) / 2,
      custom.width * f,
      custom.height * f,
    )
  } else if (w <= h) {
    ctx.drawImage(sheet, tx + square * (1 - w / h) * pos, ty, (square * w) / h, square, 0, 0, w, h)
  } else {
    const height = (square * h) / w,
      fy = theme === 0 ? 0.57 : theme === 1 ? 0.42 : 0.5
    ctx.drawImage(
      sheet,
      tx,
      ty + (square - height) * fy,
      square,
      height,
      w * -0.001,
      h * -0.001,
      w * 1.002,
      h * 1.002,
    )
  }
  ctx.restore()
  const light =
    theme === 0 ? '255,248,234' : theme === 1 ? '235,248,255' : theme === 2 ? '50,3,11' : '255,252,252'
  const veil = (n: number) => 'rgba(' + light + ',' + n + ')'
  const center = layout === 1 || (r === 2 && layout !== 2)
  const wash = center
    ? grd(ctx, 0, 0, 0, h, [
        [0, veil(0.91)],
        [0.26, veil(0.58)],
        [0.54, veil(0.02)],
        [1, veil(0)],
      ])
    : grd(ctx, 0, 0, w * 0.79, h * 0.24, [
        [0, veil(0.92)],
        [0.35, veil(0.76)],
        [0.75, veil(0.15)],
        [1, veil(0)],
      ])
  ctx.fillStyle = wash
  ctx.fillRect(0, 0, w, h)
  if (layout === 1) {
    ctx.fillStyle = grd(ctx, 0, h * 0.82, 0, h, [
      [0, veil(0)],
      [0.4, veil(0.91)],
      [1, veil(0.975)],
    ])
    ctx.fillRect(0, h * 0.82, w, h * 0.18)
  }
  if (theme === 0 || theme === 2) {
    const a = ctx.createRadialGradient(w * 0.39, h * 0.2, 0, w * 0.39, h * 0.2, h * 0.66)
    a.addColorStop(0, veil(0.2))
    a.addColorStop(1, veil(0))
    ctx.fillStyle = a
    ctx.fillRect(0, 0, w, h)
  }
}
function text(
  c: Ctx,
  s: string,
  x: number,
  y: number,
  size: number,
  font: string,
  weight: number,
  color: string,
  align = 'left',
  space = 0,
  max = Infinity,
) {
  c.save()
  c.font = weight + ' ' + size + 'px ' + font
  c.fillStyle = color
  c.textBaseline = 'middle'
  const chars = Array.from(s)
  const ww = chars.map((a) => c.measureText(a).width)
  const width = ww.reduce((a, b) => a + b, 0) + (chars.length - 1) * space
  const sc = Math.min(1, max / Math.max(1, width))
  const real = width * sc,
    left = x - (align === 'center' ? real * 0.5 : align === 'right' ? real : 0)
  c.translate(left, y)
  c.scale(sc, sc)
  let off = 0
  for (let i = 0; i < chars.length; i++) {
    c.fillText(chars[i], off, 0)
    off += ww[i] + space
  }
  c.restore()
  return { x: left, y: y - size * sc * 0.55, w: real, h: size * sc * 1.1 }
}
function markText(
  c: Ctx,
  t: string,
  x: number,
  y: number,
  size: number,
  inks: string,
  a = 'left',
  max = 1e5,
) {
  return text(c, t, x, y, size, fontLabel, 500, inks, a, size * 0.18, max)
}
function drawBottle(
  c: Ctx,
  image: HTMLImageElement,
  x: number,
  floor: number,
  bw: number,
  theme: number,
  strength: number,
) {
  const sx = 0,
    sy = 0,
    sw = image.width,
    sh = image.height
  const bh = (bw * sh) / sw,
    xx = x - bw / 2,
    yy = floor - bh
  const cast = theme === 2 ? '30,0,4' : theme === 1 ? '17,45,70' : '66,39,14'
  function shadow(x1: number, y1: number, w: number, h: number, rot: number, opacity: number) {
    opacity *= strength
    c.save()
    c.translate(x1, y1)
    c.rotate(rot)
    c.scale(w, h)
    const g = c.createRadialGradient(0, 0, 0, 0, 0, 1)
    g.addColorStop(0, 'rgba(' + cast + ',' + opacity + ')')
    g.addColorStop(0.62, 'rgba(' + cast + ',' + opacity * 0.55 + ')')
    g.addColorStop(1, 'rgba(' + cast + ',0)')
    c.fillStyle = g
    c.fillRect(-1, -1, 2, 2)
    c.restore()
  }
  shadow(x - bw * 0.22, floor - bw * 0.018, bw * 0.94, bw * 0.118, 0.04, 0.26)
  shadow(x, floor - bw * 0.01, bw * 0.59, bw * 0.06, 0, 0.48)
  shadow(x, floor - bw * 0.008, bw * 0.49, bw * 0.024, 0, 0.33)
  if (theme === 1 || theme === 2) {
    c.save()
    c.beginPath()
    c.rect(xx, floor, bw, bw * 0.09)
    c.clip()
    c.translate(x, floor)
    c.scale(1, -1)
    c.globalAlpha = 0.11
    c.drawImage(image, sx, sy, sw, sh, -bw / 2, 0, bw, bh)
    c.restore()
  }
  c.drawImage(image, sx, sy, sw, sh, xx, yy, bw, bh)
  return { x: xx, y: yy, w: bw, h: bh }
}
// Positions are authored per format. Widths refer to the full visible bottle.
const POS = [
  [
    [
      [3, 0.814, 0.756, 0.183],
      [1, 0.561, 0.824, 0.296],
      [2, 0.265, 0.841, 0.288],
    ],
    [
      [3, 0.789, 0.77, 0.21],
      [1, 0.53, 0.797, 0.331],
      [2, 0.238, 0.84, 0.34],
    ],
    [
      [3, 0.808, 0.784, 0.243],
      [1, 0.49, 0.788, 0.37],
      [2, 0.224, 0.82, 0.366],
    ],
    [
      [3, 0.852, 0.796, 0.144],
      [1, 0.651, 0.831, 0.201],
      [2, 0.461, 0.846, 0.224],
    ],
  ],
  [
    [
      [2, 0.205, 0.804, 0.285],
      [1, 0.525, 0.804, 0.26],
      [3, 0.798, 0.804, 0.198],
    ],
    [
      [2, 0.204, 0.792, 0.302],
      [1, 0.522, 0.792, 0.285],
      [3, 0.81, 0.792, 0.22],
    ],
    [
      [2, 0.206, 0.798, 0.327],
      [1, 0.537, 0.798, 0.3],
      [3, 0.826, 0.798, 0.232],
    ],
    [
      [2, 0.316, 0.821, 0.179],
      [1, 0.525, 0.821, 0.161],
      [3, 0.689, 0.821, 0.125],
    ],
  ],
  [
    [
      [3, 0.872, 0.756, 0.137],
      [2, 0.478, 0.807, 0.25],
      [1, 0.7, 0.846, 0.247],
    ],
    [
      [3, 0.863, 0.75, 0.17],
      [2, 0.362, 0.79, 0.31],
      [1, 0.65, 0.836, 0.295],
    ],
    [
      [3, 0.841, 0.76, 0.208],
      [2, 0.232, 0.785, 0.342],
      [1, 0.55, 0.838, 0.338],
    ],
    [
      [3, 0.867, 0.783, 0.125],
      [2, 0.493, 0.806, 0.214],
      [1, 0.706, 0.857, 0.185],
    ],
  ],
]

function copy(c: Ctx, k: string, pg: Page, ink: string, d: Design, art: Art): Record<string, Rect> {
  const [p, i, r] = [...k].map(Number),
    [w, h] = sizes[r],
    b = Math.min(w, h),
    j = pg.layout,
    brand = d.brand,
    phase = d.phases[p],
    item = d.products[i - 1]
  const center = j === 1 || (r === 2 && j === 0),
    wide = r === 3
  let ax = center ? 0.5 : wide ? 0.072 : 0.074
  let y1 = center ? 0.073 : 0.083,
    y2 = center ? 0.165 : 0.195,
    y3 = center ? 0.245 : 0.282
  if (r === 2) {
    y1 = 0.097
    y2 = 0.183
    y3 = 0.255
  }
  if (r === 1) {
    y1 = 0.081
    y2 = 0.166
    y3 = 0.237
  }
  if (wide) {
    y1 = center ? 0.068 : 0.19
    y2 = center ? 0.146 : 0.35
    y3 = center ? 0.22 : 0.466
  }
  if (j === 2) {
    ax = wide ? 0.09 : 0.081
    y1 = r === 2 ? 0.14 : r === 1 ? 0.135 : wide ? 0.209 : 0.136
    y2 = y1 + (wide ? 0.146 : r === 2 ? 0.082 : 0.114)
    y3 = y2 + (wide ? 0.12 : r === 2 ? 0.065 : 0.084)
  }
  const a = center ? 'center' : 'left',
    mx = (center ? 0.88 : wide ? 0.358 : r === 2 ? 0.816 : j === 2 ? 0.51 : 0.49) * w
  const fs = (wide && center ? 0.066 : wide ? 0.106 : r === 2 ? 0.122 : r === 1 ? 0.107 : 0.092) * b
  const gd = pg.moves.title || { x: 0, y: 0, s: 1 }
  const tx = ax * w + gd.x * w,
    ty = y2 * h + gd.y * h
  if (brand.logo) {
    const logo = art[brand.logo],
      f = Math.min(mx / 2 / logo.width, (b * 0.064) / logo.height)
    c.drawImage(
      logo,
      ax * w - (center ? (logo.width * f) / 2 : 0),
      y1 * h - (logo.height * f) / 2,
      logo.width * f,
      logo.height * f,
    )
  } else
    markText(
      c,
      brand.name,
      ax * w,
      y1 * h,
      b * (wide && center ? 0.019 : r === 2 ? 0.028 : 0.022),
      ink,
      a,
      mx,
    )
  const bb = text(
    c,
    title(d, k),
    tx,
    ty,
    fs * gd.s,
    brand.font === 'modern' ? fontSans : fontSerif,
    600,
    ink,
    a,
    fs * 0.065,
    mx,
  )
  const sub = i
    ? (item.role === '赠品' ? '赠品  ·  ' : '') + item.sub
    : d.products.map((m) => (m.role === '赠品' ? '赠 ' : '') + m.name).join('   ·   ')
  text(
    c,
    sub,
    ax * w,
    y3 * h,
    b * (wide && center ? 0.022 : r === 2 ? 0.034 : 0.026),
    fontSans,
    400,
    ink,
    a,
    b * 0.002,
    mx,
  )
  const caption = [phase.caption, phase.starts, p && d.ends ? '至 ' + d.ends : ''].filter(Boolean).join('  ')
  if (caption) {
    c.fillStyle = 'rgba(255,255,255,.88)'
    c.fillRect(0, h * 0.957, w, h * 0.043)
    text(c, caption, w * 0.5, h * 0.979, b * 0.024, fontSans, 500, '#27374b', 'center', 1, w * 0.92)
  }
  let yp = center
    ? wide
      ? 0.916
      : r === 2
        ? 0.88
        : 0.91
    : wide
      ? 0.646
      : r === 2
        ? 0.361
        : r === 1
          ? 0.334
          : 0.39
  if (j === 0 && r === 2) yp = 0.336
  if (j === 1) yp = caption ? 0.893 : 0.921
  if (j === 2 && !wide) yp = r === 2 ? 0.381 : r === 1 ? 0.444 : 0.49
  const xp = ax
  const price = cost(d, k)
  if (price !== null) {
    ink = brand.accent || ink
    const sz = (wide && center ? 0.063 : r === 2 ? 0.093 : wide ? 0.102 : r === 1 ? 0.091 : 0.082) * b
    const cost = cash(price),
      m = pg.moves.price || { x: 0, y: 0, s: 1 }
    let s = sz * m.s
    const px = (center ? 0.5 : xp) * w + m.x * w,
      py = yp * h + m.y * h
    c.save()
    c.font = '500 ' + s + 'px ' + fontLatin
    const safeWidth = (wide ? 0.25 : r === 2 ? 0.7 : 0.366) * w
    const rawWidth = Math.min(c.measureText(cost).width, s * 3.05)
    const sc = Math.min(1, safeWidth / (rawWidth + s * 1.56))
    s *= sc
    const wideVal = rawWidth * sc
    const start = px - (center ? (wideVal + s * 1.56) / 2 : 0)
    c.restore()
    text(c, '¥', start, py + s * 0.045, s * 0.53, fontLabel, 500, ink)
    const val = text(c, cost, start + s * 0.395, py, s, fontLatin, 500, ink, 'left', -0.018 * s, s * 3.05)
    text(
      c,
      i ? '单品价' : brand.badge,
      val.x + val.w + s * 0.2,
      py + s * 0.068,
      s * 0.285,
      fontSans,
      450,
      ink,
      'left',
      s * 0.018,
      s * 0.94,
    )
    return { title: bb, price: { x: start, y: py - s * 0.52, w: val.w + s * 1.53, h: s * 1.04 } }
  }
  const htxt = p ? '即 日 开 售' : '敬 请 期 待'
  const sz = (r === 2 ? 0.034 : wide ? 0.026 : 0.025) * b
  const label = i ? (item.role === '赠品' ? '随单赠送' : '单品') + '   /   ' + htxt : '组合装　/　' + htxt
  text(c, label, xp * w, yp * h, sz, fontSans, 500, ink, a, sz * 0.03, mx)
  return { title: bb }
}

export function paint(cv: HTMLCanvasElement, d: Design, k: string, art: Art, limit = Infinity) {
  const i = +k[1],
    r = +k[2],
    pg = d.pages[k] || initialPage(),
    j = pg.layout
  const [W, H] = sizes[r],
    scale = Math.min(limit / Math.max(W, H), 1),
    w = Math.round(W * scale),
    h = Math.round(H * scale)
  if (cv.width !== w) cv.width = w
  if (cv.height !== h) cv.height = h
  const c = cv.getContext('2d', { alpha: false })!
  c.setTransform(w / W, 0, 0, h / H, 0, 0)
  c.imageSmoothingEnabled = true
  c.imageSmoothingQuality = 'high'
  const loft = pg.loft?.scene ?? null
  if (loft) drawBase(c, loft, art)
  else bg(c, W, H, pg.scene, j, r, art, d.brand.background ? art[d.brand.background] : null)
  const order = d.products
    .map((m, n) => ({ id: n + 1, role: m.role }))
    .sort((a, b) => ['主推', '搭配', '赠品'].indexOf(a.role) - ['主推', '搭配', '赠品'].indexOf(b.role))
  let pos = POS[j][r]
    .filter(([n]) => n <= order.length)
    .map(([n, x, y, bw]) => [order[n - 1].id, x, y, bw, n])
  if (!i && order.length === 2 && j === 1)
    pos = pos.map(([n, , y, bw, t]) => [n, t === 1 ? 0.66 : 0.34, y, bw, t])
  if (i) {
    const x = r === 2 ? [0.59, 0.5, 0.61][j] : r === 1 ? [0.642, 0.5, 0.69][j] : [0.68, 0.5, 0.74][j]
    pos = [[i, x, 0.807, r === 3 ? 0.37 : r === 2 ? 0.71 : r === 1 ? 0.54 : 0.483, 1]]
  }
  if (pg.front) {
    const at = pos.findIndex((x) => x[0] === pg.front)
    if (at >= 0) pos.push(...pos.splice(at, 1))
  }
  // Reuse the loft scene's table baseline for this format while keeping the
  // activity's relative arrangement and every hand-adjusted move offset.
  const baseY = pos.length ? pos.reduce((sum, entry) => sum + entry[2], 0) / pos.length : 0.807
  const lift = loft ? loft.frames[loftFormat(r)].floor - baseY : 0
  const placed = pos.map(([n, x, y, bw, rank]) => {
    const id = 'p' + n,
      move = pg.moves[id] || standard,
      img = art[d.products[n - 1].image]
    const maxH = i
      ? [0.56, 0.505, 0.45][j] * (r === 2 ? (j === 0 ? 0.74 : 0.82) : r === 3 ? (j === 1 ? 1.02 : 1.11) : 1)
      : Math.min(
          j === 1 ? 0.51 : r === 2 ? 0.445 : r === 1 ? 0.51 : r === 3 ? 0.67 : 0.54,
          rank === 2 ? (r === 3 ? 0.48 : 0.375) : 1,
        )
    const width = Math.min(bw * W, (maxH * H * img.width) / img.height)
    return {
      id,
      img,
      x: (x + move.x) * W,
      y: (y + move.y + lift) * H,
      width: width * move.s,
      shadow: move.shadow,
    }
  })
  const boxes: Record<string, Rect> = {}
  if (loft) {
    // Shared light direction, softness and length from the reused scene, while
    // the activity keeps its own composition, product swap and hand adjustments.
    for (const at of placed) {
      if (!at.img?.width || !at.img?.height) continue
      // The activity's per-item shadow adjustment scales the reused scene's
      // shadow strength; zero hides only this item's shadow.
      const strength = Math.min(1, Math.max(0, loft.shade * (at.shadow ?? 1)))
      if (strength <= 0.001) continue
      const bh = (at.width * at.img.height) / at.img.width
      const xx = at.x - at.width / 2,
        yy = at.y - bh
      const m = measureContent(at.img)
      drawShade(c, { ...loft, shade: strength }, {
        x: (xx + m.x * at.width) / W,
        y: (yy + m.y * bh) / H,
        w: (m.w * at.width) / W,
        h: (m.h * bh) / H,
      })
    }
    for (const at of placed)
      boxes[at.id] = drawBottle(c, at.img, at.x, at.y, at.width, 0, 0)
    drawFront(c, loft, art)
  } else {
    for (const at of placed)
      boxes[at.id] = drawBottle(
        c, at.img, at.x, at.y, at.width, pg.scene, at.shadow,
      )
  }
  return Object.assign(boxes, copy(c, k, pg, d.brand.ink || INKS[pg.scene], d, art))
}
export function issues(d: Design, k: string, boxes: Record<string, Rect>) {
  const [w, h] = sizes[+k[2]],
    messages = new Set<string>()
  for (const [a, b] of Object.entries(boxes)) {
    if (b.x < 0 || b.y < 0 || b.x + b.w > w || b.y + b.h > h) messages.add('图层超出边缘')
    else if (Math.min(b.x, b.y, w - b.x - b.w, h - b.y - b.h) < 12) messages.add('靠近边缘')
    if (a === 'price' || a === 'title') {
      for (const [other, o] of Object.entries(boxes)) {
        if (
          other !== a &&
          Math.min(b.x + b.w, o.x + o.w) > Math.max(b.x, o.x) &&
          Math.min(b.y + b.h, o.y + o.h) > Math.max(b.y, o.y)
        )
          messages.add('检查文字遮挡')
      }
    }
  }
  if (title(d, k).length > 9 || d.products.some((m) => m.name.length > 10)) messages.add('长标题请复核')
  return [...messages]
}
export function adjust(page: Page, id: string, patch: Partial<Move>) {
  if (page.locked.includes(id)) return
  page.moves[id] = { ...standard, ...page.moves[id], ...patch }
}
export function output(cv: HTMLCanvasElement, type = 'image/jpeg') {
  return new Promise<Blob>((resolve, reject) =>
    cv.toBlob((b) => (b ? resolve(b) : reject(Error('画面编码失败，请重试'))), type, 0.94),
  )
}

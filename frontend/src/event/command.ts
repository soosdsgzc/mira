import {
  type Design,
  type Page,
  amount,
  standard,
  slots,
  initialPage,
  formats,
  scenes,
  cost,
  title,
} from './api'
import { adjust, type Rect } from './render'
import { loftVisible } from './loft'
export function modify(d: Design, keys: string[], edit: (pg: Page, id: string) => void) {
  const next = structuredClone(d)
  keys.forEach((k) => edit((next.pages[k] ??= initialPage()), k))
  return next
}
export function affected(d: Design, next: Design) {
  const old = slots(d)
  return slots(next).filter((k) => {
    if (!old.includes(k)) return true
    const [p, i] = [+k[0], +k[1]],
      a = d.phases[p],
      b = next.phases[p]
    if (
      a.starts !== b.starts ||
      a.caption !== b.caption ||
      (p && d.ends !== next.ends) ||
      title(d, k) !== title(next, k) ||
      cost(d, k) !== cost(next, k)
    )
      return true
    const fields = (v: Design) => {
      const { scene, layout, moves, front, loft } = v.pages[k] ?? initialPage()
      const { badge, ...brand } = v.brand
      return [
        scene,
        layout,
        moves,
        front,
        loftVisible(loft ?? null, +k[2]),
        brand,
        !i && cost(v, k) ? badge : null,
        (i ? [v.products[i - 1]] : v.products).map((m) => [m.image, m.role, m.name, m.sub, m.sku]),
      ]
    }
    return JSON.stringify(fields(d)) !== JSON.stringify(fields(next))
  })
}
export function interpret(
  d: Design,
  k: string,
  scope: string,
  target: string,
  boxes: Record<string, Rect>,
  raw: string,
  selected: string[] = [],
) {
  const t = raw.trim().replace(/\s/g, ''),
    r = +k[2]
  if (!t || /不要|不改|别动|取消|折|降价|单品价|预热价|[%万千]/.test(t))
    throw Error('请明确修改一项，如「标题上移」「放大主瓶」或「组合价改为 279 元」')
  if (/价|[¥￥]|元/.test(t)) {
    const a = t.match(/-?\d+(?:\.\d+)?/g)
    if (a?.length !== 1 || !amount(a[0]) || /预热|单品|减|便宜|涨|降/.test(t))
      throw Error('请填写开售组合价，如「礼盒价改成 279 元」')
    return { price: a[0] }
  }
  const ratio = formats.findIndex((f) => t.replace(/：/g, ':').includes(f))
  if (
    (ratio >= 0 && r !== ratio) ||
    (/竖屏/.test(t) && r !== 2) ||
    (/横幅/.test(t) && r !== 3) ||
    (/竖版/.test(t) && r !== 1 && r !== 2)
  )
    throw Error('请先选择指定画幅，竖版可选 3:4 或 9:16')
  const words = t.match(/标题(?:改成|改为|换成|改)(.{1,30})$/)?.[1]
  const scene = words ? -1 : [/暖白|石台/, /冰川|蓝色/, /绯红|丝绒/, /银白|柔光/].findIndex((a) => a.test(t))
  if (scene >= 0 && d.brand.background) throw Error('本活动有自有背景，请先在品牌素材库移除')
  const products = Object.keys(boxes)
    .filter((a) => /^p\d/.test(a))
    .sort((a, b) => boxes[a].x - boxes[b].x)
  const id = /标题/.test(t)
    ? 'title'
    : /右边|最右|右侧/.test(t)
      ? products.at(-1)
      : /左边|最左|左侧/.test(t)
        ? products[0]
        : products.find((v) => t.includes(d.products[+v[1] - 1].name)) ||
          (/主瓶|主推|主体/.test(t)
            ? 'p' + (+k[1] || d.products.findIndex((m) => m.role === '主推') + 1)
            : target)
  const x = /左移|往左/.test(t) ? -0.03 : /右移|往右/.test(t) ? 0.03 : 0,
    y = /上移|往上/.test(t) ? -0.032 : /下移|往下/.test(t) ? 0.032 : 0,
    s = /放大|大一点/.test(t) ? 0.08 : /缩小|小一点/.test(t) ? -0.08 : 0
  if (scene < 0 && !words && (!id || !boxes[id] || !(x || y || s)))
    throw Error('请选中图层再输入放大、缩小或移动方向')
  const region = /只改|仅改|本张|当前/.test(t) ? 'one' : scope
  const keys = slots(d)
    .filter((v) =>
      region === 'selected'
        ? selected.includes(v)
        : v === k ||
          (!d.pages[v]?.detached &&
            (region === 'all' || (region === 'group' && v.slice(0, 2) === k.slice(0, 2)))),
    )
    .filter(
      (v) =>
        scene >= 0 ||
        (id &&
          !d.pages[v]?.locked.includes(id) &&
          (id === 'title' ||
            (id === 'price' && cost(d, v)) ||
            (/^p\d/.test(id) && (v[1] === '0' || id[1] === v[1])))),
    )
  const next = modify(d, keys, (q) => {
    if (words) q.title = words
    else if (scene >= 0) q.scene = scene
    else if (id) {
      const m = q.moves[id] || standard
      adjust(q, id, { x: m.x + x, y: m.y + y, s: Math.max(0.1, Math.min(2, m.s + s)) })
    }
  })
  return {
    next,
    keys,
    heading: words
      ? '更换标题'
      : scene >= 0
        ? '换成' + scenes[scene]
        : '调整' + (id === 'title' ? '标题' : id === 'price' ? '价格' : d.products[+id![1] - 1].name),
  }
}

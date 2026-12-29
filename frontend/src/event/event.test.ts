import { describe, it, expect } from 'vitest'
import { slots, cost, amount, setup, initialPage, standard, type Product } from './api'
import { affected, interpret, modify } from './command'
import { applyBrief, briefPriceNotice, validate } from './Setup'
import { issues } from './render'
const products: Product[] = ['山雾', '栖木', '月桃'].map((name, i) => ({
  name,
  sku: String(i),
  price: 5000,
  role: ['主推', '搭配', '赠品'][i],
  unit: null,
  original: 'a'.repeat(64),
  image: 'a'.repeat(64),
  stamp: '',
  sub: '',
}))
const direction = { teaser: true, sale: true, layout: 1, scene: 1 }
const box = { x: 160, y: 100, w: 100, h: 150 }
describe('活动创作台', () => {
  it('预热不标价不应覆盖开售组合价', () => {
    const d = applyBrief(setup(products), '预热不标价，开售礼盒价 299 元，三件并排陈列', direction)
    expect(slots(d).length).toBe(32)
    expect(slots(d).filter((k) => cost(d, k))).toEqual(['100', '101', '102', '103'])
    expect(cost(d, '100')).toBe(29900)
    expect(
      cost(applyBrief(setup(products), '预热不显示价格，开售只在礼盒图上标 299 元。', direction), '100'),
    ).toBe(29900)
    expect(d.pages['012'].layout).toBe(1)
    const next = structuredClone(d)
    next.phases[1].price = 27900
    expect(affected(d, next)).toEqual(['100', '101', '102', '103'])
  })
  it('留空模糊信息，按档期读取明确价格', () => {
    const d = setup(products)
    for (const s of [
      '礼盒价 299 元，礼盒价 279 元',
      '组合价 -50',
      '礼盒价 9 折',
      '礼盒价 3 万',
      '组合价 0',
      '不要开售礼盒价 299 元',
    ])
      expect(applyBrief(d, s, direction).phases[1].price).toBeNull()
    const n = applyBrief(d, '预热组合价 98 元，开售组合价 105.5 元', direction)
    expect(n.phases.map((p) => p.price)).toEqual([9800, 10550])
    expect(amount('1.025')).toBeNull()
  })
  it('赠品不标单品价，开售单品显示独立价格', () => {
    const d = setup(products, true)
    d.phases[1].singles = true
    expect(cost(d, '130')).toBeNull()
    expect(cost(d, '120')).toBe(5000)
  })
  it('独立画幅和锁定图层不受全组命令影响', () => {
    const d = setup(products, true)
    d.pages['102'] = { ...initialPage(), detached: true }
    d.pages['101'] = { ...initialPage(), locked: ['title'] }
    const a = interpret(d, '100', 'group', '', { title: box }, '标题上移')
    expect(a.keys).toEqual(['100', '103'])
    expect(a.next!.pages['100'].moves.title.y).toBeLessThan(0)
    expect(d.pages['100']).toBeUndefined()
  })
  it('选中实际最右商品，尊重当前比例', () => {
    const d = setup(products, true)
    const a = interpret(
      d,
      '102',
      'all',
      '',
      { p1: box, p3: { ...box, x: 800 } },
      '把右边的瓶子放大一点，只改竖版',
    )
    expect(a.keys).toEqual(['102'])
    expect(a.next!.pages['102'].moves.p3.s).toBeGreaterThan(1)
    expect(() => interpret(d, '100', 'one', '', { p1: box }, '右边放大一点只改竖版')).toThrow()
  })
  it('仅修改明确选中的稿件，跳过被锁的标题', () => {
    const d = modify(setup(products, true), ['111'], (p) => p.locked.push('title'))
    const a = interpret(d, '100', 'selected', '', { title: box }, '标题上移', ['003', '111', '112'])
    expect(a.keys).toEqual(['003', '112'])
    expect(affected(d, a.next!)).toEqual(['003', '112'])
  })
  it('档期顺序和最终文字安全范围', () => {
    const d = setup(products, true)
    d.ends = '2025-01-01'
    d.phases[1].starts = '2025-02-01'
    expect(() => validate(d)).toThrow()
    expect(issues(d, '100', { title: box, p1: box })).toContain('检查文字遮挡')
    expect(issues(d, '100', { title: { ...box, x: -40 } })).toContain('图层超出边缘')
  })
  it('更换一件商品保留其他手动位置', () => {
    const d = modify(setup(products, true), ['101'], (p) => (p.moves.p1 = { ...standard, x: 0.012 }))
    const n = structuredClone(d)
    n.products[1].image = 'b'.repeat(64)
    expect(affected(d, n).length).toBe(16)
    expect(n.pages['101'].moves.p1.x).toBe(0.012)
  })
})


describe('未自动采用的金额与标价提示', () => {
  const brief = (text: string, before = setup(products)) => {
    const after = applyBrief(before, text, direction)
    return { before, after, notice: briefPriceNotice(before, after, text) }
  }
  it('“开售标价 299 元”保持不猜价，并明确未写入与可写示例', () => {
    const { after, notice } = brief('做一套宣传图，预热不标价，开售标价 299 元。')
    expect(after.phases[1].price).toBeNull()
    expect(after.phases[1].show).toBe(false)
    expect(after.phases[0].show).toBe(false)
    expect(notice).toContain('开售金额没说明是组合价还是单品价')
    expect(notice).toContain('本次未自动写入任何价格')
    expect(notice).toContain('可写「开售组合价 299 元」')
    expect(notice).not.toContain('预热金额')
    expect(notice).not.toMatch(/已生效|已写入|已设置/)
  })
  it('中文全角标点同样识别标价意图与明确组合价', () => {
    const ambiguous = brief('做一套宣传图、预热不标价；开售标价：299 元！')
    expect(ambiguous.after.phases[1].price).toBeNull()
    expect(ambiguous.notice).toContain('开售金额没说明是组合价还是单品价')
    expect(ambiguous.notice).toContain('可写「开售组合价 299 元」')
    for (const text of [
      '预热不标价，开售礼盒价 299 元',
      '预热不标价；开售礼盒价：299 元！',
      '开售组合价 299 元',
      '开售只在礼盒图上标 299 元。',
      '开售套装图标：￥299 元？',
    ]) {
      const result = brief(text)
      expect(result.after.phases[1].price).toBe(29900)
      expect(result.after.phases[1].show).toBe(true)
      expect(result.notice).toBe('')
    }
  })
  it('仅日期、单纯预热不标价、尺寸件数等不误报', () => {
    for (const text of [
      '预热：2026-12-01，开售：2026-12-10',
      '预热日期 2026-12-01，开售日期 2026-12-10',
      '预热不标价',
      '预热不标价，开售标价',
      '做一套宣传图，1：1 方图，3 件并排，每款 6 张，留白 30%',
      '规格 50ml，2 列排版，20 款商品',
    ]) {
      const result = brief(text)
      expect(result.notice).toBe('')
    }
    const dated = brief('预热：2026-12-01，开售：2026-12-10').after
    expect(dated.phases.map((p) => p.starts)).toEqual(['2026-12-01', '2026-12-10'])
  })
  it('单品价与冲突金额不自动采用', () => {
    const single = brief('开售单品价 299 元')
    expect(single.after.phases[1].price).toBeNull()
    expect(single.notice).toContain('开售单品价 299 元不会自动填入组合价')
    expect(single.notice).toContain('本次未自动写入开售组合价')
    expect(single.notice).not.toMatch(/已生效/)

    const multiple = brief('开售组合价 299 元，开售组合价 399 元')
    expect(multiple.after.phases[1].price).toBeNull()
    expect(multiple.notice).toContain('标价有冲突')
    expect(multiple.notice).toContain('299 元、399 元')
    expect(multiple.notice).toContain('本次未自动写入开售组合价')

    const ambiguousMany = brief('开售标价 299 元，开售标价 399 元')
    expect(ambiguousMany.after.phases[1].price).toBeNull()
    expect(ambiguousMany.notice).toContain('标价有冲突')
    expect(ambiguousMany.notice).toContain('299 元、399 元')

    const hidden = brief('开售不标价，开售组合价 299 元')
    expect(hidden.after.phases[1].price).toBeNull()
    expect(hidden.after.phases[1].show).toBe(false)
    expect(hidden.notice).toContain('标价有冲突')
    expect(hidden.notice).toContain('不标价')
    expect(hidden.notice).toContain('299 元')
  })
  it('已有手填价时明确保留原设置、未自动改写并请复查', () => {
    const before = setup(products)
    before.phases[1].price = 39900
    before.phases[1].show = true
    const existing = brief('开售标价 299 元', before)
    expect(existing.after.phases[1].price).toBe(39900)
    expect(existing.notice).toContain('已保留原有开售组合价 ¥399')
    expect(existing.notice).toContain('本次未自动改写')
    expect(existing.notice).toContain('复查')
    expect(existing.notice).toContain('可写「开售组合价 299 元」')
    expect(existing.notice).not.toMatch(/已生效|已更新/)

    const same = setup(products)
    same.phases[1].price = 29900
    same.phases[1].show = true
    const preserved = brief('开售标价 299 元', same)
    expect(preserved.after.phases[1].price).toBe(29900)
    expect(preserved.notice).toContain('已保留原有开售组合价 ¥299')
    expect(preserved.notice).toContain('本次未自动改写')

    const explicit = brief('开售礼盒价 299 元', before)
    expect(explicit.after.phases[1].price).toBe(29900)
    expect(explicit.after.phases[1].show).toBe(true)
    expect(explicit.notice).toBe('')
  })
})

// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import type { DeskProps } from '../DeskWindows'
import { pathGuard } from '../api'
import {
  api,
  edition,
  type Board,
  type Edition,
  type Package,
  type Plan,
  type Row,
  type Work,
} from './api'
import Workspace from './Workspace'
import {
  medium,
  headers,
  needImages,
  packageMode,
  place,
  reorder,
  scope,
  trialOk,
  unitPrice,
} from './model'
import { payloadCount } from './Pack'
import { runnable } from './Planner'

vi.mock('../TemplateMedia', () => ({
  useBlobImage: (link?: string) => (link ? { url: 'blob:proof' } : undefined),
}))
const id = (n: number) => n.toString(16).padStart(32, '0')
const hash = (n: number) => id(n).repeat(2)
const time = '2026-12-27T12:12:12Z'
const plan: Plan = {
  id: id(1),
  revision: 1,
  scheme: {
    name: '冬季店',
    language: '简体中文',
    style: '珍珠柔光',
    slots: [
      { key: 'main', kind: 'hero', label: '主图', scene: '' },
      { key: 'scene', kind: 'scene', label: '场景图', scene: '' },
    ],
    sections: ['hero'],
    mode: 'sections',
    copy_required: true,
    sizes: {
      targets: [{ name: '方形图', width: 800, height: 800 }],
      fit: 'contain',
      format: 'jpg',
      quality: 92,
      limit_kb: 0,
      paper: '#ffffff',
      x: 0.5,
      y: 0.5,
      transparent: false,
    },
  },
}
const second = { ...plan, id: id(9), scheme: { ...plan.scheme, name: '春季店' } }
const ready = medium(hash(6))
const base: Edition = {
  title: '试用装',
  price: '¥169',
  selling: '旅行装',
  images: { main: ready },
  page: null,
  listing: null,
}
function row(n: number, filled = false): Row {
  return {
    unit: id(n + 10),
    stamp: hash(n + 10),
    sku: 'EX-0' + n,
    name: '同名商品',
    target: '',
    price: '¥169',
    saved: true,
    approved: 1,
    revision: 1,
    cover: ready,
    state: filled ? 'ready' : 'missing',
    updated: time,
    notices: [],
    previous: null,
    cells: headers(plan.scheme).map(({ key, label }) => ({
      key,
      label,
      picture: key === 'main' ? ready : null,
      issue: '',
      state: key === 'scene' && !filled ? 'missing' : 'ready',
    })),
  }
}
function board(): Board {
  return {
    plan,
    rows: [row(1), row(2, true)],
    total: 2,
    selected: [],
    offset: 0,
    focus: null,
    counts: { all: 2, ready: 1, missing: 1, review: 0 },
  }
}
function job(): Work {
  return {
    id: id(4),
    plan: plan.id,
    name: '两张场景',
    revision: 1,
    updated: time,
    method: 'local',
    mode: 'local',
    total: 2,
    running: 0,
    waiting: 0,
    passed: 0,
    failed: 0,
    cancelled: false,
    text: '主图不动',
    note: '',
    background: 'pearl',
    stale: false,
    lines: [1, 2].map((n) => ({
      id: id(20 + n),
      sku: row(n).sku,
      name: row(n).name,
      slot: 'scene',
      label: '场景图',
      kind: 'scene',
      scene: '珍珠台',
      unit: row(n).unit,
      status: 'planned',
      source: hash(12),
      reuse: null,
      job: null,
      candidate: null,
      error: '',
      cost: 0,
      trial: false,
    })),
  }
}
function pack(): Package {
  const changes = ['replace', 'move', 'same', 'remove', 'add'] as const
  return {
    id: id(5),
    plan: plan.id,
    name: '年末礼遇',
    updated: time,
    products: 1,
    status: 'ready',
    error: '',
    mode: null,
    warning_count: 1,
    total: 4,
    done: 4,
    changed: 4,
    included: 0,
    file: null,
    proof: hash(51),
    units: [row(1).unit],
    stale: false,
    items: changes.map((change, i) => ({
      unit: row(1).unit,
      sku: row(1).sku,
      key: 'key' + i,
      title: '稿件' + i,
      path: 'a' + i,
      sha256: hash(i),
      size: 6400,
      width: 800,
      height: 800,
      order: i,
      flags: i === 0 ? ['请复核'] : [],
      kind: 'photo',
      change,
      previous_path: '',
      previous_hash: '',
    })),
  }
}
const button = (name: string | RegExp) => screen.findByRole('button', { name }, { timeout: 2300 })
const click = async (name: string | RegExp) => fireEvent.click(await button(name))
const mark = async (name: string | RegExp) =>
  fireEvent.click(await screen.findByRole('checkbox', { name }))
const change = (label: string, value: string) =>
  fireEvent.change(screen.getByLabelText(label), { target: { value } })
const blocked = (el: HTMLElement) => (el as HTMLButtonElement).disabled
function enter(extra = '', win: DeskProps['win'] = { view: 'launch' }) {
  history.replaceState(null, '', '/?home=launch' + extra)
  const showWork = vi.fn()
  const props: DeskProps = {
    s: { showWork } as unknown as DeskProps['s'],
    win,
    close: vi.fn(),
    canvas: vi.fn(),
  }
  return { ...render(<Workspace {...props} />), showWork }
}
beforeEach(() => {
  HTMLDialogElement.prototype.showModal ??= function () {
    this.open = true
  }
  HTMLDialogElement.prototype.close ??= function () {
    this.open = false
  }
  vi.spyOn(api, 'plans').mockResolvedValue([plan, second])
  vi.spyOn(api, 'board').mockImplementation(async (pid) => ({
    ...board(),
    plan: pid === plan.id ? plan : second,
  }))
  vi.spyOn(api, 'history').mockResolvedValue([])
  vi.spyOn(api, 'runs').mockResolvedValue([])
  vi.spyOn(api, 'sync').mockResolvedValue(job())
  vi.spyOn(api, 'intentQuote').mockResolvedValue({
    available: true,
    model: 'test',
    estimate: 0.01,
    digest: hash(3),
    reason: '',
    local: { kinds: ['scene'], background: 'pearl' },
  })
  vi.spyOn(api, 'outline').mockResolvedValue({
    units: { [row(1).unit]: ['scene'] },
    background: 'pearl',
    origin: '店铺方案',
    protected: ['main'],
    suggested: ['scene'],
    limit: 1,
    per_unit: false,
  })
  vi.spyOn(api, 'parse').mockRejectedValue(new Error('不应调用'))
  vi.spyOn(api, 'order').mockResolvedValue(job())
  vi.spyOn(api, 'start').mockResolvedValue(job())
  vi.spyOn(api, 'pack').mockResolvedValue(pack())
  vi.spyOn(api, 'confirm').mockResolvedValue(pack())
})
afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  history.replaceState(null, '', '/')
  sessionStorage.removeItem('mira.launch.plan.1')
  sessionStorage.removeItem('mira.launch.plan.1.selected')
})

describe('上新数据边界', () => {
  it('按图位交换，不改旧版本，不把同一张照片复制两份', () => {
    const other = medium(hash(8))
    const a = place(base, 'scene', other)
    const b = place(a, 'main', other)
    expect(base.images).toEqual({ main: ready })
    expect(b.images).toEqual({ main: other, scene: ready })
    expect(place(b, 'scene').images).toEqual({ main: other })
    expect(place(base, 'scene', ready).images).toEqual({ scene: ready })
    expect(
      edition.safeParse({ ...base, images: { main: { ...ready, media: null } } }).success,
    ).toBe(false)
    const keys = ['main', 'side', 'detail']
    expect(reorder(keys, 1, 2)).toEqual(['main', 'detail', 'side'])
    expect(reorder(keys, 1, 4)).toBe(keys)
  })
  it('价格校验与核价表保持一致，零元、全角和非人民币不丢失', () => {
    expect(unitPrice('￥０．００')).toBe('¥0')
    expect(unitPrice('$ 12.10')).toBe('$12.1')
    expect(unitPrice('€99')).toBe('€99')
    for (const text of ['¥$19', '1000000000', '12.302', '-3', '1e3', '1/2'])
      expect(() => unitPrice(text)).toThrow()
  })
  it('不把缺文案和缺详情当成补图任务', () => {
    const r = row(1)
    r.cells.forEach((c) => {
      if (c.key.startsWith('@')) c.state = 'missing'
    })
    expect(needImages(r).map((v) => v.key)).toEqual(['scene'])
    expect(scope(plan, [r])).toEqual({ plan: plan.id, picks: [{ unit: r.unit, stamp: r.stamp }] })
  })
  it('主图预览和记录地址只放行已知参数', () => {
    const root = '/api/v1/studio-batch/launch/'
    const valid = [
      'runs?plan=' + id(2),
      'packages?plan=' + id(2),
      'packages/' + id(1) + '/sample?index=8',
      'schemes/' + id(2) + '/products/' + id(3) + '/version/' + id(4) + '?revision=10',
    ]
    for (const path of valid) {
      expect(pathGuard(root + path)).toEqual(root + path)
      expect(() => pathGuard(root + path + '&other=5')).toThrow()
    }
    for (const bad of [
      'runs?plan=../../',
      'packages/' + id(1) + '/sample?index=-1',
      'runs?plan=abc',
    ])
      expect(() => pathGuard(root + bad)).toThrow()
  })
  it('补发只带新增与替换，改名移除进入清单', () => {
    const v = pack()
    expect(payloadCount(v, 'full')).toBe(4)
    expect(payloadCount(v, 'delta')).toBe(2)
    expect(packageMode({ ...v, changed: 2 })).toBe('delta')
    expect(packageMode({ ...v, changed: 0 })).toBe('full')
  })
  it('重做不会再选已通过的试稿', () => {
    const v = job()
    expect(trialOk(v)).toBe(false)
    v.lines[0].trial = true
    v.lines[0].status = 'accepted'
    v.lines[1].status = 'failed'
    expect(trialOk(v)).toBe(true)
    expect(runnable(v)).toEqual([v.lines[1].id])
  })
})
describe('批量上新工作台', () => {
  it('勾选时按货号隔离同名商品，换店铺解除已选范围', async () => {
    enter()
    await mark('勾选 EX-01')
    expect(
      ((await screen.findByRole('checkbox', { name: '勾选 EX-02' })) as HTMLInputElement).checked,
    ).toBe(false)
    expect(blocked(await button('批量补图'))).toBe(false)
    expect(location.href).not.toContain('EX-01')
    expect(sessionStorage.getItem('mira.launch.plan.1.selected')).not.toContain('同名商品')
    await click('春季店')
    await waitFor(() => expect(location.search).toContain(second.id))
    expect(blocked(await button('批量补图'))).toBe(true)
  })
  it('从商品中心进入时核价子窗保留来源，直达进入时不伪造商品中心来源', async () => {
    const origin = enter('', { view: 'launch', fromCatalog: true, catalogId: id(7) })
    await click('商品核价')
    expect(origin.showWork).toHaveBeenCalledWith(
      expect.objectContaining({
        view: 'pricing',
        fromLaunch: true,
        fromCatalog: true,
        catalogId: id(7),
      }),
    )
    origin.unmount()
    cleanup()
    const direct = enter()
    await click('商品核价')
    const opened = direct.showWork.mock.calls[0][0] as Record<string, unknown>
    expect(opened).toMatchObject({ view: 'pricing', fromLaunch: true })
    expect(opened.fromCatalog).toBeUndefined()
    direct.unmount()
  })
  it('刷新时只传本机标识，筛选外的已选货号也能直接检查交付', async () => {
    const selected = row(1, true)
    history.replaceState(null, '', '/?home=launch')
    sessionStorage.setItem(
      'mira.launch.plan.1.selected',
      JSON.stringify({ plan: plan.id, ids: [selected.unit] }),
    )
    vi.mocked(api.board).mockResolvedValue({ ...board(), rows: [row(2)], selected: [selected] })
    enter('&launchPlan=' + plan.id)
    expect(await button('已选 1 件')).toBeTruthy()
    expect(vi.mocked(api.board).mock.calls[0][2]).toEqual([selected.unit])
    await click('检查交付')
    expect(await button('生成核对清单')).toBeTruthy()
    expect(api.confirm).not.toHaveBeenCalled()
  })
  it('从缺图筛选到任务清单，创建任务不调用模型，不会提交制作', async () => {
    enter()
    await click('筛出缺场景图的商品')
    await waitFor(() => expect(vi.mocked(api.board).mock.calls.at(-1)?.[1].gap).toBe('scene'))
    await mark('勾选 EX-01')
    change('补图指令', '主图不动，只补一张场景图')
    await click('预览补图任务')
    await screen.findByText(/本次范围 · 1 件商品/)
    expect(blocked(await button('主图 · 保留'))).toBe(true)
    const create = await button('创建任务清单')
    await waitFor(() => expect(blocked(create)).toBe(false))
    fireEvent.click(create)
    await button('核对试稿')
    expect(api.order).toHaveBeenCalledWith(
      expect.objectContaining({ ...scope(plan, [row(1)]), slots: ['scene'], method: 'local' }),
    )
    expect(api.parse).not.toHaveBeenCalled()
    expect(api.start).not.toHaveBeenCalled()
    expect(location.search).toContain('run=' + job().id)
  })
  it('先校验价格，防止错误输入留下半套商品资料', async () => {
    const save = vi.spyOn(api, 'saveCard').mockRejectedValue(new Error('不应保存'))
    enter()
    await button('打开 EX-01')
    await click('新建商品档案')
    fireEvent.change(await screen.findByPlaceholderText('如 LN-01'), { target: { value: 'SK-01' } })
    fireEvent.change(screen.getByPlaceholderText('货号相同的资料会归入同一档案'), {
      target: { value: '轻盈霜' },
    })
    fireEvent.change(screen.getByPlaceholderText('选填，如 169'), { target: { value: '1e2' } })
    await click('保存档案')
    expect(await screen.findByText(/请填写非负售价/)).toBeTruthy()
    expect(save).not.toHaveBeenCalled()
    await click('关闭面板')
    await click('继续编辑')
    expect(screen.getByDisplayValue('1e2')).toBeTruthy()
  })

  it('真实制作要在报价后单独允许，只能试一张', async () => {
    const v = job()
    v.mode = 'api'
    v.method = 'ai'
    vi.mocked(api.sync).mockResolvedValue(v)
    const estimate = vi.spyOn(api, 'offer').mockResolvedValue({
      digest: hash(8),
      mode: 'api',
      model: 'test',
      estimate: 1.2,
      count: 1,
      trial: true,
      prompts: ['固定棚拍'],
    })
    enter('&run=' + v.id)
    await click('核对试稿')
    const confirm = await button(/确认试做/)
    expect(blocked(confirm)).toBe(true)
    expect(estimate).toHaveBeenCalledWith(
      v.id,
      expect.objectContaining({ trial: true, ids: [v.lines[0].id] }),
    )
    expect(api.start).not.toHaveBeenCalled()
    await mark(/确认本轮内容/)
    expect(blocked(confirm)).toBe(false)
    await click('修改清单')
    await click('核对试稿')
    expect(blocked(await button(/确认试做/))).toBe(true)
    expect(api.start).not.toHaveBeenCalled()
  })
  it('核对候选图前可以并排查看原图或放大单看', async () => {
    const v = job()
    v.waiting = 1
    v.lines[0] = { ...v.lines[0], status: 'review', candidate: hash(90), trial: true }
    vi.mocked(api.sync).mockResolvedValue(v)
    enter('&run=' + v.id)
    const panel = within(await screen.findByRole('dialog', { name: '核对候选图' }))
    expect(panel.getByRole('img', { name: 'EX-01 参考图' })).toBeTruthy()
    await click('单看候选图')
    expect(panel.queryByRole('img', { name: 'EX-01 参考图' })).toBeNull()
    expect(panel.getByRole('img', { name: 'EX-01 候选图' })).toBeTruthy()
    await click('对照参考图')
    expect(panel.getByRole('img', { name: 'EX-01 参考图' })).toBeTruthy()
  })
  it('重新打开交付预览后仍须勾选确认，按变化导出', async () => {
    const v = pack()
    v.changed = 3
    vi.mocked(api.pack).mockResolvedValue(v)
    enter('&pack=' + v.id)
    const send = await button('仅补发 2 项')
    expect(blocked(send)).toBe(true)
    await mark('已核对交付提醒')
    expect(blocked(send)).toBe(false)
    fireEvent.click(send)
    await waitFor(() => expect(api.confirm).toHaveBeenCalledWith(v, 'delta', true))
  })
  it('过期清单禁止交付，回到检查表不修改文件', async () => {
    const v = pack()
    v.stale = true
    vi.mocked(api.pack).mockResolvedValue(v)
    enter('&pack=' + v.id)
    await screen.findByText(/对比版本已变化/)
    expect(screen.queryByRole('button', { name: '生成完整包' })).toBeNull()
    await click('关闭面板')
    expect(api.confirm).not.toHaveBeenCalled()
    expect(location.search).not.toContain('pack=')
  })
})

describe('批量上新表单离开保护', () => {
  it('补图任务清单有未提交指令时关闭先确认，继续编辑保留内容，放弃才收起', async () => {
    enter()
    await mark('勾选 EX-01')
    await click('预览补图任务')
    await screen.findByText(/本次范围 · 1 件商品/)
    change('编辑补图指令', '主图不动，只补一张场景图')
    await click('关闭面板')
    expect(await screen.findByText('还有改动没保存')).toBeTruthy()
    expect(screen.getByRole('dialog', { name: '尚未保存' })).toBeTruthy()
    await click('继续编辑')
    expect(screen.getByDisplayValue('主图不动，只补一张场景图')).toBeTruthy()
    expect(screen.getByRole('dialog', { name: '预览补图任务' })).toBeTruthy()
    await click('关闭面板')
    await screen.findByText('还有改动没保存')
    await click('放弃改动')
    await waitFor(() => expect(screen.queryByRole('dialog', { name: '预览补图任务' })).toBeNull())
    expect(screen.queryByText('还有改动没保存')).toBeNull()
  })
})


describe('批量上新补图任务离开保护', () => {
  it('统一拍摄要求未提交时关闭先确认，继续编辑保留内容，放弃才收起', async () => {
    const v = job()
    v.method = 'ai'
    v.mode = 'api'
    vi.mocked(api.sync).mockResolvedValue(v)
    enter('&run=' + v.id)
    const note = (await screen.findByLabelText('统一拍摄要求')) as HTMLTextAreaElement
    fireEvent.change(note, { target: { value: '暖白背景，保留标签和瓶身' } })
    await click('关闭面板')
    expect(await screen.findByText('还有改动没保存')).toBeTruthy()
    await click('继续编辑')
    expect((screen.getByLabelText('统一拍摄要求') as HTMLTextAreaElement).value).toBe(
      '暖白背景，保留标签和瓶身',
    )
    await click('关闭面板')
    await screen.findByText('还有改动没保存')
    await click('放弃改动')
    await waitFor(() => expect(screen.queryByLabelText('统一拍摄要求')).toBeNull())
    expect(screen.queryByText('还有改动没保存')).toBeNull()
  })
})

describe('补图任务统一拍摄要求草稿保护', () => {
  it('通过/不采用另一张触发 update 时保留未提交的拍摄要求草稿，关闭前仍提示', async () => {
    const v = job()
    v.method = 'ai'
    v.mode = 'api'
    v.lines[0] = { ...v.lines[0], status: 'review', candidate: hash(90), trial: true }
    vi.mocked(api.sync).mockResolvedValue(v)
    vi.spyOn(api, 'decide').mockResolvedValue({
      ...v,
      lines: v.lines.map((l, i) =>
        i === 0 ? { ...l, status: 'rejected', candidate: null } : l,
      ),
      revision: 2,
    })
    enter('&run=' + v.id)
    const note = (await screen.findByLabelText('统一拍摄要求')) as HTMLTextAreaElement
    fireEvent.change(note, { target: { value: '未提交的暖白背景要求' } })
    await click('不采用')
    await waitFor(() => expect(api.decide).toHaveBeenCalledTimes(1))
    await waitFor(() =>
      expect((screen.getByLabelText('统一拍摄要求') as HTMLTextAreaElement).value).toBe(
        '未提交的暖白背景要求',
      ),
    )
    await click('关闭面板')
    expect(await screen.findByText('还有改动没保存')).toBeTruthy()
    await click('继续编辑')
    expect((screen.getByLabelText('统一拍摄要求') as HTMLTextAreaElement).value).toBe(
      '未提交的暖白背景要求',
    )
  })

  it('只有成功提交本次含该统一拍摄要求后才标为已保存，不因响应旧值清空草稿', async () => {
    const v = job()
    v.method = 'ai'
    v.mode = 'api'
    v.note = '主图不动'
    vi.mocked(api.sync).mockResolvedValue(v)
    const offerSpy = vi.spyOn(api, 'offer').mockResolvedValue({
      digest: hash(8),
      mode: 'api',
      model: 'test',
      estimate: 1.2,
      count: 1,
      trial: true,
      prompts: ['固定棚拍'],
    })
    vi.mocked(api.start).mockResolvedValue({ ...v, note: '', running: 0 })
    enter('&run=' + v.id)
    const note = (await screen.findByLabelText('统一拍摄要求')) as HTMLTextAreaElement
    fireEvent.change(note, { target: { value: '本次要提交的新拍摄要求' } })
    await click('核对试稿')
    await waitFor(() => expect(offerSpy).toHaveBeenCalled())
    await mark(/确认本轮内容/)
    const confirm = await button(/确认试做/)
    await waitFor(() => expect(blocked(confirm)).toBe(false))
    fireEvent.click(confirm)
    await waitFor(() => expect(api.start).toHaveBeenCalledTimes(1))
    expect(api.start).toHaveBeenCalledWith(
      v.id,
      expect.objectContaining({ note: '本次要提交的新拍摄要求' }),
      expect.anything(),
      expect.any(String),
      true,
    )
    // 响应里的旧 note 不能清空草稿；成功提交本次 note 后关闭不再提示未保存。
    expect((screen.getByLabelText('统一拍摄要求') as HTMLTextAreaElement).value).toBe(
      '本次要提交的新拍摄要求',
    )
    await click('关闭面板')
    await waitFor(() => expect(screen.queryByLabelText('统一拍摄要求')).toBeNull())
    expect(screen.queryByText('还有改动没保存')).toBeNull()
  })
})

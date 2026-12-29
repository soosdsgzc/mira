// @vitest-environment jsdom
import { useState } from 'react'
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { render, screen, fireEvent, cleanup, within, waitFor } from '@testing-library/react'
import { useAction } from '../DeskUI'
import { pathGuard, StudioError } from '../api'
import { api, type Plan, type Row, type Product } from '../launch/api'
import { type Ui, medium } from '../launch/model'
import {
  series,
  type Style,
  type Frame,
  type Line,
  type Project,
  type Take,
  type Note,
  type Table,
  type Outline,
  type Proof,
} from './api'
import * as desk from '../desk'
import {
  allowed,
  mapTable,
  remap,
  patchInput,
  readFiles,
  photoGroups,
  mergePhotos,
} from './importModel'
import {
  columns,
  canLink,
  matching,
  makeDesign,
  visible,
  tone,
  rowColumns,
  mergeRows,
  prioritized,
} from './model'
import { defaultStyle, emptyCut, type Space, block } from './shared'
import { Board, moveBox, measure, centerBox } from './Surface'
import { Command } from './Command'
import { Preview } from './Scope'
import { Review } from './Review'
import { Studio } from './Studio'
import { Intake } from './Intake'

vi.mock('../TemplateMedia', () => ({
  useBlobImage: (key?: string) => (key ? { url: 'blob:local' } : undefined),
}))
const id = (n: number) => n.toString(16).padStart(32, '0')
const hash = (n: number) => id(n).repeat(2)
const now = '2026-12-27T12:23:34Z'
const plan: Plan = {
  id: id(89),
  revision: 1,
  scheme: {
    name: '系列测试',
    language: '简体中文',
    style: '',
    mode: 'sections',
    slots: [
      { key: 'main', kind: 'hero', label: '主图', scene: '' },
      { key: 'scene', kind: 'scene', label: '场景图', scene: '' },
    ],
    sections: ['hero', 'specs'],
    copy_required: true,
    sizes: {
      targets: [{ name: '方形', width: 800, height: 800 }],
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
function row(n: number): Row {
  return {
    unit: id(n),
    stamp: hash(n),
    sku: String(n).padStart(3, '0'),
    name: '同名',
    target: '',
    price: '¥58',
    saved: true,
    approved: 0,
    revision: 1,
    cover: null,
    source_photo: hash(n),
    cells: [],
    state: 'ready',
    notices: [],
    previous: null,
    updated: now,
  }
}
const one = row(1),
  two = row(2)
const base = {
  title: '系列 · 微光',
  selling: '柑橘',
  price: '¥58',
  images: { main: medium(hash(1)) },
  page: null,
  listing: null,
}
function product(n: number): Product {
  return {
    plan,
    row: row(n),
    profile: {
      id: id(n),
      revision: 1,
      card: {
        sku: row(n).sku,
        name: '同名',
        selling: '果茶',
        facts: '50ml',
        photos: [{ key: hash(n), name: n + '.png' }],
      },
    },
    edition: base,
    choices: [],
    pages: [],
    copies: [],
    versions: [],
    baseline: [],
    pending: [],
  }
}
const scene: Frame = {
  key: 'scene',
  label: '场景图',
  format: '800x800',
  width: 800,
  height: 800,
  digest: hash(100),
  flags: [],
  thumb: hash(111),
  words: '',
  editable: true,
}
const detail: Frame = { ...scene, key: '@hero', label: '商品首屏', format: id(42), height: 1200 }
const note: Note = {
  id: id(3),
  unit: one.unit,
  version: 1,
  format: scene.format,
  key: scene.key,
  box: centerBox,
  text: '阴影轻一点',
  created: now,
  resolved: false,
}
function line(r = one): Line {
  return {
    unit: r.unit,
    stamp: r.stamp,
    sku: r.sku,
    name: r.name,
    changes: [{ key: 'scene', label: '场景图', status: 'make', source: hash(3), note: '' }],
    fields: { title: r.name },
    status: 'ready',
    version: 1,
    error: '',
    frames: [scene, detail],
    notes: [],
    reason: '首次制作',
    affected: [],
    stale: false,
  }
}
function project(lines = [line()]): Project {
  return {
    id: id(10),
    revision: 2,
    plan: plan.id,
    updated: now,
    name: '暖砂系列',
    status: 'open',
    total: lines.length,
    made: lines.filter((l) => l.version).length,
    approved: 0,
    notes: 0,
    error: '',
    style: defaultStyle,
    config: plan,
    lines,
    ticket: null,
  }
}
function take(version = 1): Take {
  return {
    version,
    edition: base,
    assets: {},
    frames: [scene, detail],
    changed: ['scene'],
    reason: '修改',
    created: now,
    affected: [],
  }
}
const offer = {
  available: false,
  estimate: 0,
  model: '',
  digest: hash(12),
  reason: '仅限本地',
  local: { sample: 2, photos: ['scene'], sections: ['hero'], listing: false },
}
const secondStyle: Style = { ...defaultStyle, set: 'stage' }
const probe = async (req: Proof) => ({
  source: { key: req.unit.repeat(2), name: '产品原图' },
  subject: centerBox,
  colors: ['#ffffff', '#eeeeee'],
  variants: (req.style
    ? [req.style]
    : [defaultStyle, secondStyle, { ...defaultStyle, set: 'arch' } as Style]
  ).map((style) => ({
    style,
    method: 'alpha' as const,
    picture: { width: 800, height: 800, issues: [], jpeg: 'AAAA', layers: {} },
    warnings: [],
  })),
})
const data: Table = {
  columns: ['编号', '商品', '售价'],
  mapping: { sku: 0, name: 1, price: 2 },
  rows: [
    ['001', '微光', '50'],
    ['1', '微光', '100'],
  ],
}
const apply = vi.fn(),
  opened = vi.fn(),
  nav = vi.fn(),
  dirty = vi.fn()
function TestUI({
  panel,
  p = project(),
}: {
  panel: 'preview' | 'studio' | 'review' | 'command' | 'intake'
  p?: Project
}) {
  const a = useAction()
  const [rows, select] = useState([one, two])
  const ui = {
    ...a,
    plan,
    go: nav,
    guard: (run: () => void) => run(),
    back: vi.fn(),
    setDirty: dirty,
    refresh: vi.fn(),
    jump: vi.fn(),
    open: vi.fn(),
  } satisfies Ui
  const space: Space = {
    ui,
    rows,
    select,
    open: opened,
    beginImport: vi.fn(),
    back: vi.fn(),
    sync: vi.fn(),
    leave: (run) => run(),
    cache: dirty,
  }
  if (panel === 'command') return <Command ui={ui} apply={apply} />
  if (panel === 'preview')
    return (
      <Preview
        space={space}
        items={rows}
        name="新一批"
        targets={['scene']}
        cuts={{}}
        style={defaultStyle}
        close={vi.fn()}
        edit={vi.fn()}
      />
    )
  if (panel === 'intake') return <Intake space={space} done={vi.fn()} />
  if (panel === 'studio') return <Studio space={space} turn={1} />
  return <Review space={space} uid={p.id} history={vi.fn()} />
}
const click = (name: string | RegExp) => fireEvent.click(screen.getByRole('button', { name }))
const findButton = (name: string | RegExp) => screen.findByRole('button', { name })
const write = (name: string, value: string) =>
  fireEvent.change(screen.getByLabelText(name), { target: { value } })
beforeEach(() => {
  HTMLDialogElement.prototype.showModal ??= function () {
    this.open = true
  }
  HTMLDialogElement.prototype.close ??= function () {
    this.open = false
  }
  vi.spyOn(series, 'quote').mockResolvedValue(offer)
  vi.spyOn(series, 'parse').mockRejectedValue(Error('未确认禁止发送'))
  vi.spyOn(series, 'proof').mockImplementation(probe)
  vi.spyOn(api, 'read').mockImplementation(async (_plan, unit) => product(unit === one.unit ? 1 : 2))
  vi.spyOn(series, 'get').mockResolvedValue(project())
  vi.spyOn(series, 'take').mockImplementation(async (_uid, _unit, v) => take(v))
})
afterEach(() => {
  cleanup()
  sessionStorage.removeItem('mira.series.focus.' + id(10))
  sessionStorage.removeItem('mira.series.layout.1.' + id(10))
  localStorage.removeItem('mira.series.intent.1.' + plan.id)
  vi.restoreAllMocks()
  vi.clearAllMocks()
})
describe('商品建档', () => {
  it('按列映射并保留文本货号与零价', () => {
    expect(mapTable(data, plan.id, []).rows.map((r) => r.sku)).toEqual(['001', '1'])
    expect(mapTable({ ...data, rows: [['001', '同名', '0']] }, plan.id, []).rows[0].price).toBe('0')
    expect(remap(data, 'price', '').mapping).toEqual({ sku: 0, name: 1 })
    expect(() => mapTable({ ...data, mapping: { sku: 1, name: 1 } }, plan.id, [])).toThrow('同一列')
    expect(() => mapTable({ ...data, mapping: { name: 1 } }, plan.id, [])).toThrow('货号')
  })
  it('缩略图按未分配、货号边界和文件夹排序，不改变原始索引', () => {
    const row = mapTable(data, plan.id, []).rows[0]
    const files = ['001_细节', '0010_侧面', '001_侧面', '100_正面', '正面', '1_包装', '001_正面'].map(
      (n, i) => ({ name: n + '.png', key: hash(i + 1), folder: i === 4 ? '001' : '照片' }),
    )
    const groups = photoGroups(files, [1, 2, 3, 4, 5], row, { detail: 0 })
    expect(groups.map((g) => g.items.map((p) => p.i).sort())).toEqual([[2, 4], [1, 3, 5], [0], [6]])
    expect(files[0].name).toBe('001_细节.png')
  })
  it('只修改当前选择的导入行', () => {
    const b = mapTable(data, plan.id, [])
    const changed = patchInput(b, 1, { ...b.rows[1], name: '晨光' })
    expect(changed.rows[0]).toEqual(b.rows[0])
    expect(b.rows[1].name).toBe('微光')
    expect(changed.rows[1].name).toBe('晨光')
  })
  it('限制单次表格与文件数量，无效输入不上传', async () => {
    const file = new File(['1'], 'x.xlsx')
    await expect(readFiles([{ file }, { file }], vi.fn())).rejects.toThrow('一张')
    await expect(readFiles([{ file: new File(['abc'], 'notes.txt') }], vi.fn())).rejects.toThrow('CSV')
    await expect(
      readFiles(
        Array.from({ length: 181 }, () => ({ file: new File(['a'], 'x.png') })),
        vi.fn(),
      ),
    ).rejects.toThrow('180')
  })
})

describe('选择试样与制作范围', () => {
  it('只选本方案的图位，不引入未定义的详情模块', () => {
    expect(matching(plan, offer.local)).toEqual(['scene', '@hero'])
    expect(
      matching(plan, { ...offer.local, photos: ['other'], sections: ['imaginary'], listing: true }),
    ).toEqual(['@copy'])
    expect(
      matching(
        { ...plan, scheme: { ...plan.scheme, copy_required: false } },
        { ...offer.local, listing: true },
      ),
    ).toEqual(['scene', '@hero'])
    expect(tone('不要暖白，用冰川', defaultStyle)).toMatchObject({ set: 'ice' })
    expect(tone('保留原背景，仅补场景图', secondStyle)).toBe(secondStyle)
  })
  it('仅带入选中货号的修边，不改原清单', () => {
    const picks = [one, two]
    const cuts = { [one.unit]: { ...emptyCut(), source: hash(18) }, [two.unit]: emptyCut() }
    const design = makeDesign(plan, [two], '  初雪  ', secondStyle, ['scene'], cuts)
    expect(Object.keys(design.cuts)).toEqual([two.unit])
    expect(design.name).toEqual('初雪')
    expect(design.picks.map((x) => x.unit)).toEqual([two.unit])
    expect(prioritized(picks, two.unit)).toEqual([two, one])
    expect(mergeRows(picks, [{ ...one, stamp: hash(40) }]).map((a) => a.stamp)).toEqual([
      hash(40),
      two.stamp,
    ])
    expect(picks).toEqual([one, two])
  })
  it('本机预览要手动应用，不会发出模型请求', async () => {
    render(<TestUI panel="command" />)
    click('填入示例')
    click('预览指令')
    expect(await screen.findByText(/本机解析 · 第 2 版/)).toBeDefined()
    expect(screen.queryByText(/确认发送一次/)).toBeNull()
    expect(apply).not.toHaveBeenCalled()
    click('应用到试样')
    expect(apply).toHaveBeenCalledWith(offer.local, expect.stringContaining('保留主图'))
    expect(series.parse).not.toHaveBeenCalled()
  })
  it('付费预览和输入不一致时立即失效', async () => {
    vi.mocked(series.quote).mockResolvedValue({
      ...offer,
      available: true,
      model: '测试占位',
      estimate: 0.01,
    })
    render(<TestUI panel="command" />)
    write('系列制作指令', '只做场景图')
    click('预览指令')
    const d = await screen.findByText(/用 DeepSeek 辅助解析/)
    fireEvent.click(d)
    expect(await findButton(/确认发送一次/)).toBeDefined()
    click('返回修改')
    write('系列制作指令', '改用第一版')
    click('预览指令')
    expect(screen.queryByText(/确认发送一次/)).toBeNull()
    expect(series.parse).not.toHaveBeenCalled()
  })
  it('提交失联后重新打开只查询同一笔，应用后清除编号', async () => {
    vi.mocked(series.quote).mockResolvedValue({
      ...offer,
      available: true,
      model: '测试占位',
      estimate: 0.01,
    })
    const fetch = vi.spyOn(series, 'advice').mockImplementation(async (uid) => ({
      id: uid,
      status: 'succeeded',
      text: '保留主图',
      model: '测试占位',
      suggestion: offer.local,
      digest: offer.digest,
      error: '',
      cost: 0.01,
    }))
    const r = render(<TestUI panel="command" />)
    write('系列制作指令', '保留主图')
    click('预览指令')
    fireEvent.click(await screen.findByText(/用 DeepSeek 辅助解析/))
    fireEvent.click(await findButton(/确认发送一次/))
    await screen.findByText(/未收到提交结果/)
    const ticket = vi.mocked(series.parse).mock.calls[0][2]
    expect(localStorage.getItem('mira.series.intent.1.' + plan.id)).toEqual(ticket)
    r.unmount()
    render(<TestUI panel="command" />)
    click('查看指令结果')
    await screen.findByText(/DeepSeek 建议/)
    expect(fetch).toHaveBeenCalledWith(ticket)
    expect(series.parse).toHaveBeenCalledTimes(1)
    click('应用到试样')
    expect(localStorage.getItem('mira.series.intent.1.' + plan.id)).toBeNull()
  })
  it('清单排除货号后重新核对，再确认只试做第一件', async () => {
    const p = project([{ ...line(two), version: 0, status: 'waiting' }])
    const outline = vi.spyOn(series, 'outline').mockImplementation(
      async (d) =>
        ({
          lines: d.picks.map((k) => line(k.unit === one.unit ? one : two)),
          proof: hash(d.picks.length),
          estimate: 0,
        }) satisfies Outline,
    )
    const create = vi.spyOn(series, 'create').mockResolvedValue(p)
    const start = vi.spyOn(series, 'start').mockResolvedValue(p)
    render(<TestUI panel="preview" />)
    fireEvent.click((await screen.findAllByRole('button', { name: '排除' }))[0])
    const submit = screen.getByRole('button', { name: /确认并试做/ }) as HTMLButtonElement
    expect(submit.disabled).toBe(true)
    await waitFor(() => expect(submit.disabled).toBe(false))
    expect(outline).toHaveBeenCalledTimes(2)
    expect(create).not.toHaveBeenCalled()
    fireEvent.click(submit)
    await waitFor(() => expect(opened).toHaveBeenCalledWith(p.id))
    expect(create).toHaveBeenCalledWith(
      expect.objectContaining({ picks: [{ unit: two.unit, stamp: two.stamp }] }),
      hash(1),
      expect.stringMatching(/^[0-9a-f]{32}$/),
    )
    expect(start).toHaveBeenCalledWith(p, [two.unit])
  })
  it('没有可试做的商品会阻止创建', async () => {
    const l = line()
    vi.spyOn(series, 'outline').mockResolvedValue({
      lines: [{ ...l, changes: [{ ...l.changes[0], status: 'missing', note: '缺少照片' }] }],
      proof: hash(1),
      estimate: 0,
    })
    render(<TestUI panel="preview" />)
    expect(await screen.findByText(/缺资料 · 缺少照片/)).toBeDefined()
    expect((screen.getByRole('button', { name: /确认并试做/ }) as HTMLButtonElement).disabled).toBe(true)
  })
  it('工作台手动选择第二版可以直接预览', async () => {
    vi.spyOn(api, 'board').mockResolvedValue({ plan, rows: [one, two], total: 2, counts: {} } as Awaited<
      ReturnType<typeof api.board>
    >)
    const outline = vi
      .spyOn(series, 'outline')
      .mockResolvedValue({ lines: [line(), line(two)], proof: hash(7), estimate: 0 })
    render(<TestUI panel="studio" />)
    fireEvent.click(await findButton('选择第 2 版'))
    click(/预览清单/)
    await screen.findByText('先试这款')
    expect(outline.mock.calls[0][0].style).toEqual(secondStyle)
  })
})

describe('成片与批注', () => {
  it('各尺寸分列，每款各自的详情 UUID 不会产生错位', () => {
    const large = { ...scene, format: '1080', width: 1080, height: 1080 }
    const another = { ...line(two), frames: [large, { ...detail, format: id(99) }] }
    const p = project([line(), another])
    expect(columns(p, '').length).toEqual(3)
    expect(columns(p, 'scene').length).toEqual(2)
    expect(rowColumns(another).get('@hero|0')?.format).toEqual(id(99))
    expect(rowColumns(another).get('scene|800x800')).toBeUndefined()
  })
  it('版次、货号、图位、尺寸以及处理状态必须都一致才能带入意见', () => {
    expect(canLink(note, line(), scene)).toBe(true)
    expect(canLink({ ...note, version: 2 }, line(), scene)).toBe(false)
    expect(canLink(note, line(two), scene)).toBe(false)
    expect(canLink(note, line(), detail)).toBe(false)
    expect(canLink(note, line(), { ...scene, format: '竖图' })).toBe(false)
    expect(canLink({ ...note, resolved: true }, line(), scene)).toBe(false)
  })
  it('所选图位与问题过滤生效，核对提示与硬性阻断分开', () => {
    const l = { ...line(), notes: [note] }
    const p = project([l, line(two)])
    expect(visible(p, '', 'comments', 'scene')).toEqual([l])
    expect(visible(p, '', 'comments', '@hero')).toEqual([])
    expect(visible(p, '002', 'all', '')).toEqual([line(two)])
    expect(block(l)).toBe(true)
    expect(block({ ...l, notes: [{ ...note, resolved: true }] })).toBe(false)
    expect(block({ ...line(), stale: true })).toBe(true)
    const warning = { level: 'manual' as const, message: '核对边缘', box: null }
    expect(block({ ...line(), frames: [{ ...scene, flags: [warning] }] })).toBe(false)
    expect(block({ ...line(), frames: [{ ...scene, flags: [{ ...warning, level: 'error' }] }] })).toBe(
      true,
    )
  })
  it('反向框选、贴边和键盘缩放都在图片范围内', () => {
    const box = measure({ x: 0.9, y: 1 }, { x: 0.3, y: 0.7 })
    expect(box.x).toBe(0.3)
    expect(box.h).toBeCloseTo(0.3)
    expect(measure({ x: 1, y: 1 }, { x: 1, y: 1 })).toEqual({ x: 0.975, y: 0.975, w: 0.025, h: 0.025 })
    expect(moveBox(box, 'ArrowDown', false, 0.5).y).toBeCloseTo(0.7)
    expect(moveBox(box, 'ArrowLeft', true, 0.9).w).toBe(0.025)
    const mark = vi.fn()
    render(<Board url="blob:1" alt="新图" box={box} mark={mark} />)
    fireEvent.keyDown(screen.getByRole('group'), { key: 'ArrowRight' })
    expect(mark).toHaveBeenCalledWith(moveBox(box, 'ArrowRight'))
  })
  it('项目列表和原始文件地址仅放行规范的本机路径', () => {
    const l = '/api/v1/studio-batch/series/projects?plan=' + plan.id
    expect(pathGuard(l)).toEqual(l)
    expect(() => pathGuard(l + '&other=1')).toThrow()
    expect(() => series.image('/tmp', one.unit, 1, scene)).toThrow()
    expect(() => series.image(id(9), one.unit, 0, scene)).toThrow()
    expect(() => series.image(id(9), one.unit, 1, { ...scene, digest: '..' })).toThrow()
    expect(pathGuard(series.image(id(9), one.unit, 1, scene))).toContain(
      '/takes/' + one.unit + '/1/images/' + scene.digest,
    )
  })
  it('旧意见不会带入新版，未处理前禁止通过', async () => {
    const l = { ...line(), notes: [note], version: 2 }
    vi.mocked(series.get).mockResolvedValue({ ...project([l]), notes: 1 })
    render(<TestUI panel="review" />)
    fireEvent.click(await findButton(/审稿 001 场景图/))
    expect(screen.queryByText('通过这款')).toBeNull()
    click('对照原批注')
    expect(await screen.findByText(/不会附带旧批注/)).toBeDefined()
    expect(await screen.findByRole('img', { name: '调整前' })).toBeDefined()
    expect(series.take).toHaveBeenCalledWith(project().id, one.unit, 1)
  })
  it('只复审当前显示的可用商品，先确认再写入', async () => {
    const p = project([line(), line(two)])
    vi.mocked(series.get).mockResolvedValue(p)
    const approve = vi.spyOn(series, 'approve').mockResolvedValue(p)
    render(<TestUI panel="review" />)
    await findButton(/审稿 002 场景图/)
    click('按图位')
    write('搜索成片', '002')
    click(/复审通过 · 1 款/)
    expect(approve).not.toHaveBeenCalled()
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: '通过复审 1 款' }))
    await waitFor(() => expect(approve).toHaveBeenCalledWith(p, [two.unit]))
  })
})
it('表格导入先预览，冲突不可选，确认前没有档案写入', async () => {
  const item = {
    index: 0,
    sku: '001',
    unit: null,
    stamp: '',
    result: 'new' as const,
    reasons: [],
    retain: [],
    matched: {},
    card: null,
    price: '50',
  }
  const conflict = { ...item, index: 1, sku: '1', result: 'conflict' as const, reasons: ['正面冲突'] }
  expect(allowed(conflict)).toBe(false)
  expect(allowed({ ...item, result: 'same' })).toBe(false)
  expect(allowed({ ...item, result: 'fill' })).toBe(true)
  vi.spyOn(series, 'sheet').mockResolvedValue(data)
  const match = vi
    .spyOn(series, 'match')
    .mockResolvedValue({ token: hash(1), rows: [item, conflict], unused: [] })
  const put = vi.spyOn(series, 'apply').mockResolvedValue({ added: 1, filled: 0, units: [one.unit] })
  render(<TestUI panel="intake" />)
  fireEvent.change(screen.getByLabelText('选择商品表'), {
    target: { files: [new File(['x'], 'example.csv')] },
  })
  await screen.findByText('example.csv')
  click(/预览匹配/)
  fireEvent.click(await findButton(/导入选中 1 款/))
  expect(put).not.toHaveBeenCalled()
  expect(match).toHaveBeenCalledTimes(1)
  click('确认导入')
  await waitFor(() =>
    expect(put).toHaveBeenCalledWith(expect.anything(), hash(1), [0], expect.any(String)),
  )
})

it('未分配的缩略图可以修复两个角度，不会改别的行或直接导入', async () => {
  const item = {
    index: 0,
    sku: '001',
    unit: null,
    stamp: '',
    result: 'conflict' as const,
    reasons: ['正面冲突'],
    retain: [],
    matched: {},
    card: null,
    price: '50',
  }
  const other = {
    ...item,
    index: 1,
    sku: '1',
    matched: { front: 1 },
    reasons: [],
    result: 'new' as const,
  }
  vi.spyOn(series, 'sheet').mockResolvedValue(data)
  const match = vi
    .spyOn(series, 'match')
    .mockResolvedValue({ token: hash(1), rows: [item, other], unused: [0, 2] })
  const apply = vi.spyOn(series, 'apply')
  let n = 0
  vi.spyOn(desk, 'sourceOf').mockImplementation(async (file) => ({ key: hash(++n), name: file.name }))
  render(<TestUI panel="intake" />)
  fireEvent.change(screen.getByLabelText('选择商品表'), {
    target: { files: [new File(['x'], 'example.csv')] },
  })
  await screen.findByText('example.csv')
  fireEvent.change(screen.getByLabelText('选择多张照片'), {
    target: { files: ['001_主图.png', '1.png', '001_正面.png'].map((n) => new File(['x'], n)) },
  })
  await screen.findByText('3 张商品照')
  click(/预览匹配/)
  fireEvent.click(await findButton('核对 001 的照片'))
  click('将 001_正面.png 用作正面')
  click('快速分配至侧面')
  expect(
    (screen.getByRole('button', { name: '将 001_正面.png 用作侧面' }) as HTMLButtonElement).disabled,
  ).toBe(true)
  click('将 001_主图.png 用作侧面')
  click('更新匹配')
  await waitFor(() => expect(match).toHaveBeenCalledTimes(2))
  expect(match.mock.calls.at(-1)?.[0].rows.map((r) => r.choices)).toEqual([{ front: 2, side: 0 }, {}])
  expect(apply).not.toHaveBeenCalled()
})

it('对照分界线可以在画面上用键盘移动', () => {
  const update = vi.fn()
  render(<Board url="blob:2" previous="blob:1" alt="调整后" slide={96} compare={update} />)
  const bar = screen.getByRole('slider', { name: /在画面上拖动/ })
  fireEvent.keyDown(bar, { key: 'ArrowRight', shiftKey: true })
  expect(update).toHaveBeenLastCalledWith(100)
  fireEvent.keyDown(bar, { key: 'ArrowLeft' })
  expect(update).toHaveBeenLastCalledWith(95)
  fireEvent.keyDown(bar, { key: 'Home' })
  expect(update).toHaveBeenLastCalledWith(0)
})

it('重开回到原批次、图位筛选、排列和阅读位置', async () => {
  vi.mocked(series.get).mockResolvedValue(project([line(), line(two)]))
  const r = render(<TestUI panel="review" />)
  await findButton(/审稿 002 场景图/)
  click('按图位')
  write('筛选图位', 'scene')
  const pane = document.querySelector('.sr-reviewbody')!
  fireEvent.scroll(pane, { target: { scrollLeft: 129, scrollTop: 35 } })
  click(/审稿 002 场景图/)
  await screen.findByText('圈选问题')
  r.unmount()
  render(<TestUI panel="review" />)
  await screen.findByText('圈选问题')
  expect((screen.getByLabelText('筛选图位') as HTMLSelectElement).value).toBe('scene')
  expect(document.querySelector('.sr-reviewbody')?.scrollLeft).toBe(129)
  expect(document.querySelector('.sr-reviewbody')?.scrollTop).toBe(35)
  expect(screen.getByRole('dialog').ariaLabel).toContain('002')
  expect(screen.getByText('2 / 2')).toBeDefined()
})

it('选择有改动时只显示变更尺寸，并且无需重复确认其他照片的提醒', async () => {
  const w = { level: 'manual' as const, message: '确认', box: null }
  const edited = {
    ...line(),
    approved_version: 1,
    version: 2,
    affected: ['场景图 800×800'],
    frames: [
      { ...scene, flags: [w], revised: true },
      { ...scene, format: '640x800', width: 640, flags: [w, w] },
      detail,
    ],
  }
  const p = project([edited, { ...line(two), status: 'approved', approved_version: 1 }])
  vi.mocked(series.get).mockResolvedValue(p)
  render(<TestUI panel="review" />)
  fireEvent.click(await findButton(/有改动 1/))
  expect(screen.queryAllByRole('button', { name: /审稿 00/ })).toHaveLength(1)
  expect(screen.getByRole('button', { name: '审稿 001 场景图 800 × 800' })).toBeDefined()
  click(/复审通过 · 1 款/)
  const confirm = screen.getByRole('dialog')
  expect(confirm.textContent).toContain('我已逐张核对 1 条')
  expect(confirm.textContent).not.toContain('640')
})

it('只有选中当前版本的意见后才能主动引用到指令', async () => {
  const p = project([{ ...line(), notes: [note] }])
  vi.mocked(series.get).mockResolvedValue(p)
  const change = vi.spyOn(series, 'change').mockResolvedValue(p)
  render(<TestUI panel="review" />)
  fireEvent.click(await findButton(/审稿 001 场景图/))
  click('定位')
  await waitFor(() =>
    expect((screen.getByRole('button', { name: '修改这项' }) as HTMLButtonElement).disabled).toBe(false),
  )
  click('修改这项')
  click('引用到修改指令')
  expect(screen.getByDisplayValue(note.text)).toBeDefined()
  expect(change).not.toHaveBeenCalled()
  click('另存修改版')
  await waitFor(() =>
    expect(change).toHaveBeenCalledWith(
      p,
      p.lines[0],
      'scene',
      expect.objectContaining({ note: note.id, note_format: scene.format, instruction: note.text }),
    ),
  )
  expect(series.parse).not.toHaveBeenCalled()
})

it('方案价可以手动填回错误标价，保存前不写入，不发模型请求', async () => {
  const p = project()
  const asset = {
    source: hash(1),
    cut: emptyCut(),
    style: { ...defaultStyle, show_price: true },
    subject: centerBox,
    captions: { price: centerBox },
    fields: { price: '¥88' },
    method: 'alpha',
    warnings: [],
  }
  vi.mocked(series.take).mockResolvedValue({ ...take(), assets: { scene: asset } })
  const save = vi.spyOn(series, 'change').mockResolvedValue(p)
  render(<TestUI panel="review" />)
  fireEvent.click(await findButton(/审稿 001 场景图/))
  await waitFor(() =>
    expect((screen.getByRole('button', { name: '修改这项' }) as HTMLButtonElement).disabled).toBe(false),
  )
  click('修改这项')
  expect(screen.getByDisplayValue('¥88')).toBeDefined()
  click('使用方案价 ¥58')
  expect(screen.getByDisplayValue('¥58')).toBeDefined()
  expect(save).not.toHaveBeenCalled()
  click('另存修改版')
  await waitFor(() =>
    expect(save).toHaveBeenCalledWith(p, p.lines[0], 'scene', expect.objectContaining({ price: '¥58' })),
  )
  expect(series.parse).not.toHaveBeenCalled()
})

it('复审可在整张新版、整张原版与分屏之间切换，不改变商品', async () => {
  const p = project([{ ...line(), version: 2 }])
  vi.mocked(series.get).mockResolvedValue(p)
  const save = vi.spyOn(series, 'change').mockResolvedValue(p)
  render(<TestUI panel="review" />)
  fireEvent.click(await findButton(/审稿 001 场景图/))
  await screen.findByLabelText('版本对照')
  write('版本对照', '1')
  const slider = (await screen.findByLabelText('前后对比')) as HTMLInputElement
  expect(slider.value).toBe('50')
  click('整张查看新版 · 第 2 版')
  expect(slider.value).toBe('0')
  click('整张查看旧版 · 第 1 版')
  expect(slider.value).toBe('100')
  click('整张查看旧版 · 第 1 版')
  expect(slider.value).toBe('50')
  expect(save).not.toHaveBeenCalled()
})


describe('表格与照片补选、返回和待确认保护', () => {
  const makeTable = (count: number, prefix = '商品'): Table => ({
    columns: ['编号', '商品', '售价'],
    mapping: { sku: 0, name: 1, price: 2 },
    rows: Array.from({ length: count }, (_, i) => [
      String(i + 1).padStart(3, '0'),
      prefix + (i + 1),
      '50',
    ]),
  })
  const matchedRows = (table: Table, files: number) =>
    table.rows.map((cols, index) => {
      const matched: Record<string, number> = index < files ? { front: index } : {}
      return {
        index,
        sku: cols[0],
        unit: null,
        stamp: '',
        result: index < files ? ('new' as const) : ('conflict' as const),
        reasons: index < files ? [] : ['照片没有匹配，请手动选图'],
        retain: [] as string[],
        matched,
        card: null,
        price: cols[2],
      }
    })
  const photos = (names: string[], content = 'x') =>
    names.map((name) => new File([content + ':' + name], name, { type: 'image/png' }))

  it('补选合并只跳过同一文件精确重复，同名不同内容全部保留，并守住 180 张上限', () => {
    const existing = Array.from({ length: 19 }, (_, i) => ({
      key: hash(i + 1),
      name: '商品' + (i + 1) + '.png',
    }))
    const next = { key: hash(20), name: '商品20.png' }
    const same = { ...existing[0] }
    const sameNameDifferent = { key: hash(99), name: existing[0].name }
    const merged = mergePhotos(existing, [same, sameNameDifferent, next])
    expect(merged.photos).toHaveLength(21)
    expect(merged.duplicates).toBe(1)
    expect(merged.photos.slice(0, 19)).toEqual(existing)
    expect(merged.photos[19]).toEqual(sameNameDifferent)
    expect(merged.photos[20]).toEqual(next)
    expect(merged.collisions).toEqual([existing[0].name])

    const full = Array.from({ length: 180 }, (_, i) => ({
      key: hash(i + 1),
      name: 'p' + (i + 1) + '.png',
    }))
    expect(() => mergePhotos(full, [next])).toThrow('180')
    expect(mergePhotos(full, [{ ...full[0] }])).toMatchObject({ duplicates: 1 })
  })

  it('20款只选19张预览后返回调整，保留19张与表头映射，再补第20张不丢失原有照片', async () => {
    const big = makeTable(20)
    vi.spyOn(series, 'sheet').mockResolvedValue(big)
    const match = vi.spyOn(series, 'match').mockImplementation(async (batch) => ({
      token: hash(1),
      rows: matchedRows(big, batch.files.length),
      unused: [],
    }))
    let n = 0
    vi.spyOn(desk, 'sourceOf').mockImplementation(async (file) => ({
      key: hash(++n),
      name: file.name,
    }))
    const { container } = render(<TestUI panel="intake" />)
    fireEvent.change(screen.getByLabelText('选择商品表'), {
      target: { files: [new File(['x'], 'big.csv')] },
    })
    await screen.findByText('big.csv')
    const first19 = Array.from({ length: 19 }, (_, i) => 'p' + (i + 1) + '.png')
    fireEvent.change(screen.getByLabelText('选择多张照片'), {
      target: { files: photos(first19) },
    })
    await screen.findByText('19 张商品照')
    expect((screen.getByLabelText(/货号/) as HTMLSelectElement).value).toBe('0')
    expect((screen.getByLabelText(/方案价/) as HTMLSelectElement).value).toBe('2')
    click(/预览匹配/)
    await screen.findByText('核对商品与照片')
    expect(screen.getByRole('button', { name: '重新选表' }).textContent).toContain(
      '调整表格与照片',
    )
    const firstBatch = match.mock.calls[0][0]
    expect(firstBatch.files.map((f) => f.name)).toEqual(first19)
    expect(firstBatch.rows[0]).toMatchObject({ sku: '001', name: '商品1', price: '50' })
    click('仅看冲突')
    expect(await screen.findByText('未选照片')).toBeTruthy()

    fireEvent.click(screen.getByRole('button', { name: '重新选表' }))
    expect(screen.queryByText(/另有 19 款已选商品未显示/)).toBeNull()
    expect(screen.getByText('big.csv')).toBeTruthy()
    expect(screen.getByText('19 张商品照')).toBeTruthy()
    expect(screen.getAllByText(/调整后点「预览匹配」会重新预览/).length).toBeGreaterThan(0)
    expect((screen.getByLabelText(/货号/) as HTMLSelectElement).value).toBe('0')
    expect((screen.getByLabelText(/方案价/) as HTMLSelectElement).value).toBe('2')
    expect(screen.getByRole('button', { name: /补选照片/ })).toBeTruthy()
    expect(screen.getByRole('button', { name: /更换整组照片/ })).toBeTruthy()

    fireEvent.change(screen.getByLabelText('选择多张照片'), {
      target: { files: photos(['p20.png']) },
    })
    await screen.findByText('20 张商品照')
    expect(screen.getByText('big.csv')).toBeTruthy()
    expect((screen.getByLabelText(/方案价/) as HTMLSelectElement).value).toBe('2')
    click(/预览匹配/)
    await waitFor(() => expect(match).toHaveBeenCalledTimes(2))
    expect(match.mock.calls[1][0].files.map((f) => f.name)).toEqual([...first19, 'p20.png'])
    expect(match.mock.calls[1][0].rows[19]).toMatchObject({ sku: '020', name: '商品20', price: '50' })
    // 返回时“仅看冲突”也已重置：第二张表有全部 20 行，而不是被旧筛选挡住
    await waitFor(() => expect(container.querySelectorAll('.sr-sheet tbody tr')).toHaveLength(20))
    click('仅看冲突')
    expect(await screen.findByText(/没有需要处理的冲突/)).toBeTruthy()
  })

  it('补选同一文件精确重复会跳过；同名不同内容不会被覆盖，预览保留两张交给匹配确认', async () => {
    vi.spyOn(series, 'sheet').mockResolvedValue(makeTable(2))
    const match = vi.spyOn(series, 'match').mockImplementation(async (batch) => ({
      token: hash(1),
      rows: matchedRows(makeTable(2), batch.files.length),
      unused: [],
    }))
    const keys = new Map<string, string>()
    let seq = 0
    const sourceOf = vi.spyOn(desk, 'sourceOf').mockImplementation(async (file) => {
      const signature = file.name + ':' + (await file.text())
      if (!keys.has(signature)) keys.set(signature, hash(++seq))
      return { key: keys.get(signature)!, name: file.name }
    })
    render(<TestUI panel="intake" />)
    fireEvent.change(screen.getByLabelText('选择商品表'), {
      target: { files: [new File(['x'], 'dup.csv')] },
    })
    await screen.findByText('dup.csv')
    fireEvent.change(screen.getByLabelText('选择多张照片'), {
      target: { files: [new File(['same'], 'p1.png', { type: 'image/png' })] },
    })
    await screen.findByText('1 张商品照')
    fireEvent.change(screen.getByLabelText('选择多张照片'), {
      target: { files: [new File(['same'], 'p1.png', { type: 'image/png' })] },
    })
    await waitFor(() => expect(sourceOf).toHaveBeenCalledTimes(2))
    expect(screen.getByText('1 张商品照')).toBeTruthy()
    fireEvent.change(screen.getByLabelText('选择多张照片'), {
      target: { files: [new File(['different'], 'p1.png', { type: 'image/png' })] },
    })
    await screen.findByText('2 张商品照')
    click(/预览匹配/)
    await waitFor(() => expect(match).toHaveBeenCalledTimes(1))
    const files = match.mock.calls[0][0].files
    expect(files.map((f) => f.name)).toEqual(['p1.png', 'p1.png'])
    expect(files[0].key).not.toBe(files[1].key)
  })

  it('读入新表格素材时清掉旧筛选与旧选择，不再显示过期提示', async () => {
    const first = makeTable(2)
    const second = makeTable(3, '新品')
    vi.spyOn(series, 'sheet')
      .mockResolvedValueOnce(first)
      .mockResolvedValueOnce(second)
    vi.spyOn(series, 'match').mockImplementation(async (batch) => ({
      token: hash(1),
      rows: matchedRows(batch.rows.length === 2 ? first : second, batch.files.length),
      unused: [],
    }))
    render(<TestUI panel="intake" />)
    fireEvent.change(screen.getByLabelText('选择商品表'), {
      target: { files: [new File(['x'], 'one.csv')] },
    })
    await screen.findByText('one.csv')
    click(/预览匹配/)
    await screen.findByText('核对商品与照片')
    click('仅看冲突')
    fireEvent.change(screen.getByLabelText('选择商品表'), {
      target: { files: [new File(['x'], 'two.csv')] },
    })
    await screen.findByText('two.csv')
    expect(screen.queryByText(/另有 .* 款已选商品未显示/)).toBeNull()
    expect(screen.getByText('two.csv')).toBeTruthy()
    click(/预览匹配/)
    await screen.findByText('核对商品与照片')
  })

  it('导入失败等待确认时锁定更换表格/照片与选择；重试沿用同一请求编号，成功后也不清掉导入结果', async () => {
    const item = {
      index: 0,
      sku: '001',
      unit: null,
      stamp: '',
      result: 'new' as const,
      reasons: [],
      retain: [],
      matched: {},
      card: null,
      price: '50',
    }
    const conflict = {
      ...item,
      index: 1,
      sku: '1',
      result: 'conflict' as const,
      reasons: ['正面冲突'],
    }
    vi.spyOn(series, 'sheet').mockResolvedValue(data)
    vi.spyOn(series, 'match').mockResolvedValue({ token: hash(1), rows: [item, conflict], unused: [] })
    const apply = vi
      .spyOn(series, 'apply')
      .mockRejectedValueOnce(new Error('连接中断'))
      .mockResolvedValueOnce({ added: 1, filled: 0, units: [one.unit] })
    render(<TestUI panel="intake" />)
    fireEvent.change(screen.getByLabelText('选择商品表'), {
      target: { files: [new File(['x'], 'example.csv')] },
    })
    await screen.findByText('example.csv')
    click(/预览匹配/)
    await screen.findByText('核对商品与照片')
    fireEvent.click(await findButton(/导入选中 1 款/))
    expect(apply).not.toHaveBeenCalled()
    click('确认导入')
    await waitFor(() => expect(apply).toHaveBeenCalledTimes(1))
    await screen.findByText('连接中断')
    click('返回核对')
    expect(await screen.findByText(/上次导入请求的结果尚未确认/)).toBeTruthy()
    const adjust = screen.getByRole('button', { name: '重新选表' }) as HTMLButtonElement
    expect(adjust.disabled).toBe(true)
    expect(
      (screen.getByLabelText('选择第 1 款') as HTMLInputElement).disabled,
    ).toBe(true)
    expect(
      (screen.getByRole('button', { name: '核对 001 的照片' }) as HTMLButtonElement).disabled,
    ).toBe(true)
    // 返回核对后仍可重试同一请求，不会新开请求编号
    fireEvent.click(await findButton(/导入选中 1 款/))
    click('确认导入')
    await waitFor(() => expect(apply).toHaveBeenCalledTimes(2))
    expect(apply.mock.calls[0][3]).toBe(apply.mock.calls[1][3])
    expect(await findButton(/去试样/)).toBeTruthy()
    const importedAdjust = screen.getByRole('button', { name: '重新选表' }) as HTMLButtonElement
    expect(importedAdjust.disabled).toBe(true)
    expect(await screen.findByText(/本批已导入 1 款/)).toBeTruthy()
  })

  it('明确的 4xx 拒绝说明未写入，可安全重新调整但导入仍需二次确认', async () => {
    const item = {
      index: 0,
      sku: '001',
      unit: null,
      stamp: '',
      result: 'new' as const,
      reasons: [],
      retain: [],
      matched: {},
      card: null,
      price: '50',
    }
    vi.spyOn(series, 'sheet').mockResolvedValue(data)
    vi.spyOn(series, 'match').mockResolvedValue({ token: hash(1), rows: [item], unused: [] })
    const apply = vi
      .spyOn(series, 'apply')
      .mockRejectedValueOnce(new StudioError('STALE', '请重新选择本批中的行', 409))
    render(<TestUI panel="intake" />)
    fireEvent.change(screen.getByLabelText('选择商品表'), {
      target: { files: [new File(['x'], 'example.csv')] },
    })
    await screen.findByText('example.csv')
    click(/预览匹配/)
    await screen.findByText('核对商品与照片')
    fireEvent.click(await findButton(/导入选中 1 款/))
    click('确认导入')
    await waitFor(() => expect(apply).toHaveBeenCalledTimes(1))
    await screen.findByText('请重新选择本批中的行')
    click('返回核对')
    const adjust = screen.getByRole('button', { name: '重新选表' })
    expect((adjust as HTMLButtonElement).disabled).toBe(false)
    fireEvent.click(adjust)
    expect(await screen.findByText(/已保留当前商品表/)).toBeTruthy()
  })
})

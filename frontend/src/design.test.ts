// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, renderHook } from '@testing-library/react'
import { api } from './api'
import { readState } from './document'
import { templates } from './Gallery'
import {
  alignItems,
  bounds,
  copyText,
  duplicate,
  fitCopy,
  expand,
  initialLayers,
  price,
  suggestTone,
  transform,
  translated,
} from './layout'
import { blank, defaultBoard, editionSchema } from './recipe'
import { originalId, inheritProtection, resolvedCandidate, useStudio, type Startup } from './studio'

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  localStorage.clear()
})
const start = (demo = true) =>
  ({
    id: demo ? '' : 'p',
    open: vi.fn(),
    projects: [],
    seed: {
      catalog: demo
        ? null
        : {
            info: { id: 'p' },
            assets: [{ id: 'a', original_filename: 'test.png', preview_url: '/api/v1/test' }],
            layers: [],
            versions: [],
            exports: [],
          },
      tasks: [],
      canvas: { revision: 1, state: {} },
    },
    service: {
      model: { mode: 'api', ready: true },
      channels: [
        { key: '1:1', width: 800, height: 800 },
        { key: '9:16', width: 1080, height: 1920 },
      ],
    },
  }) as unknown as Startup
describe('旧版工程与画板', () => {
  it('读取旧蒙版和标题时不套用示例', () => {
    const doc = readState({
      editions: {
        a: {
          boards: { '1:1': { caption: '旧版', x: 0.42 } },
          strokes: [{ tool: 'paint', size: 0.05, points: [0, 1] }],
        },
      },
    })
    expect(doc.editions.a.boards['1:1']).toMatchObject({ items: [], caption: '旧版', x: 0.42 })
    expect(doc.editions.a.strokes).toHaveLength(1)
    expect(doc.editions.a.tone.high).toBe(0)
    expect(doc.chat).toBe(false)
  })
  it('示例的默认草稿始终引用竖版水面', () => {
    const doc = readState({}, true)
    expect(doc.ratios).toEqual({ a: '1:1', b: '9:16' })
    expect(doc.chat).toBe(true)
    expect(doc.draft?.id).toBe('example3')
    expect(doc.editions.example1.boards['1:1'].items.find((t) => t.name === '价格')?.text).toBe('¥299')
  })
  it('价格组独立复制、锁定整组', () => {
    const group = price('p', 0.14, 0.6)
    const copies = duplicate(group)
    expect(expand(group, [group[1].id])).toHaveLength(3)
    expect(new Set(copies.map((o) => o.group)).size).toBe(1)
    expect(copies[1].group).not.toBe('p')
    group[0].locked = true
    expect(expand(group, [group[1].id])).toEqual([])
    expect(copies[0].locked).toBe(false)
  })
  it('对齐组和标题保留组内间距', () => {
    const group = price('p', 0.24, 0.6),
      title = initialLayers(false)[2]
    const out = alignItems([...group, title], 'left')
    expect(out[0].x).toBeCloseTo(title.x)
    expect(out[2].x - out[0].x).toBeCloseTo(group[2].x - group[0].x)
  })
  it('吸附容差内出现参考线，关闭后自由移动', () => {
    const [text] = initialLayers(false),
      target = { ...text, x: 0.43 }
    expect(translated([text], [target], 0.31, 0, 0.01, 0.01).guides[0]).toBeCloseTo(0.43)
    expect(translated([text], [target], 0.31, 0, 0, 0).guides).toEqual([undefined, undefined])
  })
  it('旋转与缩放绕文字中心进行', () => {
    const l = initialLayers(true)[1],
      a = transform([l], 0.5, 90, 9 / 16)[0]
    expect(a.angle).toBe(90)
    expect(a.size).toBeCloseTo(l.size / 2)
    expect(a.x + a.w / 2).toBeCloseTo(l.x + l.w / 2)
  })
  it('三稿均可独立编辑，导出前包含价格与标题', () => {
    const proposals = templates(defaultBoard, 'LUNE', '晨露沁润', '成分', '¥399')
    expect(proposals).toHaveLength(3)
    for (const b of proposals) {
      expect(copyText(b)).toContain('¥399')
      expect(copyText(b).replaceAll('\n', '')).toContain('晨露沁润')
      expect(bounds(b.items).w).toBeLessThanOrEqual(1)
      expect(editionSchema.safeParse({ boards: { '1:1': b } }).success).toBe(true)
    }
    expect(defaultBoard.items).toHaveLength(0)
  })
})
describe('对话、保护与确认', () => {
  it('避免将生成请求误判为局部调光', () => {
    expect(suggestTone('换成柔和的水面', blank.tone, false)).toBeNull()
    expect(suggestTone('把反光再压低一点，保留水纹。', blank.tone, true)).toMatchObject({
      high: -15,
      local: true,
    })
    expect(suggestTone('柔和提亮 20%', { ...blank.tone, high: 98 }, false)).toMatchObject({
      high: 100,
      soft: 0.7,
    })
  })
  it('预览不提交，切换画板不可误用，应用后可撤销', () => {
    const { result } = renderHook(() => useStudio(start()))
    const submit = vi.spyOn(api, 'submit')
    act(() => result.current.send())
    expect(result.current.design.tone.high).toBe(0)
    expect(result.current.design.preview?.tone.high).toBe(-15)
    act(() => result.current.design.select([], 'a'))
    expect(result.current.design.preview).toBeUndefined()
    expect(result.current.design.matches).toBe(false)
    act(() => result.current.design.select([], 'b'))
    act(() => result.current.design.apply())
    expect(result.current.design.tone.high).toBe(-15)
    expect(result.current.design.edition.log).toHaveLength(1)
    act(() => result.current.undo())
    expect(result.current.design.tone.high).toBe(0)
    expect(submit).not.toHaveBeenCalled()
  })
  it('助手快捷调光只调整选中画板，应用后保留另一张图未发送的草稿', () => {
    const { result } = renderHook(() => useStudio(start()))
    const submit = vi.spyOn(api, 'submit')
    expect(result.current.tab).toBe(2)
    const saved = result.current.doc.draft
    act(() => result.current.design.select([], 'a'))
    act(() => result.current.design.previewTone('柔和提亮 20%'))
    expect(result.current.design.preview?.tone.high).toBe(20)
    expect(result.current.design.preview?.side).toBe('a')
    act(() => result.current.design.previewTone('压低反光 30%'))
    expect(result.current.design.preview?.tone.high).toBe(20)
    act(() => result.current.design.apply())
    expect(result.current.design.tone.high).toBe(20)
    act(() => result.current.design.select([], 'b'))
    expect(result.current.design.tone.high).toBe(0)
    expect(result.current.doc.draft).toEqual(saved)
    expect(submit).not.toHaveBeenCalled()
  })
  it('本机试调不覆盖当前画板的自定义文字，也不提交云端', () => {
    const { result } = renderHook(() => useStudio(start()))
    const submit = vi.spyOn(api, 'submit')
    act(() => result.current.design.updateDraft('把背景换成深蓝色的水面'))
    act(() => result.current.design.previewTone('压低反光 30%'))
    act(() => result.current.design.apply())
    expect(result.current.doc.draft?.prompt).toBe('把背景换成深蓝色的水面')
    expect(result.current.design.tone.high).toBe(-30)
    expect(submit).not.toHaveBeenCalled()
  })
  it('更改换景参数后重新核对，其他源图不受影响', () => {
    const { result } = renderHook(() => useStudio(start()))
    act(() =>
      result.current.design.change({
        zones: result.current.design.edition.zones.map((z) => ({ ...z, checked: true })),
      }),
    )
    expect(result.current.design.edition.zones.every((z) => z.checked)).toBe(true)
    act(() => result.current.design.change({ scene: 'water' }))
    expect(result.current.design.edition.zones.some((z) => z.checked)).toBe(false)
    expect(result.current.doc.editions.example1.scene).toBe('original')
  })
  it('复制到另一幅画板且不改变原始草稿', () => {
    const { result } = renderHook(() => useStudio(start()))
    act(() => result.current.design.select(['price'], 'a'))
    act(() => result.current.design.clone('b'))
    expect(result.current.design.current?.text).toBe('¥299')
    expect(result.current.design.current?.id).not.toBe('price')
    expect(result.current.doc.draft?.prompt).toContain('水纹')
    expect(readState(JSON.parse(JSON.stringify(result.current.doc)))).toEqual(result.current.doc)
  })
  it('对话云端生成先展示整图和提示词，撤回不提交', () => {
    const submit = vi.spyOn(api, 'submit')
    vi.spyOn(api, 'save').mockResolvedValue({ revision: 2, state: {} })
    const { result } = renderHook(() => useStudio(start(false)))
    act(() => result.current.design.updateDraft('换成海边'))
    act(() => result.current.send())
    expect(result.current.confirm?.detail).toContain('test.png')
    expect(result.current.confirm?.detail).toContain('换成海边')
    expect(result.current.confirm?.detail).toContain('AIHubMix')
    act(() => result.current.close())
    expect(submit).not.toHaveBeenCalled()
  })
  it('异步候选仅挂回对应对话，保留已采用的合成', () => {
    const e = editionSchema.parse({
      job: 'j',
      candidate: 'old',
      log: [{ prompt: '水影', task: 'j', local: false, reply: '候选', ratio: '1:1' }],
    })
    const r = resolvedCandidate(e, 'new')
    expect(r.log[0].candidate).toBe('new')
    expect(r.candidate).toBe('old')
    expect(r.job).toBe('')
    expect(resolvedCandidate({ ...e, log: [] }, 'new').candidate).toBe('new')
  })
})

describe('画板隔离与版本链', () => {
  it('同一张图的方图和竖图分别保存本地高光和光源球', () => {
    const { result } = renderHook(() => useStudio(start()))
    act(() => result.current.edit({ pair: true, selected: 'a', draft: undefined }))
    act(() => result.current.design.updateDraft('柔和提亮 20%'))
    act(() => result.current.send())
    act(() => result.current.design.apply())
    act(() => result.current.design.adjustLight({ power: 26, previewLight: true }))
    expect(result.current.design.tone.high).toBe(20)
    act(() => result.current.design.select([], 'b'))
    expect(result.current.design.tone.high).toBe(0)
    expect(result.current.design.lighting).toBe(false)
    act(() => result.current.design.setRatio('1:1'))
    expect(result.current.doc.ratios).toEqual({ a: '9:16', b: '1:1' })
    expect(result.current.design.lightSettings.power).toBe(26)
  })
  it('原图区域和修边可以延续，选区、核对结论不能沿用', () => {
    const e = editionSchema.parse({
      zones: [{ id: 'a', name: '标识', x: 0.2, y: 0.1, w: 0.3, h: 0.2, checked: true }],
      strokes: ['paint', 'keep', 'erase', 'remove'].map((tool) => ({
        tool,
        points: [0.42, 0.35],
        size: 0.04,
      })),
    })
    const next = inheritProtection(e)
    expect(next.strokes.map((t) => t.tool)).toEqual(['keep', 'remove'])
    expect(next.zones[0].checked).toBe(false)
    expect(e.zones[0].checked).toBe(true)
  })
  it('从超分版本找回原图，异常循环安全退出', () => {
    const task = (version_id: string, payload: Record<string, string>) =>
      ({ payload, steps: [{ output: { version_id } }] }) as unknown as import('./api').Task
    expect(originalId([task('v1', { asset_id: 'raw' }), task('v2', { version_id: 'v1' })], 'v2')).toBe(
      'raw',
    )
    expect(originalId([task('v1', { version_id: 'v1' })], 'v1')).toBe('')
  })
  it('起点相同时也能等距分布', () => {
    const a = initialLayers(false)[0]
    const out = alignItems([a, { ...a, id: 'b' }, { ...a, id: 'c', x: 0.65 }], 'spaceX')
    expect(out[1].x - out[0].x).toBeCloseTo(out[2].x - out[1].x)
    expect(out[1].x).toBeGreaterThan(out[0].x)
  })
})

it('方图价格组放入竖版的标题下方，保持宽高关系和自选颜色', () => {
  const group = price('price', 0.11, 0.55)
  group[1].color = '#7799bb'
  const copies = fitCopy(duplicate(group), 1, 9 / 16, {
    ...defaultBoard,
    veil: 'blue',
    items: initialLayers(true),
  })
  const box = bounds(copies)
  expect(box.y).toBeGreaterThan(0.23)
  expect(box.y + box.h).toBeLessThan(0.33)
  expect(box.h / (9 / 16)).toBeCloseTo(bounds(group).h)
  expect(copies[0].color).toBe('#ffffff')
  expect(copies[1].color).toBe('#7799bb')
})

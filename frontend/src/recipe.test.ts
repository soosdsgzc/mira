import { describe, it, expect } from 'vitest'
import { defaultBoard, placement, changedBoards, editionSchema, stroke } from './recipe'
import { foreground } from './render'
import { readState } from './document'

const keys = ['1:1', '3:4', '9:16', '16:9']
const source = { width: 800, height: 800 }
const dest = { width: 1920, height: 1080 }
describe('独立画板与工程升级', () => {
  it('保留上一版的画布及未知版本引用', () => {
    const doc = readState({ right: 'v2', zoom: 1.35 })
    expect([doc.right, doc.zoom, doc.editions]).toEqual(['v2', 1.35, {}])
  })
  it('默认完整放入横幅，铺满明确提示裁切', () => {
    expect(placement(source, dest, defaultBoard)).toEqual({
      x: 420,
      y: 0,
      w: 1080,
      h: 1080,
      cropped: false,
    })
    expect(placement(source, dest, { ...defaultBoard, fill: 'cover' })).toMatchObject({
      y: -420,
      cropped: true,
    })
    expect(placement(source, dest, { ...defaultBoard, x: 0.72 })).toMatchObject({ cropped: true })
  })
  it('默认只改选中的画板', () => {
    const e = editionSchema.parse({ boards: { '1:1': { x: 0.44 } } })
    const boards = changedBoards(e, '16:9', keys, { x: 0.61, caption: '水影' })
    expect(Object.keys(boards)).toEqual(['1:1', '16:9'])
    expect(boards['1:1']).toEqual({ ...defaultBoard, x: 0.44 })
    expect(e.boards['16:9']).toBeUndefined()
  })
  it('联动移动和缩放，保留各版的文案、颜色、位置差和倍率', () => {
    const e = editionSchema.parse({
      linked: true,
      boards: { '1:1': { x: 0.4, zoom: 1.25, caption: '方图' } },
    })
    const boards = changedBoards(e, '16:9', keys, { x: 0.6, zoom: 2, caption: '横幅', ink: '#191919' })
    expect(boards['1:1']).toMatchObject({ x: 0.5, zoom: 2.5, caption: '方图', ink: '#ffffff' })
    expect(boards['9:16'].zoom).toBe(2)
    expect(boards['16:9'].caption).toBe('横幅')
  })
  it('联动不越过缩放和坐标边界', () => {
    const e = editionSchema.parse({ linked: true, boards: { '1:1': { x: 0.95, zoom: 3.95 } } })
    const boards = changedBoards(e, '16:9', keys, { x: 0.7, zoom: 2 })
    expect(boards['1:1']).toMatchObject({ x: 1, zoom: 4 })
  })
  it('保存再读取可保留源图标识、独立笔触和候选任务', () => {
    const edition = {
      job: 'task',
      strokes: [{ tool: 'keep', points: [0.3, 0.8], size: 0.01 }],
      boards: { '1:1': { x: 0.4 } },
    }
    const doc = readState({ editions: { source: edition } })
    expect(readState(JSON.parse(JSON.stringify(doc))).editions.source).toMatchObject(edition)
  })
  it.each([[0, 0, 0.2], [1.02, 0.2], [-0.1, 0.7], []])('拒绝不完整或越界的坐标 %s', (...points) => {
    expect(stroke.safeParse({ tool: 'paint', size: 0.1, points }).success).toBe(false)
  })
})
describe('主体识别起点', () => {
  it('同色但不与边缘连通的像素留在商品内', () => {
    const data = Uint8ClampedArray.from(
      Array.from({ length: 25 }, (_, i) => {
        const c = [6, 7, 8, 11, 13, 16, 17, 18].includes(i) ? 30 : 255
        return [c, c, c, 255]
      }).flat(),
    )
    const mask = foreground(data, 5, 5)
    expect([mask[0], mask[6], mask[12], mask[24]]).toEqual([0, 255, 255, 0])
  })
  it('透明图片保留原始半透明度', () => {
    expect([...foreground(new Uint8ClampedArray([0, 0, 0, 0, 100, 100, 100, 147]), 2, 1)]).toEqual([
      0, 147,
    ])
  })
})

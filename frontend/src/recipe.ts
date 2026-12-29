import { z } from 'zod'

import { typeLayer, rectSchema, toneSchema, ratio } from './layout'
const unit = z.number().min(0).max(1)
export const stroke = z.object({
  tool: z.enum(['keep', 'remove', 'paint', 'erase']),
  size: z.number().positive().max(1),
  points: z
    .array(unit)
    .min(2)
    .max(20000)
    .refine((a) => a.length % 2 === 0),
})
const color = z.string().regex(/^#[0-9a-f]{6}$/i)
export const boardSchema = z.object({
  tone: toneSchema.optional(),
  light: z
    .object({ angle: z.number(), power: z.number().min(0).max(100), soft: z.number().min(0).max(100) })
    .nullable()
    .optional(),
  items: z.array(typeLayer).max(120).default([]),
  backdrop: z.enum(['water', 'ice', 'sand']).optional(),
  veil: z.enum(['none', 'cream', 'blue', 'ice']).default('none'),
  x: unit.default(0.5),
  y: unit.default(0.5),
  zoom: z.number().min(0.15).max(4).default(1),
  fill: z.enum(['extend', 'solid', 'cover']).default('extend'),
  paper: color.default('#e8e4dc'),
  caption: z.string().max(200).default(''),
  ink: color.default('#ffffff'),
  autoInk: z.boolean().default(true),
  size: z.number().min(2).max(16).default(6),
  tx: unit.default(0.08),
  ty: unit.default(0.12),
})
export const sourceHintSchema = z.object({
  zoneId: z.string(),
  referenceAssetId: z.string(),
  x: unit,
  y: unit,
  w: unit.positive(),
  h: unit.positive(),
})
export type SourceHint = z.infer<typeof sourceHintSchema>
export const editionSchema = z.object({
  archive: z.array(z.object({ key: ratio, board: boardSchema })).default([]),
  zones: z.array(rectSchema).max(12).default([]),
  // Explicit trusted source mapping for preset demo zones; never inferred from names/sizes.
  sourceHints: z.array(sourceHintSchema).max(12).optional(),
  tone: toneSchema.prefault({}),
  scene: z.enum(['original', 'candidate', 'sand', 'water', 'ice']).default('original'),
  ambient: unit.default(0.5),
  shade: unit.default(0.35),
  reflection: unit.default(0.2),
  contract: z.number().int().min(-6).max(6).default(0),
  edge: z.number().min(0).max(10).default(0),
  log: z
    .array(
      z.object({
        prompt: z.string().max(2000),
        reply: z.string(),
        task: z.string().optional(),
        ratio,
        local: z.boolean(),
        tone: toneSchema.optional(),
        candidate: z.string().optional(),
      }),
    )
    .default([]),
  strokes: z.array(stroke).max(1000).default([]),
  boards: z.record(z.string(), boardSchema).default({}),
  job: z.string().default(''),
  candidate: z.string().default(''),
  baseMask: z.string().default('auto'),
  protect: z.boolean().default(true),
  cut: z.boolean().default(false),
  autoOriginal: z.boolean().default(false),
  restore: z.boolean().default(false),
  feather: z.number().min(0).max(20).default(1),
  strength: unit.default(1),
  linked: z.boolean().default(false),
  showText: z.boolean().default(true),
})
export type Stroke = z.infer<typeof stroke>
export type Board = z.infer<typeof boardSchema>
export type Edition = z.infer<typeof editionSchema>
export const blank = editionSchema.parse({})
export const defaultBoard = boardSchema.parse({})
export const bound = (n: number, min = 0, max = 1) => Math.min(max, Math.max(min, n))
export function changedBoards(e: Edition, key: string, all: string[], patch: Partial<Board>) {
  const current = e.boards[key] ?? defaultBoard
  const boards = { ...e.boards, [key]: { ...current, ...patch } }
  if (e.linked)
    for (const k of all) {
      if (k === key) continue
      const b = e.boards[k] ?? defaultBoard
      boards[k] = {
        ...b,
        x: bound(b.x + (patch.x ?? current.x) - current.x),
        y: bound(b.y + (patch.y ?? current.y) - current.y),
        zoom: bound((b.zoom * (patch.zoom ?? current.zoom)) / current.zoom, 0.15, 4),
      }
    }
  return boards
}
type Size = { width: number; height: number }
export function placement(source: Size, dest: Size, board: Board) {
  const ratios = [dest.width / source.width, dest.height / source.height]
  const scale = (board.fill === 'cover' ? Math.max(...ratios) : Math.min(...ratios)) * board.zoom
  const w = Math.max(1, Math.round(source.width * scale)),
    h = Math.max(1, Math.round(source.height * scale))
  const x = Math.round(dest.width * board.x - w / 2),
    y = Math.round(dest.height * board.y - h / 2)
  return { x, y, w, h, cropped: x < 0 || y < 0 || x + w > dest.width || y + h > dest.height }
}

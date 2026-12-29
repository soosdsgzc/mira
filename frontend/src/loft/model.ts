import { z } from 'zod'

/**
 * 映造 0.7.0 实景摄影棚 · 共用数据类型与校验
 * 所有图片值均为 stage(File) 写入的 64 位小写十六进制源图摘要，不是 URL。
 * 坐标除特别说明外均为归一化坐标（0~1）。
 */

export const SHAPES = ['tall', 'jar', 'box'] as const
export const FORMATS = ['sq', 'pt'] as const

/** 方图 1080×1080；竖版（3:4）1080×1440 */
export const SIZES: Record<Format, readonly [number, number]> = {
  sq: [1080, 1080],
  pt: [1080, 1440],
}

export const shapeSchema = z.enum(SHAPES)
const hash64 = z.string().regex(/^[a-f0-9]{64}$/, '图片值应为 64 位小写源图摘要')
const id32 = z.string().regex(/^[a-f0-9]{32}$/, '标识应为 32 位小写十六进制')

export const dotSchema = z.object({
  x: z.number().min(0).max(1),
  y: z.number().min(0).max(1),
})

export const poseSchema = z.object({
  x: z.number().min(0).max(1),
  y: z.number().min(-0.6).max(0.6),
  s: z.number().min(0.15).max(1.8),
})

export const strokeSchema = z.object({
  tool: z.enum(['keep', 'erase']),
  radius: z.number().min(0.001).max(0.2),
  dots: z.array(dotSchema).max(400),
})

/** 通用矩形：前景素材定位允许 x/y -1~1，w/h 0~2 且为正 */
export const rectSchema = z.object({
  x: z.number().min(-1).max(1),
  y: z.number().min(-1).max(1),
  w: z.number().gt(0).max(2),
  h: z.number().gt(0).max(2),
})

/** 标签保护区：限制在商品图片 [0,1] 范围内 */
export const protectSchema = z
  .object({
    x: z.number().min(0).max(1),
    y: z.number().min(0).max(1),
    w: z.number().gt(0).max(1),
    h: z.number().gt(0).max(1),
  })
  .refine((r) => r.x + r.w <= 1 + 1e-9 && r.y + r.h <= 1 + 1e-9, {
    message: '保护区必须完整落在商品图片范围内',
  })

export const frameSchema = z
  .object({
    floor: z.number().min(0.3).max(0.98),
    head: z.number().min(0).max(0.6),
    left: z.number().min(0).max(1),
    right: z.number().min(0).max(1),
    poses: z.object({
      tall: poseSchema,
      jar: poseSchema,
      box: poseSchema,
    }),
  })
  .refine((f) => f.left < f.right, {
    message: '台面左边界必须小于右边界',
    path: ['left'],
  })

export const sceneSchema = z.object({
  background: hash64,
  overlay: hash64.nullable(),
  overlayBox: rectSchema,
  strokes: z.array(strokeSchema).max(80),
  light: z.number().min(-1).max(1),
  shade: z.number().min(0).max(1),
  soft: z.number().min(0).max(1),
  length: z.number().min(0).max(1),
  frames: z.object({
    sq: frameSchema,
    pt: frameSchema,
  }),
})

export const productSchema = z.object({
  id: id32,
  sku: z.string(),
  name: z.string(),
  image: hash64,
  original: hash64,
  shape: shapeSchema,
  unit: id32.nullable(),
  stamp: z.string(),
  protect: protectSchema.nullable(),
})

export type Shape = z.infer<typeof shapeSchema>
export type Format = (typeof FORMATS)[number]
export type Dot = z.infer<typeof dotSchema>
export type Pose = z.infer<typeof poseSchema>
export type Stroke = z.infer<typeof strokeSchema>
export type Rect = z.infer<typeof rectSchema>
export type Frame = z.infer<typeof frameSchema>
export type Scene = z.infer<typeof sceneSchema>
export type Product = z.infer<typeof productSchema>

/** 默认前景定位：松枝从右下角探进画面，只压商品右下局部，不喧宾夺主 */
export const DEFAULT_OVERLAY_BOX: Rect = { x: 0.542, y: 0.67, w: 0.66, h: 0.44 }

/** 试用素材的默认摆放线与建议落点（80%~82% 区间内） */
export const SUGGESTED_FLOOR = 0.815
export const FLOOR_HINT: readonly [number, number] = [0.8, 0.82]

/** 默认光影：左上窗边来光，柔和的暖灰投影，经真机 40 张复核 */
export const DEFAULT_LIGHT = -0.66
export const DEFAULT_SHADE = 0.89
export const DEFAULT_SOFT = 0.55
export const DEFAULT_LENGTH = 0.61

/** 经实拍素材核对后的三类外形默认摆法：统一居中偏左，露出右下松枝 */
const defaultPoses: Record<Format, Record<Shape, Pose>> = {
  sq: {
    tall: { x: 0.468, y: 0, s: 0.925 },
    jar: { x: 0.468, y: 0, s: 0.675 },
    box: { x: 0.468, y: 0, s: 0.747 },
  },
  pt: {
    tall: { x: 0.468, y: 0, s: 0.94 },
    jar: { x: 0.468, y: 0, s: 0.75 },
    box: { x: 0.468, y: 0, s: 0.71 },
  },
}

function defaultFrame(format: Format): Frame {
  return {
    // 窗边石台照片的墙面与台面交界约在 65%，商品实际落点放在台面前沿 81.5% 处
    floor: SUGGESTED_FLOOR,
    head: format === 'pt' ? 0.18 : 0.16,
    left: 0.08,
    right: 0.92,
    poses: {
      tall: { ...defaultPoses[format].tall },
      jar: { ...defaultPoses[format].jar },
      box: { ...defaultPoses[format].box },
    },
  }
}

/**
 * 新建一套可用的默认布景。
 * 光从左上窗边照入（light=-0.66），阴影柔和；松枝默认位于右下角。
 */
export function makeScene(background: string, overlay: string | null = null): Scene {
  return {
    background,
    overlay: overlay ?? null,
    overlayBox: { ...DEFAULT_OVERLAY_BOX },
    strokes: [],
    light: DEFAULT_LIGHT,
    shade: DEFAULT_SHADE,
    soft: DEFAULT_SOFT,
    length: DEFAULT_LENGTH,
    frames: {
      sq: defaultFrame('sq'),
      pt: defaultFrame('pt'),
    },
  }
}

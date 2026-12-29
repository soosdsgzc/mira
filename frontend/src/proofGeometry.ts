export type ProofRect = { x: number; y: number; w: number; h: number }
export type Size = { width: number; height: number }

export function detailPlan(
  sourceSize: Size,
  zone: ProofRect,
  zoom = 1,
  canvasWidth = 720,
  canvasHeight = 360,
) {
  const W = sourceSize.width,
    H = sourceSize.height
  const factor = (Math.max((zone.w * W) / canvasWidth, (zone.h * H) / canvasHeight) * 1.35) / zoom
  const w = (factor * canvasWidth) / W
  const h = (factor * canvasHeight) / H
  const x = zone.x + (zone.w - w) / 2
  const y = zone.y + (zone.h - h) / 2
  return {
    source: sourceSize,
    factor,
    x,
    y,
    w,
    h,
    primary: {
      sx: x * W,
      sy: y * H,
      sw: w * W,
      sh: h * H,
      dx: 0,
      dy: 0,
      dw: canvasWidth,
      dh: canvasHeight,
    },
    zoneLeft: ((zone.x - x) * W) / factor,
    zoneTop: ((zone.y - y) * H) / factor,
    zoneWidth: (zone.w * W) / factor,
    zoneHeight: (zone.h * H) / factor,
  }
}

export function secondImagePlan(
  plan: ReturnType<typeof detailPlan>,
  secondSize: Size,
  secondZone: ProofRect,
) {
  if (secondZone.w <= 0 || secondZone.h <= 0) return null
  const W = secondSize.width,
    H = secondSize.height
  const sx = plan.zoneWidth / (secondZone.w * W)
  const sy = plan.zoneHeight / (secondZone.h * H)
  return {
    dx: plan.zoneLeft - secondZone.x * W * sx,
    dy: plan.zoneTop - secondZone.y * H * sy,
    dw: W * sx,
    dh: H * sy,
  }
}

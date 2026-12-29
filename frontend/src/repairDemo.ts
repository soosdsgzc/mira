import type { RepairRect } from './repair'

export type RepairDemo = {
  target: File
  reference: File
  name: string
  zones: RepairRect[]
}

const DEMO_ZONES: RepairRect[] = [
  { x: 0.427, y: 0.509, w: 0.16, h: 0.076 },
  { x: 0.41, y: 0.757, w: 0.19, h: 0.047 },
]

function toBlob(canvas: HTMLCanvasElement) {
  return new Promise<Blob>((ok, fail) =>
    canvas.toBlob((b) => (b ? ok(b) : fail(Error('无法生成本机示例'))), 'image/png'),
  )
}

// Build a fixed, fictional local demo pair from the bundled sample photo.
// Reference is the clean half photo; target is the same content with two damaged labels.
export async function makeRepairDemo(): Promise<RepairDemo> {
  const image = new Image()
  image.src = '/lune.png'
  await image.decode()
  const size = 887
  const clean = document.createElement('canvas')
  clean.width = clean.height = size
  const cg = clean.getContext('2d')
  if (!cg) throw Error('无法创建本机示例画布')
  cg.drawImage(image, 0, 0, size, size, 0, 0, size, size)
  // The bundled sample bottle has no capacity print; draw a fictional but visible capacity
  // label on the reference so restoring that zone keeps real text instead of blank pixels.
  const capacity = DEMO_ZONES[1]
  const capX = (capacity.x + capacity.w / 2) * size
  const capY = (capacity.y + capacity.h / 2) * size
  cg.save()
  cg.fillStyle = '#5a5147'
  cg.font = '600 ' + Math.round(capacity.h * size * 0.52) + 'px "PingFang SC", sans-serif'
  cg.textAlign = 'center'
  cg.textBaseline = 'middle'
  cg.fillText('30 mL', capX, capY)
  cg.restore()
  const cleanBlob = await toBlob(clean)

  const target = document.createElement('canvas')
  target.width = target.height = size
  const tg = target.getContext('2d')
  if (!tg) throw Error('无法创建本机示例画布')
  tg.drawImage(clean, 0, 0)
  const damage = (zone: RepairRect, text: string) => {
    const x = (zone.x + zone.w * 0.14) * size,
      y = (zone.y + zone.h * 0.18) * size,
      w = zone.w * 0.72 * size,
      h = zone.h * 0.64 * size
    tg.fillStyle = '#ded8cd'
    tg.fillRect(x, y, w, h)
    tg.fillStyle = '#7b4b38'
    tg.font = '600 ' + Math.max(12, Math.round(h * 0.82)) + 'px "PingFang SC", sans-serif'
    tg.textAlign = 'center'
    tg.textBaseline = 'middle'
    tg.fillText(text, x + w / 2, y + h / 2 + 1)
  }
  damage(DEMO_ZONES[0], 'LUNF')
  damage(DEMO_ZONES[1], '30 nL')
  const targetBlob = await toBlob(target)
  return {
    target: new File([targetBlob], 'LUNE-场景成图.png', { type: 'image/png' }),
    reference: new File([cleanBlob], 'LUNE-原始商品图.png', { type: 'image/png' }),
    name: 'LUNE 原图修复示例',
    zones: DEMO_ZONES.map((z) => ({ ...z })),
  }
}

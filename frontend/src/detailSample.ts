import { makeBlock, sources, type Sheet } from './detail'
import { compose, loadBackdrops, loadSample, prepareSubject, type TrialScene } from './trialRender'
import { surface, ctx, png } from './render'

export async function sampleSheet(): Promise<Sheet> {
  const [sets, item] = await Promise.all([loadBackdrops(), loadSample().then(prepareSubject)])
  async function photo(
    scene: TrialScene,
    title: string,
    w: number,
    h: number,
    scale: number,
    y: number,
    x = 0.5,
  ) {
    const canvas = surface(w, h)
    compose(canvas, sets, item, {
      scene,
      scale,
      x,
      y,
      shadow: true,
      keep: false,
      channel_key: '1:1',
    })
    return new File([await png(canvas)], title + '.png', { type: 'image/png' })
  }
  const close = surface(790, 1060)
  const g = ctx(close)
  const ice = g.createLinearGradient(0, 0, 790, 1060)
  ice.addColorStop(0, '#f6fbff')
  ice.addColorStop(1, '#b6d7f7')
  g.fillStyle = ice
  g.fillRect(0, 0, 790, 1060)
  g.translate(385, 270)
  g.rotate(-0.22)
  g.drawImage(item.cut, -570, -178, 1140, (1140 * item.cut.height) / item.cut.width)
  const pictures = await sources([
    await photo('ice', '冰川水境', 1300, 1430, 0.85, 0.865),
    await photo('pearl', '珍珠柔光', 860, 1160, 1.04, 0.84),
    new File([await png(close)], '瓶盖近景.png', { type: 'image/png' }),
    await photo('stone', '午后光影', 1400, 850, 0.95, 0.83, 0.58),
  ])
  const [cover, pearl, cap, stone] = pictures
  return {
    name: '冰川之息 · 香水详情页',
    sku: '',
    width: 1080,
    theme: 'glacier',
    font: 'song',
    price: '',
    photos: pictures,
    blocks: [
      makeBlock('hero', {
        layout: 'poster',
        height: 110,
        photo: cover.key,
        fit: 'fill',
        tag: 'MIRA   /   EAU DE PARFUM',
        title: '冰川之息',
        body: '把清晨的微光，收藏进一瓶澄蓝',
      }),
      makeBlock('benefits', {
        layout: 'right',
        height: 68,
        photo: pearl.key,
        fit: 'fill',
        tag: 'DESIGN',
        title: '纯净的轮廓',
        body: '清透冰蓝，映出柔光\n圆润瓶肩，线条流畅\n银色瓶盖，细腻拉丝',
      }),
      makeBlock('detail', {
        layout: 'left',
        height: 67,
        photo: cap.key,
        fit: 'fill',
        tag: 'DETAIL',
        title: '光落在细节里',
        body: '拉丝纹理与通透瓶身相接，在光影间，呈现两种不同的质感。',
      }),
      makeBlock('scene', {
        layout: 'stack',
        height: 91,
        photo: stone.key,
        fit: 'fill',
        tag: 'MOMENT',
        title: '窗边的午后',
        body: '让一抹清透的蓝，融入日常的一角。',
      }),
      makeBlock('specs', {
        height: 60,
        tag: 'PRODUCT INFO',
        title: '商品规格',
        body: '品牌｜mira\n品名｜冰川之息香水\n净含量｜50 ml\n外观｜浅蓝瓶身 · 银色瓶盖',
      }),
    ],
  }
}

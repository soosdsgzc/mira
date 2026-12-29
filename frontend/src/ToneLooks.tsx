import { useMemo } from 'react'
import { type Artwork, Print } from './Artwork'
import { suggestTone } from './layout'
import { ctx, surface } from './render'
import type { Studio } from './studio'

function thumbnail(source: HTMLCanvasElement) {
  const scale = Math.min(1, 320 / Math.max(source.width, source.height))
  const dest = surface(
    Math.max(1, Math.round(source.width * scale)),
    Math.max(1, Math.round(source.height * scale)),
  )
  ctx(dest).drawImage(source, 0, 0, dest.width, dest.height)
  return dest
}

const presets = [
  ['压低反光', '压低反光 30%'],
  ['柔和提亮', '柔和提亮 20%'],
  ['深调光影', '调暗高光 55%'],
]

export function ToneLooks({ s, art }: { s: Studio; art: Artwork }) {
  const { merged, masks } = art
  const { channel, board, tone, edition } = s.design
  const scaled = useMemo(
    () =>
      merged && masks
        ? {
            merged: thumbnail(merged),
            masks: { subject: thumbnail(masks.subject), patch: thumbnail(masks.patch) },
          }
        : null,
    [merged, masks],
  )
  const options = useMemo(
    () =>
      presets.map(([name, prompt]) => ({
        name,
        prompt,
        recipe: {
          ...edition,
          boards: {
            ...edition.boards,
            [channel.key]: { ...board, tone: suggestTone(prompt, tone, false)! },
          },
        },
      })),
    [edition, board, channel.key, tone],
  )
  if (art.error) return <small>{art.error}</small>
  if (!scaled) return <small>正在载入画板…</small>
  const a = {
    ...art,
    ...scaled,
    style: { ...art.style, protectMask: art.style.protectMask ? scaled.masks.subject : undefined },
  }
  const scale = 256 / Math.max(channel.width, channel.height)
  const size = {
    ...channel,
    width: Math.round(channel.width * scale),
    height: Math.round(channel.height * scale),
  }
  return (
    <div className="tone-looks">
      {options.map(({ name, prompt, recipe }) => (
        <button
          key={name}
          aria-label={name}
          title={prompt}
          disabled={s.busy}
          onClick={() => s.design.previewTone(prompt)}
        >
          <span aria-hidden="true" style={{ aspectRatio: size.width / size.height }}>
            <Print a={a} channel={size} recipe={recipe} />
          </span>
          {name}
        </button>
      ))}
    </div>
  )
}

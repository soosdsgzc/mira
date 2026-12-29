import { useEffect, useState } from 'react'
import { getBlob } from './api'

export function useBlobImage(url?: string, rev?: string | number) {
  const key = url ? url + '|' + (rev ?? '') : ''
  const [state, set] = useState<{ key: string; url?: string; error?: boolean }>()
  useEffect(() => {
    if (!url) {
      set(undefined)
      return
    }
    let live = true
    let object: string | undefined
    set({ key })
    getBlob(url)
      .then((blob) => {
        if (!live) return
        object = URL.createObjectURL(blob)
        set({ key, url: object })
      })
      .catch(() => {
        if (live) set({ key, error: true })
      })
    return () => {
      live = false
      if (object) URL.revokeObjectURL(object)
    }
    // key derives from both url and rev
  }, [key])
  return state?.key === key ? state : undefined
}

export function ApiImage({
  url,
  rev,
  alt,
  className = '',
  contain = true,
}: {
  url?: string
  rev?: string | number
  alt: string
  className?: string
  contain?: boolean
}) {
  const state = useBlobImage(url, rev)
  if (!state || (!state.url && !state.error))
    return (
      <span className="tw-image-state" role="status" aria-label={alt + ' 载入中'}>
        <span className="tw-img-skeleton" aria-hidden="true" />
      </span>
    )
  if (state.error || !state.url)
    return (
      <span className="tw-image-state bad" role="img" aria-label={alt + ' 加载失败'}>
        图片加载失败
      </span>
    )
  return (
    <img
      src={state.url}
      alt={alt}
      draggable={false}
      className={className}
      style={{ objectFit: contain ? 'contain' : 'cover' }}
    />
  )
}

export function Base64Image({
  image,
  alt,
  className = '',
}: {
  image: string
  alt: string
  className?: string
}) {
  return (
    <img
      src={'data:image/png;base64,' + image}
      alt={alt}
      draggable={false}
      className={className}
      style={{ objectFit: 'contain' }}
    />
  )
}

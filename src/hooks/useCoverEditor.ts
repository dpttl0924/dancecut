import { useEffect, useState } from 'react'
import { captureCover, type CoverFormat } from '../lib/cover'
import { downloadBlob } from '../lib/export'
import { playbackClock } from '../lib/playbackClock'
import { drawCover, type CoverComposition } from '../lib/coverComposition'

async function readImage(blob: Blob) {
  const url = URL.createObjectURL(blob)
  try {
    const image = new Image(); image.src = url; await image.decode(); return image
  } finally { URL.revokeObjectURL(url) }
}

// 只保留這次開啟網頁的草稿，回首頁切換工具時仍可接著編輯。
let draft = { base: null as HTMLImageElement | null, image: null as HTMLImageElement | null, position: { x: 0.58, y: 0.08, width: 0.35 }, opacity: 1, title: '', format: 'jpeg' as CoverFormat, atMs: 0 }

export function useCoverEditor(enabled = true) {
  const [base, setBase] = useState(draft.base)
  const [image, setImage] = useState(draft.image)
  const [position, setPosition] = useState(draft.position)
  const [opacity, setOpacity] = useState(draft.opacity)
  const [title, setTitle] = useState(draft.title)
  const [format, setFormat] = useState<CoverFormat>(draft.format)
  const [atMs, setAtMs] = useState(draft.atMs)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const composition: CoverComposition = { base, image, ...position, opacity, title }
  useEffect(() => {
    if (enabled) draft = { base, image, position, opacity, title, format, atMs }
  }, [enabled, base, image, position, opacity, title, format, atMs])
  const capture = async () => {
    setBusy(true); setError('')
    try {
      const time = playbackClock.currentMs
      const result = await captureCover({ atMs: time, format: 'png' })
      setBase(await readImage(result.blob)); setAtMs(time); return true
    } catch (err) { setError(err instanceof Error ? err.message : '擷取失敗'); return false }
    finally { setBusy(false) }
  }
  const upload = async (file?: File) => {
    if (!file) return
    setBusy(true); setError('')
    try { setImage(await readImage(file)); setPosition({ x: 0.58, y: 0.08, width: 0.35 }) }
    catch { setError('無法讀取圖片，請試試 JPG、PNG 或 WebP。') }
    finally { setBusy(false) }
  }
  const save = async () => {
    if (!base) return
    setBusy(true); setError('')
    try {
      const canvas = document.createElement('canvas')
      canvas.width = base.naturalWidth; canvas.height = base.naturalHeight
      const ctx = canvas.getContext('2d')
      if (!ctx) throw new Error('無法建立圖片')
      drawCover(ctx, composition)
      const blob = await new Promise<Blob | null>(r => canvas.toBlob(r, `image/${format}`, 0.94))
      if (!blob) throw new Error('圖片編碼失敗')
      downloadBlob(blob, `countoff-cover-${Date.now()}.${format === 'jpeg' ? 'jpg' : 'png'}`)
    } catch (err) { setError(err instanceof Error ? err.message : '下載失敗') }
    finally { setBusy(false) }
  }
  return { composition, setPosition, setOpacity, setTitle, format, setFormat, atMs, busy, error, capture, upload, save, removeImage: () => setImage(null) }
}
export type CoverEditor = ReturnType<typeof useCoverEditor>


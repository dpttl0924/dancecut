import { renderFrame, type FrameSources } from './renderer'
import { projectToContent } from './timeline'
import { timelineMap, useProject } from '../store/useProject'
import { playbackClock } from './playbackClock'
import { ASPECT_SIZES, isAudioOnly, type Clip, type ClipId } from './types'

/**
 * 封面:把專案時間軸上的某一格畫成一張圖。
 *
 * 不直接畫畫面上的 `<video>`:預覽可能正在用 540p 的代理檔,而且播放中那一格
 * 隨時在變。改成另外開一支隱藏的 `<video>` 讀**原檔**、seek 到那一格再畫,
 * 畫質跟匯出影片一致,也完全不碰預覽的播放狀態。
 *
 * 只取一格,所以 frameSource.ts 提到「seek 每格 12ms 太慢」在這裡不是問題。
 */

export type CoverFormat = 'jpeg' | 'png'

export interface CoverResult {
  blob: Blob
  extension: string
  width: number
  height: number
}

export async function captureCover(
  opts: { atMs?: number; format?: CoverFormat; quality?: number } = {},
): Promise<CoverResult> {
  const { format = 'jpeg', quality = 0.92 } = opts
  const state = useProject.getState()
  if (state.durationMs <= 0) throw new Error('還沒有載入影片')

  // store 的 currentMs 是 10Hz 節流鏡像,暫停時沒差,但播放中按下去會差好幾格
  const currentMs = opts.atMs ?? playbackClock.currentMs
  const map = timelineMap(state)
  const contentMs = projectToContent(currentMs, map)

  const loaded = await Promise.all(
    (['a', 'b'] as ClipId[]).map((id) => loadFrame(state.clips[id], contentMs)),
  )
  try {
    const sources: FrameSources = { a: loaded[0]?.video ?? null, b: loaded[1]?.video ?? null }

    const size = ASPECT_SIZES[state.aspect]
    const canvas = document.createElement('canvas')
    canvas.width = size.w
    canvas.height = size.h
    const ctx = canvas.getContext('2d', { alpha: false })
    if (!ctx) throw new Error('無法建立 canvas')
    renderFrame(ctx, { ...state, currentMs, map }, sources)

    const mime = format === 'png' ? 'image/png' : 'image/jpeg'
    const blob = await new Promise<Blob | null>((r) => canvas.toBlob(r, mime, quality))
    if (!blob) throw new Error('圖片編碼失敗')
    return {
      blob,
      extension: format === 'png' ? 'png' : 'jpg',
      width: size.w,
      height: size.h,
    }
  } finally {
    for (const l of loaded) l?.dispose()
  }
}

interface LoadedFrame {
  video: HTMLVideoElement
  dispose: () => void
}

/**
 * 開一支只為了取一格的 `<video>`。這一格不在這段影片的範圍內就回傳 null,
 * 跟 renderer 的「還沒輪到就不畫」一致。
 */
async function loadFrame(clip: Clip | null, contentMs: number): Promise<LoadedFrame | null> {
  if (!clip || isAudioOnly(clip)) return null
  const localMs = contentMs - clip.offsetMs
  if (localMs < 0 || localMs > clip.durationMs) return null

  const video = document.createElement('video')
  video.muted = true
  video.playsInline = true
  video.preload = 'auto'
  const dispose = () => {
    video.removeAttribute('src')
    video.load()
  }

  try {
    video.src = clip.url
    await waitFor(video, 'loadeddata', () => video.readyState >= 2)
    // 剛好落在最後一格之後的話,seek 到片尾會拿不到畫面,往回退一點
    const targetSec = Math.min(localMs, clip.durationMs - 1) / 1000
    video.currentTime = Math.max(0, targetSec)
    await waitFor(video, 'seeked', () => !video.seeking && video.readyState >= 2)
    return { video, dispose }
  } catch (err) {
    dispose()
    throw err
  }
}

function waitFor(video: HTMLVideoElement, event: string, ready: () => boolean) {
  return new Promise<void>((resolve, reject) => {
    if (ready()) return resolve()
    const cleanup = () => {
      clearTimeout(timer)
      video.removeEventListener(event, onEvent)
      video.removeEventListener('error', onError)
    }
    const onEvent = () => {
      cleanup()
      resolve()
    }
    const onError = () => {
      cleanup()
      reject(new Error('讀取原始影片失敗'))
    }
    const timer = setTimeout(() => {
      cleanup()
      reject(new Error('讀取原始影片逾時'))
    }, 15_000)
    video.addEventListener(event, onEvent)
    video.addEventListener('error', onError)
  })
}

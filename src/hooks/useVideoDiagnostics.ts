import { useEffect } from 'react'
import { describeMediaError, diag } from '../lib/diagLog'
import { useProject } from '../store/useProject'
import type { ClipId } from '../lib/types'
import type { VideoRefs } from './usePlaybackEngine'

/** 每秒掉超過這麼多幀才記。偶爾掉一兩幀是正常的,記了只會洗版 */
const DROPPED_PER_SEC_WARN = 3
/** 緩衝短於這個就不記結束時間,只算是 seek 後的正常載入 */
const WAIT_REPORT_MS = 150

/**
 * 監聽兩支 video 元素的載入、緩衝、錯誤事件,以及每秒的掉幀數,寫進診斷紀錄。
 *
 * video 元素會隨著換素材重新掛載,所以每秒檢查一次 refs,遇到新元素才掛監聽器。
 */
export function useVideoDiagnostics(refs: VideoRefs) {
  useEffect(() => {
    const attached = new Map<ClipId, { el: HTMLVideoElement; detach: () => void }>()
    const frames = new Map<HTMLVideoElement, { total: number; dropped: number }>()

    const label = (id: ClipId, el: HTMLVideoElement) => {
      const clip = useProject.getState().clips[id]
      const kind = clip?.previewUrl && el.currentSrc === clip.previewUrl ? '預覽版' : '原檔'
      return `影片 ${id.toUpperCase()}(${kind})`
    }

    const attach = (id: ClipId, el: HTMLVideoElement) => {
      let waitStart = 0
      const on = {
        error: () => diag.error(label(id, el), describeMediaError(el)),
        loadedmetadata: () =>
          diag.info(
            label(id, el),
            `已載入 ${el.videoWidth}×${el.videoHeight},${el.duration.toFixed(1)}s`,
          ),
        waiting: () => {
          if (waitStart) return
          waitStart = performance.now()
          if (useProject.getState().playing) {
            diag.warn(label(id, el), `播放中等待資料(解碼或讀檔跟不上),位置 ${el.currentTime.toFixed(2)}s`)
          }
        },
        playing: () => {
          if (!waitStart) return
          const waited = performance.now() - waitStart
          waitStart = 0
          if (waited >= WAIT_REPORT_MS && useProject.getState().playing) {
            diag.warn(label(id, el), `卡了 ${Math.round(waited)}ms 才恢復播放`)
          }
        },
        canplay: () => {
          // 暫停狀態下 seek 完不會有 playing 事件,用 canplay 收尾
          if (el.paused) waitStart = 0
        },
        stalled: () => {
          if (!el.paused) diag.warn(label(id, el), '讀取資料停滯(stalled)')
        },
      }
      for (const [type, fn] of Object.entries(on)) el.addEventListener(type, fn)
      // 掛上去之前可能就已經出錯了
      if (el.error) on.error()
      else if (el.readyState >= 1) on.loadedmetadata()
      return () => {
        for (const [type, fn] of Object.entries(on)) el.removeEventListener(type, fn)
      }
    }

    const check = () => {
      for (const id of ['a', 'b'] as ClipId[]) {
        const el = refs[id].current
        const cur = attached.get(id)
        if (cur?.el !== el) {
          cur?.detach()
          attached.delete(id)
          if (el) attached.set(id, { el, detach: attach(id, el) })
        }
        if (!el || typeof el.getVideoPlaybackQuality !== 'function') continue

        const q = el.getVideoPlaybackQuality()
        const prev = frames.get(el)
        frames.set(el, { total: q.totalVideoFrames, dropped: q.droppedVideoFrames })
        // 換來源時計數會歸零,這種情況跳過一輪
        if (!prev || q.totalVideoFrames < prev.total) continue
        const dropped = q.droppedVideoFrames - prev.dropped
        const total = q.totalVideoFrames - prev.total
        if (!el.paused && dropped >= DROPPED_PER_SEC_WARN && document.visibilityState === 'visible') {
          diag.warn(
            label(id, el),
            `掉幀 ${dropped}/${total} 幀(這一秒),${el.videoWidth}×${el.videoHeight} 解碼吃力`,
          )
        }
      }
    }

    check()
    const timer = setInterval(check, 1000)
    return () => {
      clearInterval(timer)
      for (const { detach } of attached.values()) detach()
    }
  }, [refs])
}

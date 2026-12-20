import {
  ALL_FORMATS,
  BlobSource,
  CanvasSink,
  Input,
  type InputVideoTrack,
  type WrappedCanvas,
} from 'mediabunny'

/**
 * 從輸入檔案依序取出影格,連同它自己的時間戳與長度。
 *
 * 這是換掉 MediaRecorder 的關鍵。原本的做法是即時播放 `<video>` 再擷取畫面,
 * 所以匯出時間必然等於影片長度。
 *
 * 另一個看似簡單的做法是 seek `<video>` 再 drawImage,但實測每格要 12.27ms ——
 * 一支 3 分鐘影片 66 秒,而匯出要同時取兩支,加起來跟即時錄製差不多,不划算。
 *
 * 用 `canvases()` 而不是 `canvasesAtTimestamps()`:後者是給**稀疏**存取用的
 * (「我要第 3.2 秒那一張」),而匯出是從頭讀到尾的循序存取,mediabunny 文件
 * 明講這種情況要用 `canvases()`。更重要的是回傳值帶著影格**自己的** timestamp
 * 與 duration —— 有這個才能照素材原本的節奏排合成時間軸,而不是反過來
 * 先決定一個固定格率、再去把素材硬塞進去(那就是卡頓的來源)。
 */

export interface FrameSource {
  /** 依序取得下一張影格,附帶它在素材時間軸上的位置。沒有了就回傳 null。 */
  next(): Promise<WrappedCanvas | null>
  dispose(): Promise<void>
}

/** 純音檔沒有視訊軌,取影格永遠回傳 null —— 由呼叫端畫佔位畫面 */
const EMPTY_SOURCE: FrameSource = {
  next: async () => null,
  dispose: async () => {},
}

export async function openInput(blob: Blob): Promise<Input> {
  return new Input({ formats: ALL_FORMATS, source: new BlobSource(blob) })
}

/**
 * 建立一個影格來源,產出 `[startSec, endSec)` 這段的每一張影格。
 *
 * 起點會回頭包含**覆蓋** startSec 的那一張(也就是最後一張時間戳 ≤ startSec 的),
 * 不是第一張時間戳 ≥ startSec 的 —— 從影片中間剪起時,起點通常落在某一格中間,
 * 少了這張的話開頭會空一格。
 */
export async function createFrameSource(
  blob: Blob,
  startSec: number,
  endSec: number,
  /** 解碼後最長邊最多要幾 px。不給 = 原尺寸 */
  maxLongSide?: number,
): Promise<FrameSource> {
  if (!(endSec > startSec)) return EMPTY_SOURCE

  const input = await openInput(blob)
  let track: InputVideoTrack | null = null
  try {
    track = await input.getPrimaryVideoTrack()
  } catch {
    track = null
  }
  // 沒有視訊軌(純音檔),或這個瀏覽器解不開這條軌
  if (!track || !(await track.canDecode().catch(() => false))) {
    return EMPTY_SOURCE
  }

  /*
    兩個省記憶體的設定,在 iPad 上差很多:

    縮圖:4K 素材放進 1080 寬的直式輸出,其中一格只佔一半寬 —— 原尺寸的畫布
    每張 33MB,大部分像素最後都被 drawImage 縮掉。直接解成需要的大小。
    裁切是 0..1 的比例、layout 從來源現量尺寸,所以來源變小不影響畫面位置。

    畫布池:不給 poolSize 的話每一格都 new 一張畫布,用完等 GC。
    composeTimeline 每支素材同時拿著兩張(正在顯示的與下一張),3 張剛好不會被覆寫到。
  */
  const longSide = Math.max(track.displayWidth, track.displayHeight)
  const shrink = maxLongSide && longSide > maxLongSide ? maxLongSide / longSide : 1
  const sink = new CanvasSink(track, {
    poolSize: 3,
    ...(shrink < 1
      ? {
          width: Math.max(2, Math.round((track.displayWidth * shrink) / 2) * 2),
          height: Math.max(2, Math.round((track.displayHeight * shrink) / 2) * 2),
          fit: 'fill' as const,
        }
      : {}),
  })
  const iterator = sink.canvases(startSec, endSec)

  return {
    next: async () => {
      const { value, done } = await iterator.next()
      return done ? null : (value ?? null)
    },
    dispose: async () => {
      await iterator.return?.(undefined)
    },
  }
}

/** 等 seek 完成最多這麼久,超過就當作播放器卡死 */
const SEEK_TIMEOUT_MS = 5000

/**
 * 用 `<video>` 逐格 seek 取畫面的影格來源。
 *
 * 只給「WebCodecs 解不開、但播放器播得動」的那一支用(例如某些瀏覽器的 HEVC):
 * 以前只要有一支解不開,整個匯出就退回即時錄製,另一支也被拖下水。
 * 現在只有那一支走比較慢的 seek,另一支照樣離線解碼。
 *
 * 用固定步長(素材格率)取樣,時間戳是取樣點本身。
 * 太慢的話由呼叫端判斷(見 videoExport 的 ELEMENT_SLOW_FACTOR)再退回即時錄製。
 */
export async function createElementFrameSource(
  url: string,
  startSec: number,
  endSec: number,
  fps: number,
  maxLongSide?: number,
): Promise<FrameSource> {
  if (!(endSec > startSec)) return EMPTY_SOURCE

  const video = document.createElement('video')
  // iOS 不會替不在畫面上的 <video> 解碼出畫面,要放進 DOM(同 capture.ts)
  Object.assign(video.style, {
    position: 'fixed',
    left: '0',
    bottom: '0',
    width: '2px',
    height: '2px',
    opacity: '0.01',
    pointerEvents: 'none',
  })
  video.muted = true
  video.playsInline = true
  video.preload = 'auto'
  video.src = url
  document.body.appendChild(video)

  const dispose = async () => {
    video.removeAttribute('src')
    video.load()
    video.remove()
  }

  try {
    await new Promise<void>((resolve, reject) => {
      video.onloadeddata = () => resolve()
      video.onerror = () => reject(new Error('播放器也打不開這支影片'))
    })
  } catch (err) {
    await dispose()
    throw err
  }

  const longSide = Math.max(video.videoWidth, video.videoHeight)
  const shrink = maxLongSide && longSide > maxLongSide ? maxLongSide / longSide : 1
  const width = Math.max(2, Math.round(video.videoWidth * shrink))
  const height = Math.max(2, Math.round(video.videoHeight * shrink))
  // 跟 CanvasSink 一樣用 3 張輪流:composeTimeline 同時拿著兩張
  const pool = Array.from({ length: 3 }, () => {
    const c = document.createElement('canvas')
    c.width = width
    c.height = height
    return c
  })
  let poolIndex = 0

  const step = 1 / Math.max(1, fps)
  let index = 0

  const seekTo = (t: number) =>
    new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('播放器 seek 逾時')), SEEK_TIMEOUT_MS)
      // seeked 之後 drawImage 拿到的就是新位置的畫面。
      // 不再等 requestVideoFrameCallback:暫停中 seek 時它不一定會觸發
      // (實測藏在角落的元素完全不觸發),每格白等逾時,慢了將近三倍。
      video.onseeked = () => {
        clearTimeout(timer)
        resolve()
      }
      video.currentTime = t
    })

  return {
    next: async () => {
      const t = startSec + index * step
      if (t >= endSec) return null
      index++
      // 取在這一格的中間,避免落在格與格的邊界上拿到前一格
      await seekTo(Math.min(t + step / 2, Math.max(0, video.duration - 0.001)))
      const canvas = pool[poolIndex]
      poolIndex = (poolIndex + 1) % pool.length
      canvas.getContext('2d')!.drawImage(video, 0, 0, width, height)
      return { canvas, timestamp: t, duration: step }
    },
    dispose,
  }
}

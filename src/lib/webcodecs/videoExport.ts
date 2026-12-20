import {
  AudioBufferSource,
  CanvasSource,
  StreamTarget,
  Mp4OutputFormat,
  Output,
  QUALITY_HIGH,
  WebMOutputFormat,
} from 'mediabunny'
import {
  detectCapabilities,
  type CodecChoice,
  type OutputContainer,
} from './capabilities'
import { createElementFrameSource, createFrameSource, type FrameSource } from './frameSource'
import { composeTimeline, type CompositeTrack } from './composite'
import { probeDecodability, summariseBlockers, summariseRates } from './decodeProbe'
import { renderFrame } from '../renderer'
import { projectToContent } from '../timeline'
import { renderMixedAudio } from '../audioExport'
import { playRange, timelineMap, useProject } from '../../store/useProject'
import { ASPECT_SIZES, isAudioOnly, type ClipId } from '../types'
import { DEFAULT_FPS } from '../frameRate'
import { BlobWriter } from '../blobWriter'

/**
 * WebCodecs 匯出。
 *
 * 與 MediaRecorder 版本最大的差別是**不必即時播放**:
 * 影格直接從檔案解碼出來,想跑多快就多快,不再是「3 分鐘的影片等 3 分鐘」。
 * 也不需要一直開著畫面 —— 切到別的 App 或鎖螢幕都不影響。
 *
 * 合成的部分完全重用 `renderFrame()`,跟預覽與 MediaRecorder 走同一份幾何,
 * 所以三條路徑畫出來的東西一致。
 *
 * 輸出的時間軸由兩支素材自己的影格時刻決定(見 composite.ts),不是固定格率。
 */

export interface WebCodecsExportResult {
  blob: Blob
  extension: string
  /** 實際花的時間,用來跟即時錄製比較 */
  elapsedMs: number
  /** 合成出幾格 */
  frames: number
  /** 每支素材實際用掉幾張來源影格 */
  sourceFrames: Record<ClipId, number>
  choice: CodecChoice
  /** 平均格率 —— 輸出是可變格率,所以只有平均值有意義 */
  avgFps: number
  /** 素材格率的說明,沒什麼好講的時候是 null */
  note: string | null
  /** 某支素材的聲音沒放進去等問題。匯出還是成功了,但使用者一定要知道 */
  warnings: string[]
}

export interface WebCodecsExportOptions {
  /** 相對於專案解析度的縮放 */
  scale?: number
  onProgress?: (ratio: number) => void
  signal?: AbortSignal
}

export class WebCodecsUnavailableError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'WebCodecsUnavailableError'
  }
}

const makeEven = (n: number) => Math.max(2, Math.round(n / 2) * 2)

/**
 * 有素材走播放器逐格 seek 時,跑了這麼久就估一下總耗時。
 * 估出來比即時錄製(≈ 輸出長度)的這個倍數還慢,就放棄改走即時錄製。
 */
const ELEMENT_PROBE_SEC = 6
const ELEMENT_SLOW_FACTOR = 1.2

/**
 * WebM 用 `WebMOutputFormat` 而不是 `MkvOutputFormat`。
 *
 * WebM 是 Matroska 的子集,兩者共用容器結構,所以 Mkv 寫出來的東西「看起來」也能播,
 * 但檔案被標成 .webm / video/webm 之後,嚴格檢查 DocType 的播放器會直接拒絕。
 *
 * 放在這裡而不是 capabilities.ts:封裝器很大,而且只有真的要輸出檔案時才需要。
 */
export function outputFormatFor(container: OutputContainer) {
  return container === 'mp4' ? new Mp4OutputFormat() : new WebMOutputFormat()
}

export async function exportWithWebCodecs(
  opts: WebCodecsExportOptions = {},
): Promise<WebCodecsExportResult> {
  const { scale = 1, onProgress, signal } = opts
  const caps = await detectCapabilities()
  if (!caps.choice) {
    throw new WebCodecsUnavailableError(
      caps.hasWebCodecs
        ? '這個瀏覽器的 WebCodecs 沒有可用的視訊編碼器'
        : '這個瀏覽器不支援 WebCodecs',
    )
  }

  const state = useProject.getState()
  const range = playRange(state)
  if (range.durationMs <= 0) throw new Error('輸出範圍是空的')

  const size = ASPECT_SIZES[state.aspect]
  const map = timelineMap(state)

  const canvas = document.createElement('canvas')
  canvas.width = makeEven(size.w * scale)
  canvas.height = makeEven(size.h * scale)
  const ctx = canvas.getContext('2d', { alpha: false })
  if (!ctx) throw new Error('無法建立 canvas context')

  const started = performance.now()

  // 先把素材讀進來檢查,再開始編碼。
  //
  // 順序很重要:一旦 output.start() 之後才炸,使用者已經等了一段時間,
  // 而且只會拿到一句沒有資訊的「Decoding error」;先檢查的話退回即時錄製
  // 幾乎是瞬間的,而且說得出是哪一支、什麼編碼。
  const blobs: Partial<Record<ClipId, Blob>> = {}
  const probes = []
  for (const id of ['a', 'b'] as ClipId[]) {
    const clip = state.clips[id]
    if (!clip || isAudioOnly(clip)) continue
    const blob = await fetch(clip.url).then((r) => r.blob())
    blobs[id] = blob
    probes.push(await probeDecodability(id, blob))
  }

  /*
    WebCodecs 解不開的素材,改用播放器逐格 seek 取畫面,另一支照樣離線解碼。
    能走到匯出這一步,代表播放器本來就播得動它(載入時就檢查過了)。
    兩支都解不開的話就沒有快的那一支可以撐場,直接走即時錄製比較快。
  */
  const blockedIds = new Set(probes.filter((p) => !p.decodable).map((p) => p.id))
  if (blockedIds.size > 0 && blockedIds.size === probes.length) {
    throw new WebCodecsUnavailableError(summariseBlockers(probes) ?? '素材無法解碼')
  }
  const blockedNote = summariseBlockers(probes)

  /*
    順手把量到的格率寫回素材。

    這裡讀到的值來自容器裡的封包時間戳,比載入時用 requestVideoFrameCallback
    實測的更可靠 —— 而且在沒有 rVFC 的瀏覽器上,那條路根本量不出東西。
    寫回去之後,逐幀步進的步長在第一次匯出後就自動校正了。

    只在還停在預設值時覆蓋:使用者自己在面板選過的,不該被默默改掉。
    放在編碼開始前,所以就算後面失敗了,這個校正仍然留得住。
  */
  for (const probe of probes) {
    if (!probe.fps) continue
    const clip = useProject.getState().clips[probe.id]
    if (clip && clip.fps === DEFAULT_FPS) useProject.getState().setFps(probe.id, probe.fps)
  }

  // 要解碼的內容區間。範圍的起訖是專案時間,素材吃的是內容時間。
  const contentStartMs = projectToContent(range.startMs, map)
  const contentEndMs = projectToContent(range.endMs, map)

  // 成品分段寫成 Blob,不整個放在記憶體裡(見 blobWriter.ts)
  const writer = new BlobWriter()
  const output = new Output({
    format: outputFormatFor(caps.choice.container),
    target: new StreamTarget(writer.stream(), { chunked: true, chunkSize: 4 * 1024 * 1024 }),
  })

  const videoSource = new CanvasSource(canvas, {
    codec: caps.choice.video,
    bitrate: QUALITY_HIGH,
  })
  // 刻意不給 frameRate:mediabunny 會用它把每一格的時間戳吸附回固定格率,
  // 那正好抵消掉這條路徑的重點(見 composite.ts)。
  output.addVideoTrack(videoSource)

  // 音訊直接沿用既有的離線混音 —— 它已經處理好偏移、音量與預備拍的節拍器
  const warnings: string[] = []
  const mixed = caps.choice.audio
    ? await renderMixedAudio({ onWarning: (m) => warnings.push(m) })
    : null
  if (mixed && caps.choice.audio) {
    const audioSource = new AudioBufferSource({
      codec: caps.choice.audio,
      bitrate: QUALITY_HIGH,
    })
    output.addAudioTrack(audioSource)
    await output.start()
    await audioSource.add(mixed)
    audioSource.close()
  } else {
    await output.start()
  }

  const tracks: CompositeTrack[] = []
  const sources: FrameSource[] = []
  let frames = 0

  try {
    for (const id of ['a', 'b'] as ClipId[]) {
      const clip = state.clips[id]
      const blob = blobs[id]
      if (!clip || isAudioOnly(clip) || !blob) continue
      // 最多需要多少像素:整張輸出的長邊,再乘上使用者放大與裁切的倍數。
      // 寬鬆估計(沒扣掉分割後格子只佔一半),寧可多解一點也不要糊
      const crop = clip.crop ?? { w: 1, h: 1 }
      const zoom = Math.max(1, clip.transform.scale) / Math.max(0.05, Math.min(crop.w, crop.h))
      const fromSec = Math.max(0, contentStartMs - clip.offsetMs) / 1000
      const toSec = Math.min(clip.durationMs, contentEndMs - clip.offsetMs) / 1000
      const maxLong = Math.ceil(Math.max(canvas.width, canvas.height) * zoom)
      const source = blockedIds.has(id)
        ? await createElementFrameSource(clip.url, fromSec, toSec, clip.fps || DEFAULT_FPS, maxLong)
        : await createFrameSource(blob, fromSec, toSec, maxLong)
      sources.push(source)
      tracks.push({ id, clip, source, used: 0 })
    }

    const loopStart = performance.now()
    let checkedSpeed = blockedIds.size === 0
    for await (const frame of composeTimeline(tracks, map, range.startMs, range.endMs)) {
      if (signal?.aborted) throw new Error('已取消')

      if (!checkedSpeed) {
        const elapsedSec = (performance.now() - loopStart) / 1000
        const done = (frame.atMs - range.startMs) / range.durationMs
        if (elapsedSec >= ELEMENT_PROBE_SEC) {
          checkedSpeed = true
          if (done <= 0 || elapsedSec / done > (range.durationMs / 1000) * ELEMENT_SLOW_FACTOR) {
            throw new WebCodecsUnavailableError(`${blockedNote}。逐格取畫面太慢`)
          }
        }
      }

      ctx.save()
      ctx.scale(canvas.width / size.w, canvas.height / size.h)
      renderFrame(ctx, { ...state, currentMs: frame.atMs, map }, frame.sources)
      ctx.restore()

      await videoSource.add(
        (frame.atMs - range.startMs) / 1000,
        frame.durationMs / 1000,
      )
      frames++
      if (frames % 10 === 0) {
        onProgress?.((frame.atMs - range.startMs) / range.durationMs)
      }
    }
  } catch (err) {
    void output.cancel()
    throw err
  } finally {
    for (const source of sources) await source.dispose()
  }

  videoSource.close()
  await output.finalize()
  onProgress?.(1)

  if (writer.size === 0) throw new Error('匯出沒有產生資料')

  const sourceFrames: Record<ClipId, number> = { a: 0, b: 0 }
  for (const track of tracks) sourceFrames[track.id] = track.used

  return {
    blob: writer.toBlob(caps.choice.mimeType),
    extension: caps.choice.extension,
    elapsedMs: Math.round(performance.now() - started),
    frames,
    sourceFrames,
    choice: caps.choice,
    avgFps: Math.round((frames / (range.durationMs / 1000)) * 10) / 10,
    note: [summariseRates(probes)?.replace(/。$/, ''), blockedNote && `${blockedNote},這支改用播放器逐格取畫面`]
      .filter(Boolean)
      .join('。') || null,
    warnings,
  }
}

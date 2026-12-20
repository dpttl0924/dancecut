import { create } from 'zustand'
import { alignAnalyses, analyzeAudio } from '../lib/audio'
import { projectDuration } from '../lib/layout'
import { playbackClock } from '../lib/playbackClock'
import { DEFAULT_FPS, measureClipFps } from '../lib/frameRate'
import { projectToContent, type TimelineMap } from '../lib/timeline'
import { describeLoadFailure } from '../lib/mediaSupport'
import { describeError, diag } from '../lib/diagLog'
import { needsProxy } from '../lib/proxyPolicy'
import { loadCachedProxy, proxyCacheKey, saveCachedProxy } from '../lib/proxyCache'
import { MAX_BPM, MIN_BPM, MIN_CONFIDENCE, detectTempo, type TempoEstimate } from '../lib/tempo'
import {
  ASPECT_SIZES,
  DEFAULT_TRANSFORM,
  MAX_CLIP_SCALE,
  MIN_CLIP_SCALE,
  type Annotation,
  type AspectRatio,
  type BlendMode,
  type Clip,
  type ClipId,
  type ClipTransform,
  type CompareMode,
  type CropRect,
} from '../lib/types'

export type AlignStatus = 'idle' | 'running' | 'done' | 'warn' | 'error'

interface AlignState {
  status: AlignStatus
  message: string
  /** 分數接近的另一個候選偏移量(ms),沒有就是 null */
  alternativeLagMs: number | null
}

const IDLE_ALIGN: AlignState = { status: 'idle', message: '', alternativeLagMs: null }

export type ProxyStatus = 'none' | 'queued' | 'running' | 'ready' | 'skipped' | 'error'

export interface ProxyState {
  status: ProxyStatus
  /** 0..1,只有 running 時有意義 */
  progress: number
  /** error 時的原因,可以直接顯示 */
  message: string
}

const NO_PROXY: ProxyState = { status: 'none', progress: 0, message: '' }

/**
 * 代理檔一次只轉一支。兩支同時轉等於同時解兩支 4K 再編兩次,
 * 正是這個功能要解決的負擔,而且轉檔期間預覽還在用原檔播。
 */
let proxyQueue: Promise<void> = Promise.resolve()

/**
 * 進行中的音訊分析。代理檔要等它們全部結束才開始轉:
 * 兩者都在解同一支大檔案,同時跑的話互搶解碼器與 I/O,iPad 上兩邊都變很慢。
 * 音訊分析比較短、而且自動對齊要靠它,所以讓它先。
 */
const analysesInFlight = new Set<Promise<unknown>>()

async function waitForAnalyses() {
  while (analysesInFlight.size > 0) await Promise.allSettled([...analysesInFlight])
}
const proxyAborts = new Map<string, AbortController>()

function cancelProxy(clip: Clip | null) {
  if (clip) {
    proxyAborts.get(clip.url)?.abort()
    proxyAborts.delete(clip.url)
  }
  if (clip?.previewUrl) URL.revokeObjectURL(clip.previewUrl)
}

/** score 低於這個值,兩段音訊大概不是同一首歌 */
const MIN_SCORE = 0.4

interface ProjectState {
  clips: Record<ClipId, Clip | null>
  aspect: AspectRatio
  mode: CompareMode
  /** overlay 模式下上層(B)的不透明度 */
  opacity: number
  blend: BlendMode
  /** wipe 模式的分割線位置 0..1 */
  wipe: number
  annotations: Annotation[]
  selectedAnnotation: string | null
  /** 目前用手勢直接調整的是哪一段影片。null = 手勢關閉,讓頁面正常捲動。 */
  adjustTarget: ClipId | null
  /** 正在拉裁切框的是哪一支。與 adjustTarget 互斥。 */
  cropTarget: ClipId | null

  currentMs: number
  durationMs: number
  /**
   * 要播放與匯出的區間,設在專案時間軸上、兩支影片一起套用。
   *
   * 早期版本是每支影片各自設 in/out,結果很難用:裁掉 A 的頭之後,
   * 為了不破壞對齊必須把 A 往後推同樣的時間,於是前面多出一段 A 只有靜止畫格的死區,
   * 而且專案根本沒變短 —— 裁了等於沒裁。
   *
   * 改成專案層級之後,對齊自動不受影響(兩邊的相對位置沒動過),
   * 沒有死區,專案也真的變短。
   */
  rangeInMs: number
  /** null = 一直到專案結尾。這樣之後載入更長的影片時範圍會自動延伸。 */
  rangeOutMs: number | null
  /**
   * 待處理的切點:按下「切開」之後、還沒選邊刪掉的中間狀態。
   *
   * 「設起點/設訖點」對使用者來說是編輯器思維 —— 要先在腦中把範圍想清楚才知道要按哪個。
   * 「切一刀,然後刪掉不要的那半」不用想,看著畫面做就好。
   * 兩者的底層資料完全一樣:在 T 切開刪左邊 = rangeIn 設為 T,刪右邊 = rangeOut 設為 T。
   */
  splitAtMs: number | null
  /** 上一次剪輯前的範圍。刪東西一定要能反悔。 */
  previousRange: { inMs: number; outMs: number | null } | null

  /**
   * 開頭的節拍器預備拍。
   *
   * 相位是重點:最後一聲 click 要剛好落在歌曲第一個重拍的前一拍。
   * 只是「在開頭插 N 拍節拍器」而不管相位的話,會跟歌整個錯開,這功能就廢了。
   */
  countIn: CountIn
  /** 音訊測速的結果。null = 還沒測或測不出來。 */
  tempo: TempoEstimate | null
  tempoStatus: 'idle' | 'running' | 'ok' | 'weak' | 'error'
  tempoMessage: string
  playing: boolean
  rate: number

  align: AlignState
  /** 載入中的階段文字。手機上讀大影片要好幾秒,沒有回饋看起來就像當掉了。 */
  loading: { id: ClipId; stage: string } | null
  /**
   * 這台裝置同時解碼兩支影片時追不上。
   *
   * 沒有這個提示的話,使用者只會看到其中一支一直卡,卻不知道是裝置能力的問題,
   * 也不知道換小一點的影片就會好。
   */
  syncStrained: boolean
  /** 每支素材的預覽代理檔進度 */
  proxy: Record<ClipId, ProxyState>
  /**
   * 暫時讓預覽改回原檔。即時錄製的匯出是直接錄畫面上的 `<video>`,
   * 那時候一定要是原檔,否則會錄出 540p 的影片。
   */
  previewOriginal: boolean
  setPreviewOriginal: (v: boolean) => void

  loadClip: (id: ClipId, file: File) => Promise<void>
  removeClip: (id: ClipId) => void
  setAspect: (aspect: AspectRatio) => void
  setMode: (mode: CompareMode) => void
  setAdjustTarget: (id: ClipId | null) => void
  setOpacity: (v: number) => void
  setBlend: (v: BlendMode) => void
  setWipe: (v: number) => void
  setCropTarget: (id: ClipId | null) => void
  /** null = 還原成完整畫面 */
  setCrop: (id: ClipId, crop: CropRect | null) => void
  setTransform: (id: ClipId, patch: Partial<ClipTransform>) => void
  resetTransform: (id: ClipId) => void
  toggleMirror: (id: ClipId) => void
  /** 以格子中心為基準縮放。factor > 1 放大,< 1 縮小。 */
  zoomClip: (id: ClipId, factor: number) => void
  setOffset: (id: ClipId, ms: number) => void
  nudgeOffset: (id: ClipId, deltaMs: number) => void
  detectTempoFromAudio: () => void
  setCountIn: (patch: Partial<CountIn>) => void
  setSyncStrained: (v: boolean) => void

  splitAtPlayhead: () => void
  cancelSplit: () => void
  deleteSegment: (side: 'left' | 'right') => void
  undoTrim: () => void
  clearRange: () => void
  setVolume: (id: ClipId, v: number) => void
  setFps: (id: ClipId, fps: number) => void

  seek: (ms: number) => void
  setPlaying: (v: boolean) => void
  togglePlay: () => void
  setRate: (v: number) => void
  stepFrame: (dir: 1 | -1) => void

  addAnnotation: () => void
  updateAnnotation: (id: string, patch: Partial<Annotation>) => void
  removeAnnotation: (id: string) => void
  selectAnnotation: (id: string | null) => void

  autoAlign: () => void
  /** 依照「offsetB - offsetA = lagMs」設定兩段影片的偏移 */
  applyLag: (lagMs: number) => void
}

/**
 * 讀取檔案的長度與畫面尺寸。純音檔也是走同一個函式 ——
 * `<video>` 讀純音檔完全沒問題,只是 videoWidth/videoHeight 會回傳 0,
 * 這正是 `isAudioOnly()` 用來判斷的依據,不需要額外檢查副檔名或 MIME type。
 */
/**
 * 讀取檔案的長度與畫面尺寸。純音檔也是走同一個函式 ——
 * `<video>` 讀純音檔完全沒問題,只是 videoWidth/videoHeight 會回傳 0,
 * 這正是 `isAudioOnly()` 用來判斷的依據,不需要額外檢查副檔名或 MIME type。
 *
 * 格率不在這裡量:那需要真的播一小段,而且分頁在背景時要等回到前景,
 * 擋在載入路徑上會讓人以為當掉了。改成載入完再背景補(見 loadClip)。
 */
function probeMedia(url: string, fileName: string) {
  return new Promise<{ durationMs: number; width: number; height: number }>(
    (resolve, reject) => {
      const el = document.createElement('video')
      el.preload = 'metadata'
      el.muted = true
      el.onloadedmetadata = () => {
        resolve({
          durationMs: el.duration * 1000,
          width: el.videoWidth,
          height: el.videoHeight,
        })
        el.removeAttribute('src')
        el.load()
      }
      // 訊息要講清楚是容器不支援還是編碼不支援 —— iPhone 的 .mov 兩種都可能中
      el.onerror = () =>
        reject(new Error(describeLoadFailure(fileName, (t) => el.canPlayType(t))))
      el.src = url
    },
  )
}

/** 輸出範圍至少要留這麼長,否則會匯出一個空檔案 */
const MIN_RANGE_MS = 200

interface TimelineInputs {
  clips: Record<ClipId, Clip | null>
  countIn: CountIn
  tempo: TempoEstimate | null
  currentMs: number
}

/**
 * 重算專案長度。clip、預備拍、測速結果任何一個變動都要跑一次。
 * 集中在這裡是為了不讓「前綴多長」這件事散落到各個 action 裡。
 */
function withDuration(s: TimelineInputs) {
  const durationMs =
    countInDurationMs(s) + projectDuration([s.clips.a, s.clips.b])
  const clamped = Math.min(s.currentMs, durationMs)
  // 時鐘是播放引擎的真實來源,只更新 store 的話引擎下一幀又會把它寫回舊值
  playbackClock.currentMs = clamped
  // 時間軸長度變了,待處理的切點就失去意義了
  return { durationMs, currentMs: clamped, splitAtMs: null }
}

const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v))

export const COUNT_IN_BEAT_OPTIONS = [4, 8, 16] as const

export interface CountIn {
  enabled: boolean
  /** 節拍器的速度。預設吃偵測結果,但一定要能手動改。 */
  bpm: number
  beats: number
  volume: number
}

const DEFAULT_COUNT_IN: CountIn = { enabled: false, bpm: 120, beats: 8, volume: 0.6 }

/**
 * 預備拍在時間軸上佔多長,以及每一聲 click 落在哪。
 *
 * 相位對齊的推導:
 *   設前綴長度 P,影片內容從專案時間 P 開始,歌曲第一個重拍在內容時間 φ,
 *   也就是專案時間 P + φ。預備拍的第 k 聲(k = 拍數…1)要落在 P + φ − kT。
 *   最早那一聲不能是負的 → P ≥ 拍數 × T − φ,取等號讓開頭不留空白。
 *
 * 沒有測到速度時 φ 當作 0,退化成單純的「前面加 N 拍」。
 */
export function countInPlan(countIn: CountIn, phaseMs: number) {
  if (!countIn.enabled || countIn.beats <= 0) {
    return { durationMs: 0, clickTimesMs: [] as number[] }
  }
  const period = 60000 / countIn.bpm
  const phase = ((phaseMs % period) + period) % period
  const durationMs = Math.max(0, countIn.beats * period - phase)
  const clickTimesMs: number[] = []
  for (let k = countIn.beats; k >= 1; k--) {
    const t = durationMs + phase - k * period
    if (t >= -1e-6) clickTimesMs.push(Math.max(0, t))
  }
  return { durationMs, clickTimesMs }
}

/** 預備拍在時間軸上佔多長。0 = 沒開。 */
export function countInDurationMs(s: {
  countIn: CountIn
  tempo: TempoEstimate | null
}): number {
  return countInPlan(s.countIn, s.tempo?.phaseMs ?? 0).durationMs
}

/**
 * 內容時間與專案時間的換算依據。
 *
 * 預備拍插在**剪輯起點**,不是插在最前面 —— 剪掉開頭之後,
 * 預備拍要緊接著要練的段落,而不是加在被刪掉的那段前面。
 *
 * rangeInMs / rangeOutMs 記的是內容時間,所以開關預備拍不會動到剪輯。
 */
export function timelineMap(s: {
  countIn: CountIn
  tempo: TempoEstimate | null
  rangeInMs: number
}): TimelineMap {
  return { countInMs: countInDurationMs(s), countInAtMs: s.rangeInMs }
}

export interface PlayRange {
  startMs: number
  endMs: number
  /** 範圍長度,也就是匯出的影片長度 */
  durationMs: number
}

/**
 * 實際要播放與匯出的區間,以**專案時間**表示。
 *
 * 起點就是剪輯起點,也正是預備拍的開頭 —— 所以輸出 = 預備拍 + 保留的內容。
 * 終點是剪輯訖點往後推一個預備拍的長度。
 */
export function playRange(s: {
  rangeInMs: number
  rangeOutMs: number | null
  durationMs: number
  countIn: CountIn
  tempo: TempoEstimate | null
}): PlayRange {
  const countInMs = countInDurationMs(s)
  const contentDuration = Math.max(0, s.durationMs - countInMs)
  const startMs = Math.min(s.rangeInMs, contentDuration)
  const endContent = s.rangeOutMs ?? contentDuration
  const endMs = endContent + countInMs
  return { startMs, endMs, durationMs: Math.max(0, endMs - startMs) }
}

/** 影片內容本身的長度,不含預備拍 */
export function contentDurationMs(s: {
  durationMs: number
  countIn: CountIn
  tempo: TempoEstimate | null
}): number {
  return Math.max(0, s.durationMs - countInDurationMs(s))
}

export const createProject = () => create<ProjectState>()((set, get) => ({
  clips: { a: null, b: null },
  // 手機拍的舞蹈影片幾乎都是直式,預設就給直式輸出
  aspect: '9:16',
  mode: 'sideBySide',
  opacity: 0.5,
  blend: 'normal',
  wipe: 0.5,
  annotations: [],
  selectedAnnotation: null,
  adjustTarget: null,
  cropTarget: null,

  currentMs: 0,
  durationMs: 0,
  rangeInMs: 0,
  rangeOutMs: null,
  splitAtMs: null,
  previousRange: null,
  countIn: { ...DEFAULT_COUNT_IN },
  tempo: null,
  tempoStatus: 'idle',
  tempoMessage: '',
  playing: false,
  rate: 1,

  align: IDLE_ALIGN,
  loading: null,
  syncStrained: false,
  proxy: { a: NO_PROXY, b: NO_PROXY },
  previewOriginal: false,
  setPreviewOriginal: (previewOriginal) => set({ previewOriginal }),

  async loadClip(id, file) {
    const prev = get().clips[id]
    cancelProxy(prev)
    if (prev) URL.revokeObjectURL(prev.url)

    const sizeMb = file.size / 1048576
    set({ loading: { id, stage: `讀取檔案(${sizeMb.toFixed(0)} MB)…` } })
    const url = URL.createObjectURL(file)
    try {
      const meta = await probeMedia(url, file.name)
      const clip: Clip = {
        id,
        url,
        name: file.name,
        durationMs: meta.durationMs,
        width: meta.width,
        height: meta.height,
        // 先放預設值,載入完再背景實測補上(見下面)。面板上的選單可以手動覆寫。
        fps: DEFAULT_FPS,
        offsetMs: 0,
        transform: { ...DEFAULT_TRANSFORM },
        crop: null,
        volume: id === 'a' ? 1 : 0,
        envelope: null,
        onset: null,
      }
      diag.info(
        `載入 ${id.toUpperCase()}`,
        `${file.name}(${sizeMb.toFixed(0)} MB,${meta.width ?? '?'}×${meta.height ?? '?'},${(meta.durationMs / 1000).toFixed(1)}s)`,
      )
      if (needsProxy(meta.width, meta.height)) {
        diag.info(`載入 ${id.toUpperCase()}`, '解析度偏高,會在背景轉成預覽版;轉好之前播放可能會頓')
      }
      set((s) => {
        const clips = { ...s.clips, [id]: clip }
        // 換了素材就重新評估這台裝置追不追得上,不要留著上一組的判定
        return {
          clips,
          ...withDuration({ ...s, clips }),
          loading: null,
          syncStrained: false,
          proxy: {
            ...s.proxy,
            [id]: needsProxy(meta.width, meta.height)
              ? { status: 'queued', progress: 0, message: '' }
              : NO_PROXY,
          },
        }
      })

      if (needsProxy(meta.width, meta.height)) scheduleProxy(id, file, url, { getState: get, setState: set })

      /*
        格率背景實測。不擋 UI —— 量測要真的播一小段(見 frameRate.ts),
        而且分頁在背景時 Chrome 會把無聲影片暫停,得等回到前景。

        補回去之前要再確認一次:素材可能已經被換掉,使用者也可能自己先改過。
        兩種情況都不該被這個遲到的結果蓋掉。
      */
      // 編碼與 HDR:只讀檔頭,記在 Log,HDR 另外在影片卡片上提示
      void import('../lib/mediaInfo')
        .then((m) => m.probeMediaInfo(file))
        .then((info) => {
          if (!info) return
          const tag = `載入 ${id.toUpperCase()}`
          diag.info(tag, `視訊編碼 ${info.codec ?? '未知'}${info.hdr ? '、HDR' : ''}`)
          if (!info.hdr) return
          diag.warn(
            tag,
            'HDR 影片(iPhone 預設)。匯出成品的顏色可能偏灰或過曝,跟預覽不一樣;' +
              '介意的話在「設定 → 相機 → 錄影」關掉 HDR 影片再錄',
          )
          set((s) => {
            const cur = s.clips[id]
            if (!cur || cur.url !== url) return s
            return { clips: { ...s.clips, [id]: { ...cur, hdr: true } } }
          })
        })
        .catch(() => {})

      void measureClipFps(url)
        .catch(() => null)
        .then((fps) => {
          if (!fps) return
          const cur = get().clips[id]
          if (cur?.url === url && cur.fps === DEFAULT_FPS) get().setFps(id, fps)
        })

      // 音訊分析比較慢,不擋 UI。分析完波形才會出現在時間軸上。
      try {
        const analysisStart = performance.now()
        const analysis = analyzeAudio(file)
        analysesInFlight.add(analysis)
        void analysis.catch(() => {}).finally(() => analysesInFlight.delete(analysis))
        const { envelope, onset } = await analysis
        const analysisSec = (performance.now() - analysisStart) / 1000
        set((s) => {
          const cur = s.clips[id]
          if (!cur || cur.url !== url) return s // 中途被換掉了
          return {
            clips: { ...s.clips, [id]: { ...cur, envelope, onset, analysisSec } },
          }
        })
      } catch (err) {
        // 原因一定要帶出來:「沒有音軌」和「瀏覽器解不開這種編碼」的處理方式完全不同
        const reason = err instanceof Error && err.message ? `(${err.message})` : ''
        console.warn(`[audio] ${file.name} 音訊分析失敗`, err)
        diag.error(`音訊 ${id.toUpperCase()}`, `${file.name} 音訊分析失敗:${describeError(err)}`)
        set({
          align: {
            status: 'error',
            message: `${file.name} 的音軌無法解碼,無法自動對齊${reason}`,
            alternativeLagMs: null,
          },
        })
      }
    } catch (err) {
      diag.error(`載入 ${id.toUpperCase()}`, `${file.name} 載入失敗:${describeError(err)}`)
      URL.revokeObjectURL(url)
      set({ loading: null })
      throw err
    }
  },

  removeClip(id) {
    const prev = get().clips[id]
    cancelProxy(prev)
    if (prev) URL.revokeObjectURL(prev.url)
    set((s) => {
      const clips = { ...s.clips, [id]: null }
      return {
        clips,
        proxy: { ...s.proxy, [id]: NO_PROXY },
        ...withDuration({ ...s, clips }),
        playing: false,
        align: IDLE_ALIGN,
        adjustTarget: s.adjustTarget === id ? null : s.adjustTarget,
        cropTarget: s.cropTarget === id ? null : s.cropTarget,
      }
    })
  },

  setAspect: (aspect) => set({ aspect }),
  setMode: (mode) => set({ mode }),
  // 兩個模式都要吃舞台上的指標事件,同時開著的話會互相搶,所以進一個就關掉另一個
  setAdjustTarget: (adjustTarget) => set({ adjustTarget, cropTarget: null }),
  setCropTarget: (cropTarget) => set({ cropTarget, adjustTarget: null }),

  setCrop: (id, crop) =>
    set((s) => {
      const clip = s.clips[id]
      if (!clip) return s
      return { clips: { ...s.clips, [id]: { ...clip, crop } } }
    }),

  setOpacity: (opacity) => set({ opacity }),
  setBlend: (blend) => set({ blend }),
  setWipe: (wipe) => set({ wipe }),

  setTransform: (id, patch) =>
    set((s) => {
      const clip = s.clips[id]
      if (!clip) return s
      return {
        clips: {
          ...s.clips,
          [id]: { ...clip, transform: { ...clip.transform, ...patch } },
        },
      }
    }),

  resetTransform: (id) =>
    set((s) => {
      const clip = s.clips[id]
      if (!clip) return s
      return {
        clips: {
          ...s.clips,
          [id]: {
            ...clip,
            // 鏡像是「這支影片本來就左右相反」的模式,不是取景調整。
            // 重設縮放位置時把它一起清掉,動作又會對不上,反而要重按一次。
            transform: { ...DEFAULT_TRANSFORM, mirrored: clip.transform.mirrored },
          },
        },
      }
    }),

  zoomClip: (id, factor) =>
    set((s) => {
      const clip = s.clips[id]
      if (!clip) return s
      const scale = clamp(clip.transform.scale * factor, MIN_CLIP_SCALE, MAX_CLIP_SCALE)
      return {
        clips: { ...s.clips, [id]: { ...clip, transform: { ...clip.transform, scale } } },
      }
    }),

  toggleMirror: (id) =>
    set((s) => {
      const clip = s.clips[id]
      if (!clip) return s
      return {
        clips: {
          ...s.clips,
          [id]: {
            ...clip,
            transform: { ...clip.transform, mirrored: !clip.transform.mirrored },
          },
        },
      }
    }),

  setOffset: (id, ms) =>
    set((s) => {
      const clip = s.clips[id]
      if (!clip) return s
      const clips = { ...s.clips, [id]: { ...clip, offsetMs: Math.max(0, ms) } }
      return { clips, ...withDuration({ ...s, clips }) }
    }),

  nudgeOffset: (id, deltaMs) => {
    const clip = get().clips[id]
    if (clip) get().setOffset(id, clip.offsetMs + deltaMs)
  },

  detectTempoFromAudio() {
    // 拿有聲音的那一支測。沒有的話退回 A —— 節拍器要跟著聽得到的那首歌走。
    const { clips } = get()
    const source =
      (clips.a?.volume ?? 0) >= (clips.b?.volume ?? 0) ? clips.a : clips.b
    const onset = source?.onset ?? clips.a?.onset ?? clips.b?.onset
    if (!onset) {
      set({ tempoStatus: 'error', tempoMessage: '音訊還在分析中,請稍候' })
      return
    }

    set({ tempoStatus: 'running', tempoMessage: '測量速度中…' })
    setTimeout(() => {
      try {
        const t0 = performance.now()
        const tempo = detectTempo(onset)
        const elapsed = Math.round(performance.now() - t0)
        const weak = tempo.confidence < MIN_CONFIDENCE
        set((s) => {
          // 測到什麼就先填進去,使用者仍可覆寫
          const countIn = { ...s.countIn, bpm: Math.round(tempo.bpm * 10) / 10 }
          return {
            tempo,
            countIn,
            tempoStatus: weak ? ('weak' as const) : ('ok' as const),
            tempoMessage: weak
              ? `測到 ${tempo.bpm.toFixed(1)} BPM,但這段音訊的節奏不夠明確(信心度 ${tempo.confidence.toFixed(2)}),請自己確認或手動輸入。`
              : `${tempo.bpm.toFixed(1)} BPM(信心度 ${tempo.confidence.toFixed(2)}、耗時 ${elapsed}ms)`,
            // 速度與相位都會改變前綴長度
            ...withDuration({ ...s, countIn, tempo }),
          }
        })
      } catch (err) {
        set({
          tempoStatus: 'error',
          tempoMessage: err instanceof Error ? err.message : '測速失敗',
        })
      }
    }, 30)
  },

  setCountIn: (patch) =>
    set((s) => {
      const countIn = { ...s.countIn, ...patch }
      if (patch.bpm !== undefined) {
        countIn.bpm = clamp(patch.bpm, MIN_BPM, MAX_BPM)
      }
      return { countIn, ...withDuration({ ...s, countIn }) }
    }),

  setSyncStrained: (syncStrained) => set({ syncStrained }),

  splitAtPlayhead: () =>
    set((s) => {
      // 讀時鐘而非 store.currentMs,後者是 10Hz 的節流鏡像,最多會差三格。
      // 切點記在內容時間上,跟 rangeIn / rangeOut 同一個座標系。
      const at = projectToContent(playbackClock.currentMs, timelineMap(s))
      const endContent = s.rangeOutMs ?? contentDurationMs(s)
      // 切在邊界上等於沒切,兩邊必須都真的有東西
      if (at <= s.rangeInMs || at >= endContent) return s
      return { splitAtMs: at }
    }),

  cancelSplit: () => set({ splitAtMs: null }),

  deleteSegment: (side) => {
    const s = get()
    const at = s.splitAtMs
    if (at === null) return

    // 全部在內容時間上運算,不受預備拍長度影響
    const contentEnd = contentDurationMs(s)
    const inMs = side === 'left' ? at : s.rangeInMs
    const outMs = side === 'left' ? (s.rangeOutMs ?? contentEnd) : at
    if (outMs - inMs < MIN_RANGE_MS) return

    set({
      previousRange: { inMs: s.rangeInMs, outMs: s.rangeOutMs },
      rangeInMs: inMs,
      // 訖點就是內容結尾時記成 null,之後換更長的影片範圍才會自動延伸
      rangeOutMs: outMs >= contentEnd ? null : outMs,
      splitAtMs: null,
    })

    // 播放頭如果落在剛剛刪掉的那段裡,把它移到剩下這段的開頭
    const range = playRange(get())
    const at2 = playbackClock.currentMs
    if (at2 < range.startMs || at2 > range.endMs) get().seek(range.startMs)
  },

  undoTrim: () => {
    const prev = get().previousRange
    if (!prev) return
    set({
      rangeInMs: prev.inMs,
      rangeOutMs: prev.outMs,
      previousRange: null,
      splitAtMs: null,
    })
  },

  clearRange: () =>
    set((s) => ({
      previousRange: { inMs: s.rangeInMs, outMs: s.rangeOutMs },
      rangeInMs: 0,
      rangeOutMs: null,
      splitAtMs: null,
    })),

  setVolume: (id, v) =>
    set((s) => {
      const clip = s.clips[id]
      if (!clip) return s
      return { clips: { ...s.clips, [id]: { ...clip, volume: v } } }
    }),

  setFps: (id, fps) =>
    set((s) => {
      const clip = s.clips[id]
      if (!clip) return s
      return { clips: { ...s.clips, [id]: { ...clip, fps } } }
    }),

  seek: (ms) =>
    set((s) => {
      const currentMs = Math.max(0, Math.min(ms, s.durationMs))
      // 時鐘與 store 一起更新,否則使用者拖完時間軸後引擎會把畫面拉回舊位置
      playbackClock.currentMs = currentMs
      return { currentMs }
    }),
  setPlaying: (playing) => set({ playing }),
  togglePlay: () =>
    set((s) => {
      if (s.playing || s.durationMs <= 0) return { playing: false }
      const range = playRange(s)
      // 播放頭在輸出範圍外(或剛好停在結尾)時,從範圍開頭播。
      // 不這樣做的話按下播放會立刻又停住,看起來像壞掉。
      if (s.currentMs < range.startMs || s.currentMs >= range.endMs - 10) {
        playbackClock.currentMs = range.startMs
        return { playing: true, currentMs: range.startMs }
      }
      return { playing: true }
    }),
  setRate: (rate) => set({ rate }),

  stepFrame: (dir) => {
    const s = get()
    /*
      取兩支裡**最細**的那一格,而不是永遠看 A。

      舊版是 `clips.a?.fps ?? clips.b?.fps`,只要 A 有載入就完全不看 B ——
      在 B 的面板改那個選單看起來沒有作用,但標籤寫著「逐幀步進用的 fps」。

      為什麼是最大值:30 配 24 時,用 24 的步長會讓 A 每按一下跳過一張,
      用 30 的步長則是 B 偶爾停在同一張。逐格比對舞蹈動作時,
      「停在同一張」無所謂,「跳過一張」可能就錯過要看的那個瞬間。
    */
    const fps =
      Math.max(s.clips.a?.fps ?? 0, s.clips.b?.fps ?? 0) || DEFAULT_FPS
    set({ playing: false })
    // 讀時鐘而不是 s.currentMs —— 後者是 10Hz 的節流鏡像,
    // 播放中按逐幀的話最多會差 100ms,等於跳了三格
    s.seek(playbackClock.currentMs + (dir * 1000) / fps)
  },

  addAnnotation: () =>
    set((s) => {
      const size = ASPECT_SIZES[s.aspect]
      const ann: Annotation = {
        id: crypto.randomUUID(),
        // 同樣讀時鐘,標註才會落在使用者真正看到的那一格
        timeMs: playbackClock.currentMs,
        durationMs: 2000,
        text: '新標註',
        x: 0.5,
        y: 0.85,
        color: '#fbbf24',
        // 跟著短邊縮放,換比例時字級才不會忽大忽小
        fontSize: Math.round(Math.min(size.w, size.h) * 0.045),
      }
      return {
        annotations: [...s.annotations, ann].sort((a, b) => a.timeMs - b.timeMs),
        selectedAnnotation: ann.id,
      }
    }),

  updateAnnotation: (id, patch) =>
    set((s) => ({
      annotations: s.annotations
        .map((a) => (a.id === id ? { ...a, ...patch } : a))
        .sort((a, b) => a.timeMs - b.timeMs),
    })),

  removeAnnotation: (id) =>
    set((s) => ({
      annotations: s.annotations.filter((a) => a.id !== id),
      selectedAnnotation: s.selectedAnnotation === id ? null : s.selectedAnnotation,
    })),

  selectAnnotation: (selectedAnnotation) => set({ selectedAnnotation }),

  autoAlign() {
    const { clips } = get()
    const a = clips.a
    const b = clips.b
    if (!a || !b) return
    if (!a.onset || !b.onset || !a.envelope || !b.envelope) {
      set({
        align: {
          status: 'error',
          message: '音訊還在分析中,請稍候',
          alternativeLagMs: null,
        },
      })
      return
    }
    const analysisA = { onset: a.onset, envelope: a.envelope }
    const analysisB = { onset: b.onset, envelope: b.envelope }

    set({ align: { status: 'running', message: '比對音訊中…', alternativeLagMs: null } })

    // 讓 running 狀態先畫出來,再做同步的重運算
    setTimeout(() => {
      try {
        const t0 = performance.now()
        // 起音挑候選、段落音量輪廓定案 —— 只看起音的話,循環製作的舞曲
        // 很容易對到差幾小節的重複段落(見 alignAnalyses)
        const { lagMs, score, hasAlternative, runnerUpLagMs } = alignAnalyses(
          analysisA,
          analysisB,
        )
        const elapsed = Math.round(performance.now() - t0)

        get().applyLag(lagMs)

        const detail = `相關係數 ${score.toFixed(2)}、耗時 ${elapsed}ms`
        set({
          align: {
            status: score < MIN_SCORE ? 'warn' : 'done',
            message:
              score < MIN_SCORE
                ? // 不能說「可能不是同一首歌」:分數低多半只是錄音裡雜音多(跺腳、講話、離喇叭遠),
                  // 實測這種情況偏移照樣算得對;反過來兩首無關但同 BPM 的歌分數反而很高。
                  // 分數判斷不了對錯(見 alignOnsets 的說明),只能請使用者看一眼。
                  `偏移 ${(lagMs / 1000).toFixed(2)}s。錄音裡雜音比較多(相關係數 ${score.toFixed(2)}),請播放確認一下,或看時間軸上兩條波形的重拍有沒有對上。`
                : `偏移 ${(lagMs / 1000).toFixed(2)}s(${detail})`,
            alternativeLagMs: hasAlternative ? runnerUpLagMs : null,
          },
        })
      } catch (err) {
        set({
          align: {
            status: 'error',
            message: err instanceof Error ? err.message : '對齊失敗',
            alternativeLagMs: null,
          },
        })
      }
    }, 30)
  },

  applyLag(lagMs) {
    // lagMs 的定義是 offsetB - offsetA,把比較早開始的那段釘在 0
    get().setOffset('a', lagMs < 0 ? -lagMs : 0)
    get().setOffset('b', lagMs > 0 ? lagMs : 0)
  },
}))

/**
 * 背景轉代理檔,轉好就把預覽切過去。
 *
 * 每一步都要確認素材還是同一支(url 沒變):轉檔要幾十秒,
 * 中途被換掉或移除的話,遲到的結果不能蓋上去。
 */
function formatEta(sec: number): string {
  return sec >= 60 ? `${Math.floor(sec / 60)} 分 ${sec % 60} 秒` : `${sec} 秒`
}

function scheduleProxy(id: ClipId, file: File, url: string, project: Pick<ReturnType<typeof createProject>, 'getState' | 'setState'>) {
  const ctrl = new AbortController()
  proxyAborts.set(url, ctrl)
  const stillCurrent = () => !ctrl.signal.aborted && project.getState().clips[id]?.url === url
  const setProxy = (p: ProxyState) =>
    project.setState((s) => ({ proxy: { ...s.proxy, [id]: p } }))

  const key = proxyCacheKey(file)

  const apply = (blob: Blob, message: string) => {
    diag.info(`預覽版 ${id.toUpperCase()}`, `已套用(${(blob.size / 1048576).toFixed(1)} MB,${message})`)
    const previewUrl = URL.createObjectURL(blob)
    project.setState((s) => {
      const cur = s.clips[id]
      if (!cur || cur.url !== url) {
        URL.revokeObjectURL(previewUrl)
        return s
      }
      return {
        clips: { ...s.clips, [id]: { ...cur, previewUrl } },
        proxy: { ...s.proxy, [id]: { status: 'ready', progress: 1, message } },
        // 換成輕量的代理檔後,之前「追不上」的判定不再成立
        syncStrained: false,
      }
    })
  }

  const convert = async () => {
    await waitForAnalyses()
    if (!stillCurrent()) return
    setProxy({ status: 'running', progress: 0, message: '' })
    const t0 = performance.now()
    try {
      const { buildProxy } = await import('../lib/proxy')
      let lastReport = 0
      // 換成即時錄製時進度從 0 重來,剩餘時間也要重新估
      let phaseStart = t0
      let capturing = false
      const blob = await buildProxy(file, {
        signal: ctrl.signal,
        // 即時錄製會跟預覽搶解碼器:使用者在播的時候先暫停,停下來再繼續
        holdWhile: () => project.getState().playing,
        onMethod: (method) => {
          capturing = method === 'capture'
          phaseStart = performance.now()
          lastReport = 0
          if (capturing && stillCurrent()) {
            setProxy({ status: 'running', progress: 0, message: '改用即時錄製' })
          }
        },
        onProgress: (p) => {
          // 進度回呼很密,節流成 1% 一跳,免得整棵樹一直重繪
          if (p - lastReport < 0.01 || !stillCurrent()) return
          lastReport = p
          // 要等好幾分鐘的事一定要給剩餘時間,不然使用者不知道該不該等
          const elapsed = (performance.now() - phaseStart) / 1000
          const remaining = p > 0.02 ? Math.round((elapsed / p) * (1 - p)) : null
          const eta = remaining === null ? '' : `約剩 ${formatEta(remaining)}`
          setProxy({
            status: 'running',
            progress: p,
            // 即時錄製靠播放器在播,切到別的 App 會暫停 —— 一定要講
            message: capturing ? ['即時錄製中,請留在這個畫面', eta].filter(Boolean).join(' · ') : eta,
          })
        },
      })
      if (!stillCurrent()) return
      if (!blob) {
        // 打開來看過,這支解碼很輕(例如 1080p30 的 H.264),不需要代理檔
        setProxy({ status: 'skipped', progress: 0, message: '' })
        return
      }
      // ready 時 message 放耗時,給使用者判斷是轉檔慢還是別的地方慢
      apply(blob, `轉檔 ${formatEta(Math.round((performance.now() - t0) / 1000))}`)
      void saveCachedProxy(key, blob)
    } catch (err) {
      if (!stillCurrent()) return
      const message = err instanceof Error ? err.message : String(err)
      console.warn(`[proxy] ${file.name} 代理檔失敗,繼續用原檔預覽`, err)
      diag.error(`預覽版 ${id.toUpperCase()}`, `轉檔失敗,繼續用原檔播放(原檔較吃效能,可能會卡):${message}`)
      setProxy({ status: 'error', progress: 0, message })
    } finally {
      if (proxyAborts.get(url) === ctrl) proxyAborts.delete(url)
    }
  }

  // 先查快取。查快取很快,不必排在別支的轉檔後面
  void loadCachedProxy(key).then((cached) => {
    if (!stillCurrent()) return
    if (cached) {
      apply(cached, '沿用上次轉好的')
      if (proxyAborts.get(url) === ctrl) proxyAborts.delete(url)
      return
    }
    proxyQueue = proxyQueue.then(convert)
  })
}

// UI 與匯出沿用同一個入口；背景工作則持有自己的 store，不會寫到另一個工具。
const projects = { compare: createProject(), cover: createProject(), music: createProject() }
export type Workspace = keyof typeof projects
let activeProject = projects.compare
export const useProject = new Proxy(projects.compare, {
  apply: (_target, thisArg, args) => Reflect.apply(activeProject, thisArg, args),
  get: (_target, key) => Reflect.get(activeProject, key),
})

export function activateWorkspace(workspace: Workspace) {
  activeProject.getState().setPlaying(false)
  activeProject.getState().setAdjustTarget(null)
  activeProject.getState().setCropTarget(null)
  activeProject = projects[workspace]
  playbackClock.currentMs = activeProject.getState().currentMs
  if (workspace !== 'compare') activeProject.getState().setMode('overlay')
}

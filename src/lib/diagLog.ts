import { create } from 'zustand'

/**
 * 診斷紀錄。給 Log 面板用,專門回答「為什麼會卡」。
 *
 * 獨立於專案 store:播放中可能一秒寫好幾筆,不該讓整棵樹跟著重繪,
 * 只有 Log 面板會訂閱這裡。
 */
export type LogLevel = 'info' | 'warn' | 'error'

export interface LogEntry {
  id: number
  /** 自頁面載入起的毫秒數 */
  t: number
  /** 牆鐘時間,複製出去時比較好對照 */
  wall: number
  level: LogLevel
  source: string
  message: string
  /** 連續重複同一則訊息時合併計數,避免洗版 */
  count: number
}

/** 只留最近這麼多筆。播放很久的話舊的就丟掉,記憶體不會一直長 */
const MAX_ENTRIES = 400

interface LogState {
  entries: LogEntry[]
  clear: () => void
}

let nextId = 1

export const useDiagLog = create<LogState>((set) => ({
  entries: [],
  clear: () => set({ entries: [] }),
}))

function push(level: LogLevel, source: string, message: string) {
  const { entries } = useDiagLog.getState()
  const last = entries[entries.length - 1]
  const now = performance.now()
  // 同一來源、同一訊息在 3 秒內重複出現就合併,只更新次數與時間
  if (last && last.level === level && last.source === source && last.message === message && now - last.t < 3000) {
    const merged = { ...last, count: last.count + 1, t: now, wall: Date.now() }
    useDiagLog.setState({ entries: [...entries.slice(0, -1), merged] })
    return
  }
  const entry: LogEntry = { id: nextId++, t: now, wall: Date.now(), level, source, message, count: 1 }
  const next = entries.length >= MAX_ENTRIES ? entries.slice(-MAX_ENTRIES + 1) : entries.slice()
  next.push(entry)
  useDiagLog.setState({ entries: next })
}

export const diag = {
  info: (source: string, message: string) => push('info', source, message),
  warn: (source: string, message: string) => push('warn', source, message),
  error: (source: string, message: string) => push('error', source, message),
}

/** 錯誤物件轉成一行可讀的字 */
export function describeError(err: unknown): string {
  if (err instanceof DOMException) return `${err.name}: ${err.message}`
  if (err instanceof Error) return err.message || err.name
  return String(err)
}

/** HTMLMediaElement.error.code 的中文說明 */
export function describeMediaError(el: HTMLVideoElement): string {
  const e = el.error
  if (!e) return '未知的媒體錯誤'
  const reason =
    {
      1: '讀取被中止',
      2: '網路/讀檔錯誤',
      3: '解碼失敗(檔案損壞或編碼不支援)',
      4: '格式不支援',
    }[e.code] ?? `代碼 ${e.code}`
  return e.message ? `${reason} — ${e.message}` : reason
}

export function formatLog(entries: LogEntry[]): string {
  return entries
    .map((e) => {
      const time = new Date(e.wall).toLocaleTimeString('zh-TW', { hour12: false })
      const ms = String(e.wall % 1000).padStart(3, '0')
      const count = e.count > 1 ? ` ×${e.count}` : ''
      return `${time}.${ms} [${e.level.toUpperCase()}] ${e.source}: ${e.message}${count}`
    })
    .join('\n')
}

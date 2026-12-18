import { useEffect, useRef, useState } from 'react'
import { formatLog, useDiagLog, type LogEntry, type LogLevel } from '../lib/diagLog'
import { Button, Panel } from './ui'

type Filter = 'all' | 'warn' | 'error'

const FILTERS: { id: Filter; label: string }[] = [
  { id: 'all', label: '全部' },
  { id: 'warn', label: '警告+錯誤' },
  { id: 'error', label: '只看錯誤' },
]

const LEVEL_STYLE: Record<LogLevel, string> = {
  info: 'text-white/55',
  warn: 'text-amber-300',
  error: 'text-red-400',
}

const LEVEL_TAG: Record<LogLevel, string> = { info: 'INFO', warn: 'WARN', error: 'ERR' }

function visible(e: LogEntry, filter: Filter) {
  if (filter === 'all') return true
  if (filter === 'warn') return e.level !== 'info'
  return e.level === 'error'
}

/**
 * 診斷紀錄面板:載入錯誤、緩衝、掉幀、同步校正都記在這裡,
 * 用來判斷播放卡頓是哪一環造成的。
 */
export function LogPanel() {
  const entries = useDiagLog((s) => s.entries)
  const clear = useDiagLog((s) => s.clear)
  const [filter, setFilter] = useState<Filter>('all')
  const [copied, setCopied] = useState(false)
  const listRef = useRef<HTMLDivElement>(null)
  const stickToBottom = useRef(true)

  const shown = entries.filter((e) => visible(e, filter))

  // 使用者往上捲在看舊紀錄時不要硬把他拉回底部
  useEffect(() => {
    const el = listRef.current
    if (el && stickToBottom.current) el.scrollTop = el.scrollHeight
  }, [shown.length, entries])

  const copy = async () => {
    const text = formatLog(shown)
    try {
      await navigator.clipboard.writeText(text)
    } catch {
      // 舊版 iOS 或非安全來源沒有 clipboard API,退回選取文字的方式
      const ta = document.createElement('textarea')
      ta.value = text
      document.body.appendChild(ta)
      ta.select()
      document.execCommand('copy')
      ta.remove()
    }
    setCopied(true)
    setTimeout(() => setCopied(false), 1500)
  }

  const errors = entries.filter((e) => e.level === 'error').length
  const warns = entries.filter((e) => e.level === 'warn').length

  return (
    <Panel
      title="Log"
      right={
        <span className="text-[11px] tabular-nums text-white/40">
          <span className="text-red-400">{errors} 錯誤</span> · <span className="text-amber-300">{warns} 警告</span>
        </span>
      }
    >
      <div className="flex flex-wrap gap-1.5">
        {FILTERS.map((f) => (
          <Button key={f.id} active={filter === f.id} onClick={() => setFilter(f.id)}>
            {f.label}
          </Button>
        ))}
      </div>

      <div
        ref={listRef}
        onScroll={(e) => {
          const el = e.currentTarget
          stickToBottom.current = el.scrollHeight - el.scrollTop - el.clientHeight < 24
        }}
        className="h-56 overflow-y-auto rounded-md bg-black/40 p-2 font-mono text-[11px] leading-relaxed ring-1 ring-white/10"
      >
        {shown.length === 0 ? (
          <p className="text-white/35">
            {entries.length === 0 ? '目前沒有紀錄。載入影片、播放時的問題會顯示在這裡。' : '這個篩選條件下沒有紀錄。'}
          </p>
        ) : (
          shown.map((e) => (
            <div key={e.id} className={`break-words ${LEVEL_STYLE[e.level]}`}>
              <span className="text-white/30 tabular-nums">{formatTime(e.wall)}</span>{' '}
              <span className="font-semibold">{LEVEL_TAG[e.level]}</span>{' '}
              <span className="text-white/70">{e.source}</span>:{e.message}
              {e.count > 1 && <span className="ml-1 rounded bg-white/10 px-1 text-white/60">×{e.count}</span>}
            </div>
          ))
        )}
      </div>

      <div className="flex gap-1.5">
        <Button className="flex-1" disabled={shown.length === 0} onClick={copy}>
          {copied ? '已複製' : '複製全部'}
        </Button>
        <Button className="flex-1" disabled={entries.length === 0} onClick={clear}>
          清除
        </Button>
      </div>
    </Panel>
  )
}

function formatTime(wall: number) {
  const d = new Date(wall)
  const pad = (n: number, w = 2) => String(n).padStart(w, '0')
  return `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}.${pad(d.getMilliseconds(), 3)}`
}

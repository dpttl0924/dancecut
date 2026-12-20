import { useEffect, useState } from 'react'
import { captureCover, type CoverFormat } from '../lib/cover'
import { downloadBlob } from '../lib/export'
import { formatTime } from '../lib/format'
import { playbackClock } from '../lib/playbackClock'
import { useProject } from '../store/useProject'
import { Button, Field, Panel } from './ui'

/**
 * 影片封面:把目前畫面(含對比版面、裁切、標註)存成一張原始解析度的圖片。
 * 先停在想要的那一格再按,播放中按也可以,取的是按下那一瞬間的時間點。
 */
export function CoverPanel() {
  const durationMs = useProject((s) => s.durationMs)
  const [format, setFormat] = useState<CoverFormat>('jpeg')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [preview, setPreview] = useState<{ url: string; atMs: number; blob: Blob; ext: string } | null>(null)

  // 換圖或卸載時釋放舊的預覽網址
  useEffect(() => () => {
    if (preview) URL.revokeObjectURL(preview.url)
  }, [preview])

  const run = async () => {
    setBusy(true)
    setError('')
    const atMs = playbackClock.currentMs
    try {
      const result = await captureCover({ atMs, format })
      setPreview({ url: URL.createObjectURL(result.blob), atMs, blob: result.blob, ext: result.extension })
    } catch (err) {
      setError(err instanceof Error ? err.message : '擷取封面失敗')
    } finally {
      setBusy(false)
    }
  }

  return (
    <Panel title="影片封面">
      <Field label="圖片格式">
        <div className="grid grid-cols-2 gap-1">
          {(['jpeg', 'png'] as const).map((f) => (
            <Button key={f} active={format === f} disabled={busy} onClick={() => setFormat(f)}>
              {f === 'jpeg' ? 'JPG' : 'PNG'}
            </Button>
          ))}
        </div>
      </Field>

      <Button
        variant="primary"
        className="w-full py-2"
        disabled={durationMs <= 0 || busy}
        onClick={() => void run()}
      >
        {busy ? '擷取中…' : '擷取目前畫面'}
      </Button>

      {preview && (
        <div className="space-y-2">
          <img
            src={preview.url}
            alt="封面預覽"
            className="mx-auto max-h-48 rounded ring-1 ring-white/10"
          />
          <Button
            className="w-full"
            onClick={() =>
              downloadBlob(preview.blob, `dance-compare-cover-${Date.now()}.${preview.ext}`)
            }
          >
            下載封面({formatTime(preview.atMs)})
          </Button>
        </div>
      )}

      {error && <p className="text-[11px] text-red-400">{error}</p>}

      <p className="text-[11px] leading-relaxed text-white/35">
        先在時間軸停在想要的那一格再擷取。會讀原始影片,所以就算預覽在用低解析版本,
        封面仍是完整解析度,並包含目前的對比版面、裁切與文字標註。
      </p>
    </Panel>
  )
}

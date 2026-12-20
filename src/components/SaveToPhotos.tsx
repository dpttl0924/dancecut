import { useState } from 'react'
import { downloadBlob } from '../lib/export'
import { toFile, type PendingSave } from '../lib/saveFile'
import { Button } from './ui'

/**
 * 匯出完成後的存檔按鈕(只在 iOS 出現)。
 *
 * 不能在匯出完自動叫出分享選單:Safari 規定 share() 要在使用者點擊的當下呼叫,
 * 匯出跑了幾十秒之後那次點擊早就失效了,一定得讓使用者再點一下。
 */
export function SaveToPhotos({ pending, onDone }: { pending: PendingSave; onDone: () => void }) {
  const [error, setError] = useState('')
  const share = async () => {
    setError('')
    try {
      await navigator.share({ files: [toFile(pending)] })
      onDone()
    } catch (err) {
      // 使用者自己關掉分享選單,不算錯誤
      if (err instanceof DOMException && err.name === 'AbortError') return
      setError(err instanceof Error ? err.message : '分享失敗')
    }
  }
  return (
    <div className="space-y-1.5 rounded-md bg-emerald-500/10 p-2 ring-1 ring-emerald-400/30">
      <p className="text-[11px] text-emerald-200">
        完成了({(pending.blob.size / 1048576).toFixed(0)} MB)。按「存到照片」後選「儲存影片」。
      </p>
      <div className="flex gap-1.5">
        <Button variant="primary" className="flex-1" onClick={() => void share()}>
          存到照片
        </Button>
        <Button
          className="flex-1"
          onClick={() => {
            downloadBlob(pending.blob, pending.filename)
            onDone()
          }}
        >
          下載到檔案
        </Button>
      </div>
      {error && <p className="text-[11px] text-red-400">{error}</p>}
    </div>
  )
}

import { useRef, useState } from 'react'
import { useProject } from '../store/useProject'
import { formatSeconds, formatTime } from '../lib/format'
import { MAX_CLIP_SCALE, MIN_CLIP_SCALE, isAudioOnly, type ClipId } from '../lib/types'
import { MEDIA_ACCEPT, isIOSLike } from '../lib/mediaSupport'
import { Button, Field, Panel, Slider, inputClass } from './ui'
import { ConvertToMp4 } from './ConvertToMp4'

/**
 * 手動覆寫用的選項。載入時會實測並自動填入,這裡只是量錯或量不出來時的退路。
 *
 * 含 NTSC 那組小數(23.976 / 29.97 / 59.94):實測值會被吸附到這些數字上,
 * 選單裡沒有的話,量到 29.97 的素材會讓 <select> 顯示空白。
 */
const FPS_OPTIONS = [23.976, 24, 25, 29.97, 30, 50, 59.94, 60, 120]
/** 每按一次縮放的倍率。10% 夠細,又不會按到手痠。 */
const ZOOM_STEP = 1.1

export function ClipPanel({ id, purpose = 'compare' }: { id: ClipId; purpose?: 'compare' | 'cover' | 'music' }) {
  const clip = useProject((s) => s.clips[id])
  const loading = useProject((s) => s.loading)
  const proxy = useProject((s) => s.proxy[id])
  const adjusting = useProject((s) => s.adjustTarget === id)
  const setAdjustTarget = useProject((s) => s.setAdjustTarget)
  const cropping = useProject((s) => s.cropTarget === id)
  const setCropTarget = useProject((s) => s.setCropTarget)
  const setCrop = useProject((s) => s.setCrop)
  const loadClip = useProject((s) => s.loadClip)
  const removeClip = useProject((s) => s.removeClip)
  const resetTransform = useProject((s) => s.resetTransform)
  const toggleMirror = useProject((s) => s.toggleMirror)
  const zoomClip = useProject((s) => s.zoomClip)
  const setOffset = useProject((s) => s.setOffset)
  const nudgeOffset = useProject((s) => s.nudgeOffset)
  const setVolume = useProject((s) => s.setVolume)
  const setFps = useProject((s) => s.setFps)

  const fileRef = useRef<HTMLInputElement>(null)
  const [error, setError] = useState('')

  const pick = async (file: File | undefined) => {
    if (!file) return
    setError('')
    try {
      await loadClip(id, file)
    } catch (err) {
      setError(err instanceof Error ? err.message : '載入失敗')
    }
  }

  const label = id.toUpperCase()
  const accent = id === 'a' ? 'text-blue-300' : 'text-pink-300'
  const inputId = `clip-file-${id}`
  const busy = loading?.id === id

  return (
    <Panel
      title={purpose === 'music' ? '音樂素材' : purpose === 'cover' ? '封面來源影片' : `影片 ${label}`}
      right={
        clip ? (
          <Button variant="ghost" onClick={() => removeClip(id)}>
            移除
          </Button>
        ) : null
      }
    >
      {/*
        sr-only 而不是 hidden:iOS Safari 對 display:none 的 file input 行為不可靠,
        而且這裡改用 <label htmlFor> 觸發,不靠 JS 的 .click() —— 那在 iPhone 上
        是已知會出問題的組合(選完照片回不到網頁、按打勾沒反應)。
      */}
      {/*
        accept 同時列 MIME 萬用字元與副檔名:iPhone 的 .mov 常常被回報成
        空的 MIME type,只寫 video/* 的話檔案會被反灰選不到。
        也接受純音檔 —— 只有參考音樂、沒有舞蹈影片時仍然可以對齊、剪輯、匯出。
      */}
      <input
        id={inputId}
        ref={fileRef}
        type="file"
        accept={purpose === 'cover' ? 'video/*,.mov,.mp4,.m4v,.webm' : MEDIA_ACCEPT}
        className="sr-only"
        onChange={(e) => void pick(e.target.files?.[0])}
      />

      {!clip ? (
        <label
          htmlFor={inputId}
          onDragOver={(e) => e.preventDefault()}
          onDrop={(e) => {
            e.preventDefault()
            void pick(e.dataTransfer.files?.[0])
          }}
          className="upload-zone"
        >
          {busy ? (
            <span className="text-indigo-300">{loading!.stage}</span>
          ) : (
            <><span className="upload-plus">＋</span><strong>{purpose === 'music' ? '選擇音檔或影片' : purpose === 'cover' ? '選擇一段影片' : `選擇影片 ${label}`}</strong><span>{purpose === 'music' ? 'MP3、WAV、M4A 或影片中的音樂' : '點一下匯入，也可以拖曳檔案'}</span></>
          )}
        </label>
      ) : (
        <>
          <div className="text-[11px] leading-relaxed">
            <div className={`truncate font-medium ${accent}`} title={clip.name}>
              {clip.name}
            </div>
            <div className="text-white/40">
              {isAudioOnly(clip) ? '純音訊' : `${clip.width}×${clip.height}`} ·{' '}
              {formatTime(clip.durationMs)}
              {clip.envelope
                ? ` · 音訊已分析${clip.analysisSec !== undefined ? `(${clip.analysisSec.toFixed(1)}s)` : ''}`
                : ' · 音訊分析中…'}
            </div>
            {clip.hdr && (
              <div className="text-amber-300/90">
                HDR 影片:匯出後顏色可能偏灰或過曝,跟預覽不同。可在 iPhone「設定 → 相機 → 錄影」關掉 HDR。
              </div>
            )}
            <ProxyStatus status={proxy.status} progress={proxy.progress} message={proxy.message} />
          </div>

          <details className="advanced"><summary>{purpose === 'music' ? '素材音量與設定' : '畫面與素材設定'}</summary>
          {purpose === 'compare' && <Field label={`時間偏移 ${formatSeconds(clip.offsetMs)}`}>
            <div className="flex flex-wrap gap-1">
              {/* 粗調在時間軸上拖,這裡只留拖不出來的精度 */}
              <Button onClick={() => nudgeOffset(id, -1000 / clip.fps)}>◀ 一格</Button>
              <Button onClick={() => nudgeOffset(id, 1000 / clip.fps)}>一格 ▶</Button>
              <Button variant="ghost" onClick={() => setOffset(id, 0)}>
                歸零
              </Button>
            </div>
            <p className="mt-1 text-[11px] leading-relaxed text-white/35">
              粗調直接在時間軸上拖這支影片的色條,這裡是逐格微調(
              {clip.fps}fps,一格 {(1000 / clip.fps).toFixed(0)}ms)。
              影格率是載入時實測的,量錯的話可以在下面改。
            </p>
          </Field>}

          {purpose !== 'music' && !isAudioOnly(clip) && <><Button
            variant={clip.transform.mirrored ? 'primary' : 'default'}
            className="w-full"
            onClick={() => toggleMirror(id)}
          >
            {clip.transform.mirrored ? '⇋ 鏡像中(左右相反)' : '⇋ 左右鏡像'}
          </Button>
          <p className="text-[11px] leading-relaxed text-white/35">
            {isAudioOnly(clip)
              ? '純音訊沒有畫面,這顆按鈕不會有視覺變化。'
              : '參考影片是鏡像版、或自己對著鏡子拍時打開,兩邊動作才對得上。'}
          </p>

          <div className="rounded-md bg-black/30 p-2 ring-1 ring-white/10">
            <Button
              variant={adjusting ? 'primary' : 'default'}
              className="w-full"
              onClick={() => setAdjustTarget(adjusting ? null : id)}
            >
              {adjusting ? '完成調整' : '用手勢調整畫面'}
            </Button>
            <p className="mt-1.5 text-[11px] leading-relaxed text-white/40">
              {isAudioOnly(clip)
                ? '純音訊沒有畫面可以縮放或移動,佔位框會固定填滿整格。'
                : adjusting
                ? '在畫面上拖曳移動、兩指捏合或滾輪縮放。調整期間頁面不會跟著捲動。'
                : '開啟後可在畫面上直接拖曳與縮放,比拉 slider 快得多。'}
            </p>

            {/* 裁切:只保留畫面的一塊,放大填滿格子。純音檔沒有畫面可裁。 */}
            {!isAudioOnly(clip) && (
              <div className="mt-1.5">
                <div className="flex gap-1">
                  <Button
                    variant={cropping ? 'primary' : 'default'}
                    className="flex-1"
                    onClick={() => setCropTarget(cropping ? null : id)}
                  >
                    {cropping ? '完成裁切' : '裁切畫面'}
                  </Button>
                  {clip.crop && (
                    <Button variant="ghost" onClick={() => setCrop(id, null)}>
                      重設
                    </Button>
                  )}
                </div>
                <p className="mt-1.5 text-[11px] leading-relaxed text-white/40">
                  {cropping
                    ? '拉四角或邊線框出要留的部分,框內可直接拖曳。裁切期間會顯示完整原片,按「完成裁切」才會放大填滿。'
                    : clip.crop
                    ? `已裁切,只留原片的 ${Math.round(clip.crop.w * 100)}% × ${Math.round(clip.crop.h * 100)}%,放大填滿整格。`
                    : '框出要留的部分,其餘捨棄,留下的會放大填滿這一格。匯出跟著一起套用。'}
                </p>
              </div>
            )}

            {/* 滾輪不是每個裝置都有,而且看不到目前倍率會很難回到原點 */}
            <div className="mt-1.5 flex items-center gap-1">
              <Button
                className="flex-1"
                disabled={clip.transform.scale <= MIN_CLIP_SCALE + 1e-6}
                onClick={() => zoomClip(id, 1 / ZOOM_STEP)}
              >
                − 縮小
              </Button>
              <span className="w-14 text-center text-[11px] tabular-nums text-white/70">
                {(clip.transform.scale * 100).toFixed(0)}%
              </span>
              <Button
                className="flex-1"
                disabled={clip.transform.scale >= MAX_CLIP_SCALE - 1e-6}
                onClick={() => zoomClip(id, ZOOM_STEP)}
              >
                放大 +
              </Button>
            </div>

            <div className="mt-1.5 flex items-center justify-between text-[11px] text-white/40">
              <span>
                位移 {clip.transform.offsetX.toFixed(0)}, {clip.transform.offsetY.toFixed(0)}
              </span>
              <Button variant="ghost" onClick={() => resetTransform(id)}>
                重設
              </Button>
            </div>
          </div>

          </>}
          <Slider
            label="音量"
            value={clip.volume}
            min={0}
            max={1}
            step={0.01}
            onChange={(v) => setVolume(id, v)}
            format={(v) => `${(v * 100).toFixed(0)}%`}
          />
          {isIOSLike() && (
            <p className="-mt-1 text-[11px] leading-relaxed text-white/40">
              iPhone / iPad 的瀏覽器不能調影片音量,只分「0% 靜音」和「有聲」。
              兩支都有聲音時系統會互相暫停、畫面會頓,預覽時建議只留一支有聲音。
            </p>
          )}

          {purpose !== 'music' && <div className="flex items-end gap-2">
            <Field label="影格率(自動偵測)">
              <select
                className={inputClass}
                value={clip.fps}
                onChange={(e) => setFps(id, Number(e.target.value))}
              >
                {/* 實測值可能落在選項外(例如刻意的 15fps 縮時),補進去才不會顯示空白 */}
                {[...new Set([...FPS_OPTIONS, clip.fps])]
                  .sort((a, b) => a - b)
                  .map((f) => (
                    <option key={f} value={f}>
                      {f}
                    </option>
                  ))}
              </select>
            </Field>
            {/* 同樣用 label 而不是 JS 觸發 */}
            <label
              htmlFor={inputId}
              className="inline-flex min-h-9 cursor-pointer touch-manipulation items-center justify-center rounded-md bg-white/10 px-3 text-xs font-medium text-white/90 transition select-none hover:bg-white/20"
            >
              {busy ? loading!.stage : '換片'}
            </label>
          </div>}

          {purpose !== 'music' && !isAudioOnly(clip) && <ConvertToMp4 clip={clip} />}
          </details>
          <label htmlFor={inputId} className="replace-source">更換素材</label>
        </>
      )}

      {error && <p className="text-[11px] text-red-400">{error}</p>}
    </Panel>
  )
}

/**
 * 預覽代理檔的狀態。轉檔要幾十秒,不講的話使用者不知道為什麼一開始會頓、
 * 過一陣子又突然變順。
 */
function ProxyStatus({
  status,
  progress,
  message,
}: {
  status: 'none' | 'queued' | 'running' | 'ready' | 'skipped' | 'error'
  progress: number
  message: string
}) {
  if (status === 'none') return null
  if (status === 'queued')
    return <div className="text-white/40">預覽版等音訊分析完再轉(轉好前用原檔預覽)</div>
  if (status === 'running')
    return (
      <div className="text-amber-300/80">
        製作預覽版 {Math.round(progress * 100)}%{message ? `,${message}` : ''}(轉好前用原檔預覽,只需轉一次)
      </div>
    )
  if (status === 'skipped') return <div className="text-white/40">這支解碼很輕,不需要預覽版</div>
  if (status === 'ready')
    return (
      <div className="text-emerald-300/80">
        預覽使用 540p 預覽版{message ? `(${message})` : ''} · 匯出仍用原檔
      </div>
    )
  return <div className="text-white/40" title={message}>預覽版製作失敗,用原檔預覽({message})</div>
}

import { ALL_FORMATS, AudioBufferSink, BlobSource, Input } from 'mediabunny'
import type { InputAudioTrack } from 'mediabunny'

/**
 * 串流解碼音軌的 [startSec, endSec) 這段,拼成一個 AudioBuffer。
 *
 * 匯出混音用。由 audioExport.ts 動態載入(mediabunny 很大)。
 *
 * 為什麼不直接 decodeAudioData:
 *   - 它要整支檔案的 ArrayBuffer。iPhone 拍的 4K 影片動輒 500MB~1GB,
 *     在 iPad 上光是讀進記憶體就可能讓分頁被回收。這裡只讀音軌的區塊,
 *     而且只解輸出範圍那一段。
 *   - iPhone 開空間音訊錄的 .mov 多帶一條 APAC 軌,decodeAudioData 可能直接拒絕;
 *     這裡逐條問 canDecode(),挑第一條解得開的。
 *
 * 回傳的 buffer 第 0 個取樣對應素材的 startSec。
 */
export async function decodeAudioRange(
  ctx: BaseAudioContext,
  file: Blob,
  startSec: number,
  endSec: number,
): Promise<AudioBuffer> {
  const input = new Input({ formats: ALL_FORMATS, source: new BlobSource(file) })
  try {
    const tracks = await input.getAudioTracks()
    if (tracks.length === 0) throw new Error('檔案裡沒有音軌')
    const track = await pickDecodableTrack(tracks)
    if (!track) {
      const codecs = tracks.map((t) => t.codec ?? '未知').join('、')
      throw new Error(`這個瀏覽器解不開音軌編碼(${codecs})`)
    }

    const sr = track.sampleRate
    const channels = Math.max(1, track.numberOfChannels)
    const frames = Math.max(1, Math.ceil((endSec - startSec) * sr))
    const out = ctx.createBuffer(channels, frames, sr)
    const planes = Array.from({ length: channels }, (_, c) => out.getChannelData(c))

    for await (const { buffer, timestamp } of new AudioBufferSink(track).buffers(startSec, endSec)) {
      // 用時間戳對位:第一塊通常從 startSec 之前開始,要切掉前面那截
      const at = Math.round((timestamp - startSec) * sr)
      const skip = Math.max(0, -at)
      const n = Math.min(buffer.length - skip, frames - Math.max(0, at))
      if (n <= 0) continue
      for (let c = 0; c < channels; c++) {
        // 單聲道的來源就兩邊放一樣的
        const src = buffer.getChannelData(Math.min(c, buffer.numberOfChannels - 1))
        planes[c].set(src.subarray(skip, skip + n), Math.max(0, at))
      }
    }
    return out
  } finally {
    input.dispose()
  }
}

async function pickDecodableTrack(tracks: InputAudioTrack[]): Promise<InputAudioTrack | null> {
  for (const t of tracks) {
    try {
      if (await t.canDecode()) return t
    } catch {
      // 問不出來就當作不行,換下一條
    }
  }
  return null
}

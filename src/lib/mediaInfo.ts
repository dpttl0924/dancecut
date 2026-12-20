import { ALL_FORMATS, BlobSource, Input } from 'mediabunny'

/**
 * 載入後在背景讀一次容器資訊:編碼、是不是 HDR。
 *
 * 由 store 動態載入(mediabunny 很大)。只讀檔頭,不解碼,跟檔案大小無關。
 *
 * HDR 為什麼要特別講:iPhone 12 以後預設錄 HDR(HEVC 10-bit、HLG)。
 * 預覽交給系統播放器,看起來正常;但匯出與轉預覽版都要把畫面畫到網頁的 canvas 上,
 * canvas 只有 SDR,各家瀏覽器的色調對應不一樣 —— 成品可能偏灰、偏暗或過曝,
 * 而且跟預覽看到的不一樣。網頁這邊沒辦法可靠地修,只能先講清楚。
 */
export interface MediaInfo {
  codec: string | null
  hdr: boolean
}

export async function probeMediaInfo(file: Blob): Promise<MediaInfo | null> {
  const input = new Input({ formats: ALL_FORMATS, source: new BlobSource(file) })
  try {
    const track = await input.getPrimaryVideoTrack()
    if (!track) return null
    let hdr = false
    try {
      hdr = await track.hasHighDynamicRange()
    } catch {
      hdr = false
    }
    return { codec: track.codec ?? null, hdr }
  } finally {
    input.dispose()
  }
}

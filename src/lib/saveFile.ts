import { downloadBlob } from './export'
import { isIOSLike } from './mediaSupport'

export interface PendingSave {
  blob: Blob
  filename: string
}

/**
 * iPhone / iPad 上能不能用分享選單存檔。
 *
 * 一般的下載在 iOS 上只會進「檔案」App,要存進「照片」還得自己再轉一次。
 * 分享選單裡直接有「儲存影片」。
 */
export function canShareToPhotos(save: PendingSave): boolean {
  if (!isIOSLike() || typeof navigator.canShare !== 'function') return false
  try {
    return navigator.canShare({ files: [toFile(save)] })
  } catch {
    return false
  }
}

/** iOS 走分享選單;其他裝置照舊直接下載。回傳 true = 要顯示存檔按鈕 */
export function offerSave(save: PendingSave, setPending: (s: PendingSave | null) => void) {
  if (canShareToPhotos(save)) setPending(save)
  else downloadBlob(save.blob, save.filename)
}

export function toFile({ blob, filename }: PendingSave) {
  return new File([blob], filename, { type: blob.type || 'video/mp4' })
}


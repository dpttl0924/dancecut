/**
 * 把封裝器寫出來的資料直接累積成 Blob 片段,不放在一整塊 ArrayBuffer 裡。
 *
 * 為什麼:BufferTarget 把整個成品放在一塊會倍數成長的 ArrayBuffer,
 * 最後 `new Blob([buffer])` 又複製一份。3 分鐘高畫質直式約 200MB 以上,
 * 峰值是兩到三倍 —— iPad 上剛好跑到最後一步才被系統回收,前面全白等。
 *
 * 這裡每收到一塊就包成 Blob(Chrome 會在需要時移到磁碟),
 * 封裝器回頭修改檔頭(MP4 的 mdat 長度、WebM 的區段長度)時,
 * 用 Blob.slice 把那一段換掉 —— slice 不會複製資料。
 */
export class BlobWriter {
  private parts: { start: number; blob: Blob }[] = []
  private end = 0

  write(position: number, data: Uint8Array) {
    let pos = position
    let bytes = data
    // 中間有空洞(理論上不會發生)就補零,維持位置正確
    if (pos > this.end) {
      this.append(new Blob([new Uint8Array(pos - this.end)]))
    }
    // 落在已寫過的範圍:覆寫
    if (pos < this.end) {
      const overlap = Math.min(bytes.length, this.end - pos)
      this.overwrite(pos, bytes.subarray(0, overlap))
      pos += overlap
      bytes = bytes.subarray(overlap)
    }
    // 剩下的接在最後
    // Blob 建構時就會複製資料,之後原陣列被重複利用也沒關係
    if (bytes.length > 0) this.append(new Blob([bytes as Uint8Array<ArrayBuffer>]))
  }

  get size() {
    return this.end
  }

  toBlob(type: string): Blob {
    return new Blob(
      this.parts.map((p) => p.blob),
      { type },
    )
  }

  /** 給 mediabunny 的 StreamTarget 用 */
  stream(): WritableStream<{ type: 'write'; data: Uint8Array; position: number }> {
    return new WritableStream({
      write: (chunk) => this.write(chunk.position, chunk.data),
    })
  }

  private append(blob: Blob) {
    this.parts.push({ start: this.end, blob })
    this.end += blob.size
  }

  private overwrite(position: number, data: Uint8Array) {
    const from = position
    const to = position + data.length
    const next: { start: number; blob: Blob }[] = []
    for (const part of this.parts) {
      const partEnd = part.start + part.blob.size
      if (partEnd <= from || part.start >= to) {
        next.push(part)
        continue
      }
      // 這一塊跟覆寫範圍重疊:切成「前段 + 新資料 + 後段」
      if (part.start < from) {
        next.push({ start: part.start, blob: part.blob.slice(0, from - part.start) })
      }
      const a = Math.max(from, part.start)
      const b = Math.min(to, partEnd)
      next.push({ start: a, blob: new Blob([data.slice(a - from, b - from) as Uint8Array<ArrayBuffer>]) })
      if (partEnd > to) {
        next.push({ start: to, blob: part.blob.slice(to - part.start) })
      }
    }
    this.parts = next
  }
}

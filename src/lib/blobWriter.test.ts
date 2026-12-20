import { describe, expect, it } from 'vitest'
import { BlobWriter } from './blobWriter'

const bytes = (...v: number[]) => new Uint8Array(v)
const read = async (w: BlobWriter) => [...new Uint8Array(await w.toBlob('x').arrayBuffer())]

describe('BlobWriter', () => {
  it('依序寫入就是接起來', async () => {
    const w = new BlobWriter()
    w.write(0, bytes(1, 2, 3))
    w.write(3, bytes(4, 5))
    expect(await read(w)).toEqual([1, 2, 3, 4, 5])
  })

  it('回頭覆寫檔頭(MP4 的 mdat 長度)', async () => {
    const w = new BlobWriter()
    w.write(0, bytes(0, 0, 0, 0, 9))
    w.write(5, bytes(8, 7))
    w.write(1, bytes(4, 3))
    expect(await read(w)).toEqual([0, 4, 3, 0, 9, 8, 7])
  })

  it('覆寫跨越兩塊,並且超出結尾的部分接在後面', async () => {
    const w = new BlobWriter()
    w.write(0, bytes(1, 2))
    w.write(2, bytes(3, 4))
    w.write(1, bytes(9, 9, 9, 9))
    expect(await read(w)).toEqual([1, 9, 9, 9, 9])
    expect(w.size).toBe(5)
  })

  it('寫入的陣列之後被改掉也不影響結果', async () => {
    const w = new BlobWriter()
    const buf = bytes(1, 2, 3)
    w.write(0, buf)
    buf[0] = 7
    expect(await read(w)).toEqual([1, 2, 3])
  })
})

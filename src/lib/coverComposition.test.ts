import { describe, expect, it, vi } from 'vitest'
import { drawCover, imageRect, type CoverComposition } from './coverComposition'

const img = (w: number, h: number) => ({ naturalWidth: w, naturalHeight: h }) as HTMLImageElement
const composition = (patch: Partial<CoverComposition> = {}): CoverComposition => ({ base: img(1080, 1920), image: img(600, 400), x: 0.9, y: 0.9, width: 0.5, opacity: 0.7, title: '', ...patch })

describe('封面合成', () => {
  it('圖片保留長寬比，且不會超出畫布', () => {
    const rect = imageRect(composition())
    expect(rect.x + rect.w).toBeCloseTo(1)
    expect(rect.y + rect.h).toBeCloseTo(1)
    expect(rect.w * 1080 / (rect.h * 1920)).toBeCloseTo(1.5)
  })
  it('極高圖片仍能完整放進橫式封面', () => {
    const rect = imageRect(composition({ base: img(1920, 1080), image: img(100, 3000), width: 1, x: -2, y: 3 }))
    expect(rect.h).toBeCloseTo(0.9)
    expect(rect.x).toBe(0)
    expect(rect.y + rect.h).toBeCloseTo(1)
  })
  it('下載與預覽都使用相同的圖片位置、大小與透明度', () => {
    const c = composition()
    const ctx = { canvas: { width: 1080, height: 1920 }, clearRect: vi.fn(), drawImage: vi.fn(), save: vi.fn(), restore: vi.fn(), globalAlpha: 1 }
    drawCover(ctx as unknown as CanvasRenderingContext2D, c)
    const r = imageRect(c)
    expect(ctx.drawImage).toHaveBeenNthCalledWith(1, c.base, 0, 0, 1080, 1920)
    expect(ctx.drawImage).toHaveBeenNthCalledWith(2, c.image, r.x * 1080, r.y * 1920, r.w * 1080, r.h * 1920)
    expect(ctx.globalAlpha).toBe(0.7)
    expect(ctx.restore).toHaveBeenCalled()
  })
})

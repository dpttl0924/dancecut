export interface CoverComposition {
  base: HTMLImageElement | null
  image: HTMLImageElement | null
  x: number
  y: number
  width: number
  opacity: number
  title: string
}
// 預覽、觸控與完整解析度下載共用比例座標。
export function imageRect(c: CoverComposition) {
  const ratio = c.base && c.image ? (c.image.naturalHeight / c.image.naturalWidth) * (c.base.naturalWidth / c.base.naturalHeight) : 1
  const w = Math.min(c.width, 0.9 / ratio), h = w * ratio
  return { x: Math.max(0, Math.min(1 - w, c.x)), y: Math.max(0, Math.min(1 - h, c.y)), w, h }
}
export function drawCover(ctx: CanvasRenderingContext2D, c: CoverComposition) {
  if (!c.base) return
  const w = ctx.canvas.width, h = ctx.canvas.height
  ctx.clearRect(0, 0, w, h); ctx.drawImage(c.base, 0, 0, w, h)
  if (c.image) {
    const r = imageRect(c)
    ctx.save(); ctx.globalAlpha = c.opacity
    ctx.drawImage(c.image, r.x * w, r.y * h, r.w * w, r.h * h); ctx.restore()
  }
  if (c.title.trim()) {
    ctx.save()
    const gradient = ctx.createLinearGradient(0, h * 0.65, 0, h)
    gradient.addColorStop(0, 'transparent'); gradient.addColorStop(1, 'rgba(0,0,0,.78)')
    ctx.fillStyle = gradient; ctx.fillRect(0, h * 0.65, w, h * 0.35)
    ctx.fillStyle = '#fff'; ctx.textAlign = 'center'; ctx.textBaseline = 'bottom'
    ctx.font = `700 ${w * 0.065}px system-ui, "Microsoft JhengHei", sans-serif`
    ctx.fillText(c.title, w / 2, h * 0.93, w * 0.88); ctx.restore()
  }
}

import { useEffect, useRef } from 'react'
import { formatTime } from '../lib/format'
import { Button, Field, Panel, Slider, inputClass } from './ui'
import { drawCover, imageRect } from '../lib/coverComposition'
import type { CoverEditor } from '../hooks/useCoverEditor'

export function CoverPreview({ editor }: { editor: CoverEditor }) {
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const drag = useRef<{ px: number; py: number; x: number; y: number } | null>(null)
  const { composition } = editor
  useEffect(() => {
    const canvas = canvasRef.current
    if (!canvas || !composition.base) return
    canvas.width = composition.base.naturalWidth; canvas.height = composition.base.naturalHeight
    const ctx = canvas.getContext('2d'); if (ctx) drawCover(ctx, composition)
  }, [composition])
  if (!composition.base) return <div className="preview-placeholder">先選一格影片畫面，開始製作封面</div>
  return <div className="cover-preview">
    <canvas ref={canvasRef} aria-label="合成封面預覽，可拖曳上傳的圖片" style={{ aspectRatio: `${composition.base.naturalWidth}/${composition.base.naturalHeight}`, touchAction: composition.image ? 'none' : 'auto' }}
      onPointerDown={e => {
        if (!composition.image) return
        const box = e.currentTarget.getBoundingClientRect()
        const px = (e.clientX - box.left) / box.width, py = (e.clientY - box.top) / box.height, rect = imageRect(composition)
        if (px < rect.x || px > rect.x + rect.w || py < rect.y || py > rect.y + rect.h) return
        e.currentTarget.setPointerCapture(e.pointerId); drag.current = { px, py, x: rect.x, y: rect.y }
      }}
      onPointerMove={e => {
        if (!drag.current) return
        const box = e.currentTarget.getBoundingClientRect(), rect = imageRect(composition)
        const x = drag.current.x + (e.clientX - box.left) / box.width - drag.current.px
        const y = drag.current.y + (e.clientY - box.top) / box.height - drag.current.py
        editor.setPosition(p => ({ ...p, x: Math.max(0, Math.min(1 - rect.w, x)), y: Math.max(0, Math.min(1 - rect.h, y)) }))
      }}
      onPointerUp={() => { drag.current = null }} onPointerCancel={() => { drag.current = null }} />
    <span className="preview-caption">擷取於 {formatTime(editor.atMs)}{composition.image ? ' · 拖曳圖片調整位置' : ''}</span>
  </div>
}

export function CoverControls({ editor, exporting = false }: { editor: CoverEditor; exporting?: boolean }) {
  const { composition } = editor
  return <>
    {exporting ? <Panel title="下載封面">
      <div className="grid grid-cols-2 gap-2">{(['jpeg', 'png'] as const).map(format => <Button key={format} active={editor.format === format} onClick={() => editor.setFormat(format)}>{format === 'jpeg' ? 'JPG' : 'PNG'}</Button>)}</div>
      <p className="helper-text">{composition.base?.naturalWidth} × {composition.base?.naturalHeight} · 包含影片畫面、圖片與標題</p>
      <Button variant="primary" className="w-full" disabled={!composition.base || editor.busy} onClick={() => void editor.save()}>{editor.busy ? '處理中…' : '下載封面'}</Button>
    </Panel> : <>
      <Panel title="疊加圖片" right={composition.image && <Button variant="ghost" onClick={editor.removeImage}>移除</Button>}>
        <input id="cover-image" type="file" accept="image/*,.jpg,.jpeg,.png,.webp" className="sr-only" disabled={editor.busy} onChange={e => { void editor.upload(e.target.files?.[0]); e.target.value = '' }} />
        <label htmlFor="cover-image" className="upload-zone compact">{editor.busy ? '讀取中…' : composition.image ? '更換圖片' : '＋ 上傳圖片'}</label>
        {composition.image ? <>
          <p className="helper-text">直接拖曳預覽中的圖片，調整擺放位置。</p>
          <Slider label="圖片大小" value={composition.width} min={0.12} max={1} step={0.01} onChange={width => editor.setPosition(p => ({ ...p, width }))} format={v => `${Math.round(v * 100)}%`} />
          <Slider label="不透明度" value={composition.opacity} min={0.1} max={1} step={0.05} onChange={editor.setOpacity} format={v => `${Math.round(v * 100)}%`} />
          <div className="grid grid-cols-3 gap-2">{[{ label: '左上', x: 0.05, y: 0.05 }, { label: '右上', x: 0.95 - imageRect(composition).w, y: 0.05 }, { label: '置中', x: (1 - imageRect(composition).w) / 2, y: (1 - imageRect(composition).h) / 2 }].map(p => <Button key={p.label} onClick={() => editor.setPosition(v => ({ ...v, x: p.x, y: p.y }))}>{p.label}</Button>)}</div>
        </> : <p className="helper-text">加入照片、Logo 或透明 PNG，與影片畫面合成。</p>}
      </Panel>
      <Panel title="封面標題"><Field label="文字（選填）"><input className={inputClass} maxLength={60} placeholder="例如：今天也跳得很開心" value={composition.title} onChange={e => editor.setTitle(e.target.value)} /></Field></Panel>
    </>}
    {editor.error && <p role="alert" className="error-message">{editor.error}</p>}
  </>
}

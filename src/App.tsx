import { Fragment, useRef, useState } from 'react'
import { Button } from './components/ui'
import { Icon } from './components/Icon'
import { Stage } from './components/Stage'
import { Timeline } from './components/Timeline'
import { Transport } from './components/Transport'
import { ClipPanel } from './components/ClipPanel'
import { ModePanel } from './components/ModePanel'
import { AlignPanel } from './components/AlignPanel'
import { AnnotationPanel } from './components/AnnotationPanel'
import { CountInPanel } from './components/CountInPanel'
import { TrimPanel } from './components/TrimPanel'
import { CodecPanel } from './components/CodecPanel'
import { ExportPanel } from './components/ExportPanel'
import { CoverControls, CoverPreview } from './components/CoverStudio'
import { useCoverEditor } from './hooks/useCoverEditor'
import { LogPanel } from './components/LogPanel'
import { usePlaybackEngine } from './hooks/usePlaybackEngine'
import { useVideoDiagnostics } from './hooks/useVideoDiagnostics'
import { useMetronome } from './hooks/useMetronome'
import { activateWorkspace, useProject, type Workspace } from './store/useProject'
import { isAudioOnly } from './lib/types'

const TOOLS = {
  compare: { title: '對比影片', description: '兩段舞蹈，放在一起看。', detail: '對齊拍點・剪輯・調整版面', steps: ['匯入', '對齊剪輯', '畫面', '匯出'], action: '開始剪影片', eyebrow: '一起看，才看得更清楚' },
  cover: { title: '製作封面', description: '留住好看的一格，加一點你的風格。', detail: '影片截圖・圖片合成・封面標題', steps: ['選畫面', '圖片與文字', '下載'], action: '開始做封面', eyebrow: '讓喜歡的畫面成為封面' },
  music: { title: '音樂＋預備拍', description: '剪好音樂，數好拍子，準備開跳。', detail: '音檔或影片・剪音樂・加預備拍', steps: ['匯入', '剪音樂', '預備拍', '匯出'], action: '開始剪音樂', eyebrow: '從第一拍，就準備好' },
} as const
const workspaceSteps: Record<Workspace, number> = { compare: 0, cover: 0, music: 0 }

export default function App() {
  const [workspace, setWorkspace] = useState<Workspace | null>(null)
  const open = (id: Workspace) => { activateWorkspace(id); setWorkspace(id) }
  return workspace ? <Editor key={workspace} workspace={workspace} onHome={() => { useProject.getState().setPlaying(false); setWorkspace(null) }} /> : <Home onOpen={open} />
}

function Brand() {
  return <span className="brand"><span className="brand-symbol"><i /><i /><i /><i /></span>countoff<span className="brand-dot">.</span></span>
}

function Home({ onOpen }: { onOpen: (id: Workspace) => void }) {
  return <div className="home-shell">
    <header className="home-header"><Brand /><span className="local-badge"><span />素材留在你的裝置</span></header>
    <main className="home-main">
      <div className="home-intro"><p className="eyebrow">你的舞蹈小工作室</p><h1>今天，想做什麼？</h1><p>從影片到音樂，一次專心做好一件事。</p></div>
      <div className="tool-grid">{(Object.keys(TOOLS) as Workspace[]).map((id, index) => <button key={id} className={`tool-card tool-${id}`} onClick={() => onOpen(id)}>
        <div className="tool-card-top"><span className="tool-icon"><Icon name={id} size={24} /></span><span className="tool-number">0{index + 1}</span></div>
        <div className={`tool-art art-${id}`} aria-hidden="true">{id === 'compare' ? <><span className="art-frame frame-a"><i /></span><span className="art-frame frame-b"><i /></span><span className="art-play">▶</span></> : id === 'cover' ? <><span className="art-photo"><i /><b>MY DANCE</b></span><span className="art-sticker"><Icon name="spark" size={32} /></span></> : <><div className="art-wave">{Array.from({ length: 29 }, (_, n) => <i key={n} style={{ height: `${14 + ((n * 17 + n * n) % 47)}px` }} />)}</div><span className="art-beats"><i>5</i><i>6</i><i>7</i><i>8</i></span></>}</div>
        <h2>{TOOLS[id].title}</h2><p className="tool-description">{TOOLS[id].description}</p><p className="tool-detail">{TOOLS[id].detail}</p>
        <span className="tool-action">{TOOLS[id].action}<Icon name="arrow" size={18} /></span>
      </button>)}</div>
      <footer className="home-footer"><span className="footer-line" />為每一次練習，留下一點進步。<span className="footer-line" /></footer>
    </main>
  </div>
}

function Editor({ workspace, onHome }: { workspace: Workspace; onHome: () => void }) {
  const refs = useRef({ a: { current: null as HTMLVideoElement | null }, b: { current: null as HTMLVideoElement | null } }).current
  usePlaybackEngine(refs); useVideoDiagnostics(refs); useMetronome()
  const [step, setStep] = useState(workspaceSteps[workspace])
  const [focusPreview, setFocusPreview] = useState(false)
  const [exporting, setExporting] = useState(false)
  const cover = useCoverEditor(workspace === 'cover')
  const clips = useProject(s => s.clips)
  const loading = useProject(s => s.loading)
  const adjustTarget = useProject(s => s.adjustTarget)
  const cropTarget = useProject(s => s.cropTarget)
  const countIn = useProject(s => s.countIn)
  const busy = exporting || cover.busy || Boolean(loading)
  const tool = TOOLS[workspace], last = tool.steps.length - 1
  const ready = workspace === 'compare' ? Boolean(clips.a && clips.b) : Boolean(clips.a && (workspace === 'music' || !isAudioOnly(clips.a)))
  const composed = workspace === 'cover' && step > 0
  const adjusting = Boolean(adjustTarget || cropTarget)
  const go = async (target: number) => {
    if (busy || (target > 0 && !ready)) return
    useProject.getState().setPlaying(false)
    useProject.getState().setAdjustTarget(null); useProject.getState().setCropTarget(null)
    if (workspace === 'cover' && step === 0 && target > 0) {
      if (!await cover.capture()) return
    }
    workspaceSteps[workspace] = target
    setStep(target); setFocusPreview(false)
  }

  const controls = workspace === 'compare' ? [
    <Fragment key="import"><ClipPanel id="a" /><ClipPanel id="b" /></Fragment>,
    <Fragment key="trim"><AlignPanel /><TrimPanel /><details className="advanced"><summary>預備拍（選用）</summary><CountInPanel /></details></Fragment>,
    <Fragment key="layout"><ModePanel /><AnnotationPanel /><details className="advanced"><summary>調整個別影片</summary><ClipPanel id="a" /><ClipPanel id="b" /></details></Fragment>,
    <Fragment key="export"><ExportPanel refs={refs} kind="video" onBusyChange={setExporting} /><details className="advanced"><summary>格式與疑難排解</summary><CodecPanel /><LogPanel /></details></Fragment>,
  ] : workspace === 'music' ? [
    <ClipPanel key="import" id="a" purpose="music" />,
    <TrimPanel key="trim" />,
    <CountInPanel key="beats" />,
    <ExportPanel key="export" refs={refs} kind="audio" onBusyChange={setExporting} />,
  ] : [
    <Fragment key="frame"><ClipPanel id="a" purpose="cover" /><ModePanel simple /><p className="helper-text">播放或拖曳時間軸找到喜歡的畫面，按「擷取並繼續」。</p>{cover.error && <p role="alert" className="error-message">{cover.error}</p>}</Fragment>,
    <CoverControls key="compose" editor={cover} />,
    <CoverControls key="download" editor={cover} exporting />,
  ]

  return <div className={`editor-shell workspace-${workspace} ${focusPreview || adjusting ? 'preview-focused' : ''}`}>
    <header className="editor-header"><button className="home-button" onClick={onHome} disabled={busy} aria-label="回到工具首頁"><Icon name="back" size={18} /><span>工具首頁</span></button><div className="editor-title"><Icon name={workspace} size={19} /><h1>{tool.title}</h1></div><span className="editor-brand"><Brand /></span></header>
    <nav className="step-nav" aria-label="製作步驟">{tool.steps.map((label, i) => <button key={label} disabled={busy || (i > 0 && !ready)} aria-current={step === i ? 'step' : undefined} className={step === i ? 'current' : i < step ? 'passed' : ''} onClick={() => void go(i)}><span className="step-number">{i < step ? <Icon name="check" size={14} /> : i + 1}</span><span>{label}</span></button>)}</nav>
    <main className="editor-main">
      <section className={`preview-area ${composed ? 'is-composed' : ''}`} aria-label="預覽">
        <div className="preview-topline"><span>{composed ? '封面預覽' : workspace === 'music' ? '音樂試聽' : '即時預覽'}</span><button className="preview-toggle" onClick={() => setFocusPreview(!focusPreview)}>{focusPreview ? '顯示操作' : '放大預覽'}</button></div>
        <div className={`stage-area ${workspace === 'music' ? 'audio-stage' : ''} ${composed ? 'source-hidden' : ''}`}><Stage refs={refs} emptyMessage={workspace === 'compare' ? '匯入兩段影片，開始對比' : workspace === 'cover' ? '匯入影片，找到喜歡的一格' : '匯入音檔或影片，開始剪音樂'} /></div>
        {composed && <CoverPreview editor={cover} />}
        {workspace === 'music' && <div className="music-preview"><span className="music-disc"><Icon name="music" size={40} /></span><h2>{clips.a?.name || '準備好你的練舞音樂'}</h2><p>{countIn.enabled ? `${countIn.beats} 拍預備拍 · ${countIn.bpm} BPM` : '匯入音檔，或從影片取出音樂'}</p></div>}
        {!composed && <div className="playback-area"><Transport /><Timeline singleTrack={workspace !== 'compare'} /></div>}
        {adjusting && <div className="adjust-done"><span>{cropTarget ? '拖曳邊框，裁出想保留的畫面' : '拖曳移動・雙指縮放'}</span><Button variant="primary" onClick={() => { useProject.getState().setAdjustTarget(null); useProject.getState().setCropTarget(null) }}>完成調整</Button></div>}
      </section>
      <section className="controls-area" aria-label={tool.steps[step]}>
        <div className="controls-heading"><p className="eyebrow">{String(step + 1).padStart(2, '0')} / {String(tool.steps.length).padStart(2, '0')}</p><h2>{tool.steps[step] === '匯入' ? workspace === 'music' ? '放入你的音樂' : '放入兩段影片' : tool.steps[step]}</h2><p>{step === 0 ? tool.eyebrow : workspace === 'cover' ? '讓畫面有你的風格。' : '調整到滿意，再往下一步。'}</p></div>
        <div className="controls-content">{controls[step]}</div>
      </section>
    </main>
    <footer className="editor-footer"><Button variant="ghost" disabled={busy} onClick={() => step > 0 ? void go(step - 1) : onHome()}>{step > 0 ? '上一步' : '回首頁'}</Button><span className="step-hint">{busy ? '處理中，請稍候…' : !ready ? '先匯入素材就可以開始' : step === last ? '準備好了，就下載吧' : '素材只會在此裝置處理'}</span>{step < last ? <Button variant="primary" disabled={!ready || busy} onClick={() => void go(step + 1)}>{workspace === 'cover' && step === 0 ? '擷取並繼續' : '下一步'}<Icon name="arrow" size={16} style={{ marginLeft: 8 }} /></Button> : <span className="footer-ready"><Icon name="check" size={16} />最後一步</span>}</footer>
  </div>
}

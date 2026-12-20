import type { CSSProperties } from 'react'
const paths = {
  compare: 'M4 4h6v16H4z M14 4h6v16h-6z M7 9v6 M17 9v6',
  cover: 'M4 4h16v16H4z M4 16l5-5 4 4 3-3 4 4 M15 8h.01',
  music: 'M9 18V5l11-2v13 M9 8l11-2 M6 15c-4 0-4 6 0 6s4-6 0-6 M17 13c-4 0-4 6 0 6s4-6 0-6',
  arrow: 'M5 12h14 M13 6l6 6-6 6', back: 'M19 12H5 M11 6l-6 6 6 6', check: 'M5 12l4 4L19 6', spark: 'M12 3l2.5 6.5L21 12l-6.5 2.5L12 21l-2.5-6.5L3 12l6.5-2.5z',
} as const
export function Icon({ name, size = 22, style }: { name: keyof typeof paths; size?: number; style?: CSSProperties }) {
  return <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" style={style}><path d={paths[name]} /></svg>
}

import { useEffect, useRef } from 'react'
import { BTC_SIGN, drawBrain, drawCoin, drawRoom, drawWatcher } from './scenery'

type Draw = (g: CanvasRenderingContext2D, w: number, h: number) => void
/** Draws once per size. */
function Picture({ draw, className, sharp = 1.5 }: { draw: Draw; className?: string; sharp?: number }) {
  const ref = useRef<HTMLCanvasElement>(null)
  useEffect(() => {
    const c = ref.current!; let t = 0
    const paint = () => { const k = Math.min(sharp, devicePixelRatio || 1), w = Math.round(c.clientWidth * k), h = Math.round(c.clientHeight * k); if (w < 8 || h < 8 || (c.width === w && c.height === h)) return; c.width = w; c.height = h; draw(c.getContext('2d')!, w, h) }
    const o = new ResizeObserver(() => { clearTimeout(t); t = window.setTimeout(paint, c.width === 300 ? 0 : 200) })
    o.observe(c); return () => { o.disconnect(); clearTimeout(t) }
  }, [])
  return <canvas ref={ref} aria-hidden className={className} />
}
export const Room = ({ className }: { className?: string }) => <Picture draw={drawRoom} className={className} />
export const Watcher = ({ className }: { className?: string }) => <Picture draw={drawWatcher} className={className} />
export const Brain = ({ className }: { className?: string }) => <Picture draw={drawBrain} className={className} sharp={2} />
export const CoinPicture = ({ className }: { className?: string }) => <Picture draw={(g, w) => drawCoin(g, w)} className={className} />

export function Logo({ size = 54 }: { size?: number }) {
  return <svg aria-hidden width={size} height={size} viewBox="0 0 64 64"><path d="M32 3 57 17.5v29L32 61 7 46.500v-29z" fill="#1a0f05" stroke="#ff9d24" strokeWidth="2.4" /><path d="M32 9 52 20.500v23L32 55 12 43.500v-23z" fill="none" stroke="#ff9d24" strokeOpacity=".4" /><g transform="translate(33 32) rotate(12) scale(.25)"><path d={BTC_SIGN} fill="none" stroke="#ffae42" strokeWidth="19" strokeLinejoin="round" /></g></svg>
}
const hue = (s: string) => { let h = 0; for (const c of s) h = (h * 31 + c.charCodeAt(0)) % 360; return h }
/** Round badge for a market: its first letter on a colour of its own. */
export function Coin({ name, size = 24 }: { name: string; size?: number }) {
  const btc = name === 'BTC'
  return <svg aria-hidden width={size} height={size} viewBox="0 0 32 32" className="shrink-0"><circle cx="16" cy="16" r="15" fill={btc ? '#f7931a' : `hsl(${hue(name)} 55% 38%)`} />
    {btc ? <g transform="translate(16.500 16) rotate(12) scale(.13)"><path d={BTC_SIGN} fill="none" stroke="#fff" strokeWidth="20" /></g> : <text x="16" y="21.500" textAnchor="middle" fill="#fff" style={{ font: '700 15px var(--font-sans)' }}>{name[0]}</text>}</svg>
}

import type { ShaderMaterial } from 'three'
import type { Market } from '../lib/types'
import { isRisky } from '../lib/store'

export type Layout = 'globe' | 'factors'
export const COLORS = {
  up: '#20b26c', down: '#ef454a', info: '#f7a600', neutral: '#7f8693', gold: '#ffb921', ai: '#6c9bff', warn: '#ff8a4c', off: '#7f8693', ink: '#f3f4f6', bg: '#0a0b0d',
}
export const R = 12 // globe radius
const clamp = (x: number, a: number, b: number) => Math.min(b, Math.max(a, x))

const hash = (t: string) => { let h = 2166136261; for (let i = 0; i < t.length; i++) h = Math.imul(h ^ t.charCodeAt(i), 16777619); return (h >>> 0) / 4294967296 }
const SMALL = 3 // groups below this size share one sector

/** Do enough markets have a correlation group for their place on the globe to mean something? */
export function hasGroups(ms: Market[]): boolean {
  return ms.length > 0 && ms.filter((m) => m.cluster != null && m.btc_corr != null).length >= ms.length / 2
}

/** Globe: longitude is the correlation group, latitude the rank of the correlation with BTC inside it, height the setup score. */
function globe(ms: Market[]): Map<string, [number, number, number]> {
  const out = new Map<string, [number, number, number]>(), n = ms.length
  if (!n) return out
  const known = hasGroups(ms), size = new Map<number, number>()
  for (const m of ms) if (m.cluster != null && m.cluster >= 0) size.set(m.cluster, (size.get(m.cluster) ?? 0) + 1)
  const key = (m: Market) => (known && m.cluster != null && (size.get(m.cluster) ?? 0) >= SMALL ? m.cluster : 1e9)
  const groups = new Map<number, Market[]>()
  for (const m of ms) { const k = key(m), g = groups.get(k); if (g) g.push(m); else groups.set(k, [m]) }
  let from = 0
  for (const [, g] of [...groups].sort((a, b) => a[0] - b[0])) {
    const width = (g.length / n) * Math.PI * 2
    g.sort((a, b) => (known ? (b.btc_corr ?? 0) - (a.btc_corr ?? 0) : hash(a.symbol) - hash(b.symbol)) || a.symbol.localeCompare(b.symbol))
    g.forEach((m, i) => {
      const y = 0.9 - ((i + 0.5) / g.length) * 1.8, a = from + width * (0.06 + 0.88 * ((0.5 + (i + 1) * 0.6180339887) % 1)) // even spread inside the sector
      const c = Math.sqrt(1 - y * y), r = R + 0.15 + (m.score == null ? 0 : 0.6 + 3 * clamp((m.score - 40) / 60, 0, 1))
      out.set(m.symbol, [Math.cos(a) * c * r, y * r, Math.sin(a) * c * r])
    })
    from += width
  }
  return out
}

/** Node positions from measured values only. Missing values sit at the neutral position. */
export function positions(ms: Market[], mode: Layout): Map<string, [number, number, number]> {
  if (mode === 'globe') return globe([...ms])
  const out = new Map<string, [number, number, number]>()
  const vol = [...ms].sort((a, b) => (a.atr_pct ?? 0) - (b.atr_pct ?? 0) || a.symbol.localeCompare(b.symbol))
  vol.forEach((m, i) => out.set(m.symbol, [((ms.length > 1 ? i / (ms.length - 1) : 0.5) - 0.5) * 44, clamp((m.roc10_atr ?? 0) * 1.7, -10, 10), ((m.rs_rank ?? 0.5) - 0.5) * -44]))
  return out
}

/** Radius from 24h turnover: log scale between 1M and 10B USDT. */
export const radius = (m: Market) => 0.32 + 0.6 * clamp((Math.log10(Math.max(m.turnover, 1)) - 6) / 4, 0, 1)

export function nodeColor(m: Market, held?: 'LONG' | 'SHORT', top?: boolean): string {
  if (m.status === 'analyzing') return COLORS.ai
  if (held) return held === 'LONG' ? COLORS.up : COLORS.down
  if (top) return COLORS.gold
  if (isRisky(m)) return COLORS.warn
  return (m.trend ?? 0) > 0 ? COLORS.up : (m.trend ?? 0) < 0 ? COLORS.down : COLORS.neutral
}
/** Brightness from the opportunity score; markets without a setup stay dim. */
export const brightness = (m: Market, held: boolean) => (held ? 1.5 : m.score == null ? 0.8 : 0.9 + 0.6 * clamp((m.score - 40) / 50, 0, 1))

export function phaseColor(p: string | undefined): string {
  switch (p) {
    case 'SCANNING': return COLORS.info
    case 'ANALYZING': return COLORS.ai
    case 'OPPORTUNITY FOUND': case 'ORDER FILLED': case 'POSITION ACTIVE': return COLORS.up
    case 'ORDER SUBMITTED': case 'RISK WARNING': return COLORS.warn
    case 'EMERGENCY': case 'ERROR': return COLORS.down
    default: return COLORS.off
  }
}

/** Mood of the environment from the real BTC regime. */
export function regimeTint(btc: { trend?: number; regime?: string }): string {
  const r = btc.regime ?? ''
  if (/High vol|Unstable|expansion/.test(r)) return COLORS.warn
  return (btc.trend ?? 0) > 0 ? COLORS.up : (btc.trend ?? 0) < 0 ? COLORS.down : COLORS.info
}

export type Level = 0 | 1 | 2 | 3
/** What each quality level costs. `fps` caps the frame rate of the lowest level to save battery. */
export const QUALITY: Record<Level, { dpr: number; dots: number; particles: number; halo: boolean; bloom: boolean; names: number; fps: number }> = {
  0: { dpr: 1, dots: 700, particles: 0, halo: false, bloom: false, names: 4, fps: 24 },
  1: { dpr: 1.25, dots: 1800, particles: 350, halo: true, bloom: false, names: 8, fps: 0 },
  2: { dpr: 1.75, dots: 3200, particles: 900, halo: true, bloom: true, names: 10, fps: 0 },
  3: { dpr: 2, dots: 6000, particles: 2200, halo: true, bloom: true, names: 14, fps: 0 },
}
export const LEVEL = { low: 0, medium: 1, high: 2, ultra: 3 } as const
/** True when the browser draws 3D on the processor. Edge smoothing on a transparent canvas is then far too slow. */
export const software = (() => {
  let known: boolean | undefined
  return () => (known ??= (() => {
    try {
      const gl = document.createElement('canvas').getContext('webgl2'), info = gl?.getExtension('WEBGL_debug_renderer_info')
      const name = gl ? String(gl.getParameter(info ? info.UNMASKED_RENDERER_WEBGL : gl.RENDERER)) : ''
      gl?.getExtension('WEBGL_lose_context')?.loseContext()
      return /swiftshader|llvmpipe|softpipe|software|basic render/i.test(name)
    } catch { return false }
  })())
})()
export const calm = () => typeof matchMedia !== 'undefined' && matchMedia('(prefers-reduced-motion: reduce)').matches
/** Gives a shader its values by reference. As a prop they would be copied, and later changes would never reach the screen. */
export const bind = (u: ShaderMaterial['uniforms']) => (m: ShaderMaterial | null) => { if (m) m.uniforms = u }

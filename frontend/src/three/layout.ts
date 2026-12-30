import type { Market } from '../lib/types'
import { isRisky } from '../lib/store'

export type Layout = 'clusters' | 'factors'
export const COLORS = {
  up: '#25c281', down: '#f0555e', info: '#4a94f5', ai: '#b77bf3', warn: '#f0a93b', off: '#5a6577', ink: '#e8ecf2',
}
const clamp = (x: number, a: number, b: number) => Math.min(b, Math.max(a, x))

/** Node positions from measured values only. Missing values sit at the neutral position. */
export function positions(ms: Market[], mode: Layout): Map<string, [number, number, number]> {
  const out = new Map<string, [number, number, number]>()
  const y = (m: Market) => clamp((m.roc10_atr ?? 0) * 1.7, -10, 10)
  const vol = new Map([...ms].sort((a, b) => (a.atr_pct ?? 0) - (b.atr_pct ?? 0)).map((m, i) => [m.symbol, ms.length > 1 ? i / (ms.length - 1) : 0.5]))
  if (mode === 'factors') {
    for (const m of ms) out.set(m.symbol, [(vol.get(m.symbol)! - 0.5) * 44, y(m), ((m.rs_rank ?? 0.5) - 0.5) * -44])
    return out
  }
  // One angular sector per correlation cluster; uncorrelated markets (-1) come last.
  const key = (m: Market) => (m.cluster == null || m.cluster < 0 ? 1e6 : m.cluster)
  const sorted = [...ms].sort((a, b) => key(a) - key(b) || (a.rs_rank ?? 0.5) - (b.rs_rank ?? 0.5) || a.symbol.localeCompare(b.symbol))
  sorted.forEach((m, i) => {
    const a = (i / sorted.length) * Math.PI * 2
    const r = 9 + 14 * (1 - clamp(m.btc_corr ?? 0, 0, 1)) + 7 * vol.get(m.symbol)!
    out.set(m.symbol, [Math.cos(a) * r, y(m), Math.sin(a) * r])
  })
  return out
}

/** Radius from 24h turnover on a log scale. */
export const radius = (m: Market) => 0.2 + 0.85 * clamp((Math.log10(Math.max(m.turnover, 1)) - 6.7) / 3.3, 0, 1)

export function nodeColor(m: Market, held?: 'LONG' | 'SHORT'): string {
  if (m.status === 'analyzing') return COLORS.ai
  if (held) return held === 'LONG' ? COLORS.up : COLORS.down
  if (isRisky(m)) return COLORS.warn
  return (m.trend ?? 0) > 0 ? COLORS.up : (m.trend ?? 0) < 0 ? COLORS.down : COLORS.info
}
/** Brightness from the opportunity score; markets without a setup stay dim. */
export const brightness = (m: Market, held: boolean) => (held ? 1.5 : m.score == null ? 0.5 : 0.7 + 0.8 * clamp((m.score - 40) / 50, 0, 1))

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

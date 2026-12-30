import { beforeEach, describe, expect, it } from 'vitest'
import { COLORS, brightness, nodeColor, positions, radius } from '../three/layout'
import { big, pct, price, signed, spct } from './format'
import { matches } from './store'
import type { Market } from './types'

const mk = (symbol: string, x: Partial<Market> = {}) =>
  ({ symbol, base: symbol.replace('USDT', ''), eligible: true, turnover: 1e7, atr_pct: 0.01, roc10_atr: 0, btc_corr: 0.5, rs_rank: 0.5, cluster: -1, trend: 0, score: null, status: '', ...x }) as Market

describe('format', () => {
  it('shows missing values as missing, never as zero', () => {
    for (const f of [price, pct, spct, signed, big]) { expect(f(null)).toBe('–'); expect(f(NaN)).toBe('–') }
  })
  it('signs and scales', () => {
    expect(signed(-1234.5)).toBe('−1,234.50'); expect(spct(0.0123)).toBe('+1.23%'); expect(big(9.59e9)).toBe('9.59B'); expect(big(2.5e12)).toBe('2.50T')
  })
})

describe('3D layout', () => {
  let ms: Market[]
  beforeEach(() => { ms = Array.from({ length: 700 }, (_, i) => mk(`S${i}USDT`, { cluster: i % 9 ? -1 : (i % 4), btc_corr: (i % 100) / 100, atr_pct: i / 1e4, roc10_atr: (i % 13) - 6 })) })
  it('is finite, unique per market and independent of input order', () => {
    for (const mode of ['clusters', 'factors'] as const) {
      const a = positions(ms, mode), b = positions([...ms].reverse(), mode)
      expect(a.size).toBe(700)
      for (const [k, p] of a) { expect(p.every(Number.isFinite)).toBe(true); expect(b.get(k)).toEqual(p) }
    }
  })
  it('puts correlated markets closer to the centre', () => {
    const p = positions([mk('A', { btc_corr: 0.95 }), mk('B', { btc_corr: 0.05 })], 'clusters')
    const r = (s: string) => Math.hypot(p.get(s)![0], p.get(s)![2])
    expect(r('A')).toBeLessThan(r('B'))
  })
  it('maps size, colour and brightness from data', () => {
    expect(radius(mk('A', { turnover: 1e9 }))).toBeGreaterThan(radius(mk('B', { turnover: 1e7 })))
    expect(nodeColor(mk('A', { trend: 1 }))).toBe(COLORS.up)
    expect(nodeColor(mk('A', { trend: 1, status: 'analyzing' }))).toBe(COLORS.ai)
    expect(nodeColor(mk('A', { trend: 1 }), 'SHORT')).toBe(COLORS.down)
    expect(brightness(mk('A', { score: 80 }), false)).toBeGreaterThan(brightness(mk('A', { score: 50 }), false))
  })
  it('handles an empty universe', () => { expect(positions([], 'clusters').size).toBe(0) })
})

describe('filters', () => {
  it('matches by side, positions and text', () => {
    const a = mk('BTCUSDT', { trend: 1 }), none = new Set<string>()
    expect(matches(a, 'bullish', '', none, none)).toBe(true)
    expect(matches(a, 'bearish', '', none, none)).toBe(false)
    expect(matches(a, 'positions', '', new Set(['BTCUSDT']), none)).toBe(true)
    expect(matches(a, 'all', 'eth', none, none)).toBe(false)
  })
})

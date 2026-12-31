import { across, rowOf, scaleOf, ticks } from './liq'
import { assign } from '../three/atlas'
import { plate } from './logos'
import { beforeEach, describe, expect, it } from 'vitest'
import { blocked, ACTIONS } from '../components/Controls'
import { COLORS, brightness, hasGroups, nodeColor, positions, R, radius } from '../three/layout'
import { big, pct, price, signed, spct } from './format'
import { health, trading } from './health'
import { apply, matches, mergeEvents, sets, useStore } from './store'
import type { Ev, Market, Position, Status } from './types'

const mk = (symbol: string, x: Partial<Market> = {}) =>
  ({ symbol, base: symbol.replace('USDT', ''), eligible: true, turnover: 1e7, atr_pct: 1, roc10_atr: 0, btc_corr: 0.5, rs_rank: 0.5, cluster: -1, trend: 0, score: null, status: '', ...x }) as Market

describe('format', () => {
  it('shows missing values as missing, never as zero', () => {
    for (const f of [price, pct, spct, signed, big]) { expect(f(null)).toBe('–'); expect(f(NaN)).toBe('–') }
  })
  it('has no negative zero', () => { expect(signed(-0.001)).toBe('0.00'); expect(spct(-0.00001)).toBe('0.00%') })
  it('signs and scales', () => {
    expect(signed(-1234.5)).toBe('−1,234.50'); expect(spct(0.0123)).toBe('+1.23%'); expect(big(9.59e9)).toBe('9.59B'); expect(big(2.5e12)).toBe('2.50T')
  })
})

describe('3D layout', () => {
  let ms: Market[]
  beforeEach(() => { ms = Array.from({ length: 700 }, (_, i) => mk(`S${i}USDT`, { cluster: i % 9 ? -1 : (i % 4), btc_corr: (i % 100) / 100, atr_pct: i / 100, roc10_atr: (i % 13) - 6 })) })
  it('is finite, unique per market and independent of input order', () => {
    for (const mode of ['globe', 'factors'] as const) {
      const a = positions(ms, mode), b = positions([...ms].reverse(), mode)
      expect(a.size).toBe(700)
      for (const [k, p] of a) { expect(p.every(Number.isFinite)).toBe(true); expect(b.get(k)).toEqual(p) }
    }
  })
  it('puts markets that follow BTC further north and higher scores further out', () => {
    const p = positions([mk('A', { btc_corr: 0.95, cluster: 0 }), mk('B', { btc_corr: 0.05, cluster: 0 }), mk('C', { btc_corr: 0.5, cluster: 0, score: 90 })], 'globe')
    const len = (s: string) => Math.hypot(...p.get(s)!)
    expect(p.get('A')![1]).toBeGreaterThan(p.get('B')![1])
    expect(len('C')).toBeGreaterThan(len('A') + 2); expect(len('A')).toBeCloseTo(R + 0.15)
  })
  it('keeps a correlation group in one sector', () => {
    const list = Array.from({ length: 40 }, (_, i) => mk(`S${i}`, { cluster: i % 4, btc_corr: i / 40 })), p = positions(list, 'globe')
    for (let g = 0; g < 4; g++) for (const m of list.filter((x) => x.cluster === g)) {
      const [x, , z] = p.get(m.symbol)!, turn = ((Math.atan2(z, x) + 2 * Math.PI) % (2 * Math.PI)) / (2 * Math.PI)
      expect(Math.floor(turn * 4)).toBe(g)
    }
  })
  it('says when positions carry no meaning', () => { expect(hasGroups([mk('A', { cluster: null as any })])).toBe(false); expect(hasGroups([mk('A', { cluster: 0 })])).toBe(true) })
  it('maps size, colour and brightness from data', () => {
    expect(radius(mk('A', { turnover: 1e9 }))).toBeGreaterThan(radius(mk('B', { turnover: 1e7 })))
    expect(nodeColor(mk('A', { trend: 1 }))).toBe(COLORS.up)
    expect(nodeColor(mk('A', { trend: 0 }))).toBe(COLORS.neutral)
    expect(nodeColor(mk('A', { trend: 1, status: 'analyzing' }))).toBe(COLORS.ai)
    expect(nodeColor(mk('A', { trend: 1 }), 'SHORT')).toBe(COLORS.down)
    expect(nodeColor(mk('A', { trend: 1 }), undefined, true)).toBe(COLORS.gold)
    expect(nodeColor(mk('A', { trend: 1, regime: 'High volatility' }))).toBe(COLORS.warn)
    expect(brightness(mk('A', { score: 80 }), false)).toBeGreaterThan(brightness(mk('A', { score: 50 }), false))
  })
  it('handles an empty universe', () => { expect(positions([], 'globe').size).toBe(0) })
})

describe('filters', () => {
  it('matches by side, position, favorite, rank and text', () => {
    const a = mk('BTCUSDT', { trend: 1 })
    const none = sets({ positions: [], setups: [], favorites: [], status: null })
    const some = sets({ positions: [{ symbol: 'BTCUSDT' } as Position], setups: [{ symbol: 'BTCUSDT', side: 'SHORT' } as any], favorites: ['BTCUSDT'], status: { lists: { top: ['BTCUSDT'] } } as any })
    expect(matches(a, 'bullish', '', none)).toBe(true); expect(matches(a, 'bearish', '', none)).toBe(false)
    for (const f of ['positions', 'favorites', 'top', 'short', 'setups'] as const) { expect(matches(a, f, '', some)).toBe(true); expect(matches(a, f, '', none)).toBe(false) }
    expect(matches(a, 'long', '', some)).toBe(false); expect(matches(a, 'all', 'eth', none)).toBe(false)
  })
})

const status = (x: object = {}) => ({ mode: 'RUNNING', phase: 'IDLE', ready: true, entries_enabled: true, block_reason: '', kill: [], environment: 'DEMO', simulator: false, startup_error: '', api_errors: 0, latency_ms: 9, ticker_age_s: 1,
  demo: { ok: true, checks: [] }, ws: { connected: true, streams: [] }, ai: { enabled: true, failures: 0, active: {}, status: 'ok', calls_last_hour: 0, calls_per_hour: 60 }, execution: { state: 'operational', detail: '', pending: 0 }, ...x }) as unknown as Status

describe('status lights', () => {
  const level = (s: Status | null, l: any, k: string) => health(s, l).find((h) => h.key === k)!.level
  it('claims nothing without a live link', () => {
    for (const l of ['offline', 'stale', 'connecting'] as const) {
      expect(health(status(), l).filter((h) => h.key !== 'socket').every((h) => h.level === 'unknown')).toBe(true)
      expect(trading(status(), l).level).toBe('unknown')
    }
  })
  it('follows the engine', () => {
    expect(health(status(), 'live').every((h) => h.level === 'ok')).toBe(true)
    expect(level(status({ demo: { ok: false, checks: [] } }), 'live', 'account')).toBe('bad')
    expect(level(status({ simulator: true }), 'live', 'account')).not.toBe('ok')
    expect(level(status({ ticker_age_s: 60 }), 'live', 'data')).toBe('bad')
    expect(level(status({ ws: { connected: false, streams: [] } }), 'live', 'socket')).toBe('warn')
    expect(level(status({ execution: { state: 'failed', detail: '', pending: 0 } }), 'live', 'exec')).toBe('bad')
  })
  it('never shows blocked trading as running', () => {
    expect(trading(status({ entries_enabled: false }), 'live').level).toBe('warn')
    expect(trading(status({ kill: ['daily_loss'] }), 'live').text).toBe('Halted')
  })
})

describe('commands', () => {
  const p = [{ symbol: 'AUSDT', state: 'OPEN' }] as Position[]
  it('are unavailable without a live link, except the emergency stop', () => { for (const k of Object.keys(ACTIONS)) expect(!blocked(k, status(), false, 1)).toBe(k === 'emergency') })
  it('are offered only when they make sense', () => {
    expect(blocked('start', status(), true, 0)).toBeTruthy(); expect(blocked('start', status({ mode: 'STOPPED' }), true, 0)).toBeNull()
    expect(blocked('close', status(), true, 0)).toBeTruthy(); expect(blocked('close', status(), true, 1)).toBeNull()
    expect(blocked('emergency', status(), true, 0)).toBeNull()
  })
  it('do not report positions as closed while one is open', () => {
    const s = status({ kill: ['emergency'], entries_enabled: false })
    expect(ACTIONS.emergency.proof(s, p)).toMatch(/A/); expect(ACTIONS.emergency.proof(s, [])).toBeNull()
    expect(ACTIONS.emergency.proof(status(), [])).toBeTruthy(); expect(ACTIONS.close.proof(status(), p)).toBeTruthy()
    expect(ACTIONS.pause.proof(status(), [])).toBeTruthy()
  })
})

describe('events', () => {
  const ev = (id: string, ts: number, x: object = {}) => ({ id, ts, kind: 'order_submitted', level: 'info', message: '', data: {}, ...x }) as Ev
  it('merges history and live events once, in order', () => { expect(mergeEvents([ev('b', 2), ev('a', 1)], [ev('b', 2), ev('c', 3)]).map((e) => e.id)).toEqual(['a', 'b', 'c']) })
  it('ignores a repeated event', () => {
    useStore.setState({ events: [] })
    apply({ type: 'event', event: ev('x', 1) }); apply({ type: 'event', event: ev('x', 1) })
    expect(useStore.getState().events).toHaveLength(1)
  })
})

describe('logo atlas', () => {
  it('keeps the place of a market and reuses places only when it is full', () => {
    const t = new Map<string, number>()
    expect(assign(t, ['A', 'B', 'C'], 3)).toEqual(['A', 'B', 'C'])
    expect(assign(t, ['C', 'A'], 3)).toEqual([])
    expect(assign(t, ['C', 'D'], 3)).toEqual(['D'])
    expect(t.get('C')).toBe(2); expect(t.get('D')).toBe(0)
    expect(new Set(t.values()).size).toBe(t.size)
  })
  it('puts light behind dark logos only', () => {
    const px = (v: number, a = 255) => new Uint8ClampedArray([v, v, v, a, 0, 0, 0, 0])
    expect(plate(px(10))).toBe('#e8eaee'); expect(plate(px(200))).toBe('#1c1e24'); expect(plate(px(10, 0))).toBe('#1c1e24')
  })
})

describe('liquidation map', () => {
  it('places prices and hours', () => {
    const l = { low: 90, high: 110, hours: [0, 36e5, 72e5] }
    expect(across(l, 100)).toBe(0.5); expect(across(l, 111)).toBeNull(); expect(across(l, 89)).toBeNull()
    expect(rowOf(l, 72e5)).toBe(0); expect(rowOf(l, 0)).toBe(2); expect(rowOf(l, -36e5)).toBeNull(); expect(rowOf(l, 108e5)).toBe(0)
    expect(ticks(53000, 67900, 6)).toEqual([55000, 57500, 60000, 62500, 65000, 67500]); expect(ticks(0.11, 0.19, 4)).toHaveLength(4); expect(scaleOf([])).toBe(1)
    const g = [Array.from({ length: 1000 }, (_, i) => i + 1), [1e9]]; expect(scaleOf(g)).toBeLessThan(1001)
  })
})

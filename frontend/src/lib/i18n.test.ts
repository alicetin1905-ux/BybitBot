import { describe, expect, it } from 'vitest'
import { verdict, type Card } from '../components/Scorecard'
import { say } from './i18n'
import { trust, type Liq } from './liq'
import { NL } from './nl'

const files = import.meta.glob<string>(['../**/*.{ts,tsx}', '!../**/*.test.ts', '!./nl.ts', '!./i18n.ts'], { query: '?raw', import: 'default', eager: true })
const nl = (s: string) => say(s, 'nl')

describe('Dutch', () => {
  it('has a translation with the same values for every text in the source', () => {
    const keys = new Set<string>()
    for (const src of Object.values(files)) for (const m of src.matchAll(/\btr\((?:'((?:\\.|[^'\\])*)'|"((?:\\.|[^"\\])*)")/g)) keys.add((m[1] ?? m[2]).replace(/\\n/g, '\n').replace(/\\(.)/g, '$1'))
    expect(keys.size).toBeGreaterThan(700)
    expect([...keys].filter((k) => !(k in NL))).toEqual([])
    const holes = (s: string) => (s.match(/\{\d\}/g) ?? []).sort().join()
    expect(Object.entries(NL).filter(([k, v]) => holes(k) !== holes(v))).toEqual([])
    expect(Object.keys(NL).filter((k) => !keys.has(k))).toEqual([])
  })
  it('translates sentences of the engine and keeps every number', () => {
    for (const [en, want] of [
      ['Strong bullish trend', 'Sterk stijgende trend'],
      ['BTCUSDT: NO_TRADE, confidence 62% (earlier answer for this signal)', 'BTCUSDT: geen trade, zekerheid 62% (eerder antwoord op dit signaal)'],
      ['ETHUSDT: analysis rate_limited', 'ETHUSDT: analyse: gebruikslimiet bereikt'],
      ['LONG SOLUSDT breakout, score 74.2', 'LONG SOLUSDT uitbraak, score 74.2'],
      ['SOLUSDT LONG failed: stop too tight (0.21%); maximum positions open', 'SOLUSDT LONG afgekeurd: stop te krap (0.21%); maximaal aantal posities open'],
      ['TRIPPED: daily_loss - daily loss 3.10%', 'GEACTIVEERD: dagverlies - dagverlies 3.10%'],
      ['SOLUSDT closed: -12.30 USDT (-1.02R, breakeven stop)', 'SOLUSDT gesloten: -12.30 USDT (-1.02R, stop op instapprijs)'],
      ['net reward/risk too low (1.21 < 1.5)', 'winst / risico te laag (1.21 < 1.5)'],
      ['4H and 1D trend aligned', 'trend op 4H en 1D in dezelfde richting'],
      ['scanned 214 markets in 8.1s: 12 setups, 3 without usable data', '214 markten gescand in 8.1s: 12 setups, 3 zonder bruikbare data'],
      ['kill switch: daily_loss, slippage', 'veiligheidsstop: dagverlies, slippage'],
      ['vetoed by liquidity, risk', 'veto van liquiditeit, risico'],
    ]) expect(nl(en)).toBe(want)
  })
  it('leaves an unknown sentence and English alone', () => { expect(nl('retCode 10001 whatever')).toBe('retCode 10001 whatever'); expect(say('no setup', 'en')).toBe('no setup'); expect(nl('')).toBe('') })
})

describe('conclusions', () => {
  const card = (conclusion: Card['conclusion'], avg_r: number, done = 40) => ({ conclusion, enough: 30, groups: { ai_no: { done, open: 0, repeats: 0, no_fill: 0, avg_r } } }) as unknown as Card
  it('does not judge the AI on too few signals', () => { const [t, d] = verdict(card('early', 0.4, 7)); expect(t).toBe('Too early to say'); expect(d).toContain('7 of 30') })
  it('names a missed gain and an avoided loss without a sign that can be misread', () => {
    expect(verdict(card('wrong', 0.31))[1]).toContain('earned 0.31R'); expect(verdict(card('right', -0.4))[1]).toContain('lost 0.40R'); expect(verdict(card('unclear', -0.05))[1]).toContain('chance')
  })
  it('calls the liquidation map good only when it beats chance', () => {
    const c = (verdict: Liq['check']['verdict'], score: number | null) => trust({ verdict, hours: 60, enough: 48, score, low: 0.5, high: 0.7 })
    expect(c('better', 0.62).good).toBe(true)
    for (const v of ['chance', 'worse', 'early'] as const) expect(c(v, 0.5).good).toBe(false)
    expect(trust({ verdict: 'early', hours: 3, enough: 48, score: null, low: null, high: null }).text).toBe('Check: 3 of 48 hours')
  })
})

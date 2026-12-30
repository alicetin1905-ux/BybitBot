import { useMemo } from 'react'
import { num, pct, signed, spct, tone, usd } from '../lib/format'
import { useStore } from '../lib/store'
import type { Account } from '../lib/types'
import { share } from './Risk'
import { Animated, Period, PERIODS, Spark, usePoll } from './ui'

export interface Perf {
  source: string; days: number; equity: [number, number][]; equity_days: number
  metrics: Record<string, any>; previous: Record<string, any> | null
  pnl: Record<'day' | 'week' | 'month', { period: string; pnl: number; trades: number }[]>
}
interface Point { ts: number; balance: number; equity: number; available: number; unrealised: number; daily_pnl: number; used_margin: number; gross_x: number | null; open_risk: number | null }
interface Card { k: string; v: number | null | undefined; f: (x: number | null | undefined) => string; tip: string; c?: string; note?: string; noteC?: string; hist?: (number | null)[] }

const x2 = (v: number | null | undefined) => (v == null ? '–' : `${num(v)}x`)
const whole = (v: number | null | undefined) => (v == null ? '–' : String(Math.round(v)))
const p1 = (v: number | null | undefined) => pct(v, 1)
const s2 = (v: number | null | undefined) => signed(v), u2 = (v: number | null | undefined) => usd(v), n2 = (v: number | null | undefined) => num(v)

/** Colour of an amount in USDT. Less than a cent is neither a profit nor a loss. */
const money = (x: number | null | undefined) => tone(x == null ? x : Math.round(x * 100))
export const usePerf = () => { const days = useStore((s) => s.days); return usePoll<Perf>(`/performance?days=${days}`, 20000) }

export function Kpis() {
  const { account: a, positions, status, days, conn, link } = useStore()
  const sum = usePoll<Partial<Account> & Record<string, any>>('/account/summary', 5000), perf = usePerf()
  const hist = usePoll<{ points: Point[] }>(`/account/history?hours=${days ? days * 24 : 9600}`, 60000)
  const cards = useMemo<Card[]>(() => {
    const h = hist.data?.points ?? [], m = perf.data?.metrics, b = perf.data?.previous, first = h[0], d = sum.data, ps = PERIODS.find(([n]) => n === days)![1]
    const change = (now: number | undefined, then: number | undefined) => (now == null || !then ? undefined : `${spct(now / then - 1)} since ${days ? `${ps} ago` : 'the start'}`)
    const older = h.length > 1 && (!days || Date.now() - first.ts > days * 864e5 * 0.9)
    const base = h.length > 1 ? (older ? undefined : `history since ${new Date(first.ts).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' })}`) : undefined
    const start = a.starting_balance ?? 0, ex = d?.exposure, r = status?.risk
    const vs = (key: string, f: (x: number) => string) => (!m ? undefined : b?.[key] != null ? `${f(b[key])} in the ${ps} before` : m.trades ? `${m.trades} trades` : 'no closed trades')
    return [
      { k: 'Account balance', v: a.balance, f: u2, tip: 'Bot capital in USDT: starting balance plus the results of closed trades.', hist: h.map((x) => x.balance), note: older ? change(a.balance, first?.balance) : base },
      { k: 'Equity', v: a.equity, f: u2, tip: 'Balance plus open positions at the current mark price. Limits are measured against this value.', hist: h.map((x) => x.equity), note: older ? change(a.equity, first?.equity) : base },
      { k: 'Available', v: a.available, f: u2, tip: 'Equity that is not used as margin.', hist: h.map((x) => x.available), note: a.used_margin != null ? `${usd(a.used_margin)} margin` : undefined },
      { k: 'Realized today', v: d?.daily_realised, f: s2, c: money(d?.daily_realised), tip: 'Net result of trades closed since 00:00 UTC, after fees and funding.', note: d ? `${signed(d.weekly_realised)} this week` : undefined, noteC: money(d?.weekly_realised) },
      { k: 'Unrealized today', v: a.daily_pnl != null && d ? a.daily_pnl - d.daily_realised : null, f: s2, c: money(d?.daily_open), tip: 'Change since 00:00 UTC from positions that are still open, including targets already taken from them.', hist: h.map((x) => x.unrealised), note: a.unrealised != null ? `${signed(a.unrealised)} unrealized now` : undefined, noteC: money(a.unrealised) },
      { k: 'Total PnL', v: a.total_pnl, f: s2, c: money(a.total_pnl), tip: 'Equity minus the starting balance.', hist: h.map((x) => x.equity - start), note: a.total_pnl != null && start ? spct(a.total_pnl / start) : undefined, noteC: money(a.total_pnl) },
      { k: `Win rate, ${ps}`, v: m?.win_rate, f: p1, tip: 'Share of closed trades with a positive net result in the selected period.', note: vs('win_rate', (x) => pct(x, 1)) },
      { k: `Profit factor, ${ps}`, v: m?.profit_factor, f: n2, tip: 'Sum of net profits divided by sum of net losses. Above 1 is profitable. Empty until there is at least one loss.', note: vs('profit_factor', (x) => num(x)) },
      { k: `Max drawdown, ${ps}`, v: m?.max_drawdown, f: (x) => pct(x), tip: 'Largest fall of recorded equity from its peak in the selected period.', note: d ? `${pct(d.drawdown)} now` : undefined },
      { k: 'Active positions', v: positions.filter((p) => p.state === 'OPEN').length, f: whole, tip: 'Open positions confirmed by the exchange.', note: `${positions.filter((p) => p.state !== 'OPEN').length} pending` },
      { k: 'Total exposure', v: ex?.gross_x, f: x2, tip: 'Size of all positions relative to equity. Net exposure subtracts shorts from longs.', hist: h.map((x) => x.gross_x), note: ex ? `net ${num(ex.net_x)}x` : undefined },
      { k: 'Risk usage', v: r?.usage, f: share, c: r?.state === 'SAFE' ? '' : r?.state === 'WARNING' ? 'text-warn' : 'text-down', tip: 'The most used risk limit: loss today, drawdown, open risk, correlated risk, margin or number of positions.', note: r?.state.toLowerCase().replace(/^./, (c) => c.toUpperCase()), noteC: r?.state === 'SAFE' ? 'text-up' : 'text-warn' },
    ]
  }, [a, positions, status?.risk, sum.data, perf.data, hist.data, days])
  return (
    <section aria-label="Key figures" className="px-2 pt-2">
      <div className="mb-1.5 flex items-center gap-3 px-1"><h2 className="text-[13px]">Key figures</h2><Period /><span className="num ml-auto hidden text-[11px] text-dim sm:block" data-tip={link ? `${link.received} messages received, ${link.gaps} gaps, ${link.duplicates} repeated, ${link.invalid} invalid, ${link.reconnects} reconnects${link.lastProblem ? `\nLast problem: ${link.lastProblem}` : ''}` : undefined}>{conn === 'live' && link ? `${link.received.toLocaleString('en-US')} live updates` : ''}</span></div>
      <div className={`grid grid-cols-3 gap-1.5 sm:gap-2 lg:grid-cols-6 min-[106rem]:grid-cols-12 ${conn === 'live' ? '' : 'stale'}`}>
        {cards.map((c) => (
          <div key={c.k} tabIndex={0} data-tip={c.tip} className="surface min-w-0 px-2.5 py-1.5">
            <div className="truncate text-[11px] text-soft">{c.k}</div>
            <div className={`num truncate text-[14px] leading-6 sm:text-[16px] font-medium ${c.c ?? ''}`} data-kpi={c.k.split(',')[0]}><Animated value={c.v} format={c.f} /></div>
            <div className={`num truncate text-[10px] ${c.noteC ?? 'text-dim'}`}>{c.note ?? '\u00a0'}</div>
            <div className="hidden h-5 sm:block">{c.hist && <Spark data={c.hist} label={`${c.k}, recorded history`} />}</div>
          </div>
        ))}
      </div>
    </section>
  )
}

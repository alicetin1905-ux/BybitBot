import { useMemo, type ReactNode } from 'react'
import { LOCALE, num, pct, signed, spct, tone, usd } from '../lib/format'
import { useStore } from '../lib/store'
import type { Account } from '../lib/types'
import { share } from './Risk'
import { Animated, Period, PERIODS, Spark, usePoll } from './ui'
import { say, tr } from '../lib/i18n'

export interface Perf {
  source: string; days: number; equity: [number, number][]; equity_days: number
  metrics: Record<string, any>; previous: Record<string, any> | null
  pnl: Record<'day' | 'week' | 'month', { period: string; pnl: number; trades: number }[]>
}
interface Point { ts: number; balance: number; equity: number; available: number; unrealised: number; daily_pnl: number; used_margin: number; gross_x: number | null; open_risk: number | null }
interface Card { id: string; k: string; v: number | null | undefined; f: (x: number | null | undefined) => string; tip: string; c?: string; note?: string; noteC?: string; hist?: (number | null)[] }

const x2 = (v: number | null | undefined) => (v == null ? '–' : `${num(v)}x`)
const whole = (v: number | null | undefined) => (v == null ? '–' : String(Math.round(v)))
const p1 = (v: number | null | undefined) => pct(v, 1)
const s2 = (v: number | null | undefined) => signed(v), u2 = (v: number | null | undefined) => usd(v), n2 = (v: number | null | undefined) => num(v)

/** Colour of an amount in USDT. Less than a cent is neither a profit nor a loss. */
const money = (x: number | null | undefined) => tone(x == null ? x : Math.round(x * 100))
export const usePerf = () => { const days = useStore((s) => s.days); return usePoll<Perf>(`/performance?days=${days}`, 20000) }

/** Figures and their history. Both card rows below read from here. */
function useCards() {
  const { account: a, positions, status, days } = useStore()
  const sum = usePoll<Partial<Account> & Record<string, any>>('/account/summary', 5000), perf = usePerf()
  const hist = usePoll<{ points: Point[] }>(`/account/history?hours=${days ? days * 24 : 9600}`, 60000)
  return useMemo<Card[]>(() => {
    const h = hist.data?.points ?? [], m = perf.data?.metrics, b = perf.data?.previous, first = h[0], d = sum.data, ps = PERIODS.find(([n]) => n === days)![1]
    const change = (now: number | undefined, then: number | undefined) => (now == null || !then ? undefined : tr('{0} since {1}', spct(now / then - 1), days ? tr('{0} ago', ps) : tr('the start')))
    const older = h.length > 1 && (!days || Date.now() - first.ts > days * 864e5 * 0.9)
    const base = h.length > 1 ? (older ? undefined : tr('history since {0}', new Date(first.ts).toLocaleDateString(LOCALE, { day: 'numeric', month: 'short' }))) : undefined
    const start = a.starting_balance ?? 0, ex = d?.exposure, r = status?.risk
    const vs = (key: string, f: (x: number) => string) => (!m ? undefined : b?.[key] != null ? tr('{0} in the {1} before', f(b[key]), ps) : m.trades ? tr('{0} trades', m.trades) : tr('no closed trades'))
    return [
      { id: 'Account balance', k: tr('Account balance'), v: a.balance, f: u2, tip: tr('Bot capital in USDT: starting balance plus the results of closed trades.'), hist: h.map((x) => x.balance), note: older ? change(a.balance, first?.balance) : base },
      { id: 'Equity', k: tr('Equity'), v: a.equity, f: u2, tip: tr('Balance plus open positions at the current mark price. Limits are measured against this value.'), hist: h.map((x) => x.equity), note: older ? change(a.equity, first?.equity) : base },
      { id: 'Available', k: tr('Available'), v: a.available, f: u2, tip: tr('Equity that is not used as margin.'), hist: h.map((x) => x.available), note: a.used_margin != null ? tr('{0} margin', usd(a.used_margin)) : undefined },
      { id: 'Realized today', k: tr('Realized today'), v: d?.daily_realised, f: s2, c: money(d?.daily_realised), tip: tr('Net result of trades closed since 00:00 UTC, after fees and funding.'), note: d ? tr('{0} this week', signed(d.weekly_realised)) : undefined, noteC: money(d?.weekly_realised) },
      { id: 'Unrealized today', k: tr('Unrealized today'), v: a.daily_pnl != null && d ? a.daily_pnl - d.daily_realised : null, f: s2, c: money(d?.daily_open), tip: tr('Change since 00:00 UTC from positions that are still open, including targets already taken from them.'), hist: h.map((x) => x.unrealised), note: a.unrealised != null ? tr('{0} unrealized now', signed(a.unrealised)) : undefined, noteC: money(a.unrealised) },
      { id: 'Total PnL', k: tr('Total PnL'), v: a.total_pnl, f: s2, c: money(a.total_pnl), tip: tr('Equity minus the starting balance.'), hist: h.map((x) => x.equity - start), note: a.total_pnl != null && start ? spct(a.total_pnl / start) : undefined, noteC: money(a.total_pnl) },
      { id: 'Win rate', k: tr('Win rate, {0}', ps), v: m?.win_rate, f: p1, tip: tr('Share of closed trades with a positive net result in the selected period.'), note: vs('win_rate', (x) => pct(x, 1)) },
      { id: 'Profit factor', k: tr('Profit factor, {0}', ps), v: m?.profit_factor, f: n2, tip: tr('Sum of net profits divided by sum of net losses. Above 1 is profitable. Empty until there is at least one loss.'), note: vs('profit_factor', (x) => num(x)) },
      { id: 'Max drawdown', k: tr('Max drawdown, {0}', ps), v: m?.max_drawdown == null ? m?.max_drawdown : Math.max(m.max_drawdown, a.equity ? 1 - a.equity / Math.max(a.equity, ...perf.data!.equity.map((x) => x[1])) : 0), f: (x) => pct(x), tip: tr('Largest fall of equity from its peak in the selected period: recorded values and the current one.'), note: d ? tr('{0} now', pct(d.drawdown)) : undefined },
      { id: 'Active positions', k: tr('Active positions'), v: positions.filter((p) => p.state === 'OPEN').length, f: whole, tip: tr('Open positions confirmed by the exchange.'), note: tr('{0} pending', positions.filter((p) => p.state !== 'OPEN').length) },
      { id: 'Total exposure', k: tr('Total exposure'), v: ex?.gross_x, f: x2, tip: tr('Size of all positions relative to equity. Net exposure subtracts shorts from longs.'), hist: h.map((x) => x.gross_x), note: ex ? tr('net {0}x', num(ex.net_x)) : undefined },
      { id: 'Risk usage', k: tr('Risk usage'), v: r?.usage, f: share, c: r?.state === 'SAFE' ? '' : r?.state === 'WARNING' ? 'text-warn' : 'text-down', tip: tr('The most used risk limit: loss today, drawdown, open risk, correlated risk, margin or number of positions.'), note: r && say(r.state).toLowerCase().replace(/^./, (c) => c.toUpperCase()), noteC: r?.state === 'SAFE' ? 'text-up' : 'text-warn' },
    ]
  }, [a, positions, status?.risk, sum.data, perf.data, hist.data, days])
}

const LinkCount = () => { const { conn, link } = useStore(); return <span className="num hidden text-[12px] text-dim sm:block" data-tip={link ? tr('{0} messages received, {1} gaps, {2} repeated, {3} invalid, {4} reconnects{5}', link.received, link.gaps, link.duplicates, link.invalid, link.reconnects, link.lastProblem ? tr('\nLast problem: {0}', link.lastProblem) : '') : undefined}>{conn === 'live' && link ? tr('{0} live updates', link.received.toLocaleString('en-US')) : ''}</span> }

/** All twelve figures, for the portfolio. */
export function Kpis() {
  const cards = useCards(), live = useStore((s) => s.conn === 'live')
  return (
    <section aria-label={tr('Key figures')} className="px-2 pt-2">
      <div className="mb-2 flex items-center gap-3 px-1"><h2 className="text-[15px]">{tr('Key figures')}</h2><Period /><span className="ml-auto"><LinkCount /></span></div>
      <div className={`grid grid-cols-2 gap-2.5 sm:grid-cols-3 lg:grid-cols-6 ${live ? '' : 'stale'}`}>
        {cards.map((c) => (
          <div key={c.k} tabIndex={0} data-tip={c.tip} className="surface min-w-0 px-3 py-2">
            <div className="truncate text-[13px] text-soft">{c.k}</div>
            <div className={`num truncate text-[19px] leading-6 font-medium ${c.c ?? ''}`} data-kpi={c.id}><Animated value={c.v} format={c.f} /></div>
            <div className={`num truncate text-[12px] ${c.noteC ?? 'text-dim'}`}>{c.note ?? '\u00a0'}</div>
            <div className="h-5">{c.hist && <Spark data={c.hist} label={tr('{0}, recorded history', c.k)} />}</div>
          </div>
        ))}
      </div>
    </section>
  )
}

/** The six figures above the dashboard. */
export function KpiStrip() {
  const cards = useCards(), { account: a, conn } = useStore(), by = (k: string) => cards.find((c) => c.id === k)!
  const bal = by('Account balance'), eq = by('Equity'), real = by('Realized today'), open = by('Unrealized today'), win = by('Win rate'), pf = by('Profit factor'), dd = by('Max drawdown'), ex = by('Total exposure')
  const start = a.daily_pnl != null && a.equity ? a.equity - a.daily_pnl : 0, day = a.daily_pnl, up = (x: number | null | undefined) => (x == null || Math.abs(x) < 0.005 ? '' : x > 0 ? '▲ ' : '▼ ')
  const box = (k: string, tip: string, value: ReactNode, note: ReactNode, side?: ReactNode) => (
    <div key={k} tabIndex={0} data-tip={tip} className="flex min-w-0 items-center gap-3 bg-panel px-3 py-1.5">
      <div className="min-w-0 flex-1"><div className="truncate text-[12px] text-dim">{k}</div><div className="num truncate text-[18px] leading-6 font-semibold">{value}</div><div className="num truncate text-[12px]">{note}</div></div>
      {side && <div className="w-[34%] max-w-32 shrink-0 max-xl:hidden">{side}</div>}
    </div>)
  const V = ({ c, k = c.id }: { c: Card; k?: string }) => <span data-kpi={k} className={c.c ?? ''}><Animated value={c.v} format={c.f} /></span>
  const unit = <span className="text-[12px] font-normal text-dim"> {tr('USDT')}</span>
  return (
    <section aria-label={tr('Key figures')} className={`grid shrink-0 grid-cols-2 gap-px border-b border-line bg-line md:grid-cols-3 lg:grid-cols-[1.25fr_1.2fr_.8fr_.8fr_1.1fr_1fr] ${conn === 'live' ? '' : 'stale'}`}>
      {box(tr('Account balance'), `${bal.tip}\n${eq.tip}`, <><V c={bal} />{unit}</>, <span className={tone(a.total_pnl)}>{up(a.total_pnl)}{by('Total PnL').note ?? '–'} <span className="text-dim">{tr('equity')} <span data-kpi="Equity"><Animated value={eq.v} format={eq.f} /></span></span></span>, bal.hist && <Spark className="h-9" data={eq.hist!} label={tr('Equity, recorded history')} />)}
      {box(tr('Daily PnL'), tr('Change of equity since 00:00 UTC. Realized is the net result of closed trades, unrealized the change of open positions.'), <><span data-kpi="Daily PnL" className={money(day)}><Animated value={day} format={s2} /></span>{unit}</>, <span className={money(day)}>{up(day)}{start ? spct((day ?? 0) / start) : '–'} <span className="text-dim">{tr('realized')} {real.f(real.v)}</span></span>, open.hist && <Spark className="h-9" data={open.hist} label={tr('Unrealized result, recorded history')} />)}
      {box(win.k, win.tip, <V c={win} />, <span className="text-dim">{win.note ?? '\u00a0'}</span>)}
      {box(pf.k, pf.tip, <V c={pf} />, <span className="text-dim">{pf.note ?? '\u00a0'}</span>)}
      {box(dd.k, dd.tip, <span className={dd.v ? 'text-down' : ''}><V c={dd} /></span>, <span className="text-dim">{dd.note ?? '\u00a0'}</span>, eq.hist && <Spark className="h-9" color="var(--color-down)" data={drawdowns(eq.hist)} label={tr('Drawdown from the peak, recorded history')} />)}
      {box(tr('Total exposure'), ex.tip, <span data-kpi="Total exposure"><Animated value={ex.v} format={p1} /></span>, <span className="text-dim">{ex.note ?? '\u00a0'} {tr('of equity')}</span>, ex.hist?.slice(-10).some(Boolean) && <div className="bars"><Bars data={ex.hist} /></div>)}
    </section>
  )
}
const drawdowns = (h: (number | null)[]) => { let top = 0; return h.map((x) => { if (x == null) return null; top = Math.max(top, x); return top ? 1 - x / top : 0 }) }
/** The last recorded values as bars. */
function Bars({ data }: { data: (number | null)[] }) {
  const v = data.slice(-10).map((x) => x ?? 0), max = Math.max(...v)
  return max ? <div role="img" aria-label={tr('Exposure, last recordings')} className="flex h-9 items-end gap-[3px]">{v.map((x, i) => <span key={i} className="flex-1 bg-info" style={{ height: `${Math.max(2, (x / max) * 100)}%` }} />)}</div> : null
}

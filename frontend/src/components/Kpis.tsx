import { ChartColumnBig, Coins, TrendingDown, Trophy } from 'lucide-react'
import { useMemo, type ReactNode } from 'react'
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

/** Figures and their history. Both card rows below read from here. */
function useCards() {
  const { account: a, positions, status, days } = useStore()
  const sum = usePoll<Partial<Account> & Record<string, any>>('/account/summary', 5000), perf = usePerf()
  const hist = usePoll<{ points: Point[] }>(`/account/history?hours=${days ? days * 24 : 9600}`, 60000)
  return useMemo<Card[]>(() => {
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
      { k: `Max drawdown, ${ps}`, v: m?.max_drawdown == null ? m?.max_drawdown : Math.max(m.max_drawdown, a.equity ? 1 - a.equity / Math.max(a.equity, ...perf.data!.equity.map((x) => x[1])) : 0), f: (x) => pct(x), tip: 'Largest fall of equity from its peak in the selected period: recorded values and the current one.', note: d ? `${pct(d.drawdown)} now` : undefined },
      { k: 'Active positions', v: positions.filter((p) => p.state === 'OPEN').length, f: whole, tip: 'Open positions confirmed by the exchange.', note: `${positions.filter((p) => p.state !== 'OPEN').length} pending` },
      { k: 'Total exposure', v: ex?.gross_x, f: x2, tip: 'Size of all positions relative to equity. Net exposure subtracts shorts from longs.', hist: h.map((x) => x.gross_x), note: ex ? `net ${num(ex.net_x)}x` : undefined },
      { k: 'Risk usage', v: r?.usage, f: share, c: r?.state === 'SAFE' ? '' : r?.state === 'WARNING' ? 'text-warn' : 'text-down', tip: 'The most used risk limit: loss today, drawdown, open risk, correlated risk, margin or number of positions.', note: r?.state.toLowerCase().replace(/^./, (c) => c.toUpperCase()), noteC: r?.state === 'SAFE' ? 'text-up' : 'text-warn' },
    ]
  }, [a, positions, status?.risk, sum.data, perf.data, hist.data, days])
}

const LinkCount = () => { const { conn, link } = useStore(); return <span className="num hidden text-[12px] text-dim sm:block" data-tip={link ? `${link.received} messages received, ${link.gaps} gaps, ${link.duplicates} repeated, ${link.invalid} invalid, ${link.reconnects} reconnects${link.lastProblem ? `\nLast problem: ${link.lastProblem}` : ''}` : undefined}>{conn === 'live' && link ? `${link.received.toLocaleString('en-US')} live updates` : ''}</span> }

/** All twelve figures, for the portfolio. */
export function Kpis() {
  const cards = useCards(), live = useStore((s) => s.conn === 'live')
  return (
    <section aria-label="Key figures" className="px-2 pt-2">
      <div className="mb-2 flex items-center gap-3 px-1"><h2 className="text-[15px]">Key figures</h2><Period /><span className="ml-auto"><LinkCount /></span></div>
      <div className={`grid grid-cols-2 gap-2.5 sm:grid-cols-3 lg:grid-cols-6 ${live ? '' : 'stale'}`}>
        {cards.map((c) => (
          <div key={c.k} tabIndex={0} data-tip={c.tip} className="surface min-w-0 px-3 py-2">
            <div className="truncate text-[13px] text-soft">{c.k}</div>
            <div className={`num truncate text-[19px] leading-6 font-medium ${c.c ?? ''}`} data-kpi={c.k.split(',')[0]}><Animated value={c.v} format={c.f} /></div>
            <div className={`num truncate text-[12px] ${c.noteC ?? 'text-dim'}`}>{c.note ?? '\u00a0'}</div>
            <div className="h-5">{c.hist && <Spark data={c.hist} label={`${c.k}, recorded history`} />}</div>
          </div>
        ))}
      </div>
    </section>
  )
}

/** Part of a whole as a ring. */
function Ring({ share: v, children, size = 62, thick = 8 }: { share: number | null | undefined; children?: ReactNode; size?: number; thick?: number }) {
  const r = (size - thick) / 2, l = 2 * Math.PI * r
  return <span className="relative grid shrink-0 place-items-center text-gold" style={{ width: size, height: size }}><svg aria-hidden width={size} height={size} className="absolute inset-0 -rotate-90"><circle cx={size / 2} cy={size / 2} r={r} fill="none" stroke="var(--color-raised)" strokeWidth={thick} /><circle cx={size / 2} cy={size / 2} r={r} fill="none" stroke="var(--color-info)" strokeWidth={thick} strokeDasharray={`${l * Math.min(1, Math.max(0, v ?? 0))} 9999`} /></svg>{children}</span>
}

/** The six cards above the dashboard. */
export function KpiStrip() {
  const cards = useCards(), { account: a, conn } = useStore(), by = (k: string) => cards.find((c) => c.k.startsWith(k))!
  const bal = by('Account'), eq = by('Equity'), real = by('Realized'), open = by('Unrealized'), win = by('Win'), pf = by('Profit'), dd = by('Max'), ex = by('Total exposure')
  const start = a.daily_pnl != null && a.equity ? a.equity - a.daily_pnl : 0, day = a.daily_pnl, up = (x: number | null | undefined) => (x == null || Math.abs(x) < 0.005 ? '' : x > 0 ? '▲ ' : '▼ ')
  const box = (k: string, tip: string, icon: ReactNode, value: ReactNode, note: ReactNode, side?: ReactNode, red?: boolean) => (
    <div key={k} tabIndex={0} data-tip={tip} className={`flex min-w-0 items-center gap-3 px-3.5 py-2.5 2xl:px-5 ${red ? 'surface-red' : 'surface'}`}>
      <span className="shrink-0 text-info max-sm:hidden lg:max-xl:hidden [filter:drop-shadow(0_0_6px_rgb(255_140_20/.55))]">{icon}</span>
      <div className="min-w-0 flex-1"><div className="truncate text-[14.5px] text-soft">{k}</div><div className="num truncate text-[22px] leading-7 font-medium">{value}</div><div className="num truncate text-[13px]">{note}</div></div>
      {side && <div className="w-[21%] max-w-28 shrink-0 self-end max-2xl:hidden has-[.bars]:max-[1850px]:hidden">{side}</div>}
    </div>)
  const V = ({ c, k = c.k.split(',')[0] }: { c: Card; k?: string }) => <span data-kpi={k} className={c.c ?? ''}><Animated value={c.v} format={c.f} /></span>
  const unit = <span className="text-[13px] text-soft"> USDT</span>
  return (
    <section aria-label="Key figures" className={`grid shrink-0 grid-cols-2 gap-2.5 px-2.5 pt-2.5 md:grid-cols-3 lg:grid-cols-[1.17fr_1.1fr_.82fr_.84fr_1.15fr_.92fr] ${conn === 'live' ? '' : 'stale'}`}>
      {box('Account balance', `${bal.tip}\n${eq.tip}`, <Coins size={46} strokeWidth={1.4} />, <><V c={bal} />{unit}</>, <span className={tone(a.total_pnl)}>{up(a.total_pnl)}{by('Total PnL').note ?? '–'} <span className="text-dim">equity <span data-kpi="Equity"><Animated value={eq.v} format={eq.f} /></span></span></span>, bal.hist && <Spark className="h-14" data={eq.hist!} label="Equity, recorded history" />)}
      {box('Daily PnL', 'Change of equity since 00:00 UTC. Realized is the net result of closed trades, unrealized the change of open positions.', <ChartColumnBig size={44} strokeWidth={1.4} />, <><span data-kpi="Daily PnL" className={money(day)}><Animated value={day} format={s2} /></span>{unit}</>, <span className={money(day)}>{up(day)}{start ? spct((day ?? 0) / start) : '–'} <span className="text-dim">realized {real.f(real.v)}</span></span>, open.hist && <Spark className="h-14" data={open.hist} label="Unrealized result, recorded history" />)}
      {box(win.k, win.tip, <Ring share={win.v}><Trophy size={22} /></Ring>, <V c={win} />, <span className="text-dim">{win.note ?? '\u00a0'}</span>)}
      {box(pf.k, pf.tip, <Trophy size={44} strokeWidth={1.4} />, <V c={pf} />, <span className="text-dim">{pf.note ?? '\u00a0'}</span>)}
      {box(dd.k, dd.tip, <TrendingDown size={46} strokeWidth={1.6} className="text-down" />, <span className={dd.v ? 'text-down' : ''}><V c={dd} /></span>, <span className="text-dim">{dd.note ?? '\u00a0'}</span>, eq.hist && <Spark className="h-14" color="var(--color-down)" data={drawdowns(eq.hist)} label="Drawdown from the peak, recorded history" />, true)}
      {box('Total exposure', ex.tip, <Ring share={ex.v} thick={11} />, <span data-kpi="Total exposure"><Animated value={ex.v} format={p1} /></span>, <span className="text-dim">{ex.note ?? '\u00a0'} of equity</span>, ex.hist?.slice(-10).some(Boolean) && <div className="bars"><Bars data={ex.hist} /></div>)}
    </section>
  )
}
const drawdowns = (h: (number | null)[]) => { let top = 0; return h.map((x) => { if (x == null) return null; top = Math.max(top, x); return top ? 1 - x / top : 0 }) }
/** The last recorded values as bars. */
function Bars({ data }: { data: (number | null)[] }) {
  const v = data.slice(-10).map((x) => x ?? 0), max = Math.max(...v)
  return max ? <div role="img" aria-label="Exposure, last recordings" className="flex h-12 items-end gap-[3px]">{v.map((x, i) => <span key={i} className="flex-1 bg-info" style={{ height: `${Math.max(2, (x / max) * 100)}%` }} />)}</div> : null
}

import { BookOpen, ChartColumn, ChartLine, Gauge, Layers, ListOrdered, Monitor, PlugZap } from 'lucide-react'
import { useState } from 'react'
import { ApiError, post } from '../lib/api'
import { EquityChart } from '../components/Chart'
import { AGENTS, Intelligence, toVerdict, useAnalyses, VerdictView } from '../components/Intelligence'
import { Journal } from '../components/Journal'
import { usePerf } from '../components/Kpis'
import { OrderTable, PositionTable } from '../components/Positions'
import { RiskMonitor, useRisk } from '../components/Risk'
import { useStore, type Quality } from '../lib/store'
import { Empty, KV, Period, Section, Seg, State, Table, usePoll } from '../components/ui'
import { base, num, pct, signed, spct, tone, usd, when, words } from '../lib/format'

const Tile = ({ k, v, sub, c = '', tip }: { k: string; v: string; sub?: string; c?: string; tip?: string }) => (
  <div tabIndex={tip ? 0 : undefined} data-tip={tip} className="surface px-3 py-2"><div className="text-[11px] text-soft">{k}</div><div className={`num text-[17px] ${c}`}>{v}</div><div className="num text-[11px] text-dim">{sub ?? '\u00a0'}</div></div>
)

/** Net result per period. One bar each side of zero, exact values on hover and in the table. */
function PnlBars({ rows }: { rows: { period: string; pnl: number; trades: number }[] }) {
  const max = Math.max(...rows.map((r) => Math.abs(r.pnl)), 1e-9), shown = rows.slice(-60)
  return (
    <div>
      <div className="flex h-44 items-stretch gap-[2px]" role="img" aria-label="Net PnL per period. The table below has the values.">
        {shown.map((r) => (
          <div key={r.period} tabIndex={0} data-tip={`${r.period}\n${signed(r.pnl)} USDT, ${r.trades} ${r.trades === 1 ? 'trade' : 'trades'}`} className="group flex min-w-[3px] max-w-8 flex-1 flex-col hover:bg-raised">
            <div className="flex flex-1 items-end border-b border-edge">{r.pnl > 0 && <span className="w-full rounded-t-[3px] bg-up" style={{ height: `${(r.pnl / max) * 100}%` }} />}</div>
            <div className="flex-1">{r.pnl < 0 && <span className="block w-full rounded-b-[3px] bg-down" style={{ height: `${(-r.pnl / max) * 100}%` }} />}</div>
          </div>))}
      </div>
      <div className="num mt-1 flex justify-between text-[11px] text-dim"><span>{shown[0]?.period}</span><span>{shown.at(-1)?.period}</span></div>
      <details className="mt-2"><summary className="cursor-pointer text-soft">Values</summary><Table head={['Period', 'Net PnL', 'Trades']}>{rows.slice().reverse().map((r) => <tr key={r.period}><td>{r.period}</td><td className={tone(r.pnl)}>{signed(r.pnl)}</td><td>{r.trades}</td></tr>)}</Table></details>
    </div>
  )
}

export function PerformanceView() {
  const p = usePerf(), m = p.data?.metrics, n = m?.trades ?? 0, [unit, setUnit] = useState<'day' | 'week' | 'month'>('day')
  const few = n === 0 ? 'no closed trades' : `${n} trades`
  const group = (k: string, title: string) => m?.[k] && <Section title={title}><Table head={[title.replace('By ', '').replace(/^./, (c) => c.toUpperCase()), 'Trades', 'Win rate', 'Profit factor', 'Average R', 'Net PnL']}>{Object.entries<any>(m[k]).map(([g, x]) => <tr key={g}><td className="font-sans">{words(g)}</td><td>{x.trades}</td><td>{pct(x.win_rate, 0)}</td><td>{num(x.profit_factor)}</td><td className={tone(x.avg_r)}>{signed(x.avg_r)}</td><td className={tone(x.net_pnl)}>{signed(x.net_pnl)}</td></tr>)}</Table></Section>
  return (
    <div className="space-y-2 p-2">
      <div className="flex flex-wrap items-center gap-3"><Period /><span className="text-soft">Closed trades and recorded account values. After fees and funding.</span></div>
      <State s={p}>{p.data && m && <div className="space-y-2">
        <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-6">
          <Tile k="Net PnL" v={signed(m.net_pnl)} c={tone(m.net_pnl)} sub={p.data.previous ? `${signed(p.data.previous.net_pnl)} in the period before` : few} />
          <Tile k="Total return" v={spct(m.return)} c={tone(m.return)} sub="from recorded equity" /><Tile k="Win rate" v={pct(m.win_rate, 1)} sub={few} /><Tile k="Profit factor" v={num(m.profit_factor)} sub={n && m.profit_factor == null ? 'needs a losing trade' : undefined} />
          <Tile k="Max drawdown" v={pct(m.max_drawdown)} /><Tile k="Sharpe ratio" v={num(m.sharpe)} sub={m.sharpe == null ? `${p.data.equity_days} of 30 days recorded` : 'daily results, annualized'} tip="Mean daily return divided by its variation. Shown only from 30 recorded days, because it means nothing before." />
          <Tile k="Average result" v={m.avg_r == null ? '–' : `${signed(m.avg_r)}R`} c={tone(m.avg_r)} sub={m.avg_r_ci95 ? `95%: ${signed(m.avg_r_ci95[0])} to ${signed(m.avg_r_ci95[1])}` : 'interval from 20 trades'} tip="1R is the amount planned to be lost at the stop. If the interval contains zero, no edge is shown." />
          <Tile k="Expectancy" v={signed(m.expectancy)} c={tone(m.expectancy)} sub="USDT per trade" /><Tile k="Average win" v={signed(m.avg_win)} c={tone(m.avg_win)} /><Tile k="Average loss" v={signed(m.avg_loss)} c={tone(m.avg_loss)} /><Tile k="Fees and funding" v={usd(n ? m.fees + m.funding : null)} /><Tile k="Trades" v={String(n)} sub={n ? `${m.max_consecutive_losses} losses in a row at most` : undefined} />
        </div>
        <div className="grid grid-cols-[minmax(0,1fr)] gap-2 lg:grid-cols-2">
          <Section title="Equity curve" icon={ChartLine} right={`Source: ${p.data.source}`}>{p.data.equity.length < 2 ? <Empty>The curve appears after two recordings, one every five minutes</Empty> : <EquityChart data={p.data.equity} from={m.start_equity} />}</Section>
          <Section title="Net PnL" icon={ChartColumn} right={<Seg label="Group by" value={unit} onChange={setUnit} items={[['day', 'Daily'], ['week', 'Weekly'], ['month', 'Monthly']]} />}>{p.data.pnl[unit].length ? <PnlBars rows={p.data.pnl[unit]} /> : <Empty>No closed trades in this period</Empty>}</Section>
          {group('by_strategy', 'By strategy')}{group('by_side', 'By side')}{group('by_exit_reason', 'By exit reason')}{group('by_regime', 'By regime')}
        </div>
      </div>}</State>
    </div>
  )
}

export function PositionsView({ onClose }: { onClose?: (s: string) => void }) {
  const o = usePoll<any[]>('/orders?limit=200', 5000)
  return (
    <div className="space-y-2 p-2">
      <Section title="Open positions" icon={Layers} body="" right="reconciled with the exchange every few seconds"><PositionTable onClose={onClose} full /></Section>
      <Section title="Orders" icon={ListOrdered} body="max-h-[60vh]"><State s={o} empty={o.data?.length ? undefined : 'No orders yet'}>{o.data && <OrderTable rows={o.data} market />}</State></Section>
    </div>
  )
}
export const JournalView = () => <div className="p-2"><Section title="Trade journal" icon={BookOpen} body=""><Journal /></Section></div>

export function AiView() {
  const s = useAnalyses(80), a = usePoll<any>('/ai/agents', 15000), dec = a.data?.decisions ?? {}
  return (
    <div className="grid grid-cols-[minmax(0,1fr)] gap-2 p-2 lg:grid-cols-[minmax(300px,1fr)_2fr]">
      <div className="space-y-2">
        <Intelligence />
        <Section title="Specialists"><State s={a}>{a.data && <><Table head={['Analyst', 'Reports', 'Long', 'Short', 'Neutral']}>{a.data.analysts.map((x: any) => <tr key={x.id} data-tip={x.focus}><td className="font-sans">{AGENTS.find(([k]) => k === x.id)?.[1] ?? x.name}</td><td>{x.analyses}</td>{['LONG', 'SHORT', 'NEUTRAL'].map((k) => <td key={k}>{x.stances[k] ?? 0}</td>)}</tr>)}</Table>
          <p className="mt-2 text-soft">Final decisions: {Object.entries(dec).map(([k, n]) => `${n} ${words(k).toLowerCase()}`).join(', ') || 'none yet'}</p></>}</State></Section>
      </div>
      <Section title="Decision history">
        <State s={s} empty={s.data?.length ? undefined : 'No analyses yet'}><ul className="space-y-2">{s.data?.map((x) => (
          <li key={x.id} className="rounded-md border border-line p-2.5"><div className="mb-1 flex gap-3 text-[12px]"><b className="font-medium">{base(x.symbol)}</b><span className="num text-dim">{when(x.ts)}</span><span className="ml-auto text-soft">score {num(x.data.score, 0)}</span></div><VerdictView folded v={toVerdict(x)} side={x.data.side} /></li>))}</ul></State>
      </Section>
    </div>
  )
}

const LIMITS: [string, string, (x: number) => string][] = [
  ['Risk per trade', 'risk_per_trade', pct], ['Maximum positions', 'max_positions', String], ['Daily loss limit', 'max_daily_loss', pct], ['Drawdown limit', 'max_drawdown', pct], ['Portfolio risk', 'max_portfolio_risk', pct],
  ['Correlated group risk', 'max_group_risk', pct], ['Leverage', 'max_leverage', (x) => `${x}x`], ['Minimum reward / risk', 'min_reward_risk', String], ['Bot capital', 'starting_balance', (x) => `${usd(x, 0)} USDT`]]
export function RiskView() {
  const r = useRisk(), d = r.data
  return (
    <div className="grid grid-cols-[minmax(0,1fr)] gap-2 p-2 lg:grid-cols-3">
      <RiskMonitor />
      <Section title="Limits" icon={Gauge} right="set in the server configuration"><State s={r}>{d && <KV rows={LIMITS.map(([t, k, f]) => [t, f(d.limits[k])])} />}</State></Section>
      <Section title="Kill switches"><State s={r}>{d && <ul className="space-y-1">{d.kill_switches.map((k) => <li key={k.kind} className="flex justify-between gap-3"><span className="text-soft">{words(k.kind)}</span><span className={k.active ? 'text-warn' : 'text-soft'}>{k.active ? `▲ ${k.message}` : 'clear'}{k.manual_reset ? ', manual reset' : ''}</span></li>)}</ul>}</State></Section>
      <Section title="Risk events" className="lg:col-span-3"><State s={r} empty={d && !d.events.length ? 'No risk events' : undefined}><Table head={['Time', 'Type', 'Severity', 'Message']}>{d?.events.map((e) => <tr key={e.id}><td>{when(e.ts)}</td><td>{words(e.kind)}</td><td className={e.severity === 'critical' ? 'text-warn' : 'text-soft'}>{e.severity}</td><td>{e.message}</td></tr>)}</Table></State></Section>
    </div>
  )
}

/** Display settings of this browser, and what the server reports about itself. Trading limits cannot be changed here. */
export function SettingsView() {
  const { quality, set, status: s, link, user } = useStore(), r = useRisk(), d = r.data
  return (
    <div className="grid grid-cols-[minmax(0,1fr)] gap-2.5 p-2 lg:grid-cols-3">
      <Section title="Display" icon={Monitor} right="saved in this browser">
        <p className="mb-1.5 text-soft">3D quality</p><Seg label="3D quality" value={quality} onChange={(v) => set({ quality: v as Quality })} items={[['auto', 'Automatic'], ['low', 'Low'], ['medium', 'Medium'], ['high', 'High'], ['ultra', 'Ultra'], ['off', '3D off']]} />
        <p className="mt-1.5 text-[12.5px] text-dim">Without a graphics card use Low or 3D off. Movement stops when the system asks for reduced motion.</p>
        <p className="mt-4 mb-1.5 text-soft">Reporting period</p><Period />
      </Section>
      <Section title="Trading limits" icon={Gauge} right="set in the server configuration"><State s={r}>{d && <KV rows={LIMITS.map(([t, k, f]) => [t, f(d.limits[k])])} />}</State></Section>
      <Section title="Connection" icon={PlugZap}><KV rows={[['Environment', !s ? '–' : s.simulator ? 'Simulator, not Bybit' : s.environment === 'PAPER' ? 'Paper' : 'Bybit Demo'], ['Signed in as', `${user?.user}, ${user?.role}`], ['AI model', s?.ai.enabled ? `on, ${s.ai.calls_last_hour} of ${s.ai.calls_per_hour} calls this hour${s.ai.subscription ? ', through Claude Code' : ''}` : 'off'], ['Scan timeframe', s ? `${s.base_tf} min` : '–'], ['API response time', s ? `${s.latency_ms} ms` : '–'], ['Messages received', String(link?.received ?? 0)], ['Gaps, repeats, invalid', `${link?.gaps ?? 0}, ${link?.duplicates ?? 0}, ${link?.invalid ?? 0}`], ['Reconnects', String(link?.reconnects ?? 0)]]} /></Section>
    </div>
  )
}

const SOURCES: [string, string][] = [['backtest', 'Backtest (walk-forward)'], ['paper', 'Paper'], ['demo', 'Bybit demo']]
const ci = (m: any) => (m?.avg_r_ci95 ? `${signed(m.avg_r_ci95[0])} to ${signed(m.avg_r_ci95[1])}` : '–')
export function LabView({ operator }: { operator: boolean }) {
  const s = usePoll<any>('/strategies', 20000), b = usePoll<any[]>('/backtests', 5000)
  const [open, setOpen] = useState<number | null>(null)
  const t = s.data?.totals, bt = t?.backtest
  const label = (k: string, n: string) => (k === 'demo' && s.data?.simulator ? 'Simulator (not Bybit)' : n)
  return (
    <div className="space-y-3 p-3">
      <Section title="Does the strategy work?" right="After fees, spread, slippage and funding">
        <State s={s}>
          <Table head={['Source', 'Trades', 'Win rate', 'Profit factor', 'Average R', '95% interval', 'Max drawdown', 'Net PnL']}>{SOURCES.map(([k, n]) => { const m = t?.[k]; return <tr key={k}><td>{label(k, n)}</td>{m?.trades ? <><td>{m.trades}</td><td>{pct(m.win_rate, 1)}</td><td>{num(m.profit_factor)}</td><td className={tone(m.avg_r)}>{signed(m.avg_r)}</td><td>{ci(m)}</td><td>{pct(m.max_drawdown, 1)}</td><td className={tone(m.net_pnl)}>{signed(m.net_pnl)}</td></> : <td colSpan={7} className="text-dim">No results yet</td>}</tr> })}</Table>
          {bt?.avg_r_ci95 && bt.avg_r_ci95[0] <= 0 && <p className="mt-2 text-warn">The walk-forward result does not show an edge: the interval for the average trade includes zero or lies below it. Treat demo trading as an experiment.</p>}
        </State>
      </Section>
      <Section title="Strategies"><State s={s}><Table head={['Strategy', 'Version', 'Active', 'Signals', 'Backtest R', 'Paper R', `${label('demo', 'Demo')} R`, 'Idea']}>{s.data?.strategies.map((x: any) => <tr key={x.name}><td className="font-medium">{x.name}</td><td>{x.versions.at(-1)?.version}</td><td>{x.enabled ? 'yes' : 'no'}</td><td>{x.signals}</td>{['backtest', 'paper', 'demo'].map((k) => <td key={k}>{x.results[k] ? <><span className={tone(x.results[k].avg_r)}>{signed(x.results[k].avg_r)}</span> <span className="text-dim">({x.results[k].trades})</span></> : '–'}</td>)}<td className="whitespace-normal text-soft">{x.description}</td></tr>)}</Table></State></Section>
      <Section title="Research runs" right="Historical data, separate from paper and demo results">
        {operator && <NewRun onDone={b.reload} />}
        <State s={b} empty={b.data?.length ? undefined : 'No runs yet'}><Table head={['Started', 'Name', 'Status', 'Trades', 'Average R', '95% interval', 'Return', 'Max drawdown', '']}>{b.data?.map((r) => { const m = r.results.out_of_sample ?? r.results.full; return <tr key={r.id}><td>{when(r.ts)}</td><td>{r.name}</td><td title={r.error} className={r.status === 'FAILED' ? 'text-warn' : ''}>{r.status.toLowerCase()}{r.error && `: ${r.error}`}</td><td>{m?.trades ?? '–'}</td><td className={tone(m?.avg_r)}>{signed(m?.avg_r)}</td><td>{ci(m)}</td><td>{spct(m?.return, 1)}</td><td>{pct(m?.max_drawdown, 1)}</td><td>{r.status === 'DONE' && <button onClick={() => setOpen(open === r.id ? null : r.id)} className="rounded border border-line px-2 py-0.5 hover:bg-raised">{open === r.id ? 'Hide' : 'Details'}</button>}</td></tr> })}</Table></State>
        {open != null && <RunDetail id={open} />}
      </Section>
    </div>
  )
}
function RunDetail({ id }: { id: number }) {
  const s = usePoll<any>(`/backtests/${id}`), r = s.data?.results
  const table = r?.folds?.table ?? r?.sensitivity?.table
  const fmt = (k: string, v: any) => (v == null ? '–' : /start|end/.test(k) ? new Date(v).toISOString().slice(0, 10) : Array.isArray(v) ? v.map((x) => (typeof x === 'number' ? num(x) : x)).join(', ') : typeof v === 'number' ? (Number.isInteger(v) ? v : num(v, 3)) : v)
  return <div className="mt-3 border-t border-line pt-3"><State s={s}>
    {r?.full?.equity?.length > 1 && <EquityChart data={r.full.equity} from={r.full.start_equity} />}
    {table && <Table head={Object.keys(table[0]).map(words)}>{table.map((x: any, i: number) => <tr key={i}>{Object.entries(x).map(([k, v]) => <td key={k}>{fmt(k, v)}</td>)}</tr>)}</Table>}
    <div className="mt-3 grid gap-4 md:grid-cols-2">{['by_strategy', 'by_regime'].map((k) => { const g = (r?.out_of_sample ?? r?.full)?.[k]; return g && <Table key={k} head={[k === 'by_strategy' ? 'Strategy' : 'Regime', 'Trades', 'Win rate', 'Average R', 'Net PnL']}>{Object.entries<any>(g).map(([n, m]) => <tr key={n}><td>{n}</td><td>{m.trades}</td><td>{pct(m.win_rate, 0)}</td><td className={tone(m.avg_r)}>{signed(m.avg_r)}</td><td>{signed(m.net_pnl)}</td></tr>)}</Table> })}</div>
  </State></div>
}
function NewRun({ onDone }: { onDone: () => void }) {
  const [err, setErr] = useState('')
  const inp = 'mt-1 block rounded border border-line bg-bg px-2 py-1.5 text-ink'
  return (
    <form className="mb-3 flex flex-wrap items-end gap-3 text-soft" onSubmit={async (e) => {
      e.preventDefault(); const f = new FormData(e.currentTarget); setErr('')
      try { await post('/backtests', { kind: f.get('kind'), start: f.get('start'), end: f.get('end'), tf: f.get('tf'), min_score: Number(f.get('min_score')) }); onDone() } catch (x) { setErr((x as ApiError).message) }
    }}>
      <label>Study<select name="kind" className={inp}><option value="single">Single run</option><option value="walk_forward">Walk-forward</option><option value="sensitivity">Sensitivity</option></select></label>
      <label>Timeframe<select name="tf" defaultValue="60" className={inp}><option value="15">15m</option><option value="30">30m</option><option value="60">1H</option></select></label>
      <label>From<input type="date" name="start" required defaultValue="2023-01-01" className={inp} /></label><label>To<input type="date" name="end" required defaultValue="2024-11-01" className={inp} /></label>
      <label>Minimum score<input type="number" name="min_score" min={0} max={100} defaultValue={70} className={`${inp} w-24`} /></label>
      <button className="rounded border border-line px-3 py-1.5 text-ink hover:bg-raised">Run study</button>{err && <span role="alert" className="text-warn">{err}</span>}
    </form>
  )
}

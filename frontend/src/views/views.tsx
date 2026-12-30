import { useState } from 'react'
import { ApiError, post } from '../lib/api'
import { EquityChart } from '../components/Chart'
import { Activity } from '../components/Activity'
import { AiPanel, RiskPanel, useRisk, VerdictView } from '../components/Panels'
import { KV, Section, State, Table, usePoll } from '../components/ui'
import { num, pct, signed, spct, tone, usd, when, words } from '../lib/format'
import type { Verdict } from '../lib/types'

function Tile({ k, v, sub, c = '' }: { k: string; v: string; sub?: string; c?: string }) {
  return <div className="rounded-md border border-line bg-panel px-3 py-2"><div className="text-[11px] text-soft">{k}</div><div className={`num text-lg ${c}`}>{v}</div>{sub && <div className="num text-[11px] text-dim">{sub}</div>}</div>
}

export function PortfolioView({ onClose }: { onClose?: (s: string) => void }) {
  const a = usePoll<Record<string, any>>('/account/summary', 3000), p = usePoll<any>('/performance', 30000)
  const d = a.data, m = p.data?.metrics
  return (
    <div className="space-y-3 p-3">
      <State s={a}>{d && <div className="grid grid-cols-2 gap-2 sm:grid-cols-4 xl:grid-cols-7">
        <Tile k="Equity" v={usd(d.equity)} sub={`Balance ${usd(d.balance)}`} /><Tile k="Available" v={usd(d.available)} sub={`Margin used ${usd(d.used_margin)}`} />
        <Tile k="Unrealised PnL" v={signed(d.unrealised)} c={tone(d.unrealised)} /><Tile k="Realised PnL" v={signed(d.realised)} c={tone(d.realised)} sub={`${d.trades} trades`} />
        <Tile k="Today" v={signed(d.daily_pnl)} c={tone(d.daily_pnl)} sub="including open positions" /><Tile k="Week, realised" v={signed(d.weekly_realised)} c={tone(d.weekly_realised)} /><Tile k="Month, realised" v={signed(d.monthly_realised)} c={tone(d.monthly_realised)} />
        <Tile k="Win rate" v={pct(d.win_rate, 1)} /><Tile k="Profit factor" v={num(d.profit_factor)} /><Tile k="Drawdown now" v={pct(d.drawdown)} sub={m?.max_drawdown != null ? `Largest ${pct(m.max_drawdown)}` : undefined} />
        <Tile k="Open positions" v={String(d.open_positions)} /><Tile k="Gross exposure" v={`${num(d.exposure?.gross_x)}x`} sub={`Net ${num(d.exposure?.net_x)}x`} /><Tile k="Average result" v={m?.avg_r != null ? `${signed(m.avg_r)}R` : '–'} /><Tile k="Exchange account" v={usd(d.account_equity, 0)} sub="only the bot's capital is traded" />
      </div>}</State>
      <Section title="Equity" right={d && `Source: ${words(d.environment).toLowerCase()}`}>
        <State s={p} empty={p.data && p.data.equity.length < 2 ? 'The curve appears after a few minutes of running' : undefined}>{p.data && <EquityChart data={p.data.equity} from={m.start_equity} />}</State>
      </Section>
      <div className="h-80 overflow-hidden rounded-md border border-line"><Activity onClose={onClose} /></div>
    </div>
  )
}

export function AiView() {
  const s = usePoll<any[]>('/ai/analyses?limit=60', 10000), a = usePoll<any>('/ai/agents', 15000)
  return (
    <div className="grid gap-3 p-3 lg:grid-cols-3">
      <div className="space-y-3">
        <Section title="Now"><AiPanel /></Section>
        <Section title="Analysts"><State s={a}><Table head={['Analyst', 'Reports', 'Long / short / neutral']}>{a.data?.analysts.map((x: any) => <tr key={x.id} title={x.focus}><td>{x.name}</td><td>{x.analyses}</td><td>{x.stances.LONG ?? 0} / {x.stances.SHORT ?? 0} / {x.stances.NEUTRAL ?? 0}</td></tr>)}</Table></State></Section>
      </div>
      <Section title="Decision history" className="lg:col-span-2">
        <State s={s} empty={s.data?.length ? undefined : 'No analyses yet'}><ul className="space-y-2">{s.data?.map((x) => {
          const v: Verdict = { status: x.status, decision: x.decision, confidence: x.confidence, rationale: x.data.rationale, disagreements: x.data.disagreements ?? [], reports: x.reports, latency_s: x.data.latency_s, model: x.model }
          return <li key={x.id} className="rounded border border-line p-2"><div className="num mb-1 text-[11px] text-dim">{when(x.ts)}, proposed {x.data.side}, score {num(x.data.score, 0)}</div><VerdictView s={{ symbol: x.symbol, side: x.data.side, ai: v }} /></li>
        })}</ul></State>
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
    <div className="grid gap-3 p-3 lg:grid-cols-3">
      <Section title="Exposure"><RiskPanel full /></Section>
      <Section title="Limits" right="set in the server configuration"><State s={r}>{d && <KV rows={LIMITS.map(([t, k, f]) => [t, f(d.limits[k])])} />}</State></Section>
      <Section title="Kill switches"><State s={r}>{d && <ul className="space-y-1">{d.kill_switches.map((k) => <li key={k.kind} className="flex justify-between gap-3"><span className="text-soft">{words(k.kind)}</span><span className={k.active ? 'text-warn' : 'text-soft'}>{k.active ? `▲ ${k.message}` : 'clear'}{k.manual_reset ? ', manual reset' : ''}</span></li>)}</ul>}</State></Section>
      <Section title="Risk events" className="lg:col-span-3"><State s={r} empty={d && !d.events.length ? 'No risk events' : undefined}><Table head={['Time', 'Type', 'Severity', 'Message']}>{d?.events.map((e) => <tr key={e.id}><td>{when(e.ts)}</td><td>{words(e.kind)}</td><td className={e.severity === 'critical' ? 'text-warn' : 'text-soft'}>{e.severity}</td><td>{e.message}</td></tr>)}</Table></State></Section>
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

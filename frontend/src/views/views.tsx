import { BookOpen, ChartColumn, ChartLine, Gauge, Layers, ListOrdered, Monitor, PlugZap } from 'lucide-react'
import { useState } from 'react'
import { ApiError, post } from '../lib/api'
import { EquityChart } from '../components/Chart'
import { AGENTS, Intelligence, toVerdict, useAnalyses, VerdictView } from '../components/Intelligence'
import { Journal } from '../components/Journal'
import { usePerf } from '../components/Kpis'
import { OrderTable, PositionTable } from '../components/Positions'
import { Notifications } from '../components/Notifications'
import { Scorecard } from '../components/Scorecard'
import { RiskMonitor, useRisk } from '../components/Risk'
import { useStore, type Quality } from '../lib/store'
import { Empty, KV, Period, Section, Seg, State, Table, usePoll } from '../components/ui'
import { base, num, pct, signed, spct, tone, usd, when, words } from '../lib/format'
import { lang, say, setLang, tr } from '../lib/i18n'

const Tile = ({ k, v, sub, c = '', tip }: { k: string; v: string; sub?: string; c?: string; tip?: string }) => (
  <div tabIndex={tip ? 0 : undefined} data-tip={tip} className="surface px-3 py-2"><div className="text-[11px] text-soft">{k}</div><div className={`num text-[17px] ${c}`}>{v}</div><div className="num text-[11px] text-dim">{sub ?? '\u00a0'}</div></div>
)

/** Net result per period. One bar each side of zero, exact values on hover and in the table. */
function PnlBars({ rows }: { rows: { period: string; pnl: number; trades: number }[] }) {
  const max = Math.max(...rows.map((r) => Math.abs(r.pnl)), 1e-9), shown = rows.slice(-60)
  return (
    <div>
      <div className="flex h-44 items-stretch gap-[2px]" role="img" aria-label={tr('Net PnL per period. The table below has the values.')}>
        {shown.map((r) => (
          <div key={r.period} tabIndex={0} data-tip={`${r.period}\n${signed(r.pnl)} USDT, ${r.trades} ${r.trades === 1 ? tr('trade') : tr('trades')}`} className="group flex min-w-[3px] max-w-8 flex-1 flex-col hover:bg-raised">
            <div className="flex flex-1 items-end border-b border-edge">{r.pnl > 0 && <span className="w-full rounded-t-[3px] bg-up" style={{ height: `${(r.pnl / max) * 100}%` }} />}</div>
            <div className="flex-1">{r.pnl < 0 && <span className="block w-full rounded-b-[3px] bg-down" style={{ height: `${(-r.pnl / max) * 100}%` }} />}</div>
          </div>))}
      </div>
      <div className="num mt-1 flex justify-between text-[11px] text-dim"><span>{shown[0]?.period}</span><span>{shown.at(-1)?.period}</span></div>
      <details className="mt-2"><summary className="cursor-pointer text-soft">{tr('Values')}</summary><Table head={[tr('Period'), tr('Net PnL'), tr('Trades')]}>{rows.slice().reverse().map((r) => <tr key={r.period}><td>{r.period}</td><td className={tone(r.pnl)}>{signed(r.pnl)}</td><td>{r.trades}</td></tr>)}</Table></details>
    </div>
  )
}

export function PerformanceView() {
  const p = usePerf(), m = p.data?.metrics, n = m?.trades ?? 0, [unit, setUnit] = useState<'day' | 'week' | 'month'>('day')
  const few = n === 0 ? tr('no closed trades') : tr('{0} trades', n)
  const group = (k: string, title: string) => m?.[k] && <Section title={title}><Table head={[title.replace(/^(By|Per) /, '').replace(/^./, (c) => c.toUpperCase()), tr('Trades'), tr('Win rate'), tr('Profit factor'), tr('Average R'), tr('Net PnL')]}>{Object.entries<any>(m[k]).map(([g, x]) => <tr key={g}><td className="font-sans">{words(g)}</td><td>{x.trades}</td><td>{pct(x.win_rate, 0)}</td><td>{num(x.profit_factor)}</td><td className={tone(x.avg_r)}>{signed(x.avg_r)}</td><td className={tone(x.net_pnl)}>{signed(x.net_pnl)}</td></tr>)}</Table></Section>
  return (
    <div className="space-y-2 p-2">
      <div className="flex flex-wrap items-center gap-3"><Period /><span className="text-soft">{tr('Closed trades and recorded account values. After fees and funding.')}</span></div>
      <State s={p}>{p.data && m && <div className="space-y-2">
        <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-6">
          <Tile k={tr('Net PnL')} v={signed(m.net_pnl)} c={tone(m.net_pnl)} sub={p.data.previous ? tr('{0} in the period before', signed(p.data.previous.net_pnl)) : few} />
          <Tile k={tr('Total return')} v={spct(m.return)} c={tone(m.return)} sub={tr('from recorded equity')} /><Tile k={tr('Win rate')} v={pct(m.win_rate, 1)} sub={few} /><Tile k={tr('Profit factor')} v={num(m.profit_factor)} sub={n && m.profit_factor == null ? tr('needs a losing trade') : undefined} />
          <Tile k={tr('Max drawdown')} v={pct(m.max_drawdown)} /><Tile k={tr('Sharpe ratio')} v={num(m.sharpe)} sub={m.sharpe == null ? tr('{0} of 30 days recorded', p.data.equity_days) : tr('daily results, annualized')} tip={tr('Mean daily return divided by its variation. Shown only from 30 recorded days, because it means nothing before.')} />
          <Tile k={tr('Average result')} v={m.avg_r == null ? '–' : `${signed(m.avg_r)}R`} c={tone(m.avg_r)} sub={m.avg_r_ci95 ? `95%: ${signed(m.avg_r_ci95[0])}${tr(' to ')}${signed(m.avg_r_ci95[1])}` : tr('interval from 20 trades')} tip={tr('1R is the amount planned to be lost at the stop. If the interval contains zero, no edge is shown.')} />
          <Tile k={tr('Expectancy')} v={signed(m.expectancy)} c={tone(m.expectancy)} sub={tr('USDT per trade')} /><Tile k={tr('Average win')} v={signed(m.avg_win)} c={tone(m.avg_win)} /><Tile k={tr('Average loss')} v={signed(m.avg_loss)} c={tone(m.avg_loss)} /><Tile k={tr('Fees and funding')} v={usd(n ? m.fees + m.funding : null)} /><Tile k={tr('Trades')} v={String(n)} sub={n ? tr('{0} losses in a row at most', m.max_consecutive_losses) : undefined} />
        </div>
        <div className="grid grid-cols-[minmax(0,1fr)] gap-2 lg:grid-cols-2">
          <Section title={tr('Equity curve')} icon={ChartLine} right={tr('Source: {0}', p.data.source)}>{p.data.equity.length < 2 ? <Empty>{tr('The curve appears after two recordings, one every five minutes')}</Empty> : <EquityChart data={p.data.equity} from={m.start_equity} />}</Section>
          <Section title={tr('Net PnL')} icon={ChartColumn} right={<Seg label={tr('Group by')} value={unit} onChange={setUnit} items={[['day', tr('Daily')], ['week', tr('Weekly')], ['month', tr('Monthly')]]} />}>{p.data.pnl[unit].length ? <PnlBars rows={p.data.pnl[unit]} /> : <Empty>{tr('No closed trades in this period')}</Empty>}</Section>
          {group('by_strategy', tr('By strategy'))}{group('by_side', tr('By side'))}{group('by_exit_reason', tr('By exit reason'))}{group('by_regime', tr('By regime'))}
        </div>
      </div>}</State>
    </div>
  )
}

export function PositionsView({ onClose }: { onClose?: (s: string) => void }) {
  const o = usePoll<any[]>('/orders?limit=200', 5000)
  return (
    <div className="space-y-2 p-2">
      <Section title={tr('Open positions')} icon={Layers} body="" right={tr('reconciled with the exchange every few seconds')}><PositionTable onClose={onClose} full /></Section>
      <Section title={tr('Orders')} icon={ListOrdered} body="max-h-[60vh]"><State s={o} empty={o.data?.length ? undefined : tr('No orders yet')}>{o.data && <OrderTable rows={o.data} market />}</State></Section>
    </div>
  )
}
export const JournalView = () => <div className="p-2"><Section title={tr('Trade journal')} icon={BookOpen} body=""><Journal /></Section></div>

export function AiView() {
  const s = useAnalyses(80), a = usePoll<any>('/ai/agents', 15000), dec = a.data?.decisions ?? {}
  return (
    <div className="grid grid-cols-[minmax(0,1fr)] gap-2 p-2 lg:grid-cols-[minmax(300px,1fr)_2fr]">
      <div className="space-y-2">
        <Intelligence />
        <Section title={tr('Specialists')}><State s={a}>{a.data && <><Table head={[tr('Analyst'), tr('Reports'), tr('Long'), tr('Short'), tr('Neutral')]}>{a.data.analysts.map((x: any) => <tr key={x.id} data-tip={say(x.focus)}><td className="font-sans">{AGENTS.find(([k]) => k === x.id)?.[1] ?? x.name}</td><td>{x.analyses}</td>{['LONG', 'SHORT', 'NEUTRAL'].map((k) => <td key={k}>{x.stances[k] ?? 0}</td>)}</tr>)}</Table>
          <p className="mt-2 text-soft">{tr('Final decisions:')} {Object.entries(dec).map(([k, n]) => `${n} ${words(k).toLowerCase()}`).join(', ') || tr('none yet')}</p></>}</State></Section>
      </div>
      <div className="space-y-2">
      <Scorecard />
      <Section title={tr('Decision history')}>
        <State s={s} empty={s.data?.length ? undefined : tr('No analyses yet')}><ul className="space-y-2">{s.data?.map((x) => (
          <li key={x.id} className="rounded-md border border-line p-2.5"><div className="mb-1 flex gap-3 text-[12px]"><b className="font-medium">{base(x.symbol)}</b><span className="num text-dim">{when(x.ts)}</span><span className="ml-auto text-soft">{tr('score')} {num(x.data.score, 0)}</span></div><VerdictView folded v={toVerdict(x)} side={x.data.side} /></li>))}</ul></State>
      </Section>
      </div>
    </div>
  )
}

const LIMITS: [string, string, (x: number) => string][] = [
  [tr('Risk per trade'), 'risk_per_trade', pct], [tr('Maximum positions'), 'max_positions', String], [tr('Daily loss limit'), 'max_daily_loss', pct], [tr('Drawdown limit'), 'max_drawdown', pct], [tr('Portfolio risk'), 'max_portfolio_risk', pct],
  [tr('Correlated group risk'), 'max_group_risk', pct], [tr('Leverage'), 'max_leverage', (x) => `${x}x`], [tr('Minimum reward / risk'), 'min_reward_risk', String], [tr('Bot capital'), 'starting_balance', (x) => `${usd(x, 0)} USDT`]]
export function RiskView() {
  const r = useRisk(), d = r.data
  return (
    <div className="grid grid-cols-[minmax(0,1fr)] gap-2 p-2 lg:grid-cols-3">
      <RiskMonitor />
      <Section title={tr('Limits')} icon={Gauge} right={tr('set in the server configuration')}><State s={r}>{d && <KV rows={LIMITS.map(([t, k, f]) => [t, f(d.limits[k])])} />}</State></Section>
      <Section title={tr('Kill switches')}><State s={r}>{d && <ul className="space-y-1">{d.kill_switches.map((k) => <li key={k.kind} className="flex justify-between gap-3"><span className="text-soft">{words(k.kind)}</span><span className={k.active ? 'text-warn' : 'text-soft'}>{k.active ? `▲ ${say(k.message)}` : tr('clear')}{k.manual_reset ? tr(', manual reset') : ''}</span></li>)}</ul>}</State></Section>
      <Section title={tr('Risk events')} className="lg:col-span-3"><State s={r} empty={d && !d.events.length ? tr('No risk events') : undefined}><Table head={[tr('Time'), tr('Type'), tr('Severity'), tr('Message')]}>{d?.events.map((e) => <tr key={e.id}><td>{when(e.ts)}</td><td>{words(e.kind)}</td><td className={e.severity === 'critical' ? 'text-warn' : 'text-soft'}>{say(e.severity)}</td><td>{say(e.message)}</td></tr>)}</Table></State></Section>
    </div>
  )
}

/** Display settings of this browser, and what the server reports about itself. Trading limits cannot be changed here. */
export function SettingsView() {
  const { quality, set, status: s, link, user } = useStore(), r = useRisk(), d = r.data
  return (
    <div className="grid grid-cols-[minmax(0,1fr)] gap-2.5 p-2 lg:grid-cols-3">
      <Section title={tr('Display')} icon={Monitor} right={tr('saved in this browser')}>
        <p className="mb-1.5 text-soft">{tr('3D quality')}</p><Seg label={tr('3D quality')} value={quality} onChange={(v) => set({ quality: v as Quality })} items={[['auto', tr('Automatic')], ['low', tr('Low')], ['medium', tr('Medium')], ['high', tr('High')], ['ultra', tr('Ultra')], ['off', tr('3D off')]]} />
        <p className="mt-1.5 text-[12.5px] text-dim">{tr('Without a graphics card use Low or 3D off. Movement stops when the system asks for reduced motion.')}</p>
        <p className="mt-4 mb-1.5 text-soft">{tr('Reporting period')}</p><Period />
        <p className="mt-4 mb-1.5 text-soft">{tr('Language')}</p><Seg label={tr('Language')} value={lang} onChange={(v) => { if (v !== lang) setLang(v) }} items={[['nl', 'Nederlands'], ['en', 'English']]} />
      </Section>
      <Section title={tr('Trading limits')} icon={Gauge} right={tr('set in the server configuration')}><State s={r}>{d && <KV rows={LIMITS.map(([t, k, f]) => [t, f(d.limits[k])])} />}</State></Section>
      <Notifications operator={user?.role === 'operator'} />
      <Section title={tr('Connection')} icon={PlugZap}><KV rows={[[tr('Environment'), !s ? '–' : s.simulator ? tr('Simulator, not Bybit') : s.environment === 'PAPER' ? tr('Paper') : tr('Bybit Demo')], [tr('Signed in as'), `${user?.user}, ${say(user?.role)}`], [tr('AI model'), s?.ai.enabled ? tr('on, {0} of {1} calls this hour{2}', s.ai.calls_last_hour, s.ai.calls_per_hour, s.ai.subscription ? tr(', through Claude Code') : '') : tr('Off')], [tr('Scan timeframe'), s ? tr('{0} min', s.base_tf) : '–'], [tr('API response time'), s ? `${s.latency_ms} ms` : '–'], [tr('Messages received'), String(link?.received ?? 0)], [tr('Gaps, repeats, invalid'), `${link?.gaps ?? 0}, ${link?.duplicates ?? 0}, ${link?.invalid ?? 0}`], [tr('Reconnects'), String(link?.reconnects ?? 0)]]} /></Section>
    </div>
  )
}

const SOURCES: [string, string][] = [['backtest', tr('Backtest (walk-forward)')], ['paper', tr('Paper')], ['demo', tr('Bybit demo')]]
const ci = (m: any) => (m?.avg_r_ci95 ? `${signed(m.avg_r_ci95[0])}${tr(' to ')}${signed(m.avg_r_ci95[1])}` : '–')
export function LabView({ operator }: { operator: boolean }) {
  const s = usePoll<any>('/strategies', 20000), b = usePoll<any[]>('/backtests', 5000)
  const [open, setOpen] = useState<number | null>(null)
  const t = s.data?.totals, bt = t?.backtest
  const label = (k: string, n: string) => (k === 'demo' && s.data?.simulator ? tr('Simulator (not Bybit)') : n)
  return (
    <div className="space-y-3 p-3">
      <Section title={tr('Does the strategy work?')} right={tr('After fees, spread, slippage and funding')}>
        <State s={s}>
          <Table head={[tr('Source'), tr('Trades'), tr('Win rate'), tr('Profit factor'), tr('Average R'), tr('95% interval'), tr('Max drawdown'), tr('Net PnL')]}>{SOURCES.map(([k, n]) => { const m = t?.[k]; return <tr key={k}><td>{label(k, n)}</td>{m?.trades ? <><td>{m.trades}</td><td>{pct(m.win_rate, 1)}</td><td>{num(m.profit_factor)}</td><td className={tone(m.avg_r)}>{signed(m.avg_r)}</td><td>{ci(m)}</td><td>{pct(m.max_drawdown, 1)}</td><td className={tone(m.net_pnl)}>{signed(m.net_pnl)}</td></> : <td colSpan={7} className="text-dim">{tr('No results yet')}</td>}</tr> })}</Table>
          {bt?.avg_r_ci95 && bt.avg_r_ci95[0] <= 0 && <p className="mt-2 text-warn">{tr('The walk-forward result does not show an edge: the interval for the average trade includes zero or lies below it. Treat demo trading as an experiment.')}</p>}
        </State>
      </Section>
      <Section title={tr('Strategies')}><State s={s}><Table head={[tr('Strategy'), tr('Version'), tr('Active'), tr('Signals'), tr('Backtest R'), tr('Paper R'), `${label('demo', tr('Demo'))} R`, tr('Idea')]}>{s.data?.strategies.map((x: any) => <tr key={x.name}><td className="font-medium">{say(x.name)}</td><td>{x.versions.at(-1)?.version}</td><td>{x.enabled ? tr('yes') : tr('no')}</td><td>{x.signals}</td>{['backtest', 'paper', 'demo'].map((k) => <td key={k}>{x.results[k] ? <><span className={tone(x.results[k].avg_r)}>{signed(x.results[k].avg_r)}</span> <span className="text-dim">({x.results[k].trades})</span></> : '–'}</td>)}<td className="min-w-64 whitespace-normal text-soft">{say(x.description)}</td></tr>)}</Table></State></Section>
      <Section title={tr('Research runs')} right={tr('Historical data, separate from paper and demo results')}>
        {operator && <NewRun onDone={b.reload} />}
        <State s={b} empty={b.data?.length ? undefined : tr('No runs yet')}><Table head={[tr('Started'), tr('Name'), tr('Status'), tr('Trades'), tr('Average R'), tr('95% interval'), tr('Return'), tr('Max drawdown'), '']}>{b.data?.map((r) => { const m = r.results.out_of_sample ?? r.results.full; return <tr key={r.id}><td>{when(r.ts)}</td><td>{r.name}</td><td title={r.error} className={r.status === 'FAILED' ? 'text-warn' : ''}>{say(r.status.toLowerCase())}{r.error && `: ${r.error}`}</td><td>{m?.trades ?? '–'}</td><td className={tone(m?.avg_r)}>{signed(m?.avg_r)}</td><td>{ci(m)}</td><td>{spct(m?.return, 1)}</td><td>{pct(m?.max_drawdown, 1)}</td><td>{r.status === 'DONE' && <button onClick={() => setOpen(open === r.id ? null : r.id)} className="rounded border border-line px-2 py-0.5 hover:bg-raised">{open === r.id ? tr('Hide') : tr('Details')}</button>}</td></tr> })}</Table></State>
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
    <div className="mt-3 grid gap-4 md:grid-cols-2">{['by_strategy', 'by_regime'].map((k) => { const g = (r?.out_of_sample ?? r?.full)?.[k]; return g && <Table key={k} head={[k === 'by_strategy' ? tr('Strategy') : tr('Regime'), tr('Trades'), tr('Win rate'), tr('Average R'), tr('Net PnL')]}>{Object.entries<any>(g).map(([n, m]) => <tr key={n}><td>{words(n)}</td><td>{m.trades}</td><td>{pct(m.win_rate, 0)}</td><td className={tone(m.avg_r)}>{signed(m.avg_r)}</td><td>{signed(m.net_pnl)}</td></tr>)}</Table> })}</div>
  </State></div>
}
function NewRun({ onDone }: { onDone: () => void }) {
  const [err, setErr] = useState('')
  const inp = 'mt-1 block rounded border border-line bg-bg px-2 py-1.5 text-ink'
  return (
    <form className="mb-3 flex flex-wrap items-end gap-3 text-soft" onSubmit={async (e) => {
      e.preventDefault(); const f = new FormData(e.currentTarget); setErr('')
      try { await post('/backtests', { kind: f.get('kind'), start: f.get('start'), end: f.get('end'), tf: f.get('tf'), min_score: Number(f.get('min_score')) }); onDone() } catch (x) { setErr(say((x as ApiError).message)) }
    }}>
      <label>{tr('Study')}<select name="kind" className={inp}><option value="single">{tr('Single run')}</option><option value="walk_forward">{tr('Walk-forward')}</option><option value="sensitivity">{tr('Sensitivity')}</option></select></label>
      <label>{tr('Timeframe')}<select name="tf" defaultValue="60" className={inp}><option value="15">15m</option><option value="30">30m</option><option value="60">1H</option></select></label>
      <label>{tr('From')}<input type="date" name="start" required defaultValue="2023-01-01" className={inp} /></label><label>{tr('To')}<input type="date" name="end" required defaultValue="2024-11-01" className={inp} /></label>
      <label>{tr('Minimum score')}<input type="number" name="min_score" min={0} max={100} defaultValue={70} className={`${inp} w-24`} /></label>
      <button className="rounded border border-line px-3 py-1.5 text-ink hover:bg-raised">{tr('Run study')}</button>{err && <span role="alert" className="text-warn">{err}</span>}
    </form>
  )
}

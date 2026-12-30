import { useMemo } from 'react'
import { base, num, price, words } from '../lib/format'
import { useStore } from '../lib/store'
import type { Setup } from '../lib/types'
import { Empty, KV, Meter, SideTag, usePoll } from './ui'

export function ScanProgress() {
  const s = useStore((x) => x.status)
  if (!s?.ready) return <Empty>{s?.startup_error ? 'The engine could not start yet' : 'Loading market history…'}</Empty>
  const p = s.progress, l = s.lists
  return (
    <div className="space-y-3">
      <Meter label={p.running ? 'Scanning' : 'Last scan complete'} value={p.analysed} max={Math.max(p.total, 1)} plain text={`${p.analysed} / ${p.total}`} />
      <KV rows={[['Discovered', l.discovered], ['Eligible', l.eligible], ['High liquidity', l.high_liquidity], ['Filtered out', l.rejected], ['Temporarily blocked', l.blocked],
        ['Under AI analysis', l.analysing], ['Setups found', l.setups], ['Above threshold', l.ranked], ['Open positions', l.positions], ['Scan time', p.duration_s == null ? '–' : `${p.duration_s}s`]]} />
    </div>
  )
}

export function Opportunities({ limit = 12 }: { limit?: number }) {
  const { setups, select, selected } = useStore()
  if (!setups.length) return <Empty>No setups in the latest scan</Empty>
  return (
    <ul className="-mx-1 space-y-0.5">
      {setups.slice(0, limit).map((s) => (
        <li key={s.symbol + s.strategy}>
          <button onClick={() => select(s.symbol)} title={s.detail} className={`num w-full rounded px-2 py-1.5 text-left hover:bg-raised ${selected === s.symbol ? 'bg-raised' : ''}`}>
            <span className="flex justify-between"><span className="font-medium">{base(s.symbol)} <span className="text-[11px]"><SideTag side={s.side} /></span></span><span>{s.score.toFixed(0)}</span></span>
            <span className="flex justify-between text-[11px] text-soft"><span>{s.strategy}, RR {num(s.net_rr, 1)}</span><Status s={s} /></span>
          </button>
        </li>
      ))}
    </ul>
  )
}
function Status({ s }: { s: Setup }) {
  const c = s.status === 'ordered' ? 'text-up' : s.status === 'analyzing' ? 'text-ai' : /reject|fail/.test(s.status) ? 'text-warn' : 'text-dim'
  return <span className={c}>{s.status}</span>
}

export function Regime() {
  const btc = useStore((s) => s.status?.btc)
  const { data } = usePoll<{ distribution: Record<string, number>; breadth: { up: number; down: number; flat: number } }>('/market/regime', 6000)
  if (!btc?.regime || !data || !Object.keys(data.distribution).length) return <Empty>Waiting for the first scan</Empty>
  const d = Object.entries(data.distribution).sort((a, b) => b[1] - a[1]), max = d[0]?.[1] ?? 1
  return (
    <div className="space-y-3">
      <KV rows={[['BTC regime', btc.regime], ['BTC volatility', btc.volatility], ['Bullish / bearish / flat', `${data.breadth.up} / ${data.breadth.down} / ${data.breadth.flat}`]]} />
      <ul className="num space-y-1 text-[11px]">{d.map(([k, n]) => (
        <li key={k} className="grid grid-cols-[9.5rem_1fr_2rem] items-center gap-2"><span className="truncate text-soft">{k}</span><span className="h-1.5 rounded bg-info" style={{ width: `${(n / max) * 100}%` }} /><span className="text-right">{n}</span></li>
      ))}</ul>
    </div>
  )
}

const NAMES: Record<string, string> = { trend: 'Trend', momentum: 'Momentum', liquidity: 'Liquidity', regime: 'Regime', risk: 'Risk', final: 'Final decision' }
export function AiPanel() {
  const { status, setups, selected } = useStore()
  const ai = status?.ai
  const shown = useMemo(() => (selected ? setups.find((s) => s.symbol === selected && s.ai) : undefined) ?? setups.find((s) => s.ai), [setups, selected])
  if (!ai) return <Empty>Not connected</Empty>
  if (!ai.enabled) return <p className="text-soft">The AI is off because no provider key is configured. Setups are decided by the quantitative rules alone and need a higher score.</p>
  const run = Object.entries(ai.active)
  return (
    <div className="space-y-3">
      {run.map(([sym, a]) => (
        <div key={sym}><div className="mb-1 font-medium text-ai">Analysing {base(sym)}</div>
          <ul className="grid grid-cols-2 gap-1 text-[11px]">{Object.entries(a).map(([k, v]) => <li key={k} className="flex justify-between rounded bg-raised px-2 py-1"><span>{NAMES[k]}</span><span className={v === 'done' ? 'text-up' : v === 'failed' ? 'text-warn' : v === 'running' ? 'text-ai' : 'text-dim'}>{v}</span></li>)}</ul></div>
      ))}
      {shown?.ai ? <VerdictView s={shown} /> : !run.length && <Empty>No analysis in the latest scan</Empty>}
      {ai.failures > 0 && <p className="text-warn">The last {ai.failures} analyses failed ({words(ai.status)}). No trade relies on a failed analysis.</p>}
    </div>
  )
}
export function VerdictView({ s }: { s: Pick<Setup, 'symbol' | 'side' | 'ai'> }) {
  const v = s.ai!
  if (v.status !== 'ok') return <p className="text-soft">{base(s.symbol)}: analysis unavailable ({words(v.status)})</p>
  return (
    <div>
      <div className="num flex items-center justify-between"><span className="font-medium">{base(s.symbol)}</span><span><SideTag side={v.decision} /> <span className="text-soft">confidence {Math.round(v.confidence * 100)}%</span></span></div>
      <p className="mt-1 text-soft">{v.rationale}</p>
      {v.disagreements.length > 0 && <p className="mt-1 text-warn">Disagreement: {v.disagreements.join(' ')}</p>}
      <div className="mt-2 space-y-1">{Object.entries(v.reports).map(([k, r]) => (
        <details key={k} className="rounded bg-raised px-2 py-1">
          <summary className="num cursor-pointer"><span className="inline-block w-20">{NAMES[k]}</span><SideTag side={r.stance} /> <span className="text-soft">{Math.round(r.confidence * 100)}%{r.veto ? ', veto' : ''}</span></summary>
          <ul className="mt-1 list-disc space-y-0.5 pl-4 text-[11px] text-soft">{r.key_points.map((x, i) => <li key={i}>{x}</li>)}{r.risks.map((x, i) => <li key={`r${i}`} className="text-warn">{x}</li>)}</ul>
        </details>
      ))}</div>
    </div>
  )
}

interface Risk {
  limits: Record<string, number>; kill_switches: { kind: string; active: boolean; manual_reset: boolean; message: string }[]
  entries_enabled: boolean; block_reason: string; reconciled: boolean; foreign_positions: string[]
  exposure: Record<string, number> | null; events: { id: number; ts: string; kind: string; severity: string; message: string }[]
}
export const useRisk = () => usePoll<Risk>('/risk/status', 4000)
export function RiskPanel({ full }: { full?: boolean }) {
  const r = useRisk().data
  const held = useStore((s) => s.positions.length)
  if (!r?.exposure) return <Empty>Waiting for account data</Empty>
  const l = r.limits, x = r.exposure, on = r.kill_switches.filter((k) => k.active)
  const p = (v: number) => `${(v * 100).toFixed(1)}%`
  return (
    <div className="space-y-2.5">
      {on.map((k) => <p key={k.kind} role="alert" className="rounded border border-warn/60 px-2 py-1 text-warn">{words(k.kind)}: {k.message}</p>)}
      {r.foreign_positions.length > 0 && <p role="alert" className="text-warn">Not opened by this engine: {r.foreign_positions.join(', ')}</p>}
      <Meter label="Daily loss" value={x.daily_loss} max={l.max_daily_loss} text={`${p(x.daily_loss)} / ${p(l.max_daily_loss)}`} />
      <Meter label="Drawdown" value={x.drawdown} max={l.max_drawdown} text={`${p(x.drawdown)} / ${p(l.max_drawdown)}`} />
      <Meter label="Open risk" value={x.open_risk_pct} max={l.max_portfolio_risk} text={`${p(x.open_risk_pct)} / ${p(l.max_portfolio_risk)}`} />
      <Meter label="Positions" value={held} max={l.max_positions} plain text={`${held} / ${l.max_positions}`} />
      {full && <>
        <Meter label="Margin used" value={x.margin_pct} max={l.max_margin_utilisation} text={`${p(x.margin_pct)} / ${p(l.max_margin_utilisation)}`} />
        <KV rows={[['Gross exposure', `${num(x.gross_x)}x equity`], ['Net exposure', `${num(x.net_x)}x equity`], ['Largest position', `${p(x.concentration)} of exposure`]]} />
      </>}
    </div>
  )
}

export function SetupDetail({ s }: { s: Setup }) {
  return (
    <div className="space-y-2">
      <KV rows={[['Setup', <span key="s"><SideTag side={s.side} /> {s.strategy}</span>], ['Status', s.status], ['Score', s.score.toFixed(1)], ['Entry', price(s.entry)], ['Stop', price(s.stop)],
        ...(s.targets ?? []).map((t, i): [string, string] => [`Target ${i + 1}`, price(t)]), ['Net reward / risk', num(s.net_rr)], ['Round-trip cost', `${num(s.cost_bps, 1)} bps`]]} />
      {s.detail && <p className="text-soft">{s.detail}</p>}
      <ul className="list-disc pl-4 text-soft">{s.reasons.map((r, i) => <li key={i}>{r}</li>)}</ul>
      <details><summary className="cursor-pointer text-soft">Score components</summary>
        <ul className="num mt-1 space-y-1 text-[11px]">{Object.entries(s.components).map(([k, c]) => (
          <li key={k} className="grid grid-cols-[8rem_1fr_4.5rem] items-center gap-2"><span className="text-soft">{words(k)}</span><span className="h-1.5 rounded bg-raised"><span className="block h-full rounded bg-info" style={{ width: `${(c.value ?? 0) * 100}%` }} /></span><span className="text-right">{c.value == null ? 'no data' : `${(c.value * 100).toFixed(0)} × ${c.weight}`}</span></li>
        ))}</ul></details>
    </div>
  )
}

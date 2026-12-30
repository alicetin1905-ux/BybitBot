import { ShieldAlert } from 'lucide-react'
import { base, num, pct, words } from '../lib/format'
import { useStore } from '../lib/store'
import type { RiskState } from '../lib/types'
import { Empty, KV, Meter, Section, usePoll } from './ui'

export interface RiskData {
  limits: Record<string, number>; kill_switches: { kind: string; active: boolean; manual_reset: boolean; message: string; since: number | null }[]
  entries_enabled: boolean; block_reason: string; reconciled: boolean; foreign_positions: string[]; state: RiskState
  exposure: Record<string, number> | null; events: { id: number; ts: string; kind: string; severity: string; message: string }[]
}
export const useRisk = () => usePoll<RiskData>('/risk/status', 3000)
const COLOR: Record<string, string> = { SAFE: 'var(--color-up)', WARNING: 'var(--color-warn)', 'HIGH RISK': 'var(--color-down)', 'TRADING HALTED': 'var(--color-crit)', UNKNOWN: 'var(--color-dim)' }

export const share = (u: number | null | undefined) => (u != null && u > 9.99 ? '>999%' : pct(u, 0))
/** 240° arc: share of the most used limit. */
function Gauge({ r }: { r: RiskState }) {
  const L = 2 * Math.PI * 52 * (240 / 360), u = Math.min(1, r.usage), c = COLOR[r.state]
  const arc = { cx: 64, cy: 64, r: 52, fill: 'none', strokeWidth: 7, strokeLinecap: 'round' as const, transform: 'rotate(150 64 64)' }
  return (
    <svg viewBox="0 0 128 104" className="h-32 shrink-0" role="img" aria-label={`Risk state ${r.state}, ${pct(r.usage, 0)} of the most used limit`}>
      {Array.from({ length: 25 }, (_, i) => { const a = ((150 + i * 10) * Math.PI) / 180; return <line key={i} x1={64 + Math.cos(a) * 60} y1={64 + Math.sin(a) * 60} x2={64 + Math.cos(a) * (i % 6 ? 62 : 63.5)} y2={64 + Math.sin(a) * (i % 6 ? 62 : 63.5)} stroke="var(--color-edge)" strokeWidth="1" /> })}
      <circle {...arc} stroke="var(--color-raised)" strokeDasharray={`${L} 999`} />
      {u > 0.004 && <circle {...arc} stroke={c} strokeDasharray={`${L * u} 999`} style={{ transition: 'stroke-dasharray .5s, stroke .3s' }} />}
      <text x="64" y="66" textAnchor="middle" fill="var(--color-ink)" style={{ font: '600 22px var(--font-mono)' }}>{share(r.usage)}</text>
      <text x="64" y="80" textAnchor="middle" fill="var(--color-dim)" style={{ font: '9px var(--font-sans)' }}>limit used</text>
    </svg>
  )
}

export function RiskMonitor({ style, className }: { style?: React.CSSProperties; className?: string }) {
  const q = useRisk(), r = q.data, st = useStore((s) => s.status), held = useStore((s) => s.positions)
  const state = st?.risk ?? r?.state
  if (!r?.exposure || !state) return <Section title="Risk monitor" icon={ShieldAlert} style={style} className={className}><Empty>{q.error || 'Waiting for account data'}</Empty></Section>
  const l = r.limits, x = r.exposure, on = r.kill_switches.filter((k) => k.active), p = (v: number) => pct(v, 1)
  const full = [state.parts.open_risk, state.parts.margin, state.parts.positions].some((v) => (v ?? 0) >= 1)
  const lev = Math.max(0, ...held.filter((h) => h.state === 'OPEN').map((h) => h.leverage)), group = (state.parts.group_risk ?? 0) * l.max_group_risk
  return (
    <Section title="Risk monitor" icon={ShieldAlert} style={style} className={className} right={<span>Risk engine {r.reconciled ? 'reconciled' : <b className="text-warn">not reconciled</b>}</span>}>
      <div className="flex items-center gap-3">
        <Gauge r={state} />
        <div className="min-w-0">
          <div data-risk={state.state} className="head text-[17px]" style={{ color: COLOR[state.state] }}>{state.state}</div>
          <p className="text-soft">{r.entries_enabled ? (full ? <b role="alert" className="font-medium text-warn">No capacity left for new entries</b> : 'New entries allowed') : <b role="alert" className="font-medium text-warn">New entries blocked: {words(r.block_reason)}</b>}</p>
          <ul className="mt-1 space-y-0.5 text-[11px] text-soft">{state.reasons.slice(0, 3).map((w) => <li key={w}>{words(w)}</li>)}</ul>
        </div>
      </div>
      {on.map((k) => <p key={k.kind} role="alert" className="mt-2 rounded-md border border-crit/60 bg-crit/10 px-2 py-1.5">{words(k.kind)}: {k.message}{k.manual_reset && '. Needs Resume by an operator.'}</p>)}
      {r.foreign_positions.length > 0 && <p role="alert" className="mt-2 text-warn">Not opened by this engine: {r.foreign_positions.map(base).join(', ')}</p>}
      <div className="mt-3 space-y-2">
        <Meter label="Loss today" value={x.daily_loss} max={l.max_daily_loss} text={`${p(x.daily_loss)} of ${p(l.max_daily_loss)}`} />
        <Meter label="Drawdown" value={x.drawdown} max={l.max_drawdown} text={`${p(x.drawdown)} of ${p(l.max_drawdown)}`} />
        <Meter label="Open risk" value={x.open_risk_pct} max={l.max_portfolio_risk} text={`${p(x.open_risk_pct)} of ${p(l.max_portfolio_risk)}`} />
        <Meter label="Correlated risk" value={group} max={l.max_group_risk} text={`${p(group)} of ${p(l.max_group_risk)}`} />
        <Meter label="Margin" value={x.margin_pct} max={l.max_margin_utilisation} text={`${p(x.margin_pct)} of ${p(l.max_margin_utilisation)}`} />
        <Meter label="Positions" value={held.length} max={l.max_positions} text={`${held.length} of ${l.max_positions}`} />
      </div>
      <div className="mt-3"><KV rows={[['Exposure, gross and net', `${num(x.gross_x)}x and ${num(x.net_x)}x`], ['Highest leverage in use', lev ? `${num(lev, 1)}x of ${l.max_leverage}x` : 'none'], ['Risk capacity left', `${p(Math.max(0, l.max_portfolio_risk - x.open_risk_pct))} of equity`], ['Risk per trade', p(l.risk_per_trade)]]} /></div>
    </Section>
  )
}

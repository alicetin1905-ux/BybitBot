import { ShieldAlert } from 'lucide-react'
import { base, num, pct, words } from '../lib/format'
import { useStore } from '../lib/store'
import type { RiskState } from '../lib/types'
import { Empty, KV, Meter, Section, usePoll } from './ui'
import { say, tr } from '../lib/i18n'

export interface RiskData {
  limits: Record<string, number>; kill_switches: { kind: string; active: boolean; manual_reset: boolean; message: string; since: number | null }[]
  entries_enabled: boolean; block_reason: string; reconciled: boolean; foreign_positions: string[]; state: RiskState
  exposure: Record<string, number> | null; events: { id: number; ts: string; kind: string; severity: string; message: string }[]
}
export const useRisk = () => usePoll<RiskData>('/risk/status', 3000)
const COLOR: Record<string, string> = { SAFE: 'var(--color-up)', WARNING: 'var(--color-warn)', 'HIGH RISK': 'var(--color-down)', 'TRADING HALTED': 'var(--color-crit)', UNKNOWN: 'var(--color-dim)' }

export const share = (u: number | null | undefined) => (u != null && u > 9.99 ? '>999%' : pct(u, 0))
/** The limits as short lines: name, value in use, limit. */
export function limitRows(r: RiskData, held: number): [string, string, string][] {
  const l = r.limits, x = r.exposure!, p = (v: number) => pct(v, 1)
  return [[tr('Loss today'), p(x.daily_loss), p(l.max_daily_loss)], [tr('Drawdown'), p(x.drawdown), p(l.max_drawdown)], [tr('Margin used'), p(x.margin_pct), p(l.max_margin_utilisation)], [tr('Risk capacity'), p(Math.max(0, l.max_portfolio_risk - x.open_risk_pct)), tr('{0} of equity at risk in total', p(l.max_portfolio_risk))], [tr('Positions'), `${held} / ${l.max_positions}`, String(l.max_positions)]]
}
const ARC = [['var(--color-up)', 0, 0.45], ['#9bb53a', 0.45, 0.6], ['var(--color-info)', 0.6, 0.8], ['var(--color-down)', 0.8, 1]] as const
/** Share of the most used limit on a green to red scale. The needle and the number carry the value. */
export function Gauge({ r, half }: { r: RiskState; half?: boolean }) {
  const at = (k: number, d: number) => { const a = Math.PI * (1 - k); return `${70 + Math.cos(a) * d} ${70 - Math.sin(a) * d}` }, u = Math.min(1, r.usage)
  return (
    <svg viewBox="0 0 140 88" className={half ? 'h-[92px] w-[146px]' : 'h-32 w-52'} role="img" aria-label={tr('Risk state {0}, {1} of the most used limit', r.state, share(r.usage))}>
      {ARC.map(([c, a, b]) => <path key={a} d={`M${at(a + 0.006, 58)}A58 58 0 0 1 ${at(b - 0.006, 58)}`} fill="none" stroke={c} strokeWidth="13" opacity={u >= a ? 1 : 0.28} />)}
      <path d={`M${at(u, 68)}L${at(u, 44)}`} stroke="var(--color-ink)" strokeWidth="3" />
      <text x="70" y="60" textAnchor="middle" fill="var(--color-ink)" style={{ font: '600 24px var(--font-sans)' }}>{share(r.usage)}</text>
      <text x="70" y="75" textAnchor="middle" fill="var(--color-soft)" style={{ font: '12px var(--font-sans)' }}>{tr('of risk limit')}</text>
      <text data-risk={r.state} x="70" y="87" textAnchor="middle" fill={COLOR[r.state]} style={{ font: '600 11.5px var(--font-sans)' }}>{say(r.state).toUpperCase()}</text>
    </svg>
  )
}

export function RiskMonitor({ style, className }: { style?: React.CSSProperties; className?: string }) {
  const q = useRisk(), r = q.data, st = useStore((s) => s.status), held = useStore((s) => s.positions)
  const state = st?.risk ?? r?.state
  if (!r?.exposure || !state) return <Section title={tr('Risk monitor')} icon={ShieldAlert} style={style} className={className}><Empty>{q.error || tr('Waiting for account data')}</Empty></Section>
  const l = r.limits, x = r.exposure, on = r.kill_switches.filter((k) => k.active), p = (v: number) => pct(v, 1)
  const full = [state.parts.open_risk, state.parts.margin, state.parts.positions].some((v) => (v ?? 0) >= 1)
  const lev = Math.max(0, ...held.filter((h) => h.state === 'OPEN').map((h) => h.leverage)), group = (state.parts.group_risk ?? 0) * l.max_group_risk
  return (
    <Section title={tr('Risk monitor')} icon={ShieldAlert} style={style} className={className} right={<span>{tr('Risk engine')} {r.reconciled ? tr('reconciled') : <b className="text-warn">{tr('not reconciled')}</b>}</span>}>
      <div className="flex items-center gap-3">
        <Gauge r={state} />
        <div className="min-w-0">
          <p className="text-soft">{r.entries_enabled ? (full ? <b role="alert" className="font-medium text-warn">{tr('No capacity left for new entries')}</b> : tr('New entries allowed')) : <b role="alert" className="font-medium text-warn">{tr('New entries blocked:')} {words(r.block_reason)}</b>}</p>
          <ul className="mt-1 space-y-0.5 text-[11px] text-soft">{state.reasons.slice(0, 3).map((w) => <li key={w}>{words(w)}</li>)}</ul>
        </div>
      </div>
      {on.map((k) => <p key={k.kind} role="alert" className="mt-2 rounded-md border border-crit/60 bg-crit/10 px-2 py-1.5">{words(k.kind)}: {say(k.message)}{k.manual_reset && tr('. Needs Resume by an operator.')}</p>)}
      {r.foreign_positions.length > 0 && <p role="alert" className="mt-2 text-warn">{tr('Not opened by this engine:')} {r.foreign_positions.map(base).join(', ')}</p>}
      <div className="mt-3 space-y-2">
        <Meter label={tr('Loss today')} value={x.daily_loss} max={l.max_daily_loss} text={`${p(x.daily_loss)} / ${p(l.max_daily_loss)}`} />
        <Meter label={tr('Drawdown')} value={x.drawdown} max={l.max_drawdown} text={`${p(x.drawdown)} / ${p(l.max_drawdown)}`} />
        <Meter label={tr('Open risk')} value={x.open_risk_pct} max={l.max_portfolio_risk} text={`${p(x.open_risk_pct)} / ${p(l.max_portfolio_risk)}`} />
        <Meter label={tr('Correlated risk')} value={group} max={l.max_group_risk} text={`${p(group)} / ${p(l.max_group_risk)}`} />
        <Meter label={tr('Margin')} value={x.margin_pct} max={l.max_margin_utilisation} text={`${p(x.margin_pct)} / ${p(l.max_margin_utilisation)}`} />
        <Meter label={tr('Positions')} value={held.length} max={l.max_positions} text={`${held.length} / ${l.max_positions}`} />
      </div>
      <div className="mt-3"><KV rows={[[tr('Exposure, gross and net'), tr('{0}x and {1}x', num(x.gross_x), num(x.net_x))], [tr('Highest leverage in use'), lev ? `${num(lev, 1)}x / ${l.max_leverage}x` : tr('none')], [tr('Risk capacity left'), tr('{0} of equity', p(Math.max(0, l.max_portfolio_risk - x.open_risk_pct)))], [tr('Risk per trade'), p(l.risk_per_trade)]]} /></div>
    </Section>
  )
}

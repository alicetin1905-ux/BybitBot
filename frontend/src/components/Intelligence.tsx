import { Activity, BrainCircuit, CircleCheck, CircleDashed, CircleX, Compass, Droplets, Gavel, LoaderCircle, Network, ShieldCheck, TrendingUp, type LucideIcon } from 'lucide-react'
import { useMemo } from 'react'
import { base, num, pct, price, when, words } from '../lib/format'
import { useStore } from '../lib/store'
import type { Market, Setup, Verdict } from '../lib/types'
import { Empty, KV, Section, SideTag, State, usePoll } from './ui'

export const AGENTS: [string, string, LucideIcon][] = [['trend', 'Trend', TrendingUp], ['momentum', 'Momentum', Activity], ['liquidity', 'Liquidity', Droplets], ['regime', 'Market regime', Compass], ['correlation', 'Correlation', Network], ['risk', 'Risk', ShieldCheck], ['final', 'Final decision', Gavel]]
const NAME = Object.fromEntries(AGENTS.map(([k, n]) => [k, n]))
interface Row { id: number; ts: string; symbol: string; decision: string; confidence: number; status: string; model: string; data: Record<string, any>; reports: Verdict['reports'] }
export const useAnalyses = (n: number) => usePoll<Row[]>(`/ai/analyses?limit=${n}`, 10000)
export const toVerdict = (x: Row): Verdict => ({ status: x.status, decision: x.decision, confidence: x.confidence, rationale: x.data.rationale, disagreements: x.data.disagreements ?? [], reports: x.reports, latency_s: x.data.latency_s, model: x.model })

/** State and opinion of one agent: from the running analysis, otherwise from the stored result. */
export function agentState(k: string, run?: Record<string, string>, v?: Verdict | null) {
  const r = v?.reports[k], ok = v?.status === 'ok'
  return { st: run ? run[k] : r ? 'done' : k === 'final' && ok ? 'done' : v ? 'failed' : 'idle', stance: run ? '' : k === 'final' ? (ok ? v!.decision : '') : (r?.stance ?? '') }
}
/** Which market the AI panels show: the one under analysis, then the selected one, then the latest decision. */
export function useFocus() {
  const { status, setups, selected } = useStore(), past = useAnalyses(12), ai = status?.ai, active = Object.entries(ai?.active ?? {})[0]
  const shown = useMemo(() => (selected ? setups.find((s) => s.symbol === selected) : undefined) ?? setups.find((s) => s.ai), [setups, selected])
  const last = past.data?.find((x) => !selected || x.symbol === selected) ?? null
  const symbol = active?.[0] ?? (selected ?? shown?.symbol ?? last?.symbol), setup = setups.find((s) => s.symbol === symbol)
  const v = active ? null : (setup?.ai ?? (last && last.symbol === symbol ? toVerdict(last) : null))
  return { ai, active, run: active?.[1], past, last, symbol, setup, v }
}

/** State of each agent for one market: from the running analysis, otherwise from its stored result. */
function Agents({ run, v }: { run?: Record<string, string>; v?: Verdict | null }) {
  return (
    <ul className="grid grid-cols-[repeat(auto-fit,minmax(9.6rem,1fr))] gap-1">{AGENTS.map(([k, n, Icon]) => {
      const { st, stance } = agentState(k, run, v)
      const M = st === 'running' ? LoaderCircle : st === 'done' ? CircleCheck : st === 'failed' ? CircleX : CircleDashed
      return (
        <li key={k} data-agent={k} data-state={st} className={`flex items-center gap-1.5 rounded-md border px-2 py-1 text-[11px] ${st === 'running' ? 'border-ai/60 bg-ai/10' : 'border-line'} ${k === 'final' ? 'col-[1/-1]' : ''}`}>
          <Icon size={13} aria-hidden className={k === 'final' ? 'text-gold' : 'text-aiblue'} /><span className="truncate">{n}</span>
          <span className="ml-auto flex items-center gap-1">{stance ? <SideTag side={stance} /> : <span className="text-dim">{st}</span>}<M size={12} aria-hidden className={st === 'running' ? 'animate-spin text-ai' : st === 'done' ? 'text-up' : st === 'failed' ? 'text-warn' : 'text-dim'} /></span>
        </li>)
    })}</ul>
  )
}

const sign = (x: number | null | undefined, up: string, down: string, flat: string) => (x == null ? '–' : x > 0 ? up : x < 0 ? down : flat)
export function conditions(m: Market | undefined, btc: { trend?: number; regime?: string } | undefined): [string, string][] {
  if (!m) return []
  return [['Market regime', m.regime ?? '–'], ['Trend', sign(m.trend, 'Up', 'Down', 'Flat')], ['Momentum', m.roc10_atr == null ? '–' : `${num(m.roc10_atr)} ATR in 10 bars`],
    ['Liquidity', `${(m.turnover / 1e6).toFixed(0)}M USDT, ${num(m.spread)} bps spread`], ['Volatility', m.volatility_state ? `${words(m.volatility_state)}, ATR ${num(m.atr_pct)}%` : '–'],
    ['BTC influence', m.btc_corr == null ? '–' : `${num(m.btc_corr)} correlation, BTC ${btc?.regime?.toLowerCase() ?? 'unknown'}`]]
}

export function VerdictView({ v, side, folded }: { v: Verdict; side: string; /** Reports closed, for lists. */ folded?: boolean }) {
  if (v.status !== 'ok') return <p className="text-soft">Analysis not available: {words(v.status)}. No trade relies on it.</p>
  const reports = Object.entries(v.reports).map(([k, r]) => (
    <details key={k} className="rounded-md border border-line px-2 py-1">
      <summary className="cursor-pointer"><span className="inline-block w-24">{NAME[k] ?? k}</span><SideTag side={r.stance} /> <span className="num text-soft">{pct(r.confidence, 0)}</span>{r.veto && <span className="text-warn"> veto</span>}</summary>
      <ul className="mt-1 list-disc space-y-0.5 pl-4 text-[12px] text-soft">{r.key_points.map((x, i) => <li key={i}>{x}</li>)}{r.risks.map((x, i) => <li key={`r${i}`} className="text-warn">{x}</li>)}</ul>
    </details>))
  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <span className="text-soft">Decision</span><span className="text-[15px]"><SideTag side={v.decision} /></span>
        <span className="num ml-auto" data-tip="What the model states, lowered for each disagreement and each missing report. It is not calibrated: 70% does not mean that 70 of 100 such trades win.">{pct(v.confidence, 0)} <span className="font-sans text-[11px] text-dim">model confidence, not calibrated</span></span>
      </div>
      <p>{v.rationale}</p>
      {v.disagreements.length > 0 && <p className="text-warn">Disagreement: {v.disagreements.join(' ')}</p>}
      {folded ? <details><summary className="cursor-pointer text-soft">{reports.length} analyst reports</summary><div className="mt-2 space-y-2">{reports}</div></details> : reports}
      <p className="text-[11px] text-dim">Proposed by the rules: {side.toLowerCase()}. Model {v.model}, {num(v.latency_s, 1)} s.</p>
    </div>
  )
}

export function SetupDetail({ s }: { s: Setup }) {
  return (
    <div className="space-y-2">
      <KV rows={[['Setup', <span key="s"><SideTag side={s.side} /> {s.strategy}</span>], ['Status', s.status], ['Score', s.score.toFixed(1)], ['Planned entry', price(s.entry)], ['Stop', price(s.stop)],
        ...(s.targets ?? []).map((t, i): [string, string] => [`Target ${i + 1}`, price(t)]), ['Reward / risk after costs', num(s.net_rr)]]} />
      {s.detail && <p className="text-soft">{s.detail}</p>}
      <ul className="list-disc pl-4 text-soft">{s.reasons.map((r, i) => <li key={i}>{r}</li>)}</ul>
      <details><summary className="cursor-pointer text-soft">Score components</summary>
        <ul className="mt-1 space-y-1 text-[11px]">{Object.entries(s.components).map(([k, c]) => (
          <li key={k} className="grid grid-cols-[7.5rem_1fr_4.5rem] items-center gap-2"><span className="text-soft">{words(k)}</span><span className="h-1.5 rounded bg-raised"><span className="block h-full rounded bg-info" style={{ width: `${(c.value ?? 0) * 100}%` }} /></span><span className="num text-right">{c.value == null ? 'no data' : `${(c.value * 100).toFixed(0)} × ${c.weight}`}</span></li>))}</ul></details>
    </div>
  )
}

export function Intelligence({ style }: { style?: React.CSSProperties }) {
  const { status, markets } = useStore(), { ai, active, past, last, symbol, setup, v } = useFocus()
  return (
    <Section title="AI intelligence" icon={BrainCircuit} style={style} right={!ai ? 'Not connected' : !ai.enabled ? 'Off' : active ? <span className="text-ai">Analyzing {base(active[0])}</span> : 'Ready'}>
      {ai && !ai.enabled && <p className="mb-3 rounded-md border border-line p-2 text-soft">The AI is off because no provider key is configured. The rules decide alone and need a higher score.</p>}
      {(ai?.failures ?? 0) > 0 && <p role="alert" className="mb-3 text-warn">The last {ai!.failures} analyses failed: {words(ai!.status)}. No trade relies on a failed analysis.</p>}
      <Agents run={active?.[1]} v={v} />
      {!symbol ? <Empty>No analysis yet. Markets are analyzed when a setup passes the score threshold.</Empty> : <>
        <h3 className="mt-3 mb-1 flex items-baseline gap-2 text-[14px]">{base(symbol)} {setup && <SideTag side={setup.side} />}<span className="ml-auto text-[11px] font-normal text-dim">{setup ? `${setup.strategy} setup` : last && last.symbol === symbol ? when(last.ts) : 'no setup'}</span></h3>
        <KV rows={conditions(markets.get(symbol), status?.btc)} />
        {setup && <p className="mt-2 text-soft"><span className="text-dim">Why the rules propose it: </span>{setup.reasons.join('. ')}</p>}
        {setup?.decision && <p className={`mt-2 ${setup.decision.approved ? 'text-soft' : 'text-warn'}`}><span className="text-dim">Risk check: </span>{setup.decision.approved ? `passed, ${num(setup.decision.risk)} USDT at risk` : setup.decision.reasons.join(', ')}</p>}
        <div className="mt-3 border-t border-line pt-2">{v ? <VerdictView v={v} side={setup?.side ?? last?.data.side ?? ''} /> : <p className="text-soft">{active ? 'The specialists are working. The decision follows.' : 'The AI has not judged this market.'}</p>}</div>
      </>}
      <h3 className="mt-4 mb-1 text-[12px] text-soft">Decision history</h3>
      <State s={past} empty={past.data?.length ? undefined : 'No decisions yet'}><ul className="space-y-0.5">{past.data?.slice(0, 8).map((x) => (
        <li key={x.id} className="grid grid-cols-[5.2rem_1fr_auto] gap-2 text-[11px]"><span className="num text-dim">{when(x.ts)}</span><span>{base(x.symbol)}</span><span className="flex gap-2">{x.status === 'ok' ? <><SideTag side={x.decision} /><span className="num text-soft">{pct(x.confidence, 0)}</span></> : <span className="text-warn">{words(x.status)}</span>}</span></li>))}</ul></State>
    </Section>
  )
}

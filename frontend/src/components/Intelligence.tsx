import { Activity, BrainCircuit, CircleCheck, CircleDashed, CircleX, Compass, Droplets, Gavel, LoaderCircle, Network, ShieldCheck, TrendingUp, type LucideIcon } from 'lucide-react'
import { useMemo } from 'react'
import { base, num, pct, price, when, words } from '../lib/format'
import { useStore } from '../lib/store'
import type { Market, Setup, Verdict } from '../lib/types'
import { Empty, KV, Section, SideTag, State, usePoll } from './ui'
import { say, tr } from '../lib/i18n'

export const AGENTS: [string, string, LucideIcon][] = [['trend', tr('Trend'), TrendingUp], ['momentum', tr('Momentum'), Activity], ['liquidity', tr('Liquidity'), Droplets], ['regime', tr('Market regime'), Compass], ['correlation', tr('Correlation'), Network], ['risk', tr('Risk'), ShieldCheck], ['final', tr('Final decision'), Gavel]]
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
          <Icon size={13} aria-hidden className={k === 'final' ? 'text-gold' : 'text-ai'} /><span className="truncate">{n}</span>
          <span className="ml-auto flex items-center gap-1">{stance ? <SideTag side={stance} /> : <span className="text-dim">{say(st)}</span>}<M size={12} aria-hidden className={st === 'running' ? 'animate-spin text-ai' : st === 'done' ? 'text-up' : st === 'failed' ? 'text-warn' : 'text-dim'} /></span>
        </li>)
    })}</ul>
  )
}

const sign = (x: number | null | undefined, up: string, down: string, flat: string) => (x == null ? '–' : x > 0 ? up : x < 0 ? down : flat)
export function conditions(m: Market | undefined, btc: { trend?: number; regime?: string } | undefined): [string, string][] {
  if (!m) return []
  return [[tr('Market regime'), (say(m.regime) || '–')], [tr('Trend'), sign(m.trend, tr('Up'), tr('Down'), tr('Flat'))], [tr('Momentum'), m.roc10_atr == null ? '–' : tr('{0} ATR in 10 bars', num(m.roc10_atr))],
    [tr('Liquidity'), tr('{0}M USDT, {1} bps spread', (m.turnover / 1e6).toFixed(0), num(m.spread))], [tr('Volatility'), m.volatility_state ? `${words(m.volatility_state)}, ATR ${num(m.atr_pct)}%` : '–'],
    [tr('BTC influence'), m.btc_corr == null ? '–' : tr('{0} correlation, BTC {1}', num(m.btc_corr), (say(btc?.regime) || tr('unknown')).toLowerCase())]]
}

export function VerdictView({ v, side, folded }: { v: Verdict; side: string; /** Reports closed, for lists. */ folded?: boolean }) {
  if (v.status !== 'ok') return <p className="text-soft">{tr('Analysis not available:')} {words(v.status)}{tr('. No trade relies on it.')}</p>
  const reports = Object.entries(v.reports).map(([k, r]) => (
    <details key={k} className="rounded-md border border-line px-2 py-1">
      <summary className="cursor-pointer"><span className="inline-block w-24">{NAME[k] ?? k}</span><SideTag side={r.stance} /> <span className="num text-soft">{pct(r.confidence, 0)}</span>{r.veto && <span className="text-warn"> {tr('veto')}</span>}</summary>
      <ul className="mt-1 list-disc space-y-0.5 pl-4 text-[12px] text-soft">{r.key_points.map((x, i) => <li key={i}>{x}</li>)}{r.risks.map((x, i) => <li key={`r${i}`} className="text-warn">{x}</li>)}</ul>
    </details>))
  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <span className="text-soft">{tr('Decision')}</span><span className="text-[15px]"><SideTag side={v.decision} /></span>
        <span className="num ml-auto" data-tip={tr('What the model states, lowered for each disagreement and each missing report. It is not calibrated: 70% does not mean that 70 of 100 such trades win.')}>{pct(v.confidence, 0)} <span className="font-sans text-[11px] text-dim">{tr('model confidence, not calibrated')}</span></span>
      </div>
      <p>{v.rationale.replace(/\[([^\]]+)\]$/, (_, x) => `[${say(x)}]`)}</p>
      {v.disagreements.length > 0 && <p className="text-warn">{tr('Disagreement:')} {v.disagreements.join(' ')}</p>}
      {folded ? <details><summary className="cursor-pointer text-soft">{reports.length} {tr('analyst reports')}</summary><div className="mt-2 space-y-2">{reports}</div></details> : reports}
      <p className="text-[11px] text-dim">{tr('Proposed by the rules:')} {side.toLowerCase()}{tr('. Model')} {v.model}, {num(v.latency_s, 1)} s.</p>
    </div>
  )
}

export function SetupDetail({ s }: { s: Setup }) {
  return (
    <div className="space-y-2">
      <KV rows={[[tr('Setup'), <span key="s"><SideTag side={s.side} /> {say(s.strategy)}</span>], [tr('Status'), say(s.status)], [tr('Score'), s.score.toFixed(1)], [tr('Planned entry'), price(s.entry)], [tr('Stop'), price(s.stop)],
        ...(s.targets ?? []).map((t, i): [string, string] => [tr('Target {0}', i + 1), price(t)]), [tr('Reward / risk after costs'), num(s.net_rr)]]} />
      {s.detail && <p className="text-soft">{say(s.detail)}</p>}
      <ul className="list-disc pl-4 text-soft">{s.reasons.map((r, i) => <li key={i}>{say(r)}</li>)}</ul>
      <details><summary className="cursor-pointer text-soft">{tr('Score components')}</summary>
        <ul className="mt-1 space-y-1 text-[11px]">{Object.entries(s.components).map(([k, c]) => (
          <li key={k} className="grid grid-cols-[7.5rem_1fr_4.5rem] items-center gap-2"><span className="text-soft">{words(k)}</span><span className="h-1.5 rounded bg-raised"><span className="block h-full rounded bg-info" style={{ width: `${(c.value ?? 0) * 100}%` }} /></span><span className="num text-right">{c.value == null ? tr('no data') : `${(c.value * 100).toFixed(0)} × ${c.weight}`}</span></li>))}</ul></details>
    </div>
  )
}

export function Intelligence({ style }: { style?: React.CSSProperties }) {
  const { status, markets } = useStore(), { ai, active, past, last, symbol, setup, v } = useFocus()
  return (
    <Section title={tr('AI intelligence')} icon={BrainCircuit} style={style} right={!ai ? tr('Not connected') : !ai.enabled ? tr('Off') : active ? <span className="text-ai">{tr('Analyzing')} {base(active[0])}</span> : tr('Ready')}>
      {ai && !ai.enabled && <p className="mb-3 rounded-md border border-line p-2 text-soft">{tr('The AI is off because it is not configured. The rules decide alone and need a higher score.')}</p>}
      {(ai?.failures ?? 0) > 0 && <p role="alert" className="mb-3 text-warn">{tr('The last')} {ai!.failures} {tr('analyses failed:')} {words(ai!.status)}{tr('. No trade relies on a failed analysis.')}</p>}
      <Agents run={active?.[1]} v={v} />
      {!symbol ? <Empty>{tr('No analysis yet. Markets are analyzed when a setup passes the score threshold.')}</Empty> : <>
        <h3 className="mt-3 mb-1 flex items-baseline gap-2 text-[14px]">{base(symbol)} {setup && <SideTag side={setup.side} />}<span className="ml-auto text-[11px] font-normal text-dim">{setup ? tr('{0} setup', say(setup.strategy)) : last && last.symbol === symbol ? when(last.ts) : tr('no setup')}</span></h3>
        <KV rows={conditions(markets.get(symbol), status?.btc)} />
        {setup && <p className="mt-2 text-soft"><span className="text-dim">{tr('Why the rules propose it:')} </span>{setup.reasons.map((x) => say(x)).join('. ')}</p>}
        {setup?.decision && <p className={`mt-2 ${setup.decision.approved ? 'text-soft' : 'text-warn'}`}><span className="text-dim">{tr('Risk check:')} </span>{setup.decision.approved ? tr('passed, {0} USDT at risk', num(setup.decision.risk)) : setup.decision.reasons.map((x) => say(x)).join(', ')}</p>}
        <div className="mt-3 border-t border-line pt-2">{v ? <VerdictView v={v} side={setup?.side ?? last?.data.side ?? ''} /> : <p className="text-soft">{active ? tr('The specialists are working. The decision follows.') : tr('The AI has not judged this market.')}</p>}</div>
      </>}
      <h3 className="mt-4 mb-1 text-[12px] text-soft">{tr('Decision history')}</h3>
      <State s={past} empty={past.data?.length ? undefined : tr('No decisions yet')}><ul className="space-y-0.5">{past.data?.slice(0, 8).map((x) => (
        <li key={x.id} className="grid grid-cols-[5.2rem_1fr_auto] gap-2 text-[11px]"><span className="num text-dim">{when(x.ts)}</span><span>{base(x.symbol)}</span><span className="flex gap-2">{x.status === 'ok' ? <><SideTag side={x.decision} /><span className="num text-soft">{pct(x.confidence, 0)}</span></> : <span className="text-warn">{words(x.status)}</span>}</span></li>))}</ul></State>
    </Section>
  )
}

import { BrainCircuit, ChartNoAxesCombined, CircleCheck, CircleDashed, CircleX, Globe, LoaderCircle, Maximize2, ShieldAlert } from 'lucide-react'
import { lazy, Suspense, useMemo } from 'react'
import { Brain, Room } from '../art/Art'
import { base, num, pct, spct, tone, when, words } from '../lib/format'
import { isRisky, useStore, type Filter } from '../lib/store'
import { EquityChart } from './Chart'
import { AGENTS, agentState, conditions, useFocus } from './Intelligence'
import { usePerf } from './Kpis'
import { Gauge, limitRows, useRisk } from './Risk'
import { Empty, Period, Section, SideTag, usePoll } from './ui'

type P = { style?: React.CSSProperties }
const Scene = lazy(() => import('../three/Scene')), Stage = lazy(() => import('../three/Stage'))
const PhaseLine = lazy(() => import('../three/Scene').then((m) => ({ default: m.PhaseLine })))
const FlatCoin = lazy(() => import('../three/Stage').then((m) => ({ default: m.FlatCoin })))
const Open = ({ view, name }: { view: 'universe' | 'ai' | 'risk' | 'performance'; name: string }) => { const set = useStore((s) => s.set); return <button aria-label={`Open ${name}`} data-tip={`Open ${name}`} onClick={() => set({ view })} className="p-1 shrink-0 text-gold hover:text-ink"><Maximize2 size={14} /></button> }

/** The middle of the dashboard: engine state as light, and the markets that matter most around the coin. */
export function CoreStage({ style }: P) {
  const { quality, set } = useStore()
  return (
    <section aria-label="AI core" style={style} className="min-h-[360px] xl:min-h-0">
      <Room className="absolute -inset-x-8 -top-3 -bottom-4 h-[calc(100%+28px)] w-[calc(100%+64px)] max-lg:inset-x-0 max-lg:w-full" />
      <Suspense>{quality === 'off' ? <FlatCoin /> : <Stage />}</Suspense>
      <div className="pointer-events-none absolute inset-x-0 bottom-0 mx-auto w-fit bg-[radial-gradient(closest-side,rgb(5_4_3/.92),rgb(5_4_3/.7)_60%,transparent)] px-14 py-1.5"><Suspense><PhaseLine /></Suspense></div>
      {quality === 'off' && <button onClick={() => set({ quality: 'auto' })} className="absolute top-2 right-2 chip bg-panel hover:text-ink">Turn on the 3D view</button>}
    </section>
  )
}

export function UniversePanel({ style }: P) {
  const { markets, status, quality, filter, set } = useStore(), version = useStore((s) => s.version)
  const n = useMemo(() => { const all = [...markets.values()].filter((m) => m.eligible); return { all: all.length, up: all.filter((m) => (m.trend ?? 0) > 0).length, down: all.filter((m) => (m.trend ?? 0) < 0).length, flat: all.filter((m) => !m.trend).length, risk: all.filter(isRisky).length } }, [version])
  const p = status?.progress, ai = Object.keys(status?.ai.active ?? {}).length
  const row = (c: string, name: string, v: number, tip: string, f?: Filter) => {
    const body = <><span className="mt-1 size-3.5 shrink-0 rounded-full" style={{ background: c, boxShadow: `0 0 8px ${c}` }} /><span className="text-left leading-[18px]"><span className="block text-[13.5px]">{name}</span><span className="num block text-[16px] font-medium">{v}</span></span></>
    return f ? <button key={name} data-tip={tip} aria-pressed={filter === f} onClick={() => set({ filter: filter === f ? 'all' : f })} className={`flex gap-2.5 rounded px-1.5 py-1 hover:bg-raised ${filter === f ? 'bg-raised' : ''}`}>{body}</button> : <div key={name} tabIndex={0} data-tip={tip} className="flex gap-2.5 px-1.5 py-1">{body}</div>
  }
  return (
    <Section title="Market universe" icon={Globe} style={style} body="flex !overflow-hidden min-h-72 xl:min-h-0" right={<><span className="num truncate text-ink">{n.all} of {status?.lists.discovered ?? '–'} instruments</span><Open view="universe" name="the 3D universe" /></>}>
      <div className="relative min-w-0 flex-1">
        {quality === 'off' ? <div className="grid h-full place-items-center p-4 text-center text-soft">The 3D view is off. Every figure and control is available without it.</div> : <Suspense fallback={<Empty>Loading the 3D view…</Empty>}><Scene compact /></Suspense>}
      </div>
      <div className="flex w-[8.6rem] shrink-0 flex-col justify-center gap-0.5 overflow-y-auto pr-2">
        <button onClick={() => set({ view: 'markets' })} data-tip="Rule-based setups found in the latest scan. Opens the market scanner." className="mb-1 rounded border border-line px-2 py-1 text-left text-[12.5px] text-soft hover:border-edge">{p?.running ? <span className="num text-gold">Scan {p.analysed} of {p.total}</span> : <>Setups <b className="num text-gold">{status?.lists.long ?? 0} long, {status?.lists.short ?? 0} short</b></>}</button>
        {row('var(--color-up)', 'Bullish trend', n.up, 'Markets in an up trend. Highlights them on the globe.', 'bullish')}{row('var(--color-down)', 'Bearish trend', n.down, 'Markets in a down trend. Highlights them on the globe.', 'bearish')}
        {row('var(--color-ai)', 'Analyzing', ai, 'Markets the AI is judging at this moment.')}{row('#a39a90', 'Neutral', n.flat, 'Markets without a clear trend.')}{row('var(--color-warn)', 'Elevated risk', n.risk, 'Unstable, very volatile or without data. Overlaps with the trends above and has its own colour on the globe.', 'risk')}
      </div>
    </Section>
  )
}

const MARK = { running: [LoaderCircle, 'animate-spin text-ai'], done: [CircleCheck, 'text-up'], failed: [CircleX, 'text-warn'], idle: [CircleDashed, 'text-dim'] } as const
/** The last 28 candles of a market. */
function MiniCandles({ symbol }: { symbol: string }) {
  const c = usePoll<{ candles: number[][] }>(`/market/${symbol}/candles?tf=15&limit=50`, 30000).data?.candles.slice(-28)
  if (!c?.length) return <div className="h-full" />
  const hi = Math.max(...c.map((x) => x[2])), lo = Math.min(...c.map((x) => x[3])), y = (v: number) => 2 + (1 - (v - lo) / (hi - lo || 1)) * 56
  return <svg role="img" aria-label={`${base(symbol)}, last 28 candles of 15 minutes`} viewBox={`0 0 ${c.length * 5} 60`} preserveAspectRatio="none" className="h-full w-full">{c.map((x, i) => { const k = x[4] >= x[1] ? 'var(--color-up)' : 'var(--color-down)'; return <g key={x[0]} fill={k}><rect x={i * 5 + 1.9} y={y(x[2])} width=".7" height={Math.max(0.5, y(x[3]) - y(x[2]))} /><rect x={i * 5 + 0.6} y={y(Math.max(x[1], x[4]))} width="3.300" height={Math.max(0.8, Math.abs(y(x[1]) - y(x[4])))} /></g> })}</svg>
}

export function AiPanel({ style }: P) {
  const { ai, run, active, symbol, setup, v, last } = useFocus(), { status, markets } = useStore(), ok = v?.status === 'ok'
  const d = ok ? v!.decision : null, c = d === 'LONG' ? 'text-up' : d === 'SHORT' ? 'text-down' : 'text-soft'
  return (
    <Section title="AI intelligence" icon={BrainCircuit} style={style} body="px-3.5 pb-2.5 flex flex-col gap-2" right={<>{!ai ? 'Not connected' : !ai.enabled ? 'Off' : active ? <span className="text-ai">Analyzing {base(active[0])}</span> : null}<Open view="ai" name="AI intelligence" /></>}>
      {ai && !ai.enabled && <p className="text-[12.5px] text-soft">The AI is not configured. The rules decide alone and need a higher score.</p>}
      {(ai?.failures ?? 0) > 0 && <p role="alert" className="text-[12.5px] text-warn">The last {ai!.failures} analyses failed: {words(ai!.status)}. No trade relies on them.</p>}
      <div className="flex min-h-[8.7rem] flex-1 items-center gap-2">
        <Brain className="h-full max-h-40 min-h-24 min-w-0 flex-1 object-contain [filter:drop-shadow(0_0_12px_rgb(255_140_20/.45))]" />
        <ul className="shrink-0 space-y-[1px]">{AGENTS.map(([k, n]) => { const { st, stance } = agentState(k, run, v), [M, mc] = MARK[st as keyof typeof MARK] ?? MARK.idle; return <li key={k} data-agent={k} data-state={st} data-tip={`${n}: ${stance ? words(stance).toLowerCase() : st}`} className="flex items-center gap-2 text-[13.5px] leading-[19px]"><M size={15} aria-hidden className={mc} />{k === 'final' ? n : `${n.replace('Market regime', 'Regime')} analyst`}<span className={`ml-auto pl-1 text-[10px] ${stance === 'LONG' ? 'text-up' : stance === 'SHORT' ? 'text-down' : 'text-dim'}`}>{stance === 'LONG' ? '▲' : stance === 'SHORT' ? '▼' : ''}</span></li> })}</ul>
      </div>
      {!symbol ? <Empty>No analysis yet. Markets are analyzed when a setup passes the score threshold.</Empty> : <>
        <div className="grid shrink-0 grid-cols-[1.5fr_1fr] gap-2">
          <div className="flex items-center justify-between px-3.5 py-1.5 surface-hot"><div><div className="text-[12.5px] uppercase">Final decision</div><div className={`text-[25px] leading-7 font-semibold ${c}`}>{active ? 'Working' : d ? words(d) : v ? 'No answer' : 'None'}</div></div>{(d === 'LONG' || d === 'SHORT') && <span aria-hidden className={`text-[34px] leading-none ${c}`}>{d === 'LONG' ? '⬈' : '⬊'}</span>}</div>
          <div tabIndex={0} data-tip={(ai?.single_call ? 'All analysts answered in one call, so they did not judge independently of each other. ' : '') + "What the model states, lowered for each disagreement and each missing report. It is not calibrated: 70% does not mean that 70 of 100 such trades win."} className="px-3 py-1.5 text-center surface-off"><div className="text-[12.5px] text-soft">Confidence</div><div className={`num text-[22px] leading-6 font-medium ${c}`}>{ok ? pct(v!.confidence, 0) : '–'}</div><div className="text-[11px] leading-3 text-dim">not calibrated</div></div>
        </div>
        <div className="grid shrink-0 grid-cols-[1.35fr_1fr] gap-3">
          <div className="min-w-0"><h3 className="truncate text-[14px]">{base(symbol)}: {setup ? <><SideTag side={setup.side} /> {setup.strategy}</> : last?.symbol === symbol ? `decided ${when(last.ts)}` : 'no setup'}</h3><p className="line-clamp-2 text-[12.5px] leading-4 text-soft">{ok ? v!.rationale : setup ? setup.reasons.join('. ') : conditions(markets.get(symbol), status?.btc).slice(0, 2).map((x) => x.join(': ')).join('. ')}</p></div>
          <div className="h-12"><MiniCandles symbol={symbol} /></div>
        </div></>}
    </Section>
  )
}

export function RiskPanel({ style }: P) {
  const q = useRisk(), r = q.data, st = useStore((s) => s.status), held = useStore((s) => s.positions), state = st?.risk ?? r?.state
  const rows = r?.exposure && state ? limitRows(r, held.length) : null, on = r?.kill_switches.filter((k) => k.active) ?? []
  return (
    <Section title="Risk monitor" icon={ShieldAlert} style={style} body="px-3.5 pb-2" right={<>{r && !r.reconciled && <b className="text-warn">not reconciled</b>}<Open view="risk" name="risk details" /></>}>
      {!rows || !r || !state ? <Empty>{q.error || 'Waiting for account data'}</Empty> : <div className="flex h-full min-h-24 items-center gap-3">
        <div className="shrink-0 text-center max-2xl:-mx-3"><Gauge r={state} half /></div>
        <div className="min-w-0 flex-1 border-l border-line pl-3">
          {on.length > 0 || !r.entries_enabled ? <p role="alert" className="mb-0.5 truncate text-[12.5px] text-warn" data-tip={on.map((k) => `${words(k.kind)}: ${k.message}`).join('\n') || undefined}>{on.length ? `Kill switch: ${on.map((k) => words(k.kind)).join(', ')}` : `Entries blocked: ${words(r.block_reason)}`}</p> : null}
          {on.length === 0 && r.entries_enabled && held.some((p) => !p.managed) && <p role="alert" className="truncate text-[12.5px] text-warn">{held.filter((p) => !p.managed).length} foreign positions</p>}
          <dl className="num text-[13.5px] leading-[19px]">{rows.map(([k, v, max]) => <div key={k} tabIndex={0} data-tip={`Limit ${max}`} className="flex justify-between gap-2"><dt className="truncate text-soft">{k}</dt><dd className="text-gold">{v}</dd></div>)}</dl>
        </div></div>}
    </Section>
  )
}

export function PerformancePanel({ style }: P) {
  const p = usePerf(), m = p.data?.metrics
  return (
    <Section title="Performance" icon={ChartNoAxesCombined} style={style} body="px-3 pb-2" right={<><Period /><Open view="performance" name="performance" /></>}>
      {!p.data || !m ? <Empty>{p.error || 'Loading…'}</Empty> : <div className="flex h-full min-h-28 gap-3">
        <div className="min-w-0 flex-1">{p.data.equity.length < 2 ? <Empty>The curve starts after two recordings</Empty> : <EquityChart data={p.data.equity} from={m.start_equity} height="100%" bare />}</div>
        <dl className="num flex shrink-0 flex-col justify-center gap-0.5 leading-[15px]">{([['Total return', spct(m.return), tone(m.return)], ['Profit factor', num(m.profit_factor), ''], ['Win rate', pct(m.win_rate, 1), '']] as const).map(([k, v, c]) => <div key={k} className="flex flex-col-reverse"><dt className="text-[12.5px] text-soft">{k}</dt><dd className={`text-[16px] leading-[17px] font-medium ${c}`}>{v}</dd></div>)}</dl>
      </div>}
    </Section>
  )
}

import { BrainCircuit, CircleCheck, CircleDashed, CircleX, LoaderCircle, Maximize2, Orbit, ShieldAlert } from 'lucide-react'
import { lazy, Suspense, useMemo, useState } from 'react'
import { Coin } from '../art/Art'
import { reachOf, total, useBook, columns, SIDE, type Snap } from '../lib/book'
import { base, big, num, pct, price, spct, tone, when, words } from '../lib/format'
import { trust, useLiq, type Cluster, type Liq } from '../lib/liq'
import { isRisky, matches, sets, useMarket, useStore, type Filter } from '../lib/store'
import { hasWebgl } from '../lib/webgl'
import { EquityChart } from './Chart'
import { AGENTS, agentState, conditions, useFocus } from './Intelligence'
import { usePerf } from './Kpis'
import { Gauge, limitRows, useRisk } from './Risk'
import { Empty, Period, Section, Seg, SideTag, usePoll } from './ui'
import { say, tr } from '../lib/i18n'

type P = { style?: React.CSSProperties }
const Stage = lazy(() => import('../three/Stage'))
const PhaseLine = lazy(() => import('../three/Scene').then((m) => ({ default: m.PhaseLine })))
const Open = ({ view, name }: { view: 'universe' | 'ai' | 'risk' | 'performance'; name: string }) => { const set = useStore((s) => s.set); return <button aria-label={tr('Open {0}', name)} data-tip={tr('Open {0}', name)} onClick={() => set({ view })} className="p-1 shrink-0 text-soft hover:text-gold"><Maximize2 size={13} /></button> }

/** The middle of the dashboard: the live order book of the market in focus, or its liquidation map. In 3D, and as numbers beside it. */
export function CoreStage({ style }: P) {
  const { quality, stage, set } = useStore(), symbol = useMarket(), map = stage === 'liq', book = useBook(symbol, !map), liq = useLiq(symbol, map), sim = useStore((s) => s.status?.simulator), off = quality === 'off', [gl] = useState(hasWebgl)
  const note = off ? tr('The 3D view is off. Every figure and control is available without it.') : tr('The 3D view is not available on this device. Trading is unaffected.')
  const flat = map ? <FlatLiq liq={liq.data} note={note} /> : <FlatDepth snap={book.now} note={note} />, day = liq.data?.day, ok = liq.data?.check && trust(liq.data.check)
  const pick = <div className="pointer-events-auto w-fit"><Seg label={tr('Middle of the dashboard')} value={stage} onChange={(v) => set({ stage: v })} items={[['book', tr('Order book')], ['liq', tr('Liquidations')]]} /></div>
  return (
    <section aria-label={map ? tr('Liquidation map') : tr('Order book')} style={style} className="surface min-h-[400px] overflow-hidden xl:min-h-0">
      <Suspense fallback={<Empty>{tr('Loading the 3D view…')}</Empty>}>{off || !gl ? flat : <Stage snaps={book.snaps} symbol={symbol} liq={map ? liq.data : undefined} fallback={flat} />}</Suspense>
      <div className={`pointer-events-none absolute top-0 left-0 z-20 ${map ? 'max-w-[min(100%,46rem)] md:pr-52' : 'max-w-[min(100%,34rem)]'} bg-[linear-gradient(100deg,rgb(5_6_7/.95)_65%,transparent)] py-2 pr-10 pl-3`}>
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1"><h2 className="text-[14px]">{base(symbol)} {map ? tr('liquidation map') : tr('order book')}</h2>{pick}{map && <span className="text-[11px] text-dim">{tr('Estimate')}{sim ? tr(', simulator') : ''}{ok && <>. <span tabIndex={0} data-check={liq.data!.check.verdict} data-tip={ok.tip} className={`pointer-events-auto underline decoration-dotted underline-offset-2 ${ok.good ? 'text-up' : ''}`}>{ok.text}</span></>}</span>}</div>
        {map ? <p className={`text-[12px] ${liq.error || liq.data?.problem ? 'text-warn' : 'text-soft'}`}>{liq.error || (!liq.data ? tr('Calculating…') : liq.data.problem ? tr('{0}. No estimate.', say(liq.data.problem)) : <><b className="font-medium text-down">{tr('Red')}</b>{tr(': shorts liquidated if the price rises.')} <b className="font-medium text-up">{tr('Green')}</b>{tr(': longs if it falls. Brighter: more money. Dots: really happened.')}</>)}{day && <span className="block text-soft md:hidden">{tr('Really liquidated, 24h: longs')} {big(day.LONG)}{tr(', shorts')} {big(day.SHORT)}</span>}</p>
          : <p className={`text-[12px] ${book.fresh ? 'text-soft' : 'text-warn'}`}>{book.error || (book.fresh ? tr('{0}, live. Newest in front, earlier ones behind it', sim ? tr('Simulator') : tr('Bybit')) : book.now ? tr('No fresh book. The last one is shown.') : tr('Waiting for the order book'))}</p>}
      </div>
      {map ? <LiqList liq={liq.data} /> : <Ladder snap={book.now} symbol={symbol} />}
      {!map && <div className="pointer-events-none absolute bottom-1.5 left-3"><Suspense><PhaseLine /></Suspense></div>}
      {off && <button onClick={() => set({ quality: 'auto' })} className="absolute bottom-3 left-1/2 -translate-x-1/2 chip bg-panel hover:text-ink"><Orbit size={13} className="mr-1.5 inline" />{tr('Turn on the 3D view')}</button>}
    </section>
  )
}

/** The figures behind the map. Estimated and reported stand apart, because only the second is a fact. */
function LiqList({ liq: l }: { liq: Liq | null }) {
  if (!l) return null
  const by = (a: Cluster[]) => [...a].sort((p, q) => q.price - p.price)
  const row = (q: Cluster, c: string) => <div key={q.price} className="flex justify-between gap-2 px-2 leading-[19px]"><span className={c}>{price(q.price)}</span><span className="text-dim">{spct(q.distance, 1)}</span><span className="w-12 text-right text-soft">{big(q.usdt)}</span></div>
  const lev = Object.entries(l.assumed.leverage).map(([k, v]) => `${k}x ${Math.round(v * 100)}%`).join(', '), big1 = l.day.largest
  return (
    <div aria-label={tr('Liquidation figures')} className="glass num absolute z-30 top-2 right-2 w-[196px] rounded-lg py-1.5 text-[12px] max-md:hidden">
      <div tabIndex={0} data-tip={tr('From {0} hours of open interest. Assumed for new positions: {1}. No exchange publishes these levels. Real leverage, added margin and older positions are unknown.', l.history_h, lev)} className="flex justify-between px-2 pb-0.5 text-[11px] text-dim"><span className="underline decoration-dotted underline-offset-2">{tr('If the price rises to')}</span><span>{tr('USDT, est.')}</span></div>
      {by(l.clusters.SHORT).map((q) => row(q, 'text-down'))}
      <div className="my-0.5 flex items-baseline justify-between border-y border-line px-2 py-0.5"><b className="text-[15px] font-semibold">{price(l.price)}</b><span className="text-[11px] text-dim">{tr('price')}</span></div>
      <div className="flex justify-between px-2 pb-0.5 text-[11px] text-dim"><span>{tr('If the price falls to')}</span><span>{tr('USDT, est.')}</span></div>
      {by(l.clusters.LONG).map((q) => row(q, 'text-up'))}
      <div tabIndex={0} data-tip={tr('Liquidations the exchange reported while the bot was running. The dots in the map are the largest of the last 72 hours. Green: a long was liquidated. Red: a short.')} className="mt-1.5 border-t border-line px-2 pt-1.5 text-[11px] text-dim"><span className="underline decoration-dotted underline-offset-2">{tr('Really liquidated, 24h')}</span></div>
      <div className="flex justify-between px-2 leading-[19px]"><span className="text-up">{tr('Longs')}</span><span>{big(l.day.LONG)}</span></div>
      <div className="flex justify-between px-2 leading-[19px]"><span className="text-down">{tr('Shorts')}</span><span>{big(l.day.SHORT)}</span></div>
      <div className="flex justify-between px-2 leading-[19px] text-soft"><span>{tr('Largest')}</span><span>{big1 ? tr('{0} at {1}', big(big1.usdt), price(big1.price)) : tr('none yet')}</span></div>
    </div>
  )
}
function FlatLiq({ liq: l, note }: { liq: Liq | null; note: string }) {
  const c = l?.grid.at(-1), max = c ? Math.max(1, ...c) : 1
  return (
    <div className="absolute inset-0 flex flex-col justify-end px-3 pt-24 pb-14 md:pr-52">
      <p className="mb-auto pt-1 text-center text-soft">{note}</p>
      {l && c && <svg role="img" aria-label={tr('Estimated liquidation levels by price')} viewBox={`0 0 ${c.length} 40`} preserveAspectRatio="none" className="h-1/2 w-full">{c.map((v, i) => { const h = Math.sqrt(v / max) * 38; return <rect key={i} x={i + 0.12} width=".76" y={40 - h} height={h} fill={l.low + ((i + 0.5) / c.length) * (l.high - l.low) < l.price ? 'var(--color-up)' : 'var(--color-down)'} /> })}</svg>}
    </div>
  )
}

/** Best levels as the exchange sends them, not grouped. The bar is the value up to and including that level. */
function Ladder({ snap: s, symbol }: { snap: Snap | null; symbol: string }) {
  const last = useStore((x) => x.markets.get(symbol)); useStore((x) => x.version)
  if (!s) return null
  const N = 7, side = (l: [number, number][]) => { let sum = 0; return l.slice(0, N).map(([p, q]) => ({ p, v: p * q, sum: (sum += p * q) })) }
  const a = side(s.asks), b = side(s.bids), max = Math.max(a.at(-1)!.sum, b.at(-1)!.sum), tb = total(s.bids), ta = total(s.asks), share = tb / (tb + ta)
  const digits = Math.min(10, Math.max(...[...s.asks.slice(0, N), ...s.bids.slice(0, N)].map(([p]) => (String(p).split('.')[1] ?? '').length))), at = (p: number) => (p < 1e-6 ? price(p) : p.toLocaleString('en-US', { minimumFractionDigits: digits, maximumFractionDigits: digits }))
  const row = (x: { p: number; v: number; sum: number }, up: boolean) => <div key={x.p} className="relative flex justify-between gap-4 px-2 leading-[18px]"><span aria-hidden className={`absolute inset-y-px right-0 ${up ? 'bg-up/18' : 'bg-down/18'}`} style={{ width: `${(x.sum / max) * 100}%` }} /><span className={`relative ${up ? 'text-up' : 'text-down'}`}>{at(x.p)}</span><span className="relative text-soft">{big(x.v)}</span></div>
  return (
    <div aria-label={tr('Best bids and asks')} className="glass num absolute top-2 right-2 w-[172px] rounded-lg py-1.5 text-[12px] max-md:hidden">
      <div className="flex justify-between px-2 pb-0.5 text-[11px] text-dim"><span>{tr('Price')}</span><span>{tr('USDT')}</span></div>
      {a.slice().reverse().map((x) => row(x, false))}
      <div className="my-0.5 flex items-baseline justify-between border-y border-line px-2 py-0.5"><b className={`text-[15px] font-semibold ${tone(last?.change)}`}>{price(last?.price ?? s.mid)}</b><span className="text-[11px] text-dim">{tr('last')}</span></div>
      {b.map((x) => row(x, true))}
      <div tabIndex={0} data-tip={tr('Value of the {0} visible bid levels against the {1} visible ask levels. Visible orders can be withdrawn at any moment.', s.bids.length, s.asks.length)} className="px-2 pt-1.5"><div className="flex h-1 overflow-hidden rounded bg-down"><span className="bg-up" style={{ width: `${share * 100}%` }} /></div><div className="flex justify-between pt-0.5 text-[11px]"><span className="text-up">{tr('Bids')} {pct(share, 0)}</span><span className="text-down">{pct(1 - share, 0)} {tr('asks')}</span></div></div>
    </div>
  )
}

/** The same book as a flat picture, when 3D is off or not available. */
function FlatDepth({ snap: s, note }: { snap: Snap | null; note: string }) {
  const c = s ? columns(s, reachOf([s])) : null, max = c ? Math.max(...c) : 1
  return (
    <div className="absolute inset-0 flex flex-col justify-end px-3 pt-16 pb-14 md:pr-48">
      <p className="mb-auto pt-1 text-center text-soft">{note}</p>
      {c && <svg role="img" aria-label={tr('Visible bids and asks by distance from the price')} viewBox={`0 0 ${SIDE * 2} 40`} preserveAspectRatio="none" className="h-1/2 w-full">{[...c].map((v, i) => { const h = Math.sqrt(v / max) * 38; return <rect key={i} x={i + 0.12} width=".76" y={40 - h} height={h} fill={i < SIDE ? 'var(--color-up)' : 'var(--color-down)'} /> })}</svg>}
    </div>
  )
}

/** All eligible markets as a list. The same groups light up as towers in the 3D view. */
export function UniversePanel({ style }: P) {
  const { markets, status, filter, set, select, positions: held, setups, favorites } = useStore(), version = useStore((s) => s.version), [all, setAll] = useState(false)
  const list = useMemo(() => [...markets.values()].filter((m) => m.eligible).sort((a, b) => b.turnover - a.turnover), [version])
  const n = useMemo(() => ({ up: list.filter((m) => (m.trend ?? 0) > 0).length, down: list.filter((m) => (m.trend ?? 0) < 0).length, flat: list.filter((m) => !m.trend).length, risk: list.filter(isRisky).length }), [list])
  const x = useMemo(() => sets({ positions: held, setups, favorites, status }), [held, setups, favorites, status?.lists.top?.join()])
  const rows = useMemo(() => list.filter((m) => matches(m, filter, '', x)), [list, filter, x]), p = status?.progress, focus = useMarket()
  const pick = (c: string, name: string, v: number, tip: string, f?: Filter) => {
    const body = <><span className="size-2 shrink-0 rounded-full" style={{ background: c }} /><span className="truncate">{name}</span> <span className="num ml-auto font-medium text-ink">{v}</span></>, k = 'flex items-center gap-1.5 rounded-md px-1.5 py-1 text-[12px] text-soft'
    return f ? <button key={name} data-tip={tip} aria-pressed={filter === f} onClick={() => set({ filter: filter === f ? 'all' : f })} className={`${k} hover:bg-raised ${filter === f ? 'bg-raised !text-ink' : ''}`}>{body}</button> : <div key={name} tabIndex={0} data-tip={tip} className={k}>{body}</div>
  }
  return (
    <Section title={tr('Market universe')} style={style} body="flex flex-col !overflow-hidden" right={<><span className="num truncate" data-tip={tr('{0} markets pass the filters, out of {1} USDT perpetuals', list.length, status?.lists.discovered ?? '–')}>{list.length} {tr('of')} {status?.lists.discovered ?? '–'}</span><Open view="universe" name={tr('the 3D universe')} /></>}>
      <div className="grid shrink-0 grid-cols-2 gap-x-1 xl:max-[1500px]:grid-cols-1 xl:max-[1500px]:[&>*]:col-span-1 border-b border-line px-1.5 pb-1.5">
        {pick('var(--color-up)', tr('Bullish trend'), n.up, tr('Markets in an up trend. Click to show only these, here and in the 3D view.'), 'bullish')}{pick('var(--color-down)', tr('Bearish trend'), n.down, tr('Markets in a down trend. Click to show only these, here and in the 3D view.'), 'bearish')}
        {pick('#7f8693', tr('Neutral'), n.flat, tr('Markets without a clear trend.'))}{pick('var(--color-warn)', tr('Elevated risk'), n.risk, tr('Unstable, very volatile or without data. Overlaps with the trends.'), 'risk')}
        <button onClick={() => set({ view: 'markets' })} data-tip={tr('Rule-based setups found in the latest scan. Opens the market scanner.')} className="col-span-2 mt-0.5 flex justify-between rounded-md px-2 py-1 text-left text-[12.5px] text-soft hover:bg-raised">{p?.running ? <><span>{tr('Scanning')}</span><span className="num text-gold">{p.analysed} {tr('of')} {p.total}</span></> : <><span>{tr('Setups in the last scan')}</span><span className="num text-gold">{status?.lists.long ?? 0} {tr('long,')} {status?.lists.short ?? 0} {tr('short')}</span></>}</button>
      </div>
      <div className="flex shrink-0 justify-between px-3 py-1 text-[11.5px] text-dim"><span>{tr('Market, 24h turnover')}</span><span>{tr('Price, 24h')}</span></div>
      <ul aria-label={tr('Markets by turnover')} className="min-h-0 flex-1 overflow-y-auto px-1.5 pb-1.5 max-xl:min-h-72">
        {rows.slice(0, all ? undefined : 60).map((m) => <li key={m.symbol}><button aria-pressed={focus === m.symbol} data-market={m.symbol} onClick={() => select(m.symbol)} className={`num flex w-full items-center gap-2 rounded-md px-1.5 py-[5px] text-left leading-4 hover:bg-raised ${focus === m.symbol ? 'bg-raised shadow-[inset_2px_0_0_var(--color-info)]' : ''}`}>
          <Coin name={base(m.symbol)} /><span className="min-w-0"><span className="block truncate font-medium">{base(m.symbol)}{x.held.has(m.symbol) && <span className="ml-1.5 text-[11px] text-gold">{tr('open')}</span>}</span><span className="block text-[11.5px] text-dim">{big(m.turnover)}</span></span>
          <span className="ml-auto text-right"><span className="block">{price(m.price)}</span><span className={`block text-[11.5px] ${tone(m.change)}`}>{spct(m.change)}</span></span></button></li>)}
        {!rows.length && <Empty>{list.length ? tr('No market in this group') : tr('Waiting for market data')}</Empty>}
        {!all && rows.length > 60 && <li><button onClick={() => setAll(true)} className="w-full py-2 text-gold hover:underline">{tr('Show all')} {rows.length}</button></li>}
      </ul>
    </Section>
  )
}

const MARK = { running: [LoaderCircle, 'animate-spin text-ai'], done: [CircleCheck, 'text-up'], failed: [CircleX, 'text-warn'], idle: [CircleDashed, 'text-dim'] } as const
/** The last 28 candles of a market. */
function MiniCandles({ symbol }: { symbol: string }) {
  const c = usePoll<{ candles: number[][] }>(`/market/${symbol}/candles?tf=15&limit=50`, 30000).data?.candles.slice(-28)
  if (!c?.length) return <div className="h-full" />
  const hi = Math.max(...c.map((x) => x[2])), lo = Math.min(...c.map((x) => x[3])), y = (v: number) => 2 + (1 - (v - lo) / (hi - lo || 1)) * 56
  return <svg role="img" aria-label={tr('{0}, last 28 candles of 15 minutes', base(symbol))} viewBox={`0 0 ${c.length * 5} 60`} preserveAspectRatio="none" className="h-full w-full">{c.map((x, i) => { const k = x[4] >= x[1] ? 'var(--color-up)' : 'var(--color-down)'; return <g key={x[0]} fill={k}><rect x={i * 5 + 1.9} y={y(x[2])} width=".7" height={Math.max(0.5, y(x[3]) - y(x[2]))} /><rect x={i * 5 + 0.6} y={y(Math.max(x[1], x[4]))} width="3.300" height={Math.max(0.8, Math.abs(y(x[1]) - y(x[4])))} /></g> })}</svg>
}

export function AiPanel({ style }: P) {
  const { ai, run, active, symbol, setup, v, last } = useFocus(), { status, markets } = useStore(), ok = v?.status === 'ok'
  const d = ok ? v!.decision : null, c = d === 'LONG' ? 'text-up' : d === 'SHORT' ? 'text-down' : 'text-soft'
  return (
    <Section title={tr('AI intelligence')} icon={BrainCircuit} style={style} body="px-3.5 pb-2.5 flex flex-col gap-2" right={<>{!ai ? tr('Not connected') : !ai.enabled ? tr('Off') : active ? <span className="text-ai">{tr('Analyzing')} {base(active[0])}</span> : null}<Open view="ai" name={tr('AI intelligence')} /></>}>
      {ai && !ai.enabled && <p className="text-[12.5px] text-soft">{tr('The AI is not configured. The rules decide alone and need a higher score.')}</p>}
      {(ai?.failures ?? 0) > 0 && <p role="alert" className="text-[12.5px] text-warn">{tr('The last')} {ai!.failures} {tr('analyses failed:')} {words(ai!.status)}{tr('. No trade relies on them.')}</p>}
      <ul className="flex min-h-[9.4rem] flex-1 flex-col justify-around">{AGENTS.map(([k, n]) => {
        const { st, stance } = agentState(k, run, v), [M, mc] = MARK[st as keyof typeof MARK] ?? MARK.idle, sure = active ? null : k === 'final' ? (ok ? v!.confidence : null) : v?.reports?.[k]?.confidence
        const long = stance === 'LONG', short = stance === 'SHORT'
        return <li key={k} data-agent={k} data-state={st} data-tip={`${n}: ${stance ? words(stance).toLowerCase() : say(st)}${sure != null ? tr(', confidence {0}', pct(sure, 0)) : ''}`} className={`grid grid-cols-[16px_1fr_64px_52px] 2xl:grid-cols-[16px_1fr_88px_52px] items-center gap-2 text-[12.5px] leading-[19px] ${k === 'final' ? 'border-t border-line pt-1 font-medium' : ''}`}>
          <M size={14} aria-hidden className={mc} /><span className="truncate">{k === 'final' ? n : tr('{0} analyst', k === 'regime' ? tr('Regime') : n)}</span>
          <span aria-hidden className="relative h-1.5 rounded bg-raised"><span className="absolute inset-y-[-2px] left-1/2 w-px bg-edge" />{sure != null && <span className={`absolute inset-y-0 rounded ${long ? 'left-1/2 bg-up' : short ? 'right-1/2 bg-down' : 'left-1/2 -translate-x-1/2 bg-dim'}`} style={{ width: `${sure * 50}%` }} />}</span>
          <span className={`text-right text-[12px] ${long ? 'text-up' : short ? 'text-down' : 'text-dim'}`}>{active ? say(st) : stance ? words(stance).toLowerCase() : '–'}</span></li>
      })}</ul>
      {!symbol ? <Empty>{tr('No analysis yet. Markets are analyzed when a setup passes the score threshold.')}</Empty> : <>
        <div className="grid shrink-0 grid-cols-[1.5fr_1fr] gap-2">
          <div className="flex items-center justify-between px-3 py-1.5 surface-off"><div><div className="text-[11.5px] text-dim">{tr('Final decision')}</div><div className={`text-[20px] leading-6 font-semibold ${c}`}>{active ? tr('Working') : d ? words(d) : v ? tr('No answer') : tr('None')}</div></div>{(d === 'LONG' || d === 'SHORT') && <span aria-hidden className={`text-[26px] leading-none ${c}`}>{d === 'LONG' ? '⬈' : '⬊'}</span>}</div>
          <div tabIndex={0} data-tip={(ai?.single_call ? tr('All analysts answered in one call, so they did not judge independently of each other. ') : '') + tr('What the model states, lowered for each disagreement and each missing report. It is not calibrated: 70% does not mean that 70 of 100 such trades win.')} className="px-3 py-1.5 text-center surface-off"><div className="text-[11.5px] text-dim">{tr('Confidence')}</div><div className={`num text-[19px] leading-6 font-semibold ${c}`}>{ok ? pct(v!.confidence, 0) : '–'}</div><div className="text-[11px] leading-3 text-dim">{tr('not calibrated')}</div></div>
        </div>
        <div className="grid shrink-0 grid-cols-[1.35fr_1fr] gap-3">
          <div className="min-w-0"><h3 className="truncate text-[13px]">{base(symbol)}: {setup ? <><SideTag side={setup.side} /> {say(setup.strategy)}</> : last?.symbol === symbol ? tr('decided {0}', when(last.ts)) : tr('no setup')}</h3><p className="line-clamp-2 text-[12.5px] leading-4 text-soft">{ok ? v!.rationale : setup ? setup.reasons.map((x) => say(x)).join('. ') : conditions(markets.get(symbol), status?.btc).slice(0, 2).map((x) => x.join(': ')).join('. ')}</p></div>
          <div className="h-12"><MiniCandles symbol={symbol} /></div>
        </div></>}
    </Section>
  )
}

export function RiskPanel({ style }: P) {
  const q = useRisk(), r = q.data, st = useStore((s) => s.status), held = useStore((s) => s.positions), state = st?.risk ?? r?.state
  const rows = r?.exposure && state ? limitRows(r, held.length) : null, on = r?.kill_switches.filter((k) => k.active) ?? []
  return (
    <Section title={tr('Risk monitor')} icon={ShieldAlert} style={style} body="px-3.5 pb-2" right={<>{r && !r.reconciled && <b className="text-warn">{tr('not reconciled')}</b>}<Open view="risk" name={tr('risk details')} /></>}>
      {!rows || !r || !state ? <Empty>{q.error || tr('Waiting for account data')}</Empty> : <div className="flex h-full min-h-24 items-center gap-3">
        <div className="shrink-0 text-center max-2xl:-mx-3"><Gauge r={state} half /></div>
        <div className="min-w-0 flex-1 border-l border-line pl-3">
          {on.length > 0 || !r.entries_enabled ? <p role="alert" className="mb-0.5 truncate text-[12.5px] text-warn" data-tip={on.map((k) => `${words(k.kind)}: ${say(k.message)}`).join('\n') || undefined}>{on.length ? tr('Kill switch: {0}', on.map((k) => words(k.kind)).join(', ')) : tr('Entries blocked: {0}', words(r.block_reason))}</p> : null}
          {on.length === 0 && r.entries_enabled && held.some((p) => !p.managed) && <p role="alert" className="truncate text-[12.5px] text-warn">{held.filter((p) => !p.managed).length} {tr('foreign positions')}</p>}
          <dl className="num text-[12.5px] leading-[18px]">{rows.map(([k, v, max]) => <div key={k} tabIndex={0} data-tip={tr('Limit {0}', max)} className="flex justify-between gap-2"><dt className="truncate text-soft">{k}</dt><dd>{v}</dd></div>)}</dl>
        </div></div>}
    </Section>
  )
}

export function PerformancePanel({ style }: P) {
  const p = usePerf(), m = p.data?.metrics
  return (
    <Section title={tr('Performance')} style={style} body="px-3 pb-2" right={<><Period /><Open view="performance" name={tr('performance')} /></>}>
      {!p.data || !m ? <Empty>{p.error || tr('Loading…')}</Empty> : <div className="flex h-full min-h-28 gap-3">
        <div className="min-w-0 flex-1">{p.data.equity.length < 2 ? <Empty>{tr('The curve starts after two recordings')}</Empty> : <EquityChart data={p.data.equity} from={m.start_equity} height="100%" bare />}</div>
        <dl className="num flex shrink-0 flex-col justify-center gap-0.5 leading-[15px]">{([[tr('Total return'), spct(m.return), tone(m.return)], [tr('Profit factor'), num(m.profit_factor), ''], [tr('Win rate'), pct(m.win_rate, 1), '']] as const).map(([k, v, c]) => <div key={k} className="flex flex-col-reverse"><dt className="text-[12.5px] text-soft">{k}</dt><dd className={`text-[15px] leading-[17px] font-semibold ${c}`}>{v}</dd></div>)}</dl>
      </div>}
    </Section>
  )
}

import { AreaSeries, CandlestickSeries, createChart, createSeriesMarkers, HistogramSeries, LineSeries, type IChartApi, type IPriceLine, type ISeriesApi, type ISeriesMarkersPluginApi, type SeriesMarker, type Time } from 'lightweight-charts'
import { useEffect, useRef, useState } from 'react'
import { get } from '../lib/api'
import { base, price as fmt, spct, TF, tone } from '../lib/format'
import { useStore } from '../lib/store'
import type { Trade } from '../lib/types'
import { Coin } from '../art/Art'

const UP = '#22e04e', DOWN = '#ff4a3d'
const THEME = {
  layout: { background: { color: 'transparent' }, textColor: '#c8bbab', fontSize: 12, fontFamily: "'Roboto Condensed Variable', sans-serif", attributionLogo: true, panes: { separatorColor: '#3a2611', separatorHoverColor: '#87500f' } },
  grid: { vertLines: { color: '#1d140b' }, horzLines: { color: '#1d140b' } },
  rightPriceScale: { borderColor: '#3a2611' }, timeScale: { borderColor: '#3a2611', timeVisible: true }, crosshair: { mode: 0 },
} as const
type Ind = 'ema20' | 'ema50' | 'vwap' | 'atr' | 'rsi' | 'macd' | 'macd_signal' | 'macd_hist'
interface Candles { candles: number[][]; indicators: Record<Ind, (number | null)[]>; source: string }
/** Overlay colours passed the palette check for colour blindness against the dark surface. */
const LINES: Partial<Record<Ind, [string, string]>> = { ema20: ['#c08a28', 'EMA 20'], ema50: ['#3b82f6', 'EMA 50'], vwap: ['#db4c86', 'VWAP'], rsi: ['#3b82f6', 'RSI 14'], atr: ['#3b82f6', 'ATR 14'], macd: ['#3b82f6', 'MACD'], macd_signal: ['#c08a28', 'Signal'] }
const STUDIES = { ema: ['ema20', 'ema50'], vwap: ['vwap'], rsi: ['rsi'], macd: ['macd_hist', 'macd', 'macd_signal'], atr: ['atr'] } as const satisfies Record<string, readonly Ind[]>
type Study = keyof typeof STUDIES | 'volume'
const NAMES: [Study, string][] = [['volume', 'Volume'], ['ema', 'EMA'], ['vwap', 'VWAP'], ['rsi', 'RSI'], ['macd', 'MACD'], ['atr', 'ATR']]
interface Levels { entry: number | null; entryName: string; stop: number | null; targets: number[] | null; done: number; exit?: number; solid: boolean }

/** Timeframe and studies the user picked. They stay when the chart moves to another market. */
const chosen: { tf?: string; on: Study[] } = { on: ['volume', 'ema'] }
export function PriceChart({ symbol, trade, fill, head, height = 260 }: { symbol: string; trade?: Trade & { position?: any }; fill?: boolean; /** Title at the left of the timeframes; the studies then move beside the chart. */ head?: React.ReactNode; height?: number }) {
  const box = useRef<HTMLDivElement>(null)
  const ref = useRef<{ c: IChartApi; k: ISeriesApi<'Candlestick'>; s: Map<string, ISeriesApi<any>>; m: ISeriesMarkersPluginApi<Time>; lines: IPriceLine[] } | null>(null)
  const last = useRef<Candles | null>(null)
  const baseTf = useStore((s) => s.status?.base_tf) ?? '60'
  const [tf, setTf] = useState(() => (trade ? fit(trade) : (chosen.tf ?? baseTf))), [error, setError] = useState(''), [ready, setReady] = useState(false)
  const [on, setOn] = useState<Study[]>(chosen.on)
  const pickTf = (k: string) => { setTf(k); if (!trade) chosen.tf = k }, pickOn = (v: Study[]) => { setOn(v); if (!trade) chosen.on = v }
  const [hover, setHover] = useState<number[] | null>(null)
  const pos = useStore((s) => (trade ? undefined : s.positions.find((p) => p.symbol === symbol))), setup = useStore((s) => (trade ? undefined : s.setups.find((x) => x.symbol === symbol)))

  useEffect(() => {
    const c = createChart(box.current!, { ...THEME, autoSize: true })
    const k = c.addSeries(CandlestickSeries, { upColor: UP, downColor: DOWN, wickUpColor: UP, wickDownColor: DOWN, borderVisible: false })
    ref.current = { c, k, s: new Map(), m: createSeriesMarkers(k, []), lines: [] }
    c.subscribeCrosshairMove((e) => { const t = e.time as number | undefined; setHover(t == null ? null : last.current?.candles.find((r) => r[0] / 1000 === t) ?? null) })
    return () => { c.remove(); ref.current = null }
  }, [])

  const paint = () => {
    const x = ref.current, d = last.current
    if (!x || !d) return
    const t = (ms: number) => (ms / 1000) as Time
    x.k.setData(d.candles.map((r) => ({ time: t(r[0]), open: r[1], high: r[2], low: r[3], close: r[4] })))
    x.s.get('volume')?.setData(d.candles.map((r) => ({ time: t(r[0]), value: r[5], color: r[4] >= r[1] ? UP + '55' : DOWN + '55' })))
    for (const [n, s] of x.s) if (n !== 'volume') s.setData(d.candles.flatMap((r, i) => { const v = d.indicators[n as Ind][i]; return v == null ? [] : [{ time: t(r[0]), value: v, ...(n === 'macd_hist' && { color: v >= 0 ? UP + '88' : DOWN + '88' }) }] }))
  }

  // Series follow the chosen studies; RSI, MACD and ATR each get their own pane and scale.
  useEffect(() => {
    const x = ref.current!
    for (const s of x.s.values()) x.c.removeSeries(s)
    x.s.clear()
    const quiet = { priceLineVisible: false, lastValueVisible: false }
    if (on.includes('volume')) {
      x.s.set('volume', x.c.addSeries(HistogramSeries, { ...quiet, priceScaleId: 'vol', priceFormat: { type: 'volume' } }))
      x.c.priceScale('vol').applyOptions({ scaleMargins: { top: 0.84, bottom: 0 } })
    }
    let pane = 0
    for (const [st, ids] of Object.entries(STUDIES) as [keyof typeof STUDIES, readonly Ind[]][]) {
      if (!on.includes(st)) continue
      const p = st === 'ema' || st === 'vwap' ? 0 : ++pane
      for (const id of ids) x.s.set(id, id === 'macd_hist' ? x.c.addSeries(HistogramSeries, quiet, p) : x.c.addSeries(LineSeries, { ...quiet, color: LINES[id]![0], lineWidth: 1, crosshairMarkerVisible: false, lastValueVisible: p > 0 }, p))
      if (st === 'rsi') for (const v of [30, 70]) x.s.get('rsi')!.createPriceLine({ price: v, color: '#87500f', lineStyle: 2, lineWidth: 1, axisLabelVisible: false, title: '' })
    }
    x.c.panes().forEach((p, i) => p.setStretchFactor(i ? 1 : 3.2))
    precision(x, last.current)
    paint()
  }, [on])

  useEffect(() => {
    let off = false, first = true
    setReady(false); last.current = null
    const end = trade ? `&end=${Math.min(Date.now(), Date.parse(trade.closed_at) + 60 * STEP[tf])}` : ''
    const load = async () => {
      try {
        const [d, trades] = await Promise.all([get<Candles>(`/market/${symbol}/candles?tf=${tf}&limit=${trade ? 300 : 500}${end}`), trade ? [trade] : get<Trade[]>(`/trades?symbol=${symbol}&limit=50`)])
        const x = ref.current
        if (off || !x) return
        last.current = d
        precision(x, d); paint()
        const start = d.candles[0]?.[0] ?? 0, step = STEP[tf]
        const at = (iso: string) => ((start + Math.floor((Date.parse(iso) - start) / step) * step) / 1000) as Time
        const mk: SeriesMarker<Time>[] = trades.filter((q) => Date.parse(q.opened_at) > start).flatMap((q) => [
          { time: at(q.opened_at), position: q.side === 'LONG' ? 'belowBar' : 'aboveBar', shape: q.side === 'LONG' ? 'arrowUp' : 'arrowDown', color: '#faf5ee', text: `${q.side.toLowerCase()} entry` },
          { time: at(q.closed_at), position: 'inBar', shape: 'circle', color: q.net_pnl >= 0 ? UP : DOWN, text: `exit ${q.r_multiple >= 0 ? '+' : ''}${q.r_multiple.toFixed(1)}R` }])
        const p = useStore.getState().positions.find((y) => y.symbol === symbol)
        if (!trade && p?.opened_at && Date.parse(p.opened_at) > start) mk.push({ time: at(p.opened_at), position: p.side === 'LONG' ? 'belowBar' : 'aboveBar', shape: p.side === 'LONG' ? 'arrowUp' : 'arrowDown', color: '#ffb64d', text: '' })
        x.m.setMarkers(mk.sort((a, b) => (a.time as number) - (b.time as number)))
        if (first) { x.c.timeScale().setVisibleLogicalRange({ from: d.candles.length - (trade ? 200 : 110), to: d.candles.length + 4 }); first = false }
        setError(d.source === 'cache' ? 'The exchange did not answer. These are stored candles.' : ''); setReady(true)
      } catch (e: any) { if (!off) { setError(e.message); setReady(true) } }
    }
    void load()
    const i = trade ? undefined : setInterval(() => { if (!document.hidden) void load() }, 3000)
    return () => { off = true; clearInterval(i) }
  }, [symbol, tf])

  const plan = trade?.position?.plan
  const levels: Levels | null = trade ? { entry: trade.entry, entryName: 'Entry', stop: trade.position?.initial_stop ?? null, targets: plan?.targets ?? null, done: 0, exit: trade.exit, solid: true }
    : pos ? { entry: pos.entry, entryName: pos.state === 'OPEN' ? 'Entry' : 'Entry order', stop: pos.stop, targets: pos.targets, done: pos.tp_done, solid: pos.state === 'OPEN' }
      : setup ? { entry: setup.entry, entryName: 'Planned entry', stop: setup.stop, targets: setup.targets, done: 0, solid: false } : null
  const key = JSON.stringify(levels)
  useEffect(() => {
    const x = ref.current
    if (!x) return
    x.lines.forEach((l) => x.k.removePriceLine(l)); x.lines = []
    if (!levels) return
    const add = (p: number | null | undefined, color: string, title: string) => { if (p) x.lines.push(x.k.createPriceLine({ price: p, color, title, lineWidth: 1, lineStyle: levels.solid ? 0 : 2, axisLabelVisible: true })) }
    add(levels.entry, '#faf5ee', levels.entryName); add(levels.stop, DOWN, 'SL'); add(levels.exit, '#ffb64d', 'Exit')
    levels.targets?.forEach((t, i) => { if (i >= levels.done) add(t, UP, `TP${i + 1}`) })
  }, [key, symbol])

  const studies = <div role="group" aria-label="Studies" className={head ? 'flex shrink-0 flex-col justify-center gap-1' : 'flex'}>{NAMES.map(([k, n]) => <button key={k} aria-pressed={on.includes(k)} onClick={() => pickOn(on.includes(k) ? on.filter((y) => y !== k) : [...on, k])} className={`rounded px-1.5 py-0.5 text-[12px] ${head ? 'border' : ''} ${on.includes(k) ? 'border-edge bg-raised text-gold' : 'border-line text-dim hover:text-ink'}`}>{n}</button>)}</div>
  const legend = on.flatMap((s) => (s === 'volume' ? [] : STUDIES[s])).filter((i) => LINES[i])
  return (
    <div className={fill ? 'flex h-full flex-col' : ''}>
      <div className="mb-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-[13px]">
        {head}
        <div role="group" aria-label="Timeframe" className={`flex ${head ? 'ml-auto' : ''}`}>{Object.entries(TF).map(([k, n]) => <button key={k} aria-pressed={tf === k} onClick={() => pickTf(k)} className={`rounded px-1.5 py-0.5 ${tf === k ? 'bg-raised text-gold shadow-[inset_0_0_0_1px_var(--color-info)]' : 'text-soft hover:text-ink'}`}>{n}</button>)}</div>
        {!head && studies}
      </div>
      <div className={fill ? 'flex min-h-0 flex-1 gap-2' : ''}>{head && studies}
      <div className={`relative ${fill ? 'min-h-0 flex-1' : ''}`} style={fill ? undefined : { height }}>
        <div ref={box} className="absolute inset-0" role="img" aria-label={`${symbol} candlestick chart, ${TF[tf]}`} />
        <div className="num pointer-events-none absolute top-1 left-1 z-10 flex flex-wrap gap-x-3 text-[10px] text-soft">
          {hover && <span>O {fmt(hover[1])} H {fmt(hover[2])} L {fmt(hover[3])} C {fmt(hover[4])}</span>}
          {legend.map((i) => <span key={i}><i className="mr-1 inline-block h-0.5 w-3 align-middle" style={{ background: LINES[i]![0] }} />{LINES[i]![1]}</span>)}
        </div>
        {!ready && <div className="absolute inset-0 grid place-items-center text-soft">Loading candles…</div>}
      </div></div>
      {error && <p role="alert" className="mt-1 text-[11px] text-warn">{error}</p>}
    </div>
  )
}
const STEP: Record<string, number> = Object.fromEntries(Object.keys(TF).map((k) => [k, (k === 'D' ? 1440 : Number(k)) * 60000]))
/** Smallest timeframe on which the trade spans no more than about 80 candles. */
const fit = (t: Trade) => { const ms = Date.parse(t.closed_at) - Date.parse(t.opened_at); return Object.keys(TF).sort((a, b) => STEP[a] - STEP[b]).find((k) => ms / STEP[k] <= 80) ?? 'D' }
function precision(x: { k: ISeriesApi<'Candlestick'>; s: Map<string, ISeriesApi<any>> }, d: Candles | null) {
  const p = d?.candles.at(-1)?.[4]
  if (!p) return
  const n = Math.max(0, Math.min(10, 4 - Math.floor(Math.log10(Math.abs(p))))), f = { type: 'price' as const, precision: n, minMove: 10 ** -n }
  x.k.applyOptions({ priceFormat: f })
  for (const [k, s] of x.s) if (!['volume', 'rsi'].includes(k)) s.applyOptions({ priceFormat: f })
}

/** Main chart: selected market, otherwise an open position, the best setup, or BTC. */
export function useChartSymbol() {
  return useStore((s) => s.selected ?? s.positions[0]?.symbol ?? s.status?.lists.top?.[0] ?? 'BTCUSDT')
}
export function ChartPanel({ style }: { style?: React.CSSProperties }) {
  const symbol = useChartSymbol(), markets = useStore((s) => s.markets)
  useStore((s) => s.version)
  const m = markets.get(symbol)
  const head = <div className="flex items-center gap-2.5"><Coin name={base(symbol)} size={34} /><div className="leading-5"><h2 className="text-[16px]">{base(symbol)}/USDT</h2><div className={`num text-[15px] ${tone(m?.change)}`}>{fmt(m?.price)} <span className="text-[13px]">{(m?.change ?? 0) > 0 ? '▲' : (m?.change ?? 0) < 0 ? '▼' : ''} {spct(m?.change)}</span></div></div></div>
  return <section aria-label="Chart" style={style} className="min-h-[330px] surface px-3 py-2 xl:min-h-0"><PriceChart key={symbol} symbol={symbol} fill head={head} /></section>
}

/** Single-series equity line with crosshair. */
export function EquityChart({ data, height = 220, from, bare }: { data: [number, number][]; height?: number | string; from: number; /** Without time axis, for small panels. */ bare?: boolean }) {
  const box = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const c = createChart(box.current!, { ...THEME, autoSize: true })
    if (bare) c.applyOptions({ layout: { attributionLogo: false }, timeScale: { visible: false } })
    const s = c.addSeries(AreaSeries, { lineColor: '#ff9d24', topColor: 'rgba(255,157,36,.55)', bottomColor: 'rgba(255,157,36,.03)', lineWidth: 2, priceLineVisible: false })
    const pts = new Map(data.map(([t, v]) => [Math.floor(t / 1000), v]))
    s.setData([...pts].map(([t, value]) => ({ time: t as Time, value })))
    s.createPriceLine({ price: from, color: '#9a8b79', lineStyle: 2, lineWidth: 1, title: 'Start', axisLabelVisible: false })
    c.timeScale().fitContent()
    return () => c.remove()
  }, [data, from])
  return <div ref={box} style={{ height }} role="img" aria-label="Equity over time" />
}

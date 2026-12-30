import { CandlestickSeries, createChart, createSeriesMarkers, HistogramSeries, LineSeries, type IChartApi, type IPriceLine, type ISeriesApi, type ISeriesMarkersPluginApi, type SeriesMarker, type Time } from 'lightweight-charts'
import { useEffect, useRef, useState } from 'react'
import { get } from '../lib/api'
import { TF } from '../lib/format'
import { useStore } from '../lib/store'
import type { Setup, Trade } from '../lib/types'

const THEME = {
  layout: { background: { color: 'transparent' }, textColor: '#a4adbb', fontSize: 11, attributionLogo: true },
  grid: { vertLines: { color: '#171e29' }, horzLines: { color: '#171e29' } },
  rightPriceScale: { borderColor: '#232b38' }, timeScale: { borderColor: '#232b38', timeVisible: true }, crosshair: { mode: 0 },
} as const
interface Candles { candles: number[][]; ema20: (number | null)[]; ema50: (number | null)[]; source: string }

export function PriceChart({ symbol, height = 260 }: { symbol: string; height?: number }) {
  const box = useRef<HTMLDivElement>(null)
  const ref = useRef<{ c: IChartApi; k: ISeriesApi<'Candlestick'>; v: ISeriesApi<'Histogram'>; e20: ISeriesApi<'Line'>; e50: ISeriesApi<'Line'>; m: ISeriesMarkersPluginApi<Time>; lines: IPriceLine[] } | null>(null)
  const baseTf = useStore((s) => s.status?.base_tf) ?? '60'
  const [tf, setTf] = useState(baseTf), [error, setError] = useState(''), [ready, setReady] = useState(false)
  const pos = useStore((s) => s.positions.find((p) => p.symbol === symbol))
  const setup = useStore((s) => s.setups.find((x) => x.symbol === symbol))

  useEffect(() => {
    const c = createChart(box.current!, { ...THEME, autoSize: true })
    const k = c.addSeries(CandlestickSeries, { upColor: '#25c281', downColor: '#f0555e', wickUpColor: '#25c281', wickDownColor: '#f0555e', borderVisible: false })
    const v = c.addSeries(HistogramSeries, { priceScaleId: 'vol', priceFormat: { type: 'volume' }, lastValueVisible: false, priceLineVisible: false })
    c.priceScale('vol').applyOptions({ scaleMargins: { top: 0.82, bottom: 0 } })
    const line = (color: string, title: string) => c.addSeries(LineSeries, { color, lineWidth: 1, title, priceLineVisible: false, lastValueVisible: false, crosshairMarkerVisible: false })
    ref.current = { c, k, v, e20: line('#f0a93b', 'EMA 20'), e50: line('#4a94f5', 'EMA 50'), m: createSeriesMarkers(k, []), lines: [] }
    return () => { c.remove(); ref.current = null }
  }, [])

  useEffect(() => {
    let off = false, first = true
    setReady(false)
    const load = async () => {
      try {
        const [d, trades] = await Promise.all([get<Candles>(`/market/${symbol}/candles?tf=${tf}&limit=500`), get<Trade[]>(`/trades?symbol=${symbol}&limit=50`)])
        const x = ref.current
        if (off || !x) return
        const t = (ms: number) => (ms / 1000) as Time
        const p = d.candles.at(-1)?.[4] ?? 1, digits = Math.max(0, Math.min(10, 4 - Math.floor(Math.log10(Math.abs(p)))))
        x.k.applyOptions({ priceFormat: { type: 'price', precision: digits, minMove: 10 ** -digits } })
        x.k.setData(d.candles.map((r) => ({ time: t(r[0]), open: r[1], high: r[2], low: r[3], close: r[4] })))
        x.v.setData(d.candles.map((r) => ({ time: t(r[0]), value: r[5], color: r[4] >= r[1] ? '#25c28155' : '#f0555e55' })))
        for (const [s, a] of [[x.e20, d.ema20], [x.e50, d.ema50]] as const) s.setData(d.candles.flatMap((r, i) => (a[i] == null ? [] : [{ time: t(r[0]), value: a[i]! }])))
        const start = d.candles[0]?.[0] ?? 0, step = (d.candles[1]?.[0] ?? 0) - start || 1
        const at = (iso: string) => t(start + Math.floor((Date.parse(iso) - start) / step) * step)
        const mk: SeriesMarker<Time>[] = trades.filter((q) => Date.parse(q.opened_at) > start).flatMap((q) => [
          { time: at(q.opened_at), position: q.side === 'LONG' ? 'belowBar' : 'aboveBar', shape: q.side === 'LONG' ? 'arrowUp' : 'arrowDown', color: '#e8ecf2', text: q.side },
          { time: at(q.closed_at), position: 'inBar', shape: 'circle', color: q.net_pnl >= 0 ? '#25c281' : '#f0555e', text: `${q.r_multiple >= 0 ? '+' : ''}${q.r_multiple.toFixed(1)}R` },
        ])
        x.m.setMarkers(mk.sort((a, b) => (a.time as number) - (b.time as number)))
        if (first) { x.c.timeScale().setVisibleLogicalRange({ from: d.candles.length - 110, to: d.candles.length + 4 }); first = false }
        setError(d.source === 'cache' ? 'The exchange did not answer. Showing stored candles.' : ''); setReady(true)
      } catch (e: any) { if (!off) { setError(e.message); setReady(true) } }
    }
    void load()
    const i = setInterval(() => { if (!document.hidden) void load() }, 5000)
    return () => { off = true; clearInterval(i) }
  }, [symbol, tf])

  const levels = pos ? { entry: pos.entry, stop: pos.stop, targets: pos.targets, done: pos.tp_done } : setup ? planned(setup) : null
  const key = JSON.stringify(levels)
  useEffect(() => {
    const x = ref.current
    if (!x) return
    x.lines.forEach((l) => x.k.removePriceLine(l)); x.lines = []
    if (!levels) return
    const add = (p: number | null | undefined, color: string, title: string) => { if (p) x.lines.push(x.k.createPriceLine({ price: p, color, title, lineWidth: 1, lineStyle: pos ? 0 : 2, axisLabelVisible: true })) }
    add(levels.entry, '#e8ecf2', pos ? 'Entry' : 'Planned entry'); add(levels.stop, '#f0555e', 'Stop')
    levels.targets?.forEach((t, i) => { if (i >= levels.done) add(t, '#25c281', `Target ${i + 1}`) })
  }, [key, symbol])

  return (
    <div>
      <div className="mb-1 flex items-center gap-1 text-[11px]">
        {Object.entries(TF).map(([k, n]) => <button key={k} aria-pressed={tf === k} onClick={() => setTf(k)} className={`rounded px-1.5 py-0.5 ${tf === k ? 'bg-raised text-ink' : 'text-soft hover:text-ink'}`}>{n}</button>)}
        <span className="ml-auto flex gap-2 text-dim"><span><i className="mr-1 inline-block h-0.5 w-3 bg-warn align-middle" />EMA 20</span><span><i className="mr-1 inline-block h-0.5 w-3 bg-info align-middle" />EMA 50</span></span>
      </div>
      <div className="relative" style={{ height }}>
        <div ref={box} className="h-full" role="img" aria-label={`${symbol} candlestick chart, ${TF[tf]}`} />
        {!ready && <div className="absolute inset-0 grid place-items-center text-soft">Loading candles…</div>}
      </div>
      {error && <p role="alert" className="mt-1 text-[11px] text-warn">{error}</p>}
    </div>
  )
}
const planned = (s: Setup) => ({ entry: s.entry, stop: s.stop, targets: s.targets, done: 0 })

/** Single-series equity line with crosshair. */
export function EquityChart({ data, height = 200, from }: { data: [number, number][]; height?: number; from: number }) {
  const box = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const c = createChart(box.current!, { ...THEME, autoSize: true })
    const s = c.addSeries(LineSeries, { color: '#4a94f5', lineWidth: 2, priceLineVisible: false })
    const pts = new Map(data.map(([t, v]) => [Math.floor(t / 1000), v]))
    s.setData([...pts].map(([t, value]) => ({ time: t as Time, value })))
    s.createPriceLine({ price: from, color: '#5a6577', lineStyle: 2, lineWidth: 1, title: 'Start', axisLabelVisible: false })
    c.timeScale().fitContent()
    return () => c.remove()
  }, [data, from])
  return <div ref={box} style={{ height }} role="img" aria-label="Equity over time" />
}

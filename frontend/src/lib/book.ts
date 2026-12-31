import { useEffect, useState } from 'react'
import { usePoll } from '../components/ui'

/** Visible order book: [price, quantity], best level first. `ts` is null until a fresh one has arrived. */
export interface Book { symbol: string; ts: number | null; bids: [number, number][]; asks: [number, number][] }
export interface Snap { ts: number; mid: number; reach: number; bids: [number, number][]; asks: [number, number][] }
export const SIDE = 44 // columns a side
export const KEEP = 90 // snapshots kept, about one a second

export function snap(b: Book): Snap | null {
  if (b.ts == null || !b.bids.length || !b.asks.length) return null
  const mid = (b.bids[0][0] + b.asks[0][0]) / 2
  return { ts: b.ts, mid, reach: Math.max(mid - b.bids.at(-1)![0], b.asks.at(-1)![0] - mid) / mid, bids: b.bids, asks: b.asks }
}
/** USDT resting per column. Column 0 is furthest below the price, the last one furthest above it. `reach` is the distance shown on each side, as a share of the price. */
export function columns(s: Snap, reach: number): Float32Array {
  const out = new Float32Array(SIDE * 2), at = (p: number) => Math.min(SIDE - 1, Math.floor((Math.abs(p - s.mid) / s.mid / reach) * SIDE))
  for (const [p, q] of s.bids) if ((s.mid - p) / s.mid <= reach * 1.0001) out[SIDE - 1 - at(p)] += p * q
  for (const [p, q] of s.asks) if ((p - s.mid) / s.mid <= reach * 1.0001) out[SIDE + at(p)] += p * q
  return out
}
export const total = (l: [number, number][]) => l.reduce((a, [p, q]) => a + p * q, 0)
/** Distance to show for these snapshots: the largest one that all recent books reach, so an edge is never empty because data is missing. */
export const reachOf = (h: Snap[]) => { const r = h.slice(-20).map((x) => x.reach).sort((a, b) => a - b); return r[Math.floor(r.length / 2)] ?? 0 }

/** The book of one market with its recent past. The past starts when the market is opened; nothing is filled in. */
export function useBook(symbol: string, on = true) {
  const { data, error } = usePoll<Book>(on ? `/market/${symbol}/book` : null, 1000), [h, set] = useState<{ symbol: string; snaps: Snap[] }>({ symbol, snaps: [] })
  useEffect(() => {
    if (!data || data.symbol !== symbol) return
    const s = snap(data)
    set((o) => { const old = o.symbol === symbol ? o.snaps : []; return !s || old.at(-1)?.ts === s.ts ? (o.symbol === symbol ? o : { symbol, snaps: [] }) : { symbol, snaps: [...old.slice(1 - KEEP), s] } })
  }, [data, symbol])
  const snaps = h.symbol === symbol ? h.snaps : []
  return { snaps, now: snaps.at(-1) ?? null, fresh: !!data?.ts, error }
}

import { usePoll } from '../components/ui'

export type Side = 'LONG' | 'SHORT'
export interface Cluster { price: number; distance: number; usdt: number }
/** `grid` is an estimate, `recorded` and `day` are liquidations reported by the exchange while the bot ran. */
export interface Liq {
  symbol: string; ts: number; price: number; low: number; high: number; problem: string
  hours: number[]; path: number[]; grid: number[][]; history_h: number; clusters: Record<Side, Cluster[]>
  assumed: { leverage: Record<string, number>; maintenance: number }
  recorded: { hour: number; column: number; side: Side; usdt: number }[]
  day: { LONG: number; SHORT: number; count: number; largest: { side: Side; price: number; usdt: number; ts: number } | null }
  recording_since: number
}
export const COLUMNS = 96
export const HOURS = 72
export const useLiq = (symbol: string, on: boolean) => { const p = usePoll<Liq>(on ? `/market/${symbol}/liquidations` : null, 30_000); return { data: p.data?.symbol === symbol ? p.data : null, error: p.error } }

/** Scale: the value that only 0.5% of the cells exceed, so that one extreme cell does not flatten the rest. */
export function scaleOf(grid: number[][]): number {
  const v = grid.flat().filter((x) => x > 0).sort((a, b) => a - b)
  return v.length ? v[Math.min(v.length - 1, Math.floor(v.length * 0.995))] : 1
}
/** About `n` round prices between two prices. */
export function ticks(low: number, top: number, n: number): number[] {
  const raw = (top - low) / n, unit = 10 ** Math.floor(Math.log10(raw)), step = [1, 2, 2.5, 5, 10].map((k) => k * unit).find((k) => k >= raw)!, out: number[] = []
  for (let i = Math.ceil(low / step); i * step <= top; i++) out.push(i * step)
  return out
}
/** Place of a price from low (0) to high (1), or null outside the map. */
export const across = (l: Pick<Liq, 'low' | 'high'>, p: number) => { const x = (p - l.low) / (l.high - l.low); return x >= 0 && x <= 1 ? x : null }
/** Row of a reported hour: 0 is now. Reports from before the first shown hour have no row. */
export function rowOf(l: Pick<Liq, 'hours'>, hour: number): number | null {
  const last = l.hours.at(-1)
  if (last == null) { const r = Math.floor((Math.floor(Date.now() / 36e5) * 36e5 - hour) / 36e5); return r < HOURS ? Math.max(0, r) : null }
  const r = Math.round((last - hour) / 36e5)
  return r < 0 ? 0 : r < Math.max(l.hours.length, 1) ? r : null
}

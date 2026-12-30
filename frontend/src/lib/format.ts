export const TF: Record<string, string> = { '1': '1m', '5': '5m', '15': '15m', '30': '30m', '60': '1H', '240': '4H', D: '1D' }
const none = '–'
type N = number | null | undefined

export function price(x: N): string {
  if (x == null || !isFinite(x)) return none
  const a = Math.abs(x)
  const d = a === 0 ? 2 : a >= 1000 ? 1 : a >= 10 ? 2 : a >= 1 ? 4 : Math.min(10, 3 - Math.floor(Math.log10(a)))
  return x.toLocaleString('en-US', { minimumFractionDigits: d, maximumFractionDigits: d })
}
export const usd = (x: N, d = 2) =>
  x == null || !isFinite(x) ? none : x.toLocaleString('en-US', { minimumFractionDigits: d, maximumFractionDigits: d })
export const signed = (x: N, d = 2) => (x == null || !isFinite(x) ? none : (x > 0 ? '+' : x < 0 ? '−' : '') + usd(Math.abs(x), d))
export const pct = (x: N, d = 2) => (x == null || !isFinite(x) ? none : `${(x * 100).toFixed(d)}%`)
export const spct = (x: N, d = 2) => (x == null || !isFinite(x) ? none : `${x > 0 ? '+' : x < 0 ? '−' : ''}${Math.abs(x * 100).toFixed(d)}%`)
export const num = (x: N, d = 2) => (x == null || !isFinite(x) ? none : x.toFixed(d))
export function big(x: N): string {
  if (x == null || !isFinite(x)) return none
  const a = Math.abs(x)
  return a >= 1e12 ? `${(x / 1e12).toFixed(2)}T` : a >= 1e9 ? `${(x / 1e9).toFixed(2)}B` : a >= 1e6 ? `${(x / 1e6).toFixed(1)}M` : a >= 1e3 ? `${(x / 1e3).toFixed(1)}K` : x.toFixed(0)
}
export function dur(s: N): string {
  if (s == null) return none
  const m = Math.floor(s / 60), h = Math.floor(m / 60), d = Math.floor(h / 24)
  return d ? `${d}d ${h % 24}h` : h ? `${h}h ${m % 60}m` : m ? `${m}m` : `${Math.floor(s)}s`
}
export const clock = (ms: number) => new Date(ms).toLocaleTimeString('en-GB')
export const when = (iso: string) =>
  new Date(iso).toLocaleString('en-GB', { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' })
export const base = (s: string) => s.replace(/USDT$/, '')
export const words = (s: string) => s.replace(/_/g, ' ')
export const tone = (x: N) => (x == null || x === 0 ? 'text-soft' : x > 0 ? 'text-up' : 'text-down')

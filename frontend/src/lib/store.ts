import { create } from 'zustand'
import { get as fetchJson } from './api'
import type { Envelope } from './schema'
import { openSocket, type Link, type LinkStats } from './socket'
import type { Account, Ev, Market, Position, Setup, Status } from './types'

export type Filter = 'all' | 'long' | 'short' | 'setups' | 'top' | 'favorites' | 'positions' | 'bullish' | 'bearish' | 'risk'
export type View = 'command' | 'markets' | 'positions' | 'ai' | 'risk' | 'performance' | 'journal' | 'lab' | 'universe' | 'activity' | 'settings'
export type Quality = 'auto' | 'low' | 'medium' | 'high' | 'ultra' | 'off'

interface State {
  user: { user: string; role: string } | null
  authChecked: boolean
  conn: Link
  link: LinkStats | null
  status: Status | null
  markets: Map<string, Market>
  version: number // bumped whenever `markets` changes
  setups: Setup[]
  positions: Position[]
  account: Partial<Account>
  events: Ev[]
  selected: string | null
  filter: Filter
  query: string
  group: boolean
  favorites: string[]
  view: View
  days: number // reporting period, 0 = everything
  quality: Quality
  stage: 'book' | 'liq' // what the middle of the dashboard shows
  autoLevel: 0 | 1 | 2 | 3 // 3D level chosen by the frame rate while quality is automatic
  select: (s: string | null) => void
  set: (p: Partial<State>) => void
}

const saved = <T,>(k: string, d: T): T => { try { return JSON.parse(localStorage.getItem(k) ?? 'null') ?? d } catch { return d } }
const phone = typeof matchMedia !== 'undefined' && matchMedia('(max-width: 767px)').matches

export const useStore = create<State>()((set) => ({
  user: null, authChecked: false, conn: 'connecting', link: null, status: null, markets: new Map(), version: 0, setups: [], positions: [],
  account: {}, events: [], selected: null, filter: 'all', query: '', group: false, favorites: saved('cc-favorites', []), view: 'command', autoLevel: 1,
  days: saved('cc-days', 7), quality: saved('cc-quality', phone ? 'low' : 'auto') as Quality,
  stage: saved<'book' | 'liq'>('cc-stage', 'book'),
  select: (selected) => set({ selected }),
  set: (p) => set(p),
}))
export const isLive = (s: State) => s.conn === 'live'
if (typeof localStorage !== 'undefined') {
  useStore.subscribe((s, o) => { // preferences only, never account data
    if (s.favorites !== o.favorites) localStorage.setItem('cc-favorites', JSON.stringify(s.favorites))
    if (s.days !== o.days) localStorage.setItem('cc-days', JSON.stringify(s.days))
    if (s.stage !== o.stage) localStorage.setItem('cc-stage', JSON.stringify(s.stage))
    if (s.quality !== o.quality) localStorage.setItem('cc-quality', JSON.stringify(s.quality))
  })
}
export const toggleFavorite = (x: string) => useStore.setState((s) => ({ favorites: s.favorites.includes(x) ? s.favorites.filter((y) => y !== x) : [...s.favorites, x] }))

/** Short-lived facts for the 3D scene. Written only from backend messages and read inside the frame loop. */
export const live = {
  scanned: new Map<string, { at: number; status: string }>(), // when the backend reported the market analysed, and its result
  fx: [] as { kind: 'submitted' | 'filled' | 'closed' | 'opportunity'; symbol: string; at: number; data: Record<string, any> }[],
}

const listeners = new Set<(e: Ev) => void>()
export const onEvent = (f: (e: Ev) => void) => { listeners.add(f); return () => { listeners.delete(f) } }

const FX: Record<string, (typeof live.fx)[number]['kind']> = { order_submitted: 'submitted', order_filled: 'filled', position_closed: 'closed', opportunity: 'opportunity' }
const KEEP = 400
/** Joins event lists without repetition, oldest first. */
export function mergeEvents(a: Ev[], b: Ev[]): Ev[] {
  const m = new Map<string, Ev>()
  for (const e of [...a, ...b]) m.set(e.id, e)
  return [...m.values()].sort((x, y) => x.ts - y.ts).slice(-KEEP)
}

export function apply(m: Pick<Envelope, 'type'> & Record<string, any>) {
  const s = useStore.getState()
  switch (m.type) {
    case 'hello':
      s.set({ status: m.status, events: mergeEvents(s.events, m.events), setups: m.setups, positions: m.positions, account: m.account })
      void resync()
      break
    case 'status':
      s.set({ status: m.status, ...(m.status.account && { account: m.status.account }) })
      break
    case 'phase':
      if (s.status) s.set({ status: { ...s.status, phase: m.phase, phase_symbol: m.symbol } })
      break
    case 'progress': {
      const at = performance.now()
      for (const x of m.symbols as string[]) live.scanned.set(x, { at, status: m.results?.[x] ?? '' })
      if (s.status) s.set({ status: { ...s.status, progress: m.progress } })
      break
    }
    case 'ai':
      if (s.status) s.set({ status: { ...s.status, ai: m.ai } })
      break
    case 'markets': {
      for (const r of m.rows as Market[]) s.markets.set(r.symbol, r)
      s.set({ version: s.version + 1 })
      break
    }
    case 'setups': s.set({ setups: m.setups }); break
    case 'setup':
      s.set({ setups: s.setups.map((x) => (x.symbol === m.setup.symbol && x.strategy === m.setup.strategy ? m.setup : x)) })
      break
    case 'positions': s.set({ positions: m.positions, account: m.account }); break
    case 'event': {
      const e = m.event as Ev
      if (s.events.some((x) => x.id === e.id)) break
      s.set({ events: [...s.events.slice(1 - KEEP), e] })
      const k = FX[e.kind]
      if (k && e.data.symbol && (k !== 'submitted' || e.data.purpose === 'entry')) {
        live.fx = [...live.fx.slice(-20), { kind: k, symbol: e.data.symbol, at: performance.now(), data: e.data }]
      }
      listeners.forEach((f) => f(e))
    }
  }
}

let busy = false
/** Reloads everything over REST: after a reconnect and whenever messages were missed. */
export async function resync() {
  if (busy) return
  busy = true
  const ok = <T,>(p: Promise<T>) => p.catch(() => null) // while the engine starts, parts answer 503; the socket fills them in
  const [st, rows, setups, positions, ev] = await Promise.all([
    ok(fetchJson<Status>('/system/status')), ok(fetchJson<{ rows: Market[] }>('/market/scanner')), ok(fetchJson<Setup[]>('/market/opportunities')),
    ok(fetchJson<Position[]>('/positions')), ok(fetchJson<{ ts: string; kind: string; level: string; message: string; data: any }[]>('/system/events?limit=200'))])
  const s = useStore.getState()
  s.set({
    ...(st && { status: st, account: st.account }), ...(setups && { setups }), ...(positions && { positions }),
    ...(rows && { markets: new Map(rows.rows.map((r) => [r.symbol, r])), version: s.version + 1 }),
    ...(ev && { events: mergeEvents(ev.filter((e) => e.data?.event_id).map((e) => ({ ...e, id: e.data.event_id, ts: Date.parse(e.ts) / 1000 })), s.events) }),
  })
  busy = false
}

export function connect(onUnauthorised: () => void) {
  const s = openSocket({
    url: () => `${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/api/ws`,
    onLink: (conn, link) => useStore.getState().set({ conn, link }),
    onMessage: apply,
    onGap: () => void resync(),
    mayRetry: async () => { try { await fetchJson('/auth/me') } catch (x: any) { if (x.status === 401) { onUnauthorised(); return false } } return true },
  })
  const t = setInterval(() => useStore.getState().set({ link: s.stats() }), 2000)
  return () => { clearInterval(t); s.stop() }
}

export interface Sets { held: Set<string>; setups: Map<string, Setup>; favorites: Set<string>; top: Set<string> }
export function sets(s: Pick<State, 'positions' | 'setups' | 'favorites' | 'status'>): Sets {
  const setups = new Map<string, Setup>()
  for (const x of s.setups) if (!setups.has(x.symbol)) setups.set(x.symbol, x) // ranked, so the first one is the best
  return { held: new Set(s.positions.map((p) => p.symbol)), setups, favorites: new Set(s.favorites), top: new Set(s.status?.lists.top ?? []) }
}
export function matches(m: Market, f: Filter, q: string, x: Sets) {
  if (q && !m.symbol.toLowerCase().includes(q.trim().toLowerCase())) return false
  switch (f) {
    case 'setups': return x.setups.has(m.symbol)
    case 'long': return x.setups.get(m.symbol)?.side === 'LONG'
    case 'short': return x.setups.get(m.symbol)?.side === 'SHORT'
    case 'top': return x.top.has(m.symbol)
    case 'favorites': return x.favorites.has(m.symbol)
    case 'positions': return x.held.has(m.symbol)
    case 'bullish': return (m.trend ?? 0) > 0
    case 'bearish': return (m.trend ?? 0) < 0
    case 'risk': return isRisky(m)
    default: return true
  }
}
export const isRisky = (m: Market) =>
  m.status === 'no data' || m.regime === 'Unstable environment' || m.regime === 'High volatility'

/** The market in focus everywhere: the selected one, otherwise an open position, the best setup, or BTC. */
export const useMarket = () => useStore((s) => s.selected ?? s.positions[0]?.symbol ?? s.status?.lists.top?.[0] ?? 'BTCUSDT')

import { create } from 'zustand'
import { get as fetchJson } from './api'
import type { Account, Ev, Market, Position, Setup, Status } from './types'

export type Filter = 'all' | 'setups' | 'positions' | 'bullish' | 'bearish' | 'risk'
export type Conn = 'connecting' | 'open' | 'closed'

interface State {
  user: { user: string; role: string } | null
  authChecked: boolean
  conn: Conn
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
  select: (s: string | null) => void
  set: (p: Partial<State>) => void
}

export const useStore = create<State>()((set) => ({
  user: null, authChecked: false, conn: 'connecting', status: null, markets: new Map(), version: 0, setups: [], positions: [],
  account: {}, events: [], selected: null, filter: 'all', query: '', group: false,
  select: (selected) => set({ selected }),
  set: (p) => set(p),
}))

/** Short-lived facts for the 3D scene. Written only from backend messages and read inside the frame loop. */
export const live = {
  scanned: new Map<string, number>(), // symbol -> performance.now() when the backend reported it analysed
  fx: [] as { kind: 'submitted' | 'filled' | 'closed'; symbol: string; at: number; data: Record<string, any> }[],
}

type Msg = { type: string; [k: string]: any }
type Listener = (e: Ev) => void
const listeners = new Set<Listener>()
export const onEvent = (f: Listener) => { listeners.add(f); return () => { listeners.delete(f) } }

const FX: Record<string, 'submitted' | 'filled' | 'closed'> = { order_submitted: 'submitted', order_filled: 'filled', position_closed: 'closed' }

export function apply(m: Msg) {
  const s = useStore.getState()
  switch (m.type) {
    case 'hello':
      s.set({ status: m.status, events: m.events, setups: m.setups, positions: m.positions, account: m.account })
      void loadMarkets()
      break
    case 'status':
      s.set({ status: m.status, ...(m.status.account && { account: m.status.account }) })
      break
    case 'phase':
      if (s.status) s.set({ status: { ...s.status, phase: m.phase, phase_symbol: m.symbol } })
      break
    case 'progress': {
      const now = performance.now()
      for (const x of m.symbols as string[]) live.scanned.set(x, now)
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
      s.set({ events: [...s.events.slice(-299), e] })
      const k = FX[e.kind]
      if (k && e.data.symbol && (k !== 'submitted' || e.data.purpose === 'entry')) {
        live.fx = [...live.fx.slice(-20), { kind: k, symbol: e.data.symbol, at: performance.now(), data: e.data }]
      }
      listeners.forEach((f) => f(e))
    }
  }
}

export async function loadMarkets() {
  try {
    const d = await fetchJson<{ rows: Market[] }>('/market/scanner')
    const s = useStore.getState()
    s.set({ markets: new Map(d.rows.map((r) => [r.symbol, r])), version: s.version + 1 })
  } catch { /* the engine is still starting; rows then arrive over the socket */ }
}

/** Keeps one socket open while logged in. Returns a stop function. */
export function connect(onUnauthorised: () => void) {
  let ws: WebSocket | null = null, stopped = false, delay = 1000, timer = 0, last = 0
  const open = () => {
    useStore.getState().set({ conn: 'connecting' })
    ws = new WebSocket(`${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/api/ws`)
    ws.onmessage = (e) => {
      last = Date.now(); delay = 1000
      const m = JSON.parse(e.data)
      if (m.type === 'hello') useStore.getState().set({ conn: 'open' })
      apply(m)
    }
    ws.onclose = async () => {
      if (stopped) return
      useStore.getState().set({ conn: 'closed' })
      try { await fetchJson('/auth/me') } catch (x: any) { if (x.status === 401) { onUnauthorised(); return } }
      if (!stopped) timer = window.setTimeout(open, delay)
      delay = Math.min(delay * 2, 15000)
    }
  }
  open()
  // Status arrives every second, so silence means a dead connection.
  const watch = window.setInterval(() => { if (ws?.readyState === 1 && Date.now() - last > 20000) ws.close() }, 5000)
  return () => { stopped = true; clearTimeout(timer); clearInterval(watch); ws?.close() }
}

export const matches = (m: Market, f: Filter, q: string, held: Set<string>, setups: Set<string>) => {
  if (q && !m.symbol.toLowerCase().includes(q.toLowerCase())) return false
  switch (f) {
    case 'setups': return setups.has(m.symbol)
    case 'positions': return held.has(m.symbol)
    case 'bullish': return (m.trend ?? 0) > 0
    case 'bearish': return (m.trend ?? 0) < 0
    case 'risk': return isRisky(m)
    default: return true
  }
}
export const isRisky = (m: Market) =>
  m.status === 'no data' || m.regime === 'Unstable environment' || m.regime === 'High volatility'

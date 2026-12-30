import { problem, type Envelope } from './schema'

/** connecting: no data yet. live: fresh data. stale: connected but silent. offline: waiting to reconnect. */
export type Link = 'connecting' | 'live' | 'stale' | 'offline'
export interface LinkStats { received: number; invalid: number; duplicates: number; gaps: number; reconnects: number; lastAt: number; delayMs: number | null; nextTry: number; lastProblem: string }

export const STALE_MS = 5000, DEAD_MS = 15000, MAX_DELAY = 15000
interface Options {
  url: () => string
  onLink: (l: Link, s: LinkStats) => void
  onMessage: (m: Envelope) => void
  /** Asked for when messages were missed: the owner reloads the state over REST. */
  onGap: () => void
  /** Called after a lost connection. Return false to stop, for example when the session has ended. */
  mayRetry: () => Promise<boolean>
  make?: (url: string) => WebSocket
  random?: () => number
}

/** One self-healing connection. It knows nothing about trading; it only guarantees order, uniqueness and freshness. */
export function openSocket(o: Options) {
  const s: LinkStats = { received: 0, invalid: 0, duplicates: 0, gaps: 0, reconnects: 0, lastAt: 0, delayMs: null, nextTry: 0, lastProblem: '' }
  let ws: WebSocket | null = null, link: Link = 'connecting', stopped = false, tries = 0, timer: ReturnType<typeof setTimeout> | undefined, boot = '', seq = -1, greeted = false
  const go = (l: Link) => { if (l !== link) { link = l; o.onLink(l, { ...s }) } }

  const receive = (raw: unknown) => {
    let m: any
    try { m = JSON.parse(String(raw)) } catch { m = null }
    const bad = problem(m)
    if (bad) { s.invalid++; s.lastProblem = bad; return }
    s.received++; s.lastAt = Date.now()
    s.delayMs = Math.max(0, Date.now() - m.ts * 1000)
    if (m.type === 'hello') { // full state: whatever came before is void
      boot = m.boot; seq = m.seq; greeted = true; tries = 0
      o.onMessage(m); go('live')
      return
    }
    if (!greeted) return
    if (m.boot !== boot) { boot = m.boot; seq = m.seq; s.gaps++; o.onGap() }
    else if (m.seq <= seq) { s.duplicates++; return }
    else { if (m.seq !== seq + 1) { s.gaps++; o.onGap() } seq = m.seq }
    o.onMessage(m); go('live')
  }

  const open = () => {
    greeted = false
    const w = (ws = (o.make ?? ((u) => new WebSocket(u)))(o.url()))
    s.lastAt = Date.now()
    w.onmessage = (e) => { if (w === ws) receive(e.data) }
    w.onclose = () => { if (w === ws) void lost() }
  }
  const lost = async () => {
    ws = null
    if (stopped) return
    go('offline')
    if (!(await o.mayRetry()) || stopped) return
    // Exponential with jitter, so that several open dashboards do not return in the same instant.
    const wait = Math.min(MAX_DELAY, 1000 * 2 ** tries++) * (0.75 + 0.5 * (o.random ?? Math.random)())
    s.reconnects++; s.nextTry = Date.now() + wait
    o.onLink('offline', { ...s })
    timer = setTimeout(open, wait)
  }
  // The backend sends its status every second, so silence is a fault and not a quiet market.
  const watch = setInterval(() => {
    if (!ws) return
    const quiet = Date.now() - s.lastAt
    if (quiet > DEAD_MS) { const w = ws; w.onclose = null; w.close(); void lost() } else if (quiet > STALE_MS && link === 'live') go('stale')
  }, 1000)
  open()
  return { stop: () => { stopped = true; clearTimeout(timer); clearInterval(watch); ws?.close() }, stats: () => ({ ...s }) }
}

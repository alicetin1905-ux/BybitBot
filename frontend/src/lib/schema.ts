/** Checks the shape of every socket message before it reaches the store. Returns a reason, or null when the message is usable. */
type Check = (x: any) => boolean
const num: Check = (x) => typeof x === 'number' && Number.isFinite(x)
const str: Check = (x) => typeof x === 'string'
const bool: Check = (x) => typeof x === 'boolean'
const obj: Check = (x) => !!x && typeof x === 'object' && !Array.isArray(x)
const list = (f: Check): Check => (x) => Array.isArray(x) && x.every(f)
const maybe = (f: Check): Check => (x) => x == null || f(x)
const shape = (s: Record<string, Check>): Check => (x) => obj(x) && Object.entries(s).every(([k, f]) => f(x[k]))

const event = shape({ id: str, ts: num, kind: str, level: str, message: str, data: obj })
const market = shape({ symbol: str, price: num, change: num, turnover: num, eligible: bool, status: str, score: maybe(num), trend: maybe(num) })
const position = shape({ symbol: str, managed: bool, state: str, side: (x) => x === 'LONG' || x === 'SHORT', qty: num, entry: num, upl: num, notional: num })
const setup = shape({ symbol: str, side: (x) => x === 'LONG' || x === 'SHORT', strategy: str, score: num, entry: num, stop: num, status: str })
const progress = shape({ running: bool, total: num, analysed: num, rejected: num })
const status = shape({ mode: str, phase: str, ready: bool, entries_enabled: bool, kill: list(str), ws: obj, ai: obj, progress, lists: obj, risk: obj, execution: obj, server_time: num })

const TYPES: Record<string, Check> = {
  hello: shape({ status, events: list(event), setups: list(setup), positions: list(position), account: obj }),
  status: shape({ status }), phase: shape({ phase: str, symbol: str }), progress: shape({ progress, symbols: list(str) }),
  ai: shape({ ai: obj }), verdict: shape({ symbol: str, verdict: obj }), markets: shape({ rows: list(market) }),
  setups: shape({ setups: list(setup) }), setup: shape({ setup }), positions: shape({ positions: list(position), account: obj }), event: shape({ event }),
}
export interface Envelope { type: string; seq: number; ts: number; boot: string; [k: string]: any }

export function problem(m: any): string | null {
  if (!obj(m) || !str(m.type)) return 'not a message'
  if (!num(m.seq) || !num(m.ts) || !str(m.boot)) return `${m.type}: envelope incomplete`
  const f = TYPES[m.type]
  if (!f) return `${m.type}: unknown type`
  return f(m) ? null : `${m.type}: unexpected shape`
}

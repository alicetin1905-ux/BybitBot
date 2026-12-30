import { dur, words } from './format'
import type { Link } from './socket'
import type { Status } from './types'

/** ok: operational. warn: degraded. bad: failed. off: not in use. unknown: no current information. */
export type Level = 'ok' | 'warn' | 'bad' | 'off' | 'unknown'
export interface Health { key: string; name: string; level: Level; text: string; detail: string }

/** Status lights. Everything is taken from the engine; without a live link nothing is claimed. */
export function health(s: Status | null, link: Link): Health[] {
  const mk = (key: string, name: string, level: Level, text: string, detail = ''): Health => ({ key, name, level, text, detail })
  const socket = mk('socket', 'WebSocket', link === 'live' ? (s && !s.ws.connected ? 'warn' : 'ok') : link === 'offline' ? 'bad' : 'warn',
    link === 'live' ? (s && !s.ws.connected ? 'Exchange stream down' : 'Live') : link === 'offline' ? 'Offline' : link === 'stale' ? 'Silent' : 'Connecting',
    link === 'live' ? (s?.ws.streams.map((x) => `${x.name}: ${x.connected ? 'connected' : 'down'}, ${x.topics} topics, ${x.reconnects} reconnects`).join('. ') ?? '') : 'The dashboard has no live connection to the backend. The engine is not affected by this.')
  if (!s || link !== 'live') {
    return [mk('account', 'Bybit Demo', 'unknown', 'Not current'), mk('api', 'API', 'unknown', 'Not current'), socket,
      mk('data', 'Market data', 'unknown', 'Not current'), mk('ai', 'AI engine', 'unknown', 'Not current'), mk('exec', 'Execution', 'unknown', 'Not current')]
  }
  const paper = s.environment === 'PAPER', failed = s.demo.checks.filter((c) => !c.ok).map((c) => `${words(c.name)}: ${c.detail}`).join('. ')
  const account = paper ? mk('account', 'Paper', 'off', 'No account used', 'Fills are calculated internally. No order reaches an exchange.')
    : s.simulator ? mk('account', 'Simulator', s.demo.ok ? 'off' : 'bad', s.demo.ok ? 'Not Bybit' : 'Not verified', 'A local exchange simulator with replayed prices. Nothing here is live market data.')
      : mk('account', 'Bybit Demo', s.demo.ok ? 'ok' : 'bad', s.demo.ok ? 'Verified' : 'Not verified', s.demo.ok ? 'The key was verified to belong to a demo account.' : failed || 'The demo account could not be verified. Trading is refused.')
  const api = s.startup_error ? mk('api', 'API', 'bad', 'Failed', s.startup_error)
    : !s.ready ? mk('api', 'API', 'warn', 'Starting') : s.kill.includes('api_errors') ? mk('api', 'API', 'bad', 'Failing', `${s.api_errors} recent errors`)
      : mk('api', 'API', s.api_errors ? 'warn' : 'ok', s.api_errors ? `${s.api_errors} errors` : 'Connected', `Response time ${s.latency_ms} ms`)
  const age = s.ticker_age_s
  const data = age == null ? mk('data', 'Market data', s.ready ? 'bad' : 'warn', 'None yet')
    : mk('data', 'Market data', age < 15 ? 'ok' : age < 45 ? 'warn' : 'bad', age < 15 ? (s.simulator ? 'Replayed' : 'Live') : `${Math.round(age)}s old`, `Last quotes ${age.toFixed(1)} s ago`)
  const a = s.ai
  const ai = !a.enabled ? mk('ai', 'AI engine', 'off', 'Off', 'No provider key is configured. Rules decide alone and need a higher score.')
    : a.failures >= 3 ? mk('ai', 'AI engine', 'bad', 'Failing', `${a.failures} analyses failed in a row: ${words(a.status)}`)
      : mk('ai', 'AI engine', a.failures ? 'warn' : 'ok', a.failures ? words(a.status) : Object.keys(a.active).length ? 'Analysing' : 'Ready', `${a.calls_last_hour} of ${a.calls_per_hour} calls in the last hour`)
  const x = s.execution
  const exec = mk('exec', 'Execution', x.state === 'operational' ? 'ok' : x.state === 'failed' ? 'bad' : 'warn', x.state === 'operational' ? (x.pending ? `${x.pending} pending` : 'Ready') : words(x.state), x.detail)
  return [account, api, socket, data, ai, exec]
}

/** Trading state in one phrase. Blocked entries are never shown as running. */
export function trading(s: Status | null, link: Link): { level: Level; text: string; detail: string } {
  if (!s || link !== 'live') return { level: 'unknown', text: 'Not current', detail: '' }
  if (s.kill.length) return { level: 'bad', text: 'Halted', detail: `Kill switch: ${s.kill.map(words).join(', ')}` }
  if (s.mode === 'RUNNING') return s.entries_enabled ? { level: 'ok', text: 'Autonomous', detail: 'New entries are allowed' } : { level: 'warn', text: 'Entries blocked', detail: s.block_reason }
  return s.mode === 'PAUSED' ? { level: 'warn', text: 'Paused', detail: 'No new entries. Positions stay managed.' } : { level: 'off', text: 'Stopped', detail: 'No new entries. Stops and risk monitoring stay active.' }
}
export const uptime = (s: Status | null) => dur(s?.uptime_s)

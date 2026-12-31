import { dur, words } from './format'
import type { Link } from './socket'
import type { Status } from './types'
import { say, tr } from './i18n'

/** ok: operational. warn: degraded. bad: failed. off: not in use. unknown: no current information. */
export type Level = 'ok' | 'warn' | 'bad' | 'off' | 'unknown'
export interface Health { key: string; name: string; level: Level; text: string; detail: string }

/** Status lights. Everything is taken from the engine; without a live link nothing is claimed. */
export function health(s: Status | null, link: Link): Health[] {
  const mk = (key: string, name: string, level: Level, text: string, detail = ''): Health => ({ key, name, level, text, detail })
  const socket = mk('socket', 'WebSocket', link === 'live' ? (s && !s.ws.connected ? 'warn' : 'ok') : link === 'offline' ? 'bad' : 'warn',
    link === 'live' ? (s && !s.ws.connected ? tr('Exchange stream down') : tr('Live')) : link === 'offline' ? tr('Offline') : link === 'stale' ? tr('Silent') : tr('Connecting'),
    link === 'live' ? (s?.ws.streams.map((x) => tr('{0}: {1}, {2} topics, {3} reconnects', x.name, x.connected ? tr('connected') : tr('down'), x.topics, x.reconnects)).join('. ') ?? '') : tr('The dashboard has no live connection to the backend. The engine is not affected by this.'))
  if (!s || link !== 'live') {
    return [mk('account', tr('Bybit Demo'), 'unknown', tr('Not current')), mk('api', 'API', 'unknown', tr('Not current')), socket,
      mk('data', tr('Market data'), 'unknown', tr('Not current')), mk('ai', tr('AI engine'), 'unknown', tr('Not current')), mk('exec', tr('Execution'), 'unknown', tr('Not current'))]
  }
  const paper = s.environment === 'PAPER', failed = s.demo.checks.filter((c) => !c.ok).map((c) => `${words(c.name)}: ${say(c.detail)}`).join('. ')
  const account = paper ? mk('account', tr('Paper'), 'off', tr('No account used'), tr('Fills are calculated internally. No order reaches an exchange.'))
    : s.simulator ? mk('account', tr('Simulator'), s.demo.ok ? 'off' : 'bad', s.demo.ok ? tr('Not Bybit') : tr('Not verified'), tr('A local exchange simulator with replayed prices. Nothing here is live market data.'))
      : mk('account', tr('Bybit Demo'), s.demo.ok ? 'ok' : 'bad', s.demo.ok ? tr('Verified') : tr('Not verified'), s.demo.ok ? tr('The key was verified to belong to a demo account.') : failed || tr('The demo account could not be verified. Trading is refused.'))
  const api = s.startup_error ? mk('api', 'API', 'bad', tr('Failed'), s.startup_error)
    : !s.ready ? mk('api', 'API', 'warn', tr('Starting')) : s.kill.includes('api_errors') ? mk('api', 'API', 'bad', tr('Failing'), tr('{0} recent errors', s.api_errors))
      : mk('api', 'API', s.api_errors ? 'warn' : 'ok', s.api_errors ? tr('{0} errors', s.api_errors) : tr('Connected'), tr('Response time {0} ms', s.latency_ms))
  const age = s.ticker_age_s
  const data = age == null ? mk('data', tr('Market data'), s.ready ? 'bad' : 'warn', tr('None yet'))
    : mk('data', tr('Market data'), age < 15 ? 'ok' : age < 45 ? 'warn' : 'bad', age < 15 ? (s.simulator ? tr('Replayed') : tr('Live')) : tr('{0}s old', Math.round(age)), tr('Last quotes {0} s ago', age.toFixed(1)))
  const a = s.ai
  const ai = !a.enabled ? mk('ai', tr('AI engine'), 'off', tr('Off'), tr('No provider key is configured. Rules decide alone and need a higher score.'))
    : a.failures >= 3 ? mk('ai', tr('AI engine'), 'bad', tr('Failing'), tr('{0} analyses failed in a row: {1}', a.failures, words(a.status)))
      : mk('ai', tr('AI engine'), a.failures ? 'warn' : 'ok', a.failures ? words(a.status) : Object.keys(a.active).length ? tr('Analysing') : tr('Ready'), tr('{0} of {1} calls in the last hour', a.calls_last_hour, a.calls_per_hour))
  const x = s.execution
  const exec = mk('exec', tr('Execution'), x.state === 'operational' ? 'ok' : x.state === 'failed' ? 'bad' : 'warn', x.state === 'operational' ? (x.pending ? tr('{0} pending', x.pending) : tr('Ready')) : words(x.state), say(x.detail))
  return [account, api, socket, data, ai, exec]
}

/** Trading state in one phrase. Blocked entries are never shown as running. */
export function trading(s: Status | null, link: Link): { level: Level; text: string; detail: string } {
  if (!s || link !== 'live') return { level: 'unknown', text: tr('Not current'), detail: '' }
  if (s.kill.length) return { level: 'bad', text: tr('Halted'), detail: tr('Kill switch: {0}', s.kill.map(words).join(', ')) }
  if (s.mode === 'RUNNING') return s.entries_enabled ? { level: 'ok', text: tr('Autonomous'), detail: tr('New entries are allowed') } : { level: 'warn', text: tr('Entries blocked'), detail: say(s.block_reason) }
  return s.mode === 'PAUSED' ? { level: 'warn', text: tr('Paused'), detail: tr('No new entries. Positions stay managed.') } : { level: 'off', text: tr('Stopped'), detail: tr('No new entries. Stops and risk monitoring stay active.') }
}
export const uptime = (s: Status | null) => dur(s?.uptime_s)

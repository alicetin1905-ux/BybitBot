import { Terminal } from 'lucide-react'
import { useMemo, useState } from 'react'
import { base, words } from '../lib/format'
import { useStore } from '../lib/store'
import type { Ev } from '../lib/types'
import { Empty, Section } from './ui'

const LABEL: Record<string, string> = {
  scan_started: 'Scanner started', scan_analysed: 'Instruments analyzed', scan: 'Scan finished', opportunity: 'Opportunity found', ai_started: 'AI analysis started', ai_decision: 'AI decision', order_submitted: 'Order submitted',
  order_confirmed: 'Order confirmed', order_filled: 'Order filled', order_rejected: 'Order rejected', order_unknown: 'Order outcome unknown', entry_failed: 'Entry failed', stop_moved: 'Stop updated', target_hit: 'Take profit hit',
  position_closed: 'Position closed', trading_halted: 'Trading halted', trading_unblocked: 'Trading unblocked', stream_reconnected: 'Stream reconnected', control: 'Control', security: 'Security', system: 'System', universe: 'Universe', risk: 'Risk event',
}
export function label(e: Ev): string {
  if (e.kind === 'risk_check') return e.data.passed ? 'Risk check passed' : 'Risk check failed'
  if (e.kind === 'kill') {
    if (e.data.switch === 'daily_loss' && e.data.active) return 'Daily limit reached'
    if (e.data.switch === 'api_errors' && !e.data.active) return 'API recovered'
    return e.data.active ? 'Kill switch on' : 'Kill switch off'
  }
  return LABEL[e.kind] ?? words(e.kind)
}
const GROUP: Record<string, (e: Ev) => boolean> = {
  all: () => true,
  trading: (e) => /^(order|entry|stop|target|position|opportunity|risk_check|control)/.test(e.kind),
  scanner: (e) => /^(scan|ai_|opportunity|universe)/.test(e.kind),
  risk: (e) => /^(risk|kill|trading_|security|stream|system)/.test(e.kind),
}
const good = new Set(['order_filled', 'target_hit', 'order_confirmed', 'trading_unblocked'])
const colour = (e: Ev) => (e.level === 'error' || e.kind === 'trading_halted' || (e.kind === 'kill' && e.data.active) ? 'text-down' : e.level === 'warning' ? 'text-warn' : good.has(e.kind) || (e.kind === 'position_closed' && e.data.net_pnl > 0) ? 'text-up' : e.kind.startsWith('ai_') ? 'text-ai' : 'text-info')

export function Feed({ style, className, limit = 120 }: { style?: React.CSSProperties; className?: string; limit?: number }) {
  const events = useStore((s) => s.events), [g, setG] = useState('all')
  const list = useMemo(() => events.filter(GROUP[g]).slice(-limit).reverse(), [events, g, limit])
  return (
    <Section title="Live activity" icon={Terminal} style={style} className={className} body="" right={
      <select aria-label="Filter activity" value={g} onChange={(e) => setG(e.target.value)} className="field !py-0.5 text-[11px]">{[['all', 'Everything'], ['trading', 'Trading'], ['scanner', 'Scanner and AI'], ['risk', 'Risk and system']].map(([k, t]) => <option key={k} value={k}>{t}</option>)}</select>}>
      {!list.length ? <Empty>No events yet</Empty> : <ol className="p-1.5 text-[11.5px]">{list.map((e) => (
        <li key={e.id} data-event={e.id} data-tip={`${e.level === 'info' ? 'Information' : e.level === 'warning' ? 'Warning' : 'Error'}, ${new Date(e.ts * 1000).toLocaleString('en-GB')}\nEvent ${e.id}`} className="feed-in grid grid-cols-[3.9rem_1fr] gap-x-2 rounded px-1.5 py-1 hover:bg-raised">
          <time className="num text-dim">{new Date(e.ts * 1000).toLocaleTimeString('en-GB')}</time>
          <div className="min-w-0"><span className={`font-medium ${colour(e)}`}>{label(e)}</span>{e.data.symbol && <span className="ml-1.5 text-ink">{base(e.data.symbol)}</span>}<div className="break-words text-soft">{e.message}</div></div>
        </li>))}</ol>}
    </Section>
  )
}

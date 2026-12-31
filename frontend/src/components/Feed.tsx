import { Terminal } from 'lucide-react'
import { useMemo, useState } from 'react'
import { base, words } from '../lib/format'
import { useStore } from '../lib/store'
import type { Ev } from '../lib/types'
import { Empty, Section } from './ui'
import { say, tr } from '../lib/i18n'

const LABEL: Record<string, string> = {
  scan_started: tr('Scanner started'), scan_analysed: tr('Instruments analyzed'), scan: tr('Scan finished'), opportunity: tr('Opportunity found'), ai_started: tr('AI analysis started'), ai_decision: tr('AI decision'), order_submitted: tr('Order submitted'),
  order_confirmed: tr('Order confirmed'), order_filled: tr('Order filled'), order_rejected: tr('Order rejected'), order_unknown: tr('Order outcome unknown'), entry_failed: tr('Entry failed'), stop_moved: tr('Stop updated'), target_hit: tr('Take profit hit'),
  position_closed: tr('Position closed'), trading_halted: tr('Trading halted'), trading_unblocked: tr('Trading unblocked'), stream_reconnected: tr('Stream reconnected'), control: tr('Control'), security: tr('Security'), system: tr('System'), universe: tr('Universe'), risk: tr('Risk event'),
}
export function label(e: Ev): string {
  if (e.kind === 'risk_check') return e.data.passed ? tr('Risk check passed') : tr('Risk check failed')
  if (e.kind === 'kill') {
    if (e.data.switch === 'daily_loss' && e.data.active) return tr('Daily limit reached')
    if (e.data.switch === 'api_errors' && !e.data.active) return tr('API recovered')
    return e.data.active ? tr('Kill switch on') : tr('Kill switch off')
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
    <Section title={tr('Live activity')} icon={Terminal} style={style} className={className} body="" right={
      <select aria-label={tr('Filter activity')} value={g} onChange={(e) => setG(e.target.value)} className="field !py-0.5 text-[11px]">{[['all', tr('Everything')], ['trading', tr('Trading')], ['scanner', tr('Scanner and AI')], ['risk', tr('Risk and system')]].map(([k, t]) => <option key={k} value={k}>{t}</option>)}</select>}>
      {!list.length ? <Empty>{tr('No events yet')}</Empty> : <ol className="p-1.5 text-[11.5px]">{list.map((e) => (
        <li key={e.id} data-event={e.id} data-tip={tr('{0}, {1}\nEvent {2}', e.level === 'info' ? tr('Information') : e.level === 'warning' ? tr('Warning') : tr('Error'), new Date(e.ts * 1000).toLocaleString('en-GB'), e.id)} className="feed-in grid grid-cols-[3.9rem_1fr] gap-x-2 rounded px-1.5 py-1 hover:bg-raised">
          <time className="num text-dim">{new Date(e.ts * 1000).toLocaleTimeString('en-GB')}</time>
          <div className="min-w-0"><span className={`font-medium ${colour(e)}`}>{label(e)}</span>{e.data.symbol && <span className="ml-1.5 text-ink">{base(e.data.symbol)}</span>}<div className="break-words text-soft">{say(e.message)}</div></div>
        </li>))}</ol>}
    </Section>
  )
}

import { Ban, CirclePause, CirclePlay, OctagonAlert, Play, Square, X, type LucideIcon } from 'lucide-react'
import { useState } from 'react'
import { ApiError, get, post } from '../lib/api'
import { base, words } from '../lib/format'
import { useStore } from '../lib/store'
import type { Position, Status } from '../lib/types'
import { Modal } from './ui'

interface Action {
  key: string; label: string; icon: LucideIcon; path: string; body?: unknown; title: string; text: string; danger?: boolean; confirm?: boolean
  /** The state the engine must report afterwards. Success is only announced when it does. */
  proof: (s: Status, p: Position[]) => string | null
  done: string
}
const running = (s: Status) => (s.mode === 'RUNNING' ? (s.entries_enabled ? null : `Trading runs but new entries are blocked: ${words(s.block_reason)}`) : `The engine reports ${s.mode.toLowerCase()}`)
const none = (p: Position[]) => { const o = p.filter((x) => x.state === 'OPEN').map((x) => base(x.symbol)); return o.length ? `Still open: ${o.join(', ')}` : null }
export const ACTIONS: Record<string, Action> = {
  start: { key: 'start', label: 'Start autonomous trading', icon: Play, path: '/system/start', confirm: true, title: 'Start autonomous trading?', text: 'The engine will open and manage positions on its own within the risk limits. The demo account and the risk engine are checked first.', proof: running, done: 'Autonomous trading is running' },
  pause: { key: 'pause', label: 'Pause new entries', icon: CirclePause, path: '/system/pause', title: '', text: '', proof: (s) => (s.mode === 'PAUSED' && !s.entries_enabled ? null : `The engine reports ${s.mode.toLowerCase()}`), done: 'New entries are paused. Open positions stay managed.' },
  resume: { key: 'resume', label: 'Resume trading', icon: CirclePlay, path: '/system/resume', body: {}, confirm: true, title: 'Resume trading?', text: 'Health and risk checks run first. New entries are allowed again when they pass.', proof: running, done: 'Trading resumed' },
  stop: { key: 'stop', label: 'Stop trading', icon: Square, path: '/system/stop', confirm: true, title: 'Stop trading?', text: 'No new entries, and pending entries are cancelled. Open positions are not closed: they keep their stops, and risk monitoring continues.', proof: (s) => (s.mode === 'STOPPED' ? null : `The engine reports ${s.mode.toLowerCase()}`), done: 'Trading stopped. Open positions stay managed.' },
  close: { key: 'close', label: 'Close all positions', icon: X, path: '/positions/close-all', body: { confirm: 'CLOSE ALL' }, confirm: true, danger: true, title: 'Close all positions?', text: 'Every open position on the account is closed at market, and new entries are paused. The result is shown after the exchange confirms it.', proof: (_, p) => none(p), done: 'All positions are closed, confirmed by the exchange' },
  cancel: { key: 'cancel', label: 'Cancel all orders', icon: Ban, path: '/orders/cancel-all', body: { confirm: 'CANCEL ALL' }, confirm: true, danger: true, title: 'Cancel all orders?', text: 'Removes pending entries and profit targets. Protective stops stay in place, and positions stay open.', proof: () => null, done: 'All orders are cancelled, confirmed by the exchange. Stops remain.' },
  emergency: { key: 'emergency', label: 'Emergency stop', icon: OctagonAlert, path: '/system/emergency-stop', body: { confirm: 'EMERGENCY STOP' }, confirm: true, danger: true, title: 'Emergency stop?', text: 'Blocks all new entries, cancels pending entries and closes every position at market. Trading stays blocked until an operator clears it. If a position cannot be closed, it is named here.', proof: (s, p) => (s.kill.includes('emergency') ? none(p) : 'The engine does not report an emergency stop'), done: 'Emergency stop is active. No open positions, confirmed by the exchange.' },
}
export type Notice = { text: string; ok: boolean; detail?: string[] }

export function useActions(notify: (n: Notice) => void) {
  const [ask, setAsk] = useState<Action | null>(null), [busy, setBusy] = useState('')
  const exec = async (a: Action, body = a.body) => {
    setBusy(a.key)
    try {
      await post(a.path, body)
      const [s, p] = await Promise.all([get<Status>('/system/status'), get<Position[]>('/positions')])
      useStore.getState().set({ status: s, account: s.account, positions: p })
      const bad = a.proof(s, p)
      notify(bad ? { ok: false, text: `${a.label}: accepted, but not in effect`, detail: [bad] } : { ok: true, text: a.done })
    } catch (e) {
      const x = e as ApiError
      notify({ ok: false, text: x.status === 0 || x.status >= 502 ? `${a.label}: outcome unknown` : `${a.label} failed`, detail: [...(x.problems.length ? x.problems : [x.message]), ...(x.status === 0 ? ['Check positions and orders on Bybit if this persists.'] : [])] })
    }
    setBusy(''); setAsk(null)
  }
  const run = (k: string) => { const a = ACTIONS[k]; if (a.confirm) setAsk(a); else void exec(a) }
  const closeOne = (symbol: string) => setAsk({
    key: 'one', label: `Close ${base(symbol)}`, icon: X, path: `/positions/${symbol}/close`, body: { confirm: symbol }, danger: true, title: `Close ${base(symbol)}?`,
    text: 'The position is closed at market.', proof: (_, p) => none(p.filter((x) => x.symbol === symbol)), done: `${base(symbol)} is closed, confirmed by the exchange` })
  return { run, closeOne, busy, dialog: ask && <Confirm a={ask} busy={!!busy} onCancel={() => setAsk(null)} onOk={(b) => void exec(ask, b ?? ask.body)} /> }
}

export const MANUAL = ['drawdown', 'order_failures', 'slippage', 'reconciliation', 'emergency']
function Confirm({ a, busy, onCancel, onOk }: { a: Action; busy: boolean; onCancel: () => void; onOk: (body?: unknown) => void }) {
  const kill = useStore((s) => s.status?.kill) ?? [], open = useStore((s) => s.positions).filter((p) => p.state === 'OPEN')
  const manual = a.key === 'resume' ? kill.filter((k) => MANUAL.includes(k)) : [], flat = a.key === 'close' || a.key === 'emergency'
  const [ack, setAck] = useState<string[]>([])
  return (
    <Modal title={<span className={a.danger ? 'text-down' : ''}>{a.title}</span>} onClose={onCancel} locked={busy}>
      <p className="text-soft">{a.text}</p>
      {flat && <p className="mt-3 rounded-md border border-line p-2.5" aria-live="polite">{busy ? `Closing. ${open.length} still open` : open.length ? `${open.length} open: ${open.map((p) => base(p.symbol)).join(', ')}` : 'There are no open positions now.'}</p>}
      {manual.length > 0 && <fieldset className="mt-3 space-y-1.5 rounded-md border border-warn/50 p-3">
        <legend className="px-1 text-warn">These safety stops need your acknowledgement</legend>
        {manual.map((k) => <label key={k} className="flex items-center gap-2"><input type="checkbox" checked={ack.includes(k)} onChange={(e) => setAck(e.target.checked ? [...ack, k] : ack.filter((x) => x !== k))} />{words(k)}</label>)}
      </fieldset>}
      <div className="mt-5 flex justify-end gap-2">
        <button autoFocus disabled={busy} onClick={onCancel} className="rounded-md border border-edge px-4 py-2.5 hover:bg-raised disabled:opacity-50">Keep as is</button>
        <button disabled={busy || ack.length < manual.length} onClick={() => onOk(a.key === 'resume' ? { acknowledge: ack } : undefined)} className={`head rounded-md px-4 py-2.5 disabled:opacity-50 ${a.danger ? 'bg-crit text-white' : 'bg-up text-bg'}`}>{busy ? 'Working…' : a.label}</button>
      </div>
    </Modal>
  )
}

/** Why a command makes no sense right now, or null when it is available. The backend checks everything again. */
export function blocked(k: string, s: Status | null, live: boolean, open: number): string | null {
  if (k === 'emergency') return null // always offered, even without a live link
  if (!live || !s) return 'Not available without a live connection'
  if (!s.ready) return 'The engine is starting'
  if (k === 'start') return s.kill.length ? 'A kill switch is active. Use Resume.' : s.mode === 'STOPPED' ? null : s.mode === 'RUNNING' ? 'Trading is already running' : 'Trading is paused. Use Resume.'
  if (k === 'pause') return s.mode === 'RUNNING' ? null : 'New entries are already off'
  if (k === 'resume') return s.mode === 'PAUSED' || s.kill.length ? null : 'Nothing to resume'
  if (k === 'stop') return s.mode === 'STOPPED' ? 'Trading is already stopped' : null
  if (k === 'close') return open ? null : 'There are no open positions'
  return null
}

export function Dock({ actions, operator }: { actions: ReturnType<typeof useActions>; operator: boolean }) {
  const { status: s, conn } = useStore(), open = useStore((x) => x.positions.length)
  if (!operator) return <footer className="border-t border-line bg-panel px-3 py-2 text-soft">Read-only access. Trading commands need the operator account.</footer>
  const [all, setAll] = useState(false) // small screens show the next sensible command; the emergency stop is always in the header
  const next = s?.mode === 'STOPPED' && !s.kill.length ? 'start' : s?.mode === 'PAUSED' || s?.kill.length ? 'resume' : ''
  const lead = next || 'pause'
  return (
    <footer aria-label="Trading controls" className="grid shrink-0 grid-cols-2 gap-2 border-t border-line bg-panel/95 p-2 lg:grid-cols-[1.5fr_1fr_1fr_1fr_1fr_1fr_1.2fr]">
      {Object.values(ACTIONS).map((a) => {
        const why = blocked(a.key, s, conn === 'live', open), Icon = a.icon, main = a.key === next
        return (
          <span key={a.key} data-tip={why ?? undefined} className={a.key === lead ? 'order-first lg:order-none' : all ? (a.key === 'emergency' ? 'max-lg:col-span-2' : '') : 'max-lg:hidden'}>
            <button disabled={!!why || !!actions.busy} onClick={() => actions.run(a.key)} className={`head flex h-11 w-full items-center justify-center gap-2 rounded-md border px-2 text-[13px] leading-tight transition-colors disabled:opacity-40 ${
              a.key === 'emergency' ? 'border-crit bg-crit text-white hover:brightness-110' : main ? 'border-up bg-up text-bg hover:brightness-110' : a.danger ? 'border-down/60 text-down enabled:hover:bg-down/15' : 'border-edge text-ink enabled:hover:bg-raised'}`}>
              <Icon size={17} aria-hidden className="shrink-0" />{actions.busy === a.key ? 'Working…' : a.label}
            </button>
          </span>
        )
      })}
      <button aria-expanded={all} onClick={() => setAll(!all)} className={`head h-11 rounded-md border border-edge text-soft lg:hidden ${all ? 'col-span-2' : ''}`}>{all ? 'Fewer controls' : 'All controls'}</button>
    </footer>
  )
}

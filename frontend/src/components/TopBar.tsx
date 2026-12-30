import { useEffect, useRef, useState } from 'react'
import { ApiError, post } from '../lib/api'
import { dur, signed, spct, tone, usd, words } from '../lib/format'
import { useStore } from '../lib/store'

interface Action { key: string; label: string; path: string; body?: unknown; title: string; text: string; danger?: boolean; confirm?: boolean }
const ACTIONS: Record<string, Action> = {
  start: { key: 'start', label: 'Start autonomous trading', path: '/system/start', confirm: true, title: 'Start autonomous trading?', text: 'The engine will open and manage positions on its own within the risk limits. The demo account and the risk engine are checked first.' },
  pause: { key: 'pause', label: 'Pause new entries', path: '/system/pause', title: '', text: '' },
  resume: { key: 'resume', label: 'Resume trading', path: '/system/resume', body: {}, confirm: true, title: 'Resume trading?', text: 'Health and risk checks run first. New entries are allowed again when they pass.' },
  stop: { key: 'stop', label: 'Stop all trading', path: '/system/stop', confirm: true, title: 'Stop all trading?', text: 'No new entries, and pending entries are cancelled. Open positions keep their stops and risk monitoring continues.' },
  cancel: { key: 'cancel', label: 'Cancel all orders', path: '/orders/cancel-all', body: { confirm: 'CANCEL ALL' }, confirm: true, danger: true, title: 'Cancel all orders?', text: 'Removes pending entries and profit targets. Protective stops stay in place.' },
  close: { key: 'close', label: 'Close all positions', path: '/positions/close-all', body: { confirm: 'CLOSE ALL' }, confirm: true, danger: true, title: 'Close all positions?', text: 'Every open position on the account is closed at market, and new entries are paused.' },
  emergency: { key: 'emergency', label: 'Emergency stop', path: '/system/emergency-stop', body: { confirm: 'EMERGENCY STOP' }, confirm: true, danger: true, title: 'Emergency stop?', text: 'Blocks all entries, cancels pending entries and closes every position at market. Trading stays blocked until an operator clears it.' },
}
const DONE: Record<string, string> = {
  start: 'Autonomous trading started', pause: 'New entries paused', resume: 'Trading resumed', stop: 'Trading stopped',
  cancel: 'All orders cancelled and verified', close: 'All positions closed and verified', emergency: 'Emergency stop active, no open positions',
}
export type Notice = { text: string; ok: boolean; detail?: string[] }

export function useActions(notify: (n: Notice) => void) {
  const [ask, setAsk] = useState<Action | null>(null), [busy, setBusy] = useState('')
  const exec = async (a: Action, body = a.body) => {
    setBusy(a.key)
    try { await post(a.path, body); notify({ ok: true, text: DONE[a.key] ?? 'Done' }) }
    catch (e) { const x = e as ApiError; notify({ ok: false, text: `${a.label} failed`, detail: x.problems.length ? x.problems : [x.message] }) }
    setBusy(''); setAsk(null)
  }
  const run = (k: string) => { const a = ACTIONS[k]; if (a.confirm) setAsk(a); else void exec(a) }
  const closeOne = (symbol: string) => setAsk({ key: 'one', label: `Close ${symbol}`, path: `/positions/${symbol}/close`, body: { confirm: symbol }, danger: true, title: `Close ${symbol}?`, text: 'The position is closed at market.' })
  return { run, closeOne, busy, dialog: ask && <Dialog a={ask} busy={!!busy} onCancel={() => setAsk(null)} onOk={(b) => void exec(ask, b ?? ask.body)} /> }
}

const MANUAL = ['drawdown', 'order_failures', 'slippage', 'reconciliation', 'emergency']
function Dialog({ a, busy, onCancel, onOk }: { a: Action; busy: boolean; onCancel: () => void; onOk: (body?: unknown) => void }) {
  const ref = useRef<HTMLDialogElement>(null)
  const kill = useStore((s) => s.status?.kill) ?? []
  const manual = a.key === 'resume' ? kill.filter((k) => MANUAL.includes(k)) : []
  const [ack, setAck] = useState<string[]>([])
  useEffect(() => { ref.current?.showModal() }, [])
  return (
    <dialog ref={ref} onCancel={onCancel} aria-labelledby="dlg" className="m-auto w-[min(26rem,92vw)] rounded-lg border border-line bg-panel p-5 text-ink backdrop:bg-black/60">
      <h2 id="dlg" className="text-base font-medium">{a.title}</h2>
      <p className="mt-2 text-soft">{a.text}</p>
      {manual.length > 0 && <fieldset className="mt-3 space-y-1 rounded border border-warn/50 p-3">
        <legend className="px-1 text-warn">These safety stops need your acknowledgement</legend>
        {manual.map((k) => <label key={k} className="flex items-center gap-2"><input type="checkbox" checked={ack.includes(k)} onChange={(e) => setAck(e.target.checked ? [...ack, k] : ack.filter((x) => x !== k))} />{words(k)}</label>)}
      </fieldset>}
      <div className="mt-5 flex justify-end gap-2">
        <button autoFocus onClick={onCancel} className="rounded border border-line px-3 py-2">Cancel</button>
        <button disabled={busy || ack.length < manual.length} onClick={() => onOk(a.key === 'resume' ? { acknowledge: ack } : undefined)} className={`rounded px-3 py-2 font-medium text-bg disabled:opacity-50 ${a.danger ? 'bg-down' : 'bg-up'}`}>{busy ? 'Working…' : a.label}</button>
      </div>
    </dialog>
  )
}

function Stat({ k, v, ok, title }: { k: string; v: string; ok?: boolean | null; title?: string }) {
  return (
    <div title={title} className="shrink-0">
      <div className="text-[10px] text-dim">{k}</div>
      <div className="flex items-center gap-1.5 whitespace-nowrap">{ok !== undefined && <span aria-hidden className={ok === null ? 'text-dim' : ok ? 'text-up' : 'text-warn'}>{ok === null ? '○' : ok ? '●' : '▲'}</span>}{v}</div>
    </div>
  )
}

export function TopBar({ actions, operator, onLogout }: { actions: ReturnType<typeof useActions>; operator: boolean; onLogout: () => void }) {
  const { status: s, conn, account: a, user } = useStore()
  const live = conn === 'open' && !!s
  const fresh = live && s.ticker_age_s != null && s.ticker_age_s < 20
  const env = s?.environment ?? '…'
  const B = ({ k, primary, label }: { k: string; primary?: boolean; label?: string }) => (
    <button disabled={!operator || !live || !!actions.busy} onClick={() => actions.run(k)} className={`rounded px-2.5 py-1.5 whitespace-nowrap disabled:opacity-45 ${primary ? 'bg-up font-medium text-bg' : 'border border-line text-ink hover:bg-raised'}`}>{actions.busy === k ? 'Working…' : label ?? ACTIONS[k].label}</button>
  )
  return (
    <header className="border-b border-line bg-panel">
      <div className="flex items-center gap-4 px-3 py-2">
        <span className={`shrink-0 rounded border px-2 py-1 text-[11px] font-medium ${env === 'BYBIT DEMO' ? 'border-info text-info' : 'border-warn text-warn'}`} title={env === 'SIMULATOR' ? 'Local exchange simulator with replayed prices. Nothing here is live market data.' : env === 'PAPER' ? 'Internal fills on real market data. No exchange orders.' : 'Bybit Demo Trading'}>{env}</span>
        <div className={`num flex min-w-0 flex-1 items-center gap-5 overflow-x-auto ${live ? '' : 'stale'}`}>
          <Stat k="System" v={!live ? (conn === 'connecting' ? 'Connecting' : 'Offline') : s.ready ? `Up ${dur(s.uptime_s)}` : 'Not ready'} ok={live && s.ready} title={s?.startup_error} />
          <Stat k="Trading" v={s ? (s.mode === 'RUNNING' && !s.entries_enabled ? 'Blocked' : words(s.mode).toLowerCase().replace(/^./, (c) => c.toUpperCase())) : '–'} ok={s ? (s.mode === 'RUNNING' ? s.entries_enabled : null) : null} title={s?.block_reason} />
          <Stat k="Demo account" v={env === 'PAPER' ? 'Not used' : env === 'SIMULATOR' && s?.demo.ok ? 'Simulated' : s?.demo.ok ? 'Verified' : 'Not verified'} ok={env === 'PAPER' || env === 'SIMULATOR' ? null : !!s?.demo.ok} title={s?.demo.checks.filter((c) => !c.ok).map((c) => `${c.name}: ${c.detail}`).join('\n')} />
          <Stat k="Market data" v={s?.ticker_age_s == null ? 'None' : fresh ? (env === 'SIMULATOR' ? 'Replayed' : 'Live') : `${Math.round(s.ticker_age_s)}s old`} ok={fresh} />
          <Stat k="Streams" v={s?.ws.connected ? 'Connected' : 'Down'} ok={!!s?.ws.connected} title={s?.ws.streams.map((x) => `${x.name}: ${x.topics} topics, ${x.reconnects} reconnects`).join('\n')} />
          <Stat k="AI" v={!s?.ai.enabled ? 'Off' : s.ai.failures ? `Failing (${words(s.ai.status)})` : 'Ready'} ok={!s?.ai.enabled ? null : !s.ai.failures} title={s?.ai.enabled ? `${s.ai.calls_last_hour} of ${s.ai.calls_per_hour} calls this hour` : 'No AI key configured. Rules only, with a stricter score.'} />
          <Stat k="Equity (USDT)" v={usd(a.equity)} />
          <div className="shrink-0"><div className="text-[10px] text-dim">Today</div><div className={tone(a.daily_pnl)}>{signed(a.daily_pnl)} <span className="text-[11px]">({spct(a.daily_pnl != null && a.day_start ? a.daily_pnl / a.day_start : null)})</span></div></div>
        </div>
        {operator && <button disabled={!!actions.busy} onClick={() => actions.run('emergency')} className="shrink-0 rounded bg-down px-3 py-2 font-medium text-bg">{actions.busy === 'emergency' ? 'Stopping…' : 'Emergency stop'}</button>}
      </div>
      <div className="flex items-center gap-2 overflow-x-auto border-t border-line/60 px-3 py-1.5 text-[12px]">
        {operator ? <>
          {s?.mode === 'STOPPED' && !s.kill.length && <B k="start" primary />}
          {(s?.mode === 'PAUSED' || !!s?.kill.length) && <B k="resume" primary />}
          {s?.mode === 'RUNNING' && <B k="pause" />}
          {s?.mode !== 'STOPPED' && <B k="stop" />}
          <B k="cancel" /><B k="close" />
        </> : <span className="text-soft">Read-only access</span>}
        {s && s.block_reason && s.mode === 'RUNNING' && <span className="whitespace-nowrap text-warn">New entries blocked: {words(s.block_reason)}</span>}
        <button onClick={onLogout} className="ml-auto shrink-0 px-2 py-1.5 whitespace-nowrap text-soft hover:text-ink">Sign out {user?.user}</button>
      </div>
    </header>
  )
}

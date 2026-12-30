import { AnimatePresence, motion, MotionConfig } from 'framer-motion'
import { Box } from 'lucide-react'
import { lazy, Suspense, useCallback, useEffect, useState } from 'react'
import { ChartPanel } from './components/Chart'
import { Dock, useActions, type Notice } from './components/Controls'
import { Feed, label } from './components/Feed'
import { Inspector } from './components/Inspector'
import { Intelligence } from './components/Intelligence'
import { Kpis } from './components/Kpis'
import { Login } from './components/Login'
import { MarketTable } from './components/MarketTable'
import { Nav } from './components/Nav'
import { Positions } from './components/Positions'
import { RiskMonitor } from './components/Risk'
import { Scanner } from './components/Scanner'
import { StatusBar } from './components/StatusBar'
import { Tips } from './components/ui'
import { get, post, type ApiError } from './lib/api'
import { base, dur, signed, tone, words } from './lib/format'
import { connect, onEvent, useStore } from './lib/store'
import type { Ev } from './lib/types'
import { AiView, JournalView, LabView, PerformanceView, PositionsView, RiskView } from './views/views'

const Scene = lazy(() => import('./three/Scene'))
type Toast = { id: number; node: React.ReactNode; bad?: boolean }
let ids = 0

export default function App() {
  const { user, authChecked, set } = useStore()
  const [offline, setOffline] = useState('')
  useEffect(() => {
    get<{ user: string; role: string }>('/auth/me').then((u) => set({ user: u })).catch((e: ApiError) => { if (e.status !== 401) setOffline(e.message) }).finally(() => set({ authChecked: true }))
  }, [])
  if (!authChecked) return <div className="grid h-full place-items-center text-soft">Connecting…</div>
  return <MotionConfig reducedMotion="user">{user ? <Dashboard operator={user.role === 'operator'} /> : <Login key={offline} offline={offline} />}<Tips /></MotionConfig>
}

/** One line about the link. It says what the numbers below are worth. */
function LinkBanner() {
  const { conn, status, link } = useStore(), [, tick] = useState(0)
  useEffect(() => { if (conn === 'live') return; const i = setInterval(() => tick((x) => x + 1), 1000); return () => clearInterval(i) }, [conn])
  if (conn === 'live') {
    if (!status || status.ready) return null
    return <p role="alert" className="border-b border-warn/50 px-3 py-1.5 text-center text-warn">{status.startup_error ? `The engine cannot start: ${status.startup_error}. It keeps retrying.` : 'The engine is starting and loading market history.'}</p>
  }
  if (!status) return <p role="status" className="px-3 py-1 text-center text-soft">Connecting to the backend…</p>
  const wait = link?.nextTry ? Math.max(0, Math.round((link.nextTry - Date.now()) / 1000)) : 0
  return <p role="alert" className="bg-warn px-3 py-1 text-center font-medium text-bg">{conn === 'stale' ? 'The backend has gone silent.' : 'Connection to the backend lost.'} Values below are not current. The engine keeps running on its own. {conn === 'offline' && (wait ? `Next attempt in ${wait} s.` : 'Reconnecting…')}</p>
}

function Dashboard({ operator }: { operator: boolean }) {
  const [toasts, setToasts] = useState<Toast[]>([])
  const { conn, view, selected, set } = useStore()
  const push = useCallback((node: React.ReactNode, bad = false, ms = 7000) => {
    const id = ++ids
    setToasts((t) => [...t.slice(-3), { id, node, bad }])
    setTimeout(() => setToasts((t) => t.filter((x) => x.id !== id)), ms)
  }, [])
  const actions = useActions(useCallback((n: Notice) => push(<><b className="font-medium">{n.text}</b>{n.detail?.map((d) => <div key={d} className="text-soft">{d}</div>)}</>, !n.ok, n.ok ? 5000 : 14000), [push]))
  useEffect(() => connect(() => set({ user: null })), [])
  useEffect(() => onEvent((e) => { const n = toast(e); if (n) push(n, e.level !== 'info', 9000) }), [push])
  const close = operator && conn === 'live' ? actions.closeOne : undefined
  return (
    <div className="flex h-full flex-col">
      <StatusBar actions={actions} operator={operator} onLogout={async () => { await post('/auth/logout').catch(() => {}); set({ user: null }) }} />
      <LinkBanner />
      <div className="flex min-h-0 flex-1 flex-col lg:flex-row">
        <Nav />
        <main className="flex min-h-0 min-w-0 flex-1 flex-col overflow-auto">
          {(view === 'command' || view === 'positions') && <Kpis />}
          <div className={`min-h-0 flex-1 ${conn === 'live' ? '' : 'stale'}`}>
            {view === 'command' ? <Command onClose={close} /> : view === 'markets' ? (
              <div className="flex h-full gap-2 p-2"><div className="surface min-w-0 flex-1 overflow-hidden"><MarketTable /></div>{selected && <aside aria-label="Selected market" className="surface max-lg:fixed max-lg:inset-0 max-lg:z-40 max-lg:rounded-none max-lg:bg-panel lg:w-[26rem] overflow-auto"><Inspector /></aside>}</div>
            ) : view === 'positions' ? <PositionsView onClose={close} /> : view === 'ai' ? <AiView /> : view === 'risk' ? <RiskView /> : view === 'performance' ? <PerformanceView /> : view === 'journal' ? <JournalView /> : <LabView operator={operator} />}
          </div>
        </main>
      </div>
      <Dock actions={actions} operator={operator} />
      {actions.dialog}
      <div aria-live="polite" className="pointer-events-none fixed right-3 bottom-20 z-50 flex w-80 max-w-[92vw] flex-col gap-2">
        <AnimatePresence>{toasts.map((t) => <motion.div key={t.id} layout initial={{ opacity: 0, x: 30 }} animate={{ opacity: 1, x: 0 }} exit={{ opacity: 0 }} className={`pointer-events-auto rounded-lg border bg-raised p-3 shadow-xl ${t.bad ? 'border-warn' : 'border-edge'}`}>{t.node}</motion.div>)}</AnimatePresence>
      </div>
    </div>
  )
}

function toast(e: Ev): React.ReactNode {
  const d = e.data
  if (e.kind === 'position_closed') return (
    <><div className="flex justify-between font-medium"><span>{base(d.symbol)} {d.side.toLowerCase()} closed</span><span className={`num ${tone(d.net_pnl)}`}>{signed(d.net_pnl)} USDT</span></div>
      <div className="num text-soft">{signed(d.r)}R, {words(d.reason)}, held {dur(d.duration_s)}</div></>)
  if (['order_filled', 'trading_halted', 'trading_unblocked', 'order_rejected', 'entry_failed'].includes(e.kind) || (e.kind === 'kill' && d.active) || (e.kind === 'risk' && d.severity === 'critical')) return <><b className="font-medium">{label(e)}</b><div className="text-soft">{e.message}</div></>
  return null
}

const Loading = () => <div className="grid h-full place-items-center text-soft">Loading the 3D view…</div>
const area = (a: string) => ({ gridArea: a })
function Command({ onClose }: { onClose?: (s: string) => void }) {
  const { quality, set } = useStore()
  return (
    <div className="command">
      <section aria-label="AI core" style={area('core')} className={`surface relative overflow-hidden ${quality === 'off' ? 'min-h-24' : 'min-h-[340px] sm:min-h-[420px] xl:min-h-0'}`}>
        {quality === 'off' ? <div className="grid h-full place-items-center p-6 text-center text-soft"><div>The 3D view is off. Every figure and control is available without it.<br /><button onClick={() => set({ quality: 'auto' })} className="chip mt-3 inline-flex items-center gap-1.5 !py-1.5 hover:text-ink"><Box size={14} />Turn on the 3D view</button></div></div>
          : <Suspense fallback={<Loading />}><Scene /></Suspense>}
      </section>
      <Scanner style={area('scan')} /><Intelligence style={area('ai')} /><ChartPanel style={area('chart')} /><Positions style={area('pos')} onClose={onClose} /><RiskMonitor style={area('risk')} /><Feed style={area('feed')} />
    </div>
  )
}

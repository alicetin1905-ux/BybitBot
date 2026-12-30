import { AnimatePresence, motion, MotionConfig } from 'framer-motion'
import { lazy, Suspense, useCallback, useEffect, useState } from 'react'
import { Group, Panel, Separator, useDefaultLayout, usePanelRef } from 'react-resizable-panels'
import { Activity } from './components/Activity'
import { Inspector } from './components/Inspector'
import { Login } from './components/Login'
import { MarketTable } from './components/MarketTable'
import { AiPanel, Opportunities, Regime, RiskPanel, ScanProgress } from './components/Panels'
import { TopBar, useActions, type Notice } from './components/TopBar'
import { get, post, type ApiError } from './lib/api'
import { base, dur, signed, tone, words } from './lib/format'
import { connect, onEvent, useStore } from './lib/store'
import type { Ev } from './lib/types'
import { AiView, LabView, PortfolioView, RiskView } from './views/views'

const Scene = lazy(() => import('./three/Scene'))
const TABS: [string, string][] = [['center', 'Command center'], ['markets', 'Markets'], ['portfolio', 'Portfolio'], ['ai', 'AI'], ['risk', 'Risk'], ['lab', 'Strategy lab']]
type Toast = { id: number; node: React.ReactNode; bad?: boolean }
let ids = 0

function useWide() {
  const q = '(min-width: 1100px)'
  const [w, set] = useState(() => matchMedia(q).matches)
  useEffect(() => { const m = matchMedia(q), f = () => set(m.matches); m.addEventListener('change', f); return () => m.removeEventListener('change', f) }, [])
  return w
}

export default function App() {
  const { user, authChecked, set } = useStore()
  const [offline, setOffline] = useState('')
  useEffect(() => {
    get<{ user: string; role: string }>('/auth/me').then((u) => set({ user: u })).catch((e: ApiError) => { if (e.status !== 401) setOffline(e.message) }).finally(() => set({ authChecked: true }))
  }, [])
  if (!authChecked) return <div className="grid h-full place-items-center text-soft">Connecting…</div>
  return <MotionConfig reducedMotion="user">{user ? <Dashboard operator={user.role === 'operator'} /> : <Login key={offline} offline={offline} />}</MotionConfig>
}

function Dashboard({ operator }: { operator: boolean }) {
  const wide = useWide()
  const [tab, setTab] = useState(() => (matchMedia('(min-width: 1100px)').matches ? 'center' : 'portfolio'))
  const [toasts, setToasts] = useState<Toast[]>([])
  const { conn, status, selected, set } = useStore()
  const push = useCallback((node: React.ReactNode, bad = false, ms = 7000) => {
    const id = ++ids
    setToasts((t) => [...t.slice(-3), { id, node, bad }])
    setTimeout(() => setToasts((t) => t.filter((x) => x.id !== id)), ms)
  }, [])
  const actions = useActions(useCallback((n: Notice) => push(<><b className="font-medium">{n.text}</b>{n.detail?.map((d) => <div key={d} className="text-soft">{d}</div>)}</>, !n.ok, n.ok ? 5000 : 12000), [push]))
  useEffect(() => connect(() => set({ user: null })), [])
  useEffect(() => onEvent((e) => { const n = eventToast(e); if (n) push(n, e.level === 'warning' || e.level === 'error', 9000) }), [push])
  const close = operator ? actions.closeOne : undefined
  const down = conn !== 'open'
  return (
    <div className="flex h-full flex-col">
      <TopBar actions={actions} operator={operator} onLogout={async () => { await post('/auth/logout').catch(() => {}); set({ user: null }) }} />
      {down && status && <p role="alert" className="bg-warn px-3 py-1 text-center font-medium text-bg">Connection to the backend lost. Values below are not current. Reconnecting…</p>}
      {!down && status && !status.ready && <p role="alert" className="border-b border-warn/50 px-3 py-1.5 text-center text-warn">{status.startup_error ? `The engine cannot start: ${status.startup_error}. It keeps retrying.` : 'The engine is starting and loading market history.'}</p>}
      <nav className="flex shrink-0 gap-1 overflow-x-auto border-b border-line px-2" aria-label="Views">
        {TABS.map(([k, t]) => <button key={k} aria-current={tab === k ? 'page' : undefined} onClick={() => setTab(k)} className={`border-b-2 px-3 py-2 whitespace-nowrap ${tab === k ? 'border-info text-ink' : 'border-transparent text-soft hover:text-ink'}`}>{t}</button>)}
      </nav>
      <main className={`min-h-0 flex-1 ${down && status ? 'stale' : ''}`}>
        {tab === 'center' && (wide ? <Center onClose={close} /> : <Narrow onClose={close} />)}
        {tab === 'markets' && <div className="flex h-full"><div className="min-w-0 flex-1"><MarketTable /></div>{selected && <aside className={wide ? 'w-96 overflow-auto border-l border-line bg-panel' : 'fixed inset-0 z-40 overflow-auto bg-panel'}><Inspector /></aside>}</div>}
        {tab !== 'center' && tab !== 'markets' && <div className="h-full overflow-auto">{tab === 'portfolio' ? <PortfolioView onClose={close} /> : tab === 'ai' ? <AiView /> : tab === 'risk' ? <RiskView /> : <LabView operator={operator} />}</div>}
      </main>
      {actions.dialog}
      <div aria-live="polite" className="pointer-events-none fixed right-3 bottom-3 z-50 flex w-80 max-w-[92vw] flex-col gap-2">
        <AnimatePresence>{toasts.map((t) => <motion.div key={t.id} layout initial={{ opacity: 0, x: 30 }} animate={{ opacity: 1, x: 0 }} exit={{ opacity: 0 }} className={`pointer-events-auto rounded-md border bg-raised p-3 ${t.bad ? 'border-warn' : 'border-line'}`}>{t.node}</motion.div>)}</AnimatePresence>
      </div>
    </div>
  )
}

function eventToast(e: Ev): React.ReactNode {
  const d = e.data
  if (e.kind === 'position_closed') return (
    <><div className="flex justify-between font-medium"><span>{base(d.symbol)} {d.side} closed</span><span className={`num ${tone(d.net_pnl)}`}>{signed(d.net_pnl)} USDT</span></div>
      <div className="num text-soft">{d.net_pnl > 0 ? 'Profit' : 'Loss'} of {signed(d.r)}R, {words(d.reason)}, {d.strategy}, held {dur(d.duration_s)}</div></>)
  if (e.kind === 'order_filled') return <><b className="font-medium">Fill confirmed</b><div className="text-soft">{e.message}</div></>
  if (e.kind === 'kill' || e.kind === 'order_rejected' || e.kind === 'entry_failed' || (e.kind === 'risk' && d.severity === 'critical')) return <><b className="font-medium">{words(e.kind)}</b><div className="text-soft">{e.message}</div></>
  return null
}

const Loading = () => <div className="grid h-full place-items-center text-soft">Loading the 3D view…</div>
const Side = ({ items }: { items: [string, React.ReactNode][] }) => (
  <div className="h-full overflow-auto bg-panel">{items.map(([t, n]) => (
    <details key={t} open className="border-b border-line"><summary className="cursor-pointer px-3 py-2 font-medium select-none">{t}</summary><div className="px-3 pb-3">{n}</div></details>))}</div>
)
const store = localStorage

function Center({ onClose }: { onClose?: (s: string) => void }) {
  const selected = useStore((s) => s.selected)
  const [L, R, B] = [usePanelRef(), usePanelRef(), usePanelRef()]
  const h = useDefaultLayout({ id: 'cc-h', storage: store }), v = useDefaultLayout({ id: 'cc-v', storage: store })
  const toggle = (p: typeof L) => () => { const x = p.current; if (x) { if (x.isCollapsed()) x.expand(); else x.collapse() } }
  const bar = 'bg-line transition-colors hover:bg-info data-[separator=active]:bg-info'
  const btn = 'glass absolute z-20 grid place-items-center rounded text-soft hover:text-ink'
  return (
    <Group orientation="horizontal" id="cc-h" defaultLayout={h.defaultLayout} onLayoutChanged={h.onLayoutChanged}>
      <Panel id="left" panelRef={L} collapsible defaultSize="17%" minSize="13%" maxSize="30%"><Side items={[['Scanner', <ScanProgress key="s" />], ['Top opportunities', <Opportunities key="o" />], ['Market regime', <Regime key="r" />]]} /></Panel>
      <Separator className={`w-px ${bar}`} />
      <Panel id="mid" minSize="35%">
        <Group orientation="vertical" id="cc-v" defaultLayout={v.defaultLayout} onLayoutChanged={v.onLayoutChanged}>
          <Panel id="scene" minSize="30%" className="relative">
            <Suspense fallback={<Loading />}><Scene /></Suspense>
            <button aria-label="Toggle left panel" onClick={toggle(L)} className={`${btn} top-1/2 left-0 h-10 w-4`}>‹</button>
            <button aria-label="Toggle right panel" onClick={toggle(R)} className={`${btn} top-1/2 right-0 h-10 w-4`}>›</button>
            <button aria-label="Toggle bottom panel" onClick={toggle(B)} className={`${btn} bottom-0 left-1/2 h-4 w-10`}>⌄</button>
          </Panel>
          <Separator className={`h-px ${bar}`} />
          <Panel id="bottom" panelRef={B} collapsible defaultSize="28%" minSize="15%"><Activity onClose={onClose} /></Panel>
        </Group>
      </Panel>
      <Separator className={`w-px ${bar}`} />
      <Panel id="right" panelRef={R} collapsible defaultSize="24%" minSize="18%" maxSize="42%">
        <div className="h-full overflow-auto bg-panel">{selected && <div className="border-b border-line"><Inspector /></div>}
          <Side items={[['AI analysis', <AiPanel key="a" />], ['Risk monitor', <RiskPanel key="r" />]]} /></div>
      </Panel>
    </Group>
  )
}

/** Phones and small windows: 3D only on request, everything else as a simple column. */
function Narrow({ onClose }: { onClose?: (s: string) => void }) {
  const [three, setThree] = useState(false)
  const selected = useStore((s) => s.selected)
  return (
    <div className="h-full overflow-auto">
      {three ? <div className="h-[60vh]"><Suspense fallback={<Loading />}><Scene /></Suspense></div> : <button onClick={() => setThree(true)} className="m-3 w-[calc(100%-1.5rem)] rounded border border-line bg-panel py-3">Load the 3D view</button>}
      {selected && <div className="border-y border-line bg-panel"><Inspector /></div>}
      <Side items={[['Scanner', <ScanProgress key="s" />], ['Top opportunities', <Opportunities key="o" />], ['AI analysis', <AiPanel key="a" />], ['Risk monitor', <RiskPanel key="r" />], ['Market regime', <Regime key="g" />]]} />
      <div className="h-96"><Activity onClose={onClose} /></div>
    </div>
  )
}

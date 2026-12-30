import { CircleCheck, CircleHelp, CircleMinus, CircleX, LogOut, OctagonAlert, TriangleAlert } from 'lucide-react'
import { useEffect, useState } from 'react'
import { health, trading, uptime, type Level } from '../lib/health'
import { useStore } from '../lib/store'
import type { useActions } from './Controls'

const MARK: Record<Level, [typeof CircleCheck, string]> = {
  ok: [CircleCheck, 'text-up'], warn: [TriangleAlert, 'text-warn'], bad: [CircleX, 'text-down'], off: [CircleMinus, 'text-dim'], unknown: [CircleHelp, 'text-dim'],
}
export function Light({ level, name, text, detail }: { level: Level; name: string; text: string; detail?: string }) {
  const [Icon, c] = MARK[level]
  return (
    <div tabIndex={0} data-tip={detail || undefined} data-level={level} className="flex shrink-0 items-center gap-2 rounded px-1">
      <Icon size={15} aria-hidden className={c} />
      <div className="leading-tight"><div className="text-[10px] text-dim">{name}</div><div className="text-[12px] whitespace-nowrap">{text}</div></div>
    </div>
  )
}

function Clock() {
  const [t, set] = useState(() => new Date())
  useEffect(() => { const i = setInterval(() => set(new Date()), 1000); return () => clearInterval(i) }, [])
  return <time className="num" dateTime={t.toISOString()}>{t.toISOString().slice(11, 19)} UTC</time>
}

export function StatusBar({ operator, actions, onLogout }: { operator: boolean; actions: ReturnType<typeof useActions>; onLogout: () => void }) {
  const { status: s, conn, user } = useStore()
  const tr = trading(s, conn), halted = conn === 'live' && !!s?.kill.includes('emergency')
  return (
    <header className="flex flex-wrap items-center gap-x-3 gap-y-1.5 xl:flex-nowrap border-b border-line bg-panel/90 px-3 py-2">
      <div className="flex shrink-0 items-center gap-2.5">
        <svg width="30" height="30" viewBox="0 0 32 32" aria-hidden><path d="M16 2 28 9v14L16 30 4 23V9z" fill="#0c1420" stroke="#d9ae55" strokeWidth="1.4" /><path d="M7 17h4l2.5-7 4 13 2.7-8H25" fill="none" stroke="#22cfe6" strokeWidth="2" strokeLinejoin="round" strokeLinecap="round" /></svg>
        <div className="leading-tight"><h1 className="text-[16px] whitespace-nowrap">BTC <span className="text-gold">IMPULSE</span></h1><div className="hidden text-[10px] whitespace-nowrap text-dim sm:block">AI Trading Command Center</div></div>
      </div>
      <div className="order-last flex w-full min-w-0 items-center gap-3 overflow-x-auto xl:order-none xl:w-auto xl:flex-1 xl:justify-center 2xl:gap-4" aria-label="System status">
        {health(s, conn).map((h) => <Light key={h.key} level={h.level} name={h.name} text={h.text} detail={h.detail} />)}
        <Light level={tr.level} name="Trading" text={tr.text} detail={tr.detail} />
        <Light level={conn !== 'live' || !s ? 'unknown' : halted ? 'bad' : 'ok'} name="Emergency" text={conn !== 'live' || !s ? 'Not current' : halted ? 'Stopped' : 'Clear'} detail={halted ? 'The emergency stop is active. Trading stays blocked until an operator clears it with Resume.' : 'No emergency stop is active.'} />
      </div>
      <div className="ml-auto hidden shrink-0 text-right text-[11px] leading-tight text-soft lg:block"><Clock /><div className="text-dim">Up {conn === 'live' ? uptime(s) : '–'}</div></div>
      {operator && <button disabled={!!actions.busy} onClick={() => actions.run('emergency')} className="head flex shrink-0 items-center gap-1.5 rounded-md bg-crit max-lg:ml-auto px-3 py-2 text-[13px] text-white shadow-[0_0_18px_rgb(255_53_69/0.25)] hover:brightness-110 disabled:opacity-60"><OctagonAlert size={16} aria-hidden /><span className="hidden sm:inline">Emergency stop</span><span className="sm:hidden">Stop</span></button>}
      <button onClick={onLogout} aria-label={`Sign out ${user?.user}`} data-tip={`Sign out ${user?.user}`} className="shrink-0 p-1.5 text-soft hover:text-ink"><LogOut size={16} /></button>
    </header>
  )
}

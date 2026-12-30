import { CircleCheck, CircleHelp, CircleMinus, CircleX, LogOut, TriangleAlert } from 'lucide-react'
import { useEffect, useState } from 'react'
import { Logo } from '../art/Art'
import { WorldMap } from '../art/WorldMap'
import { health, trading, uptime, type Health, type Level } from '../lib/health'
import { useStore } from '../lib/store'

const MARK: Record<Level, [typeof CircleCheck, string]> = {
  ok: [CircleCheck, 'text-up'], warn: [TriangleAlert, 'text-warn'], bad: [CircleX, 'text-down'], off: [CircleMinus, 'text-soft'], unknown: [CircleHelp, 'text-dim'],
}
export function Light({ level, name, text, detail }: { level: Level; name: string; text: string; detail?: string }) {
  const [Icon, c] = MARK[level]
  return (
    <div tabIndex={0} data-tip={detail || undefined} data-level={level} className="flex shrink-0 items-center gap-2 px-1">
      <Icon size={21} aria-hidden className={c} />
      <div className="text-[14px] leading-[17px] whitespace-nowrap"><div>{name}</div><div className={c}>{text}</div></div>
    </div>
  )
}

function Clock() {
  const [t, set] = useState(() => new Date()), s = useStore((x) => x.status), live = useStore((x) => x.conn === 'live')
  useEffect(() => { const i = setInterval(() => set(new Date()), 1000); return () => clearInterval(i) }, [])
  const off = -t.getTimezoneOffset(), zone = `UTC${off ? `${off > 0 ? '+' : '−'}${Math.floor(Math.abs(off) / 60)}${off % 60 ? `:${String(Math.abs(off) % 60).padStart(2, '0')}` : ''}` : ''}`
  return (
    <div tabIndex={0} data-tip={`Local time. ${t.toISOString().slice(11, 16)} UTC. Daily limits reset at 00:00 UTC.\nEngine running for ${live ? uptime(s) : '–'}.`} className="leading-tight">
      <div className="text-[13px] text-soft">{t.toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric', year: 'numeric' })}</div>
      <time className="num text-[25px] font-medium" dateTime={t.toISOString()}>{t.toLocaleTimeString('en-GB')}<span className="ml-2 text-[13px] text-gold">{zone}</span></time>
    </div>
  )
}

/** The remaining two lights: may it trade, and is the emergency stop on. */
export function engineLights(s: ReturnType<typeof useStore.getState>['status'], conn: ReturnType<typeof useStore.getState>['conn']): Health[] {
  const t = trading(s, conn), known = conn === 'live' && !!s, halted = known && s!.kill.includes('emergency')
  return [{ key: 'trading', name: 'Trading', ...t }, { key: 'emergency', name: 'Emergency', level: !known ? 'unknown' : halted ? 'bad' : 'ok', text: !known ? 'Not current' : halted ? 'Stopped' : 'Clear', detail: halted ? 'The emergency stop is active. Trading stays blocked until an operator clears it with Resume.' : 'No emergency stop is active.' }]
}

export function StatusBar({ onLogout }: { onLogout: () => void }) {
  const { status: s, conn, user } = useStore()
  return (
    <header className="flex shrink-0 flex-wrap items-center gap-x-4 gap-y-2 px-3 pt-2 xl:flex-nowrap">
      <div className="flex shrink-0 items-center gap-3">
        <span className="max-sm:hidden"><Logo /></span><span className="sm:hidden"><Logo size={36} /></span>
        <div><h1 className="text-[21px] leading-6 whitespace-nowrap text-gold sm:text-[27px] sm:leading-7">BTC IMPULSE</h1><div className="text-[13px] whitespace-nowrap text-soft uppercase max-sm:hidden">AI Trading Command Center</div></div>
      </div>
      <div className="order-last flex w-full min-w-0 items-center gap-4 overflow-x-auto surface px-5 py-2.5 xl:order-none xl:mx-auto xl:w-auto xl:gap-6 xl:px-8 2xl:gap-8" aria-label="System status">
        {health(s, conn).map((h) => <Light key={h.key} level={h.level} name={h.name} text={h.text} detail={h.detail} />)}
      </div>
      <div className="ml-auto flex shrink-0 items-center gap-4 xl:ml-0"><div className="max-md:hidden"><Clock /></div><WorldMap className="h-[68px] max-2xl:hidden" />
        <button onClick={onLogout} aria-label={`Sign out ${user?.user}`} data-tip={`Sign out ${user?.user}`} className="p-1.5 text-soft hover:text-gold"><LogOut size={18} /></button></div>
    </header>
  )
}

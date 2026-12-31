import { CircleCheck, CircleHelp, CircleMinus, CircleX, LogOut, TriangleAlert } from 'lucide-react'
import { useEffect, useState } from 'react'
import { Logo } from '../art/Art'
import { health, trading, uptime, type Health, type Level } from '../lib/health'
import { base, big, num, price, spct, tone } from '../lib/format'
import { useMarket, useStore } from '../lib/store'
import { accountName, Nav } from './Nav'
import { tr } from '../lib/i18n'

const MARK: Record<Level, [typeof CircleCheck, string]> = {
  ok: [CircleCheck, 'text-up'], warn: [TriangleAlert, 'text-warn'], bad: [CircleX, 'text-down'], off: [CircleMinus, 'text-soft'], unknown: [CircleHelp, 'text-dim'],
}
export function Light({ level, name, text, detail }: { level: Level; name: string; text: string; detail?: string }) {
  const [Icon, c] = MARK[level]
  return <div tabIndex={0} data-tip={detail || undefined} data-level={level} className="flex shrink-0 items-center gap-1.5 text-[12.5px] whitespace-nowrap"><Icon size={14} aria-hidden className={c} /><span className="text-soft">{name}</span><span className={c}>{text}</span></div>
}

function Clock() {
  const [t, set] = useState(() => new Date()), s = useStore((x) => x.status), live = useStore((x) => x.conn === 'live')
  useEffect(() => { const i = setInterval(() => set(new Date()), 1000); return () => clearInterval(i) }, [])
  return <time tabIndex={0} dateTime={t.toISOString()} data-tip={tr('Local time. {0} UTC. Daily limits reset at 00:00 UTC.\nEngine running for {1}.', t.toISOString().slice(11, 16), live ? uptime(s) : '–')} className="num text-[13px] text-soft">{t.toLocaleTimeString('en-GB')}</time>
}

/** Figures of the market in focus, as the exchange reports them. */
function Contract() {
  const key = useMarket(), m = useStore((s) => s.markets.get(key)), sim = useStore((s) => s.status?.simulator); useStore((s) => s.version)
  const cell = (k: string, v: React.ReactNode, tip: string) => <div key={k} tabIndex={0} data-tip={tip} className="shrink-0 leading-4"><div className="text-[11.5px] text-dim">{k}</div><div className="num text-[12.5px]">{v}</div></div>
  if (!m) return <div className="text-dim">{tr('Waiting for market data')}</div>
  return (
    <div aria-label={tr('Market in focus')} className="flex min-w-0 items-center gap-5 overflow-x-auto [scrollbar-width:none]">
      <div className="shrink-0 leading-[18px]"><div className="text-[15px] font-semibold">{base(m.symbol)}{tr('USDT')}</div><div className="text-[11.5px] text-dim">{sim ? tr('Simulated perpetual') : tr('Perpetual on Bybit')}</div></div>
      <div className={`num shrink-0 text-[22px] font-semibold ${tone(m.change)}`}>{price(m.price)}</div>
      {cell(tr('24h change'), <span className={tone(m.change)}>{spct(m.change)}</span>, tr('Price change over the last 24 hours.'))}
      {cell(tr('24h turnover'), `${big(m.turnover)} USDT`, tr('Traded value over the last 24 hours.'))}
      {cell(tr('Funding rate'), m.funding == null ? '–' : `${num(m.funding * 100, 4)}%`, tr('Paid between longs and shorts at each funding time. Positive: longs pay shorts.'))}
      {cell(tr('Open interest'), m.oi == null ? '–' : `${big(m.oi)} USDT`, tr('Value of all open contracts. A dash means that the exchange sent none.'))}
      {cell(tr('Spread'), m.spread == null ? '–' : tr('{0} bps', num(m.spread)), tr('Difference between best bid and best ask. 100 bps is 1%.'))}
    </div>
  )
}

/** The remaining two lights: may it trade, and is the emergency stop on. */
export function engineLights(s: ReturnType<typeof useStore.getState>['status'], conn: ReturnType<typeof useStore.getState>['conn']): Health[] {
  const t = trading(s, conn), known = conn === 'live' && !!s, halted = known && s!.kill.includes('emergency')
  return [{ key: 'trading', name: tr('Trading'), ...t }, { key: 'emergency', name: tr('Emergency'), level: !known ? 'unknown' : halted ? 'bad' : 'ok', text: !known ? tr('Not current') : halted ? tr('Stopped') : tr('Clear'), detail: halted ? tr('The emergency stop is active. Trading stays blocked until an operator clears it with Resume.') : tr('No emergency stop is active.') }]
}

const DOT = { ok: 'bg-up', warn: 'bg-warn', bad: 'bg-down', off: 'bg-dim', unknown: 'bg-dim' }
export function StatusBar({ onLogout }: { onLogout: () => void }) {
  const { status: s, conn, user } = useStore(), t = trading(s, conn)
  return (
    <header className="shrink-0 border-b border-line bg-panel">
      <div className="flex flex-wrap items-center gap-x-5 border-b border-line px-3 lg:flex-nowrap">
        <div className="flex shrink-0 items-center gap-2.5 py-1.5"><Logo size={30} /><h1 className="text-[16px] tracking-tight whitespace-nowrap">{tr('BTC IMPULSE')}</h1></div>
        <Nav />
        <div className="ml-auto flex shrink-0 items-center gap-3">
          <div data-tip={t.detail || undefined} tabIndex={0} className="flex items-center gap-2 rounded-full border border-edge px-2.5 py-1 text-[12.5px] whitespace-nowrap"><span className={`size-2 rounded-full ${DOT[t.level]}`} />{accountName(s)}, {t.text.toLowerCase()}</div>
          <button onClick={onLogout} aria-label={tr('Sign out {0}', user?.user)} data-tip={tr('Sign out {0}', user?.user)} className="p-1.5 text-soft hover:text-gold"><LogOut size={17} /></button></div>
      </div>
      <div className="flex items-center gap-x-6 gap-y-1.5 px-3 py-1.5 max-xl:flex-wrap">
        <Contract />
        <div className="ml-auto flex min-w-0 items-center gap-4 max-xl:ml-0 max-xl:w-full"><div aria-label={tr('System status')} className="flex min-w-0 items-center gap-4 overflow-x-auto [scrollbar-width:none] xl:max-[1750px]:max-w-[560px] xl:max-[1750px]:flex-wrap xl:max-[1750px]:justify-end xl:max-[1750px]:gap-y-0.5">
          {health(s, conn).map((h) => <Light key={h.key} level={h.level} name={h.name} text={h.text} detail={h.detail} />)}
        </div><div className="max-md:hidden"><Clock /></div></div>
      </div>
    </header>
  )
}

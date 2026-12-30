import { useEffect, useState } from 'react'
import { base, clock, dur, num, price, signed, tone, usd, when, words } from '../lib/format'
import { onEvent, useStore } from '../lib/store'
import type { Trade } from '../lib/types'
import { Empty, KV, SideTag, State, Table, usePoll } from './ui'

export function Positions({ onClose }: { onClose?: (s: string) => void }) {
  const { positions: ps, select } = useStore()
  return (
    <Table head={['Market', 'Side', 'Size (USDT)', 'Entry', 'Mark', 'Stop', 'Next target', 'PnL', 'R', 'Risk', 'Margin', 'Strategy', 'Status', '']} empty={!ps.length && 'No open positions'}>
      {ps.map((p) => (
        <tr key={p.symbol} onClick={() => select(p.symbol)} className="cursor-pointer hover:bg-raised">
          <td className="font-medium">{base(p.symbol)}</td><td><SideTag side={p.side} /> {p.leverage}x</td><td>{usd(p.notional, 0)}</td><td>{price(p.entry)}</td><td>{price(p.mark)}</td>
          <td>{p.stop ? price(p.stop) : <span className="text-warn">none</span>}</td><td>{price(p.targets?.[p.tp_done])}</td><td className={tone(p.upl)}>{signed(p.upl)}</td><td className={tone(p.r)}>{signed(p.r)}</td><td>{usd(p.risk)}</td><td>{usd(p.margin, 0)}</td>
          <td>{p.strategy ?? '–'}</td><td className={p.managed ? '' : 'text-warn'}>{!p.managed ? 'not opened by the engine' : p.closing ? 'closing' : p.state === 'OPEN' ? `${p.tp_done}/3 targets` : 'entry pending'}</td>
          <td className="sticky right-0 bg-panel">{onClose && p.managed && p.state === 'OPEN' && <button onClick={(e) => { e.stopPropagation(); onClose(p.symbol) }} className="rounded border border-line px-2 py-0.5 hover:bg-bg">Close</button>}</td>
        </tr>
      ))}
    </Table>
  )
}

const secs = (t: Trade) => (Date.parse(t.closed_at) - Date.parse(t.opened_at)) / 1000
export function Trades() {
  const s = usePoll<Trade[]>('/trades?limit=200', 15000)
  const [open, setOpen] = useState<number | null>(null)
  useEffect(() => onEvent((e) => { if (e.kind === 'position_closed') setTimeout(s.reload, 500) }), [s.reload])
  return (
    <State s={s} empty={s.data?.length ? undefined : 'No closed trades yet'}>
      <Table head={['Closed', 'Market', 'Side', 'Entry', 'Exit', 'Net PnL', 'R', 'Fees', 'Exit reason', 'Strategy', 'Held', 'Account', '']}>
        {s.data?.map((t) => (
          <tr key={t.id}><td>{when(t.closed_at)}</td><td className="font-medium">{base(t.symbol)}</td><td><SideTag side={t.side} /></td><td>{price(t.entry)}</td><td>{price(t.exit)}</td><td className={tone(t.net_pnl)}>{signed(t.net_pnl)}</td><td className={tone(t.r_multiple)}>{signed(t.r_multiple)}</td><td>{usd(t.fees)}</td><td>{words(t.exit_reason)}</td><td>{t.strategy}</td><td>{dur(secs(t))}</td><td>{t.mode}</td>
            <td><button onClick={() => setOpen(t.id)} className="rounded border border-line px-2 py-0.5 hover:bg-raised">Review</button></td></tr>
        ))}
      </Table>
      {open != null && <TradeDetail id={open} onClose={() => setOpen(null)} />}
    </State>
  )
}
function TradeDetail({ id, onClose }: { id: number; onClose: () => void }) {
  const s = usePoll<Trade & { reviews: { source: string; data: Record<string, any> }[]; fills: any[]; position: any }>(`/trades/${id}`)
  const t = s.data
  return (
    <div className="fixed inset-0 z-50 grid place-items-center bg-black/60 p-4" onClick={onClose} onKeyDown={(e) => { if (e.key === 'Escape') onClose() }}>
      <div role="dialog" aria-modal aria-label="Trade review" onClick={(e) => e.stopPropagation()} className="max-h-[85vh] w-[min(44rem,95vw)] overflow-auto rounded-lg border border-line bg-panel p-4">
        <div className="mb-3 flex justify-between"><h2 className="text-base font-medium">{t ? `${base(t.symbol)} ${t.side}, ${t.strategy}` : 'Trade'}</h2><button autoFocus onClick={onClose} aria-label="Close" className="px-2 text-soft">✕</button></div>
        <State s={s}>{t && <div className="grid gap-4 sm:grid-cols-2">
          <KV rows={[['Entry', price(t.entry)], ['Exit', price(t.exit)], ['Net PnL', <span key="n" className={tone(t.net_pnl)}>{signed(t.net_pnl)} USDT</span>], ['Result', `${signed(t.r_multiple)}R`], ['Fees', usd(t.fees)], ['Funding', usd(t.funding)], ['Entry slippage', `${num(t.slippage_bps, 1)} bps`], ['Leverage', `${t.leverage}x`], ['Regime', t.regime], ['Exit reason', words(t.exit_reason)], ['Held', dur(secs(t))]]} />
          <div className="space-y-3">{t.reviews.map((r, i) => <div key={i}><h3 className="mb-1 font-medium">{r.source === 'ai' ? 'AI review' : 'Rule-based review'}</h3><dl className="space-y-1 text-soft">{Object.entries(r.data).map(([k, v]) => <div key={k}><dt className="inline text-dim">{words(k)}: </dt><dd className="inline">{Array.isArray(v) ? v.join(' ') || 'none' : v == null ? 'none' : typeof v === 'number' ? num(v) : String(v)}</dd></div>)}</dl></div>)}</div>
          <div className="sm:col-span-2"><h3 className="mb-1 font-medium">Executions</h3><Table head={['Time', 'Side', 'Qty', 'Price', 'Fee', 'Type']}>{t.fills.map((f) => <tr key={f.id}><td>{when(f.ts)}</td><td>{f.side}</td><td>{f.qty}</td><td>{price(f.price)}</td><td>{num(f.fee, 4)}</td><td>{f.kind}</td></tr>)}</Table></div>
        </div>}</State>
      </div>
    </div>
  )
}

export function Orders() {
  const s = usePoll<any[]>('/orders?limit=200', 5000)
  return <State s={s} empty={s.data?.length ? undefined : 'No orders yet'}><Table head={['Time', 'Market', 'Purpose', 'Side', 'Type', 'Qty', 'Price', 'Filled', 'Average', 'Status']}>
    {s.data?.map((o) => <tr key={o.id}><td>{when(o.ts)}</td><td className="font-medium">{base(o.symbol)}</td><td>{o.purpose}</td><td>{o.side}</td><td>{o.type}</td><td>{o.qty}</td><td>{price(o.price)}</td><td>{o.filled_qty}</td><td>{o.avg_price ? price(o.avg_price) : '–'}</td><td title={o.error} className={o.status === 'REJECTED' ? 'text-warn' : ''}>{words(o.status)}</td></tr>)}
  </Table></State>
}

const SCAN = new Set(['scan', 'universe', 'opportunity'])
export function Log({ kind }: { kind: 'exec' | 'scan' }) {
  const events = useStore((s) => s.events)
  const list = events.filter((e) => SCAN.has(e.kind) === (kind === 'scan')).slice(-150).reverse()
  if (!list.length) return <Empty>No events yet</Empty>
  return <ul className="num space-y-0.5 p-2 text-[12px]">{list.map((e, i) => <li key={`${e.ts}${i}`} className="grid grid-cols-[4.5rem_8rem_1fr] gap-2"><span className="text-dim">{clock(e.ts * 1000)}</span><span className="text-soft">{words(e.kind)}</span><span className={e.level === 'info' ? '' : 'text-warn'}>{e.message}</span></li>)}</ul>
}

export function Activity({ onClose }: { onClose?: (s: string) => void }) {
  const [tab, setTab] = useState('positions')
  const n = useStore((s) => s.positions.length)
  const tabs: [string, string][] = [['positions', `Positions (${n})`], ['trades', 'Trade history'], ['orders', 'Orders'], ['exec', 'Execution log'], ['scan', 'Scanner events']]
  return (
    <div className="flex h-full flex-col bg-panel">
      <div role="tablist" className="flex shrink-0 gap-1 overflow-x-auto border-b border-line px-2 pt-1">
        {tabs.map(([k, t]) => <button key={k} role="tab" aria-selected={tab === k} onClick={() => setTab(k)} className={`border-b-2 px-2 py-1.5 whitespace-nowrap ${tab === k ? 'border-info text-ink' : 'border-transparent text-soft hover:text-ink'}`}>{t}</button>)}
      </div>
      <div className="min-h-0 flex-1 overflow-auto">{tab === 'positions' ? <Positions onClose={onClose} /> : tab === 'trades' ? <Trades /> : tab === 'orders' ? <Orders /> : <Log kind={tab as 'exec' | 'scan'} />}</div>
    </div>
  )
}

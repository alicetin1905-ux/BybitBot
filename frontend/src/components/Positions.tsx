import { Layers } from 'lucide-react'
import { useEffect, useState } from 'react'
import { base, dur, num, orderStatus, pct, price, signed, tone, usd, when } from '../lib/format'
import { Coin } from '../art/Art'
import { useStore } from '../lib/store'
import type { Position, Verdict } from '../lib/types'
import { PriceChart } from './Chart'
import { VerdictView } from './Intelligence'
import { KV, Modal, Section, SideTag, State, Table, usePoll } from './ui'
import { say, tr } from '../lib/i18n'

const age = (p: Position, now: number) => (p.opened_at ? dur((now - Date.parse(p.opened_at)) / 1000) : '–')
const status = (p: Position) => (!p.managed ? tr('not opened by the engine') : p.closing ? tr('closing') : p.state !== 'OPEN' ? tr('entry pending') : p.tp_done ? tr('{0} of 3 targets', p.tp_done) : tr('open'))

/** Result relative to the margin of the position. */
const gain = (p: Position) => (p.margin ? `${signed((p.upl / p.margin) * 100, 1)}%` : '–')
const stop = (p: Position) => (p.stop ? price(p.stop) : <span className="text-warn">{tr('none')}</span>)
const Two = ({ a, b }: { a: React.ReactNode; b: React.ReactNode }) => <td className="leading-4"><div>{a}</div><div className="text-[12px] text-soft">{b}</div></td>

export function PositionTable({ onClose, full }: { onClose?: (s: string) => void; full?: boolean }) {
  const { positions: ps, account, select, selected } = useStore()
  const [open, setOpen] = useState<string | null>(null), [now, setNow] = useState(Date.now())
  useEffect(() => { const i = setInterval(() => setNow(Date.now()), 10000); return () => clearInterval(i) }, [])
  const shown = ps.find((p) => p.symbol === open)
  const head = full ? [tr('Market'), 'PnL', 'PnL %', tr('Entry'), tr('Mark'), tr('Size'), tr('Lev.'), tr('Margin'), 'SL', tr('Next TP'), tr('At risk'), tr('Share of equity'), tr('Age'), tr('Strategy'), tr('Status'), ''] : [tr('Market'), tr('Entry'), tr('Current'), 'PnL', tr('Size'), 'SL / TP', tr('Status'), '']
  return (
    <div className={full ? '' : 'tight'}>
      <Table head={head} empty={!ps.length && tr('No open positions')}>
        {ps.map((p) => (
          <tr key={p.symbol} tabIndex={0} onClick={() => select(p.symbol)} onKeyDown={(e) => { if (e.key === 'Enter' && e.target === e.currentTarget) select(p.symbol) }} className={`cursor-pointer hover:bg-raised ${selected === p.symbol ? 'bg-raised' : ''}`}>
            {full ? <>
              <td className="font-sans font-medium">{base(p.symbol)} <SideTag side={p.side} /></td><td className={tone(p.upl)}>{signed(p.upl)}</td><td className={tone(p.upl)}>{gain(p)}</td>
              <td>{price(p.entry)}</td><td>{price(p.mark)}</td><td>{usd(p.notional, 0)}</td><td>{num(p.leverage, 1)}x</td><td>{usd(p.margin, 0)}</td>
              <td>{stop(p)}</td><td>{price(p.targets?.[p.tp_done])}</td><td>{usd(p.risk)}</td><td>{pct(p.notional / (account.equity || 1), 0)}</td><td>{age(p, now)}</td><td className="font-sans">{say(p.strategy) || '–'}</td>
              <td className={`font-sans ${p.managed ? 'text-soft' : 'text-warn'}`}>{status(p)}</td>
            </> : <>
              <td><span className="flex items-center gap-2 font-medium"><Coin name={base(p.symbol)} /><span className="leading-4">{base(p.symbol)}<br /><SideTag side={p.side} /></span></span></td>
              <td>{price(p.entry)}</td><td>{price(p.mark)}</td>
              <Two a={<span className={tone(p.upl)}>{gain(p)}</span>} b={<span className={tone(p.upl)}>{signed(p.upl)}</span>} />
              <Two a={usd(p.notional, 0)} b={tr('{0}x, risk {1}', num(p.leverage, 1), usd(p.risk, 0))} /><Two a={stop(p)} b={price(p.targets?.[p.tp_done])} />
              <td data-tip={`${status(p)}, ${age(p, now)}`}><span className={`rounded-full px-2.5 py-0.5 text-[12px] font-semibold text-bg ${p.closing || p.state !== 'OPEN' || !p.managed ? 'bg-warn' : 'bg-up'}`}>{p.closing ? 'CLOSING' : p.state !== 'OPEN' ? 'PENDING' : p.managed ? 'OPEN' : 'FOREIGN'}</span></td>
            </>}
            <td className={`sticky right-0 bg-panel font-sans ${full ? 'space-x-1' : '[&>button]:!px-1.5 [&>button]:!py-0.5 space-x-1'}`}><button onClick={(e) => { e.stopPropagation(); setOpen(p.symbol) }} className="chip hover:text-ink">{tr('Details')}</button>
              {onClose && p.managed && p.state === 'OPEN' && <button disabled={p.closing} onClick={(e) => { e.stopPropagation(); onClose(p.symbol) }} className="chip border-down/50 text-down hover:bg-down/15 disabled:opacity-50">{tr('Close')}</button>}</td>
          </tr>))}
      </Table>
      {shown && <Detail p={shown} onDismiss={() => setOpen(null)} onClose={onClose} />}
      {open && !shown && <Modal title={tr('{0} is closed', base(open))} onClose={() => setOpen(null)}><p className="text-soft">{tr('The exchange no longer reports this position. Its result is in the trade journal.')}</p></Modal>}
    </div>
  )
}

interface History { planned_entry: number; initial_stop: number; initial_risk: number; reasons: string[] | null; ai: Verdict | null; orders: any[]; fills: any[] }
function Detail({ p, onDismiss, onClose }: { p: Position; onDismiss: () => void; onClose?: (s: string) => void }) {
  const s = usePoll<History>(p.managed ? `/positions/${p.symbol}/history` : null, 8000), d = s.data, equity = useStore((x) => x.account.equity) || 1
  return (
    <Modal wide title={<>{base(p.symbol)} <SideTag side={p.side} /> <span className={`num ${tone(p.upl)}`}>{signed(p.upl)} {tr('USDT')}</span></>} onClose={onDismiss}>
      <div className="grid gap-4 md:grid-cols-[1.5fr_1fr]">
        <PriceChart symbol={p.symbol} height={300} />
        <div className="space-y-3">
          <KV rows={[[tr('Average entry'), price(p.entry)], [tr('Planned entry'), price(d?.planned_entry)], [tr('Mark'), price(p.mark)], [tr('Stop now'), price(p.stop)], [tr('Initial stop'), price(d?.initial_stop)], ...(p.targets ?? []).map((t, i): [string, string] => [tr('Target {0}{1}', i + 1, i < p.tp_done ? tr(', filled') : ''), price(t)]),
            [tr('Result so far'), `${signed(p.r)}R`], [tr('Lost if the stop fills'), `${usd(p.risk)} USDT, ${pct((p.risk ?? 0) / equity, 1)}`], [tr('Correlation to BTC'), num(p.btc_corr)]]} />
          <div><h3 className="mb-1">{tr('Management')}</h3><p className="text-soft">{say(p.management)}</p><p className="mt-1 text-[11px] text-dim">{tr('Fixed exit rules manage open positions. The AI judges entries only.')}</p></div>
          {onClose && p.managed && p.state === 'OPEN' && <button onClick={() => { onDismiss(); onClose(p.symbol) }} className="head w-full rounded-md border border-down/60 py-2 text-down hover:bg-down/15">{tr('Close')} {base(p.symbol)}</button>}
        </div>
      </div>
      {p.managed && <State s={s}>{d && <div className="mt-4 space-y-4">
        <div><h3 className="mb-1">{tr('Why it was opened')}</h3><p className="mb-2 text-soft">{d.reasons?.map((x: string) => say(x)).join('. ') || '–'}</p>{d.ai && <VerdictView v={d.ai} side={p.side} />}</div>
        <div><h3 className="mb-1">{tr('Fills on the exchange')}</h3><Fills rows={d.fills} /></div>
        <div><h3 className="mb-1">{tr('Orders')}</h3><OrderTable rows={d.orders} /></div>
      </div>}</State>}
    </Modal>
  )
}
export const Fills = ({ rows }: { rows: any[] }) => <Table head={[tr('Time'), tr('Side'), tr('Quantity'), tr('Price'), tr('Fee'), tr('Type')]} empty={!rows.length && tr('No fills yet')}>{rows.map((f) => <tr key={f.id}><td>{when(f.ts)}</td><td>{say(f.side)}</td><td>{f.qty}</td><td>{price(f.price)}</td><td>{num(f.fee, 4)}</td><td>{f.kind}</td></tr>)}</Table>
export const OrderTable = ({ rows, market }: { rows: any[]; market?: boolean }) => (
  <Table head={[tr('Time'), ...(market ? [tr('Market')] : []), tr('Purpose'), tr('Side'), tr('Type'), tr('Quantity'), tr('Price'), tr('Filled'), tr('Average'), tr('Status')]}>
    {rows.map((o) => <tr key={o.id}><td>{when(o.ts)}</td>{market && <td className="font-sans font-medium">{base(o.symbol)}</td>}<td>{say(o.purpose)}</td><td>{say(o.side)}</td><td>{say(o.type)}</td><td>{o.qty}</td><td>{price(o.price)}</td><td>{o.filled_qty}</td><td>{o.avg_price ? price(o.avg_price) : '–'}</td><td data-tip={o.error || undefined} className={`font-sans ${o.status === 'REJECTED' ? 'text-warn' : ''}`}>{orderStatus(o.status)}</td></tr>)}
  </Table>)

export function Positions({ onClose, style }: { onClose?: (s: string) => void; style?: React.CSSProperties }) {
  const { positions, set } = useStore()
  return <Section title={tr('Open positions ({0})', positions.length)} icon={Layers} style={style} body="" right={<button className="text-gold hover:text-ink" onClick={() => set({ view: 'positions' })}>{tr('All details')}</button>}><PositionTable onClose={onClose} /></Section>
}

import { base, big, num, price, spct, tone } from '../lib/format'
import { useStore } from '../lib/store'
import type { Market, Position, Setup } from '../lib/types'
import { X } from 'lucide-react'
import { PriceChart } from './Chart'
import { SetupDetail, VerdictView } from './Intelligence'
import { KV, SideTag, usePoll } from './ui'

interface Detail {
  row: Market; ineligible: string[] | null; setups: Setup[]; position: Position | null; liquidations: { side: string; qty: number; price: number; ts: number }[]
  book: { imbalance: number; bid_depth: number; ask_depth: number; walls: { side: string; price: number; notional: number }[]; pulled_5m: number } | null
}
export function Inspector() {
  const { selected, select } = useStore()
  const s = usePoll<Detail>(selected ? `/market/${selected}` : null, 3000)
  if (!selected) return <p className="p-3 text-soft">Select a market in the 3D view or a list to inspect it.</p>
  const d = s.data, m = d?.row
  return (
    <div className="space-y-3 p-3">
      <div className="flex items-baseline justify-between">
        <h2 className="num text-base font-medium">{base(selected)}<span className="text-soft">/USDT</span> {m && <span className={`text-[13px] ${tone(m.change)}`}>{price(m.price)} {spct(m.change)}</span>}</h2>
        <button aria-label="Close inspector" onClick={() => select(null)} className="p-1 text-soft hover:text-ink"><X size={16} /></button>
      </div>
      <PriceChart key={selected} symbol={selected} height={230} />
      {s.error && <p role="alert" className="text-warn">{s.error}</p>}
      {d && m && <>
        {d.ineligible && <p className="text-warn">Not eligible: {d.ineligible.join(', ')}</p>}
        <KV rows={[['24h volume', `${big(m.turnover)} USDT`], ['Spread', `${num(m.spread)} bps`], ['Open interest', m.oi == null ? 'not supplied' : `${big(m.oi)} USDT`], ['Funding', `${num(m.funding * 100, 4)}%`], ['Regime', m.regime ?? '–'], ['Structure', m.structure ?? '–'],
          ['Volatility (ATR)', m.atr_pct == null ? '–' : `${num(m.atr_pct)}%, ${m.volatility_state}`], ['Trend', m.trend == null ? '–' : m.trend > 0 ? 'Up' : m.trend < 0 ? 'Down' : 'Flat'], ['Momentum (10 bars)', m.roc10_atr == null ? '–' : `${num(m.roc10_atr)} ATR`],
          ['RSI / ADX', `${num(m.rsi, 0)} / ${num(m.adx, 0)}`], ['Relative strength', m.rs_rank == null ? '–' : `${Math.round(m.rs_rank * 100)}th percentile`], ['Correlation to BTC', num(m.btc_corr)], ['Status', m.status]]} />
        {d.position && <div className="rounded border border-line p-2"><KV rows={[['Position', <span key="p"><SideTag side={d.position.side} /> {d.position.leverage}x</span>], ['Entry', price(d.position.entry)], ['Unrealised PnL', <span key="u" className={tone(d.position.upl)}>{num(d.position.upl)} USDT</span>], ['Stop', price(d.position.stop)], ['Targets filled', `${d.position.tp_done} of 3`]]} /></div>}
        {d.setups.map((x) => <div key={x.strategy} className="rounded border border-line p-2"><SetupDetail s={x} /></div>)}
        {d.setups.filter((x) => x.ai).map((x) => <VerdictView key={x.strategy} v={x.ai!} side={x.side} />)}
        {d.book ? <div><h3 className="mb-1 font-medium">Order book</h3>
          <KV rows={[['Bid / ask depth (±0.5%)', `${big(d.book.bid_depth)} / ${big(d.book.ask_depth)}`], ['Imbalance', num(d.book.imbalance)], ['Large resting orders', d.book.walls.length], ['Pulled in 5 min', d.book.pulled_5m]]} />
          <p className="mt-1 text-[11px] text-dim">Resting orders can be withdrawn at any time.</p></div>
          : <p className="text-[11px] text-dim">Order book data is collected only for setups and open positions.</p>}
      </>}
    </div>
  )
}

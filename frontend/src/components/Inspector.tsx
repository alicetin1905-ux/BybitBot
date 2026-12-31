import { base, big, num, price, spct, tone } from '../lib/format'
import { useStore } from '../lib/store'
import type { Market, Position, Setup } from '../lib/types'
import { X } from 'lucide-react'
import { PriceChart } from './Chart'
import { SetupDetail, VerdictView } from './Intelligence'
import { KV, SideTag, usePoll } from './ui'
import { say, tr } from '../lib/i18n'

interface Detail {
  row: Market; ineligible: string[] | null; setups: Setup[]; position: Position | null; liquidations: { side: string; qty: number; price: number; ts: number }[]
  book: { imbalance: number; bid_depth: number; ask_depth: number; walls: { side: string; price: number; notional: number }[]; pulled_5m: number } | null
}
export function Inspector() {
  const { selected, select } = useStore()
  const s = usePoll<Detail>(selected ? `/market/${selected}` : null, 3000)
  if (!selected) return <p className="p-3 text-soft">{tr('Select a market in the 3D view or a list to inspect it.')}</p>
  const d = s.data, m = d?.row
  return (
    <div className="space-y-3 p-3">
      <div className="flex items-baseline justify-between">
        <h2 className="num text-base font-medium">{base(selected)}<span className="text-soft">{tr('/USDT')}</span> {m && <span className={`text-[13px] ${tone(m.change)}`}>{price(m.price)} {spct(m.change)}</span>}</h2>
        <button aria-label={tr('Close inspector')} onClick={() => select(null)} className="p-1 text-soft hover:text-ink"><X size={16} /></button>
      </div>
      <PriceChart key={selected} symbol={selected} height={230} />
      {s.error && <p role="alert" className="text-warn">{s.error}</p>}
      {d && m && <>
        {d.ineligible && <p className="text-warn">{tr('Not eligible:')} {d.ineligible.join(', ')}</p>}
        <KV rows={[[tr('24h volume'), `${big(m.turnover)} USDT`], [tr('Spread'), tr('{0} bps', num(m.spread))], [tr('Open interest'), m.oi == null ? tr('not supplied') : `${big(m.oi)} USDT`], [tr('Funding'), `${num(m.funding * 100, 4)}%`], [tr('Regime'), (say(m.regime) || '–')], [tr('Structure'), m.structure ?? '–'],
          [tr('Volatility (ATR)'), m.atr_pct == null ? '–' : `${num(m.atr_pct)}%, ${say(m.volatility_state)}`], [tr('Trend'), m.trend == null ? '–' : m.trend > 0 ? tr('Up') : m.trend < 0 ? tr('Down') : tr('Flat')], [tr('Momentum (10 bars)'), m.roc10_atr == null ? '–' : `${num(m.roc10_atr)} ATR`],
          ['RSI / ADX', `${num(m.rsi, 0)} / ${num(m.adx, 0)}`], [tr('Relative strength'), m.rs_rank == null ? '–' : tr('{0}th percentile', Math.round(m.rs_rank * 100))], [tr('Correlation to BTC'), num(m.btc_corr)], [tr('Status'), m.status]]} />
        {d.position && <div className="rounded border border-line p-2"><KV rows={[[tr('Position'), <span key="p"><SideTag side={d.position.side} /> {d.position.leverage}x</span>], [tr('Entry'), price(d.position.entry)], [tr('Unrealised PnL'), <span key="u" className={tone(d.position.upl)}>{num(d.position.upl)} {tr('USDT')}</span>], [tr('Stop'), price(d.position.stop)], [tr('Targets filled'), `${d.position.tp_done} / 3`]]} /></div>}
        {d.setups.map((x) => <div key={say(x.strategy)} className="rounded border border-line p-2"><SetupDetail s={x} /></div>)}
        {d.setups.filter((x) => x.ai).map((x) => <VerdictView key={say(x.strategy)} v={x.ai!} side={x.side} />)}
        {d.book ? <div><h3 className="mb-1 font-medium">{tr('Order book')}</h3>
          <KV rows={[[tr('Bid / ask depth (±0.5%)'), `${big(d.book.bid_depth)} / ${big(d.book.ask_depth)}`], [tr('Imbalance'), num(d.book.imbalance)], [tr('Large resting orders'), d.book.walls.length], [tr('Pulled in 5 min'), d.book.pulled_5m]]} />
          <p className="mt-1 text-[11px] text-dim">{tr('Resting orders can be withdrawn at any time.')}</p></div>
          : <p className="text-[11px] text-dim">{tr('Order book data is collected only for setups and open positions.')}</p>}
      </>}
    </div>
  )
}

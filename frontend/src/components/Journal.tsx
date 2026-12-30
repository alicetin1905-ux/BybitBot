import { useEffect, useMemo, useState } from 'react'
import { base, dur, num, price, signed, tone, usd, when, words } from '../lib/format'
import { onEvent } from '../lib/store'
import type { Trade, Verdict } from '../lib/types'
import { PriceChart } from './Chart'
import { VerdictView } from './Intelligence'
import { Fills } from './Positions'
import { KV, Modal, Seg, SideTag, State, Table, usePoll } from './ui'

const secs = (t: Trade) => (Date.parse(t.closed_at) - Date.parse(t.opened_at)) / 1000
export function Journal() {
  const s = usePoll<Trade[]>('/trades?limit=1000', 15000)
  const [open, setOpen] = useState<number | null>(null), [q, setQ] = useState(''), [side, setSide] = useState('all'), [result, setResult] = useState('all'), [n, setN] = useState(100)
  useEffect(() => onEvent((e) => { if (e.kind === 'position_closed') setTimeout(s.reload, 500) }), [s.reload])
  const rows = useMemo(() => {
    const w = q.toLowerCase().split(/\s+/).filter(Boolean)
    return (s.data ?? []).filter((t) => (side === 'all' || t.side === side) && (result === 'all' || (result === 'win' ? t.net_pnl > 0 : t.net_pnl <= 0))
      && w.every((x) => `${t.symbol} ${t.side} ${t.strategy} ${t.regime} ${words(t.exit_reason)} ${t.mode}`.toLowerCase().includes(x)))
  }, [s.data, q, side, result])
  const net = rows.reduce((a, t) => a + t.net_pnl, 0)
  return (
    <State s={s}>
      <div className="flex flex-wrap items-center gap-2 p-2">
        <input aria-label="Search trades" placeholder="Market, strategy, exit reason" value={q} onChange={(e) => setQ(e.target.value)} className="field w-60" />
        <Seg label="Side" value={side} onChange={setSide} items={[['all', 'Both sides'], ['LONG', 'Long'], ['SHORT', 'Short']]} /><Seg label="Result" value={result} onChange={setResult} items={[['all', 'All results'], ['win', 'Wins'], ['loss', 'Losses']]} />
        <span className="num ml-auto text-soft">{rows.length} trades, <span className={tone(net)}>{signed(net)}</span> USDT net</span>
      </div>
      <Table head={['Closed', 'Market', 'Strategy', 'Entry', 'Exit', 'Size', 'Realized', 'Fees', 'Funding', 'Net PnL', 'R', 'Held', 'Exit reason', 'Source', '']} empty={!rows.length && (s.data?.length ? 'No trade matches' : 'No closed trades yet')}>
        {rows.slice(0, n).map((t) => (
          <tr key={t.id}><td>{when(t.closed_at)}</td><td className="font-sans font-medium">{base(t.symbol)} <SideTag side={t.side} /></td><td className="font-sans">{t.strategy}</td><td>{price(t.entry)}</td><td>{price(t.exit)}</td><td>{usd(t.entry * t.qty, 0)}</td>
            <td className={tone(t.gross_pnl)}>{signed(t.gross_pnl)}</td><td>{usd(t.fees)}</td><td>{usd(t.funding)}</td><td className={tone(t.net_pnl)}>{signed(t.net_pnl)}</td><td className={tone(t.r_multiple)}>{signed(t.r_multiple)}</td><td>{dur(secs(t))}</td><td className="font-sans">{words(t.exit_reason)}</td><td className="font-sans">{t.mode}</td>
            <td><button onClick={() => setOpen(t.id)} className="chip font-sans hover:text-ink">Review</button></td></tr>))}
      </Table>
      {rows.length > n && <button onClick={() => setN(n + 200)} className="m-2 chip hover:text-ink">Show more</button>}
      {open != null && <Detail id={open} onClose={() => setOpen(null)} />}
    </State>
  )
}

function Detail({ id, onClose }: { id: number; onClose: () => void }) {
  const s = usePoll<Trade & { reviews: { source: string; data: Record<string, any> }[]; fills: any[]; position: any }>(`/trades/${id}`), t = s.data
  const ai = t?.data?.ai as Verdict | undefined
  return (
    <Modal wide title={t ? <>{base(t.symbol)} <SideTag side={t.side} />, {t.strategy} <span className={`num ${tone(t.net_pnl)}`}>{signed(t.net_pnl)} USDT</span></> : 'Trade'} onClose={onClose}>
      <State s={s}>{t && <div className="space-y-4">
        <div className="grid gap-4 md:grid-cols-[1.6fr_1fr]">
          <PriceChart symbol={t.symbol} trade={t} height={320} />
          <KV rows={[['Entry', price(t.entry)], ['Exit', price(t.exit)], ['Size', `${usd(t.entry * t.qty, 0)} USDT`], ['Realized PnL', signed(t.gross_pnl)], ['Fees', usd(t.fees)], ['Funding', usd(t.funding)], ['Net PnL', <span key="n" className={tone(t.net_pnl)}>{signed(t.net_pnl)} USDT</span>],
            ['Result', `${signed(t.r_multiple)}R`], ['Entry slippage', `${num(t.slippage_bps, 1)} bps`], ['Leverage', `${num(t.leverage, 1)}x`], ['Market regime', t.regime], ['Score', num(t.score, 0)], ['Held', dur(secs(t))], ['Exit reason', words(t.exit_reason)]]} />
        </div>
        <div className="grid gap-4 md:grid-cols-2">
          <div><h3 className="mb-1">Why it was opened</h3><p className="mb-2 text-soft">{(t.data?.reasons ?? []).join('. ') || 'No reasons were recorded'}</p>{ai ? <VerdictView v={ai} side={t.side} /> : <p className="text-soft">No AI analysis was stored for this trade.</p>}</div>
          <div><h3 className="mb-1">How it ended</h3>
            <p className="mb-2 text-soft">Closed by {words(t.exit_reason)} after {dur(secs(t))}. Exits follow fixed rules. The AI explains a trade only afterwards.</p>
            {t.reviews.map((r, i) => <details key={i} open={r.source === 'ai' || t.reviews.length === 1} className="mb-2 rounded-md border border-line p-2"><summary className="cursor-pointer">{r.source === 'ai' ? 'AI review of the closed trade' : 'Rule-based review'}</summary>
              <dl className="mt-1 space-y-1 text-soft">{Object.entries(r.data).map(([k, v]) => <div key={k}><dt className="inline text-dim">{words(k)}: </dt><dd className="inline">{Array.isArray(v) ? v.join(' ') || 'none' : v == null ? 'none' : typeof v === 'boolean' ? (v ? 'yes' : 'no') : typeof v === 'number' ? num(v) : String(v)}</dd></div>)}</dl></details>)}</div>
        </div>
        <div><h3 className="mb-1">Fills</h3><Fills rows={t.fills} /></div>
      </div>}</State>
    </Modal>
  )
}

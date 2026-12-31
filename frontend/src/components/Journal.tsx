import { useEffect, useMemo, useState } from 'react'
import { base, dur, num, price, signed, tone, usd, when, words } from '../lib/format'
import { onEvent } from '../lib/store'
import type { Trade, Verdict } from '../lib/types'
import { PriceChart } from './Chart'
import { VerdictView } from './Intelligence'
import { Fills } from './Positions'
import { KV, Modal, Seg, SideTag, State, Table, usePoll } from './ui'
import { say, tr } from '../lib/i18n'

const secs = (t: Trade) => (Date.parse(t.closed_at) - Date.parse(t.opened_at)) / 1000
export function Journal() {
  const s = usePoll<Trade[]>('/trades?limit=1000', 15000)
  const [open, setOpen] = useState<number | null>(null), [q, setQ] = useState(''), [side, setSide] = useState('all'), [result, setResult] = useState('all'), [n, setN] = useState(100)
  useEffect(() => onEvent((e) => { if (e.kind === 'position_closed') setTimeout(s.reload, 500) }), [s.reload])
  const rows = useMemo(() => {
    const w = q.toLowerCase().split(/\s+/).filter(Boolean)
    return (s.data ?? []).filter((t) => (side === 'all' || t.side === side) && (result === 'all' || (result === 'win' ? t.net_pnl > 0 : t.net_pnl <= 0))
      && w.every((x) => `${t.symbol} ${t.side} ${say(t.strategy)} ${t.regime} ${words(t.exit_reason)} ${t.mode}`.toLowerCase().includes(x)))
  }, [s.data, q, side, result])
  const net = rows.reduce((a, t) => a + t.net_pnl, 0)
  return (
    <State s={s}>
      <div className="flex flex-wrap items-center gap-2 p-2">
        <input aria-label={tr('Search trades')} placeholder={tr('Market, strategy, exit reason')} value={q} onChange={(e) => setQ(e.target.value)} className="field w-60" />
        <Seg label={tr('Side')} value={side} onChange={setSide} items={[['all', tr('Both sides')], ['LONG', tr('Long')], ['SHORT', tr('Short')]]} /><Seg label={tr('Result')} value={result} onChange={setResult} items={[['all', tr('All results')], ['win', tr('Wins')], ['loss', tr('Losses')]]} />
        <span className="num ml-auto text-soft">{rows.length} {tr('trades,')} <span className={tone(net)}>{signed(net)}</span> {tr('USDT net')}</span>
      </div>
      <Table head={[tr('Closed'), tr('Market'), tr('Strategy'), tr('Entry'), tr('Exit'), tr('Size'), tr('Realized'), tr('Fees'), tr('Funding'), tr('Net PnL'), 'R', tr('Held'), tr('Exit reason'), tr('Source'), '']} empty={!rows.length && (s.data?.length ? tr('No trade matches') : tr('No closed trades yet'))}>
        {rows.slice(0, n).map((t) => (
          <tr key={t.id}><td>{when(t.closed_at)}</td><td className="font-sans font-medium">{base(t.symbol)} <SideTag side={t.side} /></td><td className="font-sans">{say(t.strategy)}</td><td>{price(t.entry)}</td><td>{price(t.exit)}</td><td>{usd(t.entry * t.qty, 0)}</td>
            <td className={tone(t.gross_pnl)}>{signed(t.gross_pnl)}</td><td>{usd(t.fees)}</td><td>{usd(t.funding)}</td><td className={tone(t.net_pnl)}>{signed(t.net_pnl)}</td><td className={tone(t.r_multiple)}>{signed(t.r_multiple)}</td><td>{dur(secs(t))}</td><td className="font-sans">{words(t.exit_reason)}</td><td className="font-sans">{t.mode}</td>
            <td><button onClick={() => setOpen(t.id)} className="chip font-sans hover:text-ink">{tr('Review')}</button></td></tr>))}
      </Table>
      {rows.length > n && <button onClick={() => setN(n + 200)} className="m-2 chip hover:text-ink">{tr('Show more')}</button>}
      {open != null && <Detail id={open} onClose={() => setOpen(null)} />}
    </State>
  )
}

function Detail({ id, onClose }: { id: number; onClose: () => void }) {
  const s = usePoll<Trade & { reviews: { source: string; data: Record<string, any> }[]; fills: any[]; position: any }>(`/trades/${id}`), t = s.data
  const ai = t?.data?.ai as Verdict | undefined
  return (
    <Modal wide title={t ? <>{base(t.symbol)} <SideTag side={t.side} />, {say(t.strategy)} <span className={`num ${tone(t.net_pnl)}`}>{signed(t.net_pnl)} {tr('USDT')}</span></> : tr('Trade')} onClose={onClose}>
      <State s={s}>{t && <div className="space-y-4">
        <div className="grid gap-4 md:grid-cols-[1.6fr_1fr]">
          <PriceChart symbol={t.symbol} trade={t} height={320} />
          <KV rows={[[tr('Entry'), price(t.entry)], [tr('Exit'), price(t.exit)], [tr('Size'), `${usd(t.entry * t.qty, 0)} USDT`], [tr('Realized PnL'), signed(t.gross_pnl)], [tr('Fees'), usd(t.fees)], [tr('Funding'), usd(t.funding)], [tr('Net PnL'), <span key="n" className={tone(t.net_pnl)}>{signed(t.net_pnl)} {tr('USDT')}</span>],
            [tr('Result'), `${signed(t.r_multiple)}R`], [tr('Entry slippage'), tr('{0} bps', num(t.slippage_bps, 1))], [tr('Leverage'), `${num(t.leverage, 1)}x`], [tr('Market regime'), say(t.regime)], [tr('Score'), num(t.score, 0)], [tr('Held'), dur(secs(t))], [tr('Exit reason'), words(t.exit_reason)]]} />
        </div>
        <div className="grid gap-4 md:grid-cols-2">
          <div><h3 className="mb-1">{tr('Why it was opened')}</h3><p className="mb-2 text-soft">{(t.data?.reasons ?? []).map((x: string) => say(x)).join('. ') || tr('No reasons were recorded')}</p>{ai ? <VerdictView v={ai} side={t.side} /> : <p className="text-soft">{tr('No AI analysis was stored for this trade.')}</p>}</div>
          <div><h3 className="mb-1">{tr('How it ended')}</h3>
            <p className="mb-2 text-soft">{tr('Closed by')} {words(t.exit_reason)} {tr('after')} {dur(secs(t))}{tr('. Exits follow fixed rules. The AI explains a trade only afterwards.')}</p>
            {t.reviews.map((r, i) => <details key={i} open={r.source === 'ai' || t.reviews.length === 1} className="mb-2 rounded-md border border-line p-2"><summary className="cursor-pointer">{r.source === 'ai' ? tr('AI review of the closed trade') : tr('Rule-based review')}</summary>
              <dl className="mt-1 space-y-1 text-soft">{Object.entries(r.data).map(([k, v]) => <div key={k}><dt className="inline text-dim">{words(k)}: </dt><dd className="inline">{Array.isArray(v) ? v.map((x) => say(String(x))).join('. ') || tr('none') : v == null ? tr('none') : typeof v === 'boolean' ? (v ? tr('yes') : tr('no')) : typeof v === 'number' ? num(v) : say(String(v))}</dd></div>)}</dl></details>)}</div>
        </div>
        <div><h3 className="mb-1">{tr('Fills')}</h3><Fills rows={t.fills} /></div>
      </div>}</State>
    </Modal>
  )
}

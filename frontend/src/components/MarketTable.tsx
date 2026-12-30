import { useVirtualizer } from '@tanstack/react-virtual'
import { Star } from 'lucide-react'
import { useMemo, useRef, useState } from 'react'
import { base, big, num, price, spct, tone } from '../lib/format'
import { isRisky, matches, sets, toggleFavorite, useStore, type Filter } from '../lib/store'
import type { Market } from '../lib/types'
import { SideTag } from './ui'

type Key = keyof Market | 'fav'
type Col = { k: Key; t: string; w: string; r: (m: Market) => React.ReactNode; left?: boolean; tip?: string }
const COLS: Col[] = [
  { k: 'symbol', t: 'Symbol', w: '104px', left: true, r: (m) => <span className="font-sans font-medium">{base(m.symbol)}</span> },
  { k: 'price', t: 'Last price', w: '104px', r: (m) => price(m.price) },
  { k: 'change', t: '24h', w: '78px', r: (m) => <span className={tone(m.change)}>{spct(m.change)}</span> },
  { k: 'turnover', t: 'Volume', w: '78px', r: (m) => big(m.turnover), tip: '24h turnover in USDT' },
  { k: 'oi', t: 'Open int.', w: '78px', r: (m) => big(m.oi), tip: 'Open interest in USDT. Empty when the exchange sends none.' },
  { k: 'funding', t: 'Funding', w: '80px', r: (m) => `${num(m.funding * 100, 4)}%` },
  { k: 'spread', t: 'Spread', w: '68px', r: (m) => num(m.spread), tip: 'Basis points' },
  { k: 'atr_pct', t: 'Volatility', w: '78px', r: (m) => (m.atr_pct == null ? '–' : `${num(m.atr_pct)}%`), tip: 'Average true range as a share of price' },
  { k: 'roc10_atr', t: 'Momentum', w: '82px', r: (m) => <span className={tone(m.roc10_atr)}>{num(m.roc10_atr)}</span>, tip: 'Price change over 10 bars in ATR units' },
  { k: 'score', t: 'Score', w: '60px', r: (m) => num(m.score, 0), tip: 'Setup score of the rules from 0 to 100. Only markets with a setup have one. It is not a probability.' },
  { k: 'side', t: 'Direction', w: '82px', left: true, r: (m) => <SideTag side={m.side} />, tip: 'Side of the setup' },
  { k: 'ai', t: 'AI', w: '88px', left: true, r: (m) => <SideTag side={m.ai} />, tip: 'Decision of the AI for the current setup' },
  { k: 'trend', t: 'Trend', w: '70px', left: true, r: (m) => (m.trend == null ? '–' : m.trend > 0 ? <span className="text-up">▲ Up</span> : m.trend < 0 ? <span className="text-down">▼ Down</span> : <span className="text-soft">Flat</span>) },
  { k: 'regime', t: 'Regime', w: '160px', left: true, r: (m) => <span className={isRisky(m) ? 'text-warn' : ''}>{m.regime ?? '–'}</span> },
  { k: 'status', t: 'Status', w: 'minmax(130px,1fr)', left: true, r: (m) => <span title={m.reason ?? ''} className={m.status === 'position' ? 'text-up' : m.status === 'analyzing' ? 'text-ai' : 'text-soft'}>{m.status}{m.reason ? `: ${m.reason}` : ''}</span> },
]
const GRID = ['34px', ...COLS.map((c) => c.w)].join(' ')
export const FILTERS: [Filter, string][] = [['all', 'All'], ['favorites', 'Favorites'], ['top', 'Top opportunities'], ['setups', 'With a setup'], ['long', 'Long setups'], ['short', 'Short setups'], ['positions', 'Positions'], ['bullish', 'Bullish trend'], ['bearish', 'Bearish trend'], ['risk', 'Elevated risk']]
const VOL: [number, string][] = [[0, 'Any volume'], [1e7, 'From 10M'], [1e8, 'From 100M'], [1e9, 'From 1B']]

export function MarketTable() {
  const { markets, version, query, filter, set, select, selected, positions, setups, status, favorites } = useStore()
  const [sort, setSort] = useState<{ k: Key; d: 1 | -1 }>({ k: 'turnover', d: -1 })
  const [all, setAll] = useState(false), [calm, setCalm] = useState(false), [vol, setVol] = useState(0)
  const top = status?.lists.top?.join()
  const x = useMemo(() => sets({ positions, setups, favorites, status }), [positions, setups, favorites, top])
  const rows = useMemo(() => {
    const k = sort.k as keyof Market
    return [...markets.values()].filter((m) => (all || m.eligible || x.held.has(m.symbol)) && m.turnover >= vol && !(calm && isRisky(m)) && matches(m, filter, query, x)).sort((a, b) => {
      const p = a[k], q = b[k]
      if (p == null || q == null) return p == null && q == null ? a.symbol.localeCompare(b.symbol) : p == null ? 1 : -1 // missing values last
      return (p < q ? -1 : p > q ? 1 : 0) * sort.d || a.symbol.localeCompare(b.symbol)
    })
  }, [version, sort, all, calm, vol, filter, query, x])
  const box = useRef<HTMLDivElement>(null)
  const v = useVirtualizer({ count: rows.length, getScrollElement: () => box.current, estimateSize: () => 31, overscan: 12 })
  return (
    <div className="flex h-full flex-col">
      <div className="flex flex-wrap items-center gap-2 border-b border-line p-2">
        <input aria-label="Search markets" placeholder="Search symbol" value={query} onChange={(e) => set({ query: e.target.value })} className="field w-36" />
        <select aria-label="Filter markets" value={filter} onChange={(e) => set({ filter: e.target.value as Filter })} className="field">{FILTERS.map(([k, t]) => <option key={k} value={k}>{t}</option>)}</select>
        <select aria-label="Minimum volume" value={vol} onChange={(e) => setVol(Number(e.target.value))} className="field">{VOL.map(([k, t]) => <option key={k} value={k}>{t}</option>)}</select>
        <label className="flex items-center gap-1.5 text-soft"><input type="checkbox" checked={calm} onChange={(e) => setCalm(e.target.checked)} />Hide elevated risk</label>
        <label className="flex items-center gap-1.5 text-soft"><input type="checkbox" checked={all} onChange={(e) => setAll(e.target.checked)} />Include filtered-out markets</label>
        <span className="num ml-auto text-dim">{rows.length} {rows.length === 1 ? 'market' : 'markets'}</span>
      </div>
      <div ref={box} className="num min-h-0 flex-1 overflow-auto text-[12px]" role="table" aria-label="Markets" aria-rowcount={rows.length}>
        <div role="row" className="sticky top-0 z-10 grid min-w-max bg-panel font-sans text-[11px] text-dim" style={{ gridTemplateColumns: GRID }}>
          <div role="columnheader" aria-label="Favorite" />
          {COLS.map((c) => (
            <div role="columnheader" key={c.k} aria-sort={sort.k === c.k ? (sort.d > 0 ? 'ascending' : 'descending') : 'none'}>
              <button data-tip={c.tip} onClick={() => setSort({ k: c.k, d: sort.k === c.k ? (sort.d === 1 ? -1 : 1) : c.left ? 1 : -1 })} className={`w-full px-2 py-2 whitespace-nowrap hover:text-ink ${c.left ? 'text-left' : 'text-right'}`}>{c.t}{sort.k === c.k ? (sort.d > 0 ? ' ↑' : ' ↓') : ''}</button>
            </div>))}
        </div>
        <div className="relative min-w-max" style={{ height: v.getTotalSize() }}>
          {v.getVirtualItems().map((i) => {
            const m = rows[i.index], fav = x.favorites.has(m.symbol)
            return (
              <div role="row" tabIndex={0} key={m.symbol} onClick={() => select(m.symbol)} onKeyDown={(e) => { if (e.key === 'Enter' && e.target === e.currentTarget) select(m.symbol) }}
                className={`absolute inset-x-0 grid cursor-pointer items-center border-t border-line/60 hover:bg-raised ${selected === m.symbol ? 'bg-raised' : ''} ${m.eligible ? '' : 'text-dim'}`} style={{ gridTemplateColumns: GRID, height: 31, top: i.start }}>
                <div role="cell"><button aria-label={`${fav ? 'Remove' : 'Add'} ${base(m.symbol)} ${fav ? 'from' : 'to'} favorites`} aria-pressed={fav} onClick={(e) => { e.stopPropagation(); toggleFavorite(m.symbol) }} className={`p-2 ${fav ? 'text-gold' : 'text-edge hover:text-soft'}`}><Star size={13} fill={fav ? 'currentColor' : 'none'} /></button></div>
                {COLS.map((c) => <div role="cell" key={c.k} className={`truncate px-2 ${c.left ? 'font-sans' : 'text-right'}`}>{c.r(m)}</div>)}
              </div>)
          })}
        </div>
        {!rows.length && <p className="p-6 text-center font-sans text-soft">{markets.size ? 'No market matches' : status?.startup_error || 'Loading markets…'}</p>}
      </div>
    </div>
  )
}

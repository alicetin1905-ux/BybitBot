import { useVirtualizer } from '@tanstack/react-virtual'
import { Star } from 'lucide-react'
import { useMemo, useRef, useState } from 'react'
import { Coin } from '../art/Art'
import { base, big, num, price, spct, tone } from '../lib/format'
import { isRisky, matches, sets, toggleFavorite, useStore, type Filter } from '../lib/store'
import type { Market } from '../lib/types'
import { SideTag } from './ui'
import { say, tr } from '../lib/i18n'

type Key = keyof Market | 'fav'
type Col = { k: Key; t: string; w: string; r: (m: Market) => React.ReactNode; left?: boolean; tip?: string }
const COLS: Col[] = [
  { k: 'symbol', t: tr('Symbol'), w: '118px', left: true, r: (m) => <span className="flex items-center gap-1.5 font-sans font-medium"><Coin name={base(m.symbol)} size={18} /><span className="truncate">{base(m.symbol)}</span></span> },
  { k: 'price', t: tr('Last price'), w: '104px', r: (m) => price(m.price) },
  { k: 'change', t: tr('24h'), w: '78px', r: (m) => <span className={tone(m.change)}>{spct(m.change)}</span> },
  { k: 'turnover', t: tr('Volume'), w: '78px', r: (m) => big(m.turnover), tip: tr('24h turnover in USDT') },
  { k: 'oi', t: tr('Open int.'), w: '78px', r: (m) => big(m.oi), tip: tr('Open interest in USDT. Empty when the exchange sends none.') },
  { k: 'funding', t: tr('Funding'), w: '80px', r: (m) => `${num(m.funding * 100, 4)}%` },
  { k: 'spread', t: tr('Spread'), w: '68px', r: (m) => num(m.spread), tip: tr('Basis points') },
  { k: 'atr_pct', t: tr('Volatility'), w: '78px', r: (m) => (m.atr_pct == null ? '–' : `${num(m.atr_pct)}%`), tip: tr('Average true range as a share of price') },
  { k: 'roc10_atr', t: tr('Momentum'), w: '82px', r: (m) => <span className={tone(m.roc10_atr)}>{num(m.roc10_atr)}</span>, tip: tr('Price change over 10 bars in ATR units') },
  { k: 'score', t: tr('Score'), w: '60px', r: (m) => num(m.score, 0), tip: tr('Setup score of the rules from 0 to 100. Only markets with a setup have one. It is not a probability.') },
  { k: 'side', t: tr('Direction'), w: '82px', left: true, r: (m) => <SideTag side={m.side} />, tip: tr('Side of the setup') },
  { k: 'ai', t: 'AI', w: '88px', left: true, r: (m) => <SideTag side={m.ai} />, tip: tr('Decision of the AI for the current setup') },
  { k: 'trend', t: tr('Trend'), w: '70px', left: true, r: (m) => (m.trend == null ? '–' : m.trend > 0 ? <span className="text-up">{tr('▲ Up')}</span> : m.trend < 0 ? <span className="text-down">{tr('▼ Down')}</span> : <span className="text-soft">{tr('Flat')}</span>) },
  { k: 'regime', t: tr('Regime'), w: '160px', left: true, r: (m) => <span className={isRisky(m) ? 'text-warn' : ''}>{(say(m.regime) || '–')}</span> },
  { k: 'status', t: tr('Status'), w: 'minmax(130px,1fr)', left: true, r: (m) => <span title={m.reason ?? ''} className={m.status === 'position' ? 'text-up' : m.status === 'analyzing' ? 'text-ai' : 'text-soft'}>{say(m.status)}{m.reason ? `: ${say(m.reason)}` : ''}</span> },
]
const GRID = ['34px', ...COLS.map((c) => c.w)].join(' ')
export const FILTERS: [Filter, string][] = [['all', tr('All')], ['favorites', tr('Favorites')], ['top', tr('Top opportunities')], ['setups', tr('With a setup')], ['long', tr('Long setups')], ['short', tr('Short setups')], ['positions', tr('Positions')], ['bullish', tr('Bullish trend')], ['bearish', tr('Bearish trend')], ['risk', tr('Elevated risk')]]
const VOL: [number, string][] = [[0, tr('Any volume')], [1e7, tr('From 10M')], [1e8, tr('From 100M')], [1e9, tr('From 1B')]]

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
        <input aria-label={tr('Search markets')} placeholder={tr('Search symbol')} value={query} onChange={(e) => set({ query: e.target.value })} className="field w-36" />
        <select aria-label={tr('Filter markets')} value={filter} onChange={(e) => set({ filter: e.target.value as Filter })} className="field">{FILTERS.map(([k, t]) => <option key={k} value={k}>{t}</option>)}</select>
        <select aria-label={tr('Minimum volume')} value={vol} onChange={(e) => setVol(Number(e.target.value))} className="field">{VOL.map(([k, t]) => <option key={k} value={k}>{t}</option>)}</select>
        <label className="flex items-center gap-1.5 text-soft"><input type="checkbox" checked={calm} onChange={(e) => setCalm(e.target.checked)} />{tr('Hide elevated risk')}</label>
        <label className="flex items-center gap-1.5 text-soft"><input type="checkbox" checked={all} onChange={(e) => setAll(e.target.checked)} />{tr('Include filtered-out markets')}</label>
        <span className="num ml-auto text-dim">{rows.length} {rows.length === 1 ? tr('market') : tr('markets')}</span>
      </div>
      <div ref={box} className="num min-h-0 flex-1 overflow-auto text-[12px]" role="table" aria-label={tr('Markets')} aria-rowcount={rows.length}>
        <div role="row" className="sticky top-0 z-10 grid min-w-max bg-panel font-sans text-[11px] text-dim" style={{ gridTemplateColumns: GRID }}>
          <div role="columnheader" aria-label={tr('Favorite')} />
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
                <div role="cell"><button aria-label={fav ? tr('Remove {0} from favorites', base(m.symbol)) : tr('Add {0} to favorites', base(m.symbol))} aria-pressed={fav} onClick={(e) => { e.stopPropagation(); toggleFavorite(m.symbol) }} className={`p-2 ${fav ? 'text-gold' : 'text-edge hover:text-soft'}`}><Star size={13} fill={fav ? 'currentColor' : 'none'} /></button></div>
                {COLS.map((c) => <div role="cell" key={c.k} className={`truncate px-2 ${c.left ? 'font-sans' : 'text-right'}`}>{c.r(m)}</div>)}
              </div>)
          })}
        </div>
        {!rows.length && <p className="p-6 text-center font-sans text-soft">{markets.size ? tr('No market matches') : status?.startup_error || tr('Loading markets…')}</p>}
      </div>
    </div>
  )
}

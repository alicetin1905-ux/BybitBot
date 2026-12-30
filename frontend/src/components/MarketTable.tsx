import { useVirtualizer } from '@tanstack/react-virtual'
import { useMemo, useRef, useState } from 'react'
import { base, big, num, price, spct, tone } from '../lib/format'
import { matches, useStore, type Filter } from '../lib/store'
import type { Market } from '../lib/types'
import { SideTag } from './ui'

type Col = { k: keyof Market; t: string; w: string; r: (m: Market) => React.ReactNode; left?: boolean }
const COLS: Col[] = [
  { k: 'symbol', t: 'Symbol', w: '110px', left: true, r: (m) => <span className="font-medium">{base(m.symbol)}</span> },
  { k: 'price', t: 'Price', w: '116px', r: (m) => price(m.price) },
  { k: 'change', t: '24h', w: '92px', r: (m) => <span className={tone(m.change)}>{spct(m.change)}</span> },
  { k: 'turnover', t: 'Volume', w: '76px', r: (m) => big(m.turnover) },
  { k: 'spread', t: 'Spread bps', w: '82px', r: (m) => num(m.spread) },
  { k: 'atr_pct', t: 'ATR %', w: '66px', r: (m) => num(m.atr_pct) },
  { k: 'trend', t: 'Trend', w: '80px', r: (m) => (m.trend == null ? '–' : m.trend > 0 ? <span className="text-up">▲ Up</span> : m.trend < 0 ? <span className="text-down">▼ Down</span> : <span className="text-soft">Flat</span>) },
  { k: 'roc10_atr', t: 'Momentum', w: '80px', r: (m) => num(m.roc10_atr) },
  { k: 'rs_rank', t: 'Rel. str.', w: '70px', r: (m) => (m.rs_rank == null ? '–' : Math.round(m.rs_rank * 100)) },
  { k: 'score', t: 'Score', w: '60px', r: (m) => num(m.score, 0) },
  { k: 'ai', t: 'AI', w: '86px', left: true, r: (m) => <SideTag side={m.ai} /> },
  { k: 'strategy', t: 'Strategy', w: '86px', left: true, r: (m) => m.strategy ?? '–' },
  { k: 'regime', t: 'Regime', w: '170px', left: true, r: (m) => m.regime ?? '–' },
  { k: 'status', t: 'Status', w: 'minmax(120px,1fr)', left: true, r: (m) => <span title={m.reason ?? ''} className={m.status === 'position' ? 'text-up' : m.status === 'analyzing' ? 'text-ai' : 'text-soft'}>{m.status}{m.reason ? `: ${m.reason}` : ''}</span> },
]
const GRID = COLS.map((c) => c.w).join(' ')

export function MarketTable() {
  const { markets, version, query, filter, set, select, selected, positions, setups, status } = useStore()
  const [sort, setSort] = useState<{ k: keyof Market; d: 1 | -1 }>({ k: 'turnover', d: -1 })
  const [all, setAll] = useState(false)
  const rows = useMemo(() => {
    const h = new Set(positions.map((p) => p.symbol)), su = new Set(setups.map((s) => s.symbol))
    return [...markets.values()].filter((m) => (all || m.eligible || h.has(m.symbol)) && matches(m, filter, query, h, su)).sort((a, b) => {
      const x = a[sort.k], y = b[sort.k]
      if (x == null || y == null) return x == null && y == null ? a.symbol.localeCompare(b.symbol) : x == null ? 1 : -1 // missing values last
      return (x < y ? -1 : x > y ? 1 : 0) * sort.d || a.symbol.localeCompare(b.symbol)
    })
  }, [version, sort, all, filter, query, positions, setups])
  const box = useRef<HTMLDivElement>(null)
  const v = useVirtualizer({ count: rows.length, getScrollElement: () => box.current, estimateSize: () => 30, overscan: 12 })
  return (
    <div className="flex h-full flex-col">
      <div className="flex flex-wrap items-center gap-2 border-b border-line p-2">
        <input aria-label="Search markets" placeholder="Search" value={query} onChange={(e) => set({ query: e.target.value })} className="w-32 rounded border border-line bg-bg px-2 py-1.5" />
        <select aria-label="Filter markets" value={filter} onChange={(e) => set({ filter: e.target.value as Filter })} className="rounded border border-line bg-bg px-2 py-1.5">
          <option value="all">All markets</option><option value="setups">With a setup</option><option value="positions">Open positions</option><option value="bullish">Bullish</option><option value="bearish">Bearish</option><option value="risk">Risk or no data</option>
        </select>
        <label className="flex items-center gap-1.5 text-soft"><input type="checkbox" checked={all} onChange={(e) => setAll(e.target.checked)} />Include filtered-out markets</label>
        <span className="num ml-auto text-dim">{rows.length} {rows.length === 1 ? 'market' : 'markets'}</span>
      </div>
      <div ref={box} className="num min-h-0 flex-1 overflow-auto" role="table" aria-label="Markets" aria-rowcount={rows.length}>
        <div role="row" className="sticky top-0 z-10 grid min-w-max bg-panel text-[11px] text-dim" style={{ gridTemplateColumns: GRID }}>
          {COLS.map((c) => (
            <div role="columnheader" key={c.k} aria-sort={sort.k === c.k ? (sort.d > 0 ? 'ascending' : 'descending') : 'none'}>
              <button onClick={() => setSort({ k: c.k, d: sort.k === c.k ? (sort.d === 1 ? -1 : 1) : c.left ? 1 : -1 })} className={`w-full px-2 py-2 hover:text-ink ${c.left ? 'text-left' : 'text-right'}`}>{c.t}{sort.k === c.k ? (sort.d > 0 ? ' ↑' : ' ↓') : ''}</button>
            </div>
          ))}
        </div>
        <div className="relative min-w-max" style={{ height: v.getTotalSize() }}>
          {v.getVirtualItems().map((i) => {
            const m = rows[i.index]
            return (
              <div role="row" tabIndex={0} key={m.symbol} onClick={() => select(m.symbol)} onKeyDown={(e) => { if (e.key === 'Enter') select(m.symbol) }}
                className={`absolute inset-x-0 grid cursor-pointer items-center border-t border-line/50 hover:bg-raised ${selected === m.symbol ? 'bg-raised' : ''} ${m.eligible ? '' : 'text-dim'}`} style={{ gridTemplateColumns: GRID, height: 30, top: i.start }}>
                {COLS.map((c) => <div role="cell" key={c.k} className={`truncate px-2 ${c.left ? '' : 'text-right'}`}>{c.r(m)}</div>)}
              </div>
            )
          })}
        </div>
        {!rows.length && <p className="p-6 text-center text-soft">{markets.size ? 'No market matches' : status?.startup_error || 'Loading markets…'}</p>}
      </div>
    </div>
  )
}

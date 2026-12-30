import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react'
import { get } from '../lib/api'

/** Polls a read endpoint. Keeps the last good data and reports the error next to it. */
export function usePoll<T>(path: string | null, ms = 0) {
  const [s, set] = useState<{ data: T | null; error: string; loading: boolean }>({ data: null, error: '', loading: true })
  const cur = useRef(path)
  const load = useCallback(async () => {
    if (!path) return
    try { const d = await get<T>(path); if (cur.current === path) set({ data: d, error: '', loading: false }) }
    catch (e: any) { if (cur.current === path) set((o) => ({ ...o, error: e.message, loading: false })) }
  }, [path])
  useEffect(() => {
    cur.current = path
    set({ data: null, error: '', loading: !!path })
    void load()
    if (!ms) return
    const t = setInterval(() => { if (!document.hidden) void load() }, ms)
    return () => clearInterval(t)
  }, [path, ms, load])
  return { ...s, reload: load }
}

export function Section({ title, right, children, className = '' }: { title: string; right?: ReactNode; children: ReactNode; className?: string }) {
  return (
    <section className={`rounded-md border border-line bg-panel ${className}`}>
      <header className="flex items-center justify-between gap-2 border-b border-line px-3 py-2">
        <h2 className="text-[13px] font-medium">{title}</h2><div className="text-[11px] text-dim">{right}</div>
      </header>
      <div className="p-3">{children}</div>
    </section>
  )
}
export const Empty = ({ children }: { children: ReactNode }) => <p className="py-3 text-center text-soft">{children}</p>
export function State({ s, children, empty }: { s: { error: string; loading: boolean; data: unknown }; children: ReactNode; empty?: string }) {
  if (s.loading) return <Empty>Loading…</Empty>
  if (!s.data) return <p role="alert" className="py-3 text-center text-warn">{s.error || 'No data'}</p>
  if (empty) return <Empty>{empty}</Empty>
  return <>{s.error && <p role="alert" className="mb-2 text-[11px] text-warn">Showing older data. {s.error}</p>}{children}</>
}
export function KV({ rows }: { rows: [string, ReactNode][] }) {
  return <dl className="num grid grid-cols-[auto_1fr] gap-x-3 gap-y-1">{rows.map(([k, v]) => <div key={k} className="contents"><dt className="text-soft">{k}</dt><dd className="text-right">{v}</dd></div>)}</dl>
}
export function SideTag({ side }: { side: string | null | undefined }) {
  if (!side) return <span className="text-dim">–</span>
  const c = side === 'LONG' ? 'text-up' : side === 'SHORT' ? 'text-down' : 'text-soft'
  return <span className={`${c} font-medium`}>{side === 'LONG' ? '▲ ' : side === 'SHORT' ? '▼ ' : ''}{side.replace('_', ' ')}</span>
}
/** Share of a limit that is in use. Amber from 70%, red from 100%, always with the numbers beside it. */
export function Meter({ label, value, max, text, plain }: { label: string; value: number; max: number; text: string; plain?: boolean }) {
  const r = max > 0 ? value / max : 0
  return (
    <div>
      <div className="num flex justify-between"><span className="text-soft">{label}</span><span>{text}</span></div>
      <div className="mt-1 h-1.5 overflow-hidden rounded bg-raised" role="meter" aria-label={label} aria-valuenow={value} aria-valuemin={0} aria-valuemax={max}>
        <div className={`h-full rounded ${plain ? 'bg-info' : r >= 1 ? 'bg-down' : r >= 0.7 ? 'bg-warn' : 'bg-info'}`} style={{ width: `${Math.min(100, r * 100)}%` }} />
      </div>
    </div>
  )
}
export function Table({ head, children, empty }: { head: string[]; children: ReactNode; empty?: string | false }) {
  return (
    <div className="overflow-auto">
      <table className="num w-full text-left whitespace-nowrap">
        <thead className="sticky top-0 bg-panel text-[11px] text-dim"><tr>{head.map((h, i) => <th key={i} className="px-2 py-1.5 font-normal">{h}</th>)}</tr></thead>
        <tbody className="[&>tr]:border-t [&>tr]:border-line/60 [&_td]:px-2 [&_td]:py-1.5">{children}</tbody>
      </table>
      {empty && <Empty>{empty}</Empty>}
    </div>
  )
}

import { X, type LucideIcon } from 'lucide-react'
import { useCallback, useEffect, useId, useRef, useState, type CSSProperties, type ReactNode } from 'react'
import { get } from '../lib/api'
import { useStore } from '../lib/store'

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

export function Section({ title, icon: Icon, right, children, className = '', body = 'p-3', style }: {
  title: string; icon?: LucideIcon; right?: ReactNode; children: ReactNode; className?: string; body?: string; style?: CSSProperties
}) {
  return (
    <section aria-label={title} style={style} className={`surface flex min-h-0 flex-col ${className}`}>
      <header className="flex min-h-10 shrink-0 items-center gap-2.5 px-3.5 pt-2 pb-1">
        {Icon && <span className="grid size-7 shrink-0 place-items-center rounded-full border border-info/70 bg-info/15"><Icon aria-hidden size={16} className="text-gold" /></span>}
        <h2 className="text-[16px] whitespace-nowrap">{title}</h2><div className="ml-auto flex min-w-0 items-center gap-2 overflow-hidden text-[12.5px] text-soft">{right}</div>
      </header>
      <div className={`min-h-0 flex-1 overflow-auto ${body}`}>{children}</div>
    </section>
  )
}
/** Segmented choice. */
export function Seg<T extends string | number>({ value, onChange, items, label }: { value: T; onChange: (v: T) => void; items: [T, string][]; label: string }) {
  return (
    <div role="group" aria-label={label} className="glass flex w-fit rounded text-[12px] whitespace-nowrap max-sm:flex-wrap">
      {items.map(([k, t]) => <button key={k} aria-pressed={value === k} onClick={() => onChange(k)} className={`rounded-[3px] px-1.5 py-0.5 sm:px-2 ${value === k ? 'bg-raised text-gold shadow-[inset_0_0_0_1px_var(--color-info)]' : 'text-soft hover:text-ink'}`}>{t}</button>)}
    </div>
  )
}
export const PERIODS: [number, string][] = [[1, '24h'], [7, '7d'], [30, '30d'], [90, '90d'], [0, 'All']]
export function Period() {
  const { days, set } = useStore()
  return <Seg label="Period" value={days} onChange={(v) => set({ days: v })} items={PERIODS} />
}

/** One explanation bubble for the whole page: any element with data-tip gets it on hover and on focus. */
export function Tips() {
  const [t, set] = useState<{ text: string; x: number; y: number; below: boolean } | null>(null)
  useEffect(() => {
    const show = (e: Event) => {
      const el = (e.target as Element | null)?.closest?.('[data-tip]')
      const text = el?.getAttribute('data-tip')
      if (!el || !text) return set(null)
      const r = el.getBoundingClientRect(), below = r.top < 120
      set({ text, x: Math.min(innerWidth - 140, Math.max(140, r.left + r.width / 2)), y: below ? r.bottom + 6 : r.top - 6, below })
    }
    const hide = () => set(null)
    document.addEventListener('pointerover', show); document.addEventListener('focusin', show)
    document.addEventListener('focusout', hide); document.addEventListener('scroll', hide, true)
    return () => { document.removeEventListener('pointerover', show); document.removeEventListener('focusin', show); document.removeEventListener('focusout', hide); document.removeEventListener('scroll', hide, true) }
  }, [])
  if (!t) return null
  return <div role="tooltip" className="pointer-events-none fixed z-[70] w-max max-w-[270px] rounded-md border border-edge bg-raised px-2.5 py-1.5 text-[12px] whitespace-pre-line text-ink shadow-xl" style={{ left: t.x, top: t.y, transform: `translate(-50%, ${t.below ? '0' : '-100%'})` }}>{t.text}</div>
}

/** Moves between values that were actually received. It never extrapolates and never starts from zero. */
export function Animated({ value, format }: { value: number | null | undefined; format: (x: number | null | undefined) => string }) {
  const el = useRef<HTMLSpanElement>(null), at = useRef<number | null>(null)
  useEffect(() => {
    const from = at.current
    if (!el.current) return
    if (value == null || from == null || from === value || matchMedia('(prefers-reduced-motion: reduce)').matches) { at.current = value ?? null; el.current.textContent = format(value); return }
    const t0 = performance.now()
    let id = 0
    const step = (t: number) => {
      const k = Math.min(1, (t - t0) / 450), v = k === 1 ? value : from + (value - from) * (1 - (1 - k) ** 3)
      at.current = v
      if (el.current) el.current.textContent = format(v)
      if (k < 1) id = requestAnimationFrame(step)
    }
    id = requestAnimationFrame(step)
    return () => cancelAnimationFrame(id)
  }, [value, format])
  return <span ref={el}>{format(at.current ?? value)}</span>
}

/** Recorded values as a small line. Fewer than two points draw nothing. */
export function Spark({ data, color = 'var(--color-info)', label, className = 'h-5' }: { data: (number | null | undefined)[]; color?: string; label: string; className?: string }) {
  const id = useId()
  const v = data.filter((x): x is number => x != null && isFinite(x))
  if (v.length < 2) return <div className={className} />
  const lo = Math.min(...v), hi = Math.max(...v), y = (x: number) => (hi === lo ? 10 : 18 - ((x - lo) / (hi - lo)) * 16)
  return (
    <svg viewBox="0 0 100 20" preserveAspectRatio="none" className={`w-full ${className}`} role="img" aria-label={label}>
      <linearGradient id={id} x2="0" y2="1"><stop stopColor={color} stopOpacity=".55" /><stop offset="1" stopColor={color} stopOpacity=".04" /></linearGradient>
      <polygon points={`0,20 ${v.map((x, i) => `${(i / (v.length - 1)) * 100},${y(x)}`).join(' ')} 100,20`} fill={`url(#${id})`} />
      <polyline points={v.map((x, i) => `${(i / (v.length - 1)) * 100},${y(x)}`).join(' ')} fill="none" stroke={color} strokeWidth="1.5" vectorEffect="non-scaling-stroke" strokeLinejoin="round" />
    </svg>
  )
}

/** Modal frame on the native dialog: focus stays inside and Escape closes it. */
export function Modal({ title, onClose, children, wide, locked }: { title: ReactNode; onClose: () => void; children: ReactNode; wide?: boolean; locked?: boolean }) {
  const ref = useRef<HTMLDialogElement>(null)
  useEffect(() => { ref.current?.showModal() }, [])
  return (
    <dialog ref={ref} aria-labelledby="dlg" onCancel={(e) => { e.preventDefault(); if (!locked) onClose() }} onClick={(e) => { if (e.target === ref.current && !locked) onClose() }}
      className={`surface solid m-auto max-h-[88vh] overflow-auto p-0 text-ink backdrop:bg-black/70 ${wide ? 'w-[min(60rem,95vw)]' : 'w-[min(28rem,93vw)]'}`}>
      <div className="p-5">
        <div className="mb-3 flex items-start justify-between gap-3"><h2 id="dlg" className="text-base">{title}</h2>
          <button disabled={locked} aria-label="Close dialog" onClick={onClose} className="text-soft hover:text-ink disabled:opacity-40"><X size={18} /></button></div>
        {children}
      </div>
    </dialog>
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
  return <span className={`${c} font-medium whitespace-nowrap`}>{side === 'LONG' ? '▲ ' : side === 'SHORT' ? '▼ ' : ''}{side.replace('_', ' ')}</span>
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
        <thead className="sticky top-0 z-[1] bg-panel text-[13px] text-soft"><tr>{head.map((h, i) => <th key={i} className="px-2 py-1.5 font-normal">{h}</th>)}</tr></thead>
        <tbody className="[&>tr]:border-t [&>tr]:border-line/60 [&_td]:px-2 [&_td]:py-1.5">{children}</tbody>
      </table>
      {empty && <Empty>{empty}</Empty>}
    </div>
  )
}

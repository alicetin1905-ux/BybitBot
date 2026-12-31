import { Radar } from 'lucide-react'
import { base, clock, num, words } from '../lib/format'
import { useStore } from '../lib/store'
import type { Setup } from '../lib/types'
import { Empty, Section, SideTag } from './ui'
import { say, tr } from '../lib/i18n'

const verdict = (s: Setup) => (s.ai?.status === 'ok' ? s.ai.decision : null)
const STATE: Record<string, string> = { ordered: 'text-up', 'in position': 'text-up', analyzing: 'text-ai', valid: 'text-info', wait: 'text-warn' }

export function Scanner({ style, className }: { style?: React.CSSProperties; className?: string }) {
  const { status, setups, select, selected, set } = useStore()
  const l = status?.lists ?? {}, p = status?.progress, share = p?.total ? p.analysed / p.total : 0
  const funnel: [string, number | undefined, string][] = [
    [tr('Discovered'), l.discovered, tr('Every USDT perpetual the exchange lists.')], [tr('Eligible'), l.eligible, tr('Passed the filters for status, age, turnover and spread.')],
    [tr('Analyzed'), p?.analysed, tr('Markets analysed in the current or latest scan.')], [tr('Setups'), l.setups, tr('Rule-based setups found in the latest scan.')], [tr('Above threshold'), l.ranked, tr('Setups whose score reaches the minimum.')]]
  const max = Math.max(1, l.discovered ?? 1), reasons = Object.entries(l.reject_reasons ?? {})
  const go = (f: 'long' | 'short' | 'top') => set({ filter: f, view: 'markets' })
  return (
    <Section title={tr('AI market scanner')} icon={Radar} style={style} className={className} right={p?.running ? <span className="text-info">{tr('Scanning')}</span> : p?.finished ? <span data-tip={tr('The latest scan took {0} s', p.duration_s)}>{clock(p.finished * 1000)}</span> : tr('Waiting for the first scan')}>
      <div className="h-1.5 overflow-hidden rounded bg-raised" role="progressbar" aria-label={tr('Scan progress')} aria-valuenow={p?.analysed ?? 0} aria-valuemin={0} aria-valuemax={p?.total ?? 0}><div className={`h-full rounded transition-[width] ${p?.running ? 'bg-info' : 'bg-edge'}`} style={{ width: `${share * 100}%` }} /></div>
      <dl className="mt-3 space-y-1.5">{funnel.map(([k, n, tip]) => (
        <div key={k} tabIndex={0} data-tip={tip} className="grid grid-cols-[6.5rem_1fr_2.4rem] items-center gap-2"><dt className="text-soft">{k}</dt><dd className="h-1.5 rounded bg-raised"><span className="block h-full rounded bg-info/80" style={{ width: `${((n ?? 0) / max) * 100}%` }} /></dd><dd className="num text-right">{n ?? '–'}</dd></div>))}
      </dl>
      <div className="mt-3 grid grid-cols-3 gap-2 text-center">
        {([['long', tr('Long'), l.long, 'text-up'], ['short', tr('Short'), l.short, 'text-down'], ['top', tr('Top ranked'), l.top?.length, 'text-gold']] as const).map(([f, t, n, c]) => (
          <button key={f} onClick={() => go(f)} className="rounded-md border border-line py-1.5 hover:border-edge hover:bg-raised"><div className={`num text-[17px] leading-5 ${c}`}>{n ?? '–'}</div><div className="text-[11px] text-soft">{t}</div></button>))}
      </div>
      <h3 className="mt-4 mb-1 text-[12px] text-soft">{tr('Opportunities, best first')}</h3>
      {!setups.length ? <Empty>{tr('No setups in the latest scan')}</Empty> : <ol className="space-y-1">{setups.slice(0, 12).map((s) => {
        const top = l.top?.includes(s.symbol), v = verdict(s)
        return (
          <li key={s.symbol + s.strategy}><button onClick={() => select(s.symbol)} aria-pressed={selected === s.symbol} className={`w-full rounded-md border px-2 py-1.5 text-left hover:bg-raised ${selected === s.symbol ? 'border-info/60 bg-raised' : top ? 'border-gold/40' : 'border-line'}`}>
            <span className="flex items-center gap-2"><b className="font-medium">{base(s.symbol)}</b><SideTag side={s.side} /><span className="num ml-auto" data-tip={tr('Setup score from 0 to 100. It ranks setups and is not a probability.')}>{num(s.score, 0)}</span></span>
            <span className="flex gap-2 text-[11px] text-soft"><span>{say(s.strategy)}</span>{v && <span>{tr('AI:')} {words(v).toLowerCase()}</span>}<span data-tip={say(s.detail) || undefined} className={`ml-auto truncate ${STATE[s.status] ?? 'text-dim'}`}>{say(s.status)}</span></span>
          </button></li>)
      })}</ol>}
      {reasons.length > 0 && <details className="mt-3"><summary className="cursor-pointer text-[12px] text-soft">{tr('Why markets were filtered out')}</summary>
        <ul className="num mt-1 space-y-0.5 text-[11px] text-soft">{reasons.map(([k, n]) => <li key={k} className="flex justify-between gap-2"><span>{say(k)}</span><span>{n}</span></li>)}</ul></details>}
    </Section>
  )
}

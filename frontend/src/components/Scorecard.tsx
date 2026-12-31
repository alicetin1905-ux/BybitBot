import { Scale } from 'lucide-react'
import { base, num, pct, signed, tone, when, words } from '../lib/format'
import { say, tr } from '../lib/i18n'
import { SideTag, Section, State, Table, usePoll } from './ui'

interface Fig { done: number; open: number; repeats: number; no_fill: number; wins?: number; total_r?: number; avg_r?: number; low?: number | null; high?: number | null }
type Key = 'ai_no' | 'ai_yes' | 'low_score' | 'other'
export interface Card {
  groups: Record<Key, Fig>; conclusion: 'early' | 'right' | 'wrong' | 'unclear'; enough: number; min_score: number; since: number | null
  recent: { symbol: string; side: string; strategy: string; bar: number; status: string; ai: string | null; confidence: number | null; group: Key; state: string; r: number | null; reason: string }[]
}
/** The sentence says no more than the numbers support. */
export function verdict(c: Card): [string, string] {
  const n = c.groups.ai_no
  if (c.conclusion === 'early') return [tr('Too early to say'), tr('{0} of {1} declined signals have an outcome. Below that number the result is mostly luck.', n.done, c.enough)]
  if (c.conclusion === 'right') return [tr('Declining was right so far'), tr('The declined signals would have lost {0}R on average.', num(Math.abs(n.avg_r!)))]
  if (c.conclusion === 'wrong') return [tr('The AI is too careful so far'), tr('The declined signals would have earned {0}R on average.', num(n.avg_r!))]
  return [tr('No clear difference'), tr('The declined signals would have made {0}R on average. That can be chance.', signed(n.avg_r!))]
}
const outcome = (x: Card['recent'][number]) => (x.state === 'OPEN' ? <span className="text-soft">{tr('still running')}</span> : x.state === 'NO_FILL' ? <span className="text-soft">{tr('would not have filled')}</span> : x.r == null ? '–'
  : <><span className={tone(x.r)}>{signed(x.r)}R</span> <span className="text-dim">{words(x.reason)}</span></>)

/** Was the AI right to decline? Followed on paper with the rules of the backtest, so it is an estimate and not a result. */
export function Scorecard() {
  const s = usePoll<Card>('/ai/scorecard', 60_000), c = s.data
  const rows: [Key, string][] = c ? [['ai_no', tr('Declined by the AI')], ['ai_yes', tr('Approved by the AI')], ['low_score', tr('Score below {0}, AI not asked', c.min_score)], ['other', tr('Not traded for another reason')]] : []
  const head = c && verdict(c)
  return (
    <Section title={tr('Was the AI right?')} icon={Scale} right={c?.since ? tr('signals since {0}', when(new Date(c.since).toISOString())) : undefined}>
      <State s={s} empty={c && !c.since ? tr('No signal has been followed yet. The first one appears about an hour after a scan finds a setup.') : undefined}>{c && head && <>
        <p data-conclusion={c.conclusion} className="text-[15px] font-medium">{head[0]}</p><p className="mb-2 text-soft">{head[1]}</p>
        <Table head={[tr('Signals'), tr('Finished'), tr('Won'), tr('Average R'), tr('Total R'), tr('Running')]}>{rows.map(([k, t]) => { const g = c.groups[k]; return (
          <tr key={k} data-group={k}><td className="font-sans">{t}</td><td>{g.done}</td><td>{g.done ? pct(g.wins! / g.done, 0) : '–'}</td><td className={tone(g.avg_r)}>{signed(g.avg_r)}{g.low != null && <span className="text-dim"> ({signed(g.low, 1)}{tr(' to ')}{signed(g.high, 1)})</span>}</td><td className={tone(g.total_r)}>{signed(g.total_r, 1)}</td><td>{g.open}</td></tr>) })}</Table>
        <p className="mt-2 text-[12px] text-dim">{tr('Simulated with the exit rules, fees and slippage of the backtest, for signals the bot did not trade too. 1R is the planned loss at the stop. In brackets: the range that probably holds the true average. This never changes a decision.')}</p>
        {c.recent.length > 0 && <details className="mt-2"><summary className="cursor-pointer text-soft">{tr('Signals the AI judged')}</summary>
          <Table head={[tr('Time'), tr('Market'), tr('Proposed'), 'AI', tr('What would have happened')]}>{c.recent.map((x) => <tr key={`${x.symbol}${x.strategy}${x.side}${x.bar}`}><td>{when(new Date(x.bar).toISOString())}</td><td className="font-sans">{base(x.symbol)} <span className="text-dim">{say(x.strategy)}</span></td><td><SideTag side={x.side} /></td><td><SideTag side={x.ai} /> <span className="text-dim">{pct(x.confidence, 0)}</span></td><td>{outcome(x)}</td></tr>)}</Table></details>}
      </>}</State>
    </Section>
  )
}

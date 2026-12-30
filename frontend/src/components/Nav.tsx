import { BookOpen, BrainCircuit, ChartNoAxesCombined, ChartPie, Cuboid, FlaskConical, House, Search, Settings, ShieldAlert, Terminal, type LucideIcon } from 'lucide-react'
import { Watcher } from '../art/Art'
import { trading } from '../lib/health'
import { useStore, type View } from '../lib/store'

const ITEMS: [View, string, LucideIcon][] = [['command', 'Dashboard', House], ['markets', 'Market scanner', Search], ['universe', '3D universe', Cuboid], ['ai', 'AI intelligence', BrainCircuit], ['positions', 'Portfolio', ChartPie], ['risk', 'Risk', ShieldAlert], ['performance', 'Performance', ChartNoAxesCombined], ['journal', 'Trade journal', BookOpen], ['lab', 'Strategy lab', FlaskConical], ['activity', 'Activity', Terminal], ['settings', 'Settings', Settings]]
export const accountName = (s: { environment: string; simulator?: boolean } | null) => (!s ? '–' : s.environment === 'PAPER' ? 'Paper' : s.simulator ? 'Simulator' : 'Demo')
const DOT = { ok: 'bg-up', warn: 'bg-warn', bad: 'bg-down', off: 'bg-dim', unknown: 'bg-dim' }

/** A rail on wide screens, a scrolling row above the content on small ones. */
export function Nav() {
  const { view, set, status, conn } = useStore(), t = trading(status, conn)
  return (
    <nav aria-label="Views" className="flex shrink-0 gap-1 overflow-x-auto px-2 py-1 lg:w-[176px] lg:flex-col lg:gap-0.5 lg:overflow-hidden lg:py-2 lg:pr-0 lg:pl-1.5">
      <div className="flex gap-1 lg:min-h-0 lg:flex-col lg:gap-0.5 lg:overflow-y-auto">
        {ITEMS.map(([k, text, Icon]) => (
          <button key={k} aria-current={view === k ? 'page' : undefined} onClick={() => set({ view: k })} className={`flex shrink-0 items-center gap-2 px-3 py-2 text-[14px] whitespace-nowrap lg:gap-3 lg:px-3.5 lg:text-[15px] ${view === k ? 'surface-hot text-ink' : 'border border-transparent text-soft hover:text-gold'}`}>
            <Icon size={19} aria-hidden className={view === k ? 'text-gold' : ''} />{text}
          </button>))}
      </div>
      <div className="mt-2 shrink-0 px-3 py-2 surface-off max-lg:hidden" data-tip={t.detail || undefined}>
        <div className="text-[12px] text-soft">Trading mode</div>
        <div className="flex items-center gap-2 text-[14px]"><span className={`size-2.5 rounded-full ${DOT[t.level]}`} />{accountName(status)}, {t.text.toLowerCase()}</div>
      </div>
      <Watcher className="mt-1 min-h-0 w-full flex-1 [mask-image:linear-gradient(transparent,#000_30%)] max-lg:hidden" />
    </nav>
  )
}

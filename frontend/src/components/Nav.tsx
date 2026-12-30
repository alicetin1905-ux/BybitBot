import { BookOpen, BrainCircuit, ChartNoAxesCombined, FlaskConical, Layers, LayoutDashboard, ShieldAlert, TableProperties, type LucideIcon } from 'lucide-react'
import { useStore, type View } from '../lib/store'

const ITEMS: [View, string, LucideIcon][] = [['command', 'Command', LayoutDashboard], ['markets', 'Markets', TableProperties], ['positions', 'Positions', Layers], ['ai', 'AI', BrainCircuit], ['risk', 'Risk', ShieldAlert], ['performance', 'Performance', ChartNoAxesCombined], ['journal', 'Journal', BookOpen], ['lab', 'Strategy lab', FlaskConical]]
/** A rail on wide screens, a scrolling row above the content on small ones. */
export function Nav() {
  const { view, set } = useStore()
  return (
    <nav aria-label="Views" className="flex shrink-0 gap-1 overflow-x-auto border-b border-line bg-panel/80 px-2 py-1 lg:w-[76px] lg:flex-col lg:overflow-y-auto lg:border-r lg:border-b-0 lg:px-1.5 lg:py-2">
      {ITEMS.map(([k, t, Icon]) => (
        <button key={k} aria-current={view === k ? 'page' : undefined} onClick={() => set({ view: k })} className={`flex shrink-0 items-center gap-1.5 rounded-md px-2.5 py-1.5 text-[12px] whitespace-nowrap lg:flex-col lg:gap-1 lg:px-0 lg:py-2 lg:text-[10.5px] ${view === k ? 'bg-raised text-ink shadow-[inset_0_0_0_1px_var(--color-edge)]' : 'text-soft hover:text-ink'}`}>
          <Icon size={17} aria-hidden className={view === k ? 'text-info' : ''} />{t}
        </button>))}
    </nav>
  )
}

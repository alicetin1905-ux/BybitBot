import { useStore, type View } from '../lib/store'

const ITEMS: [View, string][] = [['command', 'Dashboard'], ['markets', 'Market scanner'], ['universe', '3D universe'], ['ai', 'AI intelligence'], ['positions', 'Portfolio'], ['risk', 'Risk'], ['performance', 'Performance'], ['journal', 'Trade journal'], ['lab', 'Strategy lab'], ['activity', 'Activity'], ['settings', 'Settings']]
export const accountName = (s: { environment: string; simulator?: boolean } | null) => (!s ? '–' : s.environment === 'PAPER' ? 'Paper' : s.simulator ? 'Simulator' : 'Demo')

/** One row of views. It scrolls sideways where it does not fit. */
export function Nav() {
  const { view, set } = useStore()
  return (
    <nav aria-label="Views" className="flex min-w-0 flex-1 self-stretch overflow-x-auto [scrollbar-width:none] max-lg:order-last max-lg:w-full max-lg:flex-none">
      {ITEMS.map(([k, text]) => (
        <button key={k} aria-current={view === k ? 'page' : undefined} onClick={() => set({ view: k })} className={`relative shrink-0 px-2 py-2.5 text-[13px] whitespace-nowrap 2xl:px-3 2xl:text-[14px] ${view === k ? 'font-medium text-gold after:absolute after:inset-x-2 after:bottom-0 after:h-0.5 after:rounded after:bg-info' : 'text-soft hover:text-ink'}`}>{text}</button>))}
    </nav>
  )
}

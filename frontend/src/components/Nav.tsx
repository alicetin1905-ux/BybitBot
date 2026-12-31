import { useStore, type View } from '../lib/store'
import { tr } from '../lib/i18n'

const ITEMS: [View, string][] = [['command', tr('Dashboard')], ['markets', tr('Market scanner')], ['universe', tr('3D universe')], ['ai', tr('AI intelligence')], ['positions', tr('Portfolio')], ['risk', tr('Risk')], ['performance', tr('Performance')], ['journal', tr('Trade journal')], ['lab', tr('Strategy lab')], ['activity', tr('Activity')], ['settings', tr('Settings')]]
export const accountName = (s: { environment: string; simulator?: boolean } | null) => (!s ? '–' : s.environment === 'PAPER' ? tr('Paper') : s.simulator ? tr('Simulator') : tr('Demo'))

/** One row of views. It scrolls sideways where it does not fit. */
export function Nav() {
  const { view, set } = useStore()
  return (
    <nav aria-label={tr('Views')} className="flex min-w-0 flex-1 self-stretch overflow-x-auto [scrollbar-width:none] max-lg:order-last max-lg:w-full max-lg:flex-none">
      {ITEMS.map(([k, text]) => (
        <button key={k} aria-current={view === k ? 'page' : undefined} onClick={() => set({ view: k })} className={`relative shrink-0 px-2 py-2.5 text-[13px] whitespace-nowrap 2xl:px-3 2xl:text-[14px] ${view === k ? 'font-medium text-gold after:absolute after:inset-x-2 after:bottom-0 after:h-0.5 after:rounded after:bg-info' : 'text-soft hover:text-ink'}`}>{text}</button>))}
    </nav>
  )
}

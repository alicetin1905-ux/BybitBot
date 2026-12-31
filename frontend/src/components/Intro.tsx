import { motion } from 'framer-motion'
import { Check, LoaderCircle } from 'lucide-react'
import { useEffect, useState } from 'react'
import { Logo } from '../art/Art'
import { intro, openIntro } from '../lib/intro'
import { useStore } from '../lib/store'
import { accountName } from './Nav'
import { tr } from '../lib/i18n'

const GAP = 320, LEAST = 1900, MOST = 3400 // ms between two steps, shortest and longest showing
/**
 * Covers the page while it loads. A step gets its tick only when that part has really arrived. It opens as soon as everything is there,
 * at the latest after a few seconds, and at once on a click or a key: the controls below must never have to wait for a picture.
 */
export function Intro() {
  const [on, setOn] = useState(intro.covering), [leaving, setLeaving] = useState(false), [t, setT] = useState(0)
  const conn = useStore((s) => s.conn), status = useStore((s) => s.status), funds = useStore((s) => s.account.equity != null), count = useStore((s) => s.markets.size); useStore((s) => s.version)
  const real: [string, boolean][] = [[tr('Connection to the backend'), conn === 'live'], [status ? tr('{0} account', accountName(status)) : tr('Account'), funds], [count ? tr('{0} {1} markets', count, status?.simulator ? tr('simulated') : tr('Bybit')) : tr('Markets'), count > 0], [tr('Trading engine'), !!status?.ready]]
  const shown = real.map(([, ok], i) => ok && t >= (i + 1) * GAP), all = shown.every(Boolean)
  useEffect(() => { if (!on) return; const t0 = performance.now(), i = setInterval(() => setT(performance.now() - t0), 80); return () => clearInterval(i) }, [on])
  useEffect(() => { if (on && !leaving && ((all && t >= LEAST) || t >= MOST)) setLeaving(true) }, [on, leaving, all, t])
  useEffect(() => {
    if (!on) return
    const skip = () => setLeaving(true)
    addEventListener('keydown', skip); return () => removeEventListener('keydown', skip)
  }, [on])
  useEffect(() => { if (!leaving) return; openIntro(); const i = setTimeout(() => setOn(false), 750); return () => clearTimeout(i) }, [leaving])
  if (!on) return null
  const half = (up: boolean) => <motion.div className={`absolute inset-x-0 h-1/2 bg-bg ${up ? 'top-0 border-b' : 'bottom-0 border-t'} ${leaving ? 'border-info/60' : 'border-transparent'}`} animate={{ y: leaving ? (up ? '-101%' : '101%') : 0 }} transition={{ duration: 0.7, ease: [0.7, 0, 0.2, 1] }} />
  return (
    <div data-intro aria-hidden onPointerDown={() => setLeaving(true)} className={`fixed inset-0 z-[60] overflow-hidden ${leaving ? 'pointer-events-none' : ''}`}>
      {half(true)}{half(false)}
      <motion.div className="absolute inset-0" animate={{ opacity: leaving ? 0 : 1 }} transition={{ duration: 0.25 }}>
        <svg viewBox="0 0 1600 240" preserveAspectRatio="xMidYMid slice" className="absolute top-1/2 left-0 h-60 w-full -translate-y-1/2">
          <path d={LINE} fill="none" stroke="var(--color-line)" strokeWidth="2" />
          <motion.path d={LINE} fill="none" stroke="var(--color-info)" strokeWidth="3" strokeLinejoin="round" initial={{ pathLength: 0 }} animate={{ pathLength: 1 }} transition={{ duration: 1.7, ease: [0.5, 0, 0.3, 1] }} />
        </svg>
        <motion.div className="absolute inset-x-0 bottom-[calc(50%+130px)] flex items-center justify-center gap-4" initial={{ opacity: 0, y: 14 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.6 }}>
          <Logo size={56} /><span className="text-[34px] font-semibold tracking-tight">{tr('BTC IMPULSE')}</span></motion.div>
        <ul className="absolute top-[calc(50%+130px)] left-1/2 w-max -translate-x-1/2 space-y-1.5 text-[14px]">
          {real.map(([name], i) => <li key={i} className={`flex items-center gap-2.5 ${shown[i] ? 'text-ink' : 'text-dim'}`}>{shown[i] ? <Check size={16} className="text-up" /> : <LoaderCircle size={16} className="animate-spin" />}{name}</li>)}
        </ul>
      </motion.div>
    </div>
  )
}
const LINE = 'M0 120H560l36-14 30 26 34-12h40l44-92 62 176 46-110 26 26h60l36-16 30 16h596'

import { useLogos } from '../lib/logos'
const SIGN = 'M-26-44H12C52-44 52-4 14-2C60 0 58 44 14 44H-26M-14-44V44M-14-2H14M-6-44V-62M14-44V-62M-6 44V62M14 44V62'
/** Our own mark: a price impulse between a wall of bids and a wall of asks. */
export function Logo({ size = 34 }: { size?: number }) {
  return <svg aria-hidden width={size} height={size} viewBox="0 0 48 48"><rect width="48" height="48" rx="11" fill="#f7a600" /><g fill="none" stroke="#0a0b0d" strokeWidth="4.200" strokeLinecap="round" strokeLinejoin="round"><path d="M7 28h8l5-15 8 24 5-13h8" /></g></svg>
}
const hue = (s: string) => { let h = 0; for (const c of s) h = (h * 31 + c.charCodeAt(0)) % 360; return h }
/** Round badge for a market: its logo, or its first letter on a colour of its own. */
export function Coin({ name, size = 22 }: { name: string; size?: number }) {
  const btc = name === 'BTC', logo = useLogos((s) => s.logos[`${name}USDT`])
  if (logo) return <img alt="" data-logo={name} src={logo.src} width={size} height={size} className="shrink-0 rounded-full object-cover" style={{ width: size, height: size, background: logo.bg }} />
  return <svg aria-hidden width={size} height={size} viewBox="0 0 32 32" className="shrink-0"><circle cx="16" cy="16" r="15" fill={btc ? '#f7931a' : `hsl(${hue(name)} 42% 36%)`} />
    {btc ? <g transform="translate(16 16) rotate(12) scale(.145)"><path d={SIGN} fill="none" stroke="#fff" strokeWidth="17" /></g> : <text x="16" y="21.500" textAnchor="middle" fill="#fff" style={{ font: '600 15px var(--font-sans)' }}>{name[0]}</text>}</svg>
}

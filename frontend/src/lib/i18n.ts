import { NL, NL_ENGINE, NL_RULES } from './nl'

/** The language of the dashboard. English is the source text and also the key, so a missing translation still shows something true. */
export type Lang = 'nl' | 'en'
const read = (): Lang => { try { return localStorage.getItem('lang') === 'en' ? 'en' : 'nl' } catch { return 'en' } }
export const lang: Lang = typeof localStorage === 'undefined' ? 'en' : read()
if (typeof document !== 'undefined') document.documentElement.lang = lang
export function setLang(l: Lang) { localStorage.setItem('lang', l); location.reload() }

const fill = (s: string, a: unknown[]) => (a.length ? s.replace(/\{(\d)\}/g, (_, i) => String(a[+i])) : s)
export const tr = (key: string, ...a: unknown[]) => fill(lang === 'nl' ? NL[key] ?? key : key, a)

/** Text that the engine wrote: fixed words, or a sentence with values in it. Unknown text stays as it is. */
export function say(text: string | null | undefined, l: Lang = lang): string {
  if (!text || l === 'en') return text ?? ''
  const t = text.trim(), hit = NL_ENGINE[t] ?? NL_ENGINE[t.toLowerCase()]
  if (hit) return hit
  for (const [re, to] of NL_RULES) { const m = re.exec(t); if (m) return typeof to === 'string' ? fill(to, m.slice(1)) : to(m, (x) => say(x, l)) }
  return text
}

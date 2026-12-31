import { create } from 'zustand'
import { get } from './api'

/** Coin logos, fetched once for the whole page. A market without one keeps its letter or ticker. */
export interface Logo { src: string; bg: string; img: HTMLImageElement }
export const useLogos = create<{ logos: Record<string, Logo> }>(() => ({ logos: {} }))
export const DARK = '#1c1e24'

/** Background for the transparent parts: light behind a dark logo, dark behind any other. */
export function plate(d: Uint8ClampedArray): string {
  let light = 0, n = 0
  for (let i = 0; i < d.length; i += 4) if (d[i + 3] > 128) { light += 0.2126 * d[i] + 0.7152 * d[i + 1] + 0.0722 * d[i + 2]; n++ }
  return n && light / n < 60 ? '#e8eaee' : DARK
}

let timer = 0
/** Logos arrive in the background after the bot starts; later on this only notices new markets. */
export async function loadLogos(): Promise<void> {
  clearTimeout(timer)
  let wait = 20_000
  try {
    const d = await get<{ complete: boolean; logos: Record<string, string> }>('/market/logos'), old = useLogos.getState().logos
    if (d.complete) wait = 1_800_000
    const probe = document.createElement('canvas'); probe.width = probe.height = 16
    const p = probe.getContext('2d', { willReadFrequently: true })!, out: Record<string, Logo> = {}
    let fresh = false
    for (const [s, src] of Object.entries(d.logos)) {
      if (old[s]?.src === src) { out[s] = old[s]; continue }
      const img = new Image(); img.src = src
      try { await img.decode() } catch { continue }
      p.clearRect(0, 0, 16, 16); p.drawImage(img, 0, 0, 16, 16)
      out[s] = { src, img, bg: plate(p.getImageData(0, 0, 16, 16).data) }; fresh = true
    }
    if (fresh || Object.keys(out).length !== Object.keys(old).length) useLogos.setState({ logos: out })
  } catch { /* letters stay */ }
  timer = window.setTimeout(() => void loadLogos(), wait)
}
export const stopLogos = () => clearTimeout(timer)

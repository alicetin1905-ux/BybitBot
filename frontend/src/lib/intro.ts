import { calm } from '../three/layout'

/** Start animation: once per page load, never when the system asks for less motion. The 3D scene grows from the moment the curtain opens. */
export const intro = { covering: !calm(), openedAt: -1e9 }
export const openIntro = () => { if (intro.covering) { intro.covering = false; intro.openedAt = performance.now() } }
/** 0 to 1 since the opening, starting `delay` ms later. */
export function risen(now: number, delay = 0, ms = 1100): number {
  if (intro.covering) return 0
  const k = Math.min(1, Math.max(0, (now - intro.openedAt - delay) / ms))
  return 1 - (1 - k) ** 3
}
export const rising = (now: number) => intro.covering || now - intro.openedAt < 2600

import * as THREE from 'three'
import { get } from '../lib/api'
import { base } from '../lib/format'

/** All logos in one picture, so that every market is drawn in a single call. */
export const SIDE = 32
const CELL = 64, ROOM = SIDE * SIDE, DARK = '#1c1e24'

/** Which place each symbol has. A place is reused only after its symbol has left the list. */
export function assign(taken: Map<string, number>, symbols: string[], room = ROOM): string[] {
  const now = new Set(symbols), fresh = symbols.filter((s) => !taken.has(s))
  if (taken.size + fresh.length > room) for (const s of [...taken.keys()]) if (!now.has(s)) taken.delete(s)
  const used = new Set(taken.values())
  let i = 0
  for (const s of fresh) { while (used.has(i)) i++; if (i >= room) throw new Error('too many markets'); taken.set(s, i++) }
  return fresh
}

let known: Record<string, string> = {} // kept between views, so that a logo is fetched once per page
export class Atlas {
  texture: THREE.CanvasTexture
  private g: CanvasRenderingContext2D
  private at = new Map<string, number>()
  private timer = 0
  private on = false

  constructor() {
    const c = document.createElement('canvas'); c.width = c.height = SIDE * CELL
    this.g = c.getContext('2d')!
    this.texture = new THREE.CanvasTexture(c)
    this.texture.colorSpace = THREE.SRGBColorSpace; this.texture.flipY = false; this.texture.anisotropy = 4
  }

  open() { this.on = true; void this.load() }
  close() { this.on = false; clearTimeout(this.timer); this.texture.dispose() }

  place(symbols: string[]): number[] {
    const fresh = assign(this.at, symbols)
    if (fresh.length) { for (const s of fresh) this.ticker(s); this.texture.needsUpdate = true; void this.draw(fresh) }
    return symbols.map((s) => this.at.get(s)!)
  }

  /** Logos arrive in the background after the bot starts; later on this only notices new markets. */
  private async load() {
    let wait = 20_000
    try {
      const d = await get<{ complete: boolean; logos: Record<string, string> }>('/market/logos')
      const fresh = Object.keys(d.logos).filter((s) => known[s] !== d.logos[s])
      if (d.complete) wait = 1_800_000
      known = d.logos
      await this.draw(fresh)
    } catch { /* tickers stay */ }
    if (this.on) this.timer = window.setTimeout(() => void this.load(), wait)
  }

  private cell(s: string): [number, number] { const i = this.at.get(s)!; return [(i % SIDE) * CELL, Math.floor(i / SIDE) * CELL] }

  /** The name of the coin, for a market without a logo. */
  private ticker(s: string) {
    const [x, y] = this.cell(s), t = base(s).replace(/^10{3,}/, '').slice(0, 5), g = this.g
    g.fillStyle = DARK; g.fillRect(x, y, CELL, CELL)
    g.fillStyle = '#f3f4f6'; g.textAlign = 'center'; g.textBaseline = 'middle'
    g.font = `600 ${t.length > 4 ? 16 : t.length > 3 ? 19 : t.length > 2 ? 23 : 28}px 'IBM Plex Sans Variable', sans-serif`
    g.fillText(t, x + CELL / 2, y + CELL / 2 + 1)
  }

  private async draw(symbols: string[]) {
    const todo = symbols.filter((s) => this.at.has(s) && known[s])
    if (!todo.length) return
    const got = await Promise.all(todo.map(async (s) => { const im = new Image(); im.src = known[s]; try { await im.decode(); return [s, im] as const } catch { return null } }))
    const probe = document.createElement('canvas'); probe.width = probe.height = 16
    const p = probe.getContext('2d', { willReadFrequently: true })!
    for (const x of got) {
      if (!x || !this.at.has(x[0])) continue // it may have left the list meanwhile
      const [px, py] = this.cell(x[0])
      p.clearRect(0, 0, 16, 16); p.drawImage(x[1], 0, 0, 16, 16)
      this.g.fillStyle = plate(p.getImageData(0, 0, 16, 16).data); this.g.fillRect(px, py, CELL, CELL)
      this.g.imageSmoothingQuality = 'high'; this.g.drawImage(x[1], px + 1, py + 1, CELL - 2, CELL - 2)
    }
    this.texture.needsUpdate = true
  }
}

/** Background for the transparent parts: light behind a dark logo, dark behind any other. */
export function plate(d: Uint8ClampedArray): string {
  let light = 0, n = 0
  for (let i = 0; i < d.length; i += 4) if (d[i + 3] > 128) { light += 0.2126 * d[i] + 0.7152 * d[i + 1] + 0.0722 * d[i + 2]; n++ }
  return n && light / n < 60 ? '#e8eaee' : DARK
}

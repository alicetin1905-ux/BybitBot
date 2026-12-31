import * as THREE from 'three'
import { base } from '../lib/format'
import { DARK, useLogos, type Logo } from '../lib/logos'

/** All logos in one picture, so that every market is drawn in a single call. */
export const SIDE = 32
const CELL = 64, ROOM = SIDE * SIDE

/** Which place each symbol has. A place is reused only after its symbol has left the list. */
export function assign(taken: Map<string, number>, symbols: string[], room = ROOM): string[] {
  const now = new Set(symbols), fresh = symbols.filter((s) => !taken.has(s))
  if (taken.size + fresh.length > room) for (const s of [...taken.keys()]) if (!now.has(s)) taken.delete(s)
  const used = new Set(taken.values())
  let i = 0
  for (const s of fresh) { while (used.has(i)) i++; if (i >= room) throw new Error('too many markets'); taken.set(s, i++) }
  return fresh
}

export class Atlas {
  texture: THREE.CanvasTexture
  private g: CanvasRenderingContext2D
  private at = new Map<string, number>()
  private shown: Record<string, Logo> = {}
  private off = () => {}

  constructor() {
    const c = document.createElement('canvas'); c.width = c.height = SIDE * CELL
    this.g = c.getContext('2d')!
    this.texture = new THREE.CanvasTexture(c)
    this.texture.colorSpace = THREE.SRGBColorSpace; this.texture.flipY = false; this.texture.anisotropy = 4
  }

  open() { this.fill(); this.off = useLogos.subscribe(() => this.fill()) }
  close() { this.off(); this.texture.dispose() }
  private fill() {
    const now = useLogos.getState().logos, fresh = Object.keys(now).filter((s) => this.shown[s] !== now[s])
    this.shown = now
    this.draw(fresh)
  }

  place(symbols: string[]): number[] {
    const fresh = assign(this.at, symbols)
    if (fresh.length) { for (const s of fresh) this.ticker(s); this.texture.needsUpdate = true; this.draw(fresh) }
    return symbols.map((s) => this.at.get(s)!)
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

  private draw(symbols: string[]) {
    const all = useLogos.getState().logos, todo = symbols.filter((s) => this.at.has(s) && all[s])
    for (const s of todo) {
      const [x, y] = this.cell(s)
      this.g.fillStyle = all[s].bg; this.g.fillRect(x, y, CELL, CELL)
      this.g.imageSmoothingQuality = 'high'; this.g.drawImage(all[s].img, x + 1, y + 1, CELL - 2, CELL - 2)
    }
    if (todo.length) this.texture.needsUpdate = true
  }
}

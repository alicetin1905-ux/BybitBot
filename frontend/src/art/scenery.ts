/** Scenery drawn by code. It carries no information and never moves. */
type G = CanvasRenderingContext2D
export function random(seed: number) { let a = seed; return () => { a = (a + 0x6d2b79f5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296 } }

function sky(g: G, w: number, h: number, horizon: number, r: () => number) {
  const s = g.createLinearGradient(0, 0, 0, horizon)
  s.addColorStop(0, '#120d16'); s.addColorStop(0.45, '#2c1a1f'); s.addColorStop(0.78, '#713613'); s.addColorStop(1, '#e07a1c')
  g.fillStyle = s; g.fillRect(0, 0, w, h)
  for (let i = 0; i < 26; i++) { // cloud banks, lit from below
    const x = r() * w, y = horizon * (0.12 + 0.75 * r()), a = w * (0.1 + 0.22 * r()), b = h * (0.008 + 0.022 * r())
    const c = g.createRadialGradient(0, 0, 0, 0, 0, 1); c.addColorStop(0, y > horizon * 0.55 ? 'rgba(255,150,60,.16)' : 'rgba(95,65,80,.22)'); c.addColorStop(1, 'rgba(0,0,0,0)')
    g.save(); g.translate(x, y); g.scale(a, b); g.fillStyle = c; g.beginPath(); g.arc(0, 0, 1, 0, 7); g.fill(); g.restore()
  }
}
function city(g: G, w: number, horizon: number, size: number, r: () => number) {
  const layers: [string, number, number, number][] = [['#5a2b12', 0.34, 0.5, 0.1], ['#2e170d', 0.55, 0.75, 0.3], ['#120a07', 0.5, 1, 0.5]]
  for (const [color, low, high, lit] of layers) {
    for (let x = -size * 0.1; x < w;) {
      const bw = size * (0.07 + 0.11 * r()), bh = size * (low + (high - low) * r() ** 2), y = horizon - bh
      g.fillStyle = color; g.fillRect(x, y, bw, bh + size)
      const kind = r()
      if (kind < 0.25) { g.beginPath(); g.moveTo(x + bw * 0.2, y); g.lineTo(x + bw / 2, y - bw * 0.9); g.lineTo(x + bw * 0.8, y); g.fill(); g.fillRect(x + bw / 2 - 0.6, y - bw * 1.7, 1.2, bw) }
      else if (kind < 0.5) { g.fillRect(x + bw * 0.22, y - bw * 0.3, bw * 0.56, bw * 0.4); g.fillRect(x + bw * 0.48, y - bw * 0.8, 1.2, bw * 0.6) }
      const px = Math.max(1.3, size / 190), sx = px * 2.5, sy = px * 3.2
      for (let wx = x + sx * 0.7; wx < x + bw - px * 1.4; wx += sx) for (let wy = y + sy; wy < horizon + size * 0.2; wy += sy) if (r() < lit * 0.55) { g.fillStyle = `rgba(255,${150 + Math.floor(r() * 60)},${60 + Math.floor(r() * 50)},${0.25 + r() * 0.65})`; g.fillRect(wx, wy, px, px * 1.5) }
      x += bw * (0.75 + 0.5 * r())
    }
  }
}
const glowLine = (g: G, pts: number[][], width = 1.6, color = '#ffa23a') => {
  g.beginPath(); pts.forEach(([x, y], i) => (i ? g.lineTo(x, y) : g.moveTo(x, y)))
  g.save(); g.strokeStyle = color; g.shadowColor = '#ff8a14'; g.shadowBlur = 12; g.lineWidth = width; g.stroke(); g.stroke(); g.restore()
}
const poly = (g: G, pts: number[][], fill: string | CanvasGradient) => { g.fillStyle = fill; g.beginPath(); pts.forEach(([x, y], i) => (i ? g.lineTo(x, y) : g.moveTo(x, y))); g.fill() }

/** Control room at dusk with a panorama window. `cx` is the middle of the platform. */
export function drawRoom(g: G, w: number, h: number) {
  const r = random(11), hz = h * 0.66, cx = w / 2
  sky(g, w, h, hz, r); city(g, w, hz, h * 0.5, r)
  const f = g.createLinearGradient(0, hz, 0, h); f.addColorStop(0, '#2a160a'); f.addColorStop(0.12, '#120b07'); f.addColorStop(1, '#050302')
  g.fillStyle = f; g.fillRect(0, hz, w, h - hz)
  for (let i = -9; i <= 9; i++) glowLine(g, [[cx + i * w * 0.045, hz + h * 0.03], [cx + i * w * 0.2, h]], 0.5, `rgba(255,150,50,${i % 3 ? 0.1 : 0.4})`)
  for (const k of [0.09, 0.18, 0.31]) glowLine(g, [[0, hz + h * k], [w, hz + h * k]], 0.5, 'rgba(255,150,50,.13)')
  const light = g.createRadialGradient(cx, h * 0.86, 0, cx, h * 0.86, w * 0.42); light.addColorStop(0, 'rgba(255,140,40,.5)'); light.addColorStop(1, 'rgba(255,140,40,0)'); g.fillStyle = light; g.fillRect(0, hz, w, h - hz)
  poly(g, [[0, hz - h * 0.02], [w, hz - h * 0.02], [w, hz + h * 0.035], [0, hz + h * 0.035]], '#0b0705'); glowLine(g, [[0, hz + h * 0.035], [w, hz + h * 0.035]], 1.2)
  for (const s of [-1, 1]) { // window struts lean towards the middle
    const X = (k: number) => cx + s * w * k
    poly(g, [[X(0.2), 0], [X(0.225), 0], [X(0.285), hz], [X(0.255), hz]], '#0a0706'); glowLine(g, [[X(0.2), 0], [X(0.255), hz]], 0.9, 'rgba(255,162,58,.7)')
    poly(g, [[X(0.4), 0], [X(0.44), 0], [X(0.5), hz], [X(0.455), hz]], '#090605'); glowLine(g, [[X(0.4), 0], [X(0.455), hz]], 1.4)
    poly(g, [[X(0.31), hz - h * 0.07], [X(0.5), hz - h * 0.09], [X(0.5), h * 0.86], [X(0.36), h * 0.8]], '#0d0806'); glowLine(g, [[X(0.31), hz - h * 0.07], [X(0.5), hz - h * 0.09]], 1.2); glowLine(g, [[X(0.36), h * 0.8], [X(0.5), h * 0.86]], 1.2)
  }
  poly(g, [[0, 0], [w, 0], [w, h * 0.1], [cx + w * 0.3, h * 0.055], [cx - w * 0.3, h * 0.055], [0, h * 0.1]], '#080504'); glowLine(g, [[0, h * 0.1], [cx - w * 0.3, h * 0.055], [cx + w * 0.3, h * 0.055], [w, h * 0.1]], 1.6)
  for (const [rx, a] of [[0.2, 0.9], [0.15, 0.6], [0.07, 1]]) { g.save(); g.strokeStyle = `rgba(255,170,80,${a})`; g.shadowColor = '#ff8a14'; g.shadowBlur = 14; g.lineWidth = 2; g.fillStyle = 'rgba(8,5,4,.5)'; g.beginPath(); g.ellipse(cx, h * 0.06, w * rx, h * 0.085 * (rx / 0.2), 0, 0, 7); g.fill(); g.stroke(); g.restore() }
  g.globalCompositeOperation = 'destination-in' // fades out towards the panels
  for (const [x0, x1] of [[0, w * 0.05], [w, w * 0.95]]) { const e = g.createLinearGradient(x0, 0, x1, 0); e.addColorStop(0, 'rgba(0,0,0,0)'); e.addColorStop(1, '#000'); g.fillStyle = e; g.fillRect(0, 0, w, h) }
  const b = g.createLinearGradient(0, h * 0.86, 0, h); b.addColorStop(0, '#000'); b.addColorStop(1, 'rgba(0,0,0,0)'); g.fillStyle = b; g.fillRect(0, 0, w, h)
  g.globalCompositeOperation = 'source-over'
}

/** Hooded figure in front of the city, under the navigation. */
export function drawWatcher(g: G, w: number, h: number) {
  const r = random(5), hz = h - Math.min(h, w * 1.1) * 0.28; sky(g, w, h, hz, r); city(g, w, hz, Math.min(h, w * 1.1) * 0.42, r)
  g.fillStyle = '#080504'; g.fillRect(0, hz, w, h - hz); glowLine(g, [[0, hz + 6], [w, hz + 6]], 1)
  const s = Math.min(h / 200, w / 185), x = (v: number) => w * 0.5 + (v - 100) * s, y = (v: number) => h + (v - 200) * s, cloth = g.createLinearGradient(x(40), 0, x(160), 0)
  cloth.addColorStop(0, '#050302'); cloth.addColorStop(0.5, '#120c09'); cloth.addColorStop(0.85, '#24150b'); cloth.addColorStop(1, '#3a200d')
  const p = new Path2D(); p.moveTo(x(18), y(202)); p.bezierCurveTo(x(20), y(150), x(34), y(124), x(66), y(110)); p.bezierCurveTo(x(64), y(80), x(70), y(38), x(100), y(28)); p.bezierCurveTo(x(132), y(38), x(138), y(80), x(134), y(110)); p.bezierCurveTo(x(166), y(124), x(180), y(150), x(182), y(202)); p.closePath()
  g.save(); g.shadowColor = '#ff8a14'; g.shadowBlur = 16; g.fillStyle = cloth; g.fill(p); g.restore()
  g.strokeStyle = 'rgba(255,160,70,.55)'; g.lineWidth = 1.2; g.stroke(p)
  g.fillStyle = '#020101'; g.beginPath(); g.ellipse(x(98), y(80), 21 * s, 33 * s, 0, 0, 7); g.fill()
  g.strokeStyle = 'rgba(255,160,70,.18)'; for (const [a, b, c, d] of [[74, 60, 66, 112], [122, 58, 134, 112], [60, 124, 52, 200], [140, 124, 150, 200], [100, 118, 98, 200]]) { g.beginPath(); g.moveTo(x(a), y(b)); g.quadraticCurveTo(x((a + c) / 2 + 5), y((b + d) / 2), x(c), y(d)); g.stroke() }
}

/** Brain from the side: folds from warped waves, lit from the upper left. */
export function drawBrain(g: G, w: number, h: number) {
  const out = g.createImageData(w, h), sm = (a: number, b: number, x: number) => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t) }
  const ell = (x: number, y: number, cx: number, cy: number, rx: number, ry: number) => 1 - Math.hypot((x - cx) / rx, (y - cy) / ry)
  const height = (x: number, y: number): [number, number] => {
    const cer = Math.max(ell(x, y, -0.08, -0.12, 0.8, 0.62), ell(x, y, 0.38, 0.02, 0.5, 0.5), ell(x, y, -0.22, 0.24, 0.52, 0.32)), bel = ell(x, y, 0.46, 0.5, 0.34, 0.22), stem = ell(x - (y - 0.6) * 0.25, y, 0.14, 0.66, 0.12, 0.36)
    const top = Math.max(cer, bel * 0.7, stem * 0.5)
    if (top <= 0) return [0, 0]
    if (cer < 0.02) return [bel > 0 ? 0.35 * Math.sqrt(bel) + 0.07 * Math.abs(Math.sin(y * 48 + x * 8)) : 0.25 * Math.sqrt(stem), sm(0, 0.05, top)]
    const wx = x + 0.13 * Math.sin(y * 7.3 + 1.2) + 0.07 * Math.sin(y * 15 + x * 9), wy = y + 0.13 * Math.sin(x * 6.4 + 0.4) + 0.06 * Math.sin(x * 17 - y * 6)
    const fold = Math.abs(Math.sin(wx * 10.5 + 1.9 * Math.sin(wy * 8.5))), cleft = 1 - Math.exp(-(((y - 0.13 + 0.42 * (x + 0.1)) / 0.022) ** 2)) * (x < 0.35 ? 1 : 0)
    return [Math.sqrt(cer) * 0.9 + 0.17 * sm(0, 0.55, fold) * cleft - 0.1 * (1 - cleft), sm(0, 0.035, cer)]
  }
  for (let j = 0; j < h; j++) for (let i = 0; i < w; i++) {
    const x = (i / w) * 2.1 - 1.05, y = (j / h) * 2 - 0.92, [z, a] = height(x, y)
    if (!a) continue
    const e = 0.012, nx = (height(x - e, y)[0] - height(x + e, y)[0]) / (2 * e), ny = (height(x, y - e)[0] - height(x, y + e)[0]) / (2 * e), l = Math.hypot(nx, ny, 1.6)
    const diff = Math.max(0, (-0.45 * nx - 0.6 * ny + 0.75 * 1.6) / l), rim = (1 - 1.6 / l) ** 2, v = 0.12 + 0.95 * diff ** 1.6 + 0.25 * rim, k = (j * w + i) * 4
    out.data[k] = Math.min(255, 285 * v); out.data[k + 1] = Math.min(255, 158 * v ** 1.25 + 12 * z); out.data[k + 2] = Math.min(255, 58 * v ** 1.9); out.data[k + 3] = 255 * a
  }
  g.putImageData(out, 0, 0)
}

/** The sign as strokes, so that it does not depend on installed fonts. Centred, about 150 units high. */
export const BTC_SIGN = 'M-26-52V52M-44-52H8C46-52 46-4 8-4H-26M8-4C56-4 56 52 8 52H-44M-10-74V-54M14-74V-54M-10 54V74M14 54V74'
/** Coin face with circuit traces. `bump` draws the same relief as a height map. */
export function drawCoin(g: G, n: number, bump = false) {
  const r = random(21), c = n / 2, R = c * 0.985, tone = (color: string, height: string) => (bump ? height : color)
  g.save(); g.beginPath(); g.arc(c, c, R, 0, 7); g.clip()
  const f = g.createRadialGradient(c * 0.7, c * 0.6, 0, c, c, R); f.addColorStop(0, tone('#a8671c', '#777')); f.addColorStop(0.6, tone('#734510', '#777')); f.addColorStop(1, tone('#43280a', '#777')); g.fillStyle = f; g.fillRect(0, 0, n, n)
  g.lineCap = 'round'; g.lineJoin = 'round'
  for (let i = 0; i < 420; i++) { // traces run outwards with one bend
    let a = r() * Math.PI * 2, d = R * (0.2 + 0.5 * r()), x = c + Math.cos(a) * d, y = c + Math.sin(a) * d; const q = (Math.round(a / (Math.PI / 4)) * Math.PI) / 4
    g.strokeStyle = tone(r() < 0.3 ? '#ffc06a' : '#d98a30', '#c8c8c8'); g.lineWidth = n * (0.0016 + 0.0018 * r()); g.beginPath(); g.moveTo(x, y); g.arc(x, y, g.lineWidth * 1.4, 0, 7); g.moveTo(x, y)
    a = q; for (let k = 0; k < 2; k++) { const l = R * (0.04 + 0.12 * r()); x += Math.cos(a) * l; y += Math.sin(a) * l; g.lineTo(x, y); a += ((r() < 0.5 ? -1 : 1) * Math.PI) / 4 } g.stroke()
  }
  g.strokeStyle = tone('#2a1404', '#333'); g.lineWidth = n * 0.052; g.beginPath(); g.arc(c, c, R * 0.86, 0, 7); g.stroke()
  g.strokeStyle = tone('#ffc877', '#e8e8e8'); g.lineWidth = n * 0.004; for (const k of [0.81, 0.915]) { g.beginPath(); g.arc(c, c, R * k, 0, 7); g.stroke() }
  for (let i = 0; i < 120; i++) { const a = (i / 120) * Math.PI * 2, long = i % 10 < 6; g.strokeStyle = tone(long ? '#ffb655' : '#8a4d14', '#ddd'); g.lineWidth = n * 0.006; g.beginPath(); g.arc(c, c, R * (long ? 0.86 : 0.85), a, a + 0.03); g.stroke() }
  g.strokeStyle = tone('#eaa04a', '#fff'); g.lineWidth = n * 0.035; g.beginPath(); g.arc(c, c, R * 0.965, 0, 7); g.stroke()
  g.translate(c, c); g.rotate(0.2); const s = n / 238; g.scale(s, s); const p = new Path2D(BTC_SIGN)
  g.strokeStyle = tone('#2c1706', '#444'); g.lineWidth = 25; g.stroke(p)
  const m = g.createLinearGradient(-50, -70, 50, 70); m.addColorStop(0, tone('#ffe9bd', '#fff')); m.addColorStop(0.5, tone('#ffbe5c', '#fff')); m.addColorStop(1, tone('#d98a2b', '#fff')); g.strokeStyle = m; g.lineWidth = 17; g.stroke(p)
  g.restore()
}

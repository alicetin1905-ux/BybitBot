import { CameraControls, CameraControlsImpl } from '@react-three/drei'
import { Canvas, useFrame, useThree } from '@react-three/fiber'
import { useEffect, useMemo, useRef, useState } from 'react'
import * as THREE from 'three'
import { columns, KEEP, reachOf, SIDE, type Snap } from '../lib/book'
import { base, big, spct } from '../lib/format'
import { intro, risen, rising } from '../lib/intro'
import { live, matches, sets, useStore } from '../lib/store'
import type { Liq } from '../lib/liq'
import type { Market } from '../lib/types'
import { Effects } from './Effects'
import { LiqLand } from './LiqLand'
import { Label, LabelLayer, Projector } from './labels'
import { bind, calm, COLORS, LEVEL, nodeColor, phaseColor, QUALITY, software, type Level } from './layout'
import { hasWebgl } from '../lib/webgl'
import { Guard, Ticker } from './Scene'
import { tr } from '../lib/i18n'

/** The middle of the dashboard. In front the order book of one market as a landscape, behind it every eligible market as a tower. With `liq` only its liquidation map. */
export default function Stage({ snaps, symbol, liq, fallback }: { snaps: Snap[]; symbol: string; liq?: Liq | null; fallback: React.ReactNode }) {
  const { quality, autoLevel } = useStore(), [ok] = useState(hasWebgl), [lost, setLost] = useState(false)
  const level: Level = quality === 'auto' || quality === 'off' ? (software() ? 0 : autoLevel) : LEVEL[quality]
  // The liquidation map is a light scene that must be read exactly: sharp, and without glow or film colours, which would bleach the bands.
  const map = liq !== undefined, sharp = map && !software() ? 2.5 : QUALITY[level].dpr
  if (!ok || lost) return <>{fallback}</>
  return (
    <Guard fallback={fallback}>
      <Canvas className="!absolute inset-0" dpr={Math.min(devicePixelRatio || 1, sharp)} frameloop="demand" camera={{ position: EYE, fov: 38, far: 120 }} gl={{ antialias: level > 0 && !software(), powerPreference: 'high-performance' }}
        onCreated={({ gl }) => gl.domElement.addEventListener('webglcontextlost', (e) => { e.preventDefault(); setLost(true) })}>
        <color attach="background" args={[COLORS.bg]} /><fog attach="fog" args={[COLORS.bg, 30, 66]} />
        <Ticker fps={[12, 30, 60, 60][level]} />{!map && <View />}
        <ambientLight intensity={0.7} /><directionalLight position={[-8, 14, 12]} intensity={1.9} /><directionalLight position={[12, 6, -14]} intensity={1.2} color="#ffcf70" />
        {!map ? <><Floor /><Landscape snaps={snaps} symbol={symbol} rows={level ? KEEP : 45} /><Towers symbol={symbol} names={level ? 9 : 6} /></> : liq && <LiqLand key={symbol} liq={liq} />}
        <Projector />{!map && level > 0 && !software() && <Effects strong={level > 1} />}
      </Canvas>
      <LabelLayer />
    </Guard>
  )
}

const FAR: [number, number, number] = [0, 26, 34]
const EYE: [number, number, number] = [0, 9.6, 18], LOOK: [number, number, number] = [0, 0.55, -3]
/** Drag to look around, double click to go back. The wheel stays with the page. */
function View() {
  const ref = useRef<CameraControls>(null), { camera, size, gl } = useThree(), touch = useMemo(() => matchMedia('(pointer: coarse)').matches, []), still = useMemo(calm, []), covered = useRef(false), busy = useRef(0), sway = useRef(0)
  useEffect(() => { const c = camera as THREE.PerspectiveCamera; c.fov = Math.min(66, 38 * Math.max(1, 1.75 / (size.width / size.height))); if (size.width > 700) c.setViewOffset(size.width, size.height, 80, 0, size.width, size.height); else c.clearViewOffset(); c.updateProjectionMatrix() }, [size]) // room for the price list on the right
  useEffect(() => {
    const c = ref.current!, a = CameraControlsImpl.ACTION
    c.mouseButtons.wheel = a.NONE; c.mouseButtons.right = a.NONE; c.mouseButtons.middle = a.NONE
    void c.setLookAt(...(intro.covering ? FAR : EYE), ...LOOK, false); covered.current = intro.covering; c.smoothTime = covered.current ? 0.55 : 0.25
    if (touch) { c.enabled = false; gl.domElement.style.touchAction = 'pan-y' }
    const on = () => { busy.current = performance.now() + 9000 }, home = () => { sway.current = 0; void c.setLookAt(...EYE, ...LOOK, true) }
    c.addEventListener('control', on); gl.domElement.addEventListener('dblclick', home)
    return () => { c.removeEventListener('control', on); gl.domElement.removeEventListener('dblclick', home) }
  }, [])
  useFrame(({ clock }) => { // a slow sway shows the depth; it means nothing
    const now = performance.now()
    if (covered.current && !intro.covering) { covered.current = false; busy.current = Math.max(busy.current, now + 2600); void ref.current?.setLookAt(...EYE, ...LOOK, true) }
    if (still || intro.covering || now < busy.current) return
    if (ref.current) ref.current.smoothTime = 0.25
    const want = Math.sin(clock.elapsedTime * 0.12) * 0.16; void ref.current?.rotate(want - sway.current, 0, false); sway.current = want
  })
  return <CameraControls ref={ref} makeDefault minPolarAngle={0.35} maxPolarAngle={1.42} minAzimuthAngle={-1.1} maxAzimuthAngle={1.1} />
}

const W = 15, DZ = 0.2, HIGH = 3.6, FRONT = 5.4 // width of the landscape, distance between snapshots, highest wall, front edge
const UP = new THREE.Color(COLORS.up), DOWN = new THREE.Color(COLORS.down), BG = new THREE.Color(COLORS.bg)

/** State of the engine as a frame around the landscape. The light runs along it only while the engine works. */
function Floor() {
  const phase = useStore((s) => s.status?.phase), working = phase === 'SCANNING' || phase === 'ANALYZING', still = useMemo(calm, [])
  const grid = useMemo(() => { const g = new THREE.GridHelper(90, 60, '#24262c', '#1a1c21'); g.position.y = -0.06; return g }, [])
  useEffect(() => () => { grid.geometry.dispose(); (grid.material as THREE.Material).dispose() }, [grid])
  const uni = useMemo(() => ({ t: { value: 0 }, run: { value: 0 }, tint: { value: new THREE.Color(COLORS.gold) }, size: { value: new THREE.Vector2(W + 1.4, 1) } }), [])
  const want = useMemo(() => new THREE.Color(!phase || phase === 'IDLE' ? '#6b5626' : phaseColor(phase)), [phase]), depth = 19.4
  uni.size.value.set(W + 1.4, depth)
  useFrame((_, dt) => { uni.tint.value.lerp(want, 0.12); uni.run.value += ((working && !still ? 1 : 0) - uni.run.value) * 0.1; if (working && !still) uni.t.value += dt })
  return (
    <>
      <primitive object={grid} />
      <mesh position={[0, -0.04, FRONT + 0.7 - depth / 2]} rotation={[-Math.PI / 2, 0, 0]}><planeGeometry args={[W + 1.4, depth]} />
        <shaderMaterial transparent depthWrite={false} ref={bind(uni)} vertexShader="varying vec2 vU; void main(){ vU = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position,1.); }"
          fragmentShader="varying vec2 vU; uniform float t, run; uniform vec3 tint; uniform vec2 size; void main(){ vec2 p = vU * size, q = min(p, size - p); float e = min(q.x, q.y); float line = smoothstep(.09, .03, e), glow = exp(-e * 2.4) * .28; float a = p.y / size.y; float light = 1. + run * 2.2 * smoothstep(.12, 0., abs(fract(a - t * .35) - .5)); gl_FragColor = vec4(tint * light, (line + glow) * mix(1., .35, a)); }" /></mesh>
    </>
  )
}

/** Ridges: every line is one received order book, the newest in front. Height is the USDT resting at that distance from the price, on a square-root scale. */
function Landscape({ snaps, symbol, rows }: { snaps: Snap[]; symbol: string; rows: number }) {
  const n = SIDE * 2, still = useMemo(calm, []), bars = useRef<THREE.InstancedMesh>(null), group = useRef<THREE.Group>(null), at = useRef({ key: '', since: 0, top: 0 })
  const heights = useMemo(() => new Float32Array(n), []), goal = useMemo(() => new Float32Array(n), [])
  const [fill, lines] = useMemo(() => {
    const make = (index: number[]) => { const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.BufferAttribute(new Float32Array(n * rows * 3), 3).setUsage(THREE.DynamicDrawUsage)); g.setAttribute('color', new THREE.BufferAttribute(new Float32Array(n * rows * 3), 3).setUsage(THREE.DynamicDrawUsage)); g.setIndex(index); return g }
    const f: number[] = [], l: number[] = []
    for (let r = 0; r < rows; r++) for (let c = 0; c < n - 1; c++) { const a = r * n + c; if (c !== SIDE - 1) l.push(a, a + 1); if (r < rows - 1) f.push(a, a + 1, a + n, a + 1, a + n + 1, a + n) }
    return [make(f), make(l)]
  }, [rows])
  useEffect(() => () => { fill.dispose(); lines.dispose() }, [fill, lines])
  const x = (c: number) => ((c + 0.5) / n - 0.5) * W
  useEffect(() => {
    const s = at.current, last = snaps.at(-1), key = last ? `${symbol}${last.ts}` : ''
    if (!key || (s.key === key && fill.drawRange.count !== Infinity)) { if (!last) { fill.setDrawRange(0, 0); lines.setDrawRange(0, 0); goal.fill(0) } return }
    if (!s.key.startsWith(symbol)) s.top = 0
    s.key = key; s.since = performance.now()
    const h = snaps.slice(-rows).reverse(), reach = reachOf(snaps), cols = h.map((q) => columns(q, reach))
    // Scale: the largest wall of the recent books, moved gently so that one new order does not make everything jump.
    let top = 1; for (const c of cols.slice(0, 30)) for (const v of c) if (v > top) top = v
    s.top = s.top ? s.top + (top - s.top) * 0.3 : top
    const high = (v: number) => Math.min(1.15, Math.sqrt(v / s.top)), col = new THREE.Color()
    for (const [g, bright] of [[fill, 0.2], [lines, 1]] as const) {
      const p = g.attributes.position.array as Float32Array, k = g.attributes.color.array as Float32Array
      cols.forEach((c, r) => { const age = r / rows; for (let i = 0; i < n; i++) {
        const v = high(c[i]), o = (r * n + i) * 3
        p[o] = x(i); p[o + 1] = v * HIGH + (bright === 1 ? 0.012 : 0); p[o + 2] = -r * DZ
        col.copy(i < SIDE ? UP : DOWN).multiplyScalar((0.22 + v * 1.1) * bright); col.lerp(BG, bright === 1 ? age ** 0.7 * 0.94 : 0.55 + age * 0.45); k[o] = col.r; k[o + 1] = col.g; k[o + 2] = col.b
      } })
      g.attributes.position.needsUpdate = true; g.attributes.color.needsUpdate = true
    }
    fill.setDrawRange(0, Math.max(0, cols.length - 1) * (n - 1) * 6); lines.setDrawRange(0, cols.length * (n - 2) * 2)
    cols[0].forEach((v, i) => { goal[i] = high(v) })
  }, [snaps, symbol, fill, lines, rows])
  const m = useMemo(() => new THREE.Matrix4(), [])
  useEffect(() => { const b = bars.current!; for (let i = 0; i < n; i++) b.setColorAt(i, (i < SIDE ? UP : DOWN).clone().multiplyScalar(1.25)); b.instanceColor!.needsUpdate = true }, [])
  useFrame((_, dt) => {
    // The past moves back only as time passes between two received books. Without new data it stands still.
    if (group.current) group.current.position.z = FRONT - 0.55 - (still ? 0 : Math.min(1, (performance.now() - at.current.since) / 1000) * DZ)
    const now = performance.now(), k = still ? 1 : 1 - Math.exp(-dt * 9), b = bars.current
    if (group.current) group.current.scale.y = Math.max(0.001, risen(now, 500))
    if (!b) return
    for (let i = 0; i < n; i++) { heights[i] += (goal[i] - heights[i]) * k; const v = Math.max(0.004, heights[i] * HIGH * risen(now, Math.abs(i - SIDE + 0.5) * 14, 700)); m.makeScale((W / n) * 0.7, v, 0.32).setPosition(x(i), v / 2, FRONT); b.setMatrixAt(i, m) }
    b.instanceMatrix.needsUpdate = true
  })
  const reach = snaps.length ? reachOf(snaps) : 0, bps = tr('{0} bps', (reach * 1e4).toFixed(reach < 0.001 ? 1 : 0))
  const tag = (t: string, c: string) => <div className="num rounded bg-panel/85 px-1.5 py-0.5 text-[11.5px] whitespace-nowrap" style={{ color: c }}>{t}</div>
  const [l, r] = useMemo(() => [new THREE.Vector3(-W * 0.2, -0.4, FRONT + 0.4), new THREE.Vector3(W * 0.2, -0.4, FRONT + 0.4)], [])
  return (
    <>
      <instancedMesh ref={bars} args={[undefined, undefined, n]} frustumCulled={false} raycast={() => null}><boxGeometry /><meshStandardMaterial roughness={0.35} metalness={0.1} emissive="#ffffff" emissiveIntensity={0.03} /></instancedMesh>
      <group ref={group}>
        <mesh geometry={fill} frustumCulled={false} raycast={() => null}><meshBasicMaterial vertexColors side={THREE.DoubleSide} polygonOffset polygonOffsetFactor={1} polygonOffsetUnits={1} /></mesh>
        <lineSegments geometry={lines} frustumCulled={false} raycast={() => null}><lineBasicMaterial vertexColors toneMapped={false} /></lineSegments>
      </group>
      <mesh position={[0, 0.02, FRONT - 8.6]} rotation={[-Math.PI / 2, 0, 0]} raycast={() => null}><planeGeometry args={[0.07, 18.4]} /><meshBasicMaterial color={COLORS.gold} toneMapped={false} /></mesh>
      {reach > 0 && <><Label at={() => l} top>{tag(tr('Bids, {0} below', bps), COLORS.up)}</Label><Label at={() => r} top>{tag(tr('Asks, {0} above', bps), COLORS.down)}</Label></>}
    </>
  )
}

const MAX = 700
/** Arcs behind the landscape. The smallest markets stand in front, so that the tall ones never hide them. */
function seats(n: number): [number, number][] {
  const out: [number, number][] = []
  for (let ring = 0; out.length < n; ring++) { const r = 16.5 + ring * 1.05, span = 1.75, k = Math.floor((span * r) / 0.95); for (let i = 0; i < k && out.length < n; i++) { const a = (((i % 2 ? 1 : -1) * Math.ceil(i / 2)) / k) * span; out.push([Math.sin(a) * r * 1.1, -Math.cos(a) * r + 3]) } }
  return out.reverse()
}
const tall = (m: Market) => 0.2 + 4.2 * Math.min(1, Math.max(0, (Math.log10(Math.max(m.turnover, 1)) - 5.7) / 4.6)) ** 1.5

/** Every eligible market. Height is 24h turnover, colour its trend or state. A click opens its order book, chart and AI view. */
function Towers({ symbol, names }: { symbol: string; names: number }) {
  const version = useStore((s) => s.version), { markets, filter, positions: held, setups, favorites, status, select } = useStore(), still = useMemo(calm, [])
  const body = useRef<THREE.InstancedMesh>(null), cap = useRef<THREE.InstancedMesh>(null), [hover, setHover] = useState<string | null>(null)
  const top = status?.lists.top?.join(), x = useMemo(() => sets({ positions: held, setups, favorites, status }), [held, setups, favorites, top])
  // Seats follow turnover, but only change when a market comes or goes. Otherwise towers would swap places all day.
  const members = useMemo(() => [...markets.values()].filter((m) => m.eligible || held.some((p) => p.symbol === m.symbol)).map((m) => m.symbol).sort().slice(0, MAX).join(), [version, held.length])
  const order = useMemo(() => (members ? members.split(',') : []).sort((a, b) => markets.get(b)!.turnover - markets.get(a)!.turnover), [members])
  const place = useMemo(() => { const s = seats(order.length); return new Map(order.map((k, i) => [k, new THREE.Vector3(s[i][0], 0, s[i][1])])) }, [order])
  const color = useMemo(() => new THREE.Color(), []), m4 = useMemo(() => new THREE.Matrix4(), []), white = useMemo(() => new THREE.Color('#ffffff'), []), lit = useRef(0)
  const paint = (now: number) => {
    const b = body.current, c = cap.current; if (!b || !c) return
    order.forEach((k, i) => {
      const m = markets.get(k)!, on = matches(m, filter, '', x), sel = k === symbol, h = Math.max(0.02, tall(m) * risen(now, 200 + Math.abs(place.get(k)!.x) * 45, 900)), side = held.find((p) => p.symbol === k)?.side, p = place.get(k)!
      color.set(sel ? COLORS.gold : nodeColor(m, side, x.top.has(k))); const strong = sel || side || x.top.has(k)
      m4.makeScale(1, h, 1).setPosition(p.x, h / 2, p.z); b.setMatrixAt(i, m4); m4.makeScale(1, 1, 1).setPosition(p.x, h + 0.03, p.z); c.setMatrixAt(i, m4)
      const scanned = live.scanned.get(k), flash = scanned ? Math.max(0, 1 - (now - scanned.at) / 900) : 0
      const base = color.clone(); b.setColorAt(i, color.multiplyScalar(on ? (strong ? 0.75 : 0.3) : 0.07)); c.setColorAt(i, base.multiplyScalar(on ? (strong ? 1.7 : 0.95) : 0.12).lerp(white, flash * 0.8))
    })
    b.count = c.count = order.length
    for (const g of [b, c]) { g.instanceMatrix.needsUpdate = true; if (g.instanceColor) g.instanceColor.needsUpdate = true; g.computeBoundingSphere() }
  }
  useEffect(() => paint(performance.now()), [order, place, version, filter, x, symbol])
  useFrame(() => { // only while the engine reports markets as analysed
    if (still) return
    const now = performance.now(), run = rising(now) || [...live.scanned.values()].some((q) => now - q.at < 1000)
    if (run || lit.current) { paint(now); lit.current = run ? 1 : 0 }
  })
  const named = useMemo(() => [...new Set([symbol, ...held.map((p) => p.symbol), ...x.top, ...order.slice(0, names)])].filter((k) => place.has(k)).slice(0, names + 4), [order, held, x, symbol])
  const say = hover && place.has(hover) ? hover : null
  const label = (k: string, big_?: boolean) => { const m = markets.get(k); return <div className={`num rounded px-1.5 py-0.5 text-center text-[11.5px] leading-[14px] whitespace-nowrap ${big_ || k === symbol ? 'border border-info/60 bg-panel' : 'bg-bg/70'}`}><b className={k === symbol ? 'text-gold' : ''}>{base(k)}</b> <span className={(m?.change ?? 0) >= 0 ? 'text-up' : 'text-down'}>{spct(m?.change, 1)}</span>{big_ && <div className="text-soft">{big(m?.turnover)} {tr('USDT, 24h')}</div>}</div> }
  const anchor = (k: string) => () => { const p = place.get(k), m = markets.get(k); return p && m ? tip.set(p.x, tall(m) + 0.35, p.z) : null }
  return (
    <>
      <instancedMesh key={MAX} ref={body} args={[undefined, undefined, MAX]} onClick={(e) => { e.stopPropagation(); if (e.delta < 6 && e.instanceId != null) select(order[e.instanceId]) }}
        onPointerMove={(e) => { e.stopPropagation(); document.body.style.cursor = 'pointer'; setHover(order[e.instanceId ?? -1] ?? null) }} onPointerOut={() => { document.body.style.cursor = ''; setHover(null) }}>
        <cylinderGeometry args={[0.37, 0.37, 1, 6]} /><meshStandardMaterial roughness={0.4} metalness={0.35} /></instancedMesh>
      <instancedMesh ref={cap} args={[undefined, undefined, MAX]} raycast={() => null}><cylinderGeometry args={[0.37, 0.37, 0.06, 6]} /><meshBasicMaterial toneMapped={false} /></instancedMesh>
      {[...new Set([symbol, ...held.map((p) => p.symbol), ...x.top])].filter((k) => place.has(k)).map((k) => <Beam key={k} symbol={k} at={place.get(k)!} color={k === symbol ? COLORS.gold : nodeColor(markets.get(k)!, held.find((p) => p.symbol === k)?.side, true)} />)}
      {named.filter((k) => k !== say).map((k) => <Label key={k} at={anchor(k)} top={k === symbol}>{label(k)}</Label>)}
      {say && <Label at={anchor(say)} top>{label(say, true)}</Label>}
    </>
  )
}
const tip = new THREE.Vector3()

/** Light above the selected market, positions and best setups. It flares when the exchange reports an order for that market. */
function Beam({ symbol, at, color }: { symbol: string; at: THREE.Vector3; color: string }) {
  const uni = useMemo(() => ({ k: { value: 0.35 }, tint: { value: new THREE.Color(color) } }), []), m = useStore.getState().markets.get(symbol), h = m ? tall(m) : 1
  uni.tint.value.set(color)
  useFrame(() => { const f = live.fx.find((q) => q.symbol === symbol && performance.now() - q.at < 2500); uni.k.value += ((f ? 1.4 : 0.35) - uni.k.value) * 0.15 })
  return <mesh position={[at.x, h + 2.5, at.z]} raycast={() => null}><cylinderGeometry args={[0.24, 0.36, 5, 6, 1, true]} /><shaderMaterial transparent depthWrite={false} side={THREE.DoubleSide} blending={THREE.AdditiveBlending} ref={bind(uni)} vertexShader="varying float vY; void main(){ vY = uv.y; gl_Position = projectionMatrix * modelViewMatrix * vec4(position,1.); }" fragmentShader="varying float vY; uniform float k; uniform vec3 tint; void main(){ gl_FragColor = vec4(tint, k * pow(1. - vY, 2.)); }" /></mesh>
}

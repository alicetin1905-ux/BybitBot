import { CameraControls, PerformanceMonitor } from '@react-three/drei'
import { Canvas, useFrame, useThree } from '@react-three/fiber'
import { X } from 'lucide-react'
import { Component, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import * as THREE from 'three'
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js'
import { EffectComposer } from 'three/examples/jsm/postprocessing/EffectComposer.js'
import { OutputPass } from 'three/examples/jsm/postprocessing/OutputPass.js'
import { RenderPass } from 'three/examples/jsm/postprocessing/RenderPass.js'
import { UnrealBloomPass } from 'three/examples/jsm/postprocessing/UnrealBloomPass.js'
import { KV, Seg, SideTag } from '../components/ui'
import { base, big, num, price, spct, tone } from '../lib/format'
import { useStore, type Filter, type Quality } from '../lib/store'
import { Core, Execution, Links } from './Core'
import { calm, COLORS, hasGroups, LEVEL, phaseColor, QUALITY, regimeTint, software, type Layout, type Level } from './layout'
import { LabelLayer, Projector } from './labels'
import { Portfolio } from './Portfolio'
import { nodeAt, Universe } from './Universe'

type View = Layout | 'portfolio'

class Guard extends Component<{ children: ReactNode; fallback: ReactNode }, { bad: boolean }> {
  state = { bad: false }
  static getDerivedStateFromError() { return { bad: true } }
  render() { return this.state.bad ? this.props.fallback : this.props.children }
}
const hasWebgl = () => { try { return !!document.createElement('canvas').getContext('webgl2') } catch { return false } }

/** `compact` is the panel on the dashboard: only the globe. The full view adds layouts, legend and filters. */
export default function Scene({ compact }: { compact?: boolean }) {
  const [ok] = useState(hasWebgl)
  const [lost, setLost] = useState(false)
  const no = <div className="grid h-full min-h-40 place-items-center p-6 text-center text-soft">The 3D view is not available on this device. Trading is unaffected, and the Markets view shows the same data.</div>
  if (!ok) return no
  if (lost) return <div className="grid h-full min-h-40 place-items-center"><button className="chip !py-2" onClick={() => setLost(false)}>The graphics context was lost. Reload the 3D view</button></div>
  return <Guard fallback={no}><View compact={compact} onLost={() => setLost(true)} /></Guard>
}

const HOME: Record<View, [number, number, number]> = { globe: [0, 8, 45], factors: [30, 22, 40], portfolio: [0, 13, 27] }
function View({ onLost, compact }: { onLost: () => void; compact?: boolean }) {
  const [view, setView] = useState<View>('globe')
  const [legend, setLegend] = useState(false)
  const fps = useRef<HTMLSpanElement>(null)
  const cam = useRef<CameraControls>(null)
  const { group, set, filter, quality, autoLevel: auto } = useStore(), setAuto = (f: (a: Level) => number) => set({ autoLevel: f(useStore.getState().autoLevel) as Level })
  const level: Level = quality === 'auto' || quality === 'off' ? (software() ? 0 : auto) : LEVEL[quality], q = QUALITY[level]
  useEffect(() => { void cam.current?.setLookAt(...HOME[view], 0, view === 'globe' ? -2.6 : 0, 0, true) }, [view])
  return (
    <div className="absolute inset-0">
      <Canvas
        dpr={Math.min(window.devicePixelRatio || 1, q.dpr)} camera={{ position: HOME.globe, fov: 44, far: 300 }} frameloop={compact || q.fps ? 'demand' : 'always'}
        gl={{ antialias: level > 0 && !software(), alpha: !!compact, powerPreference: 'high-performance' }}
        onCreated={({ gl }) => gl.domElement.addEventListener('webglcontextlost', (e) => { e.preventDefault(); onLost() })}
        onPointerMissed={() => useStore.getState().select(null)}
      >
        {quality === 'auto' && !software() && <PerformanceMonitor bounds={() => [28, 55]} flipflops={3} onIncline={() => setAuto((a) => Math.min(2, a + 1) as Level)} onDecline={() => setAuto((a) => Math.max(0, a - 1) as Level)} onFallback={() => setAuto(() => 0)} />}
        {(compact || q.fps > 0) && <Ticker fps={compact ? Math.min(30, q.fps || 30) : q.fps} />}
        <Surroundings particles={compact ? 0 : q.particles} rich={level > 0} bloom={q.bloom} bare={compact} />
        {view === 'portfolio' ? <Portfolio /> : <><Core dots={q.dots} globe={view === 'globe'} /><Universe mode={view} glow={q.halo} detail={q.detail} names={compact ? 0 : q.names} /><Links /><Execution /></>}
        {view === 'factors' && <Axes />}
        <CameraControls ref={cam} makeDefault minDistance={16} maxDistance={110} />
        <Aspect />
        <Drift cam={cam} on={view === 'globe'} />
        <Focus cam={cam} view={view} />
        <Projector />
        {q.bloom && !compact && <Bloom />}
        {!compact && <Fps out={fps} />}
      </Canvas>
      <LabelLayer />

      {!compact && <><Phase view={view} />
      <div className="absolute top-2 right-2 z-10 flex max-w-[60%] flex-wrap justify-end gap-1.5 text-[11px]">
        <Seg value={view} onChange={setView} label="3D view" items={[['globe', 'Globe'], ['factors', 'Factors'], ['portfolio', 'Portfolio']]} />
        {view === 'globe' && <button aria-pressed={group} onClick={() => set({ group: !group })} className={`glass rounded px-2 py-1 max-sm:hidden ${group ? 'text-info' : 'text-soft'}`}>Groups</button>}
        <button aria-pressed={legend} onClick={() => setLegend(!legend)} className="glass rounded px-2 py-1 text-soft hover:text-ink">Legend</button>
        <button onClick={() => { useStore.getState().select(null); void cam.current?.setLookAt(...HOME[view], 0, view === 'globe' ? -2.6 : 0, 0, true) }} className="glass rounded px-2 py-1 text-soft hover:text-ink max-sm:hidden">Reset view</button>
      </div>
      {legend && <Legend view={view} />}
      <Selected />
      {view !== 'portfolio' && <div className="absolute bottom-2 left-2 z-10 max-w-[70%] max-sm:bottom-11 max-sm:max-w-none">
        <Seg value={filter} onChange={(v) => set({ filter: v as Filter })} label="Highlight" items={[['all', 'All'], ['top', 'Top'], ['long', 'Longs'], ['short', 'Shorts'], ['positions', 'Positions'], ['risk', 'Risk']]} />
      </div>}
      <label className="absolute right-2 bottom-2 z-10 flex items-center gap-2 text-[11px] text-dim">
        <span className="num rounded bg-panel/80 px-1" ref={fps} />
        <select aria-label="3D quality" value={quality} onChange={(e) => set({ quality: e.target.value as Quality })} className="glass rounded-md px-1.5 py-1 text-soft">
          {[['auto', 'Automatic quality'], ['low', 'Low'], ['medium', 'Medium'], ['high', 'High'], ['ultra', 'Ultra'], ['off', '3D off']].map(([k, t]) => <option key={k} value={k}>{t}</option>)}
        </select>
      </label></>}
    </div>
  )
}

/** Moves the camera back in narrow frames, so that the whole globe stays visible. */
function Aspect() { const { camera, size } = useThree(); useEffect(() => { const c = camera as THREE.PerspectiveCamera; c.fov = Math.min(70, 44 * Math.max(1, 1.0 / (size.width / size.height))); c.updateProjectionMatrix() }, [size]); return null }

export function PhaseLine() {
  const st = useStore((s) => s.status)
  if (!st) return null
  const p = st.progress, now = Object.keys(st.ai.active)[0]
  return <div className="pointer-events-none text-center"><div className="flex items-center justify-center gap-2 text-[15px] font-semibold tracking-wide"><span className="size-2.5 rounded-full" style={{ background: phaseColor(st.phase) }} /><span data-phase>{st.phase}</span>{st.phase_symbol && <span className="text-gold">{base(st.phase_symbol)}</span>}</div>
    <div className="num text-[12.5px] text-soft">{p.running ? `${p.analysed} of ${p.total} markets analyzed` : now ? `AI is judging ${base(now)}` : st.btc.regime ? `BTC: ${st.btc.regime.toLowerCase()}` : 'Waiting for the first scan'}</div></div>
}

function Phase({ view }: { view: View }) {
  const st = useStore((s) => s.status), markets = useStore((s) => s.markets), version = useStore((s) => s.version)
  const grouped = useMemo(() => hasGroups([...markets.values()].filter((m) => m.eligible)), [version])
  if (!st) return null
  const p = st.progress, now = Object.keys(st.ai.active)[0]
  return (
    <div className="pointer-events-none absolute top-2 left-3 z-10 max-w-[42%] text-[11px]">
      <h2 className="flex items-center gap-2 text-[15px]"><span className="size-2 rounded-full" style={{ background: phaseColor(st.phase) }} /><span data-phase>{st.phase}</span>{st.phase_symbol && <span className="text-soft">{base(st.phase_symbol)}</span>}</h2>
      <div className="num mt-0.5 text-soft">{p.running ? `${p.analysed} of ${p.total} markets analyzed` : now ? `AI is judging ${base(now)}` : st.btc.regime ? `BTC: ${st.btc.regime}` : 'Waiting for the first scan'}</div>
      {view === 'globe' && <div className="mt-0.5 text-dim max-sm:hidden">{grouped ? 'Neighbours belong to one correlation group' : 'Visual market universe. Positions carry no meaning yet.'}</div>}
    </div>
  )
}

/** Facts about the selected market, next to its node. The chart and the AI panel follow the same selection. */
function Selected() {
  const { selected, markets, setups, positions, select, set, status } = useStore()
  useStore((s) => s.version)
  const m = selected ? markets.get(selected) : undefined
  if (!m) return null
  const s = setups.find((x) => x.symbol === m.symbol), held = positions.find((p) => p.symbol === m.symbol), busy = !!status?.ai.active[m.symbol]
  return (
    <aside aria-label={`${base(m.symbol)} details`} className="glass absolute top-20 left-3 z-10 w-56 rounded-lg p-2.5 text-[11.5px]">
      <div className="mb-1.5 flex items-center justify-between"><h3 className="text-[14px]">{base(m.symbol)}</h3><button aria-label="Clear selection" onClick={() => select(null)} className="text-soft hover:text-ink"><X size={14} /></button></div>
      <KV rows={[['Price', price(m.price)], ['24h', <span key="c" className={tone(m.change)}>{spct(m.change)}</span>], ['Volume', `${big(m.turnover)} USDT`], ['Momentum', m.roc10_atr == null ? '–' : `${num(m.roc10_atr)} ATR`], ['Volatility', m.atr_pct == null ? '–' : `${num(m.atr_pct)}%`], ['Rel. strength', m.rs_rank == null ? '–' : `${Math.round(m.rs_rank * 100)} of 100`],
        ['Score', num(m.score, 0)], ['Signal', s ? <span key="s"><SideTag side={s.side} /></span> : 'none'], ['Regime', <span key="r" className="font-sans">{m.regime ?? '–'}</span>]]} />
      <p className="mt-1.5 text-soft">{held ? `Position open. ${held.management}` : busy ? 'The AI is considering a trade now.' : s ? `Status: ${s.status}` : 'The AI is not considering a trade here.'}</p>
      <button onClick={() => set({ view: 'markets' })} className="mt-1.5 text-info hover:underline">Full analysis</button>
    </aside>
  )
}

function Legend({ view }: { view: View }) {
  const row = (c: string, t: string) => <li key={t} className="flex items-center gap-2"><span className="size-2 shrink-0 rounded-full" style={{ background: c }} />{t}</li>
  return (
    <div className="glass absolute top-11 right-2 z-20 w-64 rounded-lg p-3 text-[11px] text-soft">
      {view === 'portfolio' ? <p>Column height is position size relative to equity. The disc is margin. Links show the correlation of hourly returns, amber from 0.70.</p> : <>
        <ul className="space-y-1">{row(COLORS.gold, 'One of the best three setups')}{row(COLORS.up, 'Bullish trend, or long position')}{row(COLORS.down, 'Bearish trend, or short position')}{row(COLORS.neutral, 'Neutral')}{row(COLORS.warn, 'Elevated risk: unstable, very volatile or no data')}{row(COLORS.ai, 'The AI is analyzing it')}</ul>
        <p className="mt-2">Size is 24h turnover. {view === 'globe' ? 'Height above the globe is the setup score. Each sector is one correlation group, and markets further north move more with BTC.' : 'Left to right is volatility, height is momentum, front to back is relative strength.'}</p>
        <p className="mt-2">A white flash is a market just analyzed. The light band runs during a scan. Lines from the centre lead to top setups and positions. Moving lights are orders and opportunities. The slow rotation is decoration.</p>
      </>}
    </div>
  )
}

/** Turns slowly while nobody is looking at one market or moving the camera. */
function Drift({ cam, on }: { cam: React.RefObject<CameraControls | null>; on: boolean }) {
  const until = useRef(0), still = useMemo(calm, [])
  useEffect(() => {
    const c = cam.current
    if (!c) return
    const busy = () => { until.current = performance.now() + 8000 }
    c.addEventListener('control', busy); return () => c.removeEventListener('control', busy)
  }, [])
  useFrame((_, dt) => { if (on && !still && !useStore.getState().selected && performance.now() > until.current) void cam.current?.rotate(Math.min(dt, 0.1) * 0.05, 0, false) })
  return null
}

/** Flies to a market that was selected anywhere in the dashboard. */
function Focus({ cam, view }: { cam: React.RefObject<CameraControls | null>; view: View }) {
  const selected = useStore((s) => s.selected)
  useEffect(() => {
    const p = selected && nodeAt.get(selected)
    if (!p) return
    const d = p.clone().normalize()
    if (view === 'globe') void cam.current?.setLookAt(d.x * 31, d.y * 31, d.z * 31, d.x * 2, d.y * 2, d.z * 2, true)
    else { d.multiplyScalar(13); void cam.current?.setLookAt(p.x + d.x, p.y + 6, p.z + d.z, p.x, p.y, p.z, true) }
  }, [selected])
  return null
}

function Surroundings({ particles, rich, bloom, bare }: { particles: number; rich: boolean; bloom: boolean; bare?: boolean }) {
  const btc = useStore((s) => s.status?.btc), { gl, scene } = useThree(), still = useMemo(calm, [])
  const tint = regimeTint(btc ?? {}), light = useRef<THREE.HemisphereLight>(null), c = useMemo(() => new THREE.Color(tint), [tint])
  const uni = useMemo(() => ({ t: { value: 0 } }), [])
  useEffect(() => { // drawn inside the canvas: additive light needs something to add to
    if (bare) return
    const c = document.createElement('canvas'); c.width = c.height = 512
    const g = c.getContext('2d')!, f = g.createRadialGradient(256, 225, 0, 256, 225, 360)
    f.addColorStop(0, '#2a1808'); f.addColorStop(0.55, '#120a05'); f.addColorStop(1, '#0a0705'); g.fillStyle = f; g.fillRect(0, 0, 512, 512)
    const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace; scene.background = t
    return () => { scene.background = null; t.dispose() }
  }, [])
  useFrame((_, dt) => { light.current?.color.lerp(c, 0.03); if (!still) uni.t.value += dt })
  useEffect(() => { // reflections for the metal parts
    if (!rich) return
    const g = new THREE.PMREMGenerator(gl), room = new RoomEnvironment(), e = g.fromScene(room, 0.04).texture
    scene.environment = e; scene.environmentIntensity = 0.35
    return () => { scene.environment = null; e.dispose(); g.dispose(); room.dispose() }
  }, [rich])
  useEffect(() => { scene.backgroundIntensity = bloom ? 2.4 : 1 }, [bloom]) // the bloom pass tone-maps the background too
  const geo = useMemo(() => {
    const a = new Float32Array(particles * 3), v = new THREE.Vector3()
    for (let i = 0; i < particles; i++) { v.randomDirection().multiplyScalar(17 + Math.random() * 45); a.set([v.x, v.y, v.z], i * 3) }
    const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.BufferAttribute(a, 3)); return g
  }, [particles])
  useEffect(() => () => geo.dispose(), [geo])
  return (
    <>
      <ambientLight intensity={0.5} />
      <hemisphereLight ref={light} args={['#c8ab8c', '#140c06', 0.8]} />
      <directionalLight position={[20, 30, 18]} intensity={1.7} />
      <directionalLight position={[-22, -6, -16]} intensity={0.9} color={COLORS.gold} />
      {particles > 0 && <points geometry={geo} raycast={() => null} frustumCulled={false}>
        <shaderMaterial transparent depthWrite={false} blending={THREE.AdditiveBlending} uniforms={uni}
          vertexShader="uniform float t; varying float vA; void main(){ vec3 p = position; float a = t * .012 * (1. + fract(position.y)); p.xz = mat2(cos(a), sin(a), -sin(a), cos(a)) * p.xz; vec4 mv = modelViewMatrix * vec4(p,1.); vA = .25 + .3 * fract(position.x * 7.); gl_PointSize = min(5., 70. / -mv.z); gl_Position = projectionMatrix * mv; }"
          fragmentShader="varying float vA; void main(){ float d = length(gl_PointCoord - .5) * 2.; gl_FragColor = vec4(1.,.72,.4, vA * max(0., 1. - d)); }" />
      </points>}
    </>
  )
}

/** Restrained bloom: only what is brighter than the panels' white glows. */
function Bloom() {
  const { gl, scene, camera, size } = useThree()
  const fx = useMemo(() => {
    const c = new EffectComposer(gl, new THREE.WebGLRenderTarget(1, 1, { type: THREE.HalfFloatType, samples: 4 }))
    c.addPass(new RenderPass(scene, camera)); c.addPass(new UnrealBloomPass(new THREE.Vector2(256, 256), 0.32, 0.55, 0.62)); c.addPass(new OutputPass())
    return c
  }, [gl, scene, camera])
  useEffect(() => { fx.setPixelRatio(gl.getPixelRatio()); fx.setSize(size.width, size.height) }, [fx, size, gl])
  useEffect(() => () => { fx.passes.forEach((p) => p.dispose()); fx.dispose() }, [fx])
  useFrame((_, dt) => fx.render(dt), 1)
  return null
}

export function Ticker({ fps }: { fps: number }) {
  const invalidate = useThree((s) => s.invalidate), gl = useThree((s) => s.gl)
  useEffect(() => {
    let timer = 0, raf = 0, on = true
    const g = gl.getContext() as WebGL2RenderingContext
    const after = (f: () => void, ms: number) => { timer = window.setTimeout(() => { if (on) f() }, ms) }
    // Draw, wait until the frame is really finished, then rest. A slow machine rests longer than it draws, so the page stays usable.
    const step = () => {
      if (document.hidden) return after(step, 500)
      const t = performance.now(); invalidate()
      raf = requestAnimationFrame(() => { raf = requestAnimationFrame(() => {
        const fence = g.fenceSync(g.SYNC_GPU_COMMANDS_COMPLETE, 0); g.flush()
        const check = () => {
          const cost = performance.now() - t
          if (fence && cost < 4000 && g.getSyncParameter(fence, g.SYNC_STATUS) !== g.SIGNALED) return after(check, 4)
          g.deleteSync(fence); after(step, cost > 60 ? cost * 1.5 : Math.max(0, 1000 / fps - cost))
        }
        check()
      }) })
    }
    step(); return () => { on = false; clearTimeout(timer); cancelAnimationFrame(raf) }
  }, [fps, gl])
  return null
}

function Axes() {
  const pts = (x: number, y: number, z: number) => new Float32Array([-x, -y, -z, x, y, z])
  return <>{[[23, 0, 0], [0, 11, 0], [0, 0, 23]].map((a, i) => (
    <lineSegments key={i}><bufferGeometry><bufferAttribute attach="attributes-position" args={[pts(a[0], a[1], a[2]), 3]} /></bufferGeometry><lineBasicMaterial color="#8a7a68" /></lineSegments>
  ))}</>
}

function Fps({ out }: { out: React.RefObject<HTMLSpanElement | null> }) {
  const n = useRef({ t: performance.now(), k: 0 })
  useFrame(() => {
    const x = n.current, now = performance.now()
    x.k++
    if (now - x.t >= 1000) { if (out.current) out.current.textContent = `${Math.round((x.k * 1000) / (now - x.t))} FPS`; x.t = now; x.k = 0 }
  })
  return null
}

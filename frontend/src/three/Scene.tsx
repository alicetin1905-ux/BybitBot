import { CameraControls, PerformanceMonitor } from '@react-three/drei'
import { Canvas, useFrame } from '@react-three/fiber'
import { Component, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import * as THREE from 'three'
import { base, words } from '../lib/format'
import { useStore, type Filter } from '../lib/store'
import { Core, Execution, PositionLinks } from './Core'
import { COLORS, phaseColor, regimeTint, type Layout } from './layout'
import { LabelLayer, Projector } from './labels'
import { Portfolio } from './Portfolio'
import { nodeAt, Universe } from './Universe'

type Quality = 'auto' | 'high' | 'low'
type View = Layout | 'portfolio'

class Guard extends Component<{ children: ReactNode; fallback: ReactNode }, { bad: boolean }> {
  state = { bad: false }
  static getDerivedStateFromError() { return { bad: true } }
  render() { return this.state.bad ? this.props.fallback : this.props.children }
}
const hasWebgl = () => { try { return !!document.createElement('canvas').getContext('webgl2') } catch { return false } }

export default function Scene() {
  const [ok] = useState(hasWebgl)
  const [lost, setLost] = useState(false)
  const no = <div className="grid h-full place-items-center p-6 text-center text-soft">The 3D view is not available on this device. Trading is unaffected, and the Markets tab shows the same data.</div>
  if (!ok) return no
  if (lost) return <div className="grid h-full place-items-center"><button className="rounded border border-line px-3 py-2" onClick={() => setLost(false)}>The graphics context was lost. Reload the 3D view</button></div>
  return <Guard fallback={no}><View onLost={() => setLost(true)} /></Guard>
}

function View({ onLost }: { onLost: () => void }) {
  const [view, setView] = useState<View>('clusters')
  const [quality, setQuality] = useState<Quality>(() => (localStorage.getItem('quality') as Quality) ?? 'auto')
  const [auto, setAuto] = useState(1) // 0..1 chosen by the performance monitor
  const [legend, setLegend] = useState(false)
  const fps = useRef<HTMLSpanElement>(null)
  const cam = useRef<CameraControls>(null)
  const { group, set, filter } = useStore()
  const level = quality === 'high' ? 1 : quality === 'low' ? 0 : auto
  const ratio = window.devicePixelRatio || 1
  useEffect(() => { localStorage.setItem('quality', quality) }, [quality])
  useEffect(() => {
    const p = view === 'portfolio' ? [0, 13, 27] : view === 'factors' ? [30, 22, 40] : [0, 36, 46]
    void cam.current?.setLookAt(p[0], p[1], p[2], 0, 0, 0, true)
  }, [view])
  return (
    <div className="relative h-full overflow-hidden" style={{ background: 'radial-gradient(ellipse at 50% 45%, #101722, #090c12 75%)' }}>
      <Canvas
        dpr={Math.min(ratio, 0.7 + level * 1.3)} camera={{ position: [0, 36, 46], fov: 50, far: 300 }}
        gl={{ antialias: level > 0.4, powerPreference: 'high-performance' }}
        onCreated={({ gl }) => gl.domElement.addEventListener('webglcontextlost', (e) => { e.preventDefault(); onLost() })}
        onPointerMissed={() => useStore.getState().select(null)}
      >
        <PerformanceMonitor onChange={({ factor }) => setAuto(factor)} factor={1} />
        <Environment stars={level > 0.3} />
        {view === 'portfolio' ? <Portfolio /> : <><Core /><Universe mode={view} glow={level > 0.2} /><PositionLinks /><Execution /></>}
        {view === 'factors' && <Axes />}
        <CameraControls ref={cam} makeDefault minDistance={8} maxDistance={110} />
        <Focus cam={cam} />
        <Projector />
        <Fps out={fps} />
      </Canvas>
      <LabelLayer />

      <Phase />
      <div className="absolute top-2 right-2 flex flex-wrap justify-end gap-1 text-[11px]">
        <Seg value={view} onChange={(v) => setView(v as View)} label="3D view" items={[['clusters', 'Correlation'], ['factors', 'Factors'], ['portfolio', 'Portfolio']]} />
        {view === 'clusters' && <button aria-pressed={group} onClick={() => set({ group: !group })} className={`glass rounded px-2 py-1 ${group ? 'text-info' : 'text-soft'}`}>Show groups</button>}
        <button aria-pressed={legend} onClick={() => setLegend(!legend)} className="glass rounded px-2 py-1 text-soft">Legend</button>
        <button onClick={() => void cam.current?.reset(true)} className="glass rounded px-2 py-1 text-soft">Reset view</button>
      </div>
      {legend && <Legend view={view} />}
      {view !== 'portfolio' && <div className="absolute bottom-2 left-2 max-w-[75%] text-[11px]">
        <Seg value={filter} onChange={(v) => set({ filter: v as Filter })} label="Highlight" items={[['all', 'All'], ['setups', 'Setups'], ['positions', 'Positions'], ['bullish', 'Bullish'], ['bearish', 'Bearish'], ['risk', 'Risk']]} />
      </div>}
      <label className="absolute right-2 bottom-2 flex items-center gap-2 text-[11px] text-dim">
        <span className="num rounded bg-panel/80 px-1" ref={fps} />
        <select aria-label="3D quality" value={quality} onChange={(e) => setQuality(e.target.value as Quality)} className="glass rounded px-1 py-0.5 text-soft">
          <option value="auto">Auto quality</option><option value="high">High</option><option value="low">Low</option>
        </select>
      </label>
    </div>
  )
}

export function Seg({ value, onChange, items, label }: { value: string; onChange: (v: string) => void; items: [string, string][]; label: string }) {
  return (
    <div role="group" aria-label={label} className="glass flex flex-wrap rounded">
      {items.map(([k, t]) => <button key={k} aria-pressed={value === k} onClick={() => onChange(k)} className={`rounded px-2 py-1 ${value === k ? 'bg-raised text-ink' : 'text-soft hover:text-ink'}`}>{t}</button>)}
    </div>
  )
}

function Phase() {
  const st = useStore((s) => s.status)
  if (!st) return null
  const p = st.progress
  return (
    <div className="pointer-events-none absolute top-2 left-2 text-[11px]">
      <div className="flex items-center gap-2 text-[13px] font-medium">
        <span className="size-2 rounded-full" style={{ background: phaseColor(st.phase) }} />{words(st.phase)}{st.phase_symbol && <span className="text-soft">{base(st.phase_symbol)}</span>}
      </div>
      {p.running && <div className="num mt-1 text-soft">{p.analysed} of {p.total} markets analysed</div>}
      {st.btc.regime && <div className="mt-1 text-soft">BTC: {st.btc.regime}</div>}
    </div>
  )
}

function Legend({ view }: { view: View }) {
  const row = (c: string, t: string) => <li key={t} className="flex items-center gap-2"><span className="size-2 rounded-full" style={{ background: c }} />{t}</li>
  return (
    <div className="glass absolute top-11 right-2 z-10 w-60 rounded-md p-3 text-[11px] text-soft">
      {view === 'portfolio' ? <p>Column height is position size relative to equity. The disc is margin. Links show the correlation of hourly returns, amber from 0.70.</p> : <>
        <ul className="space-y-1">{row(COLORS.up, 'Bullish trend')}{row(COLORS.down, 'Bearish trend')}{row(COLORS.info, 'Neutral')}{row(COLORS.ai, 'Being analysed (pulsing)')}{row(COLORS.warn, 'Unstable, high volatility or missing data')}</ul>
        <p className="mt-2">Size is 24h turnover. Brightness is the setup score. Height is momentum.</p>
        <p className="mt-1">{view === 'clusters' ? 'Neighbours belong to the same correlation group. Distance from the centre grows with volatility and falls with correlation to BTC.' : 'Left to right is volatility, front to back is relative strength.'}</p>
        <p className="mt-1">A white flash means the engine has just analysed that market.</p>
      </>}
    </div>
  )
}

/** Flies to a market that was selected anywhere in the dashboard. */
function Focus({ cam }: { cam: React.RefObject<CameraControls | null> }) {
  const selected = useStore((s) => s.selected)
  useEffect(() => {
    const p = selected && nodeAt.get(selected)
    if (p) { const d = p.clone().normalize().multiplyScalar(13); void cam.current?.setLookAt(p.x + d.x, p.y + 6, p.z + d.z, p.x, p.y, p.z, true) }
  }, [selected])
  return null
}

function Environment({ stars }: { stars: boolean }) {
  const btc = useStore((s) => s.status?.btc)
  const tint = regimeTint(btc ?? {})
  const light = useRef<THREE.HemisphereLight>(null)
  const c = useMemo(() => new THREE.Color(tint), [tint])
  useFrame(() => { light.current?.color.lerp(c, 0.03) })
  const geo = useMemo(() => {
    const a = new Float32Array(350 * 3)
    for (let i = 0; i < a.length; i += 3) { const v = new THREE.Vector3().randomDirection().multiplyScalar(80 + Math.random() * 50); a.set([v.x, v.y, v.z], i) }
    const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.BufferAttribute(a, 3)); return g
  }, [])
  useEffect(() => () => geo.dispose(), [geo])
  return (
    <>
      <fog attach="fog" args={['#0b1018', 55, 150]} />
      <ambientLight intensity={0.55} />
      <hemisphereLight ref={light} args={['#8fa3c0', '#0b1018', 1.1]} />
      <directionalLight position={[20, 30, 15]} intensity={1.6} />
      <gridHelper key={tint} args={[90, 30, tint, tint]} position={[0, -12, 0]} material-transparent material-opacity={0.13} />
      {stars && <points geometry={geo} raycast={() => null}><pointsMaterial color="#8fa3c0" size={0.25} transparent opacity={0.5} fog={false} /></points>}
    </>
  )
}

function Axes() {
  const pts = (x: number, y: number, z: number) => new Float32Array([-x, -y, -z, x, y, z])
  return <>{[[23, 0, 0], [0, 11, 0], [0, 0, 23]].map((a, i) => (
    <lineSegments key={i}><bufferGeometry><bufferAttribute attach="attributes-position" args={[pts(a[0], a[1], a[2]), 3]} /></bufferGeometry><lineBasicMaterial color="#5a6577" /></lineSegments>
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

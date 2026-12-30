import { Billboard, Line } from '@react-three/drei'
import { useFrame, useThree } from '@react-three/fiber'
import { useEffect, useMemo, useRef, useState } from 'react'
import * as THREE from 'three'
import { AGENTS } from '../components/Intelligence'
import { live, useStore } from '../lib/store'
import { calm, COLORS, phaseColor, R } from './layout'
import { Label } from './labels'
import { nodeAt } from './Universe'

const FLOOR = -R - 5.2
const ring = (r: number) => new THREE.RingGeometry(r - 0.03, r + 0.03, 160)

/** Gold coin with the bitcoin sign, drawn once into a texture. */
function useCoin() {
  const tex = useMemo(() => {
    const c = document.createElement('canvas'); c.width = c.height = 256
    const g = c.getContext('2d')!, f = g.createLinearGradient(40, 20, 216, 236)
    f.addColorStop(0, '#f6dc9a'); f.addColorStop(0.45, '#cf9d3f'); f.addColorStop(1, '#7d5a1f')
    g.fillStyle = f; g.beginPath(); g.arc(128, 128, 122, 0, 7); g.fill()
    g.lineWidth = 6; g.strokeStyle = '#4d3714'; g.beginPath(); g.arc(128, 128, 104, 0, 7); g.stroke()
    // The sign is drawn as a path, so that it does not depend on installed fonts.
    g.strokeStyle = '#2b1e08'; g.lineWidth = 19; g.lineJoin = 'round'; g.lineCap = 'round'
    g.save(); g.translate(128, 128); g.rotate(0.22)
    g.stroke(new Path2D('M-26-52V52M-44-52H8C46-52 46-4 8-4H-26M8-4C56-4 56 52 8 52H-44M-10-74V-54M14-74V-54M-10 54V74M14 54V74')); g.restore()
    const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = 4
    return t
  }, [])
  useEffect(() => () => tex.dispose(), [tex])
  return tex
}

/** Glass sphere: a rim that glows, a grid of dots, and a band of light that runs only while the backend scans. */
function Shell({ dots }: { dots: number }) {
  const running = useStore((s) => !!s.status?.progress.running), btc = useStore((s) => s.status?.btc.trend)
  const uni = useMemo(() => ({ t: { value: 0 }, scan: { value: 0 }, tint: { value: new THREE.Color(COLORS.info) }, k: { value: 1 } }), [])
  const dpr = useThree((s) => s.viewport.dpr)
  const geo = useMemo(() => {
    const p = new Float32Array(dots * 3)
    for (let i = 0; i < dots; i++) { const y = 1 - ((i + 0.5) / dots) * 2, a = i * 2.399963, c = Math.sqrt(1 - y * y); p.set([Math.cos(a) * c * R, y * R, Math.sin(a) * c * R], i * 3) }
    const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.BufferAttribute(p, 3)); return g
  }, [dots])
  useEffect(() => () => geo.dispose(), [geo])
  const grid = useMemo(() => {
    const v: number[] = [], add = (f: (a: number) => [number, number, number]) => { for (let i = 0; i < 72; i++) v.push(...f((i / 72) * Math.PI * 2), ...f(((i + 1) / 72) * Math.PI * 2)) }
    for (const l of [-60, -30, 0, 30, 60]) { const y = Math.sin((l * Math.PI) / 180) * R, c = Math.cos((l * Math.PI) / 180) * R; add((a) => [Math.cos(a) * c, y, Math.sin(a) * c]) }
    for (let m = 0; m < 6; m++) { const q = (m * Math.PI) / 6; add((a) => [Math.cos(a) * Math.cos(q) * R, Math.sin(a) * R, Math.cos(a) * Math.sin(q) * R]) }
    const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.Float32BufferAttribute(v, 3)); return g
  }, [])
  useEffect(() => () => grid.dispose(), [grid])
  const want = useMemo(() => new THREE.Color(btc == null || btc === 0 ? COLORS.info : COLORS.info).lerp(new THREE.Color((btc ?? 0) > 0 ? COLORS.up : (btc ?? 0) < 0 ? COLORS.down : COLORS.info), 0.25), [btc])
  useFrame((_, dt) => {
    uni.t.value += dt; uni.k.value = dpr
    uni.scan.value = THREE.MathUtils.damp(uni.scan.value, running ? 1 : 0, 5, dt)
    uni.tint.value.lerp(want, 0.04)
  })
  return (
    <group>
      <mesh raycast={() => null} renderOrder={-1}>
        <sphereGeometry args={[R - 0.05, 64, 48]} />
        <shaderMaterial transparent depthWrite={false} side={THREE.DoubleSide} blending={THREE.AdditiveBlending} uniforms={uni}
          vertexShader="varying vec3 vN; varying vec3 vV; varying float vY; void main(){ vec4 mv = modelViewMatrix * vec4(position,1.); vN = normalize(normalMatrix * normal); vV = normalize(-mv.xyz); vY = position.y; gl_Position = projectionMatrix * mv; }"
          fragmentShader={`varying vec3 vN; varying vec3 vV; varying float vY; uniform vec3 tint; uniform float t; uniform float scan;
            void main(){ float rim = pow(1. - abs(dot(vN, vV)), 3.2); float y = ${R.toFixed(1)} * (1. - 2. * fract(t * .42)); float band = exp(-pow((vY - y) * 1.6, 2.)) * scan; gl_FragColor = vec4(tint * (rim * .55 + band * .5), 1.); }`} />
      </mesh>
      <points geometry={geo} raycast={() => null}>
        <shaderMaterial transparent depthWrite={false} blending={THREE.AdditiveBlending} uniforms={uni}
          vertexShader={`uniform float t; uniform float scan; uniform float k; varying float vA; void main(){ vec4 mv = modelViewMatrix * vec4(position,1.); vec3 n = normalize(normalMatrix * normalize(position));
            float front = smoothstep(-.3, .6, n.z); float y = ${R.toFixed(1)} * (1. - 2. * fract(t * .42)); vA = mix(.07, .3, front) + exp(-pow((position.y - y) * 1.1, 2.)) * scan; gl_PointSize = 62. * k / -mv.z; gl_Position = projectionMatrix * mv; }`}
          fragmentShader="varying float vA; uniform vec3 tint; void main(){ float d = length(gl_PointCoord - .5); if (d > .5) discard; gl_FragColor = vec4(tint, vA * (1. - d * 1.4)); }" />
      </points>
      <lineSegments geometry={grid} raycast={() => null}><lineBasicMaterial color={COLORS.info} transparent opacity={0.07} depthWrite={false} blending={THREE.AdditiveBlending} /></lineSegments>
    </group>
  )
}

/** Metal base under the globe with a soft cone of light. Decoration. */
function Platform() {
  const rings = useMemo(() => [6.2, 7.6, 8.9].map(ring), [])
  useEffect(() => () => rings.forEach((r) => r.dispose()), [rings])
  return (
    <group position={[0, FLOOR, 0]}>
      <mesh position={[0, -0.6, 0]} raycast={() => null}><cylinderGeometry args={[9.2, 10.4, 1.1, 72]} /><meshStandardMaterial color="#1b2430" metalness={0.85} roughness={0.38} /></mesh>
      <mesh position={[0, 0.15, 0]} raycast={() => null}><cylinderGeometry args={[6.6, 7.2, 0.5, 72]} /><meshStandardMaterial color="#26313f" metalness={0.9} roughness={0.3} /></mesh>
      <mesh rotation={[Math.PI / 2, 0, 0]} raycast={() => null}><torusGeometry args={[9.25, 0.09, 8, 120]} /><meshStandardMaterial color={COLORS.gold} metalness={0.9} roughness={0.25} emissive={COLORS.gold} emissiveIntensity={0.25} /></mesh>
      {rings.map((g, i) => <mesh key={i} geometry={g} rotation={[-Math.PI / 2, 0, 0]} position={[0, i ? 0.02 : 0.44, 0]} raycast={() => null}><meshBasicMaterial color={i === 1 ? COLORS.gold : COLORS.info} transparent opacity={0.7} /></mesh>)}
      <mesh position={[0, 3.4, 0]} raycast={() => null}><cylinderGeometry args={[8, 5.4, 6, 48, 1, true]} />
        <shaderMaterial transparent depthWrite={false} side={THREE.DoubleSide} blending={THREE.AdditiveBlending} vertexShader="varying vec2 vU; void main(){ vU = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position,1.); }" fragmentShader="varying vec2 vU; void main(){ gl_FragColor = vec4(.13,.81,.9, .13 * pow(1. - vU.y, 2.)); }" /></mesh>
    </group>
  )
}

const at = AGENTS.map(() => new THREE.Vector3())
const TILT: [number, number, number][] = [[1.32, 0, 0.22], [1.72, 0.3, 0], [1.5, -0.34, 0]]

/** Orbits around the globe. On the first one travel the AI agents: they light up only while the backend runs them. */
function Orbits() {
  const active = useStore((s) => s.status?.ai.active), enabled = useStore((s) => s.status?.ai.enabled)
  const refs = useRef<(THREE.Group | null)[]>([]), still = useMemo(calm, [])
  useFrame((_, dt) => { if (!still) refs.current.forEach((g, i) => g?.rotateZ(dt * [0.06, -0.035, 0.02][i])) })
  const agents = active ? Object.values(active)[0] : undefined
  const ticks = useMemo(() => {
    const v: number[] = []
    for (let i = 0; i < 180; i++) { const a = (i / 180) * Math.PI * 2, r = R * 1.42, l = i % 15 ? 0.18 : 0.5; v.push(Math.cos(a) * r, Math.sin(a) * r, 0, Math.cos(a) * (r + l), Math.sin(a) * (r + l), 0) }
    const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.Float32BufferAttribute(v, 3)); return g
  }, [])
  useEffect(() => () => ticks.dispose(), [ticks])
  return (
    <>
      <group rotation={TILT[0]}><group ref={(g) => { refs.current[0] = g }}>
        <mesh raycast={() => null}><torusGeometry args={[R * 1.24, 0.05, 6, 180]} /><meshStandardMaterial color={COLORS.gold} metalness={0.9} roughness={0.25} emissive={COLORS.gold} emissiveIntensity={0.3} /></mesh>
        {AGENTS.map(([k, name], i) => {
          const st = agents?.[k], t = (i / AGENTS.length) * Math.PI * 2
          const c = st === 'running' ? COLORS.ai : st === 'done' ? COLORS.up : st === 'failed' ? COLORS.down : enabled ? '#7a6bb0' : '#3a4656'
          return (
            <group key={k} position={[Math.cos(t) * R * 1.24, Math.sin(t) * R * 1.24, 0]}>
              <mesh raycast={() => null} scale={st === 'running' ? 1.5 : 1}><octahedronGeometry args={[0.34]} /><meshStandardMaterial color={c} emissive={c} emissiveIntensity={st ? 1.2 : 0.35} metalness={0.4} roughness={0.3} /></mesh>
              {st && <Label at={() => refs.current[0]?.children[i + 1]?.getWorldPosition(at[i])} lift={0.7}><span className="rounded bg-panel/80 px-1 text-[10px] text-soft">{name}</span></Label>}
            </group>)
        })}
      </group></group>
      <group rotation={TILT[1]}><group ref={(g) => { refs.current[1] = g }}><lineSegments geometry={ticks} raycast={() => null}><lineBasicMaterial color={COLORS.info} transparent opacity={0.35} /></lineSegments></group></group>
      <group rotation={TILT[2]}><group ref={(g) => { refs.current[2] = g }}><mesh raycast={() => null}><torusGeometry args={[R * 1.33, 0.025, 4, 180, Math.PI * 1.55]} /><meshBasicMaterial color={COLORS.info} transparent opacity={0.45} /></mesh></group></group>
    </>
  )
}

/** The centre shows the engine state sent by the backend through its colour. */
function Heart() {
  const phase = useStore((s) => s.status?.phase), select = useStore((s) => s.select), coin = useCoin()
  const cage = useRef<THREE.Mesh>(null), light = useRef<THREE.PointLight>(null), glow = useRef<THREE.SpriteMaterial>(null), still = useMemo(calm, [])
  const color = useMemo(() => new THREE.Color(phaseColor(phase)), [phase])
  const soft = useMemo(() => {
    const c = document.createElement('canvas'); c.width = c.height = 128
    const g = c.getContext('2d')!, f = g.createRadialGradient(64, 64, 0, 64, 64, 64); f.addColorStop(0, '#fff'); f.addColorStop(0.35, '#ffffff66'); f.addColorStop(1, '#ffffff00'); g.fillStyle = f; g.fillRect(0, 0, 128, 128)
    return new THREE.CanvasTexture(c)
  }, [])
  useEffect(() => () => soft.dispose(), [soft])
  useFrame((_, dt) => {
    const v = phase === 'SCANNING' || phase === 'ANALYZING' ? 0.9 : 0.15
    if (cage.current && !still) { cage.current.rotateY(dt * v); cage.current.rotateX(dt * v * 0.4) }
    if (cage.current) (cage.current.material as THREE.MeshBasicMaterial).color.lerp(color, 0.08)
    glow.current?.color.lerp(color, 0.08); light.current?.color.lerp(color, 0.08)
  })
  return (
    <group>
      <sprite scale={13} raycast={() => null}><spriteMaterial ref={glow} map={soft} transparent opacity={0.3} depthWrite={false} blending={THREE.AdditiveBlending} /></sprite>
      <Billboard><mesh onClick={(e) => { e.stopPropagation(); select('BTCUSDT') }}><circleGeometry args={[2.5, 64]} /><meshBasicMaterial map={coin} toneMapped={false} /></mesh></Billboard>
      <mesh ref={cage} raycast={() => null}><icosahedronGeometry args={[3.7, 1]} /><meshBasicMaterial wireframe transparent opacity={0.3} /></mesh>
      <pointLight ref={light} intensity={90} distance={45} />
    </group>
  )
}

export function Core({ dots, globe }: { dots: number; globe: boolean }) {
  return <><Heart />{globe && <><Shell dots={dots} /><Orbits /><Platform /></>}</>
}

/** Lines from the core to the best setups and to open positions. */
export function Links() {
  const held = useStore((s) => s.positions), top = useStore((s) => s.status?.lists.top) ?? []
  return <>
    {top.filter((t) => !held.some((p) => p.symbol === t)).map((s) => <Beam key={`t${s}`} symbol={s} color={COLORS.gold} opacity={0.35} />)}
    {held.map((p) => <Beam key={p.symbol} symbol={p.symbol} opacity={0.75} color={p.state !== 'OPEN' ? COLORS.warn : p.side === 'LONG' ? COLORS.up : COLORS.down} />)}
  </>
}
function Beam({ symbol, color, opacity }: { symbol: string; color: string; opacity: number }) {
  const ref = useRef<any>(null)
  useFrame(() => { const p = nodeAt.get(symbol), l = ref.current; if (l) { l.visible = !!p; if (p) l.geometry.setPositions([p.x * 0.25, p.y * 0.25, p.z * 0.25, p.x, p.y, p.z]) } })
  return <Line ref={ref} points={[[0, 0, 0], [0, 0.01, 0]]} color={color} lineWidth={1.6} transparent opacity={opacity} depthWrite={false} raycast={() => null} />
}

const LIFE = { opportunity: 3500, submitted: 5000, filled: 2500, closed: 3500 }
/** Moving light. Each one exists only because the backend reported an opportunity, a submission, a confirmed fill or a close. */
export function Execution() {
  const [, tick] = useState(0)
  const seen = useRef(0)
  useFrame(() => {
    const now = performance.now()
    const n = live.fx.filter((f) => now - f.at < LIFE[f.kind]).length
    const key = n * 1e6 + (live.fx.at(-1)?.at ?? 0)
    if (key !== seen.current) { seen.current = key; tick((x) => x + 1) }
  })
  const now = performance.now()
  return <>{live.fx.filter((f) => now - f.at < LIFE[f.kind] && nodeAt.has(f.symbol)).map((f) => <Fx key={`${f.kind}${f.at}`} f={f} />)}</>
}
function Fx({ f }: { f: (typeof live.fx)[number] }) {
  const dot = useRef<THREE.Mesh>(null), travels = f.kind === 'submitted' || f.kind === 'opportunity'
  const c = f.kind === 'opportunity' ? COLORS.gold : f.kind === 'submitted' ? COLORS.warn : f.kind === 'filled' ? COLORS.up : f.data.net_pnl >= 0 ? COLORS.up : COLORS.down
  useFrame(({ camera }) => {
    const p = nodeAt.get(f.symbol), d = dot.current
    if (!p || !d) return
    const t = (performance.now() - f.at) / LIFE[f.kind]
    if (travels) { const k = (t * 4) % 1; d.position.copy(p).multiplyScalar(f.kind === 'opportunity' ? 1 - 0.75 * k : 0.25 + 0.75 * k); return } // opportunity: market to core, order: core to market
    d.position.copy(p); d.lookAt(camera.position); d.scale.setScalar(1 + t * 4)
    ;(d.material as THREE.MeshBasicMaterial).opacity = Math.max(0, 1 - t)
  })
  return (
    <mesh ref={dot} raycast={() => null}>
      {travels ? <sphereGeometry args={[0.28, 16, 12]} /> : <ringGeometry args={[0.85, 1, 48]} />}
      <meshBasicMaterial color={c} transparent side={THREE.DoubleSide} depthWrite={false} toneMapped={false} />
    </mesh>
  )
}

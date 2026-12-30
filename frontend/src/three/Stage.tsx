import { Billboard, Environment, Lightformer } from '@react-three/drei'
import { Canvas, useFrame, useThree } from '@react-three/fiber'
import { Component, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import * as THREE from 'three'
import { CoinPicture } from '../art/Art'
import { drawCoin } from '../art/scenery'
import { base, spct } from '../lib/format'
import { live, useStore } from '../lib/store'
import { calm, COLORS, LEVEL, nodeColor, phaseColor, QUALITY, software, type Level } from './layout'
import { Ticker } from './Scene'

class Guard extends Component<{ children: ReactNode; fallback: ReactNode }, { bad: boolean }> { state = { bad: false }; static getDerivedStateFromError() { return { bad: true } } render() { return this.state.bad ? this.props.fallback : this.props.children } }
const webgl = () => { try { return !!document.createElement('canvas').getContext('webgl2') } catch { return false } }
/** The coin as a flat picture, when 3D is off or not available. */
export const FlatCoin = () => <div className="absolute inset-0 grid place-items-center pb-[12%]"><CoinPicture className="aspect-square h-[58%]" /></div>

export default function Stage() {
  const { quality, autoLevel } = useStore(), [ok] = useState(webgl), [lost, setLost] = useState(false)
  const level: Level = quality === 'auto' || quality === 'off' ? (software() ? 0 : autoLevel) : LEVEL[quality]
  if (!ok || lost) return <FlatCoin />
  return (
    <Guard fallback={<FlatCoin />}>
      <Canvas className="!absolute inset-0" dpr={Math.min(devicePixelRatio || 1, QUALITY[level].dpr)} frameloop="demand" camera={{ position: [0, 2.6, 19], fov: 33 }} gl={{ alpha: true, antialias: level > 0 && !software() }}
        onCreated={({ gl, camera }) => { camera.lookAt(0, -0.75, 0); gl.domElement.addEventListener('webglcontextlost', (e) => { e.preventDefault(); setLost(true) }) }}>
        <Ticker fps={[12, 24, 30, 60][level]} />
        <Fit />
        <ambientLight intensity={0.5} /><directionalLight position={[-6, 8, 10]} intensity={2.2} color="#ffe2bd" /><directionalLight position={[9, 2, -4]} intensity={3} color="#9a7bff" /><pointLight position={[0, -3.4, 3]} intensity={70} color="#ff8a1e" />
        {level > 0 && !software() && <Environment resolution={64} frames={1}><Lightformer intensity={3} color="#ffd9a0" position={[-4, 5, 6]} scale={[6, 3, 1]} /><Lightformer intensity={2} color="#ff8a1e" position={[0, -5, 4]} scale={[9, 2, 1]} /><Lightformer intensity={1.6} color="#8f7dff" position={[7, 1, 1]} scale={[2, 6, 1]} /></Environment>}
        <BigCoin size={level > 1 ? 1536 : 768} /><Platform segments={level ? 128 : 64} /><Satellites />{level > 0 && <Sparks n={[0, 90, 180, 320][level]} />}
      </Canvas>
    </Guard>
  )
}
/** Keeps coin and orbits inside narrow frames. */
function Fit() { const { camera, size } = useThree(); useEffect(() => { const c = camera as THREE.PerspectiveCamera; c.fov = Math.min(62, 33 * Math.max(1, 1.66 / (size.width / size.height))); c.updateProjectionMatrix() }, [size]); return null }

const Y = 1.05, FLOOR = -4.1
const phaseTint = (p?: string) => (!p || p === 'IDLE' ? '#ff9422' : phaseColor(p))
const texture = (n: number, draw: (g: CanvasRenderingContext2D) => void, color = true) => { const c = document.createElement('canvas'); c.width = c.height = n; draw(c.getContext('2d')!); const t = new THREE.CanvasTexture(c); if (color) t.colorSpace = THREE.SRGBColorSpace; return t }

function BigCoin({ size }: { size: number }) {
  const ref = useRef<THREE.Group>(null), still = useMemo(calm, []), select = useStore((s) => s.select)
  const [map, bump, glow] = useMemo(() => [texture(size, (g) => drawCoin(g, size)), texture(size / 2, (g) => drawCoin(g, size / 2, true), false),
    texture(128, (g) => { const f = g.createRadialGradient(64, 64, 20, 64, 64, 64); f.addColorStop(0, 'rgba(255,150,50,.9)'); f.addColorStop(0.6, 'rgba(255,130,30,.32)'); f.addColorStop(1, 'rgba(255,120,20,0)'); g.fillStyle = f; g.fillRect(0, 0, 128, 128) })], [size])
  useEffect(() => () => { map.dispose(); bump.dispose(); glow.dispose() }, [map, bump, glow])
  useFrame(({ clock }) => { if (ref.current && !still) { ref.current.rotation.y = Math.sin(clock.elapsedTime * 0.45) * 0.42; ref.current.position.y = Y + Math.sin(clock.elapsedTime * 0.8) * 0.07 } })
  return (
    <>
      <sprite position={[0, Y, -1.2]} scale={12.5}><spriteMaterial map={glow} transparent opacity={0.75} depthWrite={false} blending={THREE.AdditiveBlending} /></sprite>
      <group ref={ref} position={[0, Y, 0]} onClick={(e) => { e.stopPropagation(); select('BTCUSDT') }}>
        {[1, -1].map((s) => <mesh key={s} position={[0, 0, 0.29 * s]} rotation={[0, s > 0 ? 0 : Math.PI, 0]}><circleGeometry args={[3.5, 96]} /><meshStandardMaterial map={map} bumpMap={bump} bumpScale={2.2} metalness={0.45} roughness={0.42} emissiveMap={map} emissive="#ff9a3c" emissiveIntensity={0.42} /></mesh>)}
        <mesh rotation={[Math.PI / 2, 0, 0]}><cylinderGeometry args={[3.52, 3.52, 0.58, 128, 1, true]} /><meshStandardMaterial color="#a8641c" metalness={0.85} roughness={0.32} emissive="#6b3205" emissiveIntensity={0.5} /></mesh>
        {[0.29, -0.29].map((z) => <mesh key={z} position={[0, 0, z]}><torusGeometry args={[3.5, 0.075, 10, 128]} /><meshStandardMaterial color="#ffd08a" metalness={0.8} roughness={0.25} emissive="#ff9a30" emissiveIntensity={0.9} /></mesh>)}
      </group>
    </>
  )
}

/** Base with a column of light. Its colour is the state the backend reports; the inner ring turns only while it works. */
function Platform({ segments }: { segments: number }) {
  const phase = useStore((s) => s.status?.phase), working = phase === 'SCANNING' || phase === 'ANALYZING', still = useMemo(calm, []), spin = useRef<THREE.Group>(null)
  const uni = useMemo(() => ({ t: { value: 0 }, tint: { value: new THREE.Color('#ff9422') } }), []), want = useMemo(() => new THREE.Color(phaseTint(phase)), [phase]), ring = useRef<THREE.MeshBasicMaterial>(null)
  useFrame((_, dt) => { if (!still) uni.t.value += dt; uni.tint.value.lerp(want, 0.1); ring.current?.color.copy(uni.tint.value); if (working && !still) spin.current?.rotateY(dt * 1.2) })
  const metal = <meshStandardMaterial color="#1c1512" metalness={0.85} roughness={0.36} />
  return (
    <group position={[0, FLOOR, 0]}>
      <mesh position={[0, -0.95, 0]}><cylinderGeometry args={[6.9, 7.5, 0.7, segments]} />{metal}</mesh><mesh position={[0, -0.38, 0]}><cylinderGeometry args={[5.5, 6, 0.55, segments]} />{metal}</mesh><mesh position={[0, 0, 0]}><cylinderGeometry args={[3.7, 4.2, 0.4, segments]} />{metal}</mesh>
      {([[6.92, -0.6, 0.06, '#ff9422'], [7.42, -1.24, 0.035, '#ff9422'], [5.52, -0.1, 0.05, '#ffb45c'], [3.72, 0.2, 0.05, '#ffd9a6'], [4.6, -0.1, 0.03, '#8a78ff']] as const).map(([r, y, w, c]) => <mesh key={r} position={[0, y, 0]} rotation={[Math.PI / 2, 0, 0]}><torusGeometry args={[r, w, 6, segments]} /><meshBasicMaterial color={c} toneMapped={false} /></mesh>)}
      <mesh position={[0, 0.215, 0]} rotation={[-Math.PI / 2, 0, 0]}><ringGeometry args={[2.1, 2.4, segments]} /><meshBasicMaterial ref={ring} toneMapped={false} /></mesh>
      <mesh position={[0, 0.21, 0]} rotation={[-Math.PI / 2, 0, 0]}><circleGeometry args={[1.3, 48]} /><meshBasicMaterial color="#d9d0ff" toneMapped={false} /></mesh>
      <group ref={spin}>{Array.from({ length: 24 }, (_, i) => { const a = (i / 24) * Math.PI * 2; return <mesh key={i} position={[Math.cos(a) * 3.05, 0.22, Math.sin(a) * 3.05]} rotation={[0, -a, 0]}><boxGeometry args={[0.42, 0.02, i % 6 ? 0.08 : 0.3]} /><meshBasicMaterial color={i % 6 ? '#b8641a' : '#ffd08a'} toneMapped={false} /></mesh> })}</group>
      {([[1.1, 0.35, 11, 1], [3.6, 2.2, 4.2, 0.42]] as const).map(([top, bottom, h, k]) => (
        <mesh key={h} position={[0, h / 2 + 0.2, 0]} renderOrder={h > 9 ? -1 : 2}><cylinderGeometry args={[top, bottom, h, 48, 1, true]} />
          <shaderMaterial transparent depthWrite={false} side={THREE.DoubleSide} blending={THREE.AdditiveBlending} uniforms={uni} defines={{ K: k.toFixed(2) }}
            vertexShader="varying vec2 vU; varying float vF; void main(){ vU = uv; vec4 mv = modelViewMatrix * vec4(position,1.); vF = abs(dot(normalize(normalMatrix * normal), normalize(-mv.xyz))); gl_Position = projectionMatrix * mv; }"
            fragmentShader="varying vec2 vU; varying float vF; uniform float t; uniform vec3 tint; void main(){ float s = .75 + .25 * sin(vU.y * 60. - t * 5.); gl_FragColor = vec4(mix(tint, vec3(1.,.85,.65), .35), K * pow(vF, 1.6) * s * pow(1. - vU.y, 1.3) * .62); }" /></mesh>))}
    </group>
  )
}

/** Dust in the column of light. Decoration. */
function Sparks({ n }: { n: number }) {
  const uni = useMemo(() => ({ t: { value: 0 } }), []), still = useMemo(calm, [])
  const geo = useMemo(() => { const p = new Float32Array(n * 3); for (let i = 0; i < n; i++) { const a = Math.random() * 7, r = 0.6 + 4.2 * Math.random() ** 0.7; p.set([Math.cos(a) * r, Math.random() * 9, Math.sin(a) * r], i * 3) } const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.BufferAttribute(p, 3)); return g }, [n])
  useEffect(() => () => geo.dispose(), [geo]); useFrame((_, dt) => { if (!still) uni.t.value += dt })
  return <points geometry={geo} position={[0, FLOOR, 0]} frustumCulled={false}><shaderMaterial transparent depthWrite={false} blending={THREE.AdditiveBlending} uniforms={uni}
    vertexShader="uniform float t; varying float vA; void main(){ vec3 p = position; p.y = mod(p.y + t * (.25 + fract(p.x * 9.) * .5), 9.); vA = smoothstep(0., 1., p.y) * (1. - p.y / 9.); vec4 mv = modelViewMatrix * vec4(p,1.); gl_PointSize = 70. / -mv.z; gl_Position = projectionMatrix * mv; }"
    fragmentShader="varying float vA; void main(){ float d = length(gl_PointCoord - .5) * 2.; gl_FragColor = vec4(1.,.68,.3, vA * max(0., 1. - d)); }" /></points>
}

/** Six markets that sway on three orbits: open positions first, then the best setups, then the largest markets. A click selects one. */
function Satellites() {
  const { positions: held, setups, status } = useStore(), version = useStore((s) => s.version), still = useMemo(calm, []), refs = useRef<(THREE.Group | null)[]>([])
  const markets = useStore((s) => s.markets), top = status?.lists.top?.join()
  const big = useMemo(() => [...markets.values()].filter((m) => m.eligible && m.symbol !== 'BTCUSDT').sort((a, b) => b.turnover - a.turnover).slice(0, 7).map((m) => m.symbol).join(), [version])
  const names = useMemo(() => [...new Set([...held.map((p) => p.symbol), ...(top ? top.split(',') : []), ...setups.map((s) => s.symbol), ...big.split(',')])].filter((s) => s && markets.has(s)).slice(0, 6), [held, top, setups, big])
  const orbits = useMemo(() => [0, 1, 2].map((k) => { const p: number[] = []; for (let i = 0; i <= 160; i++) p.push(...place((i / 160) * Math.PI * 2, k)); return new THREE.BufferGeometry().setAttribute('position', new THREE.Float32BufferAttribute(p, 3)) }), [])
  useEffect(() => () => orbits.forEach((g) => g.dispose()), [orbits])
  const rings = useMemo(() => orbits.map((g, k) => new THREE.Line(g, new THREE.LineBasicMaterial({ color: k ? '#9a8cff' : '#ffc88a', transparent: true, opacity: 0.6 }))), [orbits])
  useFrame(({ clock }) => { const t = still ? 0 : 0.16 * Math.sin(clock.elapsedTime * 0.25); refs.current.forEach((g, i) => { if (!g) return; g.position.set(...place(START[i] + (i % 2 ? -t : t), seat(i))); const f = live.fx.find((x) => x.symbol === names[i] && performance.now() - x.at < 2500); g.scale.setScalar(f ? 1.35 : 1) }) })
  return (
    <>
      {rings.map((l, i) => <primitive key={i} object={l} />)}
      {names.map((s, i) => <group key={s} ref={(g) => { refs.current[i] = g }}><Badge symbol={s} /></group>)}
    </>
  )
}
/** Beside the coin, never in front of it. */
const START = [0.42, 2.72, 3.55, 5.86, 3.0, 0.14], seat = (i: number) => (i < 4 ? i % 2 : 2)
const place = (a: number, k: number): [number, number, number] => { const x = Math.cos(a) * (k === 2 ? 7.7 : 6.5), z = Math.sin(a) * 4.6, q = [-0.26, 0.3, 0][k]; return [x * Math.cos(q), Y - 0.1 + x * Math.sin(q) + z * 0.12, z] }
function Badge({ symbol }: { symbol: string }) {
  const m = useStore((s) => s.markets.get(symbol)), side = useStore((s) => s.positions.find((p) => p.symbol === symbol)?.side), isTop = useStore((s) => !!s.status?.lists.top?.includes(symbol)), select = useStore((s) => s.select)
  useStore((s) => s.version)
  const color = m ? nodeColor(m, side, isTop) : COLORS.off, change = spct(m?.change, 1), name = base(symbol)
  const map = useMemo(() => texture(192, (g) => {
    g.fillStyle = 'rgba(12,8,6,.94)'; g.beginPath(); g.arc(96, 96, 84, 0, 7); g.fill(); g.lineWidth = 7; g.strokeStyle = color; g.shadowColor = color; g.shadowBlur = 14; g.stroke(); g.shadowBlur = 0
    g.lineWidth = 1.5; g.globalAlpha = 0.5; g.beginPath(); g.arc(96, 96, 71, 0, 7); g.stroke(); g.globalAlpha = 1
    g.textAlign = 'center'; g.fillStyle = '#fff'; const px = Math.min(50, 215 / Math.max(3, name.length)); g.font = `700 ${px}px "Roboto Condensed Variable", sans-serif`; g.fillText(name, 96, 101); g.font = '500 27px "Roboto Condensed Variable", sans-serif'; g.fillStyle = '#d8cbbb'; g.fillText(change, 96, 134)
  }), [color, change, name])
  useEffect(() => () => map.dispose(), [map])
  return <Billboard><mesh onClick={(e) => { e.stopPropagation(); select(symbol) }} onPointerOver={() => { document.body.style.cursor = 'pointer' }} onPointerOut={() => { document.body.style.cursor = '' }}><circleGeometry args={[0.95, 48]} /><meshBasicMaterial map={map} transparent toneMapped={false} /></mesh></Billboard>
}

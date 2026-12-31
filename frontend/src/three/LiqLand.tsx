import { Line } from '@react-three/drei'
import { useFrame } from '@react-three/fiber'
import { useEffect, useMemo, useRef } from 'react'
import * as THREE from 'three'
import { big, price as fmt, spct } from '../lib/format'
import { risen } from '../lib/intro'
import { across, COLUMNS, high, HOURS, rowOf, scaleOf, type Liq } from '../lib/liq'
import { Label } from './labels'
import { calm, COLORS } from './layout'

const W = 15, DEPTH = 17.6, HIGH = 3.4, FRONT = 5.4, DZ = DEPTH / HOURS, MAX = 1500
const UP = new THREE.Color(COLORS.up), DOWN = new THREE.Color(COLORS.down)
/** One hue from dark to light: more USDT is lighter. */
const HEAT = ['#0b0c0f', '#3a2606', '#8a5a05', '#f7a600', '#ffe6a3'].map((c) => new THREE.Color(c))
const heat = (v: number, out: THREE.Color) => { const x = Math.min(0.999, Math.max(0, v)) * (HEAT.length - 1), i = Math.floor(x); return out.copy(HEAT[i]).lerp(HEAT[i + 1], x - i) }
const x = (c: number) => ((c + 0.5) / COLUMNS - 0.5) * W

/** Estimated liquidation levels: price from left to right, 72 hours from back to front. Pillars are liquidations the exchange reported. */
export function LiqLand({ liq }: { liq: Liq }) {
  const still = useMemo(calm, []), group = useRef<THREE.Group>(null), bars = useRef<THREE.InstancedMesh>(null), pillars = useRef<THREE.InstancedMesh>(null)
  const rows = liq.grid.length, top = useMemo(() => scaleOf(liq.grid), [liq]), at = (r: number, c: number) => (r < rows ? high(liq.grid[rows - 1 - r][c], top) : 0) // row 0 is now
  const [fill, lines] = useMemo(() => {
    const pos = new Float32Array(rows * COLUMNS * 3), col = new Float32Array(rows * COLUMNS * 3), dim = new Float32Array(rows * COLUMNS * 3), f: number[] = [], l: number[] = [], k = new THREE.Color()
    for (let r = 0; r < rows; r++) for (let c = 0; c < COLUMNS; c++) {
      const i = r * COLUMNS + c, v = at(r, c); pos.set([x(c), v * HIGH, -r * DZ], i * 3); heat(v, k)
      const age = 1 - 0.55 * (r / HOURS); col.set([k.r * age * 1.1, k.g * age * 1.1, k.b * age * 1.1], i * 3); dim.set([k.r * age * 0.42, k.g * age * 0.42, k.b * age * 0.42], i * 3)
      if (c < COLUMNS - 1) { l.push(i, i + 1); if (r < rows - 1) f.push(i, i + 1, i + COLUMNS, i + 1, i + COLUMNS + 1, i + COLUMNS) }
    }
    const make = (index: number[], c: Float32Array) => { const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.BufferAttribute(pos, 3)); g.setAttribute('color', new THREE.BufferAttribute(c, 3)); g.setIndex(index); return g }
    return [make(f, dim), make(l, col)]
  }, [liq])
  useEffect(() => () => { fill.dispose(); lines.dispose() }, [fill, lines])

  const path = useMemo(() => { // hourly closes on top of the landscape; hours outside the shown prices are left out
    const pts = liq.path.map((p, i) => { const a = across(liq, p), r = rows - 1 - i; return a == null ? null : new THREE.Vector3((a - 0.5) * W, at(r, Math.min(COLUMNS - 1, Math.floor(a * COLUMNS))) * HIGH + 0.09, -r * DZ) })
    return pts.flatMap((p, i) => (p && pts[i + 1] ? [p, pts[i + 1]!] : []))
  }, [liq])

  const m = useMemo(() => new THREE.Matrix4(), [])
  const facts = useMemo(() => {
    const seen = liq.recorded.map((q) => ({ ...q, r: rowOf(liq, q.hour) })).filter((q) => q.r != null).sort((a, b) => b.usdt - a.usdt).slice(0, MAX), max = seen[0]?.usdt ?? 1
    return seen.map((q) => ({ x: x(q.column) + (q.side === 'LONG' ? -0.02 : 0.02), y: at(q.r!, q.column) * HIGH, z: -q.r! * DZ, h: 0.12 + 1.9 * Math.sqrt(q.usdt / max), side: q.side }))
  }, [liq])
  const heights = useMemo(() => new Float32Array(COLUMNS), [])
  const paint = (now: number, k: number) => {
    const b = bars.current, p = pillars.current; if (!b || !p) return
    for (let c = 0; c < COLUMNS; c++) { heights[c] += (at(0, c) - heights[c]) * k; const v = Math.max(0.004, heights[c] * HIGH * risen(now, Math.abs(c - COLUMNS / 2) * 8, 700)); m.makeScale((W / COLUMNS) * 0.72, v, 0.3).setPosition(x(c), v / 2, FRONT); b.setMatrixAt(c, m) }
    const g = risen(now, 900, 700)
    facts.forEach((q, i) => { const h = Math.max(0.001, q.h * g); m.makeScale(0.075, h, 0.075).setPosition(q.x, q.y + h / 2, q.z); p.setMatrixAt(i, m) })
    p.count = facts.length; b.instanceMatrix.needsUpdate = p.instanceMatrix.needsUpdate = true
  }
  useEffect(() => {
    const b = bars.current!, p = pillars.current!
    for (let c = 0; c < COLUMNS; c++) b.setColorAt(c, (liq.low + ((c + 0.5) / COLUMNS) * (liq.high - liq.low) < liq.price ? UP : DOWN).clone().multiplyScalar(1.2))
    facts.forEach((q, i) => p.setColorAt(i, (q.side === 'LONG' ? UP : DOWN).clone().multiplyScalar(1.9)))
    b.instanceColor!.needsUpdate = true; if (p.instanceColor) p.instanceColor.needsUpdate = true
    paint(performance.now(), still ? 1 : 0)
  }, [liq, facts])
  useFrame((_, dt) => { const now = performance.now(); if (group.current) group.current.scale.y = Math.max(0.001, risen(now, 400)); paint(now, still ? 1 : 1 - Math.exp(-dt * 7)) })

  const tag = (t: React.ReactNode, c: string) => <div className="num rounded bg-panel/85 px-1.5 py-0.5 text-center text-[11.5px] leading-[14px] whitespace-nowrap" style={{ color: c }}>{t}</div>
  const marks = [...liq.clusters.LONG.slice(0, 2).map((q) => [q, COLORS.up] as const), ...liq.clusters.SHORT.slice(0, 2).map((q) => [q, COLORS.down] as const)].flatMap(([q, c]) => { const a = across(liq, q.price); return a == null ? [] : [{ q, c, v: new THREE.Vector3((a - 0.5) * W, Math.max(...[-2, -1, 0, 1, 2].map((d) => at(0, Math.min(COLUMNS - 1, Math.max(0, Math.floor(a * COLUMNS) + d))))) * HIGH + 0.25, FRONT) }] })
  const reach = spct(liq.high / liq.price - 1, 0).replace('+', '')
  return (
    <>
      <instancedMesh ref={bars} args={[undefined, undefined, COLUMNS]} frustumCulled={false} raycast={() => null}><boxGeometry /><meshStandardMaterial roughness={0.35} metalness={0.1} emissive="#ffffff" emissiveIntensity={0.03} /></instancedMesh>
      <group ref={group} position={[0, 0, FRONT - 0.5]}>
        {rows > 1 && <><mesh geometry={fill} frustumCulled={false} raycast={() => null}><meshBasicMaterial vertexColors side={THREE.DoubleSide} polygonOffset polygonOffsetFactor={1} polygonOffsetUnits={1} /></mesh>
          <lineSegments geometry={lines} frustumCulled={false} raycast={() => null}><lineBasicMaterial vertexColors toneMapped={false} /></lineSegments></>}
        {path.length > 1 && <Line points={path} segments color="#ffffff" lineWidth={2.2} depthTest={false} renderOrder={2} raycast={() => null} />}
        <instancedMesh ref={pillars} args={[undefined, undefined, MAX]} frustumCulled={false} raycast={() => null}><boxGeometry /><meshBasicMaterial toneMapped={false} /></instancedMesh>
      </group>
      <mesh position={[0, 0.02, FRONT + 0.35]} rotation={[-Math.PI / 2, 0, 0]} raycast={() => null}><planeGeometry args={[0.07, 0.8]} /><meshBasicMaterial color={COLORS.gold} toneMapped={false} /></mesh>
      {marks.map(({ q, c, v }) => <Label key={`${c}${q.price}`} at={() => v}>{tag(<>{fmt(q.price)}<br /><b>{big(q.usdt)}</b></>, c)}</Label>)}
      {rows > 1 && [24, 48, 72].map((h) => <Label key={h} at={() => ago[h]}><span className="num rounded bg-bg/70 px-1 text-[11px] whitespace-nowrap text-soft">{h}h ago</span></Label>)}
      {rows > 1 && <><Label at={() => LEFT} top>{tag(`Longs at risk, −${reach}`, COLORS.up)}</Label><Label at={() => RIGHT} top>{tag(`Shorts at risk, +${reach}`, COLORS.down)}</Label></>}
    </>
  )
}
const LEFT = new THREE.Vector3(-W * 0.22, -0.4, FRONT + 0.4), RIGHT = new THREE.Vector3(W * 0.22, -0.4, FRONT + 0.4)
const ago: Record<number, THREE.Vector3> = Object.fromEntries([24, 48, 72].map((h) => [h, new THREE.Vector3(-W / 2 - 0.5, 0.1, FRONT - 0.5 - h * DZ)]))

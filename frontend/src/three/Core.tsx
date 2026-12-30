import { Line } from '@react-three/drei'
import { useFrame } from '@react-three/fiber'
import { useMemo, useRef, useState } from 'react'
import * as THREE from 'three'
import { live, useStore } from '../lib/store'
import { COLORS, phaseColor } from './layout'
import { Label } from './labels'
import { nodeAt } from './Universe'

const AGENTS = ['trend', 'momentum', 'liquidity', 'regime', 'risk', 'final']
const agentAt = AGENTS.map(() => new THREE.Vector3())
const SPEED: Record<string, number> = { SCANNING: 1.6, ANALYZING: 2.2, 'ORDER SUBMITTED': 2.6, EMERGENCY: 0.05, ERROR: 0.05, STARTING: 0.4 }

/** The centre shows the engine state sent by the backend. Agent satellites light up only while that agent runs. */
export function Core() {
  const phase = useStore((s) => s.status?.phase)
  const scanning = useStore((s) => s.status?.progress.running)
  const active = useStore((s) => s.status?.ai.active)
  const enabled = useStore((s) => s.status?.ai.enabled)
  const shell = useRef<THREE.Mesh>(null), inner = useRef<THREE.Mesh>(null), ring = useRef<THREE.Mesh>(null), sats = useRef<THREE.Group>(null)
  const color = useMemo(() => new THREE.Color(phaseColor(phase)), [phase])
  const agents = active ? Object.values(active)[0] : undefined
  useFrame(({ clock }, dt) => {
    const v = SPEED[phase ?? ''] ?? 0.25
    shell.current?.rotateY(dt * v); shell.current?.rotateX(dt * v * 0.4)
    sats.current?.rotateY(dt * 0.35)
    if (inner.current) {
      inner.current.scale.setScalar(1 + 0.05 * Math.sin(clock.elapsedTime * (1 + v * 2)))
      const m = inner.current.material as THREE.MeshStandardMaterial
      m.color.lerp(color, 0.08); m.emissive.lerp(color, 0.08)
    }
    if (ring.current) {
      ring.current.visible = !!scanning
      const t = (clock.elapsedTime * 0.8) % 1
      ring.current.scale.setScalar(3 + t * 27)
      ;(ring.current.material as THREE.MeshBasicMaterial).opacity = 0.35 * (1 - t)
    }
  })
  return (
    <group>
      <mesh ref={inner}><icosahedronGeometry args={[1.7, 4]} /><meshStandardMaterial emissiveIntensity={0.55} roughness={0.25} /></mesh>
      <mesh ref={shell}><icosahedronGeometry args={[2.7, 1]} /><meshBasicMaterial color={color} wireframe transparent opacity={0.4} /></mesh>
      <pointLight color={color} intensity={60} distance={30} />
      <mesh ref={ring} rotation={[-Math.PI / 2, 0, 0]}><ringGeometry args={[0.985, 1, 96]} /><meshBasicMaterial color={COLORS.info} transparent side={THREE.DoubleSide} depthWrite={false} /></mesh>
      <group ref={sats}>
        {AGENTS.map((a, i) => {
          const st = agents?.[a], t = (i / AGENTS.length) * Math.PI * 2
          const c = st === 'running' ? COLORS.ai : st === 'done' ? COLORS.up : st === 'failed' ? COLORS.down : enabled ? '#6d5a8c' : '#3a4353'
          return (
            <group key={a} position={[Math.cos(t) * 4.3, 0, Math.sin(t) * 4.3]}>
              <mesh><sphereGeometry args={[st === 'running' ? 0.34 : 0.22, 16, 12]} /><meshBasicMaterial color={c} /></mesh>
              {st && <Label at={() => sats.current?.children[i]?.getWorldPosition(agentAt[i])} lift={0.6}><div className="text-[10px] text-soft">{a}</div></Label>}
            </group>
          )
        })}
      </group>
    </group>
  )
}

/** Permanent links from the core to open positions. */
export function PositionLinks() {
  const held = useStore((s) => s.positions)
  return <>{held.map((p) => <Beam key={p.symbol} symbol={p.symbol} color={p.state !== 'OPEN' ? COLORS.warn : p.side === 'LONG' ? COLORS.up : COLORS.down} />)}</>
}
function Beam({ symbol, color }: { symbol: string; color: string }) {
  const ref = useRef<any>(null)
  useFrame(() => { const p = nodeAt.get(symbol); if (p) ref.current?.geometry.setPositions([0, 0, 0, p.x, p.y, p.z]) })
  return <Line ref={ref} points={[[0, 0, 0], [0, 0.01, 0]]} color={color} lineWidth={1.5} transparent opacity={0.5} raycast={() => null} />
}

const LIFE = { submitted: 5000, filled: 2500, closed: 3500 }
/** Order animations. Each one exists only because the backend reported a submission, a confirmed fill or a close. */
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
  const dot = useRef<THREE.Mesh>(null)
  const c = f.kind === 'submitted' ? COLORS.warn : f.kind === 'filled' ? COLORS.up : f.data.net_pnl >= 0 ? COLORS.up : COLORS.down
  useFrame(({ camera }) => {
    const p = nodeAt.get(f.symbol), d = dot.current
    if (!p || !d) return
    const t = (performance.now() - f.at) / LIFE[f.kind]
    if (f.kind === 'submitted') { d.position.copy(p).multiplyScalar((t * 5) % 1); return }
    d.position.copy(p); d.lookAt(camera.position); d.scale.setScalar(1 + t * 6)
    ;(d.material as THREE.MeshBasicMaterial).opacity = Math.max(0, 1 - t)
  })
  return (
    <mesh ref={dot} raycast={() => null}>
      {f.kind === 'submitted' ? <sphereGeometry args={[0.32, 16, 12]} /> : <ringGeometry args={[0.85, 1, 48]} />}
      <meshBasicMaterial color={c} transparent side={THREE.DoubleSide} depthWrite={false} />
    </mesh>
  )
}

import { Line } from '@react-three/drei'
import { useFrame, type ThreeEvent } from '@react-three/fiber'
import { useEffect, useMemo, useRef, useState } from 'react'
import * as THREE from 'three'
import { base, num, signed } from '../lib/format'
import { live, matches, useStore } from '../lib/store'
import type { Market } from '../lib/types'
import { Label } from './labels'
import { brightness, COLORS, nodeColor, positions, radius, type Layout } from './layout'

const MAX = 1000
const white = new THREE.Color('#dbe7ff')

/** Where every node currently is; other scene parts attach to these vectors. */
export const nodeAt = new Map<string, THREE.Vector3>()

export function Universe({ mode, glow }: { mode: Layout; glow: boolean }) {
  const version = useStore((s) => s.version)
  const { markets, filter, query, group, selected, positions: held, setups, select } = useStore()
  const list = useMemo(() => [...markets.values()].filter((m) => m.eligible || held.some((p) => p.symbol === m.symbol)).slice(0, MAX), [version, held.length])
  const target = useMemo(() => positions(list, mode), [list, mode])
  const heldBy = useMemo(() => new Map(held.map((p) => [p.symbol, p.side])), [held])
  const setupSet = useMemo(() => new Set(setups.map((s) => s.symbol)), [setups])
  const shown = useMemo(() => {
    const h = new Set(heldBy.keys())
    return list.map((m) => matches(m, filter, query, h, setupSet))
  }, [list, filter, query, heldBy, setupSet])

  const mesh = useRef<THREE.InstancedMesh>(null)
  const halo = useRef<THREE.Points>(null)
  const [hover, setHover] = useState<Market | null>(null)
  const style = useMemo(() => list.map((m, i) => ({
    color: new THREE.Color(nodeColor(m, heldBy.get(m.symbol))).multiplyScalar(shown[i] ? brightness(m, heldBy.has(m.symbol)) : 0.1),
    r: radius(m) * (shown[i] ? 1 : 0.55), on: shown[i],
    pulse: m.status === 'analyzing' || heldBy.has(m.symbol),
  })), [list, shown, heldBy])

  const haloGeo = useMemo(() => {
    const g = new THREE.BufferGeometry()
    g.setAttribute('position', new THREE.BufferAttribute(new Float32Array(MAX * 3), 3))
    g.setAttribute('tint', new THREE.BufferAttribute(new Float32Array(MAX * 3), 3))
    g.setAttribute('size', new THREE.BufferAttribute(new Float32Array(MAX), 1))
    return g
  }, [])
  useEffect(() => () => haloGeo.dispose(), [haloGeo])
  useEffect(() => { for (const k of nodeAt.keys()) if (!target.has(k)) nodeAt.delete(k) }, [target])

  const tmp = useMemo(() => ({ o: new THREE.Object3D(), t: new THREE.Vector3(), c: new THREE.Color() }), [])
  useFrame(({ clock }, dt) => {
    const im = mesh.current
    if (!im) return
    const now = performance.now(), k = 1 - Math.exp(-dt * 4)
    const hp = haloGeo.attributes.position as THREE.BufferAttribute
    const ht = haloGeo.attributes.tint as THREE.BufferAttribute
    const hs = haloGeo.attributes.size as THREE.BufferAttribute
    list.forEach((m, i) => {
      const to = target.get(m.symbol)!
      let p = nodeAt.get(m.symbol)
      if (!p) nodeAt.set(m.symbol, (p = new THREE.Vector3(...to).multiplyScalar(0.2)))
      p.lerp(tmp.t.set(...to), k)
      const s = style[i]
      // A flash means that the backend has just reported this market as analysed.
      const flash = Math.max(0, 1 - (now - (live.scanned.get(m.symbol) ?? -1e9)) / 900)
      const r = s.r * (1 + 0.5 * flash + (s.pulse ? 0.12 * Math.sin(clock.elapsedTime * 4) : 0) + (m.symbol === selected ? 0.35 : 0))
      tmp.o.position.copy(p); tmp.o.scale.setScalar(r); tmp.o.updateMatrix()
      im.setMatrixAt(i, tmp.o.matrix)
      im.setColorAt(i, tmp.c.copy(s.color).lerp(white, flash * 0.7))
      hp.setXYZ(i, p.x, p.y, p.z)
      ht.setXYZ(i, tmp.c.r, tmp.c.g, tmp.c.b)
      hs.setX(i, s.on ? r * (s.pulse || m.score != null ? 6 : 3.2) : 0)
    })
    im.count = list.length
    haloGeo.setDrawRange(0, list.length)
    im.instanceMatrix.needsUpdate = true
    if (im.instanceColor) im.instanceColor.needsUpdate = true
    im.boundingSphere = null // nodes move, so picking must not use the old bounds
    if (glow) hp.needsUpdate = ht.needsUpdate = hs.needsUpdate = true
  })

  const pick = (e: ThreeEvent<PointerEvent | MouseEvent>) => (e.instanceId != null ? list[e.instanceId] : undefined)
  const best = useMemo(() => setups.filter((s) => !heldBy.has(s.symbol)).slice(0, 5), [setups, heldBy])
  const labels = new Map<string, React.ReactNode>()
  for (const s of best) labels.set(s.symbol, <Tag c={s.side === 'LONG' ? COLORS.up : COLORS.down} t={`${base(s.symbol)} ${s.side} ${s.score.toFixed(0)}`} sub={s.status} />)
  for (const p of held) labels.set(p.symbol, <Tag solid c={p.side === 'LONG' ? COLORS.up : COLORS.down} t={`${base(p.symbol)} ${p.side} ${signed(p.upl)}`} sub={p.state === 'OPEN' ? 'position' : 'entry pending'} />)
  if (selected && markets.has(selected)) labels.set(selected, <Tag solid c={COLORS.ink} t={base(selected)} sub="selected" />)
  if (hover) labels.set(hover.symbol, <Tag solid c={COLORS.ink} t={base(hover.symbol)} sub={`${hover.regime ?? 'no data'} · score ${num(hover.score, 0)}`} />)

  return (
    <group>
      <instancedMesh
        ref={mesh} args={[undefined, undefined, MAX]} frustumCulled={false}
        onClick={(e) => { e.stopPropagation(); const m = pick(e); if (m) select(m.symbol) }}
        onPointerMove={(e) => { e.stopPropagation(); setHover(pick(e) ?? null) }}
        onPointerOut={() => setHover(null)}
      >
        <icosahedronGeometry args={[1, 2]} />
        <meshStandardMaterial roughness={0.35} metalness={0.15} emissive="#ffffff" emissiveIntensity={0.05} />
      </instancedMesh>
      {glow && (
        <points ref={halo} geometry={haloGeo} frustumCulled={false} raycast={() => null}>
          <shaderMaterial
            transparent depthWrite={false} blending={THREE.AdditiveBlending} uniforms={UNI}
            vertexShader={`attribute vec3 tint; attribute float size; varying vec3 vC; uniform float k;
              void main(){ vC = tint; vec4 mv = modelViewMatrix * vec4(position,1.); gl_PointSize = min(size * k / -mv.z, 160.); gl_Position = projectionMatrix * mv; }`}
            fragmentShader={`varying vec3 vC; void main(){ float d = length(gl_PointCoord - .5) * 2.; float a = pow(max(0., 1. - d), 2.4); gl_FragColor = vec4(vC, a * .55); }`}
          />
        </points>
      )}
      {group && <Clusters list={list} target={target} />}
      {[...labels].map(([s, n]) => <Follow key={s} symbol={s}>{n}</Follow>)}
    </group>
  )
}
const UNI = { k: { value: 420 } }

function Follow({ symbol, children }: { symbol: string; children: React.ReactNode }) {
  return <Label at={() => nodeAt.get(symbol)} lift={1.1} top>{children}</Label>
}

export function Tag({ c, t, sub, solid }: { c: string; t: string; sub?: string; solid?: boolean }) {
  return (
    <div className="num rounded px-1.5 py-0.5 text-[11px] leading-tight whitespace-nowrap" style={{ background: solid ? '#0d1117f2' : '#0d1117a8', borderLeft: `2px solid ${c}` }}>
      <div className="font-medium text-ink">{t}</div>
      {sub && <div className="text-[10px] text-soft">{sub}</div>}
    </div>
  )
}

/** Spokes from each cluster centre to its members. Clusters come from the hourly return correlation matrix. */
function Clusters({ list, target }: { list: Market[]; target: Map<string, [number, number, number]> }) {
  const groups = useMemo(() => {
    const g = new Map<number, Market[]>()
    for (const m of list) if (m.cluster != null && m.cluster >= 0) g.set(m.cluster, [...(g.get(m.cluster) ?? []), m])
    return [...g].sort((a, b) => b[1].length - a[1].length).filter(([, ms]) => ms.length > 2).slice(0, 7).map(([id, ms]) => {
      const p = ms.map((m) => new THREE.Vector3(...target.get(m.symbol)!))
      const c = p.reduce((a, b) => a.add(b), new THREE.Vector3()).divideScalar(p.length)
      return { id, n: ms.length, lead: [...ms].sort((a, b) => b.turnover - a.turnover)[0], c, seg: p.flatMap((x) => [c, x]) }
    })
  }, [list, target])
  if (!groups.length) return null
  return <>{groups.map((g) => (
    <group key={g.id}>
      <Line points={g.seg} segments color={COLORS.info} transparent opacity={0.28} lineWidth={1} raycast={() => null} />
      <Label at={() => g.c}>
        <Tag c={COLORS.info} t={`${base(g.lead.symbol)} group`} sub={`${g.n} correlated markets`} />
      </Label>
    </group>
  ))}</>
}

import { useFrame, type ThreeEvent } from '@react-three/fiber'
import { useEffect, useMemo, useRef, useState } from 'react'
import * as THREE from 'three'
import { base, num, price, signed, spct } from '../lib/format'
import { live, matches, sets, useStore } from '../lib/store'
import type { Market } from '../lib/types'
import { Atlas, SIDE } from './atlas'
import { Label } from './labels'
import { bind, brightness, calm, COLORS, hasGroups, nodeColor, positions, R, radius, type Layout } from './layout'
import { say, tr } from '../lib/i18n'

const MAX = 1000
const white = new THREE.Color('#ffffff')

/** Where every node currently is; other scene parts attach to these vectors. */
export const nodeAt = new Map<string, THREE.Vector3>()

export function Universe({ mode, glow, names }: { mode: Layout; glow: boolean; names: number }) {
  const version = useStore((s) => s.version)
  const { markets, filter, query, group, selected, positions: held, setups, select, favorites, status } = useStore()
  const list = useMemo(() => [...markets.values()].filter((m) => m.eligible || held.some((p) => p.symbol === m.symbol)).slice(0, MAX), [version, held.length])
  const target = useMemo(() => positions(list, mode), [list, mode])
  const heldBy = useMemo(() => new Map(held.map((p) => [p.symbol, p.side])), [held])
  const topKey = status?.lists.top?.join()
  const x = useMemo(() => sets({ positions: held, setups, favorites, status }), [held, setups, favorites, topKey])
  const shown = useMemo(() => list.map((m) => matches(m, filter, query, x)), [list, filter, query, x])
  const still = useMemo(calm, [])

  const mesh = useRef<THREE.InstancedMesh>(null)
  const halo = useRef<THREE.Points>(null)
  const [hover, setHover] = useState<Market | null>(null)
  const style = useMemo(() => list.map((m, i) => ({
    color: new THREE.Color(nodeColor(m, heldBy.get(m.symbol), x.top.has(m.symbol))).multiplyScalar(shown[i] ? brightness(m, heldBy.has(m.symbol)) : 0.1),
    r: radius(m) * (shown[i] ? 1 : 0.55), on: shown[i],
    logo: !shown[i] ? 0.15 : m.score == null && !heldBy.has(m.symbol) ? 0.8 : 1,
    pulse: m.status === 'analyzing' || heldBy.has(m.symbol),
  })), [list, shown, heldBy, x])

  const haloGeo = useMemo(() => {
    const g = new THREE.BufferGeometry()
    g.setAttribute('position', new THREE.BufferAttribute(new Float32Array(MAX * 3), 3))
    g.setAttribute('tint', new THREE.BufferAttribute(new Float32Array(MAX * 3), 3))
    g.setAttribute('size', new THREE.BufferAttribute(new Float32Array(MAX), 1))
    return g
  }, [])
  useEffect(() => () => haloGeo.dispose(), [haloGeo])

  // One disc per market: its logo inside, the state as a coloured ring around it.
  const [atlas] = useState(() => new Atlas())
  const disc = useMemo(() => {
    const g = new THREE.PlaneGeometry(2, 2)
    g.setAttribute('face', new THREE.InstancedBufferAttribute(new Float32Array(MAX * 2), 2)) // place in the atlas, logo brightness
    return { g, u: { map: { value: atlas.texture } } }
  }, [atlas])
  useEffect(() => { atlas.open(); return () => atlas.close() }, [atlas])
  useEffect(() => () => disc.g.dispose(), [disc])
  const slots = useMemo(() => atlas.place(list.map((m) => m.symbol)), [list, atlas])
  useEffect(() => { for (const k of nodeAt.keys()) if (!target.has(k)) nodeAt.delete(k) }, [target])

  const tmp = useMemo(() => ({ o: new THREE.Object3D(), t: new THREE.Vector3(), c: new THREE.Color() }), [])
  useFrame(({ clock, camera }, dt) => {
    const im = mesh.current
    if (!im) return
    const now = performance.now(), k = 1 - Math.exp(-dt * 4)
    const hp = haloGeo.attributes.position as THREE.BufferAttribute
    const ht = haloGeo.attributes.tint as THREE.BufferAttribute
    const hs = haloGeo.attributes.size as THREE.BufferAttribute
    const face = disc.g.attributes.face as THREE.InstancedBufferAttribute
    tmp.o.quaternion.copy(camera.quaternion) // discs always face the viewer; picking uses the same matrix
    list.forEach((m, i) => {
      const to = target.get(m.symbol)!
      let p = nodeAt.get(m.symbol)
      if (!p) nodeAt.set(m.symbol, (p = new THREE.Vector3(...to).multiplyScalar(0.2)))
      p.lerp(tmp.t.set(...to), k)
      const s = style[i]
      // A flash means that the backend has just reported this market as analysed.
      const flash = Math.max(0, 1 - (now - (live.scanned.get(m.symbol)?.at ?? -1e9)) / 900)
      const r = s.r * (1 + 0.5 * flash + (s.pulse && !still ? 0.12 * Math.sin(clock.elapsedTime * 4) : 0) + (m.symbol === selected ? 0.4 : 0))
      tmp.o.position.copy(p); tmp.o.scale.setScalar(r); tmp.o.updateMatrix()
      im.setMatrixAt(i, tmp.o.matrix)
      im.setColorAt(i, tmp.c.copy(s.color).lerp(white, flash * 0.7))
      face.setXY(i, slots[i], s.logo)
      hp.setXYZ(i, p.x, p.y, p.z)
      ht.setXYZ(i, tmp.c.r, tmp.c.g, tmp.c.b)
      hs.setX(i, s.on ? r * (s.pulse || x.top.has(m.symbol) ? 7 : m.score != null ? 5 : 3) : 0)
    })
    im.count = list.length
    face.needsUpdate = true
    haloGeo.setDrawRange(0, list.length)
    im.instanceMatrix.needsUpdate = true
    if (im.instanceColor) im.instanceColor.needsUpdate = true
    im.boundingSphere = null // nodes move, so picking must not use the old bounds
    if (glow) hp.needsUpdate = ht.needsUpdate = hs.needsUpdate = true
  })

  const pick = (e: ThreeEvent<PointerEvent | MouseEvent>) => (e.instanceId != null ? list[e.instanceId] : undefined)
  const best = useMemo(() => setups.filter((s) => !heldBy.has(s.symbol)).slice(0, 5), [setups, heldBy])
  const labels = new Map<string, React.ReactNode>()
  for (const m of [...list].sort((a, b) => b.turnover - a.turnover).slice(0, names)) labels.set(m.symbol, <span className="num text-[10px] text-soft" style={{ textShadow: '0 0 4px #000, 0 0 8px #000' }}>{base(m.symbol)}</span>)
  for (const s of best) labels.set(s.symbol, <Tag c={x.top.has(s.symbol) ? COLORS.gold : s.side === 'LONG' ? COLORS.up : COLORS.down} t={`${base(s.symbol)} ${s.side} ${s.score.toFixed(0)}`} sub={say(s.status)} />)
  for (const p of held) labels.set(p.symbol, <Tag solid c={p.side === 'LONG' ? COLORS.up : COLORS.down} t={`${base(p.symbol)} ${p.side} ${signed(p.upl)}`} sub={p.state === 'OPEN' ? tr('position') : tr('entry pending')} />)
  if (selected && markets.has(selected)) labels.set(selected, <Tag solid c={COLORS.ink} t={base(selected)} sub={tr('selected')} />)
  if (hover) labels.set(hover.symbol, <Tag solid c={COLORS.ink} t={base(hover.symbol)} sub={`${price(hover.price)}  ${spct(hover.change)}  ${say(hover.regime) || tr('no data')}${hover.score == null ? '' : tr(', score {0}', num(hover.score, 0))}`} />)

  return (
    <group>
      <instancedMesh
        ref={mesh} args={[disc.g, undefined, MAX]} frustumCulled={false}
        onClick={(e) => { e.stopPropagation(); const m = pick(e); if (m) select(m.symbol) }}
        onPointerMove={(e) => { e.stopPropagation(); setHover(pick(e) ?? null) }}
        onPointerOut={() => setHover(null)}
      >
        <shaderMaterial transparent ref={bind(disc.u)} vertexShader={DISC_V} fragmentShader={DISC_F} />
      </instancedMesh>
      {glow && (
        <points ref={halo} geometry={haloGeo} frustumCulled={false} raycast={() => null}>
          <shaderMaterial
            transparent depthWrite={false} blending={THREE.AdditiveBlending} ref={bind(UNI)}
            vertexShader={`attribute vec3 tint; attribute float size; varying vec3 vC; uniform float k;
              void main(){ vC = tint; vec4 mv = modelViewMatrix * vec4(position,1.); mv.z -= .08; gl_PointSize = min(size * k / -mv.z, 160.); gl_Position = projectionMatrix * mv; }`}
            fragmentShader={`varying vec3 vC; void main(){ float d = length(gl_PointCoord - .5) * 2.; float a = pow(max(0., 1. - d), 2.4); gl_FragColor = vec4(vC, a * .55); }`}
          />
        </points>
      )}
      {mode === 'globe' && <Stems list={list} target={target} />}
      {mode === 'globe' && hasGroups(list) && <Clusters list={list} target={target} strong={group} />}
      {[...labels].map(([s, n]) => <Follow key={s} symbol={s} front={mode === 'globe' && s !== selected && s !== hover?.symbol}>{n}</Follow>)}
    </group>
  )
}
const UNI = { k: { value: 420 } }
const DISC_V = `attribute vec2 face; varying vec2 vP; varying vec2 vCell; varying float vLogo; varying vec3 vRing;
  void main(){ vP = uv * 2. - 1.; vLogo = face.y; vRing = instanceColor; vCell = vec2(mod(face.x, ${SIDE}.), floor(face.x / ${SIDE}.));
    gl_Position = projectionMatrix * modelViewMatrix * instanceMatrix * vec4(position, 1.); }`
const DISC_F = `uniform sampler2D map; varying vec2 vP; varying vec2 vCell; varying float vLogo; varying vec3 vRing;
  void main(){ float d = length(vP), w = fwidth(d); float edge = 1. - smoothstep(1. - 1.5 * w, 1., d); if (edge < .02) discard;
    vec2 at = (vCell + clamp(vP * vec2(1., -1.) / .79, -1., 1.) * .48 + .5) / ${SIDE}.;
    vec3 logo = texture2D(map, at).rgb * vLogo;
    logo = mix(logo, vec3(.008), smoothstep(.78 - w, .78 + w, d)); // a dark gap keeps the ring readable around a white logo
    gl_FragColor = vec4(mix(logo, vRing, smoothstep(.85 - w, .85 + w, d)), edge);
    #include <tonemapping_fragment>
    #include <colorspace_fragment>
  }`

function Follow({ symbol, front, children }: { symbol: string; front: boolean; children: React.ReactNode }) {
  return <Label front={front} at={() => nodeAt.get(symbol)} lift={1} top>{children}</Label>
}

export function Tag({ c, t, sub, solid }: { c: string; t: string; sub?: string; solid?: boolean }) {
  return (
    <div className="num rounded px-1.5 py-0.5 text-[11px] leading-tight whitespace-nowrap" style={{ background: solid ? '#15161af2' : '#15161ab8', borderLeft: `2px solid ${c}` }}>
      <div className="font-medium text-ink">{t}</div>
      {sub && <div className="text-[10px] text-soft">{sub}</div>}
    </div>
  )
}

const line = (pts: THREE.Vector3[]) => new Float32Array(pts.flatMap((p) => [p.x, p.y, p.z]))
function Segments({ data, color, opacity }: { data: Float32Array; color: string; opacity: number }) {
  const geo = useMemo(() => { const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.BufferAttribute(data, 3)); return g }, [data])
  useEffect(() => () => geo.dispose(), [geo])
  return <lineSegments geometry={geo} frustumCulled={false} raycast={() => null}><lineBasicMaterial color={color} transparent opacity={opacity} depthWrite={false} blending={THREE.AdditiveBlending} /></lineSegments>
}

/** A line from the surface to each market with a setup: its length is the score. */
function Stems({ list, target }: { list: Market[]; target: Map<string, [number, number, number]> }) {
  const data = useMemo(() => line(list.filter((m) => m.score != null).flatMap((m) => { const p = new THREE.Vector3(...target.get(m.symbol)!); return [p.clone().setLength(R), p] })), [list, target])
  return data.length ? <Segments data={data} color={COLORS.gold} opacity={0.7} /> : null
}

/** Arcs from the largest market of a correlation group to its members. Groups come from the hourly return correlation matrix. */
function Clusters({ list, target, strong }: { list: Market[]; target: Map<string, [number, number, number]>; strong: boolean }) {
  const groups = useMemo(() => {
    const g = new Map<number, Market[]>()
    for (const m of list) if (m.cluster != null && m.cluster >= 0) g.set(m.cluster, [...(g.get(m.cluster) ?? []), m])
    return [...g].sort((a, b) => b[1].length - a[1].length).filter(([, ms]) => ms.length > 2).slice(0, 8).map(([id, ms]) => {
      const [lead, ...rest] = [...ms].sort((a, b) => b.turnover - a.turnover), a = new THREE.Vector3(...target.get(lead.symbol)!)
      const seg = rest.slice(0, 14).flatMap((m) => {
        const b = new THREE.Vector3(...target.get(m.symbol)!), lift = R + 0.3 + a.angleTo(b) * 1.4
        const at = (t: number) => a.clone().normalize().lerp(b.clone().normalize(), t).setLength(R + 0.2 + (lift - R) * Math.sin(Math.PI * t))
        return Array.from({ length: 12 }, (_, i) => [at(i / 12), at((i + 1) / 12)]).flat()
      })
      return { id, n: ms.length, lead, a, seg }
    })
  }, [list, target])
  const data = useMemo(() => line(groups.flatMap((g) => g.seg)), [groups])
  if (!groups.length) return null
  return (
    <>
      <Segments data={data} color={COLORS.info} opacity={strong ? 0.55 : 0.13} />
      {strong && groups.map((g) => <Label key={g.id} front at={() => g.a} lift={-0.6}><Tag c={COLORS.info} t={tr('{0} group', base(g.lead.symbol))} sub={tr('{0} markets move together', g.n)} /></Label>)}
    </>
  )
}

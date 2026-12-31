import { CameraControls, CameraControlsImpl, Line } from '@react-three/drei'
import { useFrame, useThree } from '@react-three/fiber'
import { useEffect, useMemo, useRef } from 'react'
import * as THREE from 'three'
import { big, price as fmt, spct } from '../lib/format'
import { risen } from '../lib/intro'
import { across, COLUMNS, HOURS, rowOf, scaleOf, ticks, type Liq } from '../lib/liq'
import { Label } from './labels'
import { bind, calm, COLORS } from './layout'
import { tr } from '../lib/i18n'

const H = 7, RELIEF = 1.15, DOTS = 40, FOV = 30
const UP = new THREE.Color(COLORS.up), DOWN = new THREE.Color(COLORS.down)
const y = (l: Liq, p: number) => ((p - l.low) / (l.high - l.low) - 0.5) * H

/** Liquidation map as a chart in relief: time to the right, price upwards. Red are shorts above the price, green are longs below it; more USDT is
 *  brighter and stands out further. Bars on the right are the levels of now, dots are liquidations the exchange reported. */
export function LiqLand({ liq }: { liq: Liq }) {
  const { width, height } = useThree((s) => s.size), wide = width >= 640
  const pad = { left: wide ? 66 : 50, right: wide ? 300 : 74, top: wide ? 78 : 128, bottom: 34 }, aw = Math.max(80, width - pad.left - pad.right), ah = Math.max(80, height - pad.top - pad.bottom)
  const W = (H * aw * 0.94) / ah, BAR = W * 0.15, rows = liq.grid.length, still = useMemo(calm, []), top = useMemo(() => scaleOf(liq.grid), [liq])
  const wall = useMemo(() => new THREE.PlaneGeometry(W - BAR, H, 144, 192), [W]), X = (r: number) => -W / 2 + ((HOURS - r - 0.5) / HOURS) * (W - BAR) // r hours ago
  useEffect(() => () => wall.dispose(), [wall])

  // Red channel: amount, green channel: 1 above the price of that hour. The graphics card smooths both between the measured cells.
  const map = useMemo(() => {
    const d = new Uint8Array(HOURS * COLUMNS * 4)
    for (let h = 0; h < rows; h++) for (let c = 0; c < COLUMNS; c++) {
      const g = liq.grid[h], v = (g[c] * 2 + (g[c - 1] ?? g[c]) + (g[c + 1] ?? g[c])) / 4, o = (c * HOURS + (HOURS - rows + h)) * 4
      d[o] = Math.min(1, v / top) * 255; d[o + 1] = liq.low + ((c + 0.5) / COLUMNS) * (liq.high - liq.low) > (liq.path[h] ?? liq.price) ? 255 : 0; d[o + 3] = 255
    }
    const t = new THREE.DataTexture(d, HOURS, COLUMNS); t.minFilter = t.magFilter = THREE.LinearFilter; t.needsUpdate = true; return t
  }, [liq])
  useEffect(() => () => map.dispose(), [map])
  const uni = useMemo(() => ({ map: { value: map }, rise: { value: 0 }, relief: { value: RELIEF }, up: { value: UP }, down: { value: DOWN } }), [])
  uni.map.value = map

  const bars = useRef<THREE.InstancedMesh>(null), n = COLUMNS / 2, m = useMemo(() => new THREE.Matrix4(), [])
  const now = useMemo(() => Array.from({ length: n }, (_, i) => { const g = liq.grid.at(-1); return g ? (g[i * 2] + g[i * 2 + 1]) / 2 : 0 }), [liq]), most = Math.max(1, ...now)
  const dots = useMemo(() => {
    const q = liq.recorded.map((a) => ({ ...a, r: rowOf(liq, a.hour) })).filter((a) => a.r != null).sort((a, b) => b.usdt - a.usdt).slice(0, DOTS), max = q[0]?.usdt ?? 1
    return q.map((a) => ({ x: X(a.r!), y: ((a.column + 0.5) / COLUMNS - 0.5) * H, s: 0.045 + 0.12 * Math.sqrt(a.usdt / max), side: a.side }))
  }, [liq, W]), balls = useRef<THREE.InstancedMesh>(null)
  useEffect(() => {
    const b = bars.current!, p = balls.current!, c = new THREE.Color()
    now.forEach((v, i) => b.setColorAt(i, c.copy(liq.low + ((i + 0.5) / n) * (liq.high - liq.low) > liq.price ? DOWN : UP).multiplyScalar(0.35 + 1.05 * (v / most))))
    dots.forEach((q, i) => { p.setColorAt(i, c.copy(q.side === 'LONG' ? UP : DOWN).lerp(WHITE, 0.3)); p.setMatrixAt(i, m.makeScale(q.s, q.s, q.s).setPosition(q.x, q.y, 0.34)) })
    p.count = dots.length; b.instanceColor!.needsUpdate = p.instanceMatrix.needsUpdate = true; if (p.instanceColor) p.instanceColor.needsUpdate = true
  }, [liq, dots])
  const born = useRef(0)
  useFrame(() => {
    const t = performance.now(); born.current ||= t
    const k = still ? 1 : Math.min(risen(t, 300), 1 - (1 - Math.min(1, (t - born.current) / 900)) ** 3); uni.rise.value = k
    now.forEach((v, i) => { const l = Math.max(0.01, (v / most) * BAR * 0.94 * k); bars.current?.setMatrixAt(i, m.makeScale(l, (H / n) * 0.72, 0.22).setPosition(W / 2 - BAR + 0.1 + l / 2, ((i + 0.5) / n - 0.5) * H, 0.11)) })
    if (bars.current) bars.current.instanceMatrix.needsUpdate = true
  })

  const path = useMemo(() => liq.path.flatMap((p, i) => (across(liq, p) == null ? [] : [new THREE.Vector3(X(rows - 1 - i), y(liq, p), 0.3)])), [liq, W])
  const at = y(liq, liq.price), marks = [...liq.clusters.SHORT.slice(0, wide ? 2 : 1), ...liq.clusters.LONG.slice(0, wide ? 2 : 1)].filter((q) => across(liq, q.price) != null)
  const steps = ticks(liq.low, liq.high, wide ? 6 : 4), shift = (px: number) => (px * H) / ah // screen distance in scene units
  // Labels beside the bars keep their order and never cover each other; the price stays in its place.
  const beside = new Map<number, number>()
  for (const s of [1, -1]) { let edge = at + s * shift(13); for (const q of marks.filter((a) => a.distance * s > 0).sort((a, b) => (a.price - b.price) * s)) { const v = y(liq, q.price), p = s > 0 ? Math.max(v, edge + shift(19)) : Math.min(v, edge - shift(19)); beside.set(q.price, p); edge = p + s * shift(19) } }
  const put = (a: number, b: number, c = 0) => { const v = new THREE.Vector3(a, b, c); return () => v }
  return (
    <>
      <Eye pad={pad} aw={aw} ah={ah} />
      <mesh geometry={wall} position={[-BAR / 2, 0, 0]} raycast={() => null}>
        <shaderMaterial ref={bind(uni)} vertexShader="varying vec2 vU; uniform sampler2D map; uniform float rise, relief; void main(){ vU = uv; float a = texture2D(map, uv).r; gl_Position = projectionMatrix * modelViewMatrix * vec4(position + vec3(0., 0., a * a * relief * rise), 1.); }"
          fragmentShader={`varying vec2 vU; uniform sampler2D map; uniform float rise; uniform vec3 up, down;
            float amount(vec2 u){ float a = texture2D(map, u).r; return a * a; }
            void main(){ vec4 q = texture2D(map, vU); float a = q.r * q.r * rise; vec2 e = vec2(.5 / ${HOURS}., .5 / ${COLUMNS}.);
              float slope = amount(vU - vec2(0., e.y)) - amount(vU + vec2(0., e.y)), light = clamp(1. - slope * 1.6, .55, 1.6);
              vec3 tint = mix(up, down, smoothstep(.35, .65, q.g)), c = vec3(.0035, .004, .0055) + tint * (q.r * .03 * rise + pow(a, 1.1) * 1.25) * light; c = mix(c, mix(vec3(.62, 1., .72), vec3(1., .78, .6), smoothstep(.35, .65, q.g)), smoothstep(.62, 1., a) * .7);
              gl_FragColor = vec4(c, 1.);
              #include <colorspace_fragment>
            }`} />
      </mesh>
      {steps.map((p) => <mesh key={p} position={[-BAR / 2, y(liq, p), 0.012]} raycast={() => null}><planeGeometry args={[W - BAR, 0.012]} /><meshBasicMaterial color="#ffffff" transparent opacity={0.1} depthWrite={false} /></mesh>)}
      <Line points={[[-W / 2, -H / 2, 0], [W / 2 - BAR, -H / 2, 0], [W / 2 - BAR, H / 2, 0], [-W / 2, H / 2, 0], [-W / 2, -H / 2, 0]]} color="#3a3d45" lineWidth={1} raycast={() => null} />
      <instancedMesh ref={bars} args={[undefined, undefined, n]} frustumCulled={false} raycast={() => null}><boxGeometry /><meshStandardMaterial roughness={0.45} /></instancedMesh>
      <Line points={[[-W / 2, at, 0.28], [W / 2, at, 0.28]]} color={COLORS.gold} lineWidth={1.5} dashed dashSize={0.14} gapSize={0.1} depthTest={false} renderOrder={2} raycast={() => null} />
      {path.length > 1 && <><Line points={path} color="#050607" lineWidth={6} depthTest={false} renderOrder={3} raycast={() => null} /><Line points={path} color="#ffffff" lineWidth={2.6} depthTest={false} renderOrder={4} raycast={() => null} /></>}
      <instancedMesh ref={balls} args={[undefined, undefined, DOTS]} frustumCulled={false} renderOrder={5} raycast={() => null}><circleGeometry args={[1, 20]} /><meshBasicMaterial toneMapped={false} depthTest={false} transparent opacity={0.9} /></instancedMesh>
      <Label at={put(W / 2 + shift(38), at - shift(11), 0.2)} top><b className="num rounded bg-gold px-1.5 py-0.5 text-[12px] text-bg">{fmt(liq.price)}</b></Label>
      {marks.map((q) => <Label key={q.price} at={put(W / 2 + shift(wide ? 46 : 36), beside.get(q.price)! - shift(17), 0.2)} top>
        <div className={`num rounded border bg-panel/90 px-1.5 py-0.5 text-center text-[11.5px] leading-[14px] whitespace-nowrap ${q.distance > 0 ? 'border-down/50' : 'border-up/50'}`}><b>{big(q.usdt)}</b><br /><span className={q.distance > 0 ? 'text-down' : 'text-up'}>{spct(q.distance, 1)}</span></div></Label>)}
      {steps.map((p) => <Label key={p} at={put(-W / 2 - shift(wide ? 30 : 23), y(liq, p) - shift(8))}><span className="num text-[11px] text-soft">{fmt(p).replace(/\.0+$/, '')}</span></Label>)}
      {[72, 48, 24, 0].filter((h) => rows > 1 || !h).map((h) => <Label key={h} at={put(h ? X(h - 0.5) + shift(h === 72 ? (wide ? 22 : 12) : 0) : W / 2 - BAR, -H / 2 - shift(24))}><span className="num text-[11px] whitespace-nowrap text-soft">{!h ? tr('now') : wide ? tr('{0}h ago', h) : tr('−{0}h', h)}</span></Label>)}
    </>
  )
}
const WHITE = new THREE.Color('#ffffff')

/** Looks at the chart almost straight on and fits it between the title, the axis and the list. Drag to turn it, double click to go back. */
function Eye({ pad, aw, ah }: { pad: { left: number; top: number }; aw: number; ah: number }) {
  const ref = useRef<CameraControls>(null), { camera, size, gl } = useThree(), still = useMemo(calm, []), busy = useRef(0), sway = useRef(0), d = (H * size.height * 1.05) / ah / 2 / Math.tan((FOV / 2) * (Math.PI / 180))
  const from: [number, number, number] = [-d * 0.2, d * 0.15, d * 0.968]
  useEffect(() => {
    const c = camera as THREE.PerspectiveCamera, k = ref.current!; c.fov = FOV
    c.setViewOffset(size.width, size.height, size.width / 2 - pad.left - aw / 2, size.height / 2 - pad.top - ah / 2, size.width, size.height); c.updateProjectionMatrix()
    sway.current = 0; void k.setLookAt(...from, 0, 0, 0, false)
    const home = () => { sway.current = 0; void k.setLookAt(...from, 0, 0, 0, true) }
    gl.domElement.addEventListener('dblclick', home); return () => gl.domElement.removeEventListener('dblclick', home)
  }, [size, aw, ah])
  useEffect(() => {
    const k = ref.current!, a = CameraControlsImpl.ACTION, on = () => { busy.current = performance.now() + 9000 }
    k.mouseButtons.wheel = k.mouseButtons.right = k.mouseButtons.middle = a.NONE
    if (matchMedia('(pointer: coarse)').matches) { k.enabled = false; gl.domElement.style.touchAction = 'pan-y' }
    k.addEventListener('control', on); return () => k.removeEventListener('control', on)
  }, [])
  useFrame(({ clock }) => { // a slow sway shows the relief; it means nothing
    if (still || performance.now() < busy.current) return
    const want = Math.sin(clock.elapsedTime * 0.2) * 0.07; void ref.current?.rotate(want - sway.current, 0, false); sway.current = want
  })
  return <CameraControls ref={ref} makeDefault minPolarAngle={0.8} maxPolarAngle={1.75} minAzimuthAngle={-0.9} maxAzimuthAngle={0.9} />
}

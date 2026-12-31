import { Line } from '@react-three/drei'
import { useFrame } from '@react-three/fiber'
import { useEffect, useMemo, useRef, useState } from 'react'
import * as THREE from 'three'
import { get } from '../lib/api'
import { base, pct, price, signed, usd } from '../lib/format'
import { useStore } from '../lib/store'
import { Label } from './labels'
import { COLORS } from './layout'
import { tr } from '../lib/i18n'

const FLOOR = -5
const ORIGIN = new THREE.Vector3(), TMP = new THREE.Vector3()

/** One column per position: height = notional relative to equity, floor disc = margin, links = return correlation. */
export function Portfolio() {
  const held = useStore((s) => s.positions)
  const equity = useStore((s) => s.account.equity) ?? 2000
  const select = useStore((s) => s.select)
  const key = held.map((p) => p.symbol).join(',')
  const [corr, setCorr] = useState<(number | null)[][]>([])
  useEffect(() => {
    setCorr([])
    if (held.length > 1) get<{ matrix: (number | null)[][] }>(`/market/correlation?symbols=${key}`).then((d) => setCorr(d.matrix)).catch(() => {})
  }, [key])
  const at = useMemo(() => held.map((_, i) => {
    const a = (i / Math.max(held.length, 1)) * Math.PI * 2 - Math.PI / 2, r = held.length > 1 ? 11 : 0
    return new THREE.Vector3(Math.cos(a) * r, 0, Math.sin(a) * r)
  }), [key])
  if (!held.length) return <Label at={() => ORIGIN}><div className="glass w-64 rounded-md p-4 text-center text-soft">{tr('No open positions. Columns appear here once the exchange confirms a fill.')}</div></Label>
  return (
    <group position={[0, FLOOR, 0]}>
      {held.map((p, i) => {
        const up = p.upl >= 0, h = Math.max(0.4, (p.notional / equity) * 5), c = p.state !== 'OPEN' ? COLORS.warn : up ? COLORS.up : COLORS.down
        return (
          <group key={p.symbol} position={at[i]} onClick={(e) => { e.stopPropagation(); select(p.symbol) }}>
            <Column h={h} c={c} />
            <mesh rotation={[-Math.PI / 2, 0, 0]}><ringGeometry args={[1.6, 1.6 + (p.margin / equity) * 6, 48]} /><meshBasicMaterial color={COLORS.info} transparent opacity={0.6} side={THREE.DoubleSide} /></mesh>
            <Label at={() => TMP.copy(at[i])} lift={h + FLOOR + 0.8} top>
              <div className="num w-44 rounded bg-panel/95 p-2 text-[11px]" style={{ borderLeft: `3px solid ${p.side === 'LONG' ? COLORS.up : COLORS.down}` }}>
                <div className="flex justify-between font-medium"><span>{base(p.symbol)} {p.side} {p.leverage}x</span><span style={{ color: c }}>{signed(p.upl)}</span></div>
                <dl className="mt-1 grid grid-cols-[auto_1fr] gap-x-2 text-soft">
                  <dt>{tr('Size')}</dt><dd className="text-right">{usd(p.notional, 0)} {tr('USDT')}</dd>
                  <dt>{tr('Margin')}</dt><dd className="text-right">{usd(p.margin, 0)} {tr('USDT')}</dd>
                  <dt>{tr('Stop')}</dt><dd className="text-right">{price(p.stop)}</dd>
                  <dt>{tr('Next target')}</dt><dd className="text-right">{price(p.targets?.[p.tp_done])}</dd>
                  <dt>{tr('Of equity')}</dt><dd className="text-right">{pct(p.notional / equity, 0)}</dd>
                  <dt>{tr('Status')}</dt><dd className="text-right">{p.closing ? tr('closing') : p.state === 'OPEN' ? tr('{0}/3 targets', p.tp_done) : tr('entry pending')}</dd>
                </dl>
              </div>
            </Label>
          </group>
        )
      })}
      {corr.length === held.length && held.flatMap((_, i) => held.slice(i + 1).map((_, k) => {
        const j = i + 1 + k, r = corr[i]?.[j]
        if (r == null || Math.abs(r) < 0.3) return null
        const mid = at[i].clone().add(at[j]).multiplyScalar(0.5)
        return (
          <group key={`${i}-${j}`}>
            <Line points={[at[i], at[j]]} color={r >= 0.7 ? COLORS.warn : COLORS.info} lineWidth={1 + Math.abs(r) * 3} transparent opacity={0.6} />
            <Label at={() => mid} lift={FLOOR}><span className="num rounded bg-panel px-1 text-[10px] text-soft">{tr('corr')} {r.toFixed(2)}</span></Label>
          </group>
        )
      }))}
    </group>
  )
}
function Column({ h, c }: { h: number; c: string }) {
  const m = useRef<THREE.Mesh>(null)
  useFrame((_, dt) => { if (m.current) { const s = THREE.MathUtils.damp(m.current.scale.y, h, 5, dt); m.current.scale.y = s; m.current.position.y = s / 2 } })
  return <mesh ref={m} scale={[1, 0.01, 1]}><cylinderGeometry args={[1.1, 1.1, 1, 6]} /><meshStandardMaterial color={c} emissive={c} emissiveIntensity={0.25} transparent opacity={0.85} /></mesh>
}

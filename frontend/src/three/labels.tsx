import { useFrame, useThree } from '@react-three/fiber'
import { useEffect, useId, type ReactNode } from 'react'
import * as THREE from 'three'
import { create } from 'zustand'

/** DOM labels drawn over the canvas. One projector moves them all, independent of the 3D scene graph. */
interface Item { at: () => THREE.Vector3 | null | undefined; lift: number; node: ReactNode; top: boolean; front: boolean }
const useLabels = create<{ items: Record<string, Item> }>()(() => ({ items: {} }))
const els = new Map<string, HTMLDivElement>()

export function Label({ at, lift = 0, top = false, front = false, children }: { at: Item['at']; lift?: number; top?: boolean; /** Hide on the far side of the globe. */ front?: boolean; children: ReactNode }) {
  const id = useId()
  useEffect(() => { useLabels.setState((s) => ({ items: { ...s.items, [id]: { at, lift, node: children, top, front } } })) })
  useEffect(() => () => useLabels.setState((s) => { const { [id]: _, ...items } = s.items; return { items } }), [id])
  return null
}

const v = new THREE.Vector3()
export function Projector() {
  const size = useThree((s) => s.size)
  useFrame(({ camera }) => {
    const placed: [number, number, number, number][] = []
    // Newest first: positions and setups are added after the plain names, so a name gives way when two labels overlap.
    for (const [id, it] of Object.entries(useLabels.getState().items).reverse().sort((a, b) => Number(b[1].top) - Number(a[1].top))) {
      const el = els.get(id), p = it.at()
      if (!el) continue
      if (!p) { el.style.visibility = 'hidden'; continue }
      if (it.front && p.dot(camera.position) < p.length() * 13) { el.style.visibility = 'hidden'; continue }
      v.copy(p); v.y += it.lift; v.project(camera)
      const x = ((v.x + 1) / 2) * size.width, y = ((1 - v.y) / 2) * size.height, w = el.offsetWidth / 2, h = el.offsetHeight
      const hide = v.z > 1 || Math.abs(v.x) > 1.05 || Math.abs(v.y) > 1.05 || (!it.top && placed.some((r) => x - w < r[1] && x + w > r[0] && y - h < r[3] && y > r[2]))
      if (!hide) placed.push([x - w, x + w, y - h, y])
      el.style.visibility = hide ? 'hidden' : 'visible'
      if (!hide) el.style.transform = `translate(-50%, -100%) translate(${x}px, ${y}px)`
    }
  })
  return null
}

export function LabelLayer() {
  const items = useLabels((s) => s.items)
  return (
    <div className="pointer-events-none absolute inset-0 overflow-hidden">
      {Object.entries(items).map(([id, it]) => (
        <div key={id} ref={(e) => { if (e) els.set(id, e); else els.delete(id) }} className="absolute top-0 left-0" style={{ visibility: 'hidden', zIndex: it.top ? 2 : 1 }}>{it.node}</div>
      ))}
    </div>
  )
}

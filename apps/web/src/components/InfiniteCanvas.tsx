import clsx from 'clsx'
import { Maximize, Minus, Plus } from 'lucide-react'
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
} from 'react'

/** One card on the canvas. `w`/`h` are canvas units (px at 100% zoom). */
export interface CanvasNode {
  id: string
  w: number
  h: number
  content: ReactNode
}

interface Pt {
  x: number
  y: number
}
interface View {
  x: number
  y: number
  k: number
}
type Gesture =
  | { kind: 'pan'; pointer: number; start: Pt; view: View; moved: boolean }
  | { kind: 'node'; pointer: number; node: string; start: Pt; origin: Pt; moved: boolean }
  | { kind: 'pinch'; dist: number; mid: Pt; view: View }

const GAP = 48
const ROW_WIDTH = 1600
const MIN_K = 0.1
const MAX_K = 4
const DRAG_PX = 4
const START: View = { x: 48, y: 48, k: 1 }

const clampK = (k: number) => Math.min(MAX_K, Math.max(MIN_K, k))

function readSaved(key: string): Record<string, Pt> {
  try {
    const v: unknown = JSON.parse(localStorage.getItem(key) ?? '{}')
    return v && typeof v === 'object' ? (v as Record<string, Pt>) : {}
  } catch {
    return {}
  }
}

/**
 * Where every node sits. Saved (or dragged) nodes stay put; a new node goes to
 * the right of the node before it, or starts a new row under everything.
 */
function placeNodes(nodes: CanvasNode[], saved: Record<string, Pt>): Record<string, Pt> {
  const out: Record<string, Pt> = {}
  const rects: { x: number; y: number; w: number; h: number }[] = []
  for (const n of nodes) {
    const p = saved[n.id]
    if (p) {
      out[n.id] = p
      rects.push({ ...p, w: n.w, h: n.h })
    }
  }
  const overlaps = (x: number, y: number, w: number, h: number) =>
    rects.some(
      (r) =>
        x < r.x + r.w + GAP / 2 &&
        x + w + GAP / 2 > r.x &&
        y < r.y + r.h + GAP / 2 &&
        y + h + GAP / 2 > r.y,
    )
  let prev: { x: number; y: number; w: number } | null = null
  for (const n of nodes) {
    let p = out[n.id]
    if (!p) {
      const left = rects.length ? Math.min(...rects.map((r) => r.x)) : 0
      const bottom = rects.length ? Math.max(...rects.map((r) => r.y + r.h)) : 0
      let c: Pt | null =
        prev && prev.x + prev.w + GAP + n.w - left <= ROW_WIDTH
          ? { x: prev.x + prev.w + GAP, y: prev.y }
          : null
      if (!c || overlaps(c.x, c.y, n.w, n.h)) c = { x: left, y: rects.length ? bottom + GAP : 0 }
      p = c
      out[n.id] = p
      rects.push({ ...p, w: n.w, h: n.h })
    }
    prev = { x: p.x, y: p.y, w: n.w }
  }
  return out
}

/**
 * A pannable, zoomable board. Drag empty space (or one finger) to pan,
 * Ctrl/⌘ + wheel or pinch to zoom, drag a card to move it. Card positions are
 * kept in localStorage under `storageKey`. Elements marked `data-no-drag`
 * (e.g. video controls) keep their own pointer handling.
 */
export function InfiniteCanvas({
  nodes,
  ready,
  storageKey,
  bottomInset = 0,
  empty,
}: {
  /** Oldest first: new cards are laid out after the last one. */
  nodes: CanvasNode[]
  /** False while the list is still loading, so nothing is pruned or fitted early. */
  ready: boolean
  storageKey: string
  /** Space covered by an overlay at the bottom (the composer). */
  bottomInset?: number
  empty?: ReactNode
}) {
  const box = useRef<HTMLDivElement>(null)
  const viewRef = useRef<View>(START)
  const [view, setView] = useState<View>(START)
  const [saved, setSaved] = useState(() => readSaved(storageKey))
  const [selected, setSelected] = useState<string | null>(null)
  const [grabbing, setGrabbing] = useState(false)
  const pointers = useRef(new Map<number, Pt>())
  const gesture = useRef<Gesture | null>(null)
  const suppressClick = useRef(false)
  const written = useRef('')

  const placed = placeNodes(nodes, saved)

  const apply = useCallback((v: View) => {
    viewRef.current = v
    setView(v)
  }, [])

  const zoomAt = useCallback(
    (p: Pt, k: number) => {
      const v = viewRef.current
      const nk = clampK(k)
      const wx = (p.x - v.x) / v.k
      const wy = (p.y - v.y) / v.k
      apply({ k: nk, x: p.x - wx * nk, y: p.y - wy * nk })
    },
    [apply],
  )

  const center = (): Pt => {
    const el = box.current
    return el ? { x: el.clientWidth / 2, y: (el.clientHeight - bottomInset) / 2 } : { x: 0, y: 0 }
  }

  const focus = (id: string, k = viewRef.current.k) => {
    const n = nodes.find((x) => x.id === id)
    const p = placed[id]
    if (!n || !p) return
    const c = center()
    const nk = clampK(k)
    apply({ k: nk, x: c.x - (p.x + n.w / 2) * nk, y: c.y - (p.y + n.h / 2) * nk })
  }

  const fit = (initial = false) => {
    const el = box.current
    if (!el) return
    const rects = nodes.flatMap((n) => {
      const p = placed[n.id]
      return p ? [{ ...p, w: n.w, h: n.h }] : []
    })
    if (!rects.length) return apply(START)
    const minX = Math.min(...rects.map((r) => r.x))
    const minY = Math.min(...rects.map((r) => r.y))
    const bw = Math.max(...rects.map((r) => r.x + r.w)) - minX
    const bh = Math.max(...rects.map((r) => r.y + r.h)) - minY
    const W = el.clientWidth
    const H = el.clientHeight - bottomInset
    const k = clampK(Math.min(1, (W - 96) / bw, (H - 96) / bh))
    const newest = nodes[nodes.length - 1]
    // Too much to fit legibly: start at the newest card instead.
    if (initial && k < 0.5 && newest) return focus(newest.id, 0.6)
    apply({ k, x: (W - bw * k) / 2 - minX * k, y: (H - bh * k) / 2 - minY * k })
  }

  const latest = useRef({ fit, focus })
  useLayoutEffect(() => {
    latest.current = { fit, focus }
  })

  // Fit once the list has loaded; afterwards bring each new card into view.
  const idsKey = nodes.map((n) => n.id).join(',')
  const known = useRef<Set<string> | null>(null)
  useEffect(() => {
    if (!ready) return
    const ids = idsKey ? idsKey.split(',') : []
    if (!known.current) {
      known.current = new Set(ids)
      latest.current.fit(true)
      return
    }
    const seen = known.current
    const fresh = ids.filter((id) => !seen.has(id))
    known.current = new Set(ids)
    const last = fresh[fresh.length - 1]
    if (last) {
      latest.current.focus(last)
      setSelected(last)
    }
  }, [ready, idsKey])

  // Persist where every card sits (new ones included, deleted ones dropped).
  const placedJson = ready ? JSON.stringify(placed) : ''
  useEffect(() => {
    if (!placedJson || placedJson === written.current) return
    written.current = placedJson
    try {
      localStorage.setItem(storageKey, placedJson)
    } catch {
      // Storage full or blocked: positions just won't survive a reload.
    }
  }, [placedJson, storageKey])

  // Wheel: pan, or zoom with Ctrl/⌘ (trackpad pinch arrives as ctrl+wheel).
  useEffect(() => {
    const el = box.current
    if (!el) return
    const onWheel = (e: WheelEvent) => {
      if ((e.target as HTMLElement).closest('[data-canvas-ui]')) return
      e.preventDefault()
      const unit = e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? el.clientHeight : 1
      const dx = e.deltaX * unit
      const dy = e.deltaY * unit
      const v = viewRef.current
      if (e.ctrlKey || e.metaKey) {
        const r = el.getBoundingClientRect()
        zoomAt({ x: e.clientX - r.left, y: e.clientY - r.top }, v.k * Math.exp(-dy * 0.01))
      } else if (e.shiftKey && !dx) {
        apply({ ...v, x: v.x - dy })
      } else {
        apply({ ...v, x: v.x - dx, y: v.y - dy })
      }
    }
    el.addEventListener('wheel', onWheel, { passive: false })
    return () => el.removeEventListener('wheel', onWheel)
  }, [apply, zoomAt])

  const local = (e: { clientX: number; clientY: number }): Pt => {
    const r = box.current?.getBoundingClientRect()
    return r ? { x: e.clientX - r.left, y: e.clientY - r.top } : { x: 0, y: 0 }
  }
  const capture = (id: number) => {
    try {
      box.current?.setPointerCapture(id)
    } catch {
      // Pointer already gone.
    }
  }

  const onPointerDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    suppressClick.current = false
    if (e.pointerType === 'mouse' && e.button !== 0 && e.button !== 1) return
    const t = e.target as HTMLElement
    if (t.closest('[data-canvas-ui],[data-no-drag]')) return
    const p = local(e)
    pointers.current.set(e.pointerId, p)
    if (pointers.current.size === 2) {
      const [a, b] = [...pointers.current.values()]
      if (!a || !b) return
      gesture.current = {
        kind: 'pinch',
        dist: Math.hypot(a.x - b.x, a.y - b.y) || 1,
        mid: { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 },
        view: viewRef.current,
      }
      for (const id of pointers.current.keys()) capture(id)
      return
    }
    if (pointers.current.size > 2) return
    const nodeEl = t.closest<HTMLElement>('[data-node]')
    const id = nodeEl?.dataset.node
    const origin = id ? placed[id] : undefined
    if (id && origin && e.button === 0) {
      setSaved(placed)
      setSelected(id)
      gesture.current = {
        kind: 'node',
        pointer: e.pointerId,
        node: id,
        start: p,
        origin,
        moved: false,
      }
    } else {
      if (!id) setSelected(null)
      gesture.current = {
        kind: 'pan',
        pointer: e.pointerId,
        start: p,
        view: viewRef.current,
        moved: false,
      }
    }
  }

  const onPointerMove = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (!pointers.current.has(e.pointerId)) return
    const p = local(e)
    pointers.current.set(e.pointerId, p)
    const g = gesture.current
    if (!g) return
    if (g.kind === 'pinch') {
      const [a, b] = [...pointers.current.values()]
      if (!a || !b) return
      const mid = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 }
      const k = clampK((g.view.k * Math.hypot(a.x - b.x, a.y - b.y)) / g.dist)
      const wx = (g.mid.x - g.view.x) / g.view.k
      const wy = (g.mid.y - g.view.y) / g.view.k
      apply({ k, x: mid.x - wx * k, y: mid.y - wy * k })
      return
    }
    if (e.pointerId !== g.pointer) return
    const dx = p.x - g.start.x
    const dy = p.y - g.start.y
    if (!g.moved) {
      if (Math.hypot(dx, dy) < DRAG_PX) return
      g.moved = true
      capture(e.pointerId)
      if (g.kind === 'pan') setGrabbing(true)
    }
    if (g.kind === 'pan') {
      apply({ ...g.view, x: g.view.x + dx, y: g.view.y + dy })
    } else {
      const k = viewRef.current.k
      const pos = { x: g.origin.x + dx / k, y: g.origin.y + dy / k }
      setSaved((s) => ({ ...s, [g.node]: pos }))
    }
  }

  const onPointerUp = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (!pointers.current.delete(e.pointerId)) return
    setGrabbing(false)
    const g = gesture.current
    if (!g) return
    if (g.kind === 'pinch') {
      suppressClick.current = true
      gesture.current = null
      return
    }
    if (g.pointer !== e.pointerId) return
    if (g.moved) suppressClick.current = true
    gesture.current = null
  }

  const { x, y, k } = view
  return (
    <div
      ref={box}
      className={clsx(
        'absolute inset-0 touch-none overflow-hidden select-none',
        grabbing ? 'cursor-grabbing' : 'cursor-grab',
      )}
      style={{
        backgroundImage: 'radial-gradient(var(--color-line) 1.2px, transparent 1.2px)',
        backgroundSize: `${24 * k}px ${24 * k}px`,
        backgroundPosition: `${x}px ${y}px`,
      }}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerUp}
      onPointerCancel={onPointerUp}
      onClickCapture={(e) => {
        if (!suppressClick.current) return
        suppressClick.current = false
        e.stopPropagation()
        e.preventDefault()
      }}
    >
      <div
        className="absolute top-0 left-0 origin-top-left"
        style={{ transform: `translate(${x}px, ${y}px) scale(${k})` }}
      >
        {nodes.map((n) => {
          const p = placed[n.id]
          if (!p) return null
          return (
            <div
              key={n.id}
              data-node={n.id}
              className={clsx(
                'absolute rounded-2xl',
                selected === n.id &&
                  'z-10 ring-2 ring-accent ring-offset-2 ring-offset-transparent',
              )}
              style={{ left: p.x, top: p.y, width: n.w, height: n.h }}
            >
              {n.content}
            </div>
          )
        })}
      </div>

      {ready && nodes.length === 0 && empty && (
        <div
          className="pointer-events-none absolute inset-0 flex items-center justify-center"
          style={{ paddingBottom: bottomInset }}
        >
          {empty}
        </div>
      )}

      <div
        data-canvas-ui
        className="absolute top-3 right-3 flex cursor-default items-center gap-0.5 rounded-xl border border-line bg-surface p-1 text-fg-soft shadow-sm"
      >
        <button
          type="button"
          title="缩小"
          className="grid size-8 place-items-center rounded-lg hover:bg-muted"
          onClick={() => zoomAt(center(), viewRef.current.k / 1.25)}
        >
          <Minus className="size-4" />
        </button>
        <button
          type="button"
          title="还原为 100%"
          className="h-8 w-12 rounded-lg text-xs tabular-nums hover:bg-muted"
          onClick={() => zoomAt(center(), 1)}
        >
          {Math.round(k * 100)}%
        </button>
        <button
          type="button"
          title="放大"
          className="grid size-8 place-items-center rounded-lg hover:bg-muted"
          onClick={() => zoomAt(center(), viewRef.current.k * 1.25)}
        >
          <Plus className="size-4" />
        </button>
        <button
          type="button"
          title="显示全部"
          className="grid size-8 place-items-center rounded-lg hover:bg-muted"
          onClick={() => fit()}
        >
          <Maximize className="size-4" />
        </button>
      </div>
    </div>
  )
}

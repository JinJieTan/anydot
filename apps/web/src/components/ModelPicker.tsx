import clsx from 'clsx'
import { Check, ChevronDown, Eye } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import type { ModelInfo } from '../lib/api'
import { priceText } from '../lib/format'

/** A dropdown of models with their prices; users pick models, never channels. */
export function ModelPicker({
  models,
  value,
  onChange,
  up,
}: {
  models: ModelInfo[]
  value: string | null
  onChange: (id: string) => void
  /** Open upwards (the composer sits at the bottom). */
  up?: boolean
}) {
  const [open, setOpen] = useState(false)
  const box = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (!open) return
    const close = (e: MouseEvent) => {
      if (!box.current?.contains(e.target as Node)) setOpen(false)
    }
    document.addEventListener('mousedown', close)
    return () => document.removeEventListener('mousedown', close)
  }, [open])

  const current = models.find((m) => m.id === value)
  return (
    <div ref={box} className="relative">
      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        disabled={!models.length}
        className="flex h-8 max-w-56 items-center gap-1.5 rounded-lg px-2.5 text-sm text-fg-soft hover:bg-muted hover:text-fg disabled:opacity-50"
      >
        <span className="truncate">
          {current?.name ?? (models.length ? '选择模型' : '暂无模型')}
        </span>
        <ChevronDown className="size-3.5 shrink-0" />
      </button>
      {open && (
        <div
          className={clsx(
            'absolute z-30 max-h-80 w-72 max-w-[85vw] overflow-y-auto rounded-xl border border-line bg-surface p-1 shadow-xl',
            up ? 'bottom-full mb-1' : 'top-full mt-1',
          )}
        >
          {models.map((m) => (
            <button
              key={m.id}
              type="button"
              onClick={() => {
                onChange(m.id)
                setOpen(false)
              }}
              className="flex w-full items-start gap-2 rounded-lg px-2.5 py-2 text-left hover:bg-muted"
            >
              <div className="min-w-0 flex-1">
                <div className="flex items-center gap-1.5 text-sm">
                  <span className="truncate font-medium">{m.name}</span>
                  {m.vision && (
                    <Eye className="size-3 shrink-0 text-fg-faint" aria-label="支持看图" />
                  )}
                </div>
                <div className="truncate text-xs text-fg-faint">
                  {m.description || priceText(m)}
                </div>
                {m.description && <div className="text-xs text-fg-faint">{priceText(m)}</div>}
              </div>
              {m.id === value && <Check className="mt-0.5 size-4 shrink-0 text-accent" />}
            </button>
          ))}
        </div>
      )}
    </div>
  )
}

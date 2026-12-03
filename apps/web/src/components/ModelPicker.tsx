import clsx from 'clsx'
import { Check, ChevronDown, Eye } from 'lucide-react'
import { useEffect, useId, useRef, useState, type KeyboardEvent } from 'react'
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
  const trigger = useRef<HTMLButtonElement>(null)
  const list = useRef<HTMLDivElement>(null)
  const listId = useId()

  useEffect(() => {
    if (!open) return
    const close = (e: PointerEvent) => {
      if (!box.current?.contains(e.target as Node)) setOpen(false)
    }
    document.addEventListener('pointerdown', close)
    // Keyboard users land on the current model.
    const options = list.current?.querySelectorAll<HTMLElement>('[role="option"]')
    const selected = list.current?.querySelector<HTMLElement>('[aria-selected="true"]')
    ;(selected ?? options?.[0])?.focus()
    return () => document.removeEventListener('pointerdown', close)
  }, [open])

  const onListKey = (e: KeyboardEvent) => {
    if (e.key === 'Escape') {
      e.stopPropagation()
      setOpen(false)
      trigger.current?.focus()
      return
    }
    const step = e.key === 'ArrowDown' ? 1 : e.key === 'ArrowUp' ? -1 : 0
    const options = [...(list.current?.querySelectorAll<HTMLElement>('[role="option"]') ?? [])]
    if (step) {
      e.preventDefault()
      const i = options.indexOf(document.activeElement as HTMLElement)
      options[(i + step + options.length) % options.length]?.focus()
    } else if (e.key === 'Home' || e.key === 'End') {
      e.preventDefault()
      options[e.key === 'Home' ? 0 : options.length - 1]?.focus()
    } else if (e.key === 'Tab') setOpen(false)
  }

  const current = models.find((m) => m.id === value)
  return (
    <div ref={box} className="relative">
      <button
        ref={trigger}
        type="button"
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-controls={open ? listId : undefined}
        onClick={() => setOpen((o) => !o)}
        onKeyDown={(e) => {
          if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
            e.preventDefault()
            setOpen(true)
          }
        }}
        disabled={!models.length}
        className="flex h-8 max-w-56 items-center gap-1.5 rounded-lg px-2.5 text-sm text-fg-soft hover:bg-muted hover:text-fg disabled:opacity-50"
      >
        <span className="truncate">
          {current?.name ?? (models.length ? '选择模型' : '暂无模型')}
        </span>
        <ChevronDown
          className={clsx('size-3.5 shrink-0 transition-transform', open && 'rotate-180')}
        />
      </button>
      {open && (
        <div
          ref={list}
          id={listId}
          role="listbox"
          aria-label="选择模型"
          onKeyDown={onListKey}
          className={clsx(
            'absolute left-0 z-30 max-h-80 w-72 max-w-[85vw] overflow-y-auto rounded-xl border border-line bg-surface p-1 shadow-xl',
            up ? 'bottom-full mb-1' : 'top-full mt-1',
          )}
        >
          {models.map((m) => (
            <button
              key={m.id}
              type="button"
              role="option"
              aria-selected={m.id === value}
              onClick={() => {
                onChange(m.id)
                setOpen(false)
                trigger.current?.focus()
              }}
              className="flex w-full items-start gap-2 rounded-lg px-2.5 py-2 text-left outline-none hover:bg-muted focus-visible:bg-muted"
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

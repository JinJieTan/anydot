import { advancedTools } from '../lib/advanced-tools'
import { isImeKey } from '../lib/keyboard'
import { Download, ImageIcon, Loader2, Trash2 } from 'lucide-react'
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { InfiniteCanvas, type CanvasNode } from '../components/InfiniteCanvas'
import { ModelPicker } from '../components/ModelPicker'
import { UpgradeButton } from '../components/Upgrade'
import { Button, Modal } from '../components/ui'
import { api, mediaUrl, type Generation } from '../lib/api'
import { errorText, useApp } from '../store'

const SIZES = [
  { value: '', label: '默认' },
  { value: '1024x1024', label: '方形 1:1' },
  { value: '1536x1024', label: '横版 3:2' },
  { value: '1024x1536', label: '竖版 2:3' },
]
const MODEL_KEY = 'anydot.imageModel'
/** Image height on a canvas card, in canvas px at 100%. */
const IMG_H = 240
/** Roughly how much of the canvas the floating composer covers. */
const COMPOSER_INSET = 190

function ratioOf(size?: string) {
  const m = /^(\d+)x(\d+)$/.exec(size ?? '')
  return m ? Number(m[1]) / Number(m[2]) : 1
}

export function ImagesView({ conversationId }: { conversationId?: string }) {
  const models = useApp((s) => s.models).filter((m) => m.kind === 'image')
  const notify = useApp((s) => s.notify)
  const onApiError = useApp((s) => s.onApiError)
  const refreshAccount = useApp((s) => s.refreshAccount)

  const [items, setItems] = useState<Generation[]>([])
  const [loaded, setLoaded] = useState(false)
  const [modelId, setModelId] = useState<string | null>(() => localStorage.getItem(MODEL_KEY))
  const [prompt, setPrompt] = useState('')
  const [referenceId, setReferenceId] = useState<string>()
  const promptField = useRef<HTMLTextAreaElement>(null)
  useLayoutEffect(() => {
    if (referenceId) promptField.current?.focus()
  }, [referenceId])
  const [size, setSize] = useState('')
  const [n, setN] = useState(1)
  const [submitting, setSubmitting] = useState(false)
  const [open, setOpen] = useState<{ gen: Generation; index: number } | null>(null)
  const timer = useRef<ReturnType<typeof setInterval> | null>(null)

  const model = models.find((m) => m.id === modelId) ?? models[0]
  const hasRunning = items.some((g) => g.status === 'running')

  const load = useCallback(async () => {
    try {
      const r = await api<{ generations: Generation[] }>(
        'GET',
        conversationId
          ? `/web/generations?conversationId=${encodeURIComponent(conversationId)}`
          : '/web/generations',
      )
      setItems(r.generations.filter((g) => g.kind === 'image'))
    } catch (err) {
      onApiError(err)
    } finally {
      setLoaded(true)
    }
  }, [conversationId, onApiError])

  useEffect(() => {
    void load()
  }, [load])

  // Poll while something is running; refresh the balance when it finishes.
  useEffect(() => {
    if (!hasRunning) return
    timer.current = setInterval(() => void load(), 3000)
    return () => {
      if (timer.current) clearInterval(timer.current)
      void refreshAccount()
    }
  }, [hasRunning, load, refreshAccount])

  const submit = async () => {
    if (!model || !prompt.trim() || submitting) return
    setSubmitting(true)
    try {
      const r = await api<{ generation: Generation }>('POST', '/web/generations', {
        conversationId,
        referenceId,
        modelId: model.id,
        prompt,
        n,
        size,
      })
      setItems((list) => [r.generation, ...list])
      setPrompt('')
      setReferenceId(undefined)
    } catch (err) {
      onApiError(err)
      notify(errorText(err), true)
    } finally {
      setSubmitting(false)
    }
  }

  const remove = async (g: Generation) => {
    if (!window.confirm('删除这组图片？删除后无法恢复。')) return
    try {
      await api('DELETE', `/web/generations/${g.id}`)
      setItems((list) => list.filter((x) => x.id !== g.id))
      setOpen(null)
    } catch (err) {
      notify(errorText(err), true)
    }
  }

  const restore = (g: Generation) => {
    setPrompt(g.prompt)
    setReferenceId(g.params.referenceId)
    setSize(g.params.size ?? '')
    setN(g.params.n ?? 1)
    setModelId(g.modelId)
    if (!models.some((m) => m.id === g.modelId)) notify('原模型已不可用，请确认生图模型后再试。')
    promptField.current?.focus()
  }

  const cost = model ? model.callPrice * n : 0

  // The API lists newest first; the canvas lays cards out oldest first.
  const nodes: CanvasNode[] = [...items].reverse().map((g) => {
    const count = g.status === 'done' && g.media.length ? g.media.length : (g.params.n ?? 1)
    const imgW = Math.round(IMG_H * ratioOf(g.params.size))
    return {
      id: g.id,
      w: Math.max(280, count * imgW + (count - 1) * 8 + 24),
      h: IMG_H + 72,
      content: (
        <GenerationCard
          g={g}
          count={count}
          imgW={imgW}
          canRetry={advancedTools || !g.params.referenceId}
          onReuse={() => {
            setPrompt(g.prompt)
            promptField.current?.focus()
          }}
          onRetry={() => restore(g)}
          onRemove={() => void remove(g)}
          onOpen={(index) => setOpen({ gen: g, index })}
        />
      ),
    }
  })

  return (
    <div className="flex h-full min-w-0 flex-col">
      {!conversationId && (
        <div className="flex h-12 shrink-0 items-center px-3 max-md:pl-14 md:pl-[var(--top-pad,0.75rem)]">
          <h1 className="px-2 text-sm font-semibold">生图</h1>
          <UpgradeButton />
        </div>
      )}
      <div className="relative min-h-0 flex-1 overflow-hidden">
        <InfiniteCanvas
          nodes={nodes}
          ready={loaded}
          storageKey={`anydot.imageCanvas.${conversationId ?? 'all'}`}
          bottomInset={COMPOSER_INSET}
          empty={
            <div className="flex flex-col items-center gap-2 text-fg-faint">
              <ImageIcon className="size-8" />
              <p className="text-sm">生成的图片会出现在画布上</p>
              <p className="text-xs">拖动空白处平移，Ctrl/⌘ + 滚轮或双指缩放，拖动卡片可以摆放</p>
            </div>
          }
        />

        <div className="pointer-events-none absolute inset-x-0 bottom-0 px-4 pt-2 pb-[max(0.75rem,env(safe-area-inset-bottom))]">
          <div className="pointer-events-auto mx-auto max-w-3xl space-y-3 rounded-2xl border border-line bg-surface p-3 shadow-lg">
            {referenceId && (
              <div className="flex items-center gap-2 text-sm">
                <img
                  src={mediaUrl(referenceId)}
                  className="size-12 rounded object-cover"
                  alt="本次修改的原图"
                />
                <span>编辑这张图</span>
                <button
                  type="button"
                  className="ml-auto min-h-11 px-2"
                  onClick={() => setReferenceId(undefined)}
                >
                  移除原图
                </button>
              </div>
            )}
            <textarea
              ref={promptField}
              aria-label="画面描述"
              value={prompt}
              onChange={(e) => setPrompt(e.target.value)}
              onKeyDown={(e) => {
                if (isImeKey(e.nativeEvent)) return
                if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) void submit()
              }}
              rows={2}
              maxLength={4000}
              placeholder={
                referenceId ? '描述希望对原图做哪些修改' : '描述你想要的画面，Ctrl/⌘ + Enter 生成'
              }
              className="block min-h-14 w-full resize-none bg-transparent px-1 py-1 text-[15px] outline-none placeholder:text-fg-faint"
            />
            <div className="flex flex-wrap items-center gap-2">
              <ModelPicker
                models={models}
                value={model?.id ?? null}
                onChange={(id) => {
                  setModelId(id)
                  localStorage.setItem(MODEL_KEY, id)
                }}
              />
              <select
                value={size}
                onChange={(e) => setSize(e.target.value)}
                className="h-8 rounded-lg border border-line bg-surface px-2 text-sm text-fg-soft"
                aria-label="尺寸"
              >
                {SIZES.map((s) => (
                  <option key={s.value} value={s.value}>
                    {s.label}
                  </option>
                ))}
              </select>
              <select
                value={n}
                onChange={(e) => setN(Number(e.target.value))}
                className="h-8 rounded-lg border border-line bg-surface px-2 text-sm text-fg-soft"
                aria-label="张数"
              >
                {[1, 2, 3, 4].map((v) => (
                  <option key={v} value={v}>
                    {v} 张
                  </option>
                ))}
              </select>
              <span className="grow" />
              {cost > 0 && <span className="text-xs text-fg-faint">约 {cost} 点</span>}
              <Button
                variant="primary"
                loading={submitting}
                disabled={!model || !prompt.trim()}
                onClick={() => void submit()}
              >
                {referenceId ? '生成修改版' : '生成'}
              </Button>
            </div>
            {!models.length && <p className="text-sm text-fg-soft">暂时没有可用的生图模型。</p>}
          </div>
        </div>
      </div>

      {open && (
        <Modal title="图片预览" wide onClose={() => setOpen(null)}>
          <div className="flex justify-end gap-3 p-2">
            {advancedTools && (
              <button
                type="button"
                className="min-h-11 rounded-lg bg-muted px-3 text-sm"
                onClick={() => {
                  setReferenceId(open.gen.media[open.index])
                  setOpen(null)
                }}
              >
                编辑这张图
              </button>
            )}
            <a
              href={mediaUrl(open.gen.media[open.index]!)}
              download={`anydot-${open.gen.id.slice(0, 8)}-${open.index + 1}.png`}
              className="grid size-11 place-items-center rounded-lg hover:bg-muted"
              title="下载"
            >
              <Download className="size-5" />
            </a>
          </div>
          <img
            src={mediaUrl(open.gen.media[open.index]!)}
            alt={open.gen.prompt}
            className="mx-auto max-h-[68dvh] max-w-full object-contain"
          />
        </Modal>
      )}
    </div>
  )
}

function GenerationCard({
  g,
  count,
  imgW,
  canRetry,
  onReuse,
  onRetry,
  onRemove,
  onOpen,
}: {
  g: Generation
  count: number
  imgW: number
  canRetry: boolean
  onReuse: () => void
  onRetry: () => void
  onRemove: () => void
  onOpen: (index: number) => void
}) {
  const meta = [
    g.params.size || '默认尺寸',
    `${count} 张`,
    g.points > 0 ? `消耗 ${g.points} 点` : '',
  ]
    .filter(Boolean)
    .join(' · ')
  return (
    <div className="flex h-full flex-col rounded-2xl border border-line bg-surface p-3 shadow-sm">
      <div className="mb-2 flex h-10 items-start gap-2">
        <div className="min-w-0 flex-1">
          <p className="truncate text-sm" title={g.prompt}>
            {g.prompt}
          </p>
          <p className="truncate text-xs text-fg-faint">{meta}</p>
        </div>
        <button
          type="button"
          className="shrink-0 rounded px-2 py-1 text-xs text-fg-soft hover:bg-muted"
          onClick={onReuse}
        >
          复用描述
        </button>
        <button
          type="button"
          title="删除"
          disabled={g.status === 'running'}
          onClick={onRemove}
          className="rounded p-1 text-fg-faint hover:bg-muted hover:text-red-600 disabled:opacity-30"
        >
          <Trash2 className="size-3.5" />
        </button>
      </div>
      {g.status === 'error' ? (
        <div className="flex min-h-0 flex-1 flex-col items-start justify-center gap-1 overflow-hidden rounded-xl border border-red-300/50 px-3 text-sm">
          <p role="status" className="line-clamp-5 break-all text-red-600">
            生成失败：{g.error || '未知错误'}
          </p>
          {canRetry && (
            <button type="button" className="min-h-11 underline" onClick={onRetry}>
              恢复参数并重试
            </button>
          )}
        </div>
      ) : (
        <div className="flex gap-2">
          {g.status === 'done'
            ? g.media.map((id, i) => (
                <button
                  key={id}
                  type="button"
                  onClick={(event) => {
                    event.currentTarget.focus({ preventScroll: true })
                    onOpen(i)
                  }}
                  className="shrink-0 overflow-hidden rounded-xl border border-line bg-muted"
                  style={{ width: imgW, height: IMG_H }}
                >
                  <img
                    src={mediaUrl(id)}
                    alt={g.prompt}
                    loading="lazy"
                    draggable={false}
                    className="size-full object-cover"
                  />
                </button>
              ))
            : Array.from({ length: count }, (_, i) => (
                <div
                  key={i}
                  className="flex shrink-0 flex-col items-center justify-center gap-2 rounded-xl border border-dashed border-line px-2 text-center text-xs text-fg-faint"
                  style={{ width: imgW, height: IMG_H }}
                >
                  <Loader2 className="spin size-5" />
                  {i === 0 && '生成中，可以先离开，稍后回来查看'}
                </div>
              ))}
        </div>
      )}
    </div>
  )
}

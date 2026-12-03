import { advancedTools } from '../lib/advanced-tools'
import { isImeKey } from '../lib/keyboard'
import clsx from 'clsx'
import { Download, ImageIcon, Loader2, Trash2 } from 'lucide-react'
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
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

  const cost = model ? model.callPrice * n : 0

  return (
    <div className="flex h-full min-w-0 flex-col">
      {!conversationId && (
        <div className="flex h-12 shrink-0 items-center px-3 max-md:pl-14 md:pl-[var(--top-pad,0.75rem)]">
          <h1 className="px-2 text-sm font-semibold">生图</h1>
          <UpgradeButton />
        </div>
      )}
      <div className="flex-1 overflow-y-auto">
        <div className="mx-auto max-w-4xl space-y-5 px-4 pb-6">
          <div className="space-y-3 rounded-2xl border border-line bg-surface p-3">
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
              rows={3}
              maxLength={4000}
              placeholder={
                referenceId ? '描述希望对原图做哪些修改' : '描述你想要的画面，Ctrl/⌘ + Enter 生成'
              }
              className="block min-h-20 w-full resize-none bg-transparent px-1 py-1 text-[15px] outline-none placeholder:text-fg-faint"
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

          {loaded && items.length === 0 && (
            <div className="flex flex-col items-center gap-2 py-16 text-fg-faint">
              <ImageIcon className="size-8" />
              <p className="text-sm">生成的图片会出现在这里</p>
            </div>
          )}

          <div className="space-y-5">
            {items.map((g) => (
              <section key={g.id} className="space-y-2">
                <div className="flex items-start gap-2">
                  <p className="min-w-0 flex-1 text-sm text-fg-soft line-clamp-2">{g.prompt}</p>
                  <button
                    type="button"
                    className="shrink-0 rounded px-2 text-xs text-fg-soft hover:bg-muted"
                    onClick={() => {
                      setPrompt(g.prompt)
                      promptField.current?.focus()
                    }}
                  >
                    复用描述
                  </button>
                  <button
                    type="button"
                    title="删除"
                    disabled={g.status === 'running'}
                    onClick={() => void remove(g)}
                    className="rounded p-1 text-fg-faint hover:bg-muted hover:text-red-600 disabled:opacity-30"
                  >
                    <Trash2 className="size-3.5" />
                  </button>
                </div>
                {g.status === 'running' && (
                  <div className="flex h-32 items-center justify-center gap-2 rounded-xl border border-dashed border-line text-sm text-fg-faint">
                    <Loader2 className="spin size-4" />
                    生成中，可以离开这个页面，稍后回来查看
                  </div>
                )}
                {g.status === 'error' && (
                  <div className="rounded-xl border border-red-300/50 px-3 py-2 text-sm">
                    <p role="status" className="text-red-600">
                      生成失败：{g.error || '未知错误'}
                    </p>
                    {(advancedTools || !g.params.referenceId) && <button
                      type="button"
                      className="min-h-11 underline"
                      onClick={() => {
                        setPrompt(g.prompt)
                        setReferenceId(g.params.referenceId)
                        setSize(g.params.size ?? '')
                        setN(g.params.n ?? 1)
                        setModelId(g.modelId)
                        if (!models.some((m) => m.id === g.modelId))
                          notify('原模型已不可用，请确认生图模型后再试。')
                        promptField.current?.focus()
                      }}
                    >
                      恢复参数并重试
                    </button>}
                  </div>
                )}
                {g.media.length > 0 && (
                  <div
                    className={clsx(
                      'grid gap-2',
                      g.media.length === 1
                        ? 'grid-cols-1 sm:max-w-sm'
                        : 'grid-cols-2 sm:grid-cols-4',
                    )}
                  >
                    {g.media.map((id, i) => (
                      <button
                        key={id}
                        type="button"
                        onClick={(event) => {
                          event.currentTarget.focus({ preventScroll: true })
                          setOpen({ gen: g, index: i })
                        }}
                        className="overflow-hidden rounded-xl border border-line bg-muted"
                      >
                        <img
                          src={mediaUrl(id)}
                          alt={g.prompt}
                          loading="lazy"
                          className="w-full object-cover"
                        />
                      </button>
                    ))}
                  </div>
                )}
                {g.points > 0 && <p className="text-xs text-fg-faint">消耗 {g.points} 点</p>}
              </section>
            ))}
          </div>
        </div>
      </div>

      {open && (
        <Modal title="图片预览" wide onClose={() => setOpen(null)}>
          <div className="flex justify-end gap-3 p-2">
            {advancedTools && <button
              type="button"
              className="min-h-11 rounded-lg bg-muted px-3 text-sm"
              onClick={() => {
                setReferenceId(open.gen.media[open.index])
                setOpen(null)
              }}
            >
              编辑这张图
            </button>}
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

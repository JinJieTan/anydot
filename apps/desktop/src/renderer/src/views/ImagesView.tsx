import { AlertCircle, Copy, Download, ImagePlus, Trash2, Wand2, X } from 'lucide-react'
import { useEffect, useMemo, useRef, useState } from 'react'
import type { ImageJobParams } from '@aitech/db'
import type { Attachment, ImageJobDTO } from '../../../shared/ipc'
import { InfiniteCanvas, type CanvasNode } from '../components/InfiniteCanvas'
import { ModelPicker } from '../components/ModelPicker'
import { Button, IconButton, Modal, Select, Spinner, Textarea } from '../components/ui'
import { api, blobUrl, invoke } from '../lib/api'
import { formatTime, readFileAsBytes } from '../lib/format'
import { attempt, succeeded, useApp } from '../store/app'

const SIZES = [
  { value: 'auto', label: '自动' },
  { value: '1024x1024', label: '1:1 方形' },
  { value: '1536x1024', label: '3:2 横向' },
  { value: '1024x1536', label: '2:3 纵向' },
]
const QUALITIES = [
  { value: 'auto', label: '自动' },
  { value: 'low', label: '低（快）' },
  { value: 'medium', label: '中' },
  { value: 'high', label: '高（慢）' },
]

/** Media height on a canvas card, in canvas px at 100%. */
const IMG_H = 240
/** Roughly how much of the canvas the floating composer covers. */
const COMPOSER_INSET = 200

function ratioOf(size?: string) {
  const m = /^(\d+)x(\d+)$/.exec(size ?? '')
  return m ? Number(m[1]) / Number(m[2]) : 1
}

const EXT: Record<string, string> = {
  'image/png': 'png',
  'image/jpeg': 'jpg',
  'image/webp': 'webp',
}

export function ImagesView() {
  const { models, settings, updateSettings, setView } = useApp()
  const imageModels = useMemo(
    () =>
      models.filter((m) => m.capabilities.includes('image') || m.capabilities.includes('video')),
    [models],
  )
  const [jobs, setJobs] = useState<ImageJobDTO[]>([])
  const [prompt, setPrompt] = useState('')
  const [params, setParams] = useState<ImageJobParams>({
    size: 'auto',
    quality: 'auto',
    n: 1,
    background: 'auto',
  })
  const [refs, setRefs] = useState<Attachment[]>([])
  const [viewing, setViewing] = useState<{ sha: string; job: ImageJobDTO } | null>(null)
  const fileRef = useRef<HTMLInputElement>(null)
  const [loaded, setLoaded] = useState(false)

  const modelId =
    imageModels.find((m) => m.id === settings.defaultImageModelId)?.id ?? imageModels[0]?.id ?? null
  const isVideo = !!imageModels.find((m) => m.id === modelId)?.capabilities.includes('video')

  useEffect(() => {
    void invoke('images.list')
      .then(setJobs)
      .finally(() => setLoaded(true))
    return api.on('image', (job) =>
      setJobs((list) => {
        const i = list.findIndex((j) => j.id === job.id)
        if (i === -1) return [job, ...list]
        const next = list.slice()
        next[i] = job
        return next
      }),
    )
  }, [])

  const addRefs = async (files: File[]) => {
    for (const f of files.filter((f) => f.type.startsWith('image/'))) {
      const att = await attempt(async () =>
        invoke('blobs.put', { data: await readFileAsBytes(f), mime: f.type, name: f.name }),
      )
      if (att) setRefs((r) => (r.some((x) => x.blob === att.blob) ? r : [...r, att]))
    }
  }

  const generate = async () => {
    if (!modelId || !prompt.trim()) return
    const job = await attempt(() =>
      invoke('images.generate', {
        modelId,
        prompt,
        params: isVideo
          ? {
              seconds: params.seconds ?? '8',
              size: params.size === 'auto' ? undefined : params.size,
            }
          : {
              ...params,
              seconds: undefined,
              size: params.size === 'auto' ? undefined : params.size,
              quality: params.quality === 'auto' ? undefined : params.quality,
              background: params.background === 'auto' ? undefined : params.background,
            },
        // Video takes at most one reference (first frame).
        sourceBlobIds: (isVideo ? refs.slice(0, 1) : refs).map((r) => r.blob),
      }),
    )
    if (job) setJobs((list) => [job, ...list.filter((j) => j.id !== job.id)])
  }

  const addAsReference = (sha: string) => {
    setRefs((r) =>
      r.some((x) => x.blob === sha)
        ? r
        : [...r, { blob: sha, mime: 'image/png', name: 'image.png' }],
    )
    setViewing(null)
  }

  // images.list is newest first; the canvas lays cards out oldest first.
  const nodes: CanvasNode[] = [...jobs].reverse().map((job) => {
    const video = job.params.kind === 'video'
    const count = video
      ? 1
      : job.status === 'done' && job.resultBlobIds.length
        ? job.resultBlobIds.length
        : (job.params.n ?? 1)
    const imgW = Math.round(IMG_H * ratioOf(job.params.size))
    return {
      id: job.id,
      w: Math.max(300, count * imgW + (count - 1) * 8 + 24),
      h: IMG_H + 72,
      content: (
        <JobCard
          job={job}
          count={count}
          imgW={imgW}
          onView={(sha) => setViewing({ sha, job })}
          onReuse={() => {
            setPrompt(job.prompt)
            setRefs(
              job.sourceBlobIds.map((b) => ({
                blob: b,
                mime: 'image/png',
                name: 'image.png',
              })),
            )
          }}
          onDelete={async () => {
            if (!window.confirm('删除这条生成记录？')) return
            const ok = await succeeded(() => invoke('images.delete', job.id))
            if (ok) setJobs((list) => list.filter((j) => j.id !== job.id))
          }}
        />
      ),
    }
  })

  return (
    <div className="flex h-full flex-col">
      <header className="drag flex h-12 shrink-0 items-center border-b border-line px-4 max-md:pl-14">
        <h1 className="text-sm font-medium">生图 / 视频</h1>
      </header>

      <div className="relative min-h-0 flex-1 overflow-hidden">
        <InfiniteCanvas
          nodes={nodes}
          ready={loaded}
          storageKey="anydot.imageCanvas"
          bottomInset={COMPOSER_INSET}
          empty={
            <div className="flex flex-col items-center gap-2 text-fg-faint">
              <Wand2 className="size-8" />
              <p className="text-sm">生成的图片和视频会出现在画布上</p>
              <p className="text-xs">拖动空白处平移，Ctrl/⌘ + 滚轮或双指缩放，拖动卡片可以摆放</p>
            </div>
          }
        />

        {/* ── composer ── */}
        <div className="pointer-events-none absolute inset-x-0 bottom-0 px-4 pt-2 pb-4">
          <div
            className="pointer-events-auto mx-auto max-w-3xl space-y-3 rounded-2xl border border-line bg-surface p-3 shadow-lg"
            onDragOver={(e) => e.preventDefault()}
            onDrop={(e) => {
              e.preventDefault()
              void addRefs([...e.dataTransfer.files])
            }}
          >
            {imageModels.length === 0 && (
              <div className="flex items-center gap-3 text-sm text-fg-soft">
                <span className="min-w-0 flex-1">还没有可用的生图模型（如 gpt-image-2）。</span>
                <Button size="sm" onClick={() => setView('settings')}>
                  去设置添加
                </Button>
              </div>
            )}
            {refs.length > 0 && (
              <div className="flex flex-wrap items-center gap-2">
                {refs.map((r) => (
                  <div key={r.blob} className="group relative">
                    <img
                      src={blobUrl(r.blob)}
                      alt=""
                      className="size-14 rounded-lg border border-line object-cover"
                    />
                    <button
                      type="button"
                      aria-label="移除参考图"
                      onClick={() => setRefs((list) => list.filter((x) => x.blob !== r.blob))}
                      className="absolute -top-1.5 -right-1.5 hidden size-5 items-center justify-center rounded-full bg-fg text-surface group-hover:flex"
                    >
                      <X className="size-3" />
                    </button>
                  </div>
                ))}
                <span className="text-xs text-fg-faint">
                  {isVideo ? '首帧图（只用第一张）' : '参考图'}
                </span>
              </div>
            )}
            <Textarea
              rows={3}
              value={prompt}
              onChange={(e) => setPrompt(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) void generate()
              }}
              placeholder="描述你想要的画面，例如：清晨薄雾中的江南水乡，水彩风格（⌘/Ctrl + Enter 生成）"
            />
            <div className="flex flex-wrap items-center gap-2">
              {imageModels.length > 0 && (
                <div className="rounded-lg border border-line">
                  <ModelPicker
                    capability={['image', 'video']}
                    direction="up"
                    value={modelId}
                    onChange={(id) => void updateSettings({ defaultImageModelId: id })}
                  />
                </div>
              )}
              <IconButton
                label={isVideo ? '添加首帧图' : '添加参考图'}
                onClick={() => fileRef.current?.click()}
              >
                <ImagePlus className="size-4" />
              </IconButton>
              <input
                ref={fileRef}
                type="file"
                accept="image/*"
                multiple
                hidden
                onChange={(e) => {
                  void addRefs([...(e.target.files ?? [])])
                  e.target.value = ''
                }}
              />
              {isVideo ? (
                <>
                  <Select
                    aria-label="时长"
                    className="w-auto"
                    value={params.seconds ?? '8'}
                    onChange={(e) => setParams({ ...params, seconds: e.target.value })}
                  >
                    {['4', '8', '12'].map((x) => (
                      <option key={x} value={x}>
                        {x} 秒
                      </option>
                    ))}
                  </Select>
                  <Select
                    aria-label="画面"
                    className="w-auto"
                    value={params.size}
                    onChange={(e) => setParams({ ...params, size: e.target.value })}
                  >
                    <option value="auto">默认画面</option>
                    <option value="1280x720">横屏 16:9</option>
                    <option value="720x1280">竖屏 9:16</option>
                  </Select>
                </>
              ) : (
                <>
                  <Select
                    aria-label="尺寸"
                    className="w-auto"
                    value={params.size}
                    onChange={(e) => setParams({ ...params, size: e.target.value })}
                  >
                    {SIZES.map((s) => (
                      <option key={s.value} value={s.value}>
                        {s.value === 'auto' ? '自动尺寸' : s.label}
                      </option>
                    ))}
                  </Select>
                  <Select
                    aria-label="质量"
                    className="w-auto"
                    value={params.quality}
                    onChange={(e) => setParams({ ...params, quality: e.target.value })}
                  >
                    {QUALITIES.map((s) => (
                      <option key={s.value} value={s.value}>
                        {s.value === 'auto' ? '自动质量' : `质量 ${s.label}`}
                      </option>
                    ))}
                  </Select>
                  <Select
                    aria-label="数量"
                    className="w-auto"
                    value={params.n}
                    onChange={(e) => setParams({ ...params, n: Number(e.target.value) })}
                  >
                    {[1, 2, 3, 4].map((n) => (
                      <option key={n} value={n}>
                        {n} 张
                      </option>
                    ))}
                  </Select>
                  <Select
                    aria-label="背景"
                    className="w-auto"
                    value={params.background}
                    onChange={(e) =>
                      setParams({
                        ...params,
                        background: e.target.value as ImageJobParams['background'],
                      })
                    }
                  >
                    <option value="auto">自动背景</option>
                    <option value="opaque">不透明背景</option>
                    <option value="transparent">透明背景</option>
                  </Select>
                </>
              )}
              <span className="grow" />
              <Button
                variant="primary"
                disabled={!modelId || !prompt.trim()}
                onClick={() => void generate()}
              >
                <Wand2 className="size-4" />
                {isVideo ? '生成视频' : refs.length ? '编辑生成' : '生成'}
              </Button>
            </div>
          </div>
        </div>
      </div>

      <Modal open={!!viewing} onClose={() => setViewing(null)} wide>
        {viewing && (
          <div>
            <div className="flex items-center justify-center bg-[repeating-conic-gradient(var(--muted)_0_25%,transparent_0_50%)] bg-[length:20px_20px] p-4">
              <img
                src={blobUrl(viewing.sha)}
                alt=""
                className="max-h-[70vh] max-w-full rounded-lg"
              />
            </div>
            <div className="flex items-center gap-2 border-t border-line px-4 py-3">
              <p className="line-clamp-2 min-w-0 flex-1 text-sm text-fg-soft">
                {viewing.job.prompt}
              </p>
              <ImageActions sha={viewing.sha} onUseAsRef={() => addAsReference(viewing.sha)} />
              <IconButton label="关闭" onClick={() => setViewing(null)}>
                <X className="size-4" />
              </IconButton>
            </div>
          </div>
        )}
      </Modal>
    </div>
  )
}

function ImageActions({ sha, onUseAsRef }: { sha: string; onUseAsRef?: () => void }) {
  const { notify } = useApp()
  return (
    <>
      {onUseAsRef && (
        <Button size="sm" onClick={onUseAsRef}>
          <ImagePlus className="size-3.5" />
          作为参考图
        </Button>
      )}
      <Button
        size="sm"
        onClick={async () => {
          const ok = await succeeded(() => invoke('blobs.copyImage', sha))
          if (ok) notify('已复制到剪贴板')
        }}
      >
        <Copy className="size-3.5" />
        复制
      </Button>
      <Button
        size="sm"
        onClick={() =>
          void attempt(() =>
            invoke('blobs.saveAs', {
              sha256: sha,
              suggestedName: `anydot-${sha.slice(0, 8)}.${EXT['image/png']}`,
            }),
          )
        }
      >
        <Download className="size-3.5" />
        保存
      </Button>
    </>
  )
}

function JobCard({
  job,
  count,
  imgW,
  onView,
  onReuse,
  onDelete,
}: {
  job: ImageJobDTO
  count: number
  imgW: number
  onView: (sha: string) => void
  onReuse: () => void
  onDelete: () => void
}) {
  const video = job.params.kind === 'video'
  return (
    <div className="group flex h-full flex-col rounded-2xl border border-line bg-surface p-3 shadow-sm">
      <div className="mb-2 flex h-10 items-start gap-2">
        <div className="min-w-0 flex-1">
          <p className="truncate text-sm" title={job.prompt}>
            {job.prompt}
          </p>
          <p className="truncate text-xs text-fg-faint">
            {job.modelId} ·{' '}
            {video ? `${job.params.seconds ?? '?'} 秒视频` : (job.params.size ?? '自动尺寸')} ·{' '}
            {formatTime(job.createdAt)}
            {job.sourceBlobIds.length > 0 && ` · ${job.sourceBlobIds.length} 张参考图`}
          </p>
        </div>
        <div className="flex shrink-0 gap-1 opacity-0 transition-opacity group-hover:opacity-100">
          <Button size="sm" variant="ghost" onClick={onReuse}>
            复用
          </Button>
          <IconButton label="删除" onClick={onDelete}>
            <Trash2 className="size-3.5" />
          </IconButton>
        </div>
      </div>
      {job.status === 'error' ? (
        <div className="flex min-h-0 flex-1 items-start gap-2 overflow-hidden rounded-xl border border-red-500/30 bg-red-500/8 px-3 py-2 text-sm text-red-700 dark:text-red-300">
          <AlertCircle className="mt-0.5 size-4 shrink-0" />
          <span className="line-clamp-8 break-all">{job.error}</span>
        </div>
      ) : video ? (
        job.status === 'done' && job.resultBlobIds[0] ? (
          <video
            data-no-drag
            src={blobUrl(job.resultBlobIds[0])}
            controls
            preload="metadata"
            className="rounded-xl border border-line bg-black object-contain"
            style={{ width: imgW, height: IMG_H }}
          />
        ) : (
          <div
            className="flex flex-col items-center justify-center gap-3 rounded-xl border border-line bg-muted"
            style={{ width: imgW, height: IMG_H }}
          >
            <Spinner />
            <div className="w-48 max-w-[80%]">
              <div className="h-1.5 overflow-hidden rounded-full bg-line">
                <div
                  className="h-full bg-accent transition-all"
                  style={{ width: `${job.params.progress ?? 0}%` }}
                />
              </div>
              <div className="mt-1.5 text-center text-xs text-fg-faint">
                视频生成中 {job.params.progress ?? 0}% · 通常需要几分钟
              </div>
            </div>
          </div>
        )
      ) : (
        <div className="flex gap-2">
          {job.status === 'done'
            ? job.resultBlobIds.map((sha, i) => (
                <button
                  key={`${sha}-${i}`}
                  type="button"
                  onClick={() => onView(sha)}
                  className="shrink-0 overflow-hidden rounded-xl border border-line bg-muted"
                  style={{ width: imgW, height: IMG_H }}
                >
                  <img
                    src={blobUrl(sha)}
                    alt=""
                    draggable={false}
                    className="size-full object-cover"
                  />
                </button>
              ))
            : Array.from({ length: count }, (_, i) => (
                <div
                  key={i}
                  className="flex shrink-0 animate-pulse items-center justify-center rounded-xl border border-line bg-muted"
                  style={{ width: imgW, height: IMG_H }}
                >
                  <Spinner />
                </div>
              ))}
        </div>
      )}
    </div>
  )
}

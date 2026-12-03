import type { Message } from '../lib/api'
import { Modal } from './ui'
import { Check, Copy } from 'lucide-react'
import { lazy, Suspense, memo, useState } from 'react'
export function CopyButton({ text, className }: { text: string; className?: string }) {
  const [done, setDone] = useState(false)
  const [manual, setManual] = useState(false)
  return (
    <>
      <button
        type="button"
        className={className}
        title={done ? '已复制' : '复制'}
        onClick={async () => {
          try {
            await navigator.clipboard.writeText(text)
            setDone(true)
            setTimeout(() => setDone(false), 1500)
          } catch {
            setManual(true)
          }
        }}
      >
        {done ? <Check className="size-3.5" /> : <Copy className="size-3.5" />}
      </button>
      {manual && (
        <Modal title="手动复制" onClose={() => setManual(false)}>
          <div className="space-y-2 p-4">
            <p className="text-sm">浏览器未能写入剪贴板。可复制下方已选中的文字。</p>
            <textarea
              readOnly
              autoFocus
              aria-label="待复制的文字"
              className="min-h-28 w-full rounded border border-line p-2"
              value={text}
              onFocus={(event) => event.currentTarget.select()}
            />
          </div>
        </Modal>
      )}
    </>
  )
}

const Body = lazy(() => import('./MarkdownBody'))

export const Markdown = memo(function Markdown({
  text,
  shared = false,
  sources,
  onVerify,
}: {
  text: string
  onVerify?: (paragraph: string, url: string) => void
  sources?: Message['sources']
  shared?: boolean
}) {
  return (
    <Suspense fallback={<div className="whitespace-pre-wrap break-words">{text}</div>}>
      <Body text={text} shared={shared} sources={sources} onVerify={onVerify} />
    </Suspense>
  )
})

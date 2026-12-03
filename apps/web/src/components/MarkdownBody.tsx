import type { Message } from '../lib/api'
import { lazy, Suspense, useState, useMemo, type ReactNode } from 'react'
import { Modal } from './ui'
import { evidenceText } from './SourceEvidence'
import { CopyButton } from './Markdown'
import ReactMarkdown, { type Components } from 'react-markdown'
import rehypeHighlight from 'rehype-highlight'
import remarkGfm from 'remark-gfm'
const MathMarkdown = lazy(() => import('./MathMarkdown'))

function textContent(node: ReactNode): string {
  if (typeof node === 'string' || typeof node === 'number') return String(node)
  if (Array.isArray(node)) return node.map(textContent).join('')
  if (node && typeof node === 'object' && 'props' in node)
    return textContent((node as { props: { children?: ReactNode } }).props.children)
  return ''
}

const components: Components = {
  pre({ children }) {
    const code = Array.isArray(children) ? children[0] : children
    const className =
      (code && typeof code === 'object' && 'props' in code
        ? (code as { props: { className?: string } }).props.className
        : '') ?? ''
    const lang = /language-([\w-]+)/.exec(className)?.[1] ?? ''
    return (
      <div className="code-block overflow-hidden rounded-xl border border-line bg-code">
        <div className="flex h-8 items-center justify-between border-b border-line px-3 text-xs text-fg-faint">
          <span>{lang || 'text'}</span>
          <CopyButton
            text={textContent(children).replace(/\n$/, '')}
            className="rounded p-1 hover:bg-muted hover:text-fg"
          />
        </div>
        <pre>{children}</pre>
      </div>
    )
  },
  a({ href, children }) {
    return (
      <a href={href} target="_blank" rel="noreferrer noopener">
        {children}
      </a>
    )
  },
}

const sharedComponents: Components = {
  ...components,
  img: ({ alt }) => <span>{alt || '图片'}</span>,
}

export default function Markdown({
  text,
  shared = false,
  sources,
  onVerify,
}: {
  text: string
  shared?: boolean
  onVerify?: (paragraph: string, url: string) => void
  sources?: Message['sources']
}) {
  const [citation, select] = useState<{ url: string; paragraph: string } | null>(null)
  const selected = sources?.find((source) => source.url === citation?.url)
  const renderers = useMemo<Components>(() => {
    if (shared) return sharedComponents
    if (!sources?.length) return components
    return {
      ...components,
      a({ href, children }) {
        const index = sources.findIndex((source) => source.url === href)
        if (index < 0)
          return (
            <a href={href} target="_blank" rel="noreferrer noopener">
              {children}
            </a>
          )
        const source = sources[index]!
        return (
          <button
            type="button"
            className="rounded bg-muted px-1 underline"
            aria-label={`来源 ${index + 1}，${source.title}`}
            aria-haspopup="dialog"
            data-citation=""
            onClick={(event) => {
              const block = event.currentTarget.closest('p, li, td, th, h1, h2, h3, h4, h5, h6')
              const copy = block?.cloneNode(true) as HTMLElement | undefined
              copy?.querySelectorAll('[data-citation]').forEach((marker) => marker.remove())
              select({ url: source.url, paragraph: copy?.textContent?.trim() ?? '' })
            }}
          >
            {children}
          </button>
        )
      },
    }
  }, [shared, sources])
  const plain = (
    <ReactMarkdown
      remarkPlugins={[remarkGfm]}
      rehypePlugins={[[rehypeHighlight, { detect: false }]]}
      components={renderers}
    >
      {text}
    </ReactMarkdown>
  )
  return (
    <>
      <div className="md">
        {/\$[^$]+\$|```math|\\[(\[]/.test(text) ? (
          <Suspense fallback={plain}>
            <MathMarkdown text={text} components={renderers} />
          </Suspense>
        ) : (
          plain
        )}
      </div>
      {selected && (
        <Modal title="引用来源" onClose={() => select(null)}>
          <div className="space-y-3 break-words p-5">
            {citation?.paragraph && (
              <section>
                <h3 className="text-xs text-fg-soft">回答中的段落</h3>
                <blockquote className="mt-1 border-l-2 pl-3 text-sm">
                  {citation.paragraph}
                </blockquote>
              </section>
            )}
            <h3 className="font-semibold">{selected.title}</h3>
            <p className="whitespace-pre-wrap text-sm">{evidenceText(selected)}</p>
            <a
              href={selected.url}
              className="inline-block py-2 underline"
              target="_blank"
              rel="noopener noreferrer"
            >
              打开原文
            </a>
            {onVerify && citation?.paragraph && (
              <button
                type="button"
                className="block rounded-lg bg-muted px-3 py-2"
                onClick={() => {
                  select(null)
                  onVerify(citation.paragraph, selected.url)
                }}
              >
                在对话中核对依据
              </button>
            )}
          </div>
        </Modal>
      )}
    </>
  )
}

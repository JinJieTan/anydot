import type { WebSource } from '../lib/api'

function excerptLabel(source: WebSource) {
  return source.excerptProvider === 'brave' ? '搜索引擎摘录' : '原文片段'
}

export function evidenceText(source: WebSource) {
  return source.excerpt
    ? `${excerptLabel(source)}：${source.excerpt}`
    : `搜索摘要：${source.description}`
}

export function SourceEvidence({ source }: { source: WebSource }) {
  return (
    <div className="break-words text-sm text-fg-soft">
      <p>搜索摘要：{source.description}</p>
      {source.excerpt && (
        <details>
          <summary className="cursor-pointer py-2">查看{excerptLabel(source)}</summary>
          <blockquote className="whitespace-pre-wrap border-l-2 pl-3">{source.excerpt}</blockquote>
        </details>
      )}
    </div>
  )
}

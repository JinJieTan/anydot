import { useEffect, useRef, useState } from 'react'
import { Button } from './ui'

export function CanvasRunner({ draft }: { draft: string }) {
  const worker = useRef<Worker | null>(null)
  const [busy, setBusy] = useState(false)
  const [output, setOutput] = useState('')
  useEffect(() => () => worker.current?.terminate(), [])
  const stop = (message: string) => {
    worker.current?.terminate()
    worker.current = null
    setBusy(false)
    setOutput(message)
  }
  const run = () => {
    try {
      const engine = new Worker(new URL('../lib/canvas-runner.worker.ts', import.meta.url), {
        type: 'module',
      })
      worker.current = engine
      const timeout = setTimeout(() => {
        if (worker.current === engine) stop('运行超时')
      }, 12000)
      engine.onmessage = ({ data }) => {
        clearTimeout(timeout)
        stop(String(data))
      }
      engine.onerror = () => {
        clearTimeout(timeout)
        stop('运行环境加载失败，请重试')
      }
      setBusy(true)
      setOutput('运行中…')
      const blocks = Array.from(
        draft.matchAll(/^```(?:js|javascript)\s*\n([\s\S]*?)^```\s*$/gm),
        (m) => m[1],
      )
      engine.postMessage(blocks.length ? blocks.join('\n') : draft)
    } catch {
      stop('无法启动运行环境')
    }
  }
  return (
    <div className="space-y-2">
      <Button disabled={!draft.trim()} onClick={busy ? () => stop('已停止') : run}>
        {busy ? '停止运行' : '运行 JavaScript'}
      </Button>
      {output && (
        <pre
          aria-label="运行输出"
          role="status"
          className="max-h-48 overflow-auto whitespace-pre-wrap break-words rounded-lg bg-muted p-2 text-sm"
        >
          {output}
        </pre>
      )}
    </div>
  )
}

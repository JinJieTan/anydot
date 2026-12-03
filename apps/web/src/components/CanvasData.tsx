import { useState } from 'react'
import { Button } from './ui'

export function CanvasData({ append }: { append: (text: string) => void }) {
  const [data, setData] = useState<string[][]>([])
  const [column, setColumn] = useState(0)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [name, setName] = useState('')
  const read = async (file: File) => {
    setBusy(true)
    setError('')
    setData([])
    try {
      if (file.size > 2 * 1024 * 1024) throw new Error('请选择 2 MB 以内的表格')
      const { default: csv } = await import('papaparse')
      const result = csv.parse<string[]>(await file.text(), {
        skipEmptyLines: 'greedy',
        delimiter: /\.tsv$/i.test(file.name) ? '\t' : ',',
      })
      if (result.errors.length || result.data.length < 2)
        throw new Error('表格需要一行列名和至少一行有效数据')
      setName(file.name)
      setData(result.data)
      setColumn(0)
    } catch (e) {
      setError(e instanceof Error ? e.message : '表格读取失败')
    } finally {
      setBusy(false)
    }
  }
  const values = data
    .slice(1)
    .map((row) => row[column]?.trim())
    .filter((v) => v && Number.isFinite(Number(v)))
    .map(Number)
  const count = values.length
  const sum = values.reduce((a, b) => a + b, 0)
  const metrics = count
    ? ([
        ['数值个数', count],
        ['合计', sum],
        ['平均值', sum / count],
        ['最小值', values.reduce((a, b) => Math.min(a, b))],
        ['最大值', values.reduce((a, b) => Math.max(a, b))],
      ] as const)
    : []
  const low = metrics[3]?.[1] ?? 0
  const high = metrics[4]?.[1] ?? 0
  const bins = Array<number>(low === high ? 1 : 6).fill(0)
  for (const value of values) {
    const fraction = low === high ? 0 : (value / 2 - low / 2) / (high / 2 - low / 2)
    const index = Math.max(0, Math.min(bins.length - 1, Math.floor(fraction * bins.length) || 0))
    bins[index] = bins[index]! + 1
  }
  const exportChart = () => {
    const canvas = document.createElement('canvas')
    canvas.width = 960
    canvas.height = 540
    const ctx = canvas.getContext('2d')
    if (!ctx) return setError('浏览器无法导出图表')
    ctx.fillStyle = '#ffffff'
    ctx.fillRect(0, 0, 960, 540)
    ctx.fillStyle = '#222222'
    ctx.font = 'bold 30px sans-serif'
    ctx.fillText(`${data[0]?.[column] || `第 ${column + 1} 列`} · 数值分布`, 48, 58, 864)
    ctx.font = '20px sans-serif'
    ctx.fillText(`${name} · ${count} 个数值`, 48, 98, 864)
    const width = 864 / bins.length
    bins.forEach((value, index) => {
      const height = (270 * value) / Math.max(...bins)
      const left = 48 + index * width
      ctx.fillStyle = '#356e65'
      ctx.fillRect(left + 4, 436 - height, width - 8, height)
      ctx.fillStyle = '#222222'
      ctx.textAlign = 'center'
      ctx.fillText(String(value), left + width / 2, 426 - height)
    })
    ctx.textAlign = 'left'
    ctx.fillText(String(low), 48, 478)
    if (high !== low) {
      ctx.textAlign = 'right'
      ctx.fillText(String(high), 912, 478)
    }
    const link = document.createElement('a')
    link.download = `${name}-分布.png`
    link.href = canvas.toDataURL('image/png')
    link.click()
  }
  return (
    <details className="rounded-xl border border-line p-3">
      <summary>分析表格</summary>
      <div className="mt-3 space-y-3">
        <label className="block text-sm">
          选择 CSV 或 TSV
          <input
            type="file"
            accept=".csv,.tsv"
            disabled={busy}
            className="mt-2 block w-full"
            onChange={(e) => {
              const file = e.target.files?.[0]
              e.target.value = ''
              if (file) void read(file)
            }}
          />
        </label>
        {error && <p role="alert">{error}</p>}
        {!!data.length && (
          <>
            <label className="block">
              分析列{' '}
              <select
                aria-label="分析列"
                value={column}
                className="max-w-full rounded bg-muted p-2"
                onChange={(e) => setColumn(Number(e.target.value))}
              >
                {data[0]!.map((v, i) => (
                  <option key={i} value={i}>
                    {v || `第 ${i + 1} 列`}
                  </option>
                ))}
              </select>
            </label>
            <p className="text-sm">
              共 {data.length - 1} 行，{data.length - 1 - count} 个空值或非数值
            </p>
            {count > 0 && (
              <>
                <dl className="grid grid-cols-2 gap-2 text-sm">
                  {metrics.map(([k, v]) => (
                    <div key={k}>
                      <dt className="text-fg-soft">{k}</dt>
                      <dd>{v.toLocaleString(undefined, { maximumFractionDigits: 6 })}</dd>
                    </div>
                  ))}
                </dl>
                <figure className="space-y-1">
                  <figcaption className="text-sm">数值分布</figcaption>
                  <div className="flex h-16 items-end gap-1">
                    {bins.map((v, i) => (
                      <div
                        key={i}
                        className="flex-1 rounded-t bg-accent"
                        title={`${v} 行`}
                        style={{ height: `${(100 * v) / Math.max(...bins)}%` }}
                      />
                    ))}
                  </div>
                  <div className="flex justify-between text-xs text-fg-soft">
                    <span>{low}</span>
                    <span>{high}</span>
                  </div>
                </figure>
                <Button onClick={exportChart}>下载分布图 PNG</Button>
                <Button
                  onClick={() =>
                    append(
                      `\n\n${name} · ${data[0]![column]}\n\n${metrics.map(([k, v]) => `- ${k}：${v}`).join('\n')}`,
                    )
                  }
                >
                  将统计写入画布
                </Button>
              </>
            )}
          </>
        )}
      </div>
    </details>
  )
}

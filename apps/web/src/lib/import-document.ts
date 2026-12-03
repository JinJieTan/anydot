const documentTypes = /\.(txt|md|csv|tsv|json|log|pdf|docx|pptx|xlsx)$/i
export const acceptsDocument = (file: File) => documentTypes.test(file.name)

/** Extract locally. The reader can edit the text before it enters a conversation. */
export async function readDocument(
  file: File,
  signal?: AbortSignal,
  progress?: (page: number, total: number) => void,
): Promise<string> {
  if (file.size > 15 * 1024 * 1024) throw new Error('文件超过 15 MB，请选取需要讨论的部分')
  signal?.throwIfAborted()
  let content: string
  if (/\.pdf$/i.test(file.name)) {
    const [pdfjs, worker] = await Promise.all([
      import('pdfjs-dist'),
      import('pdfjs-dist/build/pdf.worker.min.mjs?url'),
    ])
    pdfjs.GlobalWorkerOptions.workerSrc = worker.default
    const task = pdfjs.getDocument({ data: await file.arrayBuffer(), useSystemFonts: true })
    const stop = () => {
      void task.destroy().catch(() => {})
    }
    signal?.addEventListener('abort', stop, { once: true })
    try {
      signal?.throwIfAborted()
      const pdf = await task.promise
      const parts: string[] = []
      for (let n = 1; n <= pdf.numPages; n++) {
        signal?.throwIfAborted()
        progress?.(n, pdf.numPages)
        const page = await pdf.getPage(n)
        const text = await page.getTextContent()
        const words = text.items
          .map((item) => ('str' in item ? item.str + (item.hasEOL ? '\n' : ' ') : ''))
          .join('')
          .trim()
        if (words) parts.push(`第 ${n} 页\n${words}`)
        page.cleanup()
      }
      content = parts.join('\n\n')
    } finally {
      signal?.removeEventListener('abort', stop)
      await task.destroy()
    }
  } else if (/\.(xlsx|pptx)$/i.test(file.name)) {
    const slides = /\.pptx$/i.test(file.name)
    const worker = slides
      ? new Worker(new URL('./slides.worker.ts', import.meta.url), { type: 'module' })
      : new Worker(new URL('./workbook.worker.ts', import.meta.url), { type: 'module' })
    let stop: (() => void) | undefined
    try {
      content = await new Promise<string>((resolve, reject) => {
        stop = () => reject(new DOMException('读取已取消', 'AbortError'))
        signal?.addEventListener('abort', stop, { once: true })
        worker.onmessage = ({ data }) =>
          data.error ? reject(new Error(data.error)) : resolve(data.content)
        worker.onerror = () => reject(new Error('文件读取失败，请检查文件后重试。'))
        worker.postMessage(file)
      })
    } finally {
      if (stop) signal?.removeEventListener('abort', stop)
      worker.terminate()
    }
  } else if (/\.docx$/i.test(file.name)) {
    const { default: mammoth } = await import('mammoth')
    content = (await mammoth.extractRawText({ arrayBuffer: await file.arrayBuffer() })).value
  } else {
    if (file.size > 1024 * 1024) throw new Error('文本文件超过 1 MB，请选取需要讨论的部分')
    content = await file.text()
  }
  signal?.throwIfAborted()
  if (!content.trim() || content.includes('\0'))
    throw new Error('未提取到可读文字。扫描文档可以按图片添加。')
  return `【${file.name}】\n${content.trim()}`
}

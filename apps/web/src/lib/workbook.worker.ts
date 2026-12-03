import readWorkbook from 'read-excel-file/web-worker'

self.onmessage = async ({ data: file }: MessageEvent<File>) => {
  try {
    const sheets = await readWorkbook(file)
    const sections: string[] = []
    let length = 0
    for (const sheet of sheets) {
      const rows: string[] = []
      for (const cells of sheet.data) {
        const row = cells
          .map((cell) => (cell instanceof Date ? cell.toISOString() : String(cell ?? '')))
          .join('\t')
        length += row.length + 1
        if (length > 900000) throw new Error('工作簿文字过多，请选取需要讨论的工作表。')
        if (row.trim()) rows.push(row)
      }
      if (rows.length) sections.push(`工作表「${sheet.sheet}」\n${rows.join('\n')}`)
    }
    self.postMessage({ content: sections.join('\n\n') })
  } catch (error) {
    self.postMessage({ error: error instanceof Error ? error.message : '工作簿读取失败' })
  }
}

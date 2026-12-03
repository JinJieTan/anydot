import { strFromU8, unzipSync } from 'fflate'
import { DOMParser } from '@xmldom/xmldom'

self.onmessage = async ({ data: file }: MessageEvent<File>) => {
  try {
    let expanded = 0
    const parts = unzipSync(new Uint8Array(await file.arrayBuffer()), {
      filter(entry) {
        if (
          !/^ppt\/(presentation\.xml|_rels\/presentation\.xml\.rels|slides\/[^/]+\.xml)$/.test(
            entry.name,
          )
        )
          return false
        expanded += entry.originalSize
        if (expanded > 32 * 1024 * 1024)
          throw new Error('演示文稿内容过多，请选取需要讨论的幻灯片。')
        return true
      },
    })
    function xml(path: string) {
      const part = parts[path]
      if (!part) throw new Error('演示文稿缺少页面数据，请重新导出 PPTX。')
      return new DOMParser().parseFromString(strFromU8(part), 'application/xml')
    }
    const paths = new Map<string, string>()
    const relationships = xml('ppt/_rels/presentation.xml.rels')
    for (const rel of Array.from(relationships.getElementsByTagNameNS('*', 'Relationship'))) {
      if (
        !rel.getAttribute('Type')?.endsWith('/slide') ||
        rel.getAttribute('TargetMode') === 'External'
      )
        continue
      const path = new URL(
        rel.getAttribute('Target') ?? '',
        'https://package.invalid/ppt/presentation.xml',
      ).pathname.slice(1)
      paths.set(rel.getAttribute('Id') ?? '', path)
    }
    const slides = Array.from(xml('ppt/presentation.xml').getElementsByTagNameNS('*', 'sldId'))
    const sections = slides.map((slide, index) => {
      const ref = Array.from(slide.attributes).find(
        (a) => a.localName === 'id' && a.namespaceURI?.endsWith('/relationships'),
      )
      const doc = xml(paths.get(ref?.value ?? '') ?? '')
      const paragraphs = Array.from(doc.getElementsByTagNameNS('*', 'p'))
        .map((p) =>
          Array.from(p.getElementsByTagNameNS('*', 't'))
            .map((run) => run.textContent)
            .join(''),
        )
        .filter((text) => text.trim())
      return paragraphs.length ? `第 ${index + 1} 张幻灯片\n${paragraphs.join('\n')}` : ''
    })
    self.postMessage({ content: sections.filter(Boolean).join('\n\n') })
  } catch (error) {
    self.postMessage({ error: error instanceof Error ? error.message : '演示文稿读取失败' })
  }
}

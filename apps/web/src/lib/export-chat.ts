import type { Message } from './api'

export function downloadTranscript(title: string, messages: Message[]) {
  const sections = messages.map((message) => {
    const lines = [`## ${message.role === 'user' ? '你' : '助手'}`, '', message.text]
    if (message.media.length) lines.push('', `（此消息附有 ${message.media.length} 张图片）`)
    if (message.status === 'stopped') lines.push('', '（回答已停止）')
    if (message.status === 'error') lines.push('', '（回答中断）')
    if (message.sources?.length) {
      lines.push(
        '',
        '### 检索来源',
        '',
        ...message.sources.map((source, i) => `${i + 1}. ${source.title} — ${source.url}`),
      )
    }
    return lines.join('\n')
  })
  const url = URL.createObjectURL(
    new Blob([[`# ${title}`, ...sections].join('\n\n')], { type: 'text/markdown;charset=utf-8' }),
  )
  const link = document.createElement('a')
  link.href = url
  link.download = `${title.replace(/[<>:"/\\|?*]/g, '_').slice(0, 80) || '对话'}.md`
  link.click()
  setTimeout(() => URL.revokeObjectURL(url), 1000)
}

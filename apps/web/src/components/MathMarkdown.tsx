import { remarkTexDelimiters } from '../lib/remark-tex-delimiters'
import ReactMarkdown, { type Components } from 'react-markdown'
import remarkGfm from 'remark-gfm'
import remarkMath from 'remark-math'
import rehypeKatex from 'rehype-katex'
import rehypeHighlight from 'rehype-highlight'
import 'katex/dist/katex.min.css'

export default function MathMarkdown({
  text,
  components,
}: {
  text: string
  components: Components
}) {
  return (
    <ReactMarkdown
      remarkPlugins={[remarkGfm, remarkMath, remarkTexDelimiters]}
      rehypePlugins={[rehypeKatex, [rehypeHighlight, { detect: false }]]}
      components={components}
    >
      {text}
    </ReactMarkdown>
  )
}

import type {} from 'remark-parse'
import type { Plugin } from 'unified'
import type { Construct, State } from 'micromark-util-types'
import type { Extension } from 'mdast-util-from-markdown'

declare module 'micromark-util-types' {
  interface TokenTypeMap {
    texDelimited: 'texDelimited'
    texMarker: 'texMarker'
  }
}

// Participate in inline tokenization so code spans, fences and escaped backslashes
// keep their normal Markdown meanings. A missing closer falls back to Markdown.
const delimited: Construct = {
  tokenize(effects, ok, nok) {
    let closer = 0
    return (code) => {
      effects.enter('texDelimited')
      effects.enter('texMarker')
      effects.consume(code)
      return open
    }
    function open(code: Parameters<State>[0]): ReturnType<State> {
      if (code !== 40 && code !== 91) return nok(code)
      closer = code === 40 ? 41 : 93
      effects.consume(code)
      effects.exit('texMarker')
      return body
    }
    function body(code: Parameters<State>[0]): ReturnType<State> {
      if (code === null) return nok(code)
      if (code === -3 || code === -4 || code === -5) {
        effects.enter('lineEnding')
        effects.consume(code)
        effects.exit('lineEnding')
        return body
      }
      effects.consume(code)
      return code === 92 ? escape : body
    }
    function escape(code: Parameters<State>[0]): ReturnType<State> {
      if (code === null || code < 0) return body(code)
      if (code !== closer) {
        effects.consume(code)
        return body
      }
      effects.enter('texMarker')
      effects.consume(code)
      effects.exit('texMarker')
      effects.exit('texDelimited')
      return ok
    }
  },
}

const fromMarkdown: Extension = {
  enter: {
    texDelimited(token) {
      const raw = this.sliceSerialize(token)
      const value = raw.slice(2, -2).trim()
      this.enter({
        type: 'inlineMath', value,
        data: { hName: 'code', hProperties: { className: ['language-math', raw[1] === '[' ? 'math-display' : 'math-inline'] }, hChildren: [{ type: 'text', value }] },
      }, token)
    },
  },
  exit: { texDelimited(token) { this.exit(token) } },
  canContainEols: ['texDelimited'],
}

export const remarkTexDelimiters: Plugin = function () {
  const data = this.data()
  ;(data.micromarkExtensions ??= []).push({ text: { 92: delimited } })
  ;(data.fromMarkdownExtensions ??= []).push(fromMarkdown)
}

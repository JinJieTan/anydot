import { describe, expect, it } from 'vitest'
import { UsageMeter } from './redeem-codes'

const meter = (...chunks: string[]) => {
  const m = new UsageMeter()
  for (const c of chunks) m.push(Buffer.from(c))
  m.end()
  return m
}

describe('UsageMeter', () => {
  it('reads a JSON body split across chunks', () => {
    const m = meter('{"id":"x","usage":{"prompt_', 'tokens":10,"completion_tokens":5}}')
    expect([m.found, m.input, m.output]).toEqual([true, 10, 5])
  })

  it('reads Responses API events', () => {
    const m = meter(
      'event: response.created\ndata: {"type":"response.created","response":{"usage":null}}\n\n',
      'event: response.completed\ndata: {"type":"response.completed","response":{"usage":{"input_tokens":40,"output_tokens":7}}}\n\n',
    )
    expect(m.total).toBe(47)
  })

  it('adds Anthropic cache tokens and keeps running totals', () => {
    const m = meter(
      'event: message_start\ndata: {"type":"message_start","message":{"usage":{"input_tokens":3,"cache_read_input_tokens":100,"output_tokens":1}}}\n\n',
      'event: message_delta\ndata: {"type":"message_delta","usage":{"output_tokens":20}}\n\n',
      'event: message_delta\ndata: {"type":"message_delta","usage":{"output_tokens":42}}',
    )
    expect([m.input, m.output]).toEqual([103, 42])
  })

  it('reports nothing found without usage', () => {
    const m = meter('data: {"choices":[]}\n\ndata: [DONE]\n\n')
    expect(m.found).toBe(false)
    expect(m.bytes).toBeGreaterThan(0)
  })
})

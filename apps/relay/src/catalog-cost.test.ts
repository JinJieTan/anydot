import { describe, expect, it } from 'vitest'
import { cost } from './catalog'
import { openDb } from './db'

const gpt = { inPrice: 1, outPrice: 5, callPrice: 3, secondPrice: 0 }

describe('cost with included tokens', () => {
  it('bills every token when nothing is included', () => {
    // 0.5 + 5 + 3 = 8.5 → 9
    expect(cost(gpt, { inputTokens: 500, outputTokens: 1000, calls: 1 })).toBe(9)
    expect(cost({ ...gpt, includedTokens: 0 }, { inputTokens: 500, outputTokens: 1000, calls: 1 })).toBe(9)
  })

  it('charges only the per-request price within the allowance', () => {
    const m = { ...gpt, includedTokens: 4000 }
    expect(cost(m, { inputTokens: 300, outputTokens: 1200, calls: 1 })).toBe(3)
    expect(cost(m, { inputTokens: 2000, outputTokens: 2000, calls: 1 })).toBe(3)
  })

  it('bills input past the allowance, then all output', () => {
    // 1000 input over → 1 point; 2000 output → 10 points; + 3
    const m = { ...gpt, includedTokens: 4000 }
    expect(cost(m, { inputTokens: 5000, outputTokens: 2000, calls: 1 })).toBe(14)
  })

  it('bills only the output past what input left over', () => {
    // 1000 input leaves 3000; 5000 output → 2000 over → 10 points; + 3
    const m = { ...gpt, includedTokens: 4000 }
    expect(cost(m, { inputTokens: 1000, outputTokens: 5000, calls: 1 })).toBe(13)
  })

  it('leaves image pricing alone', () => {
    expect(cost({ ...gpt, includedTokens: 4000 }, { calls: 2 })).toBe(6)
  })

  it('adds the column to existing databases', () => {
    const db = openDb(':memory:')
    const cols = (db.prepare('PRAGMA table_info(catalog_models)').all() as { name: string }[]).map((c) => c.name)
    expect(cols).toContain('included_tokens')
  })
})

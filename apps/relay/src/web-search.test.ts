import { expect, it } from 'vitest'
import { searchSources } from './web-search'

it('keeps Brave passages with their own URLs and falls back to the description per result', async () => {
  const results = [
    {
      title: 'a',
      url: 'https://example.org/a',
      description: 'index A',
      extra_snippets: ['index A', 'paragraph A', 'paragraph A'],
    },
    { title: 'b', url: 'https://example.org/b', description: 'index B' },
  ]
  const sources = await searchSources(
    'question',
    async (input) => {
      expect(new URL(String(input)).searchParams.get('extra_snippets')).toBe('true')
      return Response.json({ web: { results } })
    },
    'fixture',
  )
  expect(sources).toEqual([
    {
      title: 'a',
      url: results[0]!.url,
      description: 'index A',
      excerpt: 'paragraph A',
      excerptProvider: 'brave',
    },
    results[1],
  ])
})

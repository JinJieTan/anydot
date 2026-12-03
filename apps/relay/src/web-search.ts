export interface WebSource {
  title: string
  url: string
  excerptProvider?: 'brave'
  excerpt?: string
  description: string
}

export async function searchSources(
  query: string,
  fetcher: typeof fetch,
  key = process.env.BRAVE_SEARCH_API_KEY,
  cancel?: AbortSignal,
): Promise<WebSource[]> {
  const timeout = AbortSignal.timeout(12_000)
  const signal = cancel ? AbortSignal.any([timeout, cancel]) : timeout
  if (key) {
    const url = new URL('https://api.search.brave.com/res/v1/web/search')
    url.search = new URLSearchParams({
      q: query,
      count: '6',
      text_decorations: 'false',
      extra_snippets: 'true',
    }).toString()
    const response = await fetcher(url, { signal, headers: { 'X-Subscription-Token': key } })
    if (!response.ok) throw new Error('搜索服务暂时不可用')
    const data = (await response.json()) as {
      web?: { results: (WebSource & { extra_snippets?: string[] })[] }
    }
    return (data.web?.results ?? [])
      .filter((r) => /^https?:\/\//i.test(r.url))
      .slice(0, 6)
      .map(({ title, url, description, extra_snippets }) => {
        const passages = new Set(
          (extra_snippets ?? [])
            .map((text) => text.trim())
            .filter((text) => text && text !== description?.trim()),
        )
        const excerpt = [...passages].join('\n\n…\n\n').slice(0, 1200)
        return excerpt
          ? { title, url, description, excerpt, excerptProvider: 'brave' }
          : { title, url, description }
      })
  }
  const language = /[\u3400-\u9fff]/.test(query) ? 'zh' : 'en'
  const host = `https://${language}.wikipedia.org`
  const url = new URL('/w/api.php', host)
  url.search = new URLSearchParams({
    action: 'query',
    format: 'json',
    list: 'search',
    srsearch: query,
    srlimit: '6',
  }).toString()
  const response = await fetcher(url, {
    signal,
    headers: { 'User-Agent': 'AnyDot/1.0 (https://anydot.app)' },
  })
  if (!response.ok) throw new Error('百科搜索暂时不可用')
  const data = (await response.json()) as {
    query?: { search: { title: string; pageid: number; snippet: string }[] }
  }
  if (!data.query) throw new Error('百科搜索暂时不可用')
  const sources: WebSource[] = data.query.search.map((r) => ({
    title: r.title,
    url: `${host}/?curid=${r.pageid}`,
    description: r.snippet.replace(/<[^>]*>/g, ''),
  }))
  if (!sources.length) return sources
  url.search = new URLSearchParams({
    action: 'query',
    format: 'json',
    prop: 'extracts',
    exintro: '1',
    explaintext: '1',
    exchars: '1200',
    exlimit: '6',
    pageids: data.query.search.map((r) => r.pageid).join('|'),
  }).toString()
  try {
    const articleResponse = await fetcher(url, {
      signal,
      headers: { 'User-Agent': 'AnyDot/1.0 (https://anydot.app)' },
    })
    if (articleResponse.ok) {
      const articles = (await articleResponse.json()) as {
        query?: { pages?: Record<string, { extract?: string }> }
      }
      for (const [i, result] of data.query.search.entries()) {
        const excerpt = articles.query?.pages?.[result.pageid]?.extract?.trim().slice(0, 1200)
        if (excerpt) sources[i]!.excerpt = excerpt
      }
    }
  } catch {
    // Search snippets remain usable when the optional article request times out.
    cancel?.throwIfAborted()
  }
  return sources
}

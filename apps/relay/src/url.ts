/** Normalizes an upstream base URL to end in /v1. */
export function normalizeLlmBaseUrl(input: string): string {
  const url = new URL(input.trim())
  if (!/^https?:$/.test(url.protocol)) throw new Error('必须是 http(s) 地址')
  const path = url.pathname.replace(/\/+$/, '')
  url.pathname = path.endsWith('/v1') ? path : `${path}/v1`
  url.search = ''
  url.hash = ''
  return url.toString().replace(/\/+$/, '')
}

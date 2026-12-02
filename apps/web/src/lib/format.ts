/** 12345 → "1.2 万"; keeps small numbers exact. */
export const short = (n: number) =>
  n >= 100_000_000
    ? `${+(n / 100_000_000).toFixed(2)} 亿`
    : n >= 10_000
      ? `${+(n / 10_000).toFixed(1)} 万`
      : String(Math.round(n * 100) / 100)

export const day = (t: number) => new Date(t).toLocaleDateString('zh-CN')

export const money = (amount: number, currency: string) => {
  try {
    return amount.toLocaleString('zh-CN', { style: 'currency', currency: currency.toUpperCase() })
  } catch {
    return `${amount} ${currency}`
  }
}

/** What a model costs, in the words a user needs. */
export function priceText(m: {
  kind: string
  inPrice: number
  outPrice: number
  callPrice: number
  secondPrice: number
}): string {
  if (m.kind === 'image') return m.callPrice ? `${m.callPrice} 点 / 张` : '免费'
  if (m.kind === 'video') return m.secondPrice ? `${m.secondPrice} 点 / 秒` : '免费'
  const parts: string[] = []
  if (m.inPrice || m.outPrice) parts.push(`${m.inPrice} / ${m.outPrice} 点 / 千 token`)
  if (m.callPrice) parts.push(`${m.callPrice} 点 / 次`)
  return parts.join(' + ') || '免费'
}

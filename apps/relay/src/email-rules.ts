/** Providers where dots in the local part don't matter. */
const DOTLESS = new Set(['gmail.com'])
/** Domains that are the same mailbox under another name. */
const SAME_AS: Record<string, string> = { 'googlemail.com': 'gmail.com' }

export interface EmailRules {
  /** Lowercased domains allowed to sign up or log in; empty = any. */
  allowedDomains: string[]
  /** Refuse addresses with a +tag, or Gmail addresses with dots. */
  blockAliases: boolean
}

export interface ParsedEmail {
  /** As typed, trimmed and lowercased. */
  email: string
  /** The mailbox it lands in: +tags dropped, Gmail dots removed, googlemail → gmail. */
  key: string
  domain: string
  /** Whether `email` differs from its canonical form. */
  alias: boolean
}

const EMAIL =
  /^[a-z0-9.!#$%&'*+/=?^_`{|}~-]+@[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$/

/** Parses an address; null when it isn't one. */
export function parseEmail(input: string): ParsedEmail | null {
  const email = input.trim().toLowerCase()
  if (email.length > 254 || !EMAIL.test(email)) return null
  const at = email.lastIndexOf('@')
  let local = email.slice(0, at)
  const rawDomain = email.slice(at + 1)
  if (
    !local ||
    local.length > 64 ||
    local.startsWith('.') ||
    local.endsWith('.') ||
    local.includes('..')
  )
    return null
  const domain = SAME_AS[rawDomain] ?? rawDomain
  local = local.replace(/\+.*$/, '')
  if (DOTLESS.has(domain)) local = local.replaceAll('.', '')
  if (!local) return null
  const key = `${local}@${domain}`
  return { email, key, domain, alias: key !== email }
}

/** Why this address may not be used, or null. Messages are user-facing. */
export function checkEmail(p: ParsedEmail, rules: EmailRules): string | null {
  if (rules.allowedDomains.length && !rules.allowedDomains.includes(p.domain))
    return `只支持以下邮箱：${rules.allowedDomains.join('、')}`
  if (rules.blockAliases && p.alias)
    return '不支持邮箱别名（+ 后缀或 Gmail 加点），请使用原始邮箱地址'
  return null
}

/** Lowercased, de-duplicated domain list from free text. */
export function parseDomains(v: unknown): string[] {
  const list = (Array.isArray(v) ? v.map(String) : String(v ?? '').split(/[\s,，;；]+/))
    .map((d) => d.trim().toLowerCase().replace(/^@/, ''))
    .filter(Boolean)
  for (const d of list)
    if (!/^[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(d)) throw new Error(`邮箱域名格式不对：${d}`)
  return [...new Set(list)].slice(0, 100)
}

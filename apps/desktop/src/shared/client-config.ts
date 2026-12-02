import { OFFICIAL_RELAY_URL, type ClientConfig } from './ipc'

export const DEFAULT_CLIENT_CONFIG: ClientConfig = {
  recommendedBaseUrl: 'https://aitechflux.com/v1',
  announcement: '',
  feedbackEnabled: true,
}

/** Reads the admin page's client settings from the official relay; never throws. */
export async function fetchClientConfig(fetchImpl: typeof fetch = fetch): Promise<ClientConfig> {
  try {
    const res = await fetchImpl(`${OFFICIAL_RELAY_URL}/client-config`, {
      signal: AbortSignal.timeout(5000),
    })
    if (!res.ok) return DEFAULT_CLIENT_CONFIG
    const c = (await res.json()) as Partial<ClientConfig>
    return {
      recommendedBaseUrl:
        typeof c.recommendedBaseUrl === 'string'
          ? c.recommendedBaseUrl
          : DEFAULT_CLIENT_CONFIG.recommendedBaseUrl,
      announcement: typeof c.announcement === 'string' ? c.announcement.slice(0, 500) : '',
      feedbackEnabled: c.feedbackEnabled !== false,
    }
  } catch {
    return DEFAULT_CLIENT_CONFIG
  }
}

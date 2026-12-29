import { PRICE_TIMEOUT_MS } from './config.ts'

const COINBASE_SPOT = 'https://api.coinbase.com/v2/prices/BTC-USD/spot'
const CACHE_MS = 5 * 60 * 1000

let cached: { usdPerBtc: number; fetchedAt: number } | null = null

export function resetPriceCacheForTests(): void {
  cached = null
}

export async function fetchUsdPerBtc(fetchImpl: typeof fetch = fetch): Promise<number | null> {
  if (cached && Date.now() - cached.fetchedAt < CACHE_MS) return cached.usdPerBtc
  try {
    const response = await fetchImpl(COINBASE_SPOT, {
      headers: { Accept: 'application/json' },
      signal: AbortSignal.timeout(PRICE_TIMEOUT_MS),
    })
    if (!response.ok) return cached?.usdPerBtc ?? null
    const payload = (await response.json()) as { data?: { amount?: string } }
    const amount = Number(payload?.data?.amount)
    if (!Number.isFinite(amount) || amount <= 0) return cached?.usdPerBtc ?? null
    cached = { usdPerBtc: amount, fetchedAt: Date.now() }
    return amount
  } catch {
    return cached?.usdPerBtc ?? null
  }
}

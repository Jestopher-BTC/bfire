import { formatSats } from './format'
import { loadJson, saveJson, STORAGE_KEYS } from './storage'

export const BTC_PRICE_REFRESH_MS = 5 * 60 * 1000
export const BTC_PRICE_CACHE_KEY = STORAGE_KEYS.btcUsd

export interface BtcUsdQuote {
  usdPerBtc: number
  fetchedAt: number
  source: string
}

const COINBASE_SPOT = 'https://api.coinbase.com/v2/prices/BTC-USD/spot'
const MEMPOOL_PRICES = 'https://mempool.space/api/v1/prices'
const COINGECKO_SPOT = 'https://api.coingecko.com/api/v3/simple/price?ids=bitcoin&vs_currencies=usd'

let memoryQuote: BtcUsdQuote | null = null
const listeners = new Set<(quote: BtcUsdQuote | null) => void>()

function isPositiveNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0
}

function readStoredQuote(): BtcUsdQuote | null {
  const stored = loadJson<BtcUsdQuote | null>(BTC_PRICE_CACHE_KEY, null)
  if (!stored || !isPositiveNumber(stored.usdPerBtc) || !Number.isFinite(stored.fetchedAt)) return null
  return stored
}

export function getCachedBtcUsdQuote(): BtcUsdQuote | null {
  if (memoryQuote) return memoryQuote
  memoryQuote = readStoredQuote()
  return memoryQuote
}

export function getCachedUsdPerBtc(): number | null {
  return getCachedBtcUsdQuote()?.usdPerBtc ?? null
}

function publishQuote(quote: BtcUsdQuote | null): void {
  memoryQuote = quote
  if (quote) saveJson(BTC_PRICE_CACHE_KEY, quote)
  for (const listener of listeners) listener(quote)
}

export function subscribeBtcUsd(listener: (quote: BtcUsdQuote | null) => void): () => void {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

async function readJson(url: string): Promise<unknown> {
  const response = await fetch(url, { headers: { Accept: 'application/json' } })
  if (!response.ok) throw new Error(`Price request failed (${response.status})`)
  return response.json()
}

async function fetchCoinbaseSpot(): Promise<number> {
  const payload = (await readJson(COINBASE_SPOT)) as { data?: { amount?: string } }
  const amount = Number(payload?.data?.amount)
  if (!isPositiveNumber(amount)) throw new Error('Coinbase spot price was empty')
  return amount
}

async function fetchMempoolSpot(): Promise<number> {
  const payload = (await readJson(MEMPOOL_PRICES)) as { USD?: number }
  const amount = Number(payload?.USD)
  if (!isPositiveNumber(amount)) throw new Error('mempool.space spot price was empty')
  return amount
}

async function fetchCoingeckoSpot(): Promise<number> {
  const payload = (await readJson(COINGECKO_SPOT)) as { bitcoin?: { usd?: number } }
  const amount = Number(payload?.bitcoin?.usd)
  if (!isPositiveNumber(amount)) throw new Error('CoinGecko spot price was empty')
  return amount
}

export async function fetchBtcUsdSpot(): Promise<BtcUsdQuote> {
  const sources: Array<{ source: string; load: () => Promise<number> }> = [
    { source: 'coinbase', load: fetchCoinbaseSpot },
    { source: 'mempool', load: fetchMempoolSpot },
    { source: 'coingecko', load: fetchCoingeckoSpot },
  ]
  let lastError: unknown
  for (const entry of sources) {
    try {
      const usdPerBtc = await entry.load()
      const quote = { usdPerBtc, fetchedAt: Date.now(), source: entry.source }
      publishQuote(quote)
      return quote
    } catch (error) {
      lastError = error
    }
  }
  const cached = getCachedBtcUsdQuote()
  if (cached) return cached
  throw lastError instanceof Error ? lastError : new Error('Could not load a BTC/USD rate.')
}

export function usdFromSats(sats: number, usdPerBtc: number): number {
  return (sats / 100_000_000) * usdPerBtc
}

export function satsFromUsd(usd: number, usdPerBtc: number): number {
  if (!isPositiveNumber(usdPerBtc) || !Number.isFinite(usd) || usd < 0) return 0
  return Math.max(0, Math.round((usd / usdPerBtc) * 100_000_000))
}

export function formatUsdAmount(usd: number, compact = false): string {
  if (!Number.isFinite(usd)) return ''
  if (compact) {
    if (usd >= 100) return `~$${Math.round(usd).toLocaleString('en-US')}`
    if (usd >= 10) return `~$${usd.toFixed(0)}`
    return `~$${usd.toFixed(2)}`
  }
  return `~$${usd.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
}

export function formatUsdFromSats(
  sats: number,
  usdPerBtc: number | null = getCachedUsdPerBtc(),
  compact = false,
): string | null {
  if (!isPositiveNumber(usdPerBtc) || !Number.isFinite(sats)) return null
  return formatUsdAmount(usdFromSats(sats, usdPerBtc), compact)
}

export function formatSatsWithUsd(
  sats: number,
  usdPerBtc: number | null = getCachedUsdPerBtc(),
  compact = false,
): string {
  const usd = formatUsdFromSats(sats, usdPerBtc, compact)
  const satsLabel = formatSats(sats)
  return usd ? `${usd} · ${satsLabel}` : satsLabel
}

export function resetBtcPriceCacheForTests(): void {
  memoryQuote = null
}

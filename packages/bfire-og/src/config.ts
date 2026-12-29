export const BFIRE_PUBLIC_ORIGIN = 'https://bfire.org'
export const LISTING_KIND = 30402
export const DEFAULT_RELAYS = [
  'wss://relay.primal.net',
  'wss://nos.lol',
  'wss://relay.ditto.pub',
  'wss://nostr.bitcoiner.social',
  'wss://offchain.pub',
] as const

export const FALLBACK_OG_IMAGE = `${BFIRE_PUBLIC_ORIGIN}/og.jpg`
export const FALLBACK_TITLE = '₿Fire'
export const FALLBACK_DESCRIPTION =
  'Buy and sell physical stuff with Bitcoin. Both sides lock a refundable deposit, paid with a Lightning Address.'

export const RELAY_TIMEOUT_MS = 2_000
export const IMAGE_TIMEOUT_MS = 3_000
export const IMAGE_MAX_BYTES = 5 * 1024 * 1024
export const PRICE_TIMEOUT_MS = 2_500
export const CACHE_TTL_MS = 10 * 60 * 1000
export const DISK_CACHE_MAX_BYTES = 40 * 1024 * 1024
export const MEMORY_CACHE_MAX_BYTES = 10 * 1024 * 1024
export const CACHE_CONTROL = 'public, max-age=300, s-maxage=600'
export const CARD_WIDTH = 1200
export const CARD_HEIGHT = 630

export const LISTING_PUBKEY_HEX_RE = /^[0-9a-f]{64}$/

export interface OgConfig {
  host: string
  port: number
  cacheDir: string
  relays: string[]
  relayTimeoutMs: number
  imageTimeoutMs: number
  imageMaxBytes: number
}

function envInt(name: string, fallback: number): number {
  const raw = process.env[name]
  if (!raw) return fallback
  const value = Number(raw)
  return Number.isFinite(value) && value > 0 ? value : fallback
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): OgConfig {
  const relays = (env.BFIRE_OG_RELAYS ?? '')
    .split(',')
    .map((item) => item.trim())
    .filter(Boolean)
  return {
    host: env.HOST?.trim() || '127.0.0.1',
    port: envInt('PORT', 8796),
    cacheDir: env.CACHE_DIR?.trim() || '/opt/bfire-og/cache',
    relays: relays.length ? relays : [...DEFAULT_RELAYS],
    relayTimeoutMs: Math.min(envInt('RELAY_TIMEOUT_MS', RELAY_TIMEOUT_MS), RELAY_TIMEOUT_MS),
    imageTimeoutMs: envInt('IMAGE_TIMEOUT_MS', IMAGE_TIMEOUT_MS),
    imageMaxBytes: envInt('IMAGE_MAX_BYTES', IMAGE_MAX_BYTES),
  }
}

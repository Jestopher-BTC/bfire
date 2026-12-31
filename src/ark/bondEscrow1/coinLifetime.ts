import { DEFAULT_TIMEOUT_SEC } from '../../protocol/constants'
import { EXPIRY_MARGIN_SEC } from './terms'

/** Plain refusal when the wallet has no coin whose expiry can be read. */
export const COIN_LIFETIME_UNAVAILABLE =
  'This wallet has no coin with an expiry. This v0.3 listing was not published.'

export const OFFER_COINS_EXPIRE_TOO_SOON =
  'These coins expire too soon for this deadline. Refresh the coins, or use a shorter deadline.'

export const OFFER_COIN_EXPIRY_UNKNOWN = 'The operator does not show when these coins expire.'

export interface TimedCoin {
  createdAt?: Date | number | null
  expiresAt?: Date | number | null
}

function unixSeconds(value: Date | number | null | undefined): number | null {
  if (value instanceof Date) {
    const seconds = Math.floor(value.getTime() / 1000)
    return Number.isSafeInteger(seconds) && seconds > 0 ? seconds : null
  }
  if (typeof value === 'number' && Number.isSafeInteger(value) && value > 0) return value
  return null
}

/** Lifetime of one coin: batch expiry minus the time the coin was made. */
export function coinLifetimeSec(coin: TimedCoin): number | null {
  const created = unixSeconds(coin.createdAt)
  const expires = unixSeconds(coin.expiresAt)
  if (created == null || expires == null || expires <= created) return null
  return expires - created
}

/** The seller's freshest coin that has both a creation time and an expiry. */
export function freshestCoinLifetimeSec(coins: TimedCoin[]): number | null {
  let best: { created: number; lifetime: number } | null = null
  for (const coin of coins) {
    const created = unixSeconds(coin.createdAt)
    const lifetime = coinLifetimeSec(coin)
    if (created == null || lifetime == null) continue
    if (!best || created > best.created) best = { created, lifetime }
  }
  return best?.lifetime ?? null
}

/**
 * v0.3 window: at most the coin lifetime minus the 48-hour margin, and at most the current 14 days.
 * Returns null when the lifetime cannot support a trade.
 */
export function v03WindowSec(coinLifetimeSec: number | null | undefined): number | null {
  if (coinLifetimeSec == null || !Number.isSafeInteger(coinLifetimeSec)) return null
  const window = Math.min(DEFAULT_TIMEOUT_SEC, coinLifetimeSec - EXPIRY_MARGIN_SEC)
  return window > 0 ? window : null
}

export function requireV03WindowSec(coinLifetimeSec: number | null | undefined): number {
  const window = v03WindowSec(coinLifetimeSec)
  if (window == null) throw new Error(COIN_LIFETIME_UNAVAILABLE)
  return window
}

/** Read the freshest coin from the wallet indexer the app already uses. */
export async function readWalletCoinLifetimeSec(
  wallet: { getVtxos(): Promise<TimedCoin[]> } | null | undefined,
): Promise<number | null> {
  if (!wallet) return null
  try {
    return freshestCoinLifetimeSec(await wallet.getVtxos())
  } catch {
    return null
  }
}

/**
 * The deadline must leave the 48-hour margin before the coins that will be locked expire.
 * `coinExpiresAt` is the earliest expiry of those coins, in Unix seconds.
 */
export function offerDeadlineError(deadline: number, coinExpiresAt: number | null | undefined): string | null {
  if (coinExpiresAt == null || !Number.isSafeInteger(coinExpiresAt) || coinExpiresAt <= 0) {
    return OFFER_COIN_EXPIRY_UNKNOWN
  }
  if (!Number.isSafeInteger(deadline) || deadline <= 0) return 'The deadline is not valid'
  return coinExpiresAt >= deadline + EXPIRY_MARGIN_SEC ? null : OFFER_COINS_EXPIRE_TOO_SOON
}

export function earliestExpiry(coins: { expiresAt: number }[]): number | null {
  const times = coins.map((coin) => coin.expiresAt).filter((value) => Number.isSafeInteger(value) && value > 0)
  return times.length === coins.length && times.length > 0 ? Math.min(...times) : null
}

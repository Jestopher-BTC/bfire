import { DEFAULT_TIMEOUT_SEC } from '../../protocol/constants'
import { expiryDeadlineMessage } from './deadlineCap'
import { EXPIRY_MARGIN_SEC } from './terms'

/** Plain refusal when the wallet has no coin whose expiry can be read. */
export const COIN_LIFETIME_UNAVAILABLE =
  'This wallet has no coin with an expiry. This v0.3 listing was not published.'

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
  if (typeof value === 'number' && Number.isSafeInteger(value) && value > 0) {
    // Values this large are milliseconds. Unix seconds for a current batch stay well below 1e12.
    return value > 1_000_000_000_000 ? Math.floor(value / 1000) : value
  }
  return null
}

/** Lifetime of one coin: batch expiry minus the time the coin was made. */
export function coinLifetimeSec(coin: TimedCoin): number | null {
  const created = unixSeconds(coin.createdAt)
  const expires = unixSeconds(coin.expiresAt)
  if (created == null || expires == null || expires <= created) return null
  return expires - created
}

/**
 * The longest lifetime of the coins in this wallet. No coin can live longer than a new batch, and a coin that was
 * received inside Arkade keeps the expiry of its old batch. So the longest one is the best value for a renewed coin.
 */
export function longestCoinLifetimeSec(coins: TimedCoin[]): number | null {
  const lifetimes = coins.map(coinLifetimeSec).filter((value): value is number => value != null)
  return lifetimes.length > 0 ? Math.max(...lifetimes) : null
}

/** An offer comes after the listing, and the coins are older than the offer. Without this time, no coin could live long enough. */
export const OFFER_SLACK_SEC = 24 * 60 * 60

/**
 * v0.3 window: at most the coin lifetime minus the 48-hour margin and one day for the age of the coins, and at most the current 14 days.
 * Returns null when the lifetime cannot support a trade.
 */
export function v03WindowSec(coinLifetimeSec: number | null | undefined): number | null {
  if (coinLifetimeSec == null || !Number.isSafeInteger(coinLifetimeSec)) return null
  const window = Math.min(DEFAULT_TIMEOUT_SEC, coinLifetimeSec - EXPIRY_MARGIN_SEC - OFFER_SLACK_SEC)
  return window > 0 ? window : null
}

export function requireV03WindowSec(coinLifetimeSec: number | null | undefined): number {
  const window = v03WindowSec(coinLifetimeSec)
  if (window == null) throw new Error(COIN_LIFETIME_UNAVAILABLE)
  return window
}

/** Read the coin lifetime from the wallet indexer the app already uses. */
export async function readWalletCoinLifetimeSec(
  wallet: { getVtxos(): Promise<TimedCoin[]> } | null | undefined,
): Promise<number | null> {
  if (!wallet) return null
  try {
    return longestCoinLifetimeSec(await wallet.getVtxos())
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
  return coinExpiresAt >= deadline + EXPIRY_MARGIN_SEC ? null : expiryDeadlineMessage(coinExpiresAt)
}

export function earliestExpiry(coins: { expiresAt: number }[]): number | null {
  const times = coins.map((coin) => coin.expiresAt).filter((value) => Number.isSafeInteger(value) && value > 0)
  return times.length === coins.length && times.length > 0 ? Math.min(...times) : null
}

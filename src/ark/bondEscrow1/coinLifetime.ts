import { RestOperatorProvider, type OperatorInfo } from '@arkade-os/sdk'
import { DEFAULT_TIMEOUT_SEC, operatorUrlFor, type ArkadeNetworkName } from '../../protocol/constants'
import { EXPIRY_MARGIN_SEC } from './terms'

/** Plain refusal when the operator does not say how long a new coin lives. */
export const COIN_LIFETIME_UNAVAILABLE =
  'The Arkade server did not say how long coins live. This v0.3 listing was not published.'

export const OFFER_COINS_EXPIRE_TOO_SOON =
  'These coins expire too soon for this deadline. Refresh the coins, or use a shorter deadline.'

export const OFFER_COIN_EXPIRY_UNKNOWN = 'The operator does not show when these coins expire.'

/**
 * Coin lifetime in seconds from the operator info the SDK already fetches.
 * `vtxoTreeExpiry` is the sweep delay of the shared batch output. A missing value is not guessed.
 */
export function coinLifetimeSecFromInfo(info: Pick<OperatorInfo, 'vtxoTreeExpiry'> | null | undefined): number | null {
  const raw = info?.vtxoTreeExpiry
  if (raw === undefined || raw === null) return null
  const seconds = typeof raw === 'bigint' ? Number(raw) : Number(raw)
  if (!Number.isSafeInteger(seconds) || seconds <= EXPIRY_MARGIN_SEC) return null
  return seconds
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

/** Read the lifetime from the same operator info call the wallet already uses. */
export async function readServerCoinLifetimeSec(
  network: ArkadeNetworkName,
  getInfo: () => Promise<Pick<OperatorInfo, 'vtxoTreeExpiry'>> = () =>
    new RestOperatorProvider(operatorUrlFor(network)).getInfo(),
): Promise<number | null> {
  try {
    return coinLifetimeSecFromInfo(await getInfo())
  } catch {
    return null
  }
}

/**
 * When the buyer makes an offer, the deadline must leave the 48-hour margin before the coins expire.
 * `coinExpiresAt` is the earliest expiry of the coins that would fund the trade, in Unix seconds.
 */
export function offerDeadlineError(deadline: number, coinExpiresAt: number | null | undefined): string | null {
  if (coinExpiresAt == null || !Number.isSafeInteger(coinExpiresAt) || coinExpiresAt <= 0) {
    return OFFER_COIN_EXPIRY_UNKNOWN
  }
  if (!Number.isSafeInteger(deadline) || deadline <= 0) return 'The deadline is not valid'
  return coinExpiresAt >= deadline + EXPIRY_MARGIN_SEC ? null : OFFER_COINS_EXPIRE_TOO_SOON
}

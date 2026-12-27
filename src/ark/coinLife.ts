import { getNormalizedVtxos, isVtxoSpent, type RestIndexerProvider } from '@arkade-os/sdk'
import { BATCH_SAFETY_SEC } from '../protocol/constants'

type ExpiringCoin = { expiresAt?: Date }
type Outpoint = { txid: string; vout: number }

const outpointKey = (coin: Outpoint) => `${coin.txid}:${coin.vout}`

/** An escrow inherits the earliest expiry of the coins that fund it, so they must outlive the deadline. */
export function coinsNeededUntil(timeoutAt: number): number {
  return timeoutAt + BATCH_SAFETY_SEC
}

/** False when the expiry is missing or counted in blocks, because this device cannot confirm it. */
export function coinOutlivesDeadline(coin: ExpiringCoin, timeoutAt: number): boolean {
  const expiresAt = coin.expiresAt?.getTime()
  return typeof expiresAt === 'number' && Number.isFinite(expiresAt) && expiresAt >= coinsNeededUntil(timeoutAt) * 1000
}

/**
 * Ask the operator about every funding coin, from both sides, before this device signs.
 * After a coin expires the operator can sweep it, and the escrow rules no longer protect the sats.
 */
export async function assertFundingCoinsOutliveDeadline(input: {
  buyerCoins: Outpoint[]
  sellerCoins: Outpoint[]
  timeoutAt: number
  indexer: Pick<RestIndexerProvider, 'getVtxos'>
}): Promise<void> {
  const outpoints = [...input.buyerCoins, ...input.sellerCoins].map(({ txid, vout }) => ({ txid, vout }))
  const page = await getNormalizedVtxos(input.indexer, { outpoints })
  const found = new Map(page.vtxos.map((coin) => [outpointKey(coin), coin]))
  for (const [owner, coins] of [
    ['buyer', input.buyerCoins],
    ['seller', input.sellerCoins],
  ] as const) {
    for (const outpoint of coins) {
      const coin = found.get(outpointKey(outpoint))
      if (!coin || coin.isSwept || isVtxoSpent(coin)) throw new Error('The Arkade operator does not show every funding coin as spendable. No sats moved. Try again soon.')
      if (!coinOutlivesDeadline(coin, input.timeoutAt)) {
        throw new Error(
          `The ${owner}'s coins expire before this trade is safe to lock. No sats moved. The ${owner} can refresh them in Wallet, then start a new trade.`,
        )
      }
    }
  }
}

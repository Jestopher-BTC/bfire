import { describe, expect, it } from 'vitest'
import { FLAKE_SEC } from '../src/protocol/constants'
import { boardingExpired, liveNow, wallNow } from '../src/lib/timers'
import { createActors, createTrade, payBoard, startBoarding } from '../src/sandbox/engine'
import { sampleListings } from '../src/sandbox/samples'
import { envelopeHasForbiddenClockFields } from '../src/protocol/tradeEnvelope'
import { applyLocalAction, createOfferTrade, hashStoredTrade, offerBodyFor } from '../src/protocol/tradeRuntime'
import { verifyTradeEvent } from '../src/protocol/tradeReducer'

const listing = sampleListings()[0]

async function boardingTrade() {
  const actors = createActors(listing)
  const created = createTrade(listing, actors, 'buyer@wallet.com', 'seller@wallet.com', false)
  const boarded = await startBoarding(created)
  return { actors, trade: boarded }
}

describe('boarding flake deadline', () => {
  it('grants a full 10-minute flakeDeadline from first payment so a freshly paid trade is not swept', async () => {
    const { trade } = await boardingTrade()
    const now = wallNow()
    const stale = {
      ...trade,
      clock: now - FLAKE_SEC - 30,
      clockAt: now - FLAKE_SEC - 30,
      flakeDeadline: now - 15,
    }
    expect(boardingExpired(stale, now)).toBe(true)

    const paid = await payBoard(stale, 'buyer')
    const paidAt = wallNow()
    expect(paid.buyerBoarded).toBe(true)
    expect(paid.sellerBoarded).toBe(false)
    expect(paid.clock).toBeGreaterThanOrEqual(now)
    expect(paid.clock).toBeLessThanOrEqual(paidAt)
    expect(paid.clockAt).toBe(paid.clock)
    expect(paid.flakeDeadline).toBeGreaterThanOrEqual(paid.clock + FLAKE_SEC)
    expect(boardingExpired(paid, paidAt)).toBe(false)
    expect((paid.flakeDeadline ?? 0) - liveNow(paid, paidAt)).toBeGreaterThanOrEqual(FLAKE_SEC - 1)
  })

  it('rejects synced envelopes that try to carry peer clocks or flake deadlines', async () => {
    const actors = createActors(listing)
    actors.buyerTradePubkey = actors.buyerPubkey
    actors.sellerTradePubkey = actors.sellerPubkey
    let stored = createOfferTrade({
      listing,
      tradeId: 'trade_clock',
      session: null,
      demo: true,
      userRole: 'buyer',
      actors,
      buyerLud16: 'buyer@wallet.com',
      sellerLud16: 'seller@wallet.com',
    })
    stored = applyLocalAction(stored, null, 'buyer', 'trade.offer', offerBodyFor(stored, null)).stored
    const before = hashStoredTrade(stored)
    const poisoned = {
      ...stored.events![0].envelope,
      body: { ...stored.events![0].envelope.body, clock: wallNow() + 10_000, flakeDeadline: wallNow() + FLAKE_SEC },
    }
    expect(envelopeHasForbiddenClockFields(poisoned)).toBe(true)
    expect(
      verifyTradeEvent({
        rumorId: 'poison',
        authorTradePubkey: actors.buyerTradePubkey!,
        createdAt: wallNow(),
        payload: poisoned,
      }),
    ).toBeNull()
    expect(hashStoredTrade(stored)).toBe(before)
  })
})

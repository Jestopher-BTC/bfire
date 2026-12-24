import { describe, expect, it } from 'vitest'
import { FLAKE_SEC } from '../src/protocol/constants'
import { boardingExpired, liveNow, wallNow } from '../src/lib/timers'
import { createActors, createTrade, payBoard, startBoarding } from '../src/sandbox/engine'
import { sampleListings } from '../src/sandbox/samples'
import { buildTradeSyncPayload, mergeTradeSync } from '../src/protocol/tradeSync'
import type { StoredTrade } from '../src/types'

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

  it('keeps mergeTradeSync from jumping liveNow ahead of wall time', async () => {
    const { actors, trade } = await boardingTrade()
    const now = wallNow()
    const stored: StoredTrade = {
      id: trade.tradeId,
      demo: false,
      userRole: 'seller',
      trade: { ...trade, clock: now, clockAt: now },
      actors,
      updatedAt: now,
    }
    const payload = buildTradeSyncPayload(stored, 'trade_update', now + 1)
    payload.trade = {
      ...payload.trade,
      clock: now + 10_000,
      clockAt: now,
      flakeDeadline: now + FLAKE_SEC,
    }

    const merged = mergeTradeSync({
      existing: stored,
      payload,
      rumorPubkey: actors.buyerPubkey,
      sessionPubkey: actors.sellerPubkey,
    })

    expect(merged.accepted).toBe(true)
    expect(liveNow(merged.stored!.trade, now)).toBeLessThanOrEqual(now + 5)
    expect(merged.stored!.trade.flakeDeadline).toBeGreaterThanOrEqual(now + FLAKE_SEC)
  })
})

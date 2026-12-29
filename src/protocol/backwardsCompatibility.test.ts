import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { generateSecretKey, getPublicKey } from 'nostr-tools/pure'
import { bytesToHex } from '../lib/bytes'
import { sampleListings } from '../sandbox/samples'
import { computePayoff } from './payoff'
import { validateTradeEnvelope } from './tradeEnvelope'
import { reduceTradeEvents, verifyTradeEvent, type VerifiedTradeEvent } from './tradeReducer'
import {
  applyLocalAction,
  createOfferTrade,
  hashStoredTrade,
  healStoredTrade,
  offerBodyFor,
  pendingResend,
  reducedFromStored,
  stampPeerAck,
} from './tradeRuntime'
import type { StoredTrade } from '../types'

interface FrozenEvent {
  rumorId: string
  authorTradePubkey: string
  createdAt: number
  envelope: unknown
}

interface FrozenFixture {
  capturedFrom: string
  productionSplitBounds: {
    priceSats: number
    bondRatio: number
    buyerBond: number
    sellerBond: number
    buyerLock: number
    totalLocked: number
    happyBuyer: number
    happySeller: number
    liveMinBuyerSats: number
    liveMaxBuyerSats: number
    positiveSellerAdjustment: { buyerSats: number; sellerSats: number }
  }
  happyPath: { events: FrozenEvent[]; stored: StoredTrade }
  splitRefundPath: { events: FrozenEvent[]; stored: StoredTrade }
  snapshots: {
    idle: StoredTrade
    offered: StoredTrade
    locked: StoredTrade
    delivered: StoredTrade
  }
}

const fixture = JSON.parse(
  readFileSync(join(dirname(fileURLToPath(import.meta.url)), 'fixtures/pre-upgrade-v1-trade.json'), 'utf8'),
) as FrozenFixture

function verified(events: FrozenEvent[]): VerifiedTradeEvent[] {
  return events.map((item) => {
    const checked = validateTradeEnvelope(item.envelope)
    expect(checked.ok).toBe(true)
    const event = verifyTradeEvent({
      rumorId: item.rumorId,
      authorTradePubkey: item.authorTradePubkey,
      createdAt: item.createdAt,
      payload: item.envelope,
    })
    expect(event).toBeTruthy()
    return event!
  })
}

function replay(events: FrozenEvent[], stored: StoredTrade) {
  const reduced = reduceTradeEvents(verified(events), stored.trade.listing, stored.id)
  expect(reduced.stage).toBe(stored.trade.stage)
  return reduced
}

/** Live split bounds from the production `main` build before this upgrade. */
function productionMainAcceptsLiveSplit(buyerSats: number, bounds: FrozenFixture['productionSplitBounds']): boolean {
  return Number.isInteger(buyerSats) && buyerSats >= bounds.liveMinBuyerSats && buyerSats <= bounds.liveMaxBuyerSats
}

describe('backwards compatibility with the production v1 trade wire', () => {
  it('replays frozen pre-upgrade envelopes with the same terms, bonds, and payouts', () => {
    const happy = replay(fixture.happyPath.events, fixture.happyPath.stored)
    expect(happy.termsHash).toBe(fixture.happyPath.stored.trade.termsHash)
    const happyPayoff = computePayoff(happy.listing.priceSats, happy.listing.bondRatio)
    expect(happyPayoff.sellerBond).toBe(fixture.happyPath.stored.trade.payoff.sellerBond)
    expect(happyPayoff.buyerLock).toBe(fixture.happyPath.stored.trade.payoff.buyerLock)
    expect(happy.stage).toBe('closed')
    expect(happyPayoff.happy).toEqual(fixture.happyPath.stored.trade.payoff.happy)
    expect(fixture.happyPath.events[0]?.envelope).toMatchObject({ type: 'trade.offer' })
    const offerEnvelope = fixture.happyPath.events[0]?.envelope as { body: Record<string, unknown> } | undefined
    expect(offerEnvelope?.body.shippingZone).toBeUndefined()

    const split = replay(fixture.splitRefundPath.events, fixture.splitRefundPath.stored)
    expect(split.termsHash).toBe(fixture.splitRefundPath.stored.trade.termsHash)
    expect(split.buyerSplitSats).toBe(fixture.splitRefundPath.stored.trade.payoff.partial?.buyer)
    expect(split.sellerSplitSats).toBe(fixture.splitRefundPath.stored.trade.payoff.partial?.seller)
    expect(split.stage).toBe('partial')
  })

  it('hydrates persisted pre-upgrade trade snapshots without resetting state or termsHash', () => {
    for (const stored of Object.values(fixture.snapshots)) {
      expect(stored.trade.shippingZone).toBeUndefined()
      const healed = healStoredTrade(stored)
      expect(healed.trade.stage).toBe(stored.trade.stage)
      expect(healed.trade.termsHash).toBe(stored.trade.termsHash)
      expect(healed.id).toBe(stored.id)
      const reduced = reducedFromStored(stored)
      expect(reduced.stage).toBe(stored.trade.stage)
      expect(reduced.termsHash).toBe(stored.trade.termsHash)
      expect(hashStoredTrade(stored)).toBe(hashStoredTrade(healed))
      expect(reduced.listing.priceSats).toBe(stored.trade.listing.priceSats)
    }
    const locked = reducedFromStored(fixture.snapshots.locked)
    const payoff = computePayoff(locked.listing.priceSats, locked.listing.bondRatio)
    expect(payoff.sellerBond).toBe(fixture.snapshots.locked.trade.payoff.sellerBond)
    expect(payoff.buyerLock).toBe(fixture.snapshots.locked.trade.payoff.buyerLock)
    expect(locked.shippingZone).toBe('')
  })

  it('keeps shippingZone out of termsHash so mixed old and new clients still lock', () => {
    const listing = { ...sampleListings()[0]! }
    const buyer = generateSecretKey()
    const seller = generateSecretKey()
    const stored = createOfferTrade({
      listing: { ...listing, tradePubkey: getPublicKey(seller), pubkey: getPublicKey(seller) },
      tradeId: 'trade_mixed_zone',
      session: null,
      demo: true,
      userRole: 'buyer',
      actors: {
        buyerSecret: bytesToHex(buyer),
        sellerSecret: bytesToHex(seller),
        buyerPubkey: getPublicKey(buyer),
        sellerPubkey: getPublicKey(seller),
        buyerArkSecret: bytesToHex(generateSecretKey()),
        sellerArkSecret: bytesToHex(generateSecretKey()),
        buyerArkPk: getPublicKey(generateSecretKey()),
        sellerArkPk: getPublicKey(generateSecretKey()),
        buyerTradePubkey: getPublicKey(buyer),
        sellerTradePubkey: getPublicKey(seller),
      },
      buyerLud16: 'buyer@wallet.com',
      sellerLud16: 'seller@wallet.com',
    })
    const plain = applyLocalAction(stored, null, 'buyer', 'trade.offer', offerBodyFor(stored, null, { method: 'delivery' })).stored
    const zoned = applyLocalAction(
      stored,
      null,
      'buyer',
      'trade.offer',
      offerBodyFor(stored, null, { method: 'delivery', shippingZone: '90210, CA, US' }),
    ).stored
    expect(zoned.trade.termsHash).toBe(plain.trade.termsHash)
    const olderSellerBody = { ...(zoned.events![0]!.envelope.body as Record<string, unknown>) }
    delete olderSellerBody.shippingZone
    const olderSeller = applyLocalAction(stored, null, 'buyer', 'trade.offer', olderSellerBody).stored
    expect(olderSeller.trade.termsHash).toBe(zoned.trade.termsHash)
    const accepted = applyLocalAction(olderSeller, null, 'seller', 'trade.accept', {}).stored
    expect(accepted.trade.stage).toBe('accepted')
    expect(accepted.trade.termsHash).toBe(zoned.trade.termsHash)
  })

  it('documents production main split_propose bounds and keeps the wire payload compatible', () => {
    const bounds = fixture.productionSplitBounds
    const extra = bounds.positiveSellerAdjustment
    expect(extra.sellerSats).toBeGreaterThan(bounds.happySeller)
    expect(extra.buyerSats + extra.sellerSats).toBe(bounds.totalLocked)
    expect(Object.keys(extra).sort()).toEqual(['buyerSats', 'sellerSats'])

    // Production main reducer accepted any non-negative split that summed to the locked pot,
    // including sellerSats > price + sellerBond. Live settlement on that same build did not:
    // assertSettleableSplit required buyerSats in [buyerBond + 1, buyerBond + price - 1].
    expect(productionMainAcceptsLiveSplit(extra.buyerSats, bounds)).toBe(false)
    expect(productionMainAcceptsLiveSplit(bounds.happyBuyer + 1, bounds)).toBe(true)

    // The frozen locked snapshot is a delivery trade. A seller top-up now waits until
    // the buyer confirms receipt, so this older propose is ignored and funds stay locked.
    let stored = fixture.snapshots.locked
    expect(stored.trade.offerMethod).toBe('delivery')
    expect(stored.trade.receivedAt).toBeFalsy()
    stored = applyLocalAction(stored, null, 'seller', 'trade.split_propose', extra).stored
    expect(stored.trade.splitRequest).toBeNull()
    expect(stored.trade.stage).toBe('locked')
    const ignored = stored.events!.at(-1)!.envelope
    expect(validateTradeEnvelope(ignored).ok).toBe(true)
    expect(ignored.type).toBe('trade.split_propose')
    expect(ignored.body).toEqual(expect.objectContaining(extra))
    expect(Object.keys(ignored.body).sort()).toEqual(['buyerSats', 'sellerSats'])

    const refund = {
      buyerSats: bounds.happyBuyer + 1_000,
      sellerSats: bounds.happySeller - 1_000,
    }
    stored = applyLocalAction(fixture.snapshots.locked, null, 'buyer', 'trade.split_propose', refund).stored
    expect(stored.trade.splitRequest).toMatchObject(refund)
    const refundWire = stored.events!.at(-1)!.envelope
    expect(validateTradeEnvelope(refundWire).ok).toBe(true)
    expect(Object.keys(refundWire.body).sort()).toEqual(['buyerSats', 'sellerSats'])
  })

  it('accepts an amendRelease shipping request without settling, and older top-ups still wait for receipt', () => {
    const bounds = fixture.productionSplitBounds
    const extra = bounds.positiveSellerAdjustment
    let stored = fixture.snapshots.locked
    expect(stored.trade.receivedAt).toBeFalsy()

    stored = applyLocalAction(stored, null, 'seller', 'trade.split_propose', {
      ...extra,
      amendRelease: true,
      note: 'Postage went up',
    }).stored
    expect(stored.trade.splitRequest).toMatchObject({ ...extra, amendRelease: true, note: 'Postage went up' })
    expect(stored.trade.stage).toBe('locked')
    const wire = stored.events!.at(-1)!.envelope
    expect(validateTradeEnvelope(wire).ok).toBe(true)
    expect(wire.body).toEqual(expect.objectContaining({ ...extra, amendRelease: true }))

    stored = applyLocalAction(stored, null, 'buyer', 'trade.split_accept').stored
    expect(stored.trade.stage).toBe('locked')
    expect(stored.trade.splitRequest).toBeNull()
    expect(stored.trade.agreedReleaseSplit).toMatchObject(extra)
    expect(stored.trade.settleArkTxid).toBeFalsy()

    const older = applyLocalAction(fixture.snapshots.locked, null, 'seller', 'trade.split_propose', extra).stored
    expect(older.trade.splitRequest).toBeNull()
    expect(older.trade.ignoredProposal?.reason).toMatch(/receipt/)
  })

  it('lets a decline carry a reason that older clients can ignore', () => {
    const refund = {
      buyerSats: fixture.productionSplitBounds.happyBuyer + 1_000,
      sellerSats: fixture.productionSplitBounds.happySeller - 1_000,
    }
    let stored = applyLocalAction(fixture.snapshots.locked, null, 'buyer', 'trade.split_propose', refund).stored
    stored = applyLocalAction(stored, null, 'seller', 'trade.split_decline', {
      reason: 'A seller top-up can settle only after the buyer confirms receipt',
      notAccepted: true,
    }).stored
    expect(stored.trade.splitRequest).toBeNull()
    expect(stored.trade.proposalRejection?.reason).toMatch(/receipt/)
    const wire = stored.events!.at(-1)!.envelope
    expect(validateTradeEnvelope(wire).ok).toBe(true)
    expect(wire.type).toBe('trade.split_decline')
  })

  it('still reads pre-upgrade ackSeq and republishes local seqs the peer has not acknowledged', () => {
    const locked = fixture.snapshots.locked
    for (const event of locked.events ?? []) {
      const checked = validateTradeEnvelope(event.envelope)
      expect(checked.ok).toBe(true)
      expect(checked.ok && Number.isInteger(checked.envelope.ackSeq)).toBe(true)
    }
    const buyer = locked.buyerTradePubkey || locked.actors.buyerTradePubkey || ''
    const stamped = stampPeerAck(healStoredTrade(locked), buyer)
    const reduced = reducedFromStored(stamped)
    const seller = stamped.sellerTradePubkey || stamped.actors.sellerTradePubkey || ''
    expect(stamped.peerAckSeq).toBe(reduced.ackSeqByAuthor[seller] ?? 0)
    const pending = pendingResend(stamped, buyer)
    expect(pending.every((event) => event.envelope.seq > (stamped.peerAckSeq ?? 0))).toBe(true)
    expect(pending.every((event) => event.authorTradePubkey === buyer)).toBe(true)

    const older = locked.events![0]!.envelope as Record<string, unknown>
    const withIgnoredField = { ...older, peerReceipt: 'ignored-by-older-shape-check' }
    expect(validateTradeEnvelope(withIgnoredField).ok).toBe(true)
  })
})

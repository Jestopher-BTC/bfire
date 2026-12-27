import { describe, expect, it } from 'vitest'
import { generateSecretKey, getPublicKey } from 'nostr-tools/pure'
import { bytesToHex } from '../src/lib/bytes'
import { sampleListings } from '../src/sandbox/samples'
import {
  applyLocalAction,
  applyVerifiedEvent,
  createOfferTrade,
  eventsForResync,
  offerBodyFor,
  resyncMissingFrom,
} from '../src/protocol/tradeRuntime'
import { createTradeSyncPolicy, decideIncomingTradeSync } from '../src/protocol/tradeSyncPolicy'
import { verifyTradeEvent, type VerifiedTradeEvent } from '../src/protocol/tradeReducer'
import type { StoredTrade } from '../src/types'

const listing = sampleListings()[0]

function keys() {
  const secret = generateSecretKey()
  return { secret: bytesToHex(secret), pubkey: getPublicKey(secret) }
}

function verified(event: { rumorId: string; authorTradePubkey: string; createdAt: number; envelope: VerifiedTradeEvent['envelope'] }) {
  return verifyTradeEvent({
    rumorId: event.rumorId,
    authorTradePubkey: event.authorTradePubkey,
    createdAt: event.createdAt,
    payload: event.envelope,
  })!
}

function lockedPair(): { buyer: StoredTrade; seller: StoredTrade } {
  const buyerKeys = keys()
  const sellerKeys = keys()
  const actors = {
    buyerSecret: buyerKeys.secret,
    sellerSecret: sellerKeys.secret,
    buyerPubkey: buyerKeys.pubkey,
    sellerPubkey: listing.pubkey,
    buyerArkSecret: bytesToHex(generateSecretKey()),
    sellerArkSecret: bytesToHex(generateSecretKey()),
    buyerArkPk: getPublicKey(generateSecretKey()),
    sellerArkPk: getPublicKey(generateSecretKey()),
    buyerTradePubkey: buyerKeys.pubkey,
    sellerTradePubkey: sellerKeys.pubkey,
    buyerTradeSecret: buyerKeys.secret,
    sellerTradeSecret: sellerKeys.secret,
  }
  let buyer = createOfferTrade({
    listing: { ...listing, tradePubkey: sellerKeys.pubkey },
    tradeId: 'trade_resync_fulfill',
    session: null,
    demo: true,
    userRole: 'buyer',
    actors,
    buyerLud16: 'buyer@wallet.com',
    sellerLud16: 'seller@wallet.com',
  })
  buyer = applyLocalAction(buyer, null, 'buyer', 'trade.offer', offerBodyFor(buyer, null)).stored
  let seller = { ...buyer, userRole: 'seller' as const }
  seller = applyLocalAction(seller, null, 'seller', 'trade.accept', { sellerArkPk: seller.actors.sellerArkPk }).stored
  buyer = applyVerifiedEvent(buyer, verified(seller.events!.at(-1)!)).stored
  buyer = applyLocalAction(buyer, null, 'buyer', 'trade.fund_psbt', { role: 'buyer', sats: buyer.trade.payoff.buyerLock }).stored
  seller = applyVerifiedEvent(seller, verified(buyer.events!.at(-1)!)).stored
  seller = applyLocalAction(seller, null, 'seller', 'trade.fund_psbt', { role: 'seller', sats: seller.trade.payoff.sellerBond }).stored
  buyer = applyVerifiedEvent(buyer, verified(seller.events!.at(-1)!)).stored
  const timeoutAt = (buyer.trade.acceptedAt ?? 1) + listing.timeoutSec
  seller = applyLocalAction(seller, null, 'seller', 'trade.fund_finalize', { timeoutAt }).stored
  buyer = applyVerifiedEvent(buyer, verified(seller.events!.at(-1)!)).stored
  return { buyer, seller }
}

describe('trade.resync catch-up for missed post-lock events', () => {
  it('replays trade.fulfill that a sleeping buyer missed', () => {
    let { buyer, seller } = lockedPair()
    expect(buyer.trade.stage).toBe('locked')

    seller = applyLocalAction(seller, null, 'seller', 'trade.fulfill', {
      mode: 'meetup',
      details: 'Front desk',
    }).stored
    expect(seller.trade.shipped).toBe(true)
    expect(buyer.trade.shipped).toBe(false)

    const missingFrom = resyncMissingFrom(buyer, buyer.actors.sellerTradePubkey!)
    const resend = eventsForResync(seller, seller.actors.sellerTradePubkey!, missingFrom)
    expect(resend.some((event) => event.envelope.type === 'trade.fulfill')).toBe(true)

    for (const event of resend) {
      buyer = applyVerifiedEvent(buyer, event).stored
    }
    expect(buyer.trade.stage).toBe('handoff')
    expect(buyer.trade.shipped).toBe(true)
    expect(buyer.trade.handoffDetails).toBe('Front desk')
  })

  it('still replays missing events when the resync itself arrives with a sequence gap', () => {
    let { buyer, seller } = lockedPair()
    seller = applyLocalAction(seller, null, 'seller', 'trade.fulfill', {
      mode: 'meetup',
      details: 'Front desk',
    }).stored

    buyer = applyLocalAction(buyer, null, 'buyer', 'trade.chat', { text: 'On my way', msgId: 'msg_way' }).stored
    const missedChat = buyer.events!.at(-1)!
    buyer = applyLocalAction(buyer, null, 'buyer', 'trade.resync', {
      missingFrom: resyncMissingFrom(buyer, buyer.actors.sellerTradePubkey!),
    }).stored
    const resync = verified(buyer.events!.at(-1)!)

    const applied = applyVerifiedEvent(seller, resync)
    // Out-of-band resync seqs no longer reveal a gap by themselves; the seller still answers the resync.
    expect(applied.needsResync).toBe(false)
    expect(applied.stored.bufferedEvents ?? []).toEqual([])
    expect(applied.stored.events!.some((event) => event.rumorId === missedChat.rumorId)).toBe(false)

    const policy = createTradeSyncPolicy()
    const decision = decideIncomingTradeSync({
      stored: applied.stored,
      selfTradePubkey: seller.actors.sellerTradePubkey!,
      envelope: resync.envelope,
      authorTradePubkey: resync.authorTradePubkey,
      applied: applied.applied,
      duplicate: applied.duplicate,
      needsResync: applied.needsResync,
      policy,
    })
    expect(decision.respondToResync).toBe(true)
    expect(decision.resync).toBe(false)

    const missingFrom = resync.envelope.body.missingFrom
    const resend = eventsForResync(
      applied.stored,
      seller.actors.sellerTradePubkey!,
      typeof missingFrom === 'number' ? missingFrom : 1,
    )
    expect(resend.some((event) => event.envelope.type === 'trade.fulfill')).toBe(true)
  })
})

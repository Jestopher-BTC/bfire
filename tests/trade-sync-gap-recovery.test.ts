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
import { verifyTradeEvent, type VerifiedTradeEvent } from '../src/protocol/tradeReducer'
import { DEFAULT_RELAYS, LEGACY_DEFAULT_RELAYS, PREVIOUS_DEFAULT_RELAYS } from '../src/protocol/constants'
import { activeRelays, migrateStoredRelays } from '../src/nostr/relayList'
import type { StoredTrade } from '../src/types'

const listing = sampleListings()[0]

function keys() {
  const secret = generateSecretKey()
  return { secret: bytesToHex(secret), pubkey: getPublicKey(secret) }
}

function practicePair(tradeId: string): { buyer: StoredTrade; seller: StoredTrade } {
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
  const buyer = createOfferTrade({
    listing: { ...listing, tradePubkey: sellerKeys.pubkey },
    tradeId,
    session: null,
    demo: true,
    userRole: 'buyer',
    actors,
    buyerLud16: 'buyer@wallet.com',
    sellerLud16: 'seller@wallet.com',
  })
  return { buyer, seller: { ...buyer, userRole: 'seller' } }
}

function verified(event: { rumorId: string; authorTradePubkey: string; createdAt: number; envelope: VerifiedTradeEvent['envelope'] }) {
  return verifyTradeEvent({
    rumorId: event.rumorId,
    authorTradePubkey: event.authorTradePubkey,
    createdAt: event.createdAt,
    payload: event.envelope,
  })!
}

function sellerEvents(stored: StoredTrade) {
  const seller = stored.actors.sellerTradePubkey || stored.sellerTradePubkey
  return (stored.events ?? []).filter((event) => event.authorTradePubkey === seller)
}

describe('trade sync gap recovery', () => {
  it('recovers fulfill after missing trade.ack seqs, including a reload that already saw the later wraps', () => {
    let { buyer, seller } = practicePair('trade_b3b93359fb22455b')
    buyer = applyLocalAction(buyer, null, 'buyer', 'trade.offer', offerBodyFor(buyer, null)).stored
    seller = applyVerifiedEvent(seller, verified(buyer.events!.at(-1)!)).stored
    seller = applyLocalAction(seller, null, 'seller', 'trade.accept', { sellerArkPk: seller.actors.sellerArkPk }).stored
    buyer = applyVerifiedEvent(buyer, verified(seller.events!.at(-1)!)).stored
    buyer = applyLocalAction(buyer, null, 'buyer', 'trade.fund_psbt', { role: 'buyer', sats: buyer.trade.payoff.buyerLock }).stored
    seller = applyVerifiedEvent(seller, verified(buyer.events!.at(-1)!)).stored
    seller = applyLocalAction(seller, null, 'seller', 'trade.fund_psbt', { role: 'seller', sats: seller.trade.payoff.sellerBond }).stored
    buyer = applyVerifiedEvent(buyer, verified(seller.events!.at(-1)!)).stored
    const timeoutAt = (buyer.trade.acceptedAt ?? 1) + listing.timeoutSec
    seller = applyLocalAction(seller, null, 'seller', 'trade.fund_finalize', { timeoutAt }).stored
    buyer = applyVerifiedEvent(buyer, verified(seller.events!.at(-1)!)).stored

    expect(buyer.trade.stage).toBe('locked')
    const lastAppliedSellerSeq = Math.max(...sellerEvents(buyer).map((event) => event.envelope.seq))
    expect(lastAppliedSellerSeq).toBeGreaterThanOrEqual(1)

    seller = applyLocalAction(seller, null, 'seller', 'trade.ack').stored
    seller = applyLocalAction(seller, null, 'seller', 'trade.ack').stored
    const missedAcks = sellerEvents(seller).filter((event) => event.envelope.type === 'trade.ack').slice(-2)
    expect(missedAcks).toHaveLength(2)
    expect(missedAcks[0].envelope.seq).toBe(lastAppliedSellerSeq + 1)
    expect(missedAcks[1].envelope.seq).toBe(lastAppliedSellerSeq + 2)

    seller = applyLocalAction(seller, null, 'seller', 'trade.fund_psbt', {
      role: 'seller',
      sats: seller.trade.payoff.sellerBond,
      signedArkTxPsbt: 'retry',
      fundingAttemptId: 1,
    }).stored
    seller = applyLocalAction(seller, null, 'seller', 'trade.fund_finalize', { timeoutAt }).stored
    seller = applyLocalAction(seller, null, 'seller', 'trade.ack').stored
    seller = applyLocalAction(seller, null, 'seller', 'trade.fulfill', { mode: 'meetup', details: 'Front desk' }).stored

    const later = sellerEvents(seller).filter((event) => event.envelope.seq > missedAcks[1].envelope.seq)
    expect(later.map((event) => event.envelope.type)).toEqual(
      expect.arrayContaining(['trade.fund_finalize', 'trade.fulfill']),
    )

    const seenTradeWraps = new Set(later.map((event) => `wrap-${event.rumorId}`))
    for (const event of later) {
      buyer = applyVerifiedEvent(buyer, verified(event)).stored
    }
    expect(buyer.trade.stage).toBe('locked')
    expect(buyer.trade.shipped).toBe(false)
    expect(buyer.bufferedEvents?.length).toBeGreaterThan(0)

    const reloaded: StoredTrade = {
      ...buyer,
      bufferedEvents: [],
    }
    expect(seenTradeWraps.size).toBe(later.length)
    expect(reloaded.trade.stage).toBe('locked')

    const missingFrom = resyncMissingFrom(reloaded, reloaded.actors.sellerTradePubkey!)
    expect(missingFrom).toBe(lastAppliedSellerSeq + 1)
    const resend = eventsForResync(seller, seller.actors.sellerTradePubkey!, missingFrom)
    expect(resend.some((event) => event.envelope.type === 'trade.ack')).toBe(true)
    expect(resend.some((event) => event.envelope.type === 'trade.fulfill')).toBe(true)

    let recovered = reloaded
    for (const event of resend) {
      recovered = applyVerifiedEvent(recovered, event).stored
    }
    expect(recovered.trade.stage).toBe('handoff')
    expect(recovered.trade.shipped).toBe(true)
    expect(recovered.bufferedEvents ?? []).toEqual([])
  })

  it('replays trade.delivery_info that arrived while the seller was still boarded', () => {
    let { buyer, seller } = practicePair('trade_delivery_before_lock')
    buyer = applyLocalAction(buyer, null, 'buyer', 'trade.offer', offerBodyFor(buyer, null)).stored
    seller = applyVerifiedEvent(seller, verified(buyer.events!.at(-1)!)).stored
    seller = applyLocalAction(seller, null, 'seller', 'trade.accept', { sellerArkPk: seller.actors.sellerArkPk }).stored
    buyer = applyVerifiedEvent(buyer, verified(seller.events!.at(-1)!)).stored
    buyer = applyLocalAction(buyer, null, 'buyer', 'trade.fund_psbt', { role: 'buyer', sats: buyer.trade.payoff.buyerLock }).stored
    seller = applyVerifiedEvent(seller, verified(buyer.events!.at(-1)!)).stored
    seller = applyLocalAction(seller, null, 'seller', 'trade.fund_psbt', { role: 'seller', sats: seller.trade.payoff.sellerBond }).stored
    buyer = applyVerifiedEvent(buyer, verified(seller.events!.at(-1)!)).stored
    expect(seller.trade.stage).toBe('boarded')

    buyer = applyLocalAction(buyer, null, 'buyer', 'trade.delivery_info', {
      mode: 'meetup',
      details: 'Front desk',
    }).stored
    const delivery = buyer.events!.at(-1)!
    seller = applyVerifiedEvent(seller, verified(delivery)).stored
    expect(seller.trade.deliveryReady).toBe(false)
    expect(seller.trade.log.join('\n')).toMatch(/Delivery details require locked deposits/)

    const timeoutAt = (seller.trade.acceptedAt ?? 1) + listing.timeoutSec
    seller = applyLocalAction(seller, null, 'seller', 'trade.fund_finalize', { timeoutAt }).stored
    expect(seller.trade.stage).toBe('locked')
    expect(seller.trade.deliveryReady).toBe(true)
    expect(seller.trade.deliveryDetails).toBe('Front desk')
  })

  it('does not connect empty or legacy profiles to wss://relay.damus.io', () => {
    expect(activeRelays([])).toEqual(DEFAULT_RELAYS)
    expect(activeRelays([])).not.toContain('wss://relay.damus.io')
    expect(migrateStoredRelays([])).toEqual([])
    expect(activeRelays(PREVIOUS_DEFAULT_RELAYS)).not.toContain('wss://relay.damus.io')
    expect(activeRelays(LEGACY_DEFAULT_RELAYS)).not.toContain('wss://relay.damus.io')
    expect(activeRelays(['wss://relay.damus.io'])).toEqual(DEFAULT_RELAYS)
  })
})

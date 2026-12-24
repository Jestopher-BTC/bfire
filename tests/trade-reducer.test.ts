import { describe, expect, it } from 'vitest'
import { generateSecretKey, getPublicKey } from 'nostr-tools/pure'
import { bytesToHex } from '../src/lib/bytes'
import { sampleListings } from '../src/sandbox/samples'
import { computeTermsHash, termsFromListing } from '../src/protocol/tradeEnvelope'
import {
  applyLocalAction,
  applyVerifiedEvent,
  createOfferTrade,
  hashStoredTrade,
  offerBodyFor,
} from '../src/protocol/tradeRuntime'
import { reduceTradeEvents, tradeStateHash, verifyTradeEvent, type VerifiedTradeEvent } from '../src/protocol/tradeReducer'
import type { StoredTrade } from '../src/types'

const listing = sampleListings()[0]

function keys() {
  const secret = generateSecretKey()
  return { secret: bytesToHex(secret), pubkey: getPublicKey(secret) }
}

function practiceTrade(): { stored: StoredTrade; buyer: string; seller: string } {
  const buyer = keys()
  const seller = keys()
  const actors = {
    buyerSecret: buyer.secret,
    sellerSecret: seller.secret,
    buyerPubkey: buyer.pubkey,
    sellerPubkey: listing.pubkey,
    buyerArkSecret: bytesToHex(generateSecretKey()),
    sellerArkSecret: bytesToHex(generateSecretKey()),
    buyerArkPk: getPublicKey(generateSecretKey()),
    sellerArkPk: getPublicKey(generateSecretKey()),
    buyerTradePubkey: buyer.pubkey,
    sellerTradePubkey: seller.pubkey,
    buyerTradeSecret: buyer.secret,
    sellerTradeSecret: seller.secret,
  }
  const stored = createOfferTrade({
    listing: { ...listing, tradePubkey: seller.pubkey },
    tradeId: 'trade_reduce',
    session: null,
    demo: true,
    userRole: 'buyer',
    actors,
    buyerLud16: 'buyer@wallet.com',
    sellerLud16: 'seller@wallet.com',
  })
  return { stored, buyer: buyer.pubkey, seller: seller.pubkey }
}

function runHappy(stored: StoredTrade): StoredTrade {
  let next = applyLocalAction(stored, null, 'buyer', 'trade.offer', offerBodyFor(stored, null)).stored
  next = applyLocalAction(next, null, 'seller', 'trade.accept', { sellerArkPk: next.actors.sellerArkPk }).stored
  next = applyLocalAction(next, null, 'buyer', 'trade.fund_psbt', { role: 'buyer', sats: next.trade.payoff.buyerLock }).stored
  next = applyLocalAction(next, null, 'seller', 'trade.fund_psbt', { role: 'seller', sats: next.trade.payoff.sellerBond }).stored
  const timeoutAt = (next.trade.acceptedAt ?? 1) + next.trade.listing.timeoutSec
  next = applyLocalAction(next, null, 'seller', 'trade.fund_finalize', { timeoutAt }).stored
  next = applyLocalAction(next, null, 'buyer', 'trade.chat', { text: 'Can we meet at the front desk?', msgId: 'msg_front' }).stored
  next = applyLocalAction(next, null, 'buyer', 'trade.delivery_info', { mode: 'meetup', details: 'Front desk' }).stored
  next = applyLocalAction(next, null, 'seller', 'trade.fulfill', { mode: 'meetup', details: 'Front desk' }).stored
  next = applyLocalAction(next, null, 'buyer', 'trade.release').stored
  return next
}

describe('v0.2 trade reducer', () => {
  it('replays, duplicates, and out-of-order envelopes converge to the same state hash', () => {
    const { stored } = practiceTrade()
    const finished = runHappy(stored)
    const events = (finished.events ?? []).map((item) =>
      verifyTradeEvent({
        rumorId: item.rumorId,
        authorTradePubkey: item.authorTradePubkey,
        createdAt: item.createdAt,
        payload: item.envelope,
      }),
    ) as VerifiedTradeEvent[]

    const inOrder = reduceTradeEvents(events, finished.trade.listing, finished.id)
    const reversed = reduceTradeEvents([...events].reverse(), finished.trade.listing, finished.id)
    const duplicated = reduceTradeEvents([...events, ...events, events[0]], finished.trade.listing, finished.id)
    const shuffled = reduceTradeEvents([events[2], events[0], events[4], events[1], events[3], ...events.slice(5)], finished.trade.listing, finished.id)

    const expected = tradeStateHash(inOrder)
    expect(tradeStateHash(reversed)).toBe(expected)
    expect(tradeStateHash(duplicated)).toBe(expected)
    expect(tradeStateHash(shuffled)).toBe(expected)
    expect(hashStoredTrade(finished)).toBe(expected)
    expect(inOrder.stage).toBe('closed')
  })

  it('does not apply a gapped seq until the missing envelope arrives', () => {
    const { stored } = practiceTrade()
    let next = applyLocalAction(stored, null, 'buyer', 'trade.offer', offerBodyFor(stored, null)).stored
    next = applyLocalAction(next, null, 'seller', 'trade.accept', {}).stored
    const fund = applyLocalAction(next, null, 'buyer', 'trade.fund_psbt', { role: 'buyer' }).stored
    const laterFund = applyLocalAction(fund, null, 'seller', 'trade.fund_psbt', { role: 'seller' }).stored
    const later = laterFund.events!.at(-1)!
    const gap = applyVerifiedEvent(next, {
      rumorId: later.rumorId,
      authorTradePubkey: later.authorTradePubkey,
      createdAt: later.createdAt,
      envelope: { ...later.envelope, seq: later.envelope.seq + 1 },
    })
    expect(gap.needsResync).toBe(true)
    expect(gap.stored.trade.sellerBoarded).toBe(false)
    expect(computeTermsHash(termsFromListing(listing, 0))).toHaveLength(64)
  })
})

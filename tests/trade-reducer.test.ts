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

  it('lets either party exit in one step before any deposit is locked', () => {
    const { stored } = practiceTrade()
    let accepted = applyLocalAction(stored, null, 'buyer', 'trade.offer', offerBodyFor(stored, null)).stored
    accepted = applyLocalAction(accepted, null, 'seller', 'trade.accept', {}).stored

    const buyerExit = applyLocalAction(accepted, null, 'buyer', 'trade.withdraw').stored
    expect(buyerExit.trade.stage).toBe('canceled')
    expect(buyerExit.trade.buyerBoarded).toBe(false)
    expect(buyerExit.trade.sellerBoarded).toBe(false)

    const sellerExit = applyLocalAction(accepted, null, 'seller', 'trade.decline').stored
    expect(sellerExit.trade.stage).toBe('canceled')

    const buyerCancel = applyLocalAction(accepted, null, 'buyer', 'trade.cancel_request', { note: '' }).stored
    expect(buyerCancel.trade.stage).toBe('canceled')
    expect(buyerCancel.trade.cancelRequest).toBeNull()

    const sellerCancel = applyLocalAction(accepted, null, 'seller', 'trade.cancel_request', { note: '' }).stored
    expect(sellerCancel.trade.stage).toBe('canceled')
    expect(sellerCancel.trade.cancelRequest).toBeNull()
  })

  it('requires mutual cancel after a deposit locks, and can resume after decline', () => {
    const { stored } = practiceTrade()
    let next = applyLocalAction(stored, null, 'buyer', 'trade.offer', offerBodyFor(stored, null)).stored
    next = applyLocalAction(next, null, 'seller', 'trade.accept', {}).stored
    next = applyLocalAction(next, null, 'buyer', 'trade.fund_psbt', { role: 'buyer' }).stored
    next = applyLocalAction(next, null, 'seller', 'trade.fund_psbt', { role: 'seller' }).stored
    const timeoutAt = (next.trade.acceptedAt ?? 1) + next.trade.listing.timeoutSec
    next = applyLocalAction(next, null, 'seller', 'trade.fund_finalize', { timeoutAt }).stored
    next = applyLocalAction(next, null, 'buyer', 'trade.delivery_info', {
      mode: 'ship',
      details: '88 Valencia Street',
    }).stored

    next = applyLocalAction(next, null, 'seller', 'trade.cancel_request', { note: "Can't ship to that address" }).stored
    expect(next.trade.stage).toBe('locked')
    expect(next.trade.cancelRequest?.from).toBe('seller')
    expect(next.trade.cancelRequest?.note).toBe("Can't ship to that address")

    const declined = applyLocalAction(next, null, 'buyer', 'trade.cancel_decline').stored
    expect(declined.trade.stage).toBe('locked')
    expect(declined.trade.cancelRequest).toBeNull()

    const requestedAgain = applyLocalAction(declined, null, 'seller', 'trade.cancel_request', {
      note: "Can't ship to that address",
    }).stored
    const withdrawn = applyLocalAction(requestedAgain, null, 'seller', 'trade.cancel_decline').stored
    expect(withdrawn.trade.stage).toBe('locked')
    expect(withdrawn.trade.cancelRequest).toBeNull()

    const approvedRequest = applyLocalAction(withdrawn, null, 'seller', 'trade.cancel_request', {
      note: "Can't ship to that address",
    }).stored
    const approved = applyLocalAction(approvedRequest, null, 'buyer', 'trade.cancel_approve').stored
    expect(approved.trade.stage).toBe('canceled')
    expect(approved.trade.cancelRequest).toBeNull()
  })
})

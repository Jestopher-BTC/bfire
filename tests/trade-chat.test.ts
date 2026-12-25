import { describe, expect, it } from 'vitest'
import { generateSecretKey, getPublicKey } from 'nostr-tools/pure'
import { bytesToHex } from '../src/lib/bytes'
import { sampleListings } from '../src/sandbox/samples'
import { applyLocalAction, applyVerifiedEvent, createOfferTrade, hashStoredTrade, offerBodyFor } from '../src/protocol/tradeRuntime'
import { reduceTradeEvents, tradeStateHash, verifyTradeEvent, type VerifiedTradeEvent } from '../src/protocol/tradeReducer'
import type { StoredTrade } from '../src/types'

const listing = sampleListings()[0]

function keys() {
  const secret = generateSecretKey()
  return { secret: bytesToHex(secret), pubkey: getPublicKey(secret) }
}

function practiceTrade(): StoredTrade {
  const buyer = keys()
  const seller = keys()
  return createOfferTrade({
    listing: { ...listing, tradePubkey: seller.pubkey },
    tradeId: 'trade_chat',
    session: null,
    demo: true,
    userRole: 'buyer',
    actors: {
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
    },
    buyerLud16: 'buyer@wallet.com',
    sellerLud16: 'seller@wallet.com',
  })
}

function lockTrade(stored: StoredTrade): StoredTrade {
  let next = applyLocalAction(stored, null, 'buyer', 'trade.offer', offerBodyFor(stored, null)).stored
  next = applyLocalAction(next, null, 'seller', 'trade.accept', { sellerArkPk: next.actors.sellerArkPk }).stored
  next = applyLocalAction(next, null, 'buyer', 'trade.fund_psbt', { role: 'buyer', sats: next.trade.payoff.buyerLock }).stored
  next = applyLocalAction(next, null, 'seller', 'trade.fund_psbt', { role: 'seller', sats: next.trade.payoff.sellerBond }).stored
  const timeoutAt = (next.trade.acceptedAt ?? 1) + next.trade.listing.timeoutSec
  return applyLocalAction(next, null, 'seller', 'trade.fund_finalize', { timeoutAt }).stored
}

describe('trade.chat and trade.delivery_info', () => {
  it('records private chat from both parties and deduplicates by msgId and sequence', () => {
    let stored = practiceTrade()
    stored = applyLocalAction(stored, null, 'buyer', 'trade.offer', offerBodyFor(stored, null)).stored
    stored = applyLocalAction(stored, null, 'buyer', 'trade.chat', { text: 'Is Saturday good?', msgId: 'msg_sat' }).stored
    stored = applyLocalAction(stored, null, 'seller', 'trade.chat', { text: 'Saturday works.', msgId: 'msg_ok' }).stored

    expect(stored.trade.chat).toHaveLength(2)
    expect(stored.trade.chat?.[0]).toMatchObject({ from: 'buyer', text: 'Is Saturday good?', msgId: 'msg_sat' })
    expect(stored.trade.chat?.[1]).toMatchObject({ from: 'seller', text: 'Saturday works.', msgId: 'msg_ok' })

    const replay = stored.events!.at(-1)!
    const duplicateSeq = applyVerifiedEvent(stored, {
      rumorId: replay.rumorId,
      authorTradePubkey: replay.authorTradePubkey,
      createdAt: replay.createdAt,
      envelope: replay.envelope,
    })
    expect(duplicateSeq.duplicate).toBe(true)
    expect(duplicateSeq.stored.trade.chat).toHaveLength(2)

    const sameMsg = applyLocalAction(stored, null, 'seller', 'trade.chat', { text: 'Saturday works again.', msgId: 'msg_ok' }).stored
    expect(sameMsg.trade.chat).toHaveLength(2)
    expect(sameMsg.trade.chat?.[1]?.text).toBe('Saturday works.')
  })

  it('lets the buyer submit and update delivery info, then the seller confirms fulfillment', () => {
    let stored = lockTrade(practiceTrade())
    stored = applyLocalAction(stored, null, 'buyer', 'trade.delivery_info', {
      mode: 'ship',
      details: '12 Market Street, leave with concierge',
    }).stored
    expect(stored.trade.deliveryReady).toBe(true)
    expect(stored.trade.deliveryMode).toBe('ship')
    expect(stored.trade.deliveryDetails).toBe('12 Market Street, leave with concierge')
    expect(stored.trade.deliveryHistory).toHaveLength(1)
    expect(stored.trade.deliveryHistory?.[0]?.details).toBe('12 Market Street, leave with concierge')
    expect(stored.trade.shipped).toBeFalsy()

    stored = applyLocalAction(stored, null, 'buyer', 'trade.delivery_info', {
      mode: 'ship',
      details: '14 Market Street, ring twice',
    }).stored
    expect(stored.trade.deliveryDetails).toBe('14 Market Street, ring twice')
    expect(stored.trade.deliveryHistory).toHaveLength(2)
    expect(stored.trade.deliveryHistory?.map((item) => item.details)).toEqual([
      '12 Market Street, leave with concierge',
      '14 Market Street, ring twice',
    ])

    const sellerBlocked = applyLocalAction(stored, null, 'seller', 'trade.delivery_info', {
      mode: 'meetup',
      details: 'Seller cannot set this',
    }).stored
    expect(sellerBlocked.trade.deliveryDetails).toBe('14 Market Street, ring twice')

    stored = applyLocalAction(stored, null, 'seller', 'trade.fulfill', {
      mode: 'ship',
      details: 'TRACK-1001 left with concierge',
    }).stored
    expect(stored.trade.shipped).toBe(true)
    expect(stored.trade.handoffMode).toBe('ship')
    expect(stored.trade.handoffDetails).toBe('TRACK-1001 left with concierge')

    stored = applyLocalAction(stored, null, 'buyer', 'trade.release').stored
    expect(stored.trade.stage).toBe('closed')
  })

  it('replays chat and delivery envelopes to the same state hash', () => {
    let stored = lockTrade(practiceTrade())
    stored = applyLocalAction(stored, null, 'seller', 'trade.chat', { text: 'Where should I ship?', msgId: 'msg_where' }).stored
    stored = applyLocalAction(stored, null, 'buyer', 'trade.delivery_info', { mode: 'meetup', details: 'Front desk' }).stored
    stored = applyLocalAction(stored, null, 'seller', 'trade.fulfill', { mode: 'meetup', details: 'Front desk' }).stored
    stored = applyLocalAction(stored, null, 'buyer', 'trade.release').stored

    const events = (stored.events ?? []).map((item) =>
      verifyTradeEvent({
        rumorId: item.rumorId,
        authorTradePubkey: item.authorTradePubkey,
        createdAt: item.createdAt,
        payload: item.envelope,
      }),
    ) as VerifiedTradeEvent[]

    const inOrder = reduceTradeEvents(events, stored.trade.listing, stored.id)
    const reversed = reduceTradeEvents([...events].reverse(), stored.trade.listing, stored.id)
    expect(tradeStateHash(reversed)).toBe(tradeStateHash(inOrder))
    expect(hashStoredTrade(stored)).toBe(tradeStateHash(inOrder))
    expect(inOrder.chat.map((item) => item.msgId)).toEqual(['msg_where'])
  })
})

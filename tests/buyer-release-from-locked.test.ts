import { describe, expect, it } from 'vitest'
import { generateSecretKey, getPublicKey } from 'nostr-tools/pure'
import { bytesToHex } from '../src/lib/bytes'
import { sampleListings } from '../src/sandbox/samples'
import { applyLocalAction, applyVerifiedEvent, createOfferTrade, offerBodyFor } from '../src/protocol/tradeRuntime'
import { countersignRefusal } from '../src/protocol/settlementPolicy'
import type { StoredTrade } from '../src/types'

const listing = sampleListings()[0]

function keys() {
  const secret = generateSecretKey()
  return { secret: bytesToHex(secret), pubkey: getPublicKey(secret) }
}

function lockedTrade(): { buyer: StoredTrade; seller: StoredTrade } {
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
  let stored = createOfferTrade({
    listing: { ...listing, tradePubkey: sellerKeys.pubkey },
    tradeId: 'trade_release_from_locked',
    session: null,
    demo: true,
    userRole: 'buyer',
    actors,
    buyerLud16: 'buyer@wallet.com',
    sellerLud16: 'seller@wallet.com',
  })
  stored = applyLocalAction(stored, null, 'buyer', 'trade.offer', offerBodyFor(stored, null)).stored
  stored = applyLocalAction(stored, null, 'seller', 'trade.accept', { sellerArkPk: stored.actors.sellerArkPk }).stored
  stored = applyLocalAction(stored, null, 'buyer', 'trade.fund_psbt', { role: 'buyer', sats: stored.trade.payoff.buyerLock }).stored
  stored = applyLocalAction(stored, null, 'seller', 'trade.fund_psbt', { role: 'seller', sats: stored.trade.payoff.sellerBond }).stored
  const timeoutAt = (stored.trade.acceptedAt ?? 1) + stored.trade.listing.timeoutSec
  stored = applyLocalAction(stored, null, 'seller', 'trade.fund_finalize', { timeoutAt }).stored
  return { buyer: stored, seller: { ...stored, userRole: 'seller' } }
}

describe('buyer release from locked deposits', () => {
  it('lets the buyer release from stage locked without trade.fulfill, and the seller applies it', () => {
    const { buyer, seller } = lockedTrade()
    expect(buyer.trade.stage).toBe('locked')
    expect(buyer.trade.shipped).toBe(false)

    const released = applyLocalAction(buyer, null, 'buyer', 'trade.release')
    expect(released.stored.trade.stage).toBe('closed')

    const sellerApplied = applyVerifiedEvent(seller, released.event)
    expect(sellerApplied.applied).toBe(true)
    expect(sellerApplied.stored.trade.stage).toBe('closed')
  })

  it('still lets the seller record an optional handoff update before release', () => {
    let { buyer, seller } = lockedTrade()
    seller = applyLocalAction(seller, null, 'seller', 'trade.fulfill', {
      mode: 'meetup',
      details: 'Front desk',
    }).stored
    expect(seller.trade.stage).toBe('handoff')
    expect(seller.trade.shipped).toBe(true)

    buyer = applyVerifiedEvent(buyer, seller.events!.at(-1)!).stored
    expect(buyer.trade.shipped).toBe(true)

    const released = applyLocalAction(buyer, null, 'buyer', 'trade.release')
    expect(released.stored.trade.stage).toBe('closed')
    expect(applyVerifiedEvent(seller, released.event).stored.trade.stage).toBe('closed')
  })

  it('keeps C1 consent: the seller co-signs a buyer close, and a seller-initiated close is refused', () => {
    const { seller } = lockedTrade()
    const close = {
      bf: '0.2' as const,
      kind: 'ark.settle' as const,
      type: 'propose' as const,
      tradeId: seller.id,
      action: 'close' as const,
      initiatorRole: 'buyer' as const,
      outputs: [],
      arkTxPsbt: '',
      checkpointPsbts: [],
    }
    expect(countersignRefusal(seller, 'seller', close)).toBeNull()
    expect(countersignRefusal(seller, 'buyer', { ...close, initiatorRole: 'seller' })).toBe(
      'Only the buyer can release payment',
    )
    expect(
      countersignRefusal(seller, 'seller', {
        ...close,
        action: 'cancel',
        initiatorRole: 'buyer',
      }),
    ).toBe('This device never asked to cancel the trade')
  })

  it('does not release while a cancel or split request is open', () => {
    let { buyer } = lockedTrade()
    buyer = applyLocalAction(buyer, null, 'buyer', 'trade.cancel_request', { note: 'Need to stop' }).stored
    const blocked = applyLocalAction(buyer, null, 'buyer', 'trade.release')
    expect(blocked.stored.trade.stage).toBe('locked')
    expect(blocked.stored.trade.log.join('\n')).toMatch(/Finish the open request first/)
  })
})

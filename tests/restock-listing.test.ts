/**
 * @vitest-environment jsdom
 */
import { describe, expect, it } from 'vitest'
import { generateSecretKey, getPublicKey } from 'nostr-tools/pure'
import { bytesToHex } from '../src/lib/bytes'
import { listingFromEvent, listingKeepsLive, unsignedListingEvent, unsignedListingRestockEvent, unsignedListingStatusEvent } from '../src/protocol/listing'
import { applyLocalAction, createOfferTrade, offerBodyFor } from '../src/protocol/tradeRuntime'
import { markTradeDeliverySending, tradeDeliveriesFor } from '../src/protocol/tradeOutbox'
import { withTradeWriteLock } from '../src/protocol/tradeWriteLock'
import { listingMetaFromListing } from '../src/protocol/tradeSync'
import type { Listing, StoredTrade } from '../src/types'

const sellerSecret = generateSecretKey()
const sellerPubkey = getPublicKey(sellerSecret)

function draft(overrides: Record<string, unknown> = {}) {
  return {
    d: 'restock-mugs',
    title: 'Handmade mugs',
    summary: 'Handmade mugs',
    description: 'A set of mugs',
    priceSats: 12000,
    geohash: '9q8yy',
    location: 'San Francisco',
    bondRatio: 1,
    timeoutSec: 3600,
    forfeit: 'opensats@npub.cash',
    expirationHours: 24,
    image: '/listings/camera.svg',
    category: 'goods',
    ...overrides,
  }
}

function signedListing(overrides: Record<string, unknown> = {}): Listing {
  const event = unsignedListingEvent(draft(overrides), sellerPubkey)
  const signed = {
    ...event,
    id: '11'.repeat(32),
    pubkey: sellerPubkey,
    sig: '22'.repeat(64),
  }
  const listing = listingFromEvent(signed, false)
  if (!listing) throw new Error('listing failed to parse')
  return listing
}

function keys() {
  const secret = generateSecretKey()
  return { secret: bytesToHex(secret), pubkey: getPublicKey(secret) }
}

function liveTrade(listing: Listing, tradeId: string, buyerPubkey: string): StoredTrade {
  const buyer = keys()
  const seller = keys()
  return createOfferTrade({
    listing,
    tradeId,
    session: null,
    demo: false,
    userRole: 'buyer',
    actors: {
      buyerSecret: buyer.secret,
      sellerSecret: seller.secret,
      buyerPubkey,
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
    buyerLud16: 'buyer@strike.me',
    sellerLud16: 'seller@strike.me',
  })
}

describe('restock listing field', () => {
  it('defaults to false and ignores unknown listing tags', () => {
    const listing = signedListing()
    expect(listing.restock).toBe(false)
    const unknown = listingFromEvent(
      {
        ...listing.event,
        tags: [...listing.event.tags, ['future_field', 'keep-going'], ['restock', 'maybe']],
      },
      false,
    )
    expect(unknown?.title).toBe(listing.title)
    expect(unknown?.restock).toBe(false)
    expect(unknown?.priceSats).toBe(listing.priceSats)
  })

  it('publishes restock only when the seller checks the box', () => {
    const plain = unsignedListingEvent(draft(), sellerPubkey)
    expect(plain.tags.some((tag) => tag[0] === 'restock')).toBe(false)
    const flagged = unsignedListingEvent(draft({ restock: true }), sellerPubkey)
    expect(flagged.tags).toContainEqual(['restock', '1'])
    const parsed = listingFromEvent({ ...flagged, id: '33'.repeat(32), pubkey: sellerPubkey, sig: '44'.repeat(64) }, false)
    expect(parsed?.restock).toBe(true)
  })

  it('treats a listing event restock tag as live even if the stored field is missing', () => {
    const listing = signedListing({ restock: true })
    const { restock: _ignored, ...withoutField } = listing
    expect(listingKeepsLive(withoutField)).toBe(true)
    expect(listingKeepsLive({ ...listing, restock: false })).toBe(false)
    expect(listingKeepsLive({ ...listing, restock: false, event: { ...listing.event, tags: listing.event.tags.filter((tag) => tag[0] !== 'restock') } })).toBe(false)
  })

  it('keeps the restock tag on status replacements and can turn the flag off', () => {
    const listing = signedListing({ restock: true })
    const pending = unsignedListingStatusEvent(listing, 'pending')
    expect(pending.tags).toContainEqual(['restock', '1'])
    const cleared = unsignedListingRestockEvent(listing, false)
    expect(cleared.tags.some((tag) => tag[0] === 'restock')).toBe(false)
    expect(cleared.tags.find((tag) => tag[0] === 'd')?.[1]).toBe(listing.d)
  })

  it('does not put restock on the trade offer listing snapshot protocol fields', () => {
    const listing = signedListing({ restock: true })
    const meta = listingMetaFromListing(listing)
    expect('restock' in meta).toBe(false)
  })
})

describe('concurrent trades on one restock listing', () => {
  it('keeps trade id, chat, seq, and outbox independent', async () => {
    localStorage.clear()
    const listing = signedListing({ restock: true })
    const first = liveTrade(listing, 'trade_restock_a', getPublicKey(generateSecretKey()))
    const second = liveTrade(listing, 'trade_restock_b', getPublicKey(generateSecretKey()))
    expect(first.id).not.toBe(second.id)
    expect(first.trade.tradeId).toBe('trade_restock_a')
    expect(second.trade.tradeId).toBe('trade_restock_b')
    expect(first.actors.buyerArkPk).not.toBe(second.actors.buyerArkPk)

    const offeredA = applyLocalAction(first, null, 'buyer', 'trade.offer', offerBodyFor(first, null)).stored
    const offeredB = applyLocalAction(second, null, 'buyer', 'trade.offer', offerBodyFor(second, null)).stored
    const acceptedA = applyLocalAction(offeredA, null, 'seller', 'trade.accept', {
      sellerArkPk: offeredA.actors.sellerArkPk,
      sellerTradePubkey: offeredA.sellerTradePubkey,
      sellerLud16: offeredA.trade.sellerLud16,
    }).stored
    const chatA = applyLocalAction(acceptedA, null, 'buyer', 'trade.chat', { text: 'Mug A please', msgId: 'msg_a' }).stored
    const lockedA = { ...chatA, trade: { ...chatA.trade, stage: 'locked' as const, escrow: { address: 'ark1aaa' } as StoredTrade['trade']['escrow'] } }
    const lockedB = { ...offeredB, trade: { ...offeredB.trade, stage: 'locked' as const, escrow: { address: 'ark1bbb' } as StoredTrade['trade']['escrow'] } }

    expect(lockedA.trade.chat?.some((item) => item.text === 'Mug A please')).toBe(true)
    expect(lockedB.trade.chat ?? []).toHaveLength(0)
    expect(lockedA.trade.escrow?.address).toBe('ark1aaa')
    expect(lockedB.trade.escrow?.address).toBe('ark1bbb')
    expect(lockedA.lastSentSeq ?? 0).toBeGreaterThan(0)
    expect(lockedB.trade.stage).toBe('locked')
    expect(lockedA.id).toBe('trade_restock_a')
    expect(lockedB.id).toBe('trade_restock_b')

    markTradeDeliverySending({ rumorId: 'rumor_a', tradeId: lockedA.id, type: 'trade.chat', seq: 2 })
    markTradeDeliverySending({ rumorId: 'rumor_b', tradeId: lockedB.id, type: 'trade.offer', seq: 1 })
    expect(tradeDeliveriesFor(lockedA.id).map((item) => item.rumorId)).toEqual(['rumor_a'])
    expect(tradeDeliveriesFor(lockedB.id).map((item) => item.rumorId)).toEqual(['rumor_b'])

    const order: string[] = []
    await Promise.all([
      withTradeWriteLock(lockedA.id, async () => {
        order.push('a-start')
        await new Promise((resolve) => setTimeout(resolve, 20))
        order.push('a-end')
      }),
      withTradeWriteLock(lockedB.id, async () => {
        order.push('b-start')
        order.push('b-end')
      }),
    ])
    expect(order).toContain('a-start')
    expect(order).toContain('b-end')
    expect(order.indexOf('b-end')).toBeLessThan(order.indexOf('a-end'))
  })
})

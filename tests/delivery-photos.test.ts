import { describe, expect, it } from 'vitest'
import { generateSecretKey, getPublicKey } from 'nostr-tools/pure'
import { bytesToHex } from '../src/lib/bytes'
import {
  isSafeDeliveryPhoto,
  parseDeliveryPhotos,
  safeHandoffPhotos,
} from '../src/lib/deliveryPhoto'
import {
  MAX_DELIVERY_PHOTO_BYTES,
  MAX_DELIVERY_PHOTOS,
  MAX_DELIVERY_PHOTOS_TOTAL_BYTES,
} from '../src/protocol/constants'
import { applyLocalAction, applyVerifiedEvent, createOfferTrade, offerBodyFor } from '../src/protocol/tradeRuntime'
import { eventsForResync } from '../src/protocol/tradeRuntime'
import { sampleListings } from '../src/sandbox/samples'
import type { StoredTrade } from '../src/types'

const listing = sampleListings()[0]

export const TINY_JPEG =
  'data:image/jpeg;base64,/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAP//////////////////////////////////////////////////////////////////////////////////////wgALCAABAAEBAREA/8QAFAABAAAAAAAAAAAAAAAAAAAACf/EABQQAQAAAAAAAAAAAAAAAAAAAAD/2gAIAQEAAD8AVN//2Q=='
export const TINY_PNG =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII='

function oversizedJpeg(): string {
  const bytes = Buffer.alloc(MAX_DELIVERY_PHOTO_BYTES + 32, 0)
  bytes[0] = 0xff
  bytes[1] = 0xd8
  bytes[2] = 0xff
  bytes[bytes.length - 2] = 0xff
  bytes[bytes.length - 1] = 0xd9
  return `data:image/jpeg;base64,${bytes.toString('base64')}`
}

function practiceTrade(): StoredTrade {
  const buyer = generateSecretKey()
  const seller = generateSecretKey()
  return createOfferTrade({
    listing: { ...listing, tradePubkey: getPublicKey(seller) },
    tradeId: 'trade_delivery_photos',
    session: null,
    demo: true,
    userRole: 'buyer',
    actors: {
      buyerSecret: bytesToHex(buyer),
      sellerSecret: bytesToHex(seller),
      buyerPubkey: getPublicKey(buyer),
      sellerPubkey: listing.pubkey,
      buyerArkSecret: bytesToHex(generateSecretKey()),
      sellerArkSecret: bytesToHex(generateSecretKey()),
      buyerArkPk: getPublicKey(generateSecretKey()),
      sellerArkPk: getPublicKey(generateSecretKey()),
      buyerTradePubkey: getPublicKey(buyer),
      sellerTradePubkey: getPublicKey(seller),
      buyerTradeSecret: bytesToHex(buyer),
      sellerTradeSecret: bytesToHex(seller),
    },
    buyerLud16: 'buyer@wallet.com',
    sellerLud16: 'seller@wallet.com',
  })
}

function lockTrade(stored: StoredTrade): StoredTrade {
  let next = applyLocalAction(stored, null, 'buyer', 'trade.offer', offerBodyFor(stored, null)).stored
  next = applyLocalAction(next, null, 'seller', 'trade.accept', {}).stored
  next = applyLocalAction(next, null, 'buyer', 'trade.fund_psbt', { role: 'buyer' }).stored
  next = applyLocalAction(next, null, 'seller', 'trade.fund_psbt', { role: 'seller' }).stored
  const timeoutAt = (next.trade.acceptedAt ?? 1) + next.trade.listing.timeoutSec
  return applyLocalAction(next, null, 'seller', 'trade.fund_finalize', { timeoutAt }).stored
}

describe('delivery photo validation', () => {
  it('accepts private jpeg and png data URLs within the size caps', () => {
    expect(isSafeDeliveryPhoto(TINY_JPEG)).toBe(true)
    expect(isSafeDeliveryPhoto(TINY_PNG)).toBe(true)
    expect(parseDeliveryPhotos([TINY_JPEG, TINY_PNG]).photos).toEqual([TINY_JPEG, TINY_PNG])
    expect(MAX_DELIVERY_PHOTOS).toBe(3)
    expect(MAX_DELIVERY_PHOTOS_TOTAL_BYTES).toBe(90_000)
  })

  it.each([
    ['svg', 'data:image/svg+xml;base64,PHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciPjwvc3ZnPg=='],
    ['javascript', 'javascript:alert(1)'],
    ['https', 'https://evil.example/door.jpg'],
    ['http', 'http://evil.example/door.jpg'],
    ['html', 'data:text/html;base64,PHNjcmlwdD5hbGVydCgxKTwvc2NyaXB0Pg=='],
    ['jpeg label with svg bytes', `data:image/jpeg;base64,${Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"></svg>').toString('base64')}`],
  ])('rejects untrusted %s photo entries', (_label, value) => {
    expect(isSafeDeliveryPhoto(value)).toBe(false)
    expect(parseDeliveryPhotos([value]).error).toBeTruthy()
    expect(safeHandoffPhotos([value])).toEqual([])
  })

  it('rejects more than 3 photos and oversized payloads', () => {
    expect(parseDeliveryPhotos([TINY_JPEG, TINY_JPEG, TINY_JPEG, TINY_JPEG]).error).toMatch(/up to 3/)
    expect(isSafeDeliveryPhoto(oversizedJpeg())).toBe(false)
    expect(parseDeliveryPhotos([oversizedJpeg()]).error).toBeTruthy()
  })
})

describe('trade.fulfill delivery photos', () => {
  it('stores 1–3 valid photos on trade.fulfill', () => {
    let stored = lockTrade(practiceTrade())
    stored = applyLocalAction(stored, null, 'seller', 'trade.fulfill', {
      mode: 'ship',
      details: 'Left on the porch',
      photos: [TINY_JPEG, TINY_PNG],
    }).stored
    expect(stored.trade.shipped).toBe(true)
    expect(stored.trade.handoffDetails).toBe('Left on the porch')
    expect(stored.trade.handoffPhotos).toEqual([TINY_JPEG, TINY_PNG])
  })

  it('keeps trade.fulfill without photos working as before', () => {
    let stored = lockTrade(practiceTrade())
    stored = applyLocalAction(stored, null, 'seller', 'trade.fulfill', {
      mode: 'meetup',
      details: 'Front desk',
    }).stored
    expect(stored.trade.shipped).toBe(true)
    expect(stored.trade.stage).toBe('handoff')
    expect(stored.trade.handoffDetails).toBe('Front desk')
    expect(stored.trade.handoffPhotos ?? []).toEqual([])
  })

  it('ignores fulfill events that carry malicious or oversized photos', () => {
    const locked = lockTrade(practiceTrade())
    const attacks: unknown[] = [
      ['data:image/svg+xml;base64,PHN2Zz48L3N2Zz4='],
      ['javascript:alert(1)'],
      ['https://evil.example/door.jpg'],
      [TINY_JPEG, TINY_JPEG, TINY_JPEG, TINY_JPEG],
      [oversizedJpeg()],
    ]
    for (const photos of attacks) {
      const applied = applyLocalAction(locked, null, 'seller', 'trade.fulfill', {
        mode: 'ship',
        details: 'Left on the porch',
        photos,
      })
      expect(applied.stored.trade.shipped).toBe(false)
      expect(applied.stored.trade.handoffPhotos ?? []).toEqual([])
    }
  })

  it('lets the seller update photos while the trade is still in handoff', () => {
    let stored = lockTrade(practiceTrade())
    stored = applyLocalAction(stored, null, 'seller', 'trade.fulfill', {
      mode: 'ship',
      details: 'Left on the porch',
    }).stored
    stored = applyLocalAction(stored, null, 'seller', 'trade.fulfill', {
      mode: 'ship',
      details: 'Moved behind the planter',
      photos: [TINY_JPEG],
    }).stored
    expect(stored.trade.handoffDetails).toBe('Moved behind the planter')
    expect(stored.trade.handoffPhotos).toEqual([TINY_JPEG])
  })

  it('replays trade.fulfill photos through trade.resync catch-up', () => {
    const locked = lockTrade(practiceTrade())
    let seller = locked
    let buyer = { ...locked, userRole: 'buyer' as const }
    seller = applyLocalAction(seller, null, 'seller', 'trade.fulfill', {
      mode: 'ship',
      details: 'Left on the porch',
      photos: [TINY_JPEG],
    }).stored
    expect(buyer.trade.shipped).toBe(false)
    const missing = eventsForResync(seller, seller.actors.sellerTradePubkey!, 1)
    const fulfill = missing.find((event) => event.envelope.type === 'trade.fulfill')
    expect(fulfill?.envelope.body.photos).toEqual([TINY_JPEG])
    for (const event of missing) {
      buyer = applyVerifiedEvent(buyer, event).stored
    }
    expect(buyer.trade.shipped).toBe(true)
    expect(buyer.trade.handoffPhotos).toEqual([TINY_JPEG])
    expect(buyer.trade.handoffDetails).toBe('Left on the porch')
  })
})

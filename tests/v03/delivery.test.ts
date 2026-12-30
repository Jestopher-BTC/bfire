import { generateSecretKey, getPublicKey } from 'nostr-tools/pure'
import { describe, expect, it } from 'vitest'
import {
  DELIVERY_ARRIVED_TYPE,
  DELIVERY_DETAILS_TYPE,
  DELIVERY_HANDOFF_TYPE,
  deliveryExtError,
  deliveryPhotosError,
  detailsError,
  handoffError,
  parseArrived,
  parseDeliveryExt,
  parseDetails,
  parseHandoff,
  readDelivery,
  readDeliveryListing,
} from '../../src/protocol/v03/delivery'
import { createTradeRumor, openTradeWrap, wrapTradeRumor } from '../../src/protocol/v03/transport'
import type { TradeMessage } from '../../src/protocol/v03/types'
import { NOW } from './world'

const buyerSecret = generateSecretKey()
const sellerSecret = generateSecretKey()
const strangerSecret = generateSecretKey()
const buyer = getPublicKey(buyerSecret)
const seller = getPublicKey(sellerSecret)
const stranger = getPublicKey(strangerSecret)
const tradeId = 'aa'.repeat(32)
const locked = { buyer, seller, tradeId, state: 'locked' as const }

const JPEG = `data:image/jpeg;base64,${btoa(String.fromCharCode(0xff, 0xd8, 0xff, 0xd9))}`

function msg(over: Partial<TradeMessage> & { body?: Record<string, unknown> } = {}): TradeMessage {
  return {
    id: over.id ?? '11'.repeat(32),
    author: over.author ?? buyer,
    recipient: over.recipient ?? seller,
    createdAt: over.createdAt ?? NOW,
    type: over.type ?? DELIVERY_DETAILS_TYPE,
    trade: over.trade ?? tradeId,
    re: over.re === undefined ? tradeId : over.re,
    body: over.body ?? { method: 'ship', details: '14 Market Street' },
  }
}

describe('delivery/1', () => {
  it('round-trips details, handoff and arrival through the encrypted wrap', () => {
    const details = createTradeRumor({
      secret: buyerSecret, recipient: seller, createdAt: NOW, type: DELIVERY_DETAILS_TYPE, trade: tradeId, re: tradeId,
      body: { method: 'ship', details: '14 Market Street', pin: { lat: '37.774900', lon: '-122.419400' }, words: '///Filled.Count.Soap' },
    })
    const wrap = wrapTradeRumor({ rumor: details, secret: buyerSecret, recipient: seller, keepUntil: NOW, now: NOW })
    expect(JSON.stringify(wrap)).not.toContain('14 Market Street')
    const opened = openTradeWrap(wrap, sellerSecret, seller)!
    expect(parseDetails(opened, locked)).toMatchObject({
      ok: true,
      value: { details: '14 Market Street', pin: { lat: '37.774900', lon: '-122.419400' }, words: 'filled.count.soap' },
    })

    const handoffMsg = msg({
      id: '22'.repeat(32), author: seller, recipient: buyer, type: DELIVERY_HANDOFF_TYPE,
      body: { method: 'ship', details: 'Left with the carrier.', tracking: '1Z999', photos: [JPEG] },
    })
    expect(parseHandoff(handoffMsg, locked)).toMatchObject({ ok: true, value: { tracking: '1Z999', photos: [JPEG] } })
    const arrived = msg({ id: '33'.repeat(32), type: DELIVERY_ARRIVED_TYPE, body: {} })
    expect(parseArrived(arrived, { ...locked, handoff: true }).ok).toBe(true)
  })

  it('keeps the street address out of public listing tags and reads only a coarse zone', () => {
    const listing = readDeliveryListing({
      tags: [
        ['fulfillment', 'ship'],
        ['region', 'us'],
        ['g', '9q8yy'],
        ['radius', '15'],
      ],
    })
    expect(listing).toEqual({ method: 'ship', region: 'us', geohash: '9q8yy', radiusKm: 15 })
    expect(JSON.stringify(listing)).not.toContain('Market Street')
    expect(parseDeliveryExt({ method: 'ship', zone: 'CA, US' })).toMatchObject({ ok: true, value: { method: 'ship', zone: 'CA, US' } })
    expect(deliveryExtError({ method: 'meetup', zone: 'CA, US' })).toContain('only for shipping')
    expect(deliveryExtError({ method: 'ship', zone: 'x'.repeat(121) })).toContain('too long')
    expect(deliveryExtError({ method: 'ship', street: '14 Market Street' })).toContain('Unknown field')
    expect(deliveryExtError({ method: 'ship', zone: '14 Market Street' })).toContain('street address')
  })

  it('rejects malformed, oversized and wrongly authored messages', () => {
    expect(detailsError({ method: 'ship', details: 'ok', extra: 1 })).toContain('Unknown field')
    expect(detailsError({ method: 'ship', details: '' })).toBe('Delivery details are required')
    expect(detailsError({ method: 'ship', details: 'a'.repeat(2001) })).toBe('Delivery details are too long')
    expect(detailsError({ method: 'ship', details: 'ok', pin: { lat: 37.77, lon: -122.4 } })).toContain('whole')
    expect(detailsError({ method: 'ship', details: 'ok', pin: { lat: '91', lon: '0' } })).toContain('Latitude')
    expect(detailsError({ method: 'ship', details: 'ok', words: 'not-words' })).toContain('what3words')
    expect(parseDetails(msg({ author: seller, recipient: buyer }), locked).ok).toBe(false)
    expect(parseDetails(msg(), { ...locked, state: 'accepted' }).ok).toBe(false)
    expect(parseDetails(msg({ author: stranger }), locked).ok).toBe(false)
    expect(parseHandoff(msg({ author: buyer, type: DELIVERY_HANDOFF_TYPE, body: { method: 'ship', details: 'sent' } }), locked).ok).toBe(false)
    expect(handoffError({ method: 'ship', details: 'sent', photos: [JPEG, JPEG, JPEG, JPEG] })).toContain('up to 3')
    expect(deliveryPhotosError(['data:image/jpeg;base64,aaaa'])).toContain('JPEG')
    expect(parseArrived(msg({ type: DELIVERY_ARRIVED_TYPE, body: {} }), { ...locked, handoff: false }).ok).toBe(false)
    expect(parseArrived(msg({ author: seller, recipient: buyer, type: DELIVERY_ARRIVED_TYPE, body: {} }), { ...locked, handoff: true }).ok).toBe(false)
    const huge = `data:image/jpeg;base64,${btoa('\xff\xd8\xff' + 'a'.repeat(12_000))}`
    expect(deliveryPhotosError([huge])).toContain('too large')
  })

  it('keeps history, uses the latest handoff, waits for handoff before arrival, and ignores repeats', () => {
    const first = msg({ id: '11'.repeat(32), createdAt: NOW, body: { method: 'meetup', details: 'park gate' } })
    const second = msg({ id: '22'.repeat(32), createdAt: NOW + 2, body: { method: 'ship', details: '14 Market Street' } })
    const handoff1 = msg({
      id: '33'.repeat(32), author: seller, recipient: buyer, createdAt: NOW + 3, type: DELIVERY_HANDOFF_TYPE,
      body: { method: 'ship', details: 'packed' },
    })
    const handoff2 = msg({
      id: '44'.repeat(32), author: seller, recipient: buyer, createdAt: NOW + 4, type: DELIVERY_HANDOFF_TYPE,
      body: { method: 'ship', details: 'shipped', tracking: '1Z999' },
    })
    const arrived = msg({ id: '55'.repeat(32), createdAt: NOW + 5, type: DELIVERY_ARRIVED_TYPE, body: {} })
    const earlyArrival = msg({ id: '66'.repeat(32), createdAt: NOW + 1, type: DELIVERY_ARRIVED_TYPE, body: {} })
    const view = readDelivery({
      tradeId, buyer, seller, state: 'locked',
      messages: [arrived, handoff2, first, second, handoff1, first, earlyArrival],
    })
    expect(view.details.map((item) => item.details)).toEqual(['park gate', '14 Market Street'])
    expect(view.handoff).toMatchObject({ details: 'shipped', tracking: '1Z999' })
    expect(view.arrived?.id).toBe(arrived.id)
    const reversed = readDelivery({
      tradeId, buyer, seller, state: 'locked',
      messages: [earlyArrival, first, handoff1, arrived, second, handoff2],
    })
    expect(reversed).toEqual(view)
    expect(readDelivery({ tradeId, buyer, seller, state: 'accepted', messages: [first, handoff1] })).toEqual({
      details: [], handoff: null, arrived: null,
    })
  })

  it('refuses a wrap opened by a stranger', () => {
    const rumor = createTradeRumor({
      secret: buyerSecret, recipient: seller, createdAt: NOW, type: DELIVERY_DETAILS_TYPE, trade: tradeId, re: tradeId,
      body: { method: 'ship', details: '14 Market Street' },
    })
    const wrap = wrapTradeRumor({ rumor, secret: buyerSecret, recipient: seller, keepUntil: NOW, now: NOW })
    expect(openTradeWrap(wrap, strangerSecret, stranger)).toBeNull()
  })
})

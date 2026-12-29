import { describe, expect, it } from 'vitest'
import {
  fulfillmentPills,
  newestListingEvent,
  parseListingEvent,
  stripListingTradeFooter,
} from '../src/listing.ts'
import { D_TAG, listingEvent, PUBKEY } from './helpers.ts'

describe('listing event parsing', () => {
  it('reads title, sats price, images, location, and fulfillment from kind 30402', () => {
    const listing = parseListingEvent(listingEvent())
    expect(listing).toMatchObject({
      pubkey: PUBKEY,
      d: D_TAG,
      title: 'Leica M6 TTL, black chrome',
      priceSats: 32000,
      location: 'San Francisco',
      image: 'https://blossom.primal.net/example.jpg',
      fulfillment: 'both',
      shippingRegion: 'us',
    })
    expect(listing?.summary).toBe('Meetup in the Mission or insured ship.')
    expect(listing?.description).toBe('Honest 0.72 finder.')
  })

  it('rejects non-sat prices so 50 USD never reads as 50 sats', () => {
    const event = listingEvent({
      tags: [
        ['d', D_TAG],
        ['title', 'Camera'],
        ['price', '50', 'USD'],
      ],
    })
    expect(parseListingEvent(event)).toBeNull()
  })

  it('rejects the wrong kind and missing required tags', () => {
    expect(parseListingEvent(listingEvent({ kind: 1 }))).toBeNull()
    expect(parseListingEvent(listingEvent({ tags: [['d', D_TAG], ['title', 'Camera']] }))).toBeNull()
  })

  it('picks the newest matching listing event', () => {
    const older = listingEvent({ created_at: 10, id: 'a'.repeat(64) })
    const newer = listingEvent({
      created_at: 20,
      id: 'b'.repeat(64),
      tags: [
        ['d', D_TAG],
        ['title', 'Updated Leica'],
        ['price', '33000', 'sat'],
      ],
    })
    const newest = newestListingEvent([older, newer], PUBKEY, D_TAG)
    expect(newest?.id).toBe(newer.id)
    expect(parseListingEvent(newest!)?.title).toBe('Updated Leica')
  })

  it('strips the public trade footer from listing copy', () => {
    expect(stripListingTradeFooter('Body\n\nTrade on ₿Fire: https://bfire.org/l/' + PUBKEY + '/leica-m6')).toBe('Body')
  })

  it('builds location, shipping, and local pickup pills', () => {
    expect(
      fulfillmentPills({
        location: 'San Francisco',
        fulfillment: 'both',
        shippingRegion: 'us',
        customRegion: '',
      }),
    ).toEqual(['San Francisco', 'Ships · US only', 'Local pickup'])
  })
})

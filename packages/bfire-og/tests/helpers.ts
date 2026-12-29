import type { NostrEvent, OgListing } from '../src/listing.ts'

export const PUBKEY = 'a'.repeat(64)
export const D_TAG = 'leica-m6'

export function listingEvent(overrides: Partial<NostrEvent> & { tags?: string[][] } = {}): NostrEvent {
  return {
    id: '1'.repeat(64),
    pubkey: PUBKEY,
    created_at: 1_700_000_000,
    kind: 30402,
    content: 'Honest 0.72 finder.\n\nTrade on ₿Fire: https://bfire.org/l/' + PUBKEY + '/leica-m6',
    sig: '2'.repeat(128),
    tags: [
      ['d', D_TAG],
      ['title', 'Leica M6 TTL, black chrome'],
      ['summary', 'Meetup in the Mission or insured ship.'],
      ['price', '32000', 'sat'],
      ['location', 'San Francisco'],
      ['image', 'https://blossom.primal.net/example.jpg'],
      ['fulfillment', 'both'],
      ['region', 'us'],
      ['status', 'active'],
      ['t', 'bfire'],
    ],
    ...overrides,
  }
}

export function sampleListing(overrides: Partial<OgListing> = {}): OgListing {
  return {
    pubkey: PUBKEY,
    d: D_TAG,
    title: 'Leica M6 TTL, black chrome',
    summary: 'Meetup in the Mission or insured ship.',
    description: 'Honest 0.72 finder.',
    priceSats: 32000,
    location: 'San Francisco',
    image: 'https://blossom.primal.net/example.jpg',
    images: ['https://blossom.primal.net/example.jpg'],
    fulfillment: 'both',
    shippingRegion: 'us',
    customRegion: '',
    status: 'active',
    createdAt: 1_700_000_000,
    ...overrides,
  }
}

/** 1×1 PNG */
export const TINY_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64',
)

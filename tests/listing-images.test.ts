import { describe, expect, it } from 'vitest'
import { generateSecretKey } from 'nostr-tools/pure'
import { bytesToHex } from '../src/lib/bytes'
import { listingFromEvent, listingImages, unsignedListingEvent } from '../src/protocol/listing'
import { buildListingEvent } from '../src/protocol/listing'

const secretHex = bytesToHex(generateSecretKey())

const draft = {
  title: 'Film camera',
  summary: 'Works well',
  description: 'Works well',
  priceSats: 42000,
  geohash: '9q8yy',
  location: 'San Francisco',
  bondRatio: 1,
  timeoutSec: 3600,
  forfeit: 'opensats@npub.cash',
  expirationHours: 24,
  image: 'https://blossom.primal.net/cover.jpg',
  images: [
    'https://blossom.primal.net/cover.jpg',
    'https://blossom.primal.net/side.jpg',
    'https://cdn.satellite.earth/detail.webp',
  ],
  category: 'goods',
}

describe('NIP-99 multi-image tags', () => {
  it('serializes every listing photo as an image tag in order', () => {
    const unsigned = unsignedListingEvent(draft, 'aa'.repeat(32))
    expect(unsigned.tags.filter((tag) => tag[0] === 'image').map((tag) => tag[1])).toEqual(draft.images)
  })

  it('parses every image tag and keeps image as the cover photo', () => {
    const event = buildListingEvent(draft, secretHex)
    const listing = listingFromEvent(event, false)
    expect(listing).not.toBeNull()
    expect(listing?.images).toEqual(draft.images)
    expect(listing?.image).toBe(draft.images[0])
    expect(listingImages(listing!)).toEqual(draft.images)
  })

  it('round-trips a single legacy image tag', () => {
    const event = buildListingEvent({ ...draft, images: undefined, image: '/listings/camera.svg' }, secretHex)
    const listing = listingFromEvent(event, false)
    expect(listing?.image).toBe('/listings/camera.svg')
    expect(listing?.images).toEqual(['/listings/camera.svg'])
  })
})

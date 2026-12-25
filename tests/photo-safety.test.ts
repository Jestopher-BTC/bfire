import { describe, expect, it } from 'vitest'
import {
  assertListingPhotoFile,
  isHttpsImageUrl,
  listingPhotoTypeAllowed,
  remainingListingPhotoSlots,
} from '../src/lib/photo'
import { MAX_LISTING_PHOTO_FILE_BYTES, MAX_LISTING_PHOTOS } from '../src/protocol/constants'
import { normalizeBlossomServerUrl } from '../src/nostr/blossom'

describe('listing photo safety', () => {
  it('accepts jpeg png and webp and rejects other types', () => {
    expect(listingPhotoTypeAllowed('image/jpeg')).toBe(true)
    expect(listingPhotoTypeAllowed('image/png')).toBe(true)
    expect(listingPhotoTypeAllowed('image/webp')).toBe(true)
    expect(listingPhotoTypeAllowed('image/gif')).toBe(false)
    expect(listingPhotoTypeAllowed('', 'shot.JPG')).toBe(true)
  })

  it('enforces the per-photo size cap and six-photo listing limit', () => {
    const tooBig = new File([new Uint8Array(8)], 'huge.jpg', { type: 'image/jpeg' })
    Object.defineProperty(tooBig, 'size', { value: MAX_LISTING_PHOTO_FILE_BYTES + 1 })
    expect(() => assertListingPhotoFile(tooBig)).toThrow(/10 MB/)
    expect(remainingListingPhotoSlots(0)).toBe(MAX_LISTING_PHOTOS)
    expect(remainingListingPhotoSlots(6)).toBe(0)
  })

  it('accepts only https image and Blossom server URLs', () => {
    expect(isHttpsImageUrl('https://cdn.satellite.earth/photo.jpg')).toBe(true)
    expect(isHttpsImageUrl('http://cdn.satellite.earth/photo.jpg')).toBe(false)
    expect(normalizeBlossomServerUrl('https://blossom.primal.net/')).toBe('https://blossom.primal.net')
    expect(normalizeBlossomServerUrl('http://blossom.primal.net')).toBeNull()
  })
})

import { describe, expect, it } from 'vitest'
import { decode } from 'nostr-tools/nip19'
import { generateSecretKey, getPublicKey } from 'nostr-tools/pure'
import { bytesToHex } from '../src/lib/bytes'
import {
  buildListingEvent,
  listingFromEvent,
  listingItemUrl,
  listingNaddrFor,
  unsignedListingEvent,
  unsignedListingStatusEvent,
} from '../src/protocol/listing'
import { LISTING_KIND } from '../src/protocol/constants'

const secret = generateSecretKey()
const secretHex = bytesToHex(secret)
const pubkey = getPublicKey(secret)

const baseDraft = {
  d: 'naddr-link-camera',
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
  image: '/listings/camera.svg',
  category: 'goods',
}

function footerCount(content: string, url: string): number {
  return content.split(`Trade on ₿Fire: ${url}`).length - 1
}

describe('kind 30402 listing naddr links', () => {
  it('puts a canonical bfire.org naddr URL in content and an r tag before signing', () => {
    const unsigned = unsignedListingEvent(baseDraft, pubkey)
    const naddr = listingNaddrFor(pubkey, baseDraft.d)
    const url = listingItemUrl(naddr)
    const decoded = decode(naddr)

    expect(url).toBe(`https://bfire.org/item/${naddr}`)
    expect(url.includes('localhost')).toBe(false)
    expect(url.includes('127.0.0.1')).toBe(false)
    expect(decoded.type).toBe('naddr')
    if (decoded.type === 'naddr') {
      expect(decoded.data.kind).toBe(LISTING_KIND)
      expect(decoded.data.pubkey).toBe(pubkey)
      expect(decoded.data.identifier).toBe(baseDraft.d)
    }
    expect(unsigned.content).toContain(url)
    expect(unsigned.content.endsWith(`Trade on ₿Fire: ${url}`)).toBe(true)
    expect(unsigned.tags).toContainEqual(['r', url])
    expect(unsigned.tags.find((tag) => tag[0] === 'summary')?.[1]).toBe(baseDraft.summary)
    expect(unsigned.tags.find((tag) => tag[0] === 'summary')?.[1]).not.toContain('https://bfire.org/item/')
  })

  it('strips the auto-appended footer from the parsed listing description', () => {
    const event = buildListingEvent(baseDraft, secretHex)
    const listing = listingFromEvent(event, false)
    const url = listingItemUrl(listing!.naddr)

    expect(event.content).toContain(url)
    expect(listing?.description).toBe(baseDraft.description)
    expect(listing?.description).not.toContain('Trade on ₿Fire:')
    expect(listing?.summary).toBe(baseDraft.summary)
  })

  it('republishes an edited listing with exactly one footer line', () => {
    const event = buildListingEvent(baseDraft, secretHex)
    const listing = listingFromEvent(event, false)!
    const edited = unsignedListingEvent(
      {
        ...baseDraft,
        description: listing.description,
        summary: listing.summary,
      },
      pubkey,
    )
    const url = listingItemUrl(listing.naddr)

    expect(footerCount(edited.content, url)).toBe(1)
    expect(edited.tags.filter((tag) => tag[0] === 'r' && tag[1] === url)).toHaveLength(1)
    expect(listingFromEvent({ ...event, content: edited.content, tags: edited.tags }, false)?.description).toBe(
      baseDraft.description,
    )
  })

  it('keeps a single footer when the user description is empty or multi-paragraph', () => {
    const empty = unsignedListingEvent({ ...baseDraft, description: '', summary: 'Film camera' }, pubkey)
    const emptyUrl = listingItemUrl(listingNaddrFor(pubkey, baseDraft.d))
    expect(empty.content).toBe(`Trade on ₿Fire: ${emptyUrl}`)
    expect(listingFromEvent({ ...buildListingEvent({ ...baseDraft, description: '' }, secretHex) }, false)?.description).toBe(
      '',
    )

    const multi = 'First paragraph about the camera.\n\nSecond paragraph with the shutter count.'
    const multiEvent = buildListingEvent({ ...baseDraft, description: multi }, secretHex)
    const parsed = listingFromEvent(multiEvent, false)
    expect(parsed?.description).toBe(multi)
    expect(footerCount(multiEvent.content, listingItemUrl(parsed!.naddr))).toBe(1)

    const republished = unsignedListingEvent({ ...baseDraft, description: parsed!.description }, pubkey)
    expect(footerCount(republished.content, listingItemUrl(parsed!.naddr))).toBe(1)
    expect(republished.content.startsWith(multi)).toBe(true)
  })

  it('does not duplicate the r tag when a listing status event is rebuilt', () => {
    const listing = listingFromEvent(buildListingEvent(baseDraft, secretHex), false)!
    const sold = unsignedListingStatusEvent(listing, 'sold')
    const url = listingItemUrl(listing.naddr)
    expect(sold.tags.filter((tag) => tag[0] === 'r' && tag[1] === url)).toHaveLength(1)
    expect(footerCount(sold.content, url)).toBe(1)
  })
})

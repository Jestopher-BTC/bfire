import { describe, expect, it } from 'vitest'
import { decode } from 'nostr-tools/nip19'
import { generateSecretKey, getPublicKey } from 'nostr-tools/pure'
import { bytesToHex } from '../src/lib/bytes'
import {
  buildListingEvent,
  listingFromEvent,
  listingItemUrl,
  listingNaddrFor,
  listingPublicPath,
  stripListingTradeFooter,
  unsignedListingEvent,
  unsignedListingStatusEvent,
  withListingTradeFooter,
} from '../src/protocol/listing'
import { listingIdFromShareInput, listingPathFromShareInput, listingSharePath } from '../src/lib/lightning'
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

describe('kind 30402 listing public links', () => {
  it('puts a canonical bfire.org /l/ URL in content and an r tag before signing', () => {
    const unsigned = unsignedListingEvent(baseDraft, pubkey)
    const naddr = listingNaddrFor(pubkey, baseDraft.d)
    const url = listingItemUrl(pubkey, baseDraft.d)
    const decoded = decode(naddr)

    expect(url).toBe(`https://bfire.org/l/${pubkey}/${encodeURIComponent(baseDraft.d)}`)
    expect(url.includes('localhost')).toBe(false)
    expect(url.includes('127.0.0.1')).toBe(false)
    expect(url.includes('naddr1')).toBe(false)
    expect(decoded.type).toBe('naddr')
    if (decoded.type === 'naddr') {
      expect(decoded.data.kind).toBe(LISTING_KIND)
      expect(decoded.data.pubkey).toBe(pubkey)
      expect(decoded.data.identifier).toBe(baseDraft.d)
    }
    expect(unsigned.content).toContain(url)
    expect(unsigned.content.endsWith(`Trade on ₿Fire: ${url}`)).toBe(true)
    expect(unsigned.content).not.toContain('naddr1')
    expect(unsigned.tags).toContainEqual(['r', url])
    expect(unsigned.tags.find((tag) => tag[0] === 'r')?.[1]).not.toContain('naddr1')
    expect(unsigned.tags.find((tag) => tag[0] === 'summary')?.[1]).toBe(baseDraft.summary)
    expect(unsigned.tags.find((tag) => tag[0] === 'summary')?.[1]).not.toContain('https://bfire.org/')
  })

  it('rejects a listing URL when the pubkey is not 64-character hex', () => {
    expect(() => listingItemUrl('npub1nothex', baseDraft.d)).toThrow(/64-character hex pubkey/)
    expect(() => listingPublicPath('abc', baseDraft.d)).toThrow(/64-character hex pubkey/)
  })

  it('encodes the d tag in the public path', () => {
    expect(listingPublicPath(pubkey.toUpperCase(), 'film camera/1')).toBe(
      `/l/${pubkey}/${encodeURIComponent('film camera/1')}`,
    )
  })

  it('strips the auto-appended footer from the parsed listing description', () => {
    const event = buildListingEvent(baseDraft, secretHex)
    const listing = listingFromEvent(event, false)
    const url = listingItemUrl(pubkey, baseDraft.d)

    expect(event.content).toContain(url)
    expect(listing?.description).toBe(baseDraft.description)
    expect(listing?.description).not.toContain('Trade on ₿Fire:')
    expect(listing?.summary).toBe(baseDraft.summary)
  })

  it('strips both new /l/ footers and legacy /item/ naddr footers', () => {
    const naddr = listingNaddrFor(pubkey, baseDraft.d)
    const legacy = `Works well\n\nTrade on ₿Fire: https://bfire.org/item/${naddr}`
    const current = `Works well\n\nTrade on ₿Fire: ${listingItemUrl(pubkey, baseDraft.d)}`

    expect(stripListingTradeFooter(legacy)).toBe('Works well')
    expect(stripListingTradeFooter(current)).toBe('Works well')
    expect(stripListingTradeFooter(`${legacy}\n\nTrade on ₿Fire: ${listingItemUrl(pubkey, baseDraft.d)}`)).toBe(
      'Works well',
    )
    expect(listingFromEvent({ ...buildListingEvent(baseDraft, secretHex), content: legacy }, false)?.description).toBe(
      'Works well',
    )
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
    const url = listingItemUrl(pubkey, baseDraft.d)

    expect(footerCount(edited.content, url)).toBe(1)
    expect(edited.tags.filter((tag) => tag[0] === 'r' && tag[1] === url)).toHaveLength(1)
    expect(listingFromEvent({ ...event, content: edited.content, tags: edited.tags }, false)?.description).toBe(
      baseDraft.description,
    )
  })

  it('replaces a legacy /item/ footer and r tag when an existing listing is edited', () => {
    const naddr = listingNaddrFor(pubkey, baseDraft.d)
    const legacyUrl = `https://bfire.org/item/${naddr}`
    const event = buildListingEvent(baseDraft, secretHex)
    const legacyEvent = {
      ...event,
      content: withListingTradeFooter(baseDraft.description, legacyUrl),
      tags: [...event.tags.filter((tag) => tag[0] !== 'r'), ['r', legacyUrl]],
    }
    const listing = listingFromEvent(legacyEvent, false)!
    const republished = unsignedListingEvent(
      { ...baseDraft, description: listing.description, summary: listing.summary },
      pubkey,
    )
    const url = listingItemUrl(pubkey, baseDraft.d)

    expect(listing.description).toBe(baseDraft.description)
    expect(footerCount(republished.content, url)).toBe(1)
    expect(republished.content).not.toContain('/item/')
    expect(republished.tags.filter((tag) => tag[0] === 'r')).toEqual([['r', url]])
  })

  it('keeps a single footer when the user description is empty or multi-paragraph', () => {
    const empty = unsignedListingEvent({ ...baseDraft, description: '', summary: 'Film camera' }, pubkey)
    const emptyUrl = listingItemUrl(pubkey, baseDraft.d)
    expect(empty.content).toBe(`Trade on ₿Fire: ${emptyUrl}`)
    expect(listingFromEvent({ ...buildListingEvent({ ...baseDraft, description: '' }, secretHex) }, false)?.description).toBe(
      '',
    )

    const multi = 'First paragraph about the camera.\n\nSecond paragraph with the shutter count.'
    const multiEvent = buildListingEvent({ ...baseDraft, description: multi }, secretHex)
    const parsed = listingFromEvent(multiEvent, false)
    expect(parsed?.description).toBe(multi)
    expect(footerCount(multiEvent.content, listingItemUrl(pubkey, baseDraft.d))).toBe(1)

    const republished = unsignedListingEvent({ ...baseDraft, description: parsed!.description }, pubkey)
    expect(footerCount(republished.content, listingItemUrl(pubkey, baseDraft.d))).toBe(1)
    expect(republished.content.startsWith(multi)).toBe(true)
  })

  it('does not duplicate the r tag when a listing status event is rebuilt', () => {
    const listing = listingFromEvent(buildListingEvent(baseDraft, secretHex), false)!
    const sold = unsignedListingStatusEvent(listing, 'sold')
    const url = listingItemUrl(pubkey, baseDraft.d)
    expect(sold.tags.filter((tag) => tag[0] === 'r' && tag[1] === url)).toHaveLength(1)
    expect(footerCount(sold.content, url)).toBe(1)
  })

  it('rewrites a legacy /item/ r tag when a status event is rebuilt', () => {
    const listing = listingFromEvent(buildListingEvent(baseDraft, secretHex), false)!
    const legacyUrl = `https://bfire.org/item/${listing.naddr}`
    const sold = unsignedListingStatusEvent(
      {
        ...listing,
        event: {
          ...listing.event,
          tags: [...listing.event.tags.filter((tag) => tag[0] !== 'r'), ['r', legacyUrl]],
        },
      },
      'sold',
    )
    const url = listingItemUrl(pubkey, baseDraft.d)
    expect(sold.tags.filter((tag) => tag[0] === 'r')).toEqual([['r', url]])
    expect(sold.content).not.toContain('/item/')
  })

  it('builds in-app share paths from pubkey and d tag, and still parses legacy naddr links', () => {
    const listing = listingFromEvent(buildListingEvent(baseDraft, secretHex), false)!
    expect(listingSharePath(listing)).toBe(`/l/${pubkey}/${encodeURIComponent(listing.d)}`)
    expect(listingIdFromShareInput(`https://bfire.org/l/${pubkey}/${listing.d}`)).toBe(`${pubkey}:${listing.d}`)
    expect(listingPathFromShareInput(`https://bfire.org/l/${pubkey}/${listing.d}`)).toBe(listingSharePath(listing))
    expect(listingIdFromShareInput(`https://bfire.org/item/${listing.naddr}`)).toBe(listing.naddr)
    expect(listingPathFromShareInput(`https://bfire.org/item/${listing.naddr}`)).toBe(
      `/item/${encodeURIComponent(listing.naddr)}`,
    )
  })
})

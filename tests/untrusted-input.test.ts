/**
 * @vitest-environment jsdom
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { finalizeEvent, generateSecretKey, getPublicKey } from 'nostr-tools/pure'
import { createSeal, createWrap } from 'nostr-tools/nip59'
import { bytesToHex } from '../src/lib/bytes'
import { bolt11AmountMsats } from '../src/lib/bolt11'
import { popupText } from '../src/components/MeetupMap'
import { openSignerAuthUrl } from '../src/nostr/auth'
import { invoiceFromLightningAddress } from '../src/ark/swap'
import { assertSafeDeadline, assertSafeLiveTerms, assertSettleableSplit } from '../src/ark/liveTerms'
import { buildListingEvent, listingFromEvent, type ListingDraft } from '../src/protocol/listing'
import { offerTargetsSession } from '../src/protocol/settlementPolicy'
import { unwrapTradePayloadWithSecret } from '../src/nostr/messages'
import { listingImages } from '../src/protocol/listing'

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

const draft: ListingDraft = {
  title: 'Bike',
  summary: 'Bike',
  description: 'A bike',
  priceSats: 10_000,
  geohash: '9q8yyk',
  location: 'SF',
  bondRatio: 1,
  timeoutSec: 48 * 60 * 60,
  forfeit: 'opensats@npub.cash',
  expirationHours: 24,
  image: '/listings/bike.svg',
  category: 'goods',
}

function listingWith(tags: Record<string, string[]>) {
  const secret = generateSecretKey()
  const event = buildListingEvent(draft, bytesToHex(secret))
  return listingFromEvent(
    finalizeEvent(
      { ...event, tags: event.tags.map((tag) => (tags[tag[0]!] ? [tag[0]!, ...tags[tag[0]!]!] : tag)) },
      secret,
    ),
  )
}

describe('listings from public relays', () => {
  it('shows a hostile title as text on the map', () => {
    const node = popupText('<img src=x onerror=alert(1)>Bike')
    expect(node.childElementCount).toBe(0)
    expect(node.textContent).toBe('<img src=x onerror=alert(1)>Bike')
  })

  it('reads valid listings and keeps their images', () => {
    const listing = listingWith({})
    expect(listing?.priceSats).toBe(10_000)
    expect(listingImages(listing!)).toEqual(['/listings/bike.svg'])
  })

  it.each([
    ['a fiat price', { price: ['50', 'USD'] }],
    ['a fractional price', { price: ['0.5', 'sat'] }],
    ['a negative price', { price: ['-5', 'sat'] }],
    ['a zero deposit', { bond_ratio: ['0'] }],
    ['a negative deposit', { bond_ratio: ['-1'] }],
    ['a text deposit', { bond_ratio: ['free'] }],
    ['a zero timeout', { timeout_sec: ['0'] }],
  ])('drops a listing with %s', (_label, tags) => {
    expect(listingWith(tags as Record<string, string[]>)).toBeNull()
  })
})

describe('live terms before sats lock', () => {
  const listing = listingWith({})!

  it('accepts standard terms', () => {
    expect(() => assertSafeLiveTerms(listing)).not.toThrow()
  })

  it('refuses deposits the network cannot pay back', () => {
    // 1,000 sats at the trusted 25% tier is a 250 sat deposit. Dust is 330 sats.
    expect(() => assertSafeLiveTerms({ ...listing, priceSats: 1_000, bondRatio: 0.25 })).toThrow(/250 sat deposit/)
    expect(() => assertSafeLiveTerms({ ...listing, priceSats: 1_320, bondRatio: 0.25 })).not.toThrow()
  })

  it('pauses live Bitcoin offers while their escrow roles are reversed', () => {
    expect(() => assertSafeLiveTerms({ ...listing, market: 'btc', bondRatio: 0.15 })).toThrow(/paused/)
  })

  it('refuses token deposits and short deadlines', () => {
    expect(() => assertSafeLiveTerms({ ...listing, priceSats: 1_000_000, bondRatio: 0.01 })).toThrow(/deposit between/)
    expect(() => assertSafeLiveTerms({ ...listing, timeoutSec: 600 })).toThrow(/24 hours/)
  })

  it('refuses a deadline that a false accept time moved', () => {
    const now = 1_800_000_000
    expect(() => assertSafeDeadline(now + 48 * 3600, now)).not.toThrow()
    expect(() => assertSafeDeadline(now + 60, now)).toThrow()
    expect(() => assertSafeDeadline(now + 30 * 24 * 3600, now)).toThrow()
    expect(() => assertSafeDeadline(null, now)).toThrow()
  })

  it('allows only splits the settle transaction can build', () => {
    expect(() => assertSettleableSplit(listing, 15_000)).not.toThrow()
    expect(() => assertSettleableSplit(listing, 8_000)).not.toThrow()
    expect(() => assertSettleableSplit(listing, 0)).not.toThrow()
    expect(() => assertSettleableSplit(listing, 20_000)).toThrow()
  })
})

describe('first offers', () => {
  const session = { pubkey: 'aa'.repeat(32), tradePubkey: 'bb'.repeat(32) }

  it('accepts an offer for this seller and refuses anyone else’s listing or trade key', () => {
    expect(offerTargetsSession({ sellerTradePubkey: session.tradePubkey }, { pubkey: session.pubkey }, session)).toBe(true)
    expect(offerTargetsSession({}, { pubkey: session.pubkey }, session)).toBe(true)
    expect(offerTargetsSession({ sellerTradePubkey: 'cc'.repeat(32) }, { pubkey: session.pubkey }, session)).toBe(false)
    expect(offerTargetsSession({}, { pubkey: 'cc'.repeat(32) }, session)).toBe(false)
    expect(offerTargetsSession({}, undefined, session)).toBe(false)
  })
})

describe('private messages', () => {
  it('refuses a rumor whose id does not match its content', () => {
    const sender = generateSecretKey()
    const recipient = generateSecretKey()
    const rumor = {
      id: 'ab'.repeat(32),
      pubkey: getPublicKey(sender),
      kind: 14,
      created_at: 1,
      tags: [],
      content: '{}',
    }
    const wrap = createWrap(createSeal(rumor, sender, getPublicKey(recipient)), getPublicKey(recipient))
    expect(() => unwrapTradePayloadWithSecret(wrap, bytesToHex(recipient))).toThrow(/Rumor id/)
  })
})

describe('signer approval links', () => {
  it('opens https links only', () => {
    const open = vi.spyOn(window, 'open').mockReturnValue(null)
    openSignerAuthUrl('javascript:alert(document.cookie)')
    openSignerAuthUrl('http://signer.example/approve')
    openSignerAuthUrl('not a url')
    expect(open).not.toHaveBeenCalled()
    openSignerAuthUrl('https://signer.example/approve')
    expect(open).toHaveBeenCalledOnce()
  })
})

describe('Lightning Address payouts', () => {
  function server(pr: string, callback = 'https://pay.example/cb') {
    vi.stubGlobal('fetch', async (input: RequestInfo | URL) =>
      Response.json(String(input).includes('.well-known') ? { callback, minSendable: 1, maxSendable: 1e12 } : { pr }),
    )
  }

  it('reads exact invoice amounts', () => {
    expect(bolt11AmountMsats('lnbc10u1abc')).toBe(1_000_000n)
    expect(bolt11AmountMsats('lnbc2500n1abc')).toBe(250_000n)
    expect(bolt11AmountMsats('lnbc1abc')).toBeNull()
    expect(bolt11AmountMsats('lnbc1p1abc')).toBeNull()
  })

  it('returns an invoice for the requested amount', async () => {
    server('lnbc10u1abc')
    await expect(invoiceFromLightningAddress('a@pay.example', 1_000)).resolves.toBe('lnbc10u1abc')
  })

  it('refuses an inflated invoice, an amountless invoice, and an http callback', async () => {
    server('lnbc4m1abc')
    await expect(invoiceFromLightningAddress('a@pay.example', 1_000)).rejects.toThrow(/different amount/)
    server('lnbc1abc')
    await expect(invoiceFromLightningAddress('a@pay.example', 1_000)).rejects.toThrow(/different amount/)
    server('lnbc10u1abc', 'http://pay.example/cb')
    await expect(invoiceFromLightningAddress('a@pay.example', 1_000)).rejects.toThrow(/https/)
  })

  it('does not call /api/lnurlp when the Lightning Address host allows a direct fetch', async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL) =>
      Response.json(String(input).includes('.well-known') ? { callback: 'https://pay.example/cb', minSendable: 1, maxSendable: 1e12 } : { pr: 'lnbc10u1abc' }),
    )
    vi.stubGlobal('fetch', fetchMock)
    await expect(invoiceFromLightningAddress('a@pay.example', 1_000)).resolves.toBe('lnbc10u1abc')
    expect(fetchMock.mock.calls.some(([input]) => String(input).includes('/api/lnurlp'))).toBe(false)
  })
})

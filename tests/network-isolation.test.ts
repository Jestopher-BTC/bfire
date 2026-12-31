import { describe, expect, it } from 'vitest'
import { finalizeEvent, generateSecretKey, getPublicKey } from 'nostr-tools/pure'
import type { Event as NostrEvent } from 'nostr-tools'
import { bytesToHex } from '../src/lib/bytes'
import { unsignedListingForPublish } from '../src/lib/v03ListingPublish'
import { listingFromEvent, unsignedListingEvent, type ListingDraft } from '../src/protocol/listing'
import { attachV03ListingTags } from '../src/protocol/v03/listingWrite'
import { OPERATOR_PINS } from '../src/ark/bondEscrow1/pins'
import { BFIRE_MAINTAINERS_FORFEIT_ARK } from '../src/protocol/constants'
import {
  TEST_NETWORK_LISTING_MESSAGE,
  listingAcceptedOnNetwork,
  listingFeedTags,
  stampListingNetworkTags,
  tradeEnvelopeAcceptedOnNetwork,
  v03MessageAcceptedOnNetwork,
} from '../src/protocol/networkIsolation'
import { wrapTradePayloadWithSecret, unwrapTradePayloadWithSecret } from '../src/nostr/messages'
import { buildEnvelope } from '../src/protocol/tradeReducer'
import type { Listing } from '../src/types'

const sellerSecret = generateSecretKey()
const sellerPubkey = getPublicKey(sellerSecret)
const arkSecretHex = bytesToHex(generateSecretKey())
const MAINNET_OPERATOR = OPERATOR_PINS.bitcoin[0]!.operator
const MUTINYNET_OPERATOR = OPERATOR_PINS.mutinynet[0]!.operator
const MUTINYNET_FALLBACK = OPERATOR_PINS.mutinynet[0]!.fallback
const RELAYS = ['wss://relay.example']
const COIN_LIFE_SEC = 7 * 24 * 60 * 60

function draft(overrides: Partial<ListingDraft> = {}): ListingDraft {
  return {
    d: 'iso-camera',
    title: 'Film camera',
    summary: 'Works well',
    description: 'Works well',
    priceSats: 42000,
    geohash: '9q8yy',
    location: 'San Francisco',
    bondRatio: 1,
    timeoutSec: 14 * 24 * 60 * 60,
    forfeit: 'bfire@ambosspay.com',
    expirationHours: 168,
    image: '/listings/camera.svg',
    category: 'goods',
    arkServer: MAINNET_OPERATOR,
    ...overrides,
  }
}

function sign(unsigned: ReturnType<typeof unsignedListingEvent>): NostrEvent {
  return finalizeEvent(unsigned, sellerSecret)
}

function parsed(event: NostrEvent): Listing {
  const listing = listingFromEvent(event, false)
  if (!listing) throw new Error('listing parser rejected the event')
  return listing
}

/** Legacy mainnet v0.2 listing: t=bfire, no network tag, mainnet operator, Lightning forfeit. */
function unmarkedMainnetV02(): NostrEvent {
  return sign(unsignedListingEvent(draft(), sellerPubkey))
}

function mutinynetMarkedV02(): NostrEvent {
  const unsigned = unsignedListingEvent(
    draft({
      d: 'iso-mutiny-v02',
      arkServer: MUTINYNET_OPERATOR,
      forfeit: MUTINYNET_FALLBACK,
    }),
    sellerPubkey,
  )
  return sign({
    ...unsigned,
    tags: stampListingNetworkTags(unsigned.tags, 'mutinynet'),
  })
}

/** Already on relays: v0.3 dual tags, still t=bfire, Mutinynet contract. */
function unmarkedV03MutinynetContract(): NostrEvent {
  const base = unsignedListingEvent(
    draft({
      d: 'iso-v03-contract',
      arkServer: MAINNET_OPERATOR,
      forfeit: 'bfire@ambosspay.com',
    }),
    sellerPubkey,
  )
  const tagged = attachV03ListingTags(base, {
    tradeKey: '11'.repeat(32),
    relays: RELAYS,
    priceSats: 42000,
    bondRatio: 1,
    coinLifetimeSec: COIN_LIFE_SEC,
    network: 'mutinynet',
  })
  return sign({
    ...tagged,
    tags: tagged.tags.filter((tag) => tag[0] !== 'network').map((tag) => (tag[0] === 't' && tag[1] === 'bfire-mutinynet' ? ['t', 'bfire'] : tag)),
  })
}

/** Already on relays: v0.2 tags only, tark1 forfeit, no network marker. */
function unmarkedTarkListing(): NostrEvent {
  return sign(
    unsignedListingEvent(
      draft({
        d: 'iso-tark',
        arkServer: MUTINYNET_OPERATOR,
        forfeit: MUTINYNET_FALLBACK,
      }),
      sellerPubkey,
    ),
  )
}

function mainnetTradeEnvelope() {
  return buildEnvelope({
    type: 'trade.offer',
    tradeId: 'trade_mainnet_1',
    seq: 1,
    lamport: 1,
    prev: null,
    ackSeq: 0,
    termsHash: 'ab'.repeat(32),
    body: { listing: { d: 'iso-camera' } },
  })
}

describe('network isolation: listings', () => {
  it('keeps an unmarked v0.2 mainnet listing accepted on mainnet', () => {
    const event = unmarkedMainnetV02()
    expect(event.tags.some((tag) => tag[0] === 't' && tag[1] === 'bfire')).toBe(true)
    expect(event.tags.some((tag) => tag[0] === 'network')).toBe(false)
    expect(listingAcceptedOnNetwork(parsed(event), 'bitcoin')).toBe(true)
    expect(listingAcceptedOnNetwork(event, 'bitcoin')).toBe(true)
  })

  it('rejects a Mutinynet-marked listing on mainnet', () => {
    const event = mutinynetMarkedV02()
    expect(event.tags.some((tag) => tag[0] === 't' && tag[1] === 'bfire-mutinynet')).toBe(true)
    expect(event.tags.some((tag) => tag[0] === 't' && tag[1] === 'bfire')).toBe(false)
    expect(event.tags.some((tag) => tag[0] === 'network' && tag[1] === 'mutinynet')).toBe(true)
    expect(listingAcceptedOnNetwork(parsed(event), 'bitcoin')).toBe(false)
    expect(listingAcceptedOnNetwork(event, 'bitcoin')).toBe(false)
  })

  it('rejects an unmarked v0.3 listing with a Mutinynet contract on mainnet', () => {
    const event = unmarkedV03MutinynetContract()
    expect(event.tags.some((tag) => tag[0] === 't' && tag[1] === 'bfire')).toBe(true)
    expect(event.tags.some((tag) => tag[0] === 'network')).toBe(false)
    expect(listingAcceptedOnNetwork(parsed(event), 'bitcoin')).toBe(false)
  })

  it('rejects an unmarked listing with a tark forfeit or Mutinynet ark server on mainnet', () => {
    const event = unmarkedTarkListing()
    expect(event.tags.find((tag) => tag[0] === 'forfeit')?.[1]?.startsWith('tark1')).toBe(true)
    expect(listingAcceptedOnNetwork(parsed(event), 'bitcoin')).toBe(false)
  })

  it('accepts a Mutinynet-marked listing on Mutinynet and rejects an unmarked mainnet listing there', () => {
    expect(listingAcceptedOnNetwork(parsed(mutinynetMarkedV02()), 'mutinynet')).toBe(true)
    expect(listingAcceptedOnNetwork(parsed(unmarkedV03MutinynetContract()), 'mutinynet')).toBe(true)
    expect(listingAcceptedOnNetwork(parsed(unmarkedTarkListing()), 'mutinynet')).toBe(true)
    expect(listingAcceptedOnNetwork(parsed(unmarkedMainnetV02()), 'mutinynet')).toBe(false)
  })

  it('publishes Mutinynet listings with a backward-safe t tag and network marker', () => {
    const unsigned = unsignedListingForPublish(
      draft({
        d: 'iso-publish-mutiny',
        arkServer: MUTINYNET_OPERATOR,
        forfeit: MUTINYNET_FALLBACK,
      }),
      sellerPubkey,
      {
        v03: true,
        relays: RELAYS,
        network: 'mutinynet',
        arkSecretHex,
        coinLifetimeSec: COIN_LIFE_SEC,
      },
    )
    expect(unsigned.tags.some((tag) => tag[0] === 't' && tag[1] === 'bfire')).toBe(false)
    expect(unsigned.tags.some((tag) => tag[0] === 't' && tag[1] === 'bfire-mutinynet')).toBe(true)
    expect(unsigned.tags.some((tag) => tag[0] === 'network' && tag[1] === 'mutinynet')).toBe(true)
    expect(listingFeedTags('bitcoin')).toEqual(['bfire'])
    expect(listingFeedTags('mutinynet')).toEqual(['bfire', 'bfire-mutinynet'])
  })

  it('still publishes mainnet listings with t=bfire and no required network tag', () => {
    const unsigned = unsignedListingEvent(draft(), sellerPubkey)
    expect(unsigned.tags.some((tag) => tag[0] === 't' && tag[1] === 'bfire')).toBe(true)
    expect(unsigned.tags.some((tag) => tag[0] === 'network')).toBe(false)
  })

  it('names the share-link block for a test-network listing', () => {
    expect(TEST_NETWORK_LISTING_MESSAGE).toBe('This is a test-network listing')
  })

  it('still accepts a mainnet listing whose forfeit is the pinned ark1 address', () => {
    const event = sign(
      unsignedListingEvent(draft({ forfeit: BFIRE_MAINTAINERS_FORFEIT_ARK, d: 'iso-ark1' }), sellerPubkey),
    )
    expect(listingAcceptedOnNetwork(parsed(event), 'bitcoin')).toBe(true)
  })
})

describe('network isolation: trades', () => {
  it('keeps an unmarked v0.2 mainnet trade envelope accepted on mainnet', () => {
    const envelope = mainnetTradeEnvelope()
    expect('network' in envelope).toBe(false)
    expect(tradeEnvelopeAcceptedOnNetwork(envelope, parsed(unmarkedMainnetV02()), 'bitcoin')).toBe(true)
  })

  it('rejects a Mutinynet-marked trade and a trade on a Mutinynet listing on mainnet', () => {
    const marked = { ...mainnetTradeEnvelope(), network: 'mutinynet' }
    expect(tradeEnvelopeAcceptedOnNetwork(marked, parsed(unmarkedMainnetV02()), 'bitcoin')).toBe(false)
    expect(tradeEnvelopeAcceptedOnNetwork(mainnetTradeEnvelope(), parsed(unmarkedTarkListing()), 'bitcoin')).toBe(false)
    expect(tradeEnvelopeAcceptedOnNetwork(mainnetTradeEnvelope(), parsed(unmarkedV03MutinynetContract()), 'bitcoin')).toBe(
      false,
    )
  })

  it('accepts a Mutinynet trade on Mutinynet and rejects an unmarked mainnet trade there', () => {
    const marked = { ...mainnetTradeEnvelope(), network: 'mutinynet' }
    expect(tradeEnvelopeAcceptedOnNetwork(marked, parsed(mutinynetMarkedV02()), 'mutinynet')).toBe(true)
    expect(tradeEnvelopeAcceptedOnNetwork(mainnetTradeEnvelope(), parsed(unmarkedTarkListing()), 'mutinynet')).toBe(true)
    expect(tradeEnvelopeAcceptedOnNetwork(mainnetTradeEnvelope(), parsed(unmarkedMainnetV02()), 'mutinynet')).toBe(false)
  })

  it('does not change the wrapped v0.2 mainnet rumor payload', () => {
    const sender = generateSecretKey()
    const recipient = generateSecretKey()
    const envelope = mainnetTradeEnvelope()
    const wrap = wrapTradePayloadWithSecret(bytesToHex(sender), getPublicKey(recipient), envelope, 1_700_000_000)
    const opened = unwrapTradePayloadWithSecret(wrap, bytesToHex(recipient))
    expect(opened.payload).toEqual(envelope)
    expect('network' in opened.payload).toBe(false)
  })

  it('rejects a v0.3 offer whose contract network is Mutinynet on mainnet, and the reverse on Mutinynet', () => {
    const mutinynetOffer = {
      bf: '0.3',
      type: 'offer',
      body: { params: { network: 'mutinynet', operator: MUTINYNET_OPERATOR } },
    }
    const mainnetOffer = {
      bf: '0.3',
      type: 'offer',
      body: { params: { network: 'bitcoin', operator: MAINNET_OPERATOR } },
    }
    expect(v03MessageAcceptedOnNetwork(mutinynetOffer, 'bitcoin')).toBe(false)
    expect(v03MessageAcceptedOnNetwork(mainnetOffer, 'bitcoin')).toBe(true)
    expect(v03MessageAcceptedOnNetwork(mutinynetOffer, 'mutinynet')).toBe(true)
    expect(v03MessageAcceptedOnNetwork(mainnetOffer, 'mutinynet')).toBe(false)
    expect(v03MessageAcceptedOnNetwork({ bf: '0.3', type: 'chat', body: {} }, 'bitcoin')).toBe(true)
  })
})

import { describe, expect, it } from 'vitest'
import { finalizeEvent, generateSecretKey, getPublicKey } from 'nostr-tools/pure'
import { bytesToHex } from '../../src/lib/bytes'
import { deskListingKey, unsignedListingForPublish } from '../../src/lib/v03ListingPublish'
import {
  coinLifetimeSec,
  longestCoinLifetimeSec,
  OFFER_SLACK_SEC,
  offerDeadlineError,
  readWalletCoinLifetimeSec,
  v03WindowSec,
} from '../../src/ark/bondEscrow1/coinLifetime'
import { CHAT_EXT, DELIVERY_EXT } from '../../src/protocol/v03/ext'
import { EXPIRY_MARGIN_SEC } from '../../src/ark/bondEscrow1/terms'
import { v03TradesEnabled } from '../../src/lib/v03Trades'
import { bondListingParams, bondListingParamsError } from '../../src/ark/bondEscrow1/listingParams'
import { OPERATOR_PINS } from '../../src/ark/bondEscrow1/pins'
import { DUST_SATS } from '../../src/ark/bondEscrow1/terms'
import {
  listingFromEvent,
  unsignedListingEvent,
  unsignedListingRestockEvent,
  unsignedListingStatusEvent,
} from '../../src/protocol/listing'
import { PROTOCOL_VERSION } from '../../src/protocol/constants'
import { readV03Listing } from '../../src/protocol/v03/listing'
import {
  attachV03ListingTags,
  unsignedRelistListingEvent,
  v03ListingRelays,
} from '../../src/protocol/v03/listingWrite'
import { MAX_LISTING_LIFE_SEC } from '../../src/protocol/v03/listing'
import { applyLocalAction, createOfferTrade, offerBodyFor } from '../../src/protocol/tradeRuntime'
import { bondAmounts } from '../../src/protocol/payoff'
import type { ListingDraft } from '../../src/protocol/listing'
import type { StoredTrade } from '../../src/types'

const sellerSecret = generateSecretKey()
const sellerSecretHex = bytesToHex(sellerSecret)
const sellerPubkey = getPublicKey(sellerSecret)
const tradeSecret = generateSecretKey()
const tradeKey = getPublicKey(tradeSecret)
const arkSecretHex = bytesToHex(generateSecretKey())
const listingKey = deskListingKey(arkSecretHex, 'package5-camera')
const SEVEN_DAY_LIFE = 7 * 24 * 60 * 60
const LONG_LIFE = 40 * 24 * 60 * 60
const RELAYS = ['wss://relay.example', 'wss://nos.example', 'wss://relay.example', 'wss://extra.example', 'wss://fourth.example']

const draft: ListingDraft = {
  d: 'package5-camera',
  title: 'Package 5 camera',
  summary: 'Works well',
  description: 'A dual-tagged listing',
  priceSats: 42000,
  geohash: '9q8yy',
  location: 'San Francisco',
  bondRatio: 1,
  timeoutSec: 14 * 24 * 60 * 60,
  forfeit: 'opensats@npub.cash',
  expirationHours: 24,
  image: '/listings/camera.svg',
  category: 'goods',
  tradePubkey: tradeKey,
  restock: true,
}

function sign(unsigned: ReturnType<typeof unsignedListingEvent>) {
  return finalizeEvent(unsigned, sellerSecret)
}

function v02Listing() {
  return sign(unsignedListingEvent(draft, sellerPubkey))
}

function dualListing(coinLifetimeSec = SEVEN_DAY_LIFE) {
  return sign(unsignedListingForPublish(draft, sellerPubkey, {
    v03: true,
    relays: RELAYS,
    network: 'mutinynet',
    arkSecretHex,
    coinLifetimeSec,
  }))
}

const v03Input = (coinLifetimeSec = SEVEN_DAY_LIFE) => ({
  tradeKey: listingKey,
  relays: RELAYS,
  priceSats: draft.priceSats,
  bondRatio: 1,
  coinLifetimeSec,
  network: 'mutinynet' as const,
})

function parsed(event: ReturnType<typeof v02Listing>): NonNullable<ReturnType<typeof listingFromEvent>> {
  const listing = listingFromEvent(event, false)
  if (!listing) throw new Error('v0.2 parser rejected the listing')
  return listing
}

describe('package 5 listings', () => {
  it('keeps the v03Trades switch off by default', () => {
    expect(v03TradesEnabled()).toBe(false)
  })

  it('writes only v0.2 tags when the switch is off', () => {
    const unsigned = unsignedListingForPublish(draft, sellerPubkey, {
      v03: false,
      relays: RELAYS,
      arkSecretHex,
    })
    const baseline = unsignedListingEvent(draft, sellerPubkey)
    expect(unsigned.tags.some((tag) => tag[0] === 'bf')).toBe(false)
    expect(unsigned.tags.some((tag) => tag[0] === 'contract')).toBe(false)
    expect(unsigned.tags.some((tag) => tag[0] === 'relays')).toBe(false)
    expect(unsigned.tags.filter((tag) => tag[0] !== 'published_at' && tag[0] !== 'expiration' && tag[0] !== 'r')).toEqual(
      baseline.tags.filter((tag) => tag[0] !== 'published_at' && tag[0] !== 'expiration' && tag[0] !== 'r'),
    )
  })

  it('writes v0.3 tags beside the v0.2 tags when asked', () => {
    const event = dualListing()
    const now = event.created_at
    expect(event.tags.some((tag) => tag[0] === 'bond_ratio')).toBe(true)
    expect(event.tags.some((tag) => tag[0] === 'tp' && tag[1] === tradeKey)).toBe(true)
    expect(event.tags.some((tag) => tag[0] === 'restock' && tag[1] === '1')).toBe(true)
    expect(event.tags.find((tag) => tag[0] === 'bf')).toEqual(['bf', '0.3', listingKey])
    expect(event.tags.find((tag) => tag[0] === 'tp')?.[1]).toBe(tradeKey)
    expect(event.tags.find((tag) => tag[0] === 'ext')?.slice(1)).toEqual([CHAT_EXT, DELIVERY_EXT])
    expect(event.tags.find((tag) => tag[0] === 'relays')?.slice(1)).toEqual(v03ListingRelays(RELAYS))
    expect(v03ListingRelays(RELAYS)).toHaveLength(3)
    const v03 = readV03Listing(event, now)
    expect(v03?.tradeKey).toBe(listingKey)
    expect(v03?.tradeKey).not.toBe(tradeKey)
    expect(v03?.requiredExt).toEqual([CHAT_EXT, DELIVERY_EXT])
    expect(v03?.contracts[0]?.id).toBe('bond-escrow-arkade/1')
    const params = v03?.contracts[0]?.params
    expect(bondListingParamsError(params)).toBeNull()
    const bonds = bondAmounts(draft.priceSats, draft.bondRatio)
    expect(params).toMatchObject({
      network: 'mutinynet',
      operator: OPERATOR_PINS.mutinynet[0]!.operator,
      fallback: OPERATOR_PINS.mutinynet[0]!.fallback,
      buyerDeposit: bonds.buyerBond,
      sellerDeposit: bonds.sellerBond,
      window: SEVEN_DAY_LIFE - EXPIRY_MARGIN_SEC - OFFER_SLACK_SEC,
    })
    expect(params?.window).not.toBe(draft.timeoutSec)
  })

  it('uses a 7-day coin lifetime minus the 48-hour margin and one day, and caps a long lifetime at 14 days', () => {
    const created = 1_800_000_000
    const sevenDay = { createdAt: created, expiresAt: created + SEVEN_DAY_LIFE }
    const longLived = { createdAt: created, expiresAt: created + LONG_LIFE }
    expect(coinLifetimeSec(sevenDay)).toBe(SEVEN_DAY_LIFE)
    expect(v03WindowSec(coinLifetimeSec(sevenDay))).toBe(SEVEN_DAY_LIFE - EXPIRY_MARGIN_SEC - OFFER_SLACK_SEC)
    expect(coinLifetimeSec(longLived)).toBe(LONG_LIFE)
    expect(v03WindowSec(coinLifetimeSec(longLived))).toBe(draft.timeoutSec)
    const short = readV03Listing(dualListing(coinLifetimeSec(sevenDay)!), Math.floor(Date.now() / 1000))
    const long = readV03Listing(dualListing(coinLifetimeSec(longLived)!), Math.floor(Date.now() / 1000))
    expect(short?.contracts[0]?.params.window).toBe(SEVEN_DAY_LIFE - EXPIRY_MARGIN_SEC - OFFER_SLACK_SEC)
    expect(long?.contracts[0]?.params.window).toBe(14 * 24 * 60 * 60)
  })

  it('reads the longest coin lifetime, and refuses a v0.3 listing when no coin has an expiry', async () => {
    // Change from a payment has the expiry of its old batch, so the newest coin can look short.
    const batch = { createdAt: 1_800_000_000, expiresAt: 1_800_000_000 + SEVEN_DAY_LIFE }
    const change = { createdAt: 1_800_500_000, expiresAt: batch.expiresAt }
    expect(longestCoinLifetimeSec([change, batch])).toBe(SEVEN_DAY_LIFE)
    expect(await readWalletCoinLifetimeSec({
      getVtxos: async () => [{ createdAt: new Date(1_800_000_000 * 1000) }],
    })).toBeNull()
    expect(() => unsignedListingForPublish(draft, sellerPubkey, {
      v03: true, relays: RELAYS, network: 'mutinynet', arkSecretHex,
    })).toThrow(/no coin with an expiry/)
  })

  it('leaves time for coins that are older than the offer', () => {
    // A buyer got coins, and makes an offer 20 hours later.
    const created = 1_800_000_000
    const offered = created + 20 * 60 * 60
    expect(offerDeadlineError(offered + v03WindowSec(SEVEN_DAY_LIFE)!, created + SEVEN_DAY_LIFE)).toBeNull()
  })

  it('tells the buyer when the offer deadline is longer than the coins will live', () => {
    const now = 1_800_000_000
    const deadline = now + 14 * 24 * 60 * 60
    const coinsLiveUntil = now + SEVEN_DAY_LIFE
    expect(offerDeadlineError(deadline, coinsLiveUntil)).toMatch(/Latest possible deadline/)
    expect(offerDeadlineError(now + SEVEN_DAY_LIFE - EXPIRY_MARGIN_SEC, coinsLiveUntil)).toBeNull()
    expect(offerDeadlineError(deadline, null)).toMatch(/does not show when these coins expire/)
  })

  it('lets the current v0.2 parser read a listing that carries both tag sets', () => {
    const v02 = parsed(v02Listing())
    const dual = parsed(dualListing())
    expect(dual.title).toBe(v02.title)
    expect(dual.priceSats).toBe(v02.priceSats)
    expect(dual.bondRatio).toBe(v02.bondRatio)
    expect(dual.timeoutSec).toBe(v02.timeoutSec)
    expect(dual.forfeit).toBe(v02.forfeit)
    expect(dual.restock).toBe(true)
    expect(dual.tradePubkey).toBe(tradeKey)
    expect(dual.status).toBe('active')
    expect(dual.d).toBe(v02.d)
    expect(dual.category).toBe('goods')
  })

  it('requires a valid expiration on a v0.3 listing', () => {
    const unsigned = unsignedListingEvent(draft, sellerPubkey)
    const without = { ...unsigned, tags: unsigned.tags.filter((tag) => tag[0] !== 'expiration') }
    expect(() => attachV03ListingTags(without, v03Input())).toThrow(/expiration/)
    const event = dualListing()
    expect(readV03Listing(event, event.created_at)).not.toBeNull()
    expect(readV03Listing({ ...event, tags: event.tags.filter((tag) => tag[0] !== 'expiration') }, event.created_at)).toBeNull()
    expect(listingFromEvent({ ...event, tags: event.tags.map((tag) => tag[0] === 'expiration' ? ['expiration', String(event.created_at - 1)] : tag) }, false)).toBeNull()
    expect(readV03Listing(event, Number(event.tags.find((tag) => tag[0] === 'expiration')![1]))).toBeNull()
  })

  it('caps a v0.3 listing at 30 days and keeps at most 3 relays', () => {
    const unsigned = unsignedListingEvent({ ...draft, expirationHours: 24 * 40 }, sellerPubkey)
    const attached = attachV03ListingTags(unsigned, v03Input())
    const expiration = Number(attached.tags.find((tag) => tag[0] === 'expiration')![1])
    expect(expiration).toBe(attached.created_at + MAX_LISTING_LIFE_SEC)
    expect(attached.tags.find((tag) => tag[0] === 'relays')!.length - 1).toBe(3)
  })

  it('does not write v0.3 tags on a Bitcoin listing', () => {
    const btc = unsignedListingEvent({ ...draft, market: 'btc', category: 'btc' }, sellerPubkey)
    const attached = attachV03ListingTags(btc, { ...v03Input(), bondRatio: 0.15, market: 'btc' })
    expect(attached.tags.some((tag) => tag[0] === 'bf')).toBe(false)
  })

  it('refuses listing params that are not a pinned pair or below dust', () => {
    expect(bondListingParamsError({
      ...bondListingParams({ network: 'mutinynet', buyerDeposit: 1000, sellerDeposit: 1000, window: 86400 }),
      fallback: OPERATOR_PINS.bitcoin[0]!.fallback,
    })).toBeTruthy()
    expect(() => bondListingParams({
      network: 'mutinynet', buyerDeposit: DUST_SATS - 1, sellerDeposit: 1000, window: 86400,
    })).toThrow(/deposit/)
  })

  it('relists with a new expiration and keeps status, restock and both tag sets', () => {
    const listing = parsed(dualListing())
    const pending = parsed(sign(unsignedListingStatusEvent(listing, 'pending', listing.event.created_at + 1)))
    const relisted = unsignedRelistListingEvent(pending, {
      now: pending.event.created_at + 10,
      attachV03: {
        ...v03Input(),
        priceSats: pending.priceSats,
        bondRatio: pending.bondRatio,
      },
    })
    expect(relisted.tags.find((tag) => tag[0] === 'bf')).toEqual(['bf', '0.3', listingKey])
    expect(relisted.tags.find((tag) => tag[0] === 'tp')?.[1]).toBe(tradeKey)
    expect(relisted.created_at).toBeGreaterThan(pending.event.created_at)
    expect(relisted.tags.find((tag) => tag[0] === 'd')?.[1]).toBe(pending.d)
    expect(relisted.tags.find((tag) => tag[0] === 'status')?.[1]).toBe('pending')
    expect(relisted.tags.some((tag) => tag[0] === 'restock' && tag[1] === '1')).toBe(true)
    expect(relisted.tags.some((tag) => tag[0] === 'bf')).toBe(true)
    expect(relisted.tags.some((tag) => tag[0] === 'bond_ratio')).toBe(true)
    const expiration = Number(relisted.tags.find((tag) => tag[0] === 'expiration')![1])
    expect(expiration).toBeGreaterThan(pending.expiration)
    const next = parsed(sign(relisted))
    expect(next.status).toBe('pending')
    expect(next.restock).toBe(true)
    expect(readV03Listing(next.event, relisted.created_at)).toBeNull()
  })

  it('keeps v0.3 tags when a dual-tagged listing changes status or restock', () => {
    const listing = parsed(dualListing())
    const sold = unsignedListingStatusEvent(listing, 'sold')
    expect(sold.tags.some((tag) => tag[0] === 'bf' && tag[1] === '0.3')).toBe(true)
    expect(sold.tags.some((tag) => tag[0] === 'contract')).toBe(true)
    const restockOff = unsignedListingRestockEvent(listing, false)
    expect(restockOff.tags.some((tag) => tag[0] === 'bf')).toBe(true)
    expect(restockOff.tags.some((tag) => tag[0] === 'restock')).toBe(false)
    expect(listingFromEvent(sign(restockOff), false)?.restock).toBe(false)
  })

  it('does not change an open v0.2 trade when the old listing is relisted', () => {
    const listing = parsed(dualListing())
    const buyerSecret = generateSecretKey()
    const buyerPubkey = getPublicKey(buyerSecret)
    const draftTrade = createOfferTrade({
      listing,
      tradeId: 'trade_package5',
      session: null,
      demo: false,
      userRole: 'buyer',
      actors: {
        buyerSecret: bytesToHex(buyerSecret),
        sellerSecret: sellerSecretHex,
        buyerPubkey,
        sellerPubkey: listing.pubkey,
        buyerArkSecret: bytesToHex(generateSecretKey()),
        sellerArkSecret: bytesToHex(generateSecretKey()),
        buyerArkPk: getPublicKey(generateSecretKey()),
        sellerArkPk: getPublicKey(generateSecretKey()),
        buyerTradePubkey: buyerPubkey,
        sellerTradePubkey: listing.tradePubkey || tradeKey,
        buyerTradeSecret: bytesToHex(buyerSecret),
        sellerTradeSecret: sellerSecretHex,
      },
      buyerLud16: 'buyer@wallet.com',
      sellerLud16: 'seller@strike.me',
    })
    const offered = applyLocalAction(draftTrade, null, 'buyer', 'trade.offer', offerBodyFor(draftTrade, null)).stored
    const snapshot = structuredClone(offered) as StoredTrade
    const relisted = parsed(sign(unsignedRelistListingEvent(listing, { now: listing.event.created_at + 5 })))
    expect(relisted.id).toBe(listing.id)
    expect(relisted.event.id).not.toBe(listing.event.id)
    expect(offered.trade.listing.event.id).toBe(snapshot.trade.listing.event.id)
    expect(offered.trade.stage).toBe(snapshot.trade.stage)
    expect(offered.trade.termsHash).toBe(snapshot.trade.termsHash)
    const continued = applyLocalAction(offered, null, 'seller', 'trade.accept', {}).stored
    expect(continued.trade.stage).not.toBe('idle')
    expect(continued.trade.listing.d).toBe(listing.d)
  })
})

describe('package 5 leaves v0.2 behavior unchanged', () => {
  it('keeps the live protocol version and the v0.2 listing writer', () => {
    expect(PROTOCOL_VERSION).toBe('0.2')
    const unsigned = unsignedListingEvent(draft, sellerPubkey)
    expect(unsigned.kind).toBe(30402)
    expect(unsigned.tags.some((tag) => tag[0] === 'bf')).toBe(false)
    expect(unsigned.tags.some((tag) => tag[0] === 'expiration')).toBe(true)
    expect(unsigned.tags.some((tag) => tag[0] === 't' && tag[1] === 'bfire')).toBe(true)
    const listing = listingFromEvent(sign(unsigned), false)
    expect(listing?.title).toBe(draft.title)
    expect(listing?.restock).toBe(true)
  })
})

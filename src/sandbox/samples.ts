import { finalizeEvent } from 'nostr-tools/pure'
import { hexToBytes } from '../lib/bytes'
import { listingFromEvent } from '../protocol/listing'
import type { BtcSide, FulfillmentKind, Listing, PaymentRail, PracticeScenarioId, ShippingRegion } from '../types'
import { DEFAULT_ARK_SERVER, DEFAULT_BTC_BOND_RATIO, DEFAULT_FORFEIT, DEFAULT_TIMEOUT_SEC, LISTING_KIND } from '../protocol/constants'
import { defaultVerifiedBeneficiary } from '../lib/forfeitRegistry'
import { BTC_MARKET_TAG, btcOfferTitle } from '../lib/btcOffers'

export interface PracticeScenario {
  id: PracticeScenarioId
  badge: string
  title: string
  summary: string
  defaultUserRole: 'buyer' | 'seller'
}

export const PRACTICE_SCENARIOS: PracticeScenario[] = [
  {
    id: 'reliable',
    badge: 'Reliable Trader',
    title: 'Leica M6 TTL, black chrome',
    summary: 'Practice scenario: the seller accepts, locks, and hands off cleanly.',
    defaultUserRole: 'buyer',
  },
  {
    id: 'address-changer',
    badge: 'Address Changer',
    title: 'Cinelli Vigorelli track frameset',
    summary: 'Practice scenario: the buyer changes the delivery address after lock.',
    defaultUserRole: 'seller',
  },
  {
    id: 'ghost',
    badge: 'No-Response (Ghost)',
    title: 'Akai GX-635D reel-to-reel',
    summary: 'Practice scenario: the seller locks a deposit, then stops responding.',
    defaultUserRole: 'buyer',
  },
  {
    id: 'last-minute',
    badge: 'Last-Minute Actor',
    title: 'HHKB Hybrid Type-S',
    summary: 'Practice scenario: the seller waits until the timer is nearly expired.',
    defaultUserRole: 'buyer',
  },
  {
    id: 'refund-50',
    badge: '50% Refund Requester',
    title: 'Charcoal wool overcoat, 50',
    summary: 'Practice scenario: after lock, the seller proposes a 50/50 split.',
    defaultUserRole: 'buyer',
  },
  {
    id: 'gavin',
    badge: 'Practice with Gavin',
    title: 'Wagon wheel',
    summary: 'The guided first trade. Gavin plays the other person.',
    defaultUserRole: 'buyer',
  },
]

interface SampleSeed {
  secret: string
  d: string
  scenarioId: PracticeScenarioId
  scenarioBadge: string
  title: string
  summary: string
  description: string
  priceSats: number
  geohash: string
  location: string
  timeoutSec: number
  bondRatio: number
  category: string
  image: string
  fulfillment: FulfillmentKind
  shippingRegion?: ShippingRegion
  radiusKm?: number
}

const SEEDS: SampleSeed[] = [
  {
    secret: '11'.repeat(32),
    d: 'leica-m6',
    scenarioId: 'reliable',
    scenarioBadge: 'Reliable Trader',
    title: 'Leica M6 TTL, black chrome',
    summary: 'Practice scenario: the seller accepts, locks, and hands off cleanly.',
    description: 'Honest 0.72 finder, light brassing on the baseplate. Meetup in the Mission or insured ship.',
    priceSats: 1850000,
    geohash: '9q8yy',
    location: 'San Francisco',
    timeoutSec: DEFAULT_TIMEOUT_SEC,
    bondRatio: 1,
    category: 'cameras',
    image: '/listings/camera.svg',
    fulfillment: 'both',
    shippingRegion: 'us',
    radiusKm: 15,
  },
  {
    secret: '22'.repeat(32),
    d: 'cinelli-vigorelli',
    scenarioId: 'address-changer',
    scenarioBadge: 'Address Changer',
    title: 'Cinelli Vigorelli track frameset',
    summary: 'Practice scenario: the buyer changes the delivery address after lock.',
    description: 'Local pickup in Brooklyn. Frame is straight; paint has honest city miles.',
    priceSats: 420000,
    geohash: 'dr5ru',
    location: 'Brooklyn',
    timeoutSec: 86400,
    bondRatio: 1,
    category: 'bikes',
    image: '/listings/bike.svg',
    fulfillment: 'meetup',
    radiusKm: 5,
  },
  {
    secret: '33'.repeat(32),
    d: 'akai-gx',
    scenarioId: 'ghost',
    scenarioBadge: 'No-Response (Ghost)',
    title: 'Akai GX-635D reel-to-reel',
    summary: 'Practice scenario: the seller locks a deposit, then stops responding.',
    description: 'Plays 10.5 inch reels. Listen first, then confirm you got it.',
    priceSats: 260000,
    geohash: '9v6kp',
    location: 'Austin',
    timeoutSec: 180,
    bondRatio: 1,
    category: 'audio',
    image: '/listings/reel.svg',
    fulfillment: 'meetup',
    radiusKm: 15,
  },
  {
    secret: '44'.repeat(32),
    d: 'hhkb-hybrid',
    scenarioId: 'last-minute',
    scenarioBadge: 'Last-Minute Actor',
    title: 'HHKB Hybrid Type-S',
    summary: 'Practice scenario: the seller waits until the timer is nearly expired.',
    description: 'Ships from Lisbon. Practice countdown is accelerated so you can see the low-timer banner.',
    priceSats: 78000,
    geohash: 'eyckq',
    location: 'Lisbon',
    timeoutSec: 180,
    bondRatio: 1,
    category: 'electronics',
    image: '/listings/keyboard.svg',
    fulfillment: 'shipping',
    shippingRegion: 'eu',
  },
  {
    secret: '55'.repeat(32),
    d: 'wool-overcoat',
    scenarioId: 'refund-50',
    scenarioBadge: '50% Refund Requester',
    title: 'Charcoal wool overcoat, 50',
    summary: 'Practice scenario: after lock, the seller proposes a 50/50 split.',
    description: 'Meetup in Mitte. Your refundable deposit comes back when the coat changes hands.',
    priceSats: 95000,
    geohash: 'u33dc',
    location: 'Berlin',
    timeoutSec: 86400,
    bondRatio: 1,
    category: 'clothing',
    image: '/listings/coat.svg',
    fulfillment: 'both',
    shippingRegion: 'worldwide',
    radiusKm: 50,
  },
]

interface BtcSampleSeed {
  secret: string
  d: string
  side: BtcSide
  amountSats: number
  premiumPct: number
  rail: PaymentRail
  bondRatio: number
  location: string
  geohash?: string
  fiatMinUsd?: number
  fiatMaxUsd?: number
  summary: string
  description: string
}

const BTC_SEEDS: BtcSampleSeed[] = [
  {
    secret: '66'.repeat(32),
    d: 'btc-sell-zelle-austin',
    side: 'sell',
    amountSats: 5_000_000,
    premiumPct: 2.5,
    rail: 'zelle',
    bondRatio: DEFAULT_BTC_BOND_RATIO,
    location: 'Austin · Zelle',
    fiatMinUsd: 200,
    fiatMaxUsd: 800,
    summary: 'Selling 0.05 BTC for Zelle at a 2.5% premium. 15% refundable bond.',
    description:
      'Practice offer: seller wants Zelle after both deposits lock. Confirm in chat when the bank transfer lands, then finish the trade. Mutual cancel and partial refund still work.',
  },
  {
    secret: '77'.repeat(32),
    d: 'btc-buy-cashapp-brooklyn',
    side: 'buy',
    amountSats: 2_500_000,
    premiumPct: -1,
    rail: 'cashapp',
    bondRatio: 0.15,
    location: 'Brooklyn · Cash App',
    fiatMinUsd: 100,
    fiatMaxUsd: 400,
    summary: 'Buying 0.025 BTC with Cash App at 1% under spot. 15% bond.',
    description:
      'Practice offer: buyer pays Cash App after deposits lock. Take this offer if you want to sell BTC for Cash App.',
  },
  {
    secret: '88'.repeat(32),
    d: 'btc-sell-cash-sf',
    side: 'sell',
    amountSats: 1_000_000,
    premiumPct: 4,
    rail: 'cash',
    bondRatio: 0.25,
    location: 'San Francisco · Cash',
    geohash: '9q8yy',
    fiatMinUsd: 50,
    fiatMaxUsd: 150,
    summary: 'Selling 0.01 BTC for cash in person. 25% bond, public meetup.',
    description:
      'Practice offer: meet in a public place after both deposits lock. Keep the cash handoff in the trade chat.',
  },
]

export function sampleListingsForMode(sandbox: boolean): Listing[] {
  return sandbox ? [...sampleListings(), ...sampleBtcOffers()] : []
}

export function sampleBtcOffers(): Listing[] {
  const now = Math.floor(Date.now() / 1000)
  const beneficiary = defaultVerifiedBeneficiary()
  return BTC_SEEDS.map((seed) => {
    const title = btcOfferTitle(seed.side, seed.amountSats, seed.rail)
    const event = finalizeEvent(
      {
        kind: LISTING_KIND,
        created_at: now - 1800,
        content: seed.description,
        tags: [
          ['d', seed.d],
          ['title', title],
          ['summary', seed.summary],
          ['price', String(seed.amountSats), 'sat'],
          ['g', seed.geohash ?? ''],
          ['location', seed.location],
          ['status', 'active'],
          ['ark_server', DEFAULT_ARK_SERVER],
          ['bond_ratio', String(seed.bondRatio)],
          ['timeout_sec', '86400'],
          ['forfeit', DEFAULT_FORFEIT],
          ['forfeit_label', beneficiary.label],
          ['image', '/listings/btc.svg'],
          ['t', 'btc'],
          ['t', 'bfire'],
          ['t', BTC_MARKET_TAG],
          ['t', seed.rail],
          ['market', 'btc'],
          ['side', seed.side],
          ['rail', seed.rail],
          ['premium', String(seed.premiumPct)],
          ...(seed.fiatMinUsd != null ? [['fiat_min', String(seed.fiatMinUsd)]] : []),
          ...(seed.fiatMaxUsd != null ? [['fiat_max', String(seed.fiatMaxUsd)]] : []),
          ['fulfillment', 'digital'],
          ['published_at', String(now - 1800)],
          ['expiration', String(now + 60 * 60 * 24 * 14)],
          ['alt', `BFire BTC offer: ${title}`],
        ],
      },
      hexToBytes(seed.secret),
    )
    const listing = listingFromEvent(event, true)
    if (!listing) throw new Error('sample BTC offer failed')
    return listing
  })
}

const GAVIN_SEED: SampleSeed = {
  secret: '99'.repeat(32),
  d: 'gavin-wagon-wheel',
  scenarioId: 'gavin',
  scenarioBadge: 'Practice with Gavin',
  title: 'Wagon wheel',
  summary: 'The guided first trade. Gavin plays the other person.',
  description: 'Solid oak. One spoke is a little loose.',
  priceSats: 18_000,
  geohash: '9q8yy',
  location: 'By the fire',
  timeoutSec: DEFAULT_TIMEOUT_SEC,
  bondRatio: 1,
  category: 'goods',
  image: '/tutorial/item-wagon-wheel.webp',
  fulfillment: 'meetup',
  radiusKm: 15,
}

/** Used only by the tutorial. It never shows in the Market. */
export function gavinListing(): Listing {
  return sampleListingFrom(GAVIN_SEED)
}

export function sampleListings(): Listing[] {
  return SEEDS.map(sampleListingFrom)
}

function sampleListingFrom(seed: SampleSeed): Listing {
  const now = Math.floor(Date.now() / 1000)
  const beneficiary = defaultVerifiedBeneficiary()
    const event = finalizeEvent(
      {
        kind: LISTING_KIND,
        created_at: now - 3600,
        content: seed.description,
        tags: [
          ['d', seed.d],
          ['title', seed.title],
          ['summary', seed.summary],
          ['price', String(seed.priceSats), 'sat'],
          ['g', seed.geohash],
          ['location', seed.location],
          ['status', 'active'],
          ['ark_server', DEFAULT_ARK_SERVER],
          ['bond_ratio', String(seed.bondRatio)],
          ['timeout_sec', String(seed.timeoutSec)],
          ['forfeit', DEFAULT_FORFEIT],
          ['forfeit_label', beneficiary.label],
          ['image', seed.image],
          ['t', seed.category],
          ['t', 'bfire'],
          ['fulfillment', seed.fulfillment],
          ...(seed.shippingRegion ? [['region', seed.shippingRegion]] : []),
          ...(seed.radiusKm ? [['radius', String(seed.radiusKm)]] : []),
          ['scenario', seed.scenarioId],
          ['scenario_badge', seed.scenarioBadge],
          ['published_at', String(now - 3600)],
          ['expiration', String(now + 60 * 60 * 24 * 14)],
          ['alt', `BFire practice scenario: ${seed.scenarioBadge}`],
        ],
      },
      hexToBytes(seed.secret),
    )
    const listing = listingFromEvent(event, true)
    if (!listing) throw new Error('sample listing failed')
    return listing
}

export function sampleSecretFor(listing: Listing): string | undefined {
  return [...SEEDS, GAVIN_SEED].find((s) => s.d === listing.d)?.secret ?? BTC_SEEDS.find((s) => s.d === listing.d)?.secret
}

export function practiceScenarioFor(listing: Pick<Listing, 'd' | 'scenarioId' | 'sample'>): PracticeScenario | undefined {
  if (listing.scenarioId) return PRACTICE_SCENARIOS.find((item) => item.id === listing.scenarioId)
  const seed = SEEDS.find((item) => item.d === listing.d)
  return seed ? PRACTICE_SCENARIOS.find((item) => item.id === seed.scenarioId) : undefined
}

export function defaultPracticeRole(listing: Listing): 'buyer' | 'seller' {
  if (listing.market === 'btc' || listing.category === 'btc') {
    return listing.btcSide === 'buy' ? 'seller' : 'buyer'
  }
  return practiceScenarioFor(listing)?.defaultUserRole ?? 'buyer'
}

const PRACTICE_FIXTURE_DS = new Set([
  ...SEEDS.map((seed) => seed.d),
  GAVIN_SEED.d,
  ...BTC_SEEDS.map((seed) => seed.d),
])

/** Built-in practice/demo listings. These stay off the live Market feed. */
export function isPracticeFixtureListing(
  listing: Pick<Listing, 'sample' | 'd' | 'scenarioId'>,
): boolean {
  if (listing.sample) return true
  if (listing.scenarioId && PRACTICE_SCENARIOS.some((item) => item.id === listing.scenarioId)) return true
  return PRACTICE_FIXTURE_DS.has(listing.d)
}

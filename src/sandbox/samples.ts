import { finalizeEvent } from 'nostr-tools/pure'
import { hexToBytes } from '../lib/bytes'
import { listingFromEvent } from '../protocol/listing'
import type { FulfillmentKind, Listing, PracticeScenarioId, ShippingRegion } from '../types'
import { DEFAULT_ARK_SERVER, DEFAULT_FORFEIT, LISTING_KIND } from '../protocol/constants'
import { defaultVerifiedBeneficiary } from '../lib/forfeitRegistry'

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
    timeoutSec: 172800,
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

export function sampleListingsForMode(sandbox: boolean): Listing[] {
  return sandbox ? sampleListings() : []
}

export function sampleListings(): Listing[] {
  const now = Math.floor(Date.now() / 1000)
  const beneficiary = defaultVerifiedBeneficiary()
  return SEEDS.map((seed) => {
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
  })
}

export function sampleSecretFor(listing: Listing): string | undefined {
  return SEEDS.find((s) => s.d === listing.d)?.secret
}

export function practiceScenarioFor(listing: Pick<Listing, 'd' | 'scenarioId' | 'sample'>): PracticeScenario | undefined {
  if (listing.scenarioId) return PRACTICE_SCENARIOS.find((item) => item.id === listing.scenarioId)
  const seed = SEEDS.find((item) => item.d === listing.d)
  return seed ? PRACTICE_SCENARIOS.find((item) => item.id === seed.scenarioId) : undefined
}

export function defaultPracticeRole(listing: Listing): 'buyer' | 'seller' {
  return practiceScenarioFor(listing)?.defaultUserRole ?? 'buyer'
}

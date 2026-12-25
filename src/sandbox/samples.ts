import { finalizeEvent } from 'nostr-tools/pure'
import { hexToBytes } from '../lib/bytes'
import { listingFromEvent } from '../protocol/listing'
import type { Listing } from '../types'
import { DEFAULT_ARK_SERVER, DEFAULT_FORFEIT, LISTING_KIND } from '../protocol/constants'

interface SampleSeed {
  secret: string
  d: string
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
}

const SEEDS: SampleSeed[] = [
  {
    secret: '11'.repeat(32),
    d: 'leica-m6',
    title: 'Leica M6 TTL, black chrome',
    summary: 'Film body, recently CLA’d, two lenses nearby.',
    description: 'Honest 0.72 finder, light brassing on the baseplate. Meetup in the Mission or insured ship.',
    priceSats: 1850000,
    geohash: '9q8yy',
    location: 'San Francisco',
    timeoutSec: 172800,
    bondRatio: 1,
    category: 'cameras',
    image: '/listings/camera.svg',
  },
  {
    secret: '22'.repeat(32),
    d: 'cinelli-vigorelli',
    title: 'Cinelli Vigorelli track frameset',
    summary: '55cm, Columbus steel, original fork.',
    description: 'Local pickup in Brooklyn. Frame is straight; paint has honest city miles.',
    priceSats: 420000,
    geohash: 'dr5ru',
    location: 'Brooklyn',
    timeoutSec: 86400,
    bondRatio: 1,
    category: 'bikes',
    image: '/listings/bike.svg',
  },
  {
    secret: '33'.repeat(32),
    d: 'akai-gx',
    title: 'Akai GX-635D reel-to-reel',
    summary: 'Serviced transport, glass heads.',
    description: 'Plays 10.5 inch reels. Listen first, then confirm you got it.',
    priceSats: 260000,
    geohash: '9v6kp',
    location: 'Austin',
    timeoutSec: 259200,
    bondRatio: 1,
    category: 'audio',
    image: '/listings/reel.svg',
  },
  {
    secret: '44'.repeat(32),
    d: 'hhkb-hybrid',
    title: 'HHKB Hybrid Type-S',
    summary: 'Blank keycaps, lightly used.',
    description: 'Ships from Lisbon. Timeout is three days so a late parcel can still settle.',
    priceSats: 78000,
    geohash: 'eyckq',
    location: 'Lisbon',
    timeoutSec: 259200,
    bondRatio: 1,
    category: 'electronics',
    image: '/listings/keyboard.svg',
  },
  {
    secret: '55'.repeat(32),
    d: 'wool-overcoat',
    title: 'Charcoal wool overcoat, 50',
    summary: 'Italian mill cloth, fully canvassed.',
    description: 'Meetup in Mitte. Your refundable deposit comes back when the coat changes hands.',
    priceSats: 95000,
    geohash: 'u33dc',
    location: 'Berlin',
    timeoutSec: 86400,
    bondRatio: 1,
    category: 'clothing',
    image: '/listings/coat.svg',
  },
  {
    secret: '66'.repeat(32),
    d: 'technics-1200',
    title: 'Technics SL-1200MK2 pair',
    summary: 'Matched platters, new styli.',
    description: 'Tokyo pickup. Buyer and seller each lock a refundable deposit.',
    priceSats: 640000,
    geohash: 'xn76u',
    location: 'Tokyo',
    timeoutSec: 172800,
    bondRatio: 1,
    category: 'audio',
    image: '/listings/deck.svg',
  },
]

export function sampleListingsForMode(sandbox: boolean): Listing[] {
  return sandbox ? sampleListings() : []
}

export function sampleListings(): Listing[] {
  const now = Math.floor(Date.now() / 1000)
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
          ['image', seed.image],
          ['t', seed.category],
          ['t', 'bfire'],
          ['published_at', String(now - 3600)],
          ['expiration', String(now + 60 * 60 * 24 * 14)],
          ['alt', `BFire sample listing: ${seed.title}`],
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

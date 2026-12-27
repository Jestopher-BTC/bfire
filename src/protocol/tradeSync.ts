import { naddrEncode } from 'nostr-tools/nip19'
import { LISTING_KIND, DEFAULT_ARK_SERVER, DEFAULT_BOND_RATIO, DEFAULT_FORFEIT, UNSTATED_TIMEOUT_SEC } from './constants'
import type { Listing, Role, StoredTrade } from '../types'

export interface TradeSyncListingMeta {
  d: string
  pubkey: string
  title: string
  summary: string
  description: string
  priceSats: number
  geohash: string
  location: string
  bondRatio: number
  timeoutSec: number
  forfeit: string
  forfeitAddress?: string
  forfeitLabel?: string
  expiration: number
  image: string
  images?: string[]
  category: string
  arkServer: string
  naddr: string
  fulfillment?: Listing['fulfillment']
  shippingRegion?: Listing['shippingRegion']
  customRegion?: string
  radiusKm?: number
  scenarioId?: Listing['scenarioId']
  scenarioBadge?: string
  reputationAttached?: boolean
  market?: Listing['market']
  btcSide?: Listing['btcSide']
  paymentRail?: Listing['paymentRail']
  premiumPct?: number
  fiatMinUsd?: number
  fiatMaxUsd?: number
}


function slimImage(image: string): string {
  if (!image) return '/listings/camera.svg'
  if (image.startsWith('data:') && image.length > 4000) return '/listings/camera.svg'
  return image
}

export function listingMetaFromListing(listing: Listing): TradeSyncListingMeta {
  return {
    d: listing.d,
    pubkey: listing.pubkey,
    title: listing.title,
    summary: listing.summary,
    description: listing.description,
    priceSats: listing.priceSats,
    geohash: listing.geohash,
    location: listing.location,
    bondRatio: listing.bondRatio,
    timeoutSec: listing.timeoutSec,
    forfeit: listing.forfeitAddress || listing.forfeit,
    forfeitAddress: listing.forfeitAddress || listing.forfeit,
    forfeitLabel: listing.forfeitLabel,
    expiration: listing.expiration,
    image: slimImage(listing.image),
    images: (listing.images?.length ? listing.images : listing.image ? [listing.image] : []).map(slimImage),
    category: listing.category,
    arkServer: listing.arkServer,
    naddr: listing.naddr,
    fulfillment: listing.fulfillment,
    shippingRegion: listing.shippingRegion,
    customRegion: listing.customRegion,
    radiusKm: listing.radiusKm,
    scenarioId: listing.scenarioId,
    scenarioBadge: listing.scenarioBadge,
    reputationAttached: listing.reputationAttached,
    market: listing.market,
    btcSide: listing.btcSide,
    paymentRail: listing.paymentRail,
    premiumPct: listing.premiumPct,
    fiatMinUsd: listing.fiatMinUsd,
    fiatMaxUsd: listing.fiatMaxUsd,
  }
}

export function listingFromTradeSync(meta: TradeSyncListingMeta, cached?: Listing | null): Listing {
  if (cached && cached.d === meta.d && cached.pubkey === meta.pubkey) {
    return {
      ...cached,
      title: cached.title || meta.title,
      priceSats: cached.priceSats || meta.priceSats,
    }
  }
  const images = (meta.images?.length ? meta.images : meta.image ? [meta.image] : []).map(slimImage)
  const image = images[0] ?? slimImage(meta.image)
  return {
    id: `${meta.pubkey}:${meta.d}`,
    d: meta.d,
    pubkey: meta.pubkey,
    title: meta.title,
    summary: meta.summary,
    description: meta.description,
    priceSats: meta.priceSats,
    geohash: meta.geohash,
    location: meta.location,
    status: 'active',
    arkServer: meta.arkServer || DEFAULT_ARK_SERVER,
    bondRatio: meta.bondRatio || DEFAULT_BOND_RATIO,
    timeoutSec: meta.timeoutSec || UNSTATED_TIMEOUT_SEC,
    forfeit: meta.forfeitAddress || meta.forfeit || DEFAULT_FORFEIT,
    forfeitAddress: meta.forfeitAddress || meta.forfeit || DEFAULT_FORFEIT,
    forfeitLabel: meta.forfeitLabel,
    expiration: meta.expiration,
    image,
    images,
    category: meta.category || 'goods',
    event: {
      id: '',
      pubkey: meta.pubkey,
      created_at: 0,
      kind: LISTING_KIND,
      tags: [
        ['d', meta.d],
        ['title', meta.title],
        ['price', String(meta.priceSats), 'sat'],
      ],
      content: meta.description,
      sig: '',
    },
    naddr:
      meta.naddr ||
      naddrEncode({
        identifier: meta.d,
        pubkey: meta.pubkey,
        kind: LISTING_KIND,
      }),
    sample: false,
    tradePubkey: cached?.tradePubkey,
    fulfillment: meta.fulfillment,
    shippingRegion: meta.shippingRegion,
    customRegion: meta.customRegion,
    radiusKm: meta.radiusKm,
    scenarioId: meta.scenarioId,
    scenarioBadge: meta.scenarioBadge,
    reputationAttached: meta.reputationAttached,
    market: meta.market,
    btcSide: meta.btcSide,
    paymentRail: meta.paymentRail,
    premiumPct: meta.premiumPct,
    fiatMinUsd: meta.fiatMinUsd,
    fiatMaxUsd: meta.fiatMaxUsd,
  }
}

export function roleForStoredTrade(
  stored: StoredTrade,
  identity?: string | { pubkey?: string | null; tradePubkey?: string | null } | null,
): Role {
  if (stored.demo) return stored.userRole
  const pubkey = typeof identity === 'string' ? identity : identity?.pubkey
  const tradePubkey = typeof identity === 'string' ? undefined : identity?.tradePubkey
  const sellerTrade = stored.sellerTradePubkey || stored.actors.sellerTradePubkey || stored.trade.sellerTradePubkey
  const buyerTrade = stored.buyerTradePubkey || stored.actors.buyerTradePubkey || stored.trade.buyerTradePubkey
  if (tradePubkey && sellerTrade === tradePubkey) return 'seller'
  if (tradePubkey && buyerTrade === tradePubkey) return 'buyer'
  if (pubkey && stored.actors.sellerPubkey === pubkey) return 'seller'
  if (pubkey && stored.actors.buyerPubkey === pubkey) return 'buyer'
  return stored.userRole
}


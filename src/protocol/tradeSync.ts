import { naddrEncode } from 'nostr-tools/nip19'
import { PROTOCOL_VERSION, LISTING_KIND, DEFAULT_ARK_SERVER, DEFAULT_BOND_RATIO, DEFAULT_FORFEIT, DEFAULT_TIMEOUT_SEC } from './constants'
import type { Listing, Role, StoredTrade, TradeStage, TradeState } from '../types'
import { computePayoff } from './payoff'
import { liveNow, wallNow } from '../lib/timers'

const CLOCK_SKEW_SEC = 5

export const TRADE_SYNC_TYPES = ['trade_offer', 'trade_update', 'trade_cancel'] as const
export type TradeSyncType = (typeof TRADE_SYNC_TYPES)[number]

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

export interface TradeSyncPayload {
  bf: typeof PROTOCOL_VERSION
  type: TradeSyncType
  tradeId: string
  listingD: string
  listingTitle: string
  priceSats: number
  buyerPubkey: string
  sellerPubkey: string
  buyerArkPubkey: string
  sellerArkPubkey: string
  buyerLud16: string
  sellerLud16: string
  state: TradeStage
  step: number
  updatedAt: number
  listing: TradeSyncListingMeta
  trade: TradeState
}

const HEX_PUBKEY = /^[0-9a-f]{64}$/i
const FINISHED_CANCEL = new Set<TradeStage>(['canceled', 'flake_swept'])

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
    timeoutSec: meta.timeoutSec || DEFAULT_TIMEOUT_SEC,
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

function slimTrade(trade: TradeState): TradeState {
  return {
    ...trade,
    listing: {
      ...trade.listing,
      image: slimImage(trade.listing.image),
      images: (trade.listing.images?.length ? trade.listing.images : trade.listing.image ? [trade.listing.image] : []).map(
        slimImage,
      ),
      event: {
        ...trade.listing.event,
        tags: trade.listing.event.tags.map((tag) =>
          tag[0] === 'image' && tag[1]?.startsWith('data:') ? ['image', slimImage(tag[1])] : tag,
        ),
      },
    },
    handshake: trade.handshake.map((item) => ({
      id: item.id,
      type: item.type,
      from: item.from,
      to: item.to,
      createdAt: item.createdAt,
      payload: item.payload,
    })),
  }
}

export function tradeSyncTypeFor(trade: TradeState, created: boolean): TradeSyncType {
  if (FINISHED_CANCEL.has(trade.stage) || trade.stage === 'canceled') return 'trade_cancel'
  return created ? 'trade_offer' : 'trade_update'
}

export function buildTradeSyncPayload(
  stored: StoredTrade,
  type: TradeSyncType,
  updatedAt = stored.updatedAt ?? Math.floor(Date.now() / 1000),
): TradeSyncPayload {
  const trade = slimTrade(stored.trade)
  return {
    bf: PROTOCOL_VERSION,
    type,
    tradeId: stored.id,
    listingD: trade.listing.d,
    listingTitle: trade.listing.title,
    priceSats: trade.listing.priceSats,
    buyerPubkey: stored.actors.buyerPubkey,
    sellerPubkey: stored.actors.sellerPubkey,
    buyerArkPubkey: stored.actors.buyerArkPk || trade.buyerArkPk,
    sellerArkPubkey: stored.actors.sellerArkPk || trade.sellerArkPk,
    buyerLud16: trade.buyerLud16,
    sellerLud16: trade.sellerLud16,
    state: trade.stage,
    step: trade.shipped ? 4 : trade.detailsReady ? 3 : trade.stage === 'locked' || trade.stage === 'handoff' ? 2 : 1,
    updatedAt,
    listing: listingMetaFromListing(trade.listing),
    trade,
  }
}

export function isTradeSyncPayload(value: unknown): value is TradeSyncPayload {
  if (!value || typeof value !== 'object') return false
  const v = value as Partial<TradeSyncPayload>
  return (
    v.bf === PROTOCOL_VERSION &&
    typeof v.type === 'string' &&
    (TRADE_SYNC_TYPES as readonly string[]).includes(v.type) &&
    typeof v.tradeId === 'string' &&
    typeof v.listingD === 'string' &&
    typeof v.listingTitle === 'string' &&
    typeof v.priceSats === 'number' &&
    typeof v.buyerPubkey === 'string' &&
    HEX_PUBKEY.test(v.buyerPubkey) &&
    typeof v.sellerPubkey === 'string' &&
    HEX_PUBKEY.test(v.sellerPubkey) &&
    typeof v.updatedAt === 'number' &&
    Boolean(v.listing) &&
    Boolean(v.trade) &&
    typeof v.trade === 'object'
  )
}

export function rumorSenderAllowed(senderPubkey: string, payload: TradeSyncPayload): boolean {
  return senderPubkey === payload.buyerPubkey || senderPubkey === payload.sellerPubkey
}

export function roleForPubkey(payload: Pick<TradeSyncPayload, 'buyerPubkey' | 'sellerPubkey'>, pubkey: string): Role | null {
  if (pubkey === payload.buyerPubkey) return 'buyer'
  if (pubkey === payload.sellerPubkey) return 'seller'
  return null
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

export interface MergeTradeResult {
  stored: StoredTrade | null
  accepted: boolean
  duplicate: boolean
  incoming: boolean
}

export function reconcileMergedTradeTiming(
  existing: TradeState | undefined,
  incoming: TradeState,
  now = wallNow(),
): TradeState {
  let clock = incoming.clock
  let clockAt = incoming.clockAt ?? incoming.clock
  const incomingLive = clock + Math.max(0, now - clockAt)
  if (incomingLive > now + CLOCK_SKEW_SEC) {
    if (existing) {
      const existingLive = liveNow(existing, now)
      if (existingLive <= now + CLOCK_SKEW_SEC) {
        clock = existing.clock
        clockAt = existing.clockAt ?? existing.clock
      } else {
        clock = now
        clockAt = now
      }
    } else {
      clock = now
      clockAt = now
    }
  }

  let flakeDeadline = incoming.flakeDeadline ?? existing?.flakeDeadline ?? null
  const stillBoarding =
    incoming.stage === 'idle' || incoming.stage === 'boarding' || incoming.stage === 'boarded'
  if (stillBoarding && existing?.flakeDeadline && flakeDeadline) {
    flakeDeadline = Math.max(existing.flakeDeadline, flakeDeadline)
  }

  return { ...incoming, clock, clockAt, flakeDeadline }
}

export function mergeTradeSync(options: {
  existing: StoredTrade | undefined
  payload: TradeSyncPayload
  rumorPubkey: string
  sessionPubkey: string
  cachedListing?: Listing | null
  wrapId?: string
  seenWrapIds?: Set<string>
}): MergeTradeResult {
  const { existing, payload, rumorPubkey, sessionPubkey, cachedListing, wrapId, seenWrapIds } = options
  if (wrapId && seenWrapIds?.has(wrapId)) {
    return { stored: existing ?? null, accepted: false, duplicate: true, incoming: false }
  }
  if (!rumorSenderAllowed(rumorPubkey, payload)) {
    return { stored: existing ?? null, accepted: false, duplicate: false, incoming: false }
  }
  const role = roleForPubkey(payload, sessionPubkey)
  if (!role) {
    return { stored: existing ?? null, accepted: false, duplicate: false, incoming: false }
  }

  const incomingFromCounterparty = rumorPubkey !== sessionPubkey
  if (existing) {
    const currentUpdated = existing.updatedAt ?? existing.trade.clock ?? 0
    if (payload.updatedAt < currentUpdated) {
      return { stored: existing, accepted: false, duplicate: false, incoming: false }
    }
    if (payload.updatedAt === currentUpdated) {
      const sameStage = existing.trade.stage === payload.state
      const sameArk =
        (existing.trade.sellerArkPk || '') === (payload.sellerArkPubkey || payload.trade.sellerArkPk || '') &&
        (existing.trade.buyerArkPk || '') === (payload.buyerArkPubkey || payload.trade.buyerArkPk || '')
      const sameBoarding =
        existing.trade.buyerBoarded === payload.trade.buyerBoarded &&
        existing.trade.sellerBoarded === payload.trade.sellerBoarded
      if (sameStage && sameArk && sameBoarding) {
        return { stored: existing, accepted: false, duplicate: true, incoming: false }
      }
    }
  }

  const listing = listingFromTradeSync(payload.listing, cachedListing ?? existing?.trade.listing)
  const trade: TradeState = reconcileMergedTradeTiming(existing?.trade, {
    ...payload.trade,
    tradeId: payload.tradeId,
    listing,
    sandbox: false,
    buyerArkPk: payload.buyerArkPubkey || payload.trade.buyerArkPk,
    sellerArkPk: payload.sellerArkPubkey || payload.trade.sellerArkPk,
    buyerLud16: payload.buyerLud16 || payload.trade.buyerLud16,
    sellerLud16: payload.sellerLud16 || payload.trade.sellerLud16,
    payoff: payload.trade.payoff ?? computePayoff(listing.priceSats, listing.bondRatio, payload.trade.partialDelta ?? 0),
    handshake: payload.trade.handshake ?? existing?.trade.handshake ?? [],
    log: payload.trade.log ?? existing?.trade.log ?? [],
  })

  const stored: StoredTrade = {
    id: payload.tradeId,
    demo: false,
    userRole: role,
    updatedAt: payload.updatedAt,
    trade,
    actors: {
      buyerSecret: existing?.actors.buyerSecret ?? '',
      sellerSecret: existing?.actors.sellerSecret ?? '',
      buyerPubkey: payload.buyerPubkey,
      sellerPubkey: payload.sellerPubkey,
      buyerArkSecret: existing?.actors.buyerArkSecret ?? '',
      sellerArkSecret: existing?.actors.sellerArkSecret ?? '',
      buyerArkPk: trade.buyerArkPk,
      sellerArkPk: trade.sellerArkPk,
    },
  }

  return {
    stored,
    accepted: true,
    duplicate: false,
    incoming: incomingFromCounterparty,
  }
}

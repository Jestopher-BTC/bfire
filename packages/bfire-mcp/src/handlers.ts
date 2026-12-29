import { generateSecretKey, getPublicKey, finalizeEvent } from 'nostr-tools/pure'
import { wrapEvent } from 'nostr-tools/nip17'
import { randomTradeArkKeypair, deriveTradeArkKeypair } from '../../../src/ark/keys'
import { coinsNeededUntil } from '../../../src/ark/coinLife'
import { lightningSolverLimitsFor, solverFeeSats } from '../../../src/ark/solverLimits'
import { assertSafeLiveTerms } from '../../../src/ark/liveTerms'
import { encodeGeohash } from '../../../src/lib/geohash'
import { listingMatchesFulfillment, listingMatchesRadius } from '../../../src/lib/listingLocation'
import { isLightningAddress, normalizeLightningAddress } from '../../../src/lib/lightning'
import { parseWhat3Words } from '../../../src/lib/what3words'
import { bytesToHex, hexToBytes } from '../../../src/lib/bytes'
import {
  BFIRE_MAINTAINERS_FORFEIT,
  DEFAULT_BOND_RATIO,
  DEFAULT_TIMEOUT_SEC,
  FLAKE_SEC,
  LISTING_KIND,
  OFFER_EXPIRE_SEC,
} from '../../../src/protocol/constants'
import {
  assertListingFitsRelays,
  listingFromEvent,
  parseListingShareId,
  unsignedListingEvent,
  type ListingDraft,
} from '../../../src/protocol/listing'
import { MIN_OFFER_SATS } from '../../../src/protocol/offerTerms'
import { computePayoff, isValidPartialDelta, partialPresetDelta } from '../../../src/protocol/payoff'
import {
  TRADE_CHAT_MAX_LEN,
  TRADE_DELIVERY_MAX_LEN,
  buildEnvelope,
  offerBody,
} from '../../../src/protocol/tradeReducer'
import { computeTermsHash, termsFromListing } from '../../../src/protocol/tradeEnvelope'
import type { FulfillmentKind, Listing, OfferMethod } from '../../../src/types'
import { publicIdentity } from './identity'
import { refuseLiveTrading } from './live'
import { evaluateSpendPolicy, publicPolicyView } from './policy'
import { fetchBfireListings, fetchListingById } from './relays'
import type { Runtime } from './runtime'
import {
  SNAP_PAID_TIMEOUT_MS,
  SNAP_UNPAID_TIMEOUT_MS,
  SnapToListError,
  buildSnapLiveRequest,
  l402AuthorizationHeader,
  loadSnapImage,
  paymentRequiredNextStep,
  postSnapToList,
  resolveSnapServiceUrl,
  serializeSnapLiveRequest,
  type SnapImageInput,
  type SnapMode,
  type SnapPaymentInput,
  type SnapPricing,
} from './snapToList'
import { findTrade, loadState, type LocalTrade, type TradeMessage } from './store'

export interface ToolResult {
  ok: boolean
  dry_run?: boolean
  error?: string
  [key: string]: unknown
}

function fail(error: string, extra: Record<string, unknown> = {}): ToolResult {
  return { ok: false, error, ...extra }
}

function dryRunFlag(value: boolean | undefined): boolean {
  return value !== false
}

function listingShareId(value: string): string {
  const raw = value.trim()
  try {
    const url = new URL(raw, 'https://bfire.org')
    const match = url.pathname.match(/\/item\/([^/]+)/)
    if (match?.[1]) return decodeURIComponent(match[1])
  } catch {
    // Treat as a raw listing id.
  }
  return raw.replace(/^\/item\//, '')
}

function publicListing(listing: Listing) {
  return {
    id: listing.id,
    d: listing.d,
    naddr: listing.naddr,
    pubkey: listing.pubkey,
    title: listing.title,
    summary: listing.summary,
    description: listing.description,
    priceSats: listing.priceSats,
    bondRatio: listing.bondRatio,
    timeoutSec: listing.timeoutSec,
    forfeit: listing.forfeit,
    fulfillment: listing.fulfillment,
    location: listing.location,
    geohash: listing.geohash,
    images: listing.images,
    status: listing.status,
    restock: listing.restock === true,
    tradePubkey: listing.tradePubkey,
    approxLat: listing.approxLat,
    approxLng: listing.approxLng,
  }
}

function publicTrade(trade: LocalTrade, now = Math.floor(Date.now() / 1000)) {
  const payoff = computePayoff(trade.listing.priceSats, trade.listing.bondRatio, trade.partialDelta)
  return {
    tradeId: trade.tradeId,
    role: trade.role,
    stage: trade.stage,
    listing: publicListing(trade.listing),
    buyerTradePubkey: trade.buyerTradePubkey,
    sellerTradePubkey: trade.sellerTradePubkey,
    buyerArkPk: trade.buyerArkPk,
    sellerArkPk: trade.sellerArkPk,
    buyerLud16: trade.buyerLud16,
    sellerLud16: trade.sellerLud16,
    timeoutAt: trade.timeoutAt,
    offerExpiresAt: trade.offerExpiresAt,
    lockDeadline: trade.lockDeadline,
    timers: {
      offerExpiresInSec: trade.offerExpiresAt ? Math.max(0, trade.offerExpiresAt - now) : null,
      lockDeadlineInSec: trade.lockDeadline ? Math.max(0, trade.lockDeadline - now) : null,
      timeoutInSec: trade.timeoutAt ? Math.max(0, trade.timeoutAt - now) : null,
      flakeWindowSec: FLAKE_SEC,
    },
    payoff,
    messages: trade.messages,
    termsHash: trade.termsHash,
    updatedAt: trade.updatedAt,
  }
}

async function resolveListing(runtime: Runtime, id: string): Promise<Listing | null> {
  const lookup = parseListingShareId(listingShareId(id))
  const local = loadState(runtime.env)
    .trades.map((trade) => trade.listing)
    .find((listing) => listing.naddr === id || listing.d === lookup.identifier || listing.id === id)
  if (local) return local
  return fetchListingById(runtime.relays, lookup.identifier, lookup.pubkey)
}

function wrapTradeMessage(secretHex: string, recipientPubkey: string, payload: unknown) {
  return wrapEvent(hexToBytes(secretHex), { publicKey: recipientPubkey }, JSON.stringify(payload))
}

export async function handleGetPolicy(runtime: Runtime): Promise<ToolResult> {
  return {
    ok: true,
    policy: publicPolicyView(runtime.policy, runtime.env),
    identity: publicIdentity(runtime.identity),
  }
}

export async function handleSearchListings(
  runtime: Runtime,
  input: {
    query?: string
    max_sats?: number
    fulfillment?: FulfillmentKind | 'all'
    lat?: number
    lng?: number
    radius_km?: number
    near?: string
    limit?: number
  },
): Promise<ToolResult> {
  const limit = Math.min(Math.max(input.limit ?? 20, 1), 80)
  let listings = await fetchBfireListings(runtime.relays, 80)
  const query = input.query?.trim().toLowerCase()
  if (query) {
    listings = listings.filter((listing) =>
      `${listing.title} ${listing.summary} ${listing.description} ${listing.location}`.toLowerCase().includes(query),
    )
  }
  if (typeof input.max_sats === 'number') {
    listings = listings.filter((listing) => listing.priceSats <= input.max_sats!)
  }
  if (input.fulfillment && input.fulfillment !== 'all') {
    listings = listings.filter((listing) => listingMatchesFulfillment(listing, input.fulfillment!))
  }
  const origin =
    typeof input.lat === 'number' && typeof input.lng === 'number' ? { lat: input.lat, lon: input.lng } : null
  if (origin && typeof input.radius_km === 'number') {
    listings = listings.filter((listing) => listingMatchesRadius(listing, origin, input.radius_km!))
  }
  return {
    ok: true,
    count: Math.min(listings.length, limit),
    listings: listings.slice(0, limit).map(publicListing),
  }
}

export async function handleGetListing(runtime: Runtime, input: { naddr?: string; d?: string; id?: string }): Promise<ToolResult> {
  const id = input.naddr || input.id || input.d
  if (!id) return fail('Pass naddr, d, or id.')
  const listing = await resolveListing(runtime, id)
  if (!listing) return fail(`No listing found for ${id}.`)
  return { ok: true, listing: publicListing(listing) }
}

export async function handleListTrades(runtime: Runtime): Promise<ToolResult> {
  const trades = loadState(runtime.env).trades.map((trade) => publicTrade(trade))
  return { ok: true, count: trades.length, trades }
}

export async function handleGetTrade(runtime: Runtime, input: { tradeId: string }): Promise<ToolResult> {
  const trade = findTrade(input.tradeId, runtime.env)
  if (!trade) return fail(`No local trade ${input.tradeId}.`)
  return { ok: true, trade: publicTrade(trade) }
}

export async function handleCreateListing(
  runtime: Runtime,
  input: {
    title: string
    summary?: string
    description?: string
    priceSats: number
    fulfillment?: FulfillmentKind
    lud16?: string
    forfeit?: string
    location?: string
    lat?: number
    lng?: number
    images?: string[]
    shippingRegion?: ListingDraft['shippingRegion']
    radiusKm?: number
    expirationHours?: number
    restock?: boolean
    dry_run?: boolean
  },
): Promise<ToolResult> {
  const dry_run = dryRunFlag(input.dry_run)
  const priceSats = input.priceSats
  if (!Number.isSafeInteger(priceSats) || priceSats < MIN_OFFER_SATS) {
    return fail(`Price must be at least ${MIN_OFFER_SATS} sats.`)
  }
  const forfeit = normalizeLightningAddress(input.forfeit || BFIRE_MAINTAINERS_FORFEIT)
  const lud16 = normalizeLightningAddress(input.lud16 || runtime.policy.payout_lightning_address)
  if (lud16 && !isLightningAddress(lud16)) return fail('lud16 must be a Lightning Address.')
  const images = (input.images ?? []).map((url) => url.trim()).filter(Boolean)
  if (images.some((url) => !/^https:\/\//i.test(url))) return fail('Listing images must be https Blossom URLs.')
  const geohash =
    typeof input.lat === 'number' && typeof input.lng === 'number' ? encodeGeohash(input.lat, input.lng, 5) : ''
  const draft: ListingDraft = {
    title: input.title.trim(),
    summary: (input.summary ?? input.title).trim(),
    description: (input.description ?? input.summary ?? input.title).trim(),
    priceSats,
    geohash,
    location: input.location?.trim() || '',
    bondRatio: DEFAULT_BOND_RATIO,
    timeoutSec: DEFAULT_TIMEOUT_SEC,
    forfeit,
    expirationHours: input.expirationHours ?? 72,
    image: images[0] ?? '',
    images,
    category: 'goods',
    fulfillment: input.fulfillment ?? 'meetup',
    shippingRegion: input.shippingRegion,
    radiusKm: input.radiusKm,
    restock: input.restock === true,
    tradePubkey: runtime.identity.tradePubkey,
  }
  if (!draft.title) return fail('Title is required.')
  const unsigned = unsignedListingEvent(draft, runtime.identity.pubkey)
  const signed = finalizeEvent(
    { ...unsigned, tags: unsigned.tags.map((tag) => [...tag]) },
    hexToBytes(runtime.identity.secretHex),
  )
  try {
    assertListingFitsRelays(signed)
  } catch (error) {
    return fail(error instanceof Error ? error.message : 'Listing is too large for public relays.')
  }
  const parsed = listingFromEvent(signed)
  if (!parsed) return fail('Listing failed protocol validation.')
  if (!parsed.tradePubkey) return fail('Listing is missing the BFire trade-key (tp) tag.')
  const payoff = computePayoff(priceSats, parsed.bondRatio)
  const decision = evaluateSpendPolicy({
    policy: runtime.policy,
    itemSats: priceSats,
    lockSats: payoff.sellerBond,
    forfeit,
    live: !dry_run,
  })
  if (!decision.ok) return fail(decision.reasons.join(' '), { policy: decision, unsigned })
  if (dry_run) {
    return {
      ok: true,
      dry_run: true,
      kind: LISTING_KIND,
      unsigned,
      listing: publicListing(parsed),
      lud16,
      policy: decision,
    }
  }
  const published = await runtime.relays.publish(signed)
  return {
    ok: published.ok > 0,
    dry_run: false,
    published,
    listing: publicListing(parsed),
    signed,
    lud16,
  }
}

export async function handleStartTrade(
  runtime: Runtime,
  input: {
    naddr: string
    method?: OfferMethod
    shippingZone?: string
    dry_run?: boolean
    lud16?: string
  },
): Promise<ToolResult> {
  const dry_run = dryRunFlag(input.dry_run)
  if (!dry_run) return refuseLiveTrading()
  const listing = await resolveListing(runtime, input.naddr)
  if (!listing) return fail(`No listing found for ${input.naddr}.`)
  if (listing.status !== 'active') return fail(`Listing is ${listing.status}.`)
  try {
    assertSafeLiveTerms(listing)
  } catch (error) {
    return fail(error instanceof Error ? error.message : 'Listing terms are not safe for a live trade.')
  }
  const open = loadState(runtime.env).trades.find(
    (trade) => trade.listing.naddr === listing.naddr && !['closed', 'canceled', 'declined', 'withdrawn', 'forfeit'].includes(trade.stage),
  )
  if (open && listing.restock !== true) return fail(`An open trade already exists for this listing: ${open.tradeId}.`)
  const payoff = computePayoff(listing.priceSats, listing.bondRatio)
  const decision = evaluateSpendPolicy({
    policy: runtime.policy,
    itemSats: listing.priceSats,
    lockSats: payoff.buyerLock,
    forfeit: listing.forfeit,
    live: false,
  })
  if (!decision.ok) return fail(decision.reasons.join(' '), { policy: decision })
  const lud16 = normalizeLightningAddress(input.lud16 || runtime.policy.payout_lightning_address)
  if (!lud16 || !isLightningAddress(lud16)) return fail('Set payout_lightning_address or pass lud16.')
  const tradeId = `trade_${bytesToHex(crypto.getRandomValues(new Uint8Array(8)))}`
  const buyerTradeSecret = generateSecretKey()
  const buyerTradeSecretHex = bytesToHex(buyerTradeSecret)
  const buyerTradePubkey = getPublicKey(buyerTradeSecret)
  const sellerTradePubkey = listing.tradePubkey
  if (!sellerTradePubkey) return fail('Listing is missing the BFire trade-key (tp) tag.')
  const ark = runtime.identity.secretHex
    ? await deriveTradeArkKeypair({ tradeId, nostrSecretHex: runtime.identity.secretHex })
    : await randomTradeArkKeypair(tradeId)
  const now = Math.floor(Date.now() / 1000)
  const termsHash = computeTermsHash(termsFromListing(listing, 0))
  const envelope = buildEnvelope({
    type: 'trade.offer',
    tradeId,
    seq: 1,
    lamport: 1,
    prev: null,
    ackSeq: 0,
    termsHash,
    body: offerBody({
      listing,
      buyerPubkey: runtime.identity.pubkey,
      sellerPubkey: listing.pubkey,
      buyerTradePubkey,
      sellerTradePubkey,
      buyerArkPk: ark.pubkey,
      buyerLud16: lud16,
      method: input.method ?? null,
      shippingZone: input.method === 'delivery' ? input.shippingZone : undefined,
    }),
  })
  const wrap = wrapTradeMessage(buyerTradeSecretHex, sellerTradePubkey, envelope)
  const plan = {
    tradeId,
    listing: publicListing(listing),
    envelope,
    wrap: { id: wrap.id, kind: wrap.kind, pubkey: wrap.pubkey },
    buyerTradePubkey,
    sellerTradePubkey,
    buyerArkPk: ark.pubkey,
    payoff,
    offerExpiresAt: now + OFFER_EXPIRE_SEC,
    policy: decision,
  }
  return { ok: true, dry_run: true, ...plan }
}

export async function handleSendMessage(
  runtime: Runtime,
  input: {
    tradeId: string
    text?: string
    kind?: TradeMessage['kind']
    mode?: 'ship' | 'meetup'
    details?: string
    tracking?: string
    what3words?: string
    lat?: number
    lng?: number
    dry_run?: boolean
  },
): Promise<ToolResult> {
  const dry_run = dryRunFlag(input.dry_run)
  if (!dry_run) return refuseLiveTrading()
  const trade = findTrade(input.tradeId, runtime.env)
  if (!trade) return fail(`No local trade ${input.tradeId}. Start a live trade first, or inspect a dry-run plan.`)
  const kind = input.kind ?? (input.mode || input.details || input.tracking || input.what3words ? 'delivery' : 'chat')
  let text = (input.text ?? input.details ?? '').trim()
  if (kind === 'shipping' && input.tracking) text = text || `Tracking: ${input.tracking}`
  if (kind === 'what3words' || input.what3words) {
    const parsed = parseWhat3Words(input.what3words || text)
    if (!parsed) return fail('what3words must look like ///filled.count.soap or filled.count.soap.')
    text = parsed.display
  }
  if (!text) return fail('Message text is required.')
  const limit = kind === 'chat' ? TRADE_CHAT_MAX_LEN : TRADE_DELIVERY_MAX_LEN
  if (text.length > limit) return fail(`Message exceeds ${limit} characters.`)
  const type = kind === 'chat' || kind === 'proof' ? 'trade.chat' : 'trade.delivery_info'
  if (type === 'trade.delivery_info' && trade.role !== 'buyer') return fail('Only the buyer can send delivery details.')
  const secretHex = trade.role === 'buyer' ? trade.buyerTradeSecretHex : trade.sellerTradeSecretHex
  const sender = trade.role === 'buyer' ? trade.buyerTradePubkey : trade.sellerTradePubkey
  const recipient = trade.role === 'buyer' ? trade.sellerTradePubkey : trade.buyerTradePubkey
  if (!secretHex) return fail('This trade has no local trade key.')
  const envelope = buildEnvelope({
    type,
    tradeId: trade.tradeId,
    seq: trade.lastEnvelopeSeq + 1,
    lamport: trade.lastLamport + 1,
    prev: null,
    ackSeq: 0,
    termsHash: trade.termsHash,
    body:
      type === 'trade.chat'
        ? { text, msgId: `msg_${bytesToHex(crypto.getRandomValues(new Uint8Array(6)))}`, kind: kind === 'proof' ? 'proof' : undefined }
        : {
            mode: input.mode ?? (kind === 'shipping' ? 'ship' : 'meetup'),
            details: text,
            ...(typeof input.lat === 'number' && typeof input.lng === 'number' ? { lat: input.lat, lng: input.lng } : {}),
          },
  })
  const wrap = wrapTradeMessage(secretHex, recipient, envelope)
  const preview = {
    envelope,
    wrap: { id: wrap.id, kind: wrap.kind, pubkey: wrap.pubkey },
    sender,
    recipient,
  }
  return { ok: true, dry_run: true, ...preview }
}

export async function handlePlanEscrow(
  runtime: Runtime,
  input: {
    tradeId?: string
    naddr?: string
    role?: 'buyer' | 'seller'
    timeoutAt?: number
    coinExpiresAt?: number
    dry_run?: boolean
    confirmSpend?: boolean
  },
): Promise<ToolResult> {
  const dry_run = dryRunFlag(input.dry_run)
  if (!dry_run) return refuseLiveTrading()
  const trade = input.tradeId ? findTrade(input.tradeId, runtime.env) : undefined
  const listing = trade?.listing ?? (input.naddr ? await resolveListing(runtime, input.naddr) : null)
  if (!listing) return fail('Pass tradeId or naddr for a known listing.')
  try {
    assertSafeLiveTerms(listing)
  } catch (error) {
    return fail(error instanceof Error ? error.message : 'Listing terms are not safe to lock.')
  }
  const role = input.role ?? trade?.role ?? 'buyer'
  const payoff = computePayoff(listing.priceSats, listing.bondRatio)
  const itemSats = listing.priceSats
  const buyerBondSats = payoff.buyerBond
  const sellerBondSats = payoff.sellerBond
  const totalToLock = payoff.totalLocked
  const lockSats = role === 'buyer' ? payoff.buyerLock : payoff.sellerBond
  const timeoutAt = input.timeoutAt ?? Math.floor(Date.now() / 1000) + listing.timeoutSec
  const solverLimits = lightningSolverLimitsFor()
  const coinLife = {
    timeoutAt,
    coinsNeededUntil: coinsNeededUntil(timeoutAt),
    batchSafetySec: coinsNeededUntil(0),
    coinExpiresAt: input.coinExpiresAt ?? null,
    coinOutlivesDeadline:
      typeof input.coinExpiresAt === 'number' ? input.coinExpiresAt >= coinsNeededUntil(timeoutAt) : null,
  }
  const decision = evaluateSpendPolicy({
    policy: runtime.policy,
    itemSats,
    lockSats,
    forfeit: listing.forfeit,
    live: false,
  })
  const plan = {
    itemSats,
    buyerBondSats,
    sellerBondSats,
    buyerLockSats: payoff.buyerLock,
    sellerLockSats: payoff.sellerBond,
    totalToLock,
    role,
    lockSats,
    forfeitBeneficiary: listing.forfeit || BFIRE_MAINTAINERS_FORFEIT,
    solverLimits,
    solverFeeSats: solverFeeSats(lockSats),
    coinLife,
    payoff,
    policy: decision,
    confirmSpendRequired: true,
  }
  if (!decision.ok) return { ok: true, dry_run: true, fundable: false, ...plan }
  return { ok: true, dry_run: true, fundable: true, ...plan }
}

export async function handlePlanSettlement(
  runtime: Runtime,
  input: {
    tradeId?: string
    naddr?: string
    action?: 'release' | 'discount' | 'cancel'
    discount_pct?: number
    delta?: number
    buyerSats?: number
    sellerSats?: number
    dry_run?: boolean
    confirmSpend?: boolean
  },
): Promise<ToolResult> {
  const dry_run = dryRunFlag(input.dry_run)
  if (!dry_run) return refuseLiveTrading()
  const trade = input.tradeId ? findTrade(input.tradeId, runtime.env) : undefined
  const listing = trade?.listing ?? (input.naddr ? await resolveListing(runtime, input.naddr) : null)
  if (!listing) return fail('Pass tradeId or naddr for a known listing.')
  const action = input.action ?? 'release'
  const priceSats = listing.priceSats
  let delta = 0
  let discountPct = 0
  if (action === 'discount') {
    if (typeof input.delta === 'number') delta = input.delta
    else if (typeof input.discount_pct === 'number') delta = partialPresetDelta(priceSats, input.discount_pct)
    else if (typeof input.buyerSats === 'number') {
      const bonds = computePayoff(priceSats, listing.bondRatio)
      delta = input.buyerSats - bonds.buyerBond
    }
    if (!isValidPartialDelta(priceSats, delta)) {
      return fail(`Discount must be a whole number of sats from 1 to ${priceSats - 1}.`)
    }
    discountPct = (delta / priceSats) * 100
  }
  const payoff = computePayoff(priceSats, listing.bondRatio, delta)
  const split =
    action === 'release'
      ? { buyerSats: payoff.happy.buyer, sellerSats: payoff.happy.seller }
      : action === 'cancel'
        ? { buyerSats: payoff.cancel.buyer, sellerSats: payoff.cancel.seller }
        : { buyerSats: payoff.partial!.buyer, sellerSats: payoff.partial!.seller }
  if (typeof input.buyerSats === 'number' && typeof input.sellerSats === 'number') {
    if (input.buyerSats + input.sellerSats !== payoff.totalLocked) {
      return fail('buyerSats and sellerSats must sum to the locked total.')
    }
  }
  const lockSats = (trade?.role ?? 'buyer') === 'buyer' ? payoff.buyerLock : payoff.sellerBond
  const decision = evaluateSpendPolicy({
    policy: runtime.policy,
    itemSats: priceSats,
    lockSats,
    forfeit: listing.forfeit,
    discountPct: action === 'discount' ? discountPct : undefined,
    live: false,
  })
  const plan = {
    action,
    delta,
    discountPct,
    split,
    payoff,
    totalLocked: payoff.totalLocked,
    policy: decision,
    confirmSpendRequired: true,
  }
  if (!decision.ok) return { ok: true, dry_run: true, settleable: false, ...plan }
  return { ok: true, dry_run: true, settleable: true, ...plan }
}

export async function handleSnapToList(
  runtime: Runtime,
  input: {
    images: SnapImageInput[]
    mode?: SnapMode
    pricing?: SnapPricing
    zipPrefix?: string
    serviceUrl?: string
    payment?: SnapPaymentInput
  },
  options?: { fetchImpl?: typeof fetch },
): Promise<ToolResult> {
  const mode = input.mode ?? 'single'
  const pricing = input.pricing ?? 'market'
  try {
    const serviceUrl = resolveSnapServiceUrl(input.serviceUrl, runtime.env)
    const images = input.images.map((image, index) => loadSnapImage(image, index))
    const body = buildSnapLiveRequest({
      mode,
      pricing,
      zipPrefix: input.zipPrefix,
      images,
    })
    serializeSnapLiveRequest(body)
    const authorization = input.payment
      ? l402AuthorizationHeader(input.payment.macaroon, input.payment.preimage)
      : undefined
    const response = await postSnapToList({
      serviceUrl,
      body,
      authorization,
      timeoutMs: authorization ? SNAP_PAID_TIMEOUT_MS : SNAP_UNPAID_TIMEOUT_MS,
      fetchImpl: options?.fetchImpl,
    })
    if (response.kind === 'challenge') {
      return {
        ok: true,
        status: 'payment_required',
        serviceUrl,
        mode,
        pricing,
        amountSats: response.challenge.amountSats,
        invoice: response.challenge.invoice,
        paymentHash: response.challenge.paymentHash,
        macaroon: response.challenge.macaroon,
        checkoutUrl: response.challenge.checkoutUrl,
        transactionId: response.challenge.transactionId,
        expiresAt: response.challenge.expiresAt,
        nextStep: paymentRequiredNextStep(),
      }
    }
    if (response.kind === 'error') {
      return fail(response.message, { status: 'error', httpStatus: response.status, serviceUrl, mode, pricing })
    }
    return {
      ok: true,
      status: 'ok',
      mode: response.result.mode,
      pricing: response.result.pricing,
      btcUsdRate: response.result.btcUsdRate,
      drafts: response.result.drafts,
      publishReadyDrafts: response.result.publishReadyDrafts,
    }
  } catch (error) {
    const message = error instanceof SnapToListError ? error.message : 'Snap-to-List request failed.'
    return fail(message, { status: 'error', mode, pricing })
  }
}

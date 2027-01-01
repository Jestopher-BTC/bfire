import { RestOperatorProvider } from '@arkade-os/sdk'
import type { Filter } from 'nostr-tools'
import { verifyEvent, type Event as NostrEvent } from 'nostr-tools/pure'
import { OPERATOR_PINS } from '../../../src/ark/bondEscrow1/pins'
import {
  BOND_ESCROW_1,
  bondEscrow1,
  bondParams,
  liveOperatorError,
  lockedTotal,
  type LiveOperator,
} from '../../../src/ark/bondEscrow1/terms'
import { LISTING_KIND, OFFER_EXPIRE_SEC } from '../../../src/protocol/constants'
import { parseListingShareId } from '../../../src/protocol/listing'
import { agreementFromOffer, agreementHash, parseOfferBody } from '../../../src/protocol/v03/agreement'
import { isObject, isUint, type JsonObject } from '../../../src/protocol/v03/canonical'
import { lockBlocker } from '../../../src/protocol/v03/consent'
import { CHAT_EXT, PACKAGE2_EXTENSIONS } from '../../../src/protocol/v03/ext'
import { readV03Listing } from '../../../src/protocol/v03/listing'
import type { ProfileRegistry } from '../../../src/protocol/v03/profile'
import { readTrade } from '../../../src/protocol/v03/trade'
import { createTradeRumor, parseRumor, wrapTradeRumor, type Rumor } from '../../../src/protocol/v03/transport'
import { TRADE_MESSAGE_KIND, type Agreement, type OfferBody, type Party } from '../../../src/protocol/v03/types'
import { KeyRing, newContractKeyName, newTradeKeyName } from '../../../src/state/v03/keys'
import type { ToolResult } from './handlers'
import { refuseLiveTrading } from './live'
import type { Runtime } from './runtime'

export const V03_PROFILES: ProfileRegistry = new Map([[bondEscrow1.id, bondEscrow1]])

const LISTING_PARAM_FIELDS = ['network', 'operator', 'buyerDeposit', 'sellerDeposit', 'window', 'fallback'] as const

function fail(error: string, extra: Record<string, unknown> = {}): ToolResult {
  return { ok: false, error, ...extra }
}

function nowOf(runtime: Runtime): number {
  return runtime.clock?.() ?? Math.floor(Date.now() / 1000)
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

function listingPriceSats(event: NostrEvent): number | null {
  const price = event.tags.find((tag) => tag[0] === 'price')
  if (!price?.[1]) return null
  const sats = Number(price[1])
  if (!Number.isSafeInteger(sats) || sats <= 0) return null
  if (price[2] && !/^sats?$/i.test(price[2])) return null
  return sats
}

function closedListingParams(params: JsonObject): string | null {
  for (const field of LISTING_PARAM_FIELDS) {
    if (!Object.hasOwn(params, field)) return `The listing contract is missing ${field}`
  }
  for (const key of Object.keys(params)) {
    if (!(LISTING_PARAM_FIELDS as readonly string[]).includes(key)) return `Unknown listing contract field: ${key}`
  }
  return null
}

function offerTerms(offer: Pick<OfferBody, 'price' | 'params' | 'buyer'>): Agreement {
  return {
    bf: '0.3',
    offer: '0'.repeat(64),
    listing: { id: '0'.repeat(64), address: `30402:${'0'.repeat(64)}:x` },
    price: offer.price,
    contract: BOND_ESCROW_1,
    params: offer.params,
    buyer: offer.buyer,
    seller: offer.buyer,
    ext: {},
  }
}

async function fetchListingEvent(runtime: Runtime, id: string): Promise<NostrEvent | null> {
  const lookup = parseListingShareId(listingShareId(id))
  const filter: Filter = lookup.pubkey
    ? { kinds: [LISTING_KIND], authors: [lookup.pubkey], '#d': [lookup.identifier] }
    : { kinds: [LISTING_KIND], '#d': [lookup.identifier], '#t': ['bfire', 'bfire-mutinynet'] }
  const events = await runtime.relays.query(filter)
  return events.sort((a, b) => b.created_at - a.created_at)[0] ?? null
}

async function readOperator(runtime: Runtime, operatorUrl: string): Promise<LiveOperator> {
  if (runtime.readOperator) return runtime.readOperator(operatorUrl)
  // Grounded in @arkade-os/sdk OperatorProvider.getInfo(): signerPubkey, unilateralExitDelay, dust, network.
  return new RestOperatorProvider(operatorUrl).getInfo()
}

/** Same amounts as lockAmounts in bondEscrow1/transactions, without loading the lock builders. */
function offerLockAmounts(offer: Pick<OfferBody, 'price' | 'params'>): { buyer: number; seller: number } {
  const { buyerDeposit, sellerDeposit } = bondParams(offer)
  return { buyer: offer.price + buyerDeposit, seller: sellerDeposit }
}

function requiredExt(listingExt: string[], given: JsonObject | undefined): { ext: JsonObject } | { error: string } {
  const ext: JsonObject = { ...(given ?? {}) }
  for (const id of listingExt) {
    if (!PACKAGE2_EXTENSIONS.has(id)) return { error: `This listing requires the extension ${id}, which bfire-mcp does not support` }
    if (!Object.hasOwn(ext, id)) {
      if (id === CHAT_EXT) ext[id] = {}
      else return { error: `This listing requires terms for ${id}` }
    }
  }
  return { ext }
}

function consentPreview(offer: OfferBody) {
  const terms = offerTerms(offer)
  const amounts = offerLockAmounts(terms)
  return {
    buyerLockSats: amounts.buyer,
    sellerLockSats: amounts.seller,
    lockedTotal: lockedTotal(offer),
    release: bondEscrow1.release(terms),
    refund: bondEscrow1.refund(terms),
    deadline: bondEscrow1.deadline(terms),
    lastLockTime: bondEscrow1.lastLockTime(terms),
    fallback: bondParams(offer).fallback,
    operator: bondParams(offer).operator,
    operatorKey: bondParams(offer).operatorKey,
    deadlineOutcome: 'If the parties do not settle, all locked funds go to the fallback. Neither trader gets them.',
  }
}

export async function handleV03StartTrade(
  runtime: Runtime,
  input: {
    naddr: string
    payout: string
    price?: number
    contract?: string
    buyerDeposit?: number
    sellerDeposit?: number
    deadline?: number
    expires?: number
    relays?: string[]
    ext?: Record<string, unknown>
    dry_run?: boolean
  },
): Promise<ToolResult> {
  if (input.dry_run === false) return refuseLiveTrading()
  const now = nowOf(runtime)
  const event = await fetchListingEvent(runtime, input.naddr)
  if (!event) return fail(`No listing found for ${input.naddr}.`)
  if (!verifyEvent(event)) return fail('The listing signature is not valid.')
  const listing = readV03Listing(event, now)
  if (!listing) return fail('This listing is not an available BFire v0.3 listing.')
  const d = event.tags.find((tag) => tag[0] === 'd')?.[1]
  if (!d) return fail('The listing is missing its d tag.')

  const wanted = input.contract ?? listing.contracts[0]?.id
  const chosen = listing.contracts.find((item) => item.id === wanted) ?? listing.contracts.find((item) => item.id === BOND_ESCROW_1)
  if (!chosen || chosen.id !== BOND_ESCROW_1) return fail('This listing has no supported v0.3 contract.')
  const listingError = closedListingParams(chosen.params)
  if (listingError) return fail(listingError)

  const network = chosen.params.network
  if (network !== 'bitcoin' && network !== 'mutinynet') return fail('The network is not valid')
  const pin = OPERATOR_PINS[network][0]
  if (!pin) return fail('This network has no pinned operator.')
  if (chosen.params.operator !== pin.operator || chosen.params.fallback !== pin.fallback) {
    return fail('The operator or the fallback is not one that this contract accepts')
  }

  let live: LiveOperator
  try {
    live = await readOperator(runtime, pin.operator)
  } catch (error) {
    return fail(error instanceof Error ? error.message : 'The operator did not answer.')
  }

  const price = input.price ?? listingPriceSats(event)
  if (price === null || !isUint(price) || price === 0) return fail('Pass price in sats. The listing price is not a sat amount.')
  const window = chosen.params.window
  if (!isUint(window) || window === 0) return fail('The listing window is not valid')
  const buyerDeposit = input.buyerDeposit ?? chosen.params.buyerDeposit
  const sellerDeposit = input.sellerDeposit ?? chosen.params.sellerDeposit
  if (!isUint(buyerDeposit) || !isUint(sellerDeposit)) return fail('Each deposit must be a whole number of sats')
  const deadline = input.deadline ?? now + window
  if (!isUint(deadline)) return fail('The deadline is not valid')
  const expires = input.expires ?? Math.min(now + OFFER_EXPIRE_SEC, listing.expiration)
  if (!isUint(expires)) return fail('Offer expiry is not valid')
  if (expires <= now) return fail('The offer expiry is in the past')
  if (expires > listing.expiration) return fail('The offer cannot expire after the listing')

  const relays = input.relays ?? listing.relays
  const extResult = requiredExt(listing.requiredExt, isObject(input.ext) ? (input.ext as JsonObject) : undefined)
  if ('error' in extResult) return fail(extResult.error)

  const keys = new KeyRing(runtime.identity.secretHex)
  const tradeKeyName = newTradeKeyName()
  const contractKeyName = newContractKeyName()
  const buyer: Party = {
    key: keys.publicKey(tradeKeyName),
    contract: { key: keys.publicKey(contractKeyName), payout: input.payout },
  }
  if (buyer.key === listing.tradeKey) return fail('Buyer and seller keys must differ.')

  const params: JsonObject = {
    network,
    operator: pin.operator,
    operatorKey: pin.operatorKey,
    exitDelay: Number(live.unilateralExitDelay),
    buyerDeposit,
    sellerDeposit,
    deadline,
    advance: 0,
    fallback: pin.fallback,
  }
  const body: OfferBody = {
    listing: { id: event.id, address: `30402:${event.pubkey}:${d}` },
    price,
    contract: chosen.id,
    params,
    buyer,
    ext: extResult.ext,
    expires,
    relays,
  }
  const parsed = parseOfferBody(body, V03_PROFILES, PACKAGE2_EXTENSIONS)
  if (!parsed.ok) return fail(parsed.error)
  const operatorError = liveOperatorError({ params }, live)
  if (operatorError) return fail(operatorError)
  if (now >= bondEscrow1.lastLockTime(offerTerms(parsed.value.offer))) {
    return fail('It is too late to lock this trade safely.')
  }

  const buyerLock = offerLockAmounts(parsed.value.offer).buyer
  if (price > runtime.policy.max_trade_sats) {
    return fail(`Item price ${price} sats exceeds max_trade_sats ${runtime.policy.max_trade_sats}.`)
  }
  if (buyerLock > runtime.policy.max_trade_sats) {
    return fail(`Lock amount ${buyerLock} sats exceeds max_trade_sats ${runtime.policy.max_trade_sats}.`)
  }

  const rumor = createTradeRumor({
    secret: keys.secret(tradeKeyName),
    recipient: listing.tradeKey,
    createdAt: now,
    type: 'offer',
    body: body as unknown as Record<string, unknown>,
  })
  const wrap = wrapTradeRumor({
    rumor,
    secret: keys.secret(tradeKeyName),
    recipient: listing.tradeKey,
    keepUntil: expires,
    now,
  })
  const message = parseRumor(rumor)
  if (!message) return fail('The offer rumor failed protocol validation.')
  const trade = readTrade({
    tradeId: rumor.id,
    messages: [message],
    sellerTradeKey: listing.tradeKey,
    profiles: V03_PROFILES,
    supportedExt: PACKAGE2_EXTENSIONS,
    view: { kind: 'none' },
    now,
  })
  if (!trade || trade.state !== 'offered') return fail('The offer did not produce an offered trade.')

  return {
    ok: true,
    dry_run: true,
    published: false,
    protocol: '0.3',
    kind: TRADE_MESSAGE_KIND,
    tradeId: rumor.id,
    offer: parsed.value.offer,
    rumor,
    wrap: { id: wrap.id, kind: wrap.kind, pubkey: wrap.pubkey },
    sellerTradeKey: listing.tradeKey,
    listingRelays: listing.relays,
    buyerTradeKey: buyer.key,
    buyerContractKey: keys.publicKey(contractKeyName),
    tradeState: trade.state,
    lockBlocker: lockBlocker(trade, now),
    consent: consentPreview(parsed.value.offer),
    note: 'Dry-run only. This tool does not publish the offer, sign a lock, or send funds.',
  }
}

export async function handleV03ValidateOffer(
  runtime: Runtime,
  input: {
    body?: Record<string, unknown>
    rumor?: Rumor
    naddr?: string
    seller?: { key: string; contract: { key: string; payout: string } }
    dry_run?: boolean
  },
): Promise<ToolResult> {
  if (input.dry_run === false) return refuseLiveTrading()
  const now = nowOf(runtime)
  let body: unknown = input.body
  const rumor = input.rumor
  if (rumor) {
    const message = parseRumor(rumor)
    if (!message || message.type !== 'offer') return fail('The rumor is not a v0.3 offer.')
    body = message.body
  }
  if (!body) return fail('Pass body or rumor.')
  const parsed = parseOfferBody(body, V03_PROFILES, PACKAGE2_EXTENSIONS)
  if (!parsed.ok) return fail(parsed.error)
  const offer = parsed.value.offer
  if (offer.expires <= now) return fail('The offer expiry is in the past')

  if (input.naddr) {
    const event = await fetchListingEvent(runtime, input.naddr)
    if (!event) return fail(`No listing found for ${input.naddr}.`)
    if (!verifyEvent(event)) return fail('The listing signature is not valid.')
    const listing = readV03Listing(event, now)
    if (!listing) return fail('This listing is not an available BFire v0.3 listing.')
    const d = event.tags.find((tag) => tag[0] === 'd')?.[1] ?? ''
    if (offer.listing.id !== event.id || offer.listing.address !== `30402:${event.pubkey}:${d}`) {
      return fail('The offer does not name this listing.')
    }
    if (offer.expires > listing.expiration) return fail('The offer cannot expire after the listing')
    if (rumor && rumor.tags.find((tag) => tag[0] === 'p')?.[1] !== listing.tradeKey) {
      return fail('The offer is not addressed to the listing trade key.')
    }
    if (rumor && rumor.pubkey !== offer.buyer.key) return fail('The offer author is not the buyer trade key.')
  }

  let agreement: Agreement | null = null
  let hash: string | null = null
  if (input.seller) {
    const seller: Party = { key: input.seller.key, contract: input.seller.contract }
    agreement = agreementFromOffer(rumor?.id ?? '0'.repeat(64), offer, seller)
    const terms = bondEscrow1.termsError(agreement)
    if (terms) return fail(terms)
    hash = agreementHash(agreement)
  }

  return {
    ok: true,
    dry_run: true,
    published: false,
    protocol: '0.3',
    offer,
    agreement,
    agreementHash: hash,
    consent: consentPreview(offer),
    note: 'Validation only. This tool does not publish a message, sign a lock, or send funds.',
  }
}

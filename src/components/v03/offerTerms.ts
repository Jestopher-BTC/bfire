import type { Event as NostrEvent } from 'nostr-tools/pure'
import { BondService } from '../../ark/bondEscrow1/service'
import { OPERATOR_PINS } from '../../ark/bondEscrow1/pins'
import { BOND_ESCROW_1, DUST_SATS, bondEscrow1, bondParams, lockedTotal } from '../../ark/bondEscrow1/terms'
import { lockAmounts } from '../../ark/bondEscrow1/transactions'
import { isObject, isUint, type JsonObject } from '../../protocol/v03/canonical'
import { CHAT_EXT, DELIVERY_EXT, REPUTATION_EXT } from '../../protocol/v03/ext'
import { readDeliveryListing } from '../../protocol/v03/delivery'
import { readV03Listing } from '../../protocol/v03/listing'
import type { Agreement, Role } from '../../protocol/v03/types'
import { listingDepositDiffWords } from './words'
import { OFFER_EXPIRE_SEC } from '../../protocol/constants'
import type { BondNetwork } from '../../ark/bondEscrow1/terms'

export interface ListingBond {
  network: BondNetwork
  operator: string
  buyerDeposit: number
  sellerDeposit: number
  window: number
  fallback: string
}

export function readListingBond(params: JsonObject): ListingBond | null {
  const { network, operator, buyerDeposit, sellerDeposit, window, fallback } = params
  if (network !== 'bitcoin' && network !== 'mutinynet') return null
  if (typeof operator !== 'string' || typeof fallback !== 'string') return null
  if (!isUint(buyerDeposit) || !isUint(sellerDeposit) || !isUint(window) || window === 0) return null
  if (buyerDeposit < DUST_SATS || sellerDeposit < DUST_SATS) return null
  return { network, operator, buyerDeposit, sellerDeposit, window, fallback }
}

export function listingPriceSats(event: Pick<NostrEvent, 'tags'>): number | null {
  const price = event.tags.find((tag) => tag[0] === 'price')
  const sats = Number(price?.[1])
  return Number.isSafeInteger(sats) && sats > 0 ? sats : null
}

export function listingTitle(event: unknown): string {
  const tags = (event as NostrEvent | undefined)?.tags
  return tags?.find((tag) => tag[0] === 'title')?.[1] || 'Trade'
}

/** The first photo of the listing, if it is a web address. */
export function listingImage(event: unknown): string {
  const tags = (event as NostrEvent | undefined)?.tags
  return tags?.find((tag) => tag[0] === 'image' && /^https:\/\//.test(tag[1] ?? ''))?.[1] ?? ''
}

function offerRelays(relays: string[]): string[] {
  return relays.filter((url) => /^wss:\/\/[^\s]+$/.test(url)).slice(0, 3)
}

export function offerExt(input: {
  event: NostrEvent
  required: string[]
  buyerIdentity: string
  sellerIdentity: string
  zone?: string
}): JsonObject {
  const ext: JsonObject = {}
  for (const id of input.required) {
    if (id === CHAT_EXT) ext[CHAT_EXT] = {}
    else if (id === DELIVERY_EXT) {
      const listing = readDeliveryListing(input.event)
      if (!listing.method) throw new Error('This listing needs a delivery method')
      ext[DELIVERY_EXT] = listing.method === 'ship' && input.zone ? { method: listing.method, zone: input.zone } : { method: listing.method }
    } else if (id === REPUTATION_EXT) {
      ext[REPUTATION_EXT] = { buyer: input.buyerIdentity, seller: input.sellerIdentity }
    } else throw new Error(`This app does not support the extension ${id}`)
  }
  return ext
}

/** Build the offer terms from the listing, the pins and the live operator. Amounts come from the contract helpers. */
export async function buildOfferTerms(input: {
  event: NostrEvent
  network: BondNetwork
  userRelays: string[]
  buyerIdentity: string
  price?: number
  zone?: string
  now?: number
}): Promise<{ price: number; contract: string; params: JsonObject; ext: JsonObject; expires: number; relays: string[] }> {
  const now = input.now ?? Math.floor(Date.now() / 1000)
  const listing = readV03Listing(input.event, now)
  if (!listing) throw new Error('This listing is not available')
  const chosen = listing.contracts.find((item) => item.id === BOND_ESCROW_1)
  if (!chosen) throw new Error('This listing does not use the v0.3 contract')
  const bond = readListingBond(chosen.params)
  if (!bond) throw new Error('The listing terms are not valid')
  if (bond.network !== input.network) throw new Error('This listing is on a different network')
  const pin = OPERATOR_PINS[bond.network][0]
  if (!pin || bond.operator !== pin.operator || bond.fallback !== pin.fallback) {
    throw new Error('The operator or the fallback is not one that this contract accepts')
  }
  const live = await BondService.connect(bond.operator).live()
  const exitDelay = Number(live.operator.unilateralExitDelay)
  const price = input.price ?? listingPriceSats(input.event)
  if (!price) throw new Error('The price is not valid')
  const params: JsonObject = {
    network: bond.network,
    operator: bond.operator,
    operatorKey: pin.operatorKey,
    exitDelay,
    buyerDeposit: bond.buyerDeposit,
    sellerDeposit: bond.sellerDeposit,
    deadline: now + bond.window,
    advance: 0,
    fallback: bond.fallback,
  }
  const relays = offerRelays(input.userRelays)
  if (relays.length === 0) throw new Error('Name 1 to 3 relays')
  const expires = Math.min(now + OFFER_EXPIRE_SEC, listing.expiration)
  const ext = offerExt({
    event: input.event,
    required: listing.requiredExt,
    buyerIdentity: input.buyerIdentity,
    sellerIdentity: input.event.pubkey,
    zone: input.zone,
  })
  return { price, contract: BOND_ESCROW_1, params, ext, expires, relays }
}

export function termsView(terms: Pick<Agreement, 'price' | 'params'>) {
  const amounts = lockAmounts(terms as Agreement)
  return {
    price: terms.price,
    buyerLocks: amounts.buyer,
    sellerLocks: amounts.seller,
    locked: lockedTotal(terms),
    release: bondEscrow1.release(terms as Agreement),
    refund: bondEscrow1.refund(terms as Agreement),
    deadline: bondEscrow1.deadline(terms as Agreement),
    lastLockTime: bondEscrow1.lastLockTime(terms as Agreement),
    params: bondParams(terms),
  }
}

export function listingDifferences(listing: ListingBond, offer: Pick<Agreement, 'price' | 'params'>, listingPrice: number | null, role: Role = 'buyer'): string[] {
  const params = bondParams(offer)
  const lines: string[] = []
  if (listingPrice !== null && offer.price !== listingPrice) lines.push(`The offer price is ${offer.price} sats. The listing asks ${listingPrice} sats.`)
  if (params.buyerDeposit !== listing.buyerDeposit) lines.push(listingDepositDiffWords(role, 'buyer', params.buyerDeposit, listing.buyerDeposit))
  if (params.sellerDeposit !== listing.sellerDeposit) lines.push(listingDepositDiffWords(role, 'seller', params.sellerDeposit, listing.sellerDeposit))
  return lines
}

export function asListingEvent(value: unknown): NostrEvent | null {
  if (!isObject(value) || !Array.isArray(value.tags) || typeof value.id !== 'string') return null
  return value as unknown as NostrEvent
}

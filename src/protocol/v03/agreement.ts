import { canonicalize, closedSetError, hashHex, isHex32, isObject, isUint, type JsonObject } from './canonical'
import { extTermsError } from './extTerms'
import type { ContractProfile, ProfileRegistry } from './profile'
import { BF_VERSION, type Agreement, type Allocation, type Amend, type OfferBody, type Party } from './types'

type Checked<T> = { ok: true; value: T } | { ok: false; error: string }
const fail = (error: string): { ok: false; error: string } => ({ ok: false, error })

const LISTING_ADDRESS = /^30402:[0-9a-f]{64}:.+$/s
const OFFER_FIELDS = ['listing', 'price', 'contract', 'params', 'buyer', 'ext', 'expires', 'relays'] as const
const AGREEMENT_FIELDS = ['bf', 'offer', 'listing', 'price', 'contract', 'params', 'buyer', 'seller', 'ext'] as const

export function agreementHash(agreement: Agreement): string {
  return hashHex(agreement)
}

function canonicalError(value: unknown): string | null {
  try {
    canonicalize(value)
    return null
  } catch (error) {
    return error instanceof Error ? error.message : 'Value is not protocol JSON'
  }
}

function partyError(value: unknown, name: string): string | null {
  if (!isObject(value)) return `${name} is not valid`
  const shape = closedSetError(value, ['key', 'contract'])
  if (shape) return `${name}: ${shape}`
  if (!isHex32(value.key)) return `${name} key is not valid`
  return isObject(value.contract) ? null : `${name} contract data is not valid`
}

function sharedError(value: Record<string, unknown>, supportedExt: ReadonlySet<string>): string | null {
  const { listing, price, contract, params, ext } = value
  if (!isObject(listing) || closedSetError(listing, ['id', 'address'])) return 'Listing reference is not valid'
  if (!isHex32(listing.id) || typeof listing.address !== 'string' || !LISTING_ADDRESS.test(listing.address)) {
    return 'Listing reference is not valid'
  }
  if (!isUint(price) || price === 0) return 'Price is not valid'
  if (typeof contract !== 'string') return 'Contract id is not valid'
  if (!isObject(params)) return 'Contract params are not valid'
  if (!isObject(ext)) return 'Extension terms are not valid'
  const unknown = Object.keys(ext).find((id) => !supportedExt.has(id))
  if (unknown) return `This app does not support the extension ${unknown}`
  const listingAddress = isObject(listing) && typeof listing.address === 'string' ? listing.address : undefined
  return extTermsError(ext, listingAddress) ?? partyError(value.buyer, 'Buyer')
}

function relayError(value: unknown): string | null {
  if (!Array.isArray(value) || value.length < 1 || value.length > 3) return 'Name 1 to 3 relays'
  return value.every((url) => typeof url === 'string' && /^wss:\/\/[^\s]+$/.test(url)) ? null : 'A relay address is not valid'
}

export function parseOfferBody(
  body: unknown,
  profiles: ProfileRegistry,
  supportedExt: ReadonlySet<string> = new Set(),
): Checked<{ offer: OfferBody; profile: ContractProfile }> {
  if (!isObject(body)) return fail('Offer is not valid')
  const error =
    closedSetError(body, OFFER_FIELDS) ?? canonicalError(body) ?? sharedError(body, supportedExt) ?? relayError(body.relays)
  if (error) return fail(error)
  if (!isUint(body.expires)) return fail('Offer expiry is not valid')
  const profile = profiles.get(body.contract as string)
  if (!profile) return fail('This app does not support the contract')
  const offer = body as unknown as OfferBody
  const terms = profile.termsError(offer) ?? profile.offerError(offer)
  return terms ? fail(terms) : { ok: true, value: { offer, profile } }
}

export function agreementFromOffer(offerId: string, offer: OfferBody, seller: Party): Agreement {
  const { listing, price, contract, params, buyer, ext } = offer
  return { bf: BF_VERSION, offer: offerId, listing, price, contract, params, buyer, seller, ext }
}

/** The seller returns the full agreement. It may add only its own party data to the offered terms. */
export function parseAccept(input: {
  body: unknown
  offerId: string
  offer: OfferBody
  profile: ContractProfile
  sellerTradeKey: string
}): Checked<Agreement> {
  if (!isObject(input.body) || closedSetError(input.body, ['agreement'])) return fail('Accept is not valid')
  const value = input.body.agreement
  if (!isObject(value)) return fail('Agreement is not valid')
  const error = closedSetError(value, AGREEMENT_FIELDS) ?? canonicalError(value) ?? partyError(value.seller, 'Seller')
  if (error) return fail(error)
  const agreement = value as unknown as Agreement
  if (agreement.seller.key !== input.sellerTradeKey) return fail('The seller key is not the trade key in the listing')
  if (agreement.seller.key === agreement.buyer?.key) return fail('Buyer and seller keys must differ')
  const expected = agreementFromOffer(input.offerId, input.offer, agreement.seller)
  if (canonicalize(agreement) !== canonicalize(expected)) return fail('The seller changed the offered terms')
  const ext = extTermsError(agreement.ext, agreement.listing.address)
  if (ext) return fail(ext)
  const terms = input.profile.termsError(agreement)
  return terms ? fail(terms) : { ok: true, value: agreement }
}

export function applyAmend(current: Agreement, amend: unknown, profile: ContractProfile): Checked<Agreement> {
  if (!isObject(amend)) return fail('Amendment is not valid')
  const shape = closedSetError(amend, [], ['price', 'params', 'topUp']) ?? canonicalError(amend)
  if (shape) return fail(shape)
  const { price, params, topUp } = amend as Amend
  if (price !== undefined && (!isUint(price) || price === 0)) return fail('Price is not valid')
  if (params !== undefined && !isObject(params)) return fail('Contract params are not valid')
  if (topUp !== undefined && (!isUint(topUp) || topUp === 0)) return fail('The top-up is not valid')
  const fixed = Object.keys(params ?? {}).find((key) => !profile.amendableParams.includes(key))
  if (fixed) return fail(`An amendment cannot change ${fixed}`)
  const next: Agreement = {
    ...current,
    price: price ?? current.price,
    params: { ...current.params, ...(params as JsonObject | undefined) },
    prior: agreementHash(current),
  }
  if (next.price === current.price && canonicalize(next.params) === canonicalize(current.params)) {
    return fail('The amendment changes nothing')
  }
  const error = extTermsError(next.ext, next.listing.address) ?? profile.termsError(next) ?? profile.amendError(current, next, topUp)
  return error ? fail(error) : { ok: true, value: next }
}

export function parseAllocation(value: unknown): Allocation | null {
  if (!isObject(value) || closedSetError(value, ['buyer', 'seller'])) return null
  return isUint(value.buyer) && isUint(value.seller) ? { buyer: value.buyer, seller: value.seller } : null
}

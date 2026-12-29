import type { Listing, OfferMethod, OfferTerms } from '../types'

export const OFFER_METHODS: readonly OfferMethod[] = ['meetup', 'pickup', 'delivery']
export const MIN_OFFER_SATS = 1_000
export const MIN_OFFER_BOND = 0.25
export const SHIPPING_ZONE_MAX_LEN = 120
const MAX_OFFER_SATS = 21_000_000 * 100_000_000

/** Coarse destination only. Street addresses stay in trade.delivery_info after lock. */
export function trimShippingZone(value: unknown): string {
  if (typeof value !== 'string') return ''
  return value.trim().slice(0, SHIPPING_ZONE_MAX_LEN)
}

/** Older clients omit this field. Non-delivery offers ignore it even if a peer sends one. */
export function shippingZoneFromBody(
  body: Record<string, unknown>,
  method: OfferMethod | null | undefined,
): string {
  if (method !== 'delivery') return ''
  return trimShippingZone(body.shippingZone)
}

const isSats = (value: unknown, min: number): value is number =>
  Number.isSafeInteger(value) && (value as number) >= min && (value as number) <= MAX_OFFER_SATS

/** The listing as this trade sees it. Extra pay for delivery is part of the price, so escrow and refunds cover it. */
export function applyOfferTerms(listing: Listing, terms: OfferTerms | null | undefined): Listing {
  if (!terms) return listing
  return { ...listing, priceSats: terms.itemSats + terms.extraSats, bondRatio: terms.bondRatio }
}

/** True when the offer asks for something other than the listing's own price and deposit. */
export function offerChangesListing(listing: Pick<Listing, 'priceSats' | 'bondRatio'>, terms: OfferTerms): boolean {
  return terms.itemSats !== listing.priceSats || terms.extraSats !== 0 || terms.bondRatio !== listing.bondRatio
}

/**
 * Terms travel only when they differ from the listing. An older app ignores this field,
 * so a standard offer still matches on both devices.
 */
export function offerTermsBody(
  listing: Pick<Listing, 'priceSats' | 'bondRatio'>,
  terms: OfferTerms | null | undefined,
  method: OfferMethod | null | undefined,
): Record<string, unknown> {
  return {
    ...(method ? { method } : {}),
    ...(terms && offerChangesListing(listing, terms) ? { terms } : {}),
  }
}

export function offerShippingZoneBody(
  method: OfferMethod | null | undefined,
  shippingZone: unknown,
): Record<string, unknown> {
  const zone = shippingZoneFromBody({ shippingZone }, method)
  return zone ? { shippingZone: zone } : {}
}

export function offerMethodFromBody(body: Record<string, unknown>): OfferMethod | null {
  return OFFER_METHODS.find((method) => method === body.method) ?? null
}

/** The other person's device sent these numbers, so check each one. */
export function offerTermsFromBody(body: Record<string, unknown>): { terms: OfferTerms | null; error?: string } {
  if (body.terms === undefined) return { terms: null }
  const raw = body.terms as Partial<OfferTerms> | null
  if (!raw || typeof raw !== 'object') return { terms: null, error: 'The offer terms are not valid' }
  const { itemSats, extraSats, bondRatio } = raw
  if (!isSats(itemSats, MIN_OFFER_SATS) || !isSats(extraSats, 0) || !isSats(itemSats + extraSats, MIN_OFFER_SATS)) {
    return { terms: null, error: 'The offer price is not valid' }
  }
  if (typeof bondRatio !== 'number' || !(bondRatio >= MIN_OFFER_BOND && bondRatio <= 1)) {
    return { terms: null, error: 'The offer deposit must be between 25% and 100%' }
  }
  return { terms: { itemSats, extraSats, bondRatio } }
}

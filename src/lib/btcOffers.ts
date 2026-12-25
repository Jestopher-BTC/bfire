import type { BtcSide, Listing, PaymentRail, Role } from '../types'

export const BTC_MARKET_TAG = 'bfire-btc'
export const DEFAULT_BTC_BOND_RATIO = 0.15
export const MIN_BTC_BOND_RATIO = 0.05
export const MAX_BTC_BOND_RATIO = 1
export const BTC_BOND_PRESETS = [0.05, 0.15, 0.25, 0.5, 1] as const

export const PAYMENT_RAILS: Array<{ id: PaymentRail; label: string; tag: string }> = [
  { id: 'zelle', label: 'Zelle', tag: 'zelle' },
  { id: 'cashapp', label: 'Cash App', tag: 'cashapp' },
  { id: 'venmo', label: 'Venmo', tag: 'venmo' },
  { id: 'ach', label: 'Bank Wire / ACH', tag: 'ach' },
  { id: 'sepa', label: 'SEPA', tag: 'sepa' },
  { id: 'cash', label: 'Cash in person', tag: 'cash' },
]

export function isPaymentRail(value: string | undefined | null): value is PaymentRail {
  return PAYMENT_RAILS.some((item) => item.id === value)
}

export function paymentRailLabel(rail: PaymentRail | undefined): string {
  return PAYMENT_RAILS.find((item) => item.id === rail)?.label ?? 'Zelle'
}

export function parsePaymentRail(value: string | undefined | null): PaymentRail | undefined {
  if (!value) return undefined
  const normalized = value.trim().toLowerCase().replace(/[\s/_-]+/g, '')
  if (normalized === 'cashapp' || normalized === 'cash.app') return 'cashapp'
  if (normalized === 'bankwire' || normalized === 'wire' || normalized === 'ach' || normalized === 'bankwireach') {
    return 'ach'
  }
  if (normalized === 'cashinperson' || normalized === 'f2f' || normalized === 'cash') return 'cash'
  return isPaymentRail(normalized) ? normalized : undefined
}

export function isBtcListing(
  listing: Pick<Listing, 'market' | 'category' | 'event'> | null | undefined,
): boolean {
  if (!listing) return false
  if (listing.market === 'btc' || listing.category === 'btc') return true
  return Boolean(listing.event?.tags?.some((tag) => tag[0] === 't' && tag[1] === BTC_MARKET_TAG))
}

export function listingBtcSide(listing: Pick<Listing, 'btcSide' | 'event' | 'market' | 'category'>): BtcSide {
  if (listing.btcSide === 'buy' || listing.btcSide === 'sell') return listing.btcSide
  const tagged = listing.event?.tags?.find((tag) => tag[0] === 'side')?.[1]
  if (tagged === 'buy' || tagged === 'sell') return tagged
  return 'sell'
}

export function listingPaymentRail(
  listing: Pick<Listing, 'paymentRail' | 'event'>,
): PaymentRail {
  if (listing.paymentRail && isPaymentRail(listing.paymentRail)) return listing.paymentRail
  const railTag = listing.event?.tags?.find((tag) => tag[0] === 'rail')?.[1]
  const parsed = parsePaymentRail(railTag)
  if (parsed) return parsed
  for (const tag of listing.event?.tags ?? []) {
    if (tag[0] !== 't') continue
    const fromHashtag = parsePaymentRail(tag[1])
    if (fromHashtag) return fromHashtag
  }
  return 'zelle'
}

export function clampBtcBondRatio(value: number): number {
  if (!Number.isFinite(value)) return DEFAULT_BTC_BOND_RATIO
  return Math.min(MAX_BTC_BOND_RATIO, Math.max(MIN_BTC_BOND_RATIO, value))
}

export function listingPublisherRole(listing: Pick<Listing, 'market' | 'btcSide' | 'category' | 'event'>): Role {
  if (isBtcListing(listing) && listingBtcSide(listing) === 'buy') return 'buyer'
  return 'seller'
}

export function takerRoleForListing(listing: Pick<Listing, 'market' | 'btcSide' | 'category' | 'event'>): Role {
  return listingPublisherRole(listing) === 'seller' ? 'buyer' : 'seller'
}

export function btcSideLabel(side: BtcSide): string {
  return side === 'buy' ? 'Buy BTC' : 'Sell BTC'
}

export function formatPremium(premiumPct: number | undefined): string {
  if (premiumPct == null || !Number.isFinite(premiumPct) || premiumPct === 0) return 'Spot'
  const rounded = Math.round(premiumPct * 10) / 10
  return `${rounded > 0 ? '+' : ''}${rounded}%`
}

export function formatFiatRange(minUsd?: number, maxUsd?: number): string | null {
  const min = Number.isFinite(minUsd) ? Number(minUsd) : undefined
  const max = Number.isFinite(maxUsd) ? Number(maxUsd) : undefined
  if (min == null && max == null) return null
  const fmt = (value: number) =>
    value.toLocaleString('en-US', { style: 'currency', currency: 'USD', maximumFractionDigits: 0 })
  if (min != null && max != null) return `${fmt(min)}–${fmt(max)}`
  if (min != null) return `From ${fmt(min)}`
  return `Up to ${fmt(max!)}`
}

export function btcOfferTitle(side: BtcSide, amountSats: number, rail: PaymentRail): string {
  const btc = (amountSats / 100_000_000).toLocaleString('en-US', { maximumFractionDigits: 8 })
  return `${btcSideLabel(side)} · ${btc} BTC · ${paymentRailLabel(rail)}`
}

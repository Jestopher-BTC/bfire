import { loadJson, removeKey, saveJson, STORAGE_KEYS } from './storage'
import { DEFAULT_FORFEIT } from '../protocol/constants'
import { defaultVerifiedBeneficiary } from './forfeitRegistry'
import type { FulfillmentKind, ShippingRegion } from '../types'

export const DEFAULT_LISTING_IMAGE = '/listings/camera.svg'

export interface SellDraft {
  step: number
  title: string
  priceSats: number
  description: string
  location: string
  image: string
  lud16: string
  fulfillment: FulfillmentKind
  shippingRegion: ShippingRegion
  customRegion: string
  radiusKm: number
  lat: number
  lon: number
  forfeitMode: 'verified' | 'custom'
  forfeitAddress: string
  forfeitLabel: string
}

const DEFAULT_BENEFICIARY = defaultVerifiedBeneficiary()

export const EMPTY_SELL_DRAFT: SellDraft = {
  step: 1,
  title: '',
  priceSats: 50000,
  description: '',
  location: 'San Francisco',
  image: DEFAULT_LISTING_IMAGE,
  lud16: '',
  fulfillment: 'meetup',
  shippingRegion: 'worldwide',
  customRegion: '',
  radiusKm: 15,
  lat: 37.77,
  lon: -122.42,
  forfeitMode: 'verified',
  forfeitAddress: DEFAULT_FORFEIT,
  forfeitLabel: DEFAULT_BENEFICIARY.label,
}

export function isSellDraftPresent(draft: SellDraft | null | undefined): boolean {
  if (!draft) return false
  return Boolean(
    draft.title.trim() ||
      draft.description.trim() ||
      draft.step > 1 ||
      (draft.image && draft.image !== DEFAULT_LISTING_IMAGE) ||
      draft.priceSats !== EMPTY_SELL_DRAFT.priceSats ||
      draft.location !== EMPTY_SELL_DRAFT.location,
  )
}

function asFulfillment(value: unknown): FulfillmentKind {
  return value === 'shipping' || value === 'meetup' || value === 'both' || value === 'digital' ? value : 'meetup'
}

function asRegion(value: unknown): ShippingRegion {
  return value === 'worldwide' || value === 'us' || value === 'eu' || value === 'custom' ? value : 'worldwide'
}

export function loadSellDraft(): SellDraft | null {
  const draft = loadJson<Partial<SellDraft> | null>(STORAGE_KEYS.sellDraft, null)
  if (!draft || typeof draft !== 'object') return null
  return {
    step: draft.step === 2 ? 2 : 1,
    title: typeof draft.title === 'string' ? draft.title : '',
    priceSats: Number.isFinite(draft.priceSats) ? Number(draft.priceSats) : EMPTY_SELL_DRAFT.priceSats,
    description: typeof draft.description === 'string' ? draft.description : '',
    location: typeof draft.location === 'string' && draft.location ? draft.location : EMPTY_SELL_DRAFT.location,
    image: typeof draft.image === 'string' && draft.image ? draft.image : DEFAULT_LISTING_IMAGE,
    lud16: typeof draft.lud16 === 'string' ? draft.lud16 : '',
    fulfillment: asFulfillment(draft.fulfillment),
    shippingRegion: asRegion(draft.shippingRegion),
    customRegion: typeof draft.customRegion === 'string' ? draft.customRegion : '',
    radiusKm: Number.isFinite(draft.radiusKm) ? Number(draft.radiusKm) : EMPTY_SELL_DRAFT.radiusKm,
    lat: Number.isFinite(draft.lat) ? Number(draft.lat) : EMPTY_SELL_DRAFT.lat,
    lon: Number.isFinite(draft.lon) ? Number(draft.lon) : EMPTY_SELL_DRAFT.lon,
    forfeitMode: draft.forfeitMode === 'custom' ? 'custom' : 'verified',
    forfeitAddress: typeof draft.forfeitAddress === 'string' && draft.forfeitAddress ? draft.forfeitAddress : DEFAULT_FORFEIT,
    forfeitLabel: typeof draft.forfeitLabel === 'string' && draft.forfeitLabel ? draft.forfeitLabel : DEFAULT_BENEFICIARY.label,
  }
}

export function saveSellDraft(draft: SellDraft): boolean {
  if (!isSellDraftPresent(draft)) {
    removeKey(STORAGE_KEYS.sellDraft)
    return true
  }
  const payload: SellDraft = {
    ...draft,
    step: draft.step >= 2 ? 2 : 1,
  }
  if (saveJson(STORAGE_KEYS.sellDraft, payload)) return true
  if (payload.image.startsWith('data:')) {
    return saveJson(STORAGE_KEYS.sellDraft, { ...payload, image: DEFAULT_LISTING_IMAGE })
  }
  return false
}

export function clearSellDraft(): void {
  removeKey(STORAGE_KEYS.sellDraft)
}

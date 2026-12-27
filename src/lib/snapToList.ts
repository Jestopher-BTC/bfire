import { loadJson, readRaw, removeKey, saveJson, STORAGE_KEYS } from './storage'
import type { FulfillmentKind, ShippingRegion } from '../types'

export const SNAP_PHOTO_MIN = 1
export const SNAP_PHOTO_MAX = 5
export const SNAP_L402_SINGLE_SATS = 200
export const SNAP_L402_MULTI_SATS = 500
export const SNAP_MIN_LISTING_SATS = 1000
export const SNAP_DEFAULT_EXPIRATION_HOURS = 168
export const SNAP_DEFAULT_BOND_RATIO = 1
export const SNAP_DEFAULT_L402_ENDPOINT = 'https://snap.boltda.sh/v1/snap-to-list'

export type SnapMode = 'single' | 'multi'
export type SnapPricing = 'quick' | 'market'
export type SnapScenarioId = 'single-item' | 'clear-table'
export type SnapStep = 'input' | 'payment' | 'research' | 'drafts'
export type SnapFulfillment = 'shipping' | 'meetup'

export const SNAP_RESEARCH_STAGES = [
  'Identifying objects',
  'Checking sold comps & shipping weight',
  'Filling ₿Fire settings',
] as const

export interface SnapComp {
  title: string
  soldSats: number
  condition: string
  preview: boolean
  url?: string
}

export interface SnapCatalogItem {
  id: string
  title: string
  condition: string
  description: string
  tags: string[]
  quickSats: number
  marketSats: number
  comps: SnapComp[]
  weightLbs: number
  boxPreset: string
  baseShippingSats: number
  hazmat: boolean
  hazmatNote: string
  fulfillment: SnapFulfillment
  placeholder: string
}

export interface SnapDraft {
  id: string
  title: string
  condition: string
  description: string
  tags: string[]
  quickSats: number
  marketSats: number
  priceSats: number
  comps: SnapComp[]
  weightLbs: number
  boxPreset: string
  shippingSats: number
  hazmat: boolean
  hazmatNote: string
  fulfillment: SnapFulfillment
  expirationHours: number
  bondRatio: number
  images: string[]
  keep: boolean
  placeholder: string
  cropBox?: [number, number, number, number]
  sourcePhotoIndex?: number
}

export interface SnapInput {
  mode: SnapMode
  pricing: SnapPricing
  zipPrefix: string
  photos: string[]
  scenario: SnapScenarioId | null
}

export interface SnapSellFields {
  title: string
  description: string
  priceSats: number
  images: string[]
  fulfillment: FulfillmentKind
  shippingRegion: ShippingRegion
  bondRatio: number
}

const SINGLE_ITEM: SnapCatalogItem = {
  id: 'canon-ae1',
  title: 'Canon AE-1 Program 35mm film camera',
  condition: 'Good — light brassing, shutter fires at every speed',
  description:
    'Canon AE-1 Program body with a 50mm f/1.8 lens. Light seals look intact. Includes the original strap. Battery door is clean. Ready to shoot.',
  tags: ['camera', 'film', 'canon', '35mm', 'vintage'],
  quickSats: 180_000,
  marketSats: 240_000,
  comps: [
    { title: 'Canon AE-1 Program body + 50mm', soldSats: 228_000, condition: 'Good', preview: true },
    { title: 'Canon AE-1 Program, tested', soldSats: 251_000, condition: 'Excellent', preview: true },
    { title: 'Canon AE-1 Program, worn brassing', soldSats: 176_000, condition: 'Fair', preview: true },
  ],
  weightLbs: 1.6,
  boxPreset: 'Small box',
  baseShippingSats: 8_400,
  hazmat: false,
  hazmatNote: '',
  fulfillment: 'shipping',
  placeholder: '/listings/camera.svg',
}

const TABLE_ITEMS: SnapCatalogItem[] = [
  {
    id: 'sony-xm4',
    title: 'Sony WH-1000XM4 wireless headphones',
    condition: 'Good — ear pads show light wear, ANC works',
    description:
      'Sony WH-1000XM4 over-ear headphones with the carry case and USB-C cable. Noise cancelling and Bluetooth both work. Battery holds a full commute.',
    tags: ['headphones', 'sony', 'wireless', 'audio'],
    quickSats: 140_000,
    marketSats: 190_000,
    comps: [
      { title: 'WH-1000XM4 with case', soldSats: 186_000, condition: 'Good', preview: true },
      { title: 'WH-1000XM4, replaced pads', soldSats: 198_000, condition: 'Excellent', preview: true },
      { title: 'WH-1000XM4, scuffed cups', soldSats: 132_000, condition: 'Fair', preview: true },
    ],
    weightLbs: 0.9,
    boxPreset: 'Small box',
    baseShippingSats: 6_200,
    hazmat: true,
    hazmatNote: 'Lithium battery · Ground only',
    fulfillment: 'shipping',
    placeholder: '/listings/reel.svg',
  },
  {
    id: 'keychron-k2',
    title: 'Keychron K2 mechanical keyboard',
    condition: 'Excellent — keycaps clean, switches feel even',
    description:
      'Keychron K2 wireless mechanical keyboard, brown switches. Bluetooth and USB-C both work. Includes the cable. No shine on the keycaps.',
    tags: ['keyboard', 'keychron', 'mechanical', 'wireless'],
    quickSats: 72_000,
    marketSats: 98_000,
    comps: [
      { title: 'Keychron K2 brown switches', soldSats: 94_000, condition: 'Excellent', preview: true },
      { title: 'Keychron K2, used daily', soldSats: 81_000, condition: 'Good', preview: true },
      { title: 'Keychron K2 with extra keycaps', soldSats: 102_000, condition: 'Excellent', preview: true },
    ],
    weightLbs: 2.1,
    boxPreset: 'Medium box',
    baseShippingSats: 9_100,
    hazmat: true,
    hazmatNote: 'Lithium battery · Ground only',
    fulfillment: 'shipping',
    placeholder: '/listings/keyboard.svg',
  },
  {
    id: 'city-bike',
    title: 'Vintage city bicycle, 54cm',
    condition: 'Good — rides true, tires hold air',
    description:
      'Steel city bike, 54cm frame. Brakes and shifters work. A few paint chips on the top tube. Too bulky to box for a normal parcel.',
    tags: ['bicycle', 'vintage', 'city bike', 'local pickup'],
    quickSats: 210_000,
    marketSats: 295_000,
    comps: [
      { title: '54cm steel city bike', soldSats: 280_000, condition: 'Good', preview: true },
      { title: 'Vintage commuter, new tires', soldSats: 310_000, condition: 'Excellent', preview: true },
      { title: 'City bike, needs a tune', soldSats: 198_000, condition: 'Fair', preview: true },
    ],
    weightLbs: 28,
    boxPreset: 'Too large to ship',
    baseShippingSats: 0,
    hazmat: false,
    hazmatNote: '',
    fulfillment: 'meetup',
    placeholder: '/listings/bike.svg',
  },
]

export const SNAP_SCENARIOS: Array<{
  id: SnapScenarioId
  label: string
  detail: string
  mode: SnapMode
}> = [
  {
    id: 'single-item',
    label: 'Single item',
    detail: 'One camera, several angles, one listing.',
    mode: 'single',
  },
  {
    id: 'clear-table',
    label: 'Clear a table — 3 items at once',
    detail: 'Headphones, keyboard, and a bike from one pile.',
    mode: 'multi',
  },
]

export function l402FeeSats(mode: SnapMode): number {
  return mode === 'multi' ? SNAP_L402_MULTI_SATS : SNAP_L402_SINGLE_SATS
}

/** Preview-only BOLT11. Amount is encoded so the card can show a realistic invoice string. */
export function mockBolt11(sats: number): string {
  const amount = Math.max(1, Math.round(sats))
  const nano = amount * 10
  return `lnbc${nano}n1pvwsnap2listpreview${String(amount).padStart(4, '0')}xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx`
}

export function normalizeZipPrefix(value: string): string {
  return value.replace(/\D/g, '').slice(0, 3)
}

export function isValidZipPrefix(value: string): boolean {
  const zip = value.trim()
  return zip === '' || /^\d{3}$/.test(zip)
}

export function shippingEstimateSats(baseSats: number, zipPrefix: string): number {
  if (baseSats <= 0) return 0
  const zip = normalizeZipPrefix(zipPrefix)
  if (zip.length !== 3) return baseSats
  const region = Number(zip[0])
  const bump = region <= 1 ? 1.18 : region <= 3 ? 1.08 : region <= 6 ? 1 : region <= 8 ? 1.12 : 1.22
  return Math.max(1000, Math.round((baseSats * bump) / 100) * 100)
}

export function priceFor(item: Pick<SnapCatalogItem, 'quickSats' | 'marketSats'>, pricing: SnapPricing): number {
  const sats = pricing === 'quick' ? item.quickSats : item.marketSats
  return Math.max(SNAP_MIN_LISTING_SATS, Math.round(sats))
}

export function catalogFor(input: Pick<SnapInput, 'mode' | 'scenario'>): SnapCatalogItem[] {
  if (input.scenario === 'clear-table' || input.mode === 'multi') return TABLE_ITEMS
  return [SINGLE_ITEM]
}

function photosForItem(photos: string[], index: number, total: number, fallback: string): string[] {
  if (!photos.length) return [fallback]
  if (total === 1) return photos.slice(0, SNAP_PHOTO_MAX)
  const assigned = photos.filter((_, photoIndex) => photoIndex % total === index)
  return assigned.length ? assigned : [photos[index % photos.length] ?? fallback]
}

export function generateSnapDrafts(input: SnapInput): SnapDraft[] {
  const items = catalogFor(input)
  const photos = input.photos.filter(Boolean).slice(0, SNAP_PHOTO_MAX)
  return items.map((item, index) => {
    const images = photosForItem(photos, index, items.length, item.placeholder)
    return {
      id: item.id,
      title: item.title,
      condition: item.condition,
      description: item.description,
      tags: [...item.tags],
      quickSats: item.quickSats,
      marketSats: item.marketSats,
      priceSats: priceFor(item, input.pricing),
      comps: item.comps.map((comp) => ({ ...comp, preview: true as const })),
      weightLbs: item.weightLbs,
      boxPreset: item.boxPreset,
      shippingSats: shippingEstimateSats(item.baseShippingSats, input.zipPrefix),
      hazmat: item.hazmat,
      hazmatNote: item.hazmatNote,
      fulfillment: item.fulfillment,
      expirationHours: SNAP_DEFAULT_EXPIRATION_HOURS,
      bondRatio: SNAP_DEFAULT_BOND_RATIO,
      images,
      keep: true,
      placeholder: item.placeholder,
    }
  })
}

export function applyPricing(drafts: SnapDraft[], pricing: SnapPricing): SnapDraft[] {
  return drafts.map((draft) => ({
    ...draft,
    priceSats: priceFor(draft, pricing),
  }))
}

export function updateDraft(drafts: SnapDraft[], id: string, patch: Partial<SnapDraft>): SnapDraft[] {
  return drafts.map((draft) => (draft.id === id ? { ...draft, ...patch, id: draft.id } : draft))
}

export function toggleKeep(drafts: SnapDraft[], id: string): SnapDraft[] {
  return drafts.map((draft) => (draft.id === id ? { ...draft, keep: !draft.keep } : draft))
}

export function selectedDrafts(drafts: SnapDraft[]): SnapDraft[] {
  return drafts.filter((draft) => draft.keep && draft.title.trim() && draft.priceSats >= SNAP_MIN_LISTING_SATS)
}

export function composeSellDescription(draft: SnapDraft): string {
  const tags = draft.tags.map((tag) => tag.trim()).filter(Boolean)
  const lines = [
    draft.condition.trim() ? `Condition: ${draft.condition.trim()}` : '',
    draft.description.trim(),
    tags.length ? `Tags: ${tags.join(', ')}` : '',
    draft.weightLbs > 0 ? `Weight: ${draft.weightLbs} lbs · ${draft.boxPreset}` : '',
    draft.hazmat && draft.hazmatNote ? draft.hazmatNote : '',
  ].filter(Boolean)
  return lines.join('\n\n')
}

export function draftToSellFields(draft: SnapDraft): SnapSellFields {
  const images = draft.images.filter(Boolean)
  return {
    title: draft.title.trim(),
    description: composeSellDescription(draft),
    priceSats: Math.max(SNAP_MIN_LISTING_SATS, Math.round(draft.priceSats)),
    images: images.length ? images : [draft.placeholder],
    fulfillment: draft.fulfillment === 'meetup' ? 'meetup' : 'shipping',
    shippingRegion: draft.fulfillment === 'meetup' ? 'worldwide' : 'us',
    bondRatio: draft.bondRatio === 0.5 || draft.bondRatio === 0.25 ? draft.bondRatio : 1,
  }
}

export function sellerBondSats(priceSats: number, bondRatio: number): number {
  return Math.round(Math.max(0, priceSats) * (bondRatio > 0 ? bondRatio : 1))
}

export function canStartSnap(input: Pick<SnapInput, 'photos' | 'scenario' | 'zipPrefix'>): boolean {
  if (!isValidZipPrefix(input.zipPrefix)) return false
  if (input.scenario) return true
  return input.photos.length >= SNAP_PHOTO_MIN && input.photos.length <= SNAP_PHOTO_MAX
}

export function normalizeEndpointUrl(value: string): string {
  return value.trim()
}

export function isPreviewMode(endpointUrl: string): boolean {
  return normalizeEndpointUrl(endpointUrl) === ''
}

export function isPlausibleEndpointUrl(value: string): boolean {
  const url = normalizeEndpointUrl(value)
  if (!url) return true
  try {
    const parsed = new URL(url)
    return parsed.protocol === 'https:' || parsed.protocol === 'http:'
  } catch {
    return false
  }
}

export function loadSnapToListEnabled(): boolean {
  return loadJson<unknown>(STORAGE_KEYS.snapToListEnabled, false) === true
}

export function saveSnapToListEnabled(enabled: boolean): boolean {
  saveJson(STORAGE_KEYS.snapToListEnabled, enabled === true)
  return enabled === true
}

export function loadSnapEndpointUrl(): string {
  const raw = readRaw(STORAGE_KEYS.snapL402Endpoint)
  if (raw == null || raw === '') return SNAP_DEFAULT_L402_ENDPOINT
  try {
    const stored = JSON.parse(raw) as unknown
    if (typeof stored === 'string') return normalizeEndpointUrl(stored)
  } catch {
    // Fall through to the built-in default when storage is unreadable.
  }
  return SNAP_DEFAULT_L402_ENDPOINT
}

export function saveSnapEndpointUrl(value: string): string {
  const next = normalizeEndpointUrl(value)
  saveJson(STORAGE_KEYS.snapL402Endpoint, next)
  return next
}

export function resetSnapEndpointUrl(): string {
  removeKey(STORAGE_KEYS.snapL402Endpoint)
  return SNAP_DEFAULT_L402_ENDPOINT
}

export function parseTags(value: string): string[] {
  return value
    .split(',')
    .map((tag) => tag.trim())
    .filter(Boolean)
    .slice(0, 8)
}

import type { Event as NostrEvent } from 'nostr-tools/pure'
import { closedSetError, isObject, isUint } from './canonical'
import {
  canonicalError,
  fail,
  partyError,
  textError,
  tradeRefError,
  trimmed,
  uniqueTradeMessages,
  type Checked,
} from './ext'
import { looksLikeStreetAddress } from './reputation'
import type { TradeState } from './trade'
import type { TradeMessage } from './types'

export const DELIVERY_DETAILS_TYPE = 'delivery/1/details'
export const DELIVERY_HANDOFF_TYPE = 'delivery/1/handoff'
export const DELIVERY_ARRIVED_TYPE = 'delivery/1/arrived'

export const DELIVERY_METHODS = ['meetup', 'pickup', 'ship', 'digital'] as const
export const HANDOFF_METHODS = ['ship', 'meetup'] as const
export const DELIVERY_REGIONS = ['worldwide', 'us', 'eu', 'custom'] as const

export const DELIVERY_TEXT_MAX = 2_000
export const DELIVERY_ZONE_MAX = 120
export const DELIVERY_TRACKING_MAX = 120
export const MAX_DELIVERY_PHOTOS = 3
export const MAX_DELIVERY_PHOTO_BYTES = 12_000
export const MAX_DELIVERY_PHOTOS_TOTAL_BYTES = 24_000
export const MAX_GEOHASH_CHARS = 6

export type DeliveryMethod = (typeof DELIVERY_METHODS)[number]
export type HandoffMethod = (typeof HANDOFF_METHODS)[number]
export type DeliveryRegion = (typeof DELIVERY_REGIONS)[number]

export interface DeliveryExt {
  method: DeliveryMethod
  zone?: string
}

export interface DeliveryListing {
  method?: DeliveryMethod
  region?: DeliveryRegion
  customRegion?: string
  radiusKm?: number
  geohash?: string
}

export interface DeliveryPin {
  lat: string
  lon: string
}

export interface DeliveryDetails {
  id: string
  method: HandoffMethod
  details: string
  pin?: DeliveryPin
  words?: string
  createdAt: number
}

export interface DeliveryHandoff {
  id: string
  method: HandoffMethod
  details: string
  tracking?: string
  photos: string[]
  createdAt: number
}

export interface DeliveryView {
  details: DeliveryDetails[]
  handoff: DeliveryHandoff | null
  arrived: { id: string; createdAt: number } | null
}

const COORD = /^-?(?:0|[1-9]\d*)(?:\.\d{1,6})?$/
const WORDS = /^(?:\/\/\/)?[a-z]+\.[a-z]+\.[a-z]+$/i
const GEOHASH = /^[0123456789bcdefghjkmnpqrstuvwxyz]{1,6}$/
const PHOTO = /^data:image\/(jpeg|png|webp);base64,([A-Za-z0-9+/]+={0,2})$/
const LOCKED_OR_LATER = new Set<TradeState>(['locked', 'settled', 'expired'])

function methodOf<T extends string>(value: unknown, allowed: readonly T[]): T | null {
  return typeof value === 'string' && (allowed as readonly string[]).includes(value) ? (value as T) : null
}

function zoneError(value: unknown): string | null {
  if (value === undefined) return null
  return textError(value, DELIVERY_ZONE_MAX, 'The delivery zone is empty', 'The delivery zone is too long')
}

export function deliveryExtError(value: unknown): string | null {
  if (!isObject(value)) return 'Delivery terms are not valid'
  const shape = closedSetError(value, ['method'], ['zone']) ?? canonicalError(value)
  if (shape) return shape
  const method = methodOf(value.method, DELIVERY_METHODS)
  if (!method) return 'The delivery method is not valid'
  const zone = zoneError(value.zone)
  if (zone) return zone
  if (value.zone !== undefined && method !== 'ship') return 'A delivery zone is only for shipping'
  if (typeof value.zone === 'string' && looksLikeStreetAddress(value.zone)) return 'The delivery zone must not contain a street address'
  return null
}

export function parseDeliveryExt(value: unknown): Checked<DeliveryExt> {
  const error = deliveryExtError(value)
  if (error) return fail(error)
  const body = value as { method: DeliveryMethod; zone?: string }
  return {
    ok: true,
    value: body.zone === undefined ? { method: body.method } : { method: body.method, zone: trimmed(body.zone) },
  }
}

function firstTag(event: Pick<NostrEvent, 'tags'>, name: string): string | undefined {
  return event.tags.find((tag) => tag[0] === name)?.[1]
}

/** Coarse listing tags. A street address does not belong here, and this reader does not look for one. */
export function readDeliveryListing(event: Pick<NostrEvent, 'tags'>): DeliveryListing {
  const listing: DeliveryListing = {}
  const method = methodOf(firstTag(event, 'fulfillment'), DELIVERY_METHODS)
  if (method) listing.method = method
  const region = methodOf(firstTag(event, 'region'), DELIVERY_REGIONS)
  if (region) listing.region = region
  const custom = firstTag(event, 'custom_region')
  if (custom && !zoneError(custom)) listing.customRegion = trimmed(custom)
  const radius = firstTag(event, 'radius')
  if (radius && /^[1-9][0-9]{0,4}$/.test(radius)) listing.radiusKm = Number(radius)
  const geohash = firstTag(event, 'g')
  if (geohash && GEOHASH.test(geohash)) listing.geohash = geohash
  return listing
}

function coordError(value: unknown, min: number, max: number, name: string): string | null {
  if (typeof value !== 'string' || !COORD.test(value)) return `${name} is not valid`
  const number = Number(value)
  if (!Number.isFinite(number) || number < min || number > max) return `${name} is not valid`
  return null
}

function pinError(value: unknown): string | null {
  if (value === undefined) return null
  if (!isObject(value)) return 'The map pin is not valid'
  const shape = closedSetError(value, ['lat', 'lon'])
  if (shape) return `Map pin: ${shape}`
  return coordError(value.lat, -90, 90, 'Latitude') ?? coordError(value.lon, -180, 180, 'Longitude')
}

function wordsError(value: unknown): string | null {
  if (value === undefined) return null
  if (typeof value !== 'string' || !WORDS.test(value.trim())) return 'The what3words address is not valid'
  return null
}

function normalizeWords(value: string): string {
  return value.trim().replace(/^\/\/\//, '').toLowerCase()
}

function photoBytes(dataUrl: string): number {
  const comma = dataUrl.indexOf(',')
  const base64 = comma >= 0 ? dataUrl.slice(comma + 1) : dataUrl
  const padding = base64.endsWith('==') ? 2 : base64.endsWith('=') ? 1 : 0
  return Math.max(0, Math.floor((base64.length * 3) / 4) - padding)
}

function decodeBase64(base64: string): Uint8Array | null {
  try {
    const binary = atob(base64)
    const bytes = new Uint8Array(binary.length)
    for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i)
    return bytes
  } catch {
    return null
  }
}

function magicMatches(kind: string, bytes: Uint8Array): boolean {
  if (kind === 'jpeg') return bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff
  if (kind === 'png') {
    return (
      bytes.length >= 8 &&
      bytes[0] === 0x89 &&
      bytes[1] === 0x50 &&
      bytes[2] === 0x4e &&
      bytes[3] === 0x47 &&
      bytes[4] === 0x0d &&
      bytes[5] === 0x0a &&
      bytes[6] === 0x1a &&
      bytes[7] === 0x0a
    )
  }
  return (
    bytes.length >= 12 &&
    bytes[0] === 0x52 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x46 &&
    bytes[8] === 0x57 &&
    bytes[9] === 0x45 &&
    bytes[10] === 0x42 &&
    bytes[11] === 0x50
  )
}

export function deliveryPhotosError(value: unknown): string | null {
  if (value === undefined) return null
  if (!Array.isArray(value)) return 'Delivery photos must be a list of private images'
  if (value.length > MAX_DELIVERY_PHOTOS) return 'You can attach up to 3 delivery photos'
  let total = 0
  for (const item of value) {
    if (typeof item !== 'string') return 'Delivery photos must be private JPEG, PNG, or WebP images'
    const match = PHOTO.exec(item)
    if (!match?.[1] || !match[2] || match[2].length % 4 !== 0) return 'Delivery photos must be private JPEG, PNG, or WebP images'
    const bytes = decodeBase64(match[2])
    if (!bytes?.length || !magicMatches(match[1], bytes)) return 'Delivery photos must be private JPEG, PNG, or WebP images'
    if (bytes.length > MAX_DELIVERY_PHOTO_BYTES || photoBytes(item) > MAX_DELIVERY_PHOTO_BYTES) {
      return 'A delivery photo is too large to send'
    }
    total += bytes.length
  }
  return total > MAX_DELIVERY_PHOTOS_TOTAL_BYTES ? 'Delivery photos are too large to send' : null
}

export function detailsError(body: unknown): string | null {
  if (!isObject(body)) return 'Delivery details are not valid'
  return (
    closedSetError(body, ['method', 'details'], ['pin', 'words']) ??
    canonicalError(body) ??
    (methodOf(body.method, HANDOFF_METHODS) ? null : 'The delivery method is not valid') ??
    textError(body.details, DELIVERY_TEXT_MAX, 'Delivery details are required', 'Delivery details are too long') ??
    pinError(body.pin) ??
    wordsError(body.words)
  )
}

export function handoffError(body: unknown): string | null {
  if (!isObject(body)) return 'The handoff is not valid'
  return (
    closedSetError(body, ['method', 'details'], ['tracking', 'photos']) ??
    canonicalError(body) ??
    (methodOf(body.method, HANDOFF_METHODS) ? null : 'The delivery method is not valid') ??
    textError(body.details, DELIVERY_TEXT_MAX, 'Handoff details are required', 'Handoff details are too long') ??
    (body.tracking === undefined
      ? null
      : textError(body.tracking, DELIVERY_TRACKING_MAX, 'The tracking text is empty', 'The tracking text is too long')) ??
    deliveryPhotosError(body.photos)
  )
}

export function arrivedError(body: unknown): string | null {
  if (!isObject(body)) return 'The arrival message is not valid'
  return closedSetError(body, []) ?? canonicalError(body)
}

function readyError(state: TradeState): string | null {
  return LOCKED_OR_LATER.has(state) ? null : 'Delivery details wait until the funds are locked'
}

export function parseDetails(
  message: TradeMessage,
  parties: { buyer: string; seller: string; tradeId: string; state: TradeState },
): Checked<DeliveryDetails> {
  if (message.type !== DELIVERY_DETAILS_TYPE) return fail('This is not a delivery details message')
  const error =
    tradeRefError(message, parties.tradeId) ??
    partyError(message, parties.buyer, parties.seller) ??
    (message.author === parties.buyer ? null : 'Only the buyer can send delivery details') ??
    readyError(parties.state) ??
    detailsError(message.body)
  if (error) return fail(error)
  const pin = isObject(message.body.pin) ? { lat: message.body.pin.lat as string, lon: message.body.pin.lon as string } : undefined
  const words = typeof message.body.words === 'string' ? normalizeWords(message.body.words) : undefined
  return {
    ok: true,
    value: {
      id: message.id,
      method: message.body.method as HandoffMethod,
      details: trimmed(message.body.details as string),
      ...(pin ? { pin } : {}),
      ...(words ? { words } : {}),
      createdAt: message.createdAt,
    },
  }
}

export function parseHandoff(
  message: TradeMessage,
  parties: { buyer: string; seller: string; tradeId: string; state: TradeState },
): Checked<DeliveryHandoff> {
  if (message.type !== DELIVERY_HANDOFF_TYPE) return fail('This is not a handoff message')
  const error =
    tradeRefError(message, parties.tradeId) ??
    partyError(message, parties.buyer, parties.seller) ??
    (message.author === parties.seller ? null : 'Only the seller can mark handoff') ??
    readyError(parties.state) ??
    handoffError(message.body)
  if (error) return fail(error)
  const photos = Array.isArray(message.body.photos) ? (message.body.photos as string[]) : []
  const tracking = typeof message.body.tracking === 'string' ? trimmed(message.body.tracking) : undefined
  return {
    ok: true,
    value: {
      id: message.id,
      method: message.body.method as HandoffMethod,
      details: trimmed(message.body.details as string),
      ...(tracking ? { tracking } : {}),
      photos,
      createdAt: message.createdAt,
    },
  }
}

export function parseArrived(
  message: TradeMessage,
  parties: { buyer: string; seller: string; tradeId: string; state: TradeState; handoff: boolean },
): Checked<{ id: string; createdAt: number }> {
  if (message.type !== DELIVERY_ARRIVED_TYPE) return fail('This is not an arrival message')
  const error =
    tradeRefError(message, parties.tradeId) ??
    partyError(message, parties.buyer, parties.seller) ??
    (message.author === parties.buyer ? null : 'Only the buyer can mark arrival') ??
    readyError(parties.state) ??
    (parties.handoff ? null : 'Arrival waits until the seller marks handoff') ??
    arrivedError(message.body)
  if (error) return fail(error)
  return { ok: true, value: { id: message.id, createdAt: message.createdAt } }
}

export function readDelivery(input: {
  tradeId: string
  messages: Iterable<TradeMessage>
  buyer: string
  seller: string
  state: TradeState
}): DeliveryView {
  const parties = { buyer: input.buyer, seller: input.seller, tradeId: input.tradeId, state: input.state }
  const details: DeliveryDetails[] = []
  let handoff: DeliveryHandoff | null = null
  let arrived: DeliveryView['arrived'] = null
  for (const message of uniqueTradeMessages(input.tradeId, input.messages)) {
    if (message.type === DELIVERY_DETAILS_TYPE) {
      const parsed = parseDetails(message, parties)
      if (parsed.ok) details.push(parsed.value)
    } else if (message.type === DELIVERY_HANDOFF_TYPE) {
      const parsed = parseHandoff(message, parties)
      if (parsed.ok) handoff = parsed.value
    }
  }
  if (handoff) {
    for (const message of uniqueTradeMessages(input.tradeId, input.messages)) {
      if (message.type !== DELIVERY_ARRIVED_TYPE) continue
      const parsed = parseArrived(message, { ...parties, handoff: true })
      if (parsed.ok) arrived = parsed.value
    }
  }
  return { details, handoff, arrived }
}

export function radiusError(value: unknown): string | null {
  return isUint(value) && value >= 1 && value <= 20_000 ? null : 'The meetup radius is not valid'
}

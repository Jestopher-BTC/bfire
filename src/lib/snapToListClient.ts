import {
  SNAP_DEFAULT_BOND_RATIO,
  SNAP_DEFAULT_EXPIRATION_HOURS,
  SNAP_MIN_LISTING_SATS,
  SNAP_PHOTO_MAX,
  isPreviewMode,
  priceFor,
  shippingEstimateSats,
  type SnapComp,
  type SnapDraft,
  type SnapFulfillment,
  type SnapMode,
  type SnapPricing,
} from './snapToList'
import { clampCropBox, type SnapCropBox, type SnapPreparedImage } from './snapImage'

export interface SnapLiveImage {
  mime: string
  dataBase64: string
}

export interface SnapLiveRequest {
  mode: SnapMode
  pricing: SnapPricing
  zipPrefix: string
  images: SnapLiveImage[]
}

export interface L402Challenge {
  invoice: string
  paymentHash: string
  amountSats: number
  expiresAt: string
  macaroon: string
  checkoutUrl: string
  transactionId: string
}

export interface LiveSnapResult {
  mode: SnapMode
  pricing: SnapPricing
  btcUsdRate: number | null
  drafts: SnapDraft[]
}

export type SnapLiveResponse =
  | { kind: 'challenge'; challenge: L402Challenge }
  | { kind: 'result'; result: LiveSnapResult }
  | { kind: 'error'; status: number; message: string }

export function buildSnapLiveRequest(input: {
  mode: SnapMode
  pricing: SnapPricing
  zipPrefix: string
  images: Array<Pick<SnapPreparedImage, 'mime' | 'dataBase64'>>
}): SnapLiveRequest {
  return {
    mode: input.mode,
    pricing: input.pricing,
    zipPrefix: input.zipPrefix,
    images: input.images.slice(0, SNAP_PHOTO_MAX).map((image) => ({
      mime: image.mime,
      dataBase64: image.dataBase64,
    })),
  }
}

export function shouldUseLiveSnap(endpointUrl: string, photoCount: number, scenario: string | null): boolean {
  return !isPreviewMode(endpointUrl) && photoCount > 0 && !scenario
}

function headerValue(headers: Headers | Record<string, string> | undefined, name: string): string {
  if (!headers) return ''
  if (typeof Headers !== 'undefined' && headers instanceof Headers) {
    return headers.get(name) ?? headers.get(name.toLowerCase()) ?? ''
  }
  const record = headers as Record<string, string>
  const match = Object.keys(record).find((key) => key.toLowerCase() === name.toLowerCase())
  return match ? String(record[match] ?? '') : ''
}

export function parseWwwAuthenticateL402(header: string): { macaroon: string; invoice: string } {
  const text = header.trim()
  if (!text) return { macaroon: '', invoice: '' }
  const scheme = /(?:^|,\s*)(?:L402|LSAT)\s+/i.exec(text)
  const params = scheme ? text.slice(scheme.index + scheme[0].length) : text
  const read = (key: string) => {
    const quoted = new RegExp(`${key}\\s*=\\s*"([^"]+)"`, 'i').exec(params)
    if (quoted?.[1]) return quoted[1]
    const bare = new RegExp(`${key}\\s*=\\s*([^,\\s]+)`, 'i').exec(params)
    return bare?.[1] ?? ''
  }
  return { macaroon: read('macaroon'), invoice: read('invoice') }
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : null
}

function asString(value: unknown): string {
  return typeof value === 'string' ? value.trim() : ''
}

function asNumber(value: unknown): number | null {
  const parsed = typeof value === 'number' ? value : typeof value === 'string' ? Number(value) : NaN
  return Number.isFinite(parsed) ? parsed : null
}

export function parseL402Challenge(
  status: number,
  body: unknown,
  headers?: Headers | Record<string, string>,
): L402Challenge | null {
  if (status !== 402) return null
  const record = asRecord(body) ?? {}
  const auth = parseWwwAuthenticateL402(headerValue(headers, 'www-authenticate'))
  const invoice = asString(record.invoice) || auth.invoice
  const macaroon = asString(record.macaroon) || auth.macaroon
  if (!invoice || !macaroon) return null
  const amountSats = asNumber(record.amountSats) ?? 0
  return {
    invoice,
    paymentHash: asString(record.paymentHash),
    amountSats: amountSats > 0 ? Math.round(amountSats) : 0,
    expiresAt: asString(record.expiresAt),
    macaroon,
    checkoutUrl: asString(record.checkoutUrl),
    transactionId: asString(record.transactionId),
  }
}

function parseComp(value: unknown): SnapComp | null {
  const record = asRecord(value)
  if (!record) return null
  const title = asString(record.title)
  if (!title) return null
  const soldSats = Math.max(0, Math.round(asNumber(record.soldSats) ?? 0))
  const preview = record.preview === true
  const url = asString(record.url)
  return {
    title,
    soldSats,
    condition: asString(record.condition) || 'Used',
    preview,
    url: !preview && /^https:\/\//i.test(url) ? url : undefined,
  }
}

function parseFulfillment(value: unknown): SnapFulfillment {
  return value === 'meetup' ? 'meetup' : 'shipping'
}

export function parseLiveSnapDraft(value: unknown, index: number, pricing: SnapPricing): SnapDraft | null {
  const record = asRecord(value)
  if (!record) return null
  const title = asString(record.title)
  if (!title) return null
  const quickSats = Math.max(SNAP_MIN_LISTING_SATS, Math.round(asNumber(record.quickSats) ?? asNumber(record.priceSats) ?? SNAP_MIN_LISTING_SATS))
  const marketSats = Math.max(SNAP_MIN_LISTING_SATS, Math.round(asNumber(record.marketSats) ?? asNumber(record.priceSats) ?? quickSats))
  const comps = Array.isArray(record.comps) ? record.comps.map(parseComp).filter((item): item is SnapComp => Boolean(item)) : []
  const cropBox = clampCropBox(record.cropBox) ?? undefined
  const photoIndex = asNumber(record.sourcePhotoIndex) ?? asNumber(record.photoIndex)
  const images = Array.isArray(record.images)
    ? record.images.map((item) => asString(item)).filter(Boolean)
    : []
  const fulfillment = parseFulfillment(record.fulfillment)
  const weightLbs = Math.max(0, asNumber(record.weightLbs) ?? 0)
  const baseShipping = Math.max(0, Math.round(asNumber(record.shippingSats) ?? asNumber(record.baseShippingSats) ?? 0))
  return {
    id: asString(record.id) || `live-${index + 1}`,
    title,
    condition: asString(record.condition),
    description: asString(record.description),
    tags: Array.isArray(record.tags) ? record.tags.map((tag) => asString(tag)).filter(Boolean).slice(0, 8) : [],
    quickSats,
    marketSats,
    priceSats: Math.max(
      SNAP_MIN_LISTING_SATS,
      Math.round(asNumber(record.priceSats) ?? priceFor({ quickSats, marketSats }, pricing)),
    ),
    comps,
    weightLbs,
    boxPreset: asString(record.boxPreset) || (fulfillment === 'meetup' ? 'Too large to ship' : 'Box'),
    shippingSats: fulfillment === 'meetup' ? 0 : shippingEstimateSats(baseShipping, asString(record.zipPrefix)),
    hazmat: record.hazmat === true,
    hazmatNote: asString(record.hazmatNote),
    fulfillment,
    expirationHours: Math.max(1, Math.round(asNumber(record.expirationHours) ?? SNAP_DEFAULT_EXPIRATION_HOURS)),
    bondRatio: asNumber(record.bondRatio) === 0.5 || asNumber(record.bondRatio) === 0.25 ? (asNumber(record.bondRatio) as number) : SNAP_DEFAULT_BOND_RATIO,
    images,
    keep: record.keep !== false,
    placeholder: asString(record.placeholder) || '/listings/camera.svg',
    cropBox,
    sourcePhotoIndex: photoIndex != null && photoIndex >= 0 ? Math.round(photoIndex) : undefined,
  }
}

export function parseLiveSnapResult(body: unknown, fallback: { mode: SnapMode; pricing: SnapPricing }): LiveSnapResult | null {
  const record = asRecord(body)
  if (!record) return null
  const mode: SnapMode = record.mode === 'multi' || record.mode === 'single' ? record.mode : fallback.mode
  const pricing: SnapPricing = record.pricing === 'quick' || record.pricing === 'market' ? record.pricing : fallback.pricing
  const drafts = Array.isArray(record.drafts)
    ? record.drafts.map((draft, index) => parseLiveSnapDraft(draft, index, pricing)).filter((item): item is SnapDraft => Boolean(item))
    : []
  if (!drafts.length) return null
  return {
    mode,
    pricing,
    btcUsdRate: asNumber(record.btcUsdRate),
    drafts,
  }
}

export function l402AuthorizationHeader(macaroon: string, preimage?: string): string {
  const token = macaroon.trim()
  const proof = preimage?.trim()
  return proof ? `L402 ${token}:${proof}` : `L402 ${token}`
}

async function readJson(response: Response): Promise<unknown> {
  const text = await response.text()
  if (!text) return null
  try {
    return JSON.parse(text) as unknown
  } catch {
    return { message: text }
  }
}

export async function postSnapLive(options: {
  endpointUrl: string
  body: SnapLiveRequest
  authorization?: string
  fetchImpl?: typeof fetch
}): Promise<SnapLiveResponse> {
  const fetchImpl = options.fetchImpl ?? fetch
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    Accept: 'application/json',
  }
  if (options.authorization) headers.Authorization = options.authorization
  let response: Response
  try {
    response = await fetchImpl(options.endpointUrl, {
      method: 'POST',
      headers,
      body: JSON.stringify(options.body),
    })
  } catch (error) {
    return {
      kind: 'error',
      status: 0,
      message: error instanceof Error ? error.message : 'Could not reach the Snap-to-List service.',
    }
  }
  const payload = await readJson(response)
  if (response.status === 402) {
    const challenge = parseL402Challenge(response.status, payload, response.headers)
    if (!challenge) {
      return { kind: 'error', status: 402, message: 'The Snap-to-List service asked for payment without a usable invoice.' }
    }
    return { kind: 'challenge', challenge }
  }
  if (!response.ok) {
    const record = asRecord(payload)
    const message = asString(record?.message) || asString(record?.error) || `Snap-to-List request failed (${response.status}).`
    return { kind: 'error', status: response.status, message }
  }
  const result = parseLiveSnapResult(payload, { mode: options.body.mode, pricing: options.body.pricing })
  if (!result) {
    return { kind: 'error', status: response.status, message: 'The Snap-to-List service returned no draft listings.' }
  }
  return { kind: 'result', result }
}

export async function applyLiveDraftImages(
  drafts: SnapDraft[],
  sourcePhotos: string[],
  cropPhoto: (source: string, cropBox: SnapCropBox) => Promise<string>,
): Promise<SnapDraft[]> {
  const photos = sourcePhotos.filter(Boolean)
  return Promise.all(
    drafts.map(async (draft) => {
      const sourceIndex = Math.min(Math.max(0, draft.sourcePhotoIndex ?? 0), Math.max(0, photos.length - 1))
      const source = photos[sourceIndex] ?? photos[0] ?? ''
      if (draft.cropBox && source) {
        const cropped = await cropPhoto(source, draft.cropBox)
        return { ...draft, images: [cropped] }
      }
      if (draft.images.length) return draft
      if (photos.length) {
        return { ...draft, images: draft.sourcePhotoIndex != null ? [source] : photos.slice() }
      }
      return { ...draft, images: [draft.placeholder] }
    }),
  )
}

interface WebLnProvider {
  enable: () => Promise<void>
  sendPayment: (invoice: string) => Promise<{ preimage?: string }>
}

export function getWebLnProvider(): WebLnProvider | null {
  if (typeof window === 'undefined') return null
  const candidate = (window as Window & { webln?: WebLnProvider }).webln
  if (!candidate || typeof candidate.enable !== 'function' || typeof candidate.sendPayment !== 'function') return null
  return candidate
}

export async function payInvoiceWithWebLn(invoice: string): Promise<string> {
  const provider = getWebLnProvider()
  if (!provider) throw new Error('No WebLN wallet is available in this browser.')
  await provider.enable()
  const paid = await provider.sendPayment(invoice)
  const preimage = paid?.preimage?.trim() ?? ''
  if (!preimage) throw new Error('The WebLN wallet did not return a payment preimage.')
  return preimage
}

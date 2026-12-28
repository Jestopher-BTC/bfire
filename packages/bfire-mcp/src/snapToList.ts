import { readFileSync, statSync } from 'node:fs'
import { extname, resolve } from 'node:path'
import { MIN_OFFER_SATS } from '../../../src/protocol/offerTerms'
import { DEFAULT_SNAP_TO_LIST_URL, snapToListUrlFromEnv } from './config'

export const SNAP_PHOTO_MIN = 1
export const SNAP_PHOTO_MAX = 5
export const SNAP_MAX_BODY_BYTES = 5 * 1024 * 1024
export const SNAP_UNPAID_TIMEOUT_MS = 20_000
export const SNAP_PAID_TIMEOUT_MS = 90_000

export type SnapMode = 'single' | 'multi'
export type SnapPricing = 'quick' | 'market'
export type SnapImageMime = 'image/jpeg' | 'image/png' | 'image/webp'

export type SnapImageInput =
  | { path: string }
  | { mime: SnapImageMime; dataBase64: string }

export interface SnapPaymentInput {
  macaroon: string
  preimage?: string
}

export interface SnapLiveImage {
  mime: SnapImageMime
  dataBase64: string
}

export interface SnapLiveRequest {
  mode: SnapMode
  pricing: SnapPricing
  zipPrefix?: string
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

export interface PublishReadyDraft {
  title: string
  summary: string
  description: string
  priceSats: number
  fulfillment: 'shipping' | 'meetup' | 'both' | 'digital'
  expirationHours?: number
  images?: string[]
}

const BASE64_RE = /^[A-Za-z0-9+/]+={0,2}$/
const HEX_32_RE = /^[0-9a-fA-F]{64}$/
const ALLOWED_EXTENSIONS: Record<string, SnapImageMime> = {
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.png': 'image/png',
  '.webp': 'image/webp',
}

export class SnapToListError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'SnapToListError'
  }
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

function headerValue(headers: Headers | Record<string, string> | undefined, name: string): string {
  if (!headers) return ''
  if (typeof Headers !== 'undefined' && headers instanceof Headers) {
    return headers.get(name) ?? headers.get(name.toLowerCase()) ?? ''
  }
  const record = headers as Record<string, string>
  const match = Object.keys(record).find((key) => key.toLowerCase() === name.toLowerCase())
  return match ? String(record[match] ?? '') : ''
}

export function resolveSnapServiceUrl(override: string | undefined, env: NodeJS.ProcessEnv = process.env): string {
  const raw = override?.trim() || snapToListUrlFromEnv(env) || DEFAULT_SNAP_TO_LIST_URL
  return assertSafeSnapServiceUrl(raw)
}

export function assertSafeSnapServiceUrl(raw: string): string {
  let url: URL
  try {
    url = new URL(raw)
  } catch {
    throw new SnapToListError('serviceUrl must be a valid URL.')
  }
  if (url.username || url.password) {
    throw new SnapToListError('serviceUrl must not include credentials.')
  }
  const host = url.hostname.toLowerCase()
  const localHttp = url.protocol === 'http:' && (host === 'localhost' || host === '127.0.0.1')
  if (url.protocol !== 'https:' && !localHttp) {
    throw new SnapToListError(
      'Snap-to-List URL must use https, except http://localhost or http://127.0.0.1 for local development.',
    )
  }
  return url.toString()
}

export function mimeFromMagicBytes(bytes: Uint8Array): SnapImageMime | null {
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return 'image/jpeg'
  if (
    bytes.length >= 8 &&
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47 &&
    bytes[4] === 0x0d &&
    bytes[5] === 0x0a &&
    bytes[6] === 0x1a &&
    bytes[7] === 0x0a
  ) {
    return 'image/png'
  }
  if (
    bytes.length >= 12 &&
    bytes[0] === 0x52 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x46 &&
    bytes[8] === 0x57 &&
    bytes[9] === 0x45 &&
    bytes[10] === 0x42 &&
    bytes[11] === 0x50
  ) {
    return 'image/webp'
  }
  return null
}

function mimeFromExtension(path: string): SnapImageMime | null {
  return ALLOWED_EXTENSIONS[extname(path).toLowerCase()] ?? null
}

function decodeBase64(dataBase64: string): Buffer {
  const trimmed = dataBase64.trim()
  if (!trimmed) throw new SnapToListError('Image dataBase64 is empty.')
  if (/^data:/i.test(trimmed)) {
    throw new SnapToListError('Pass raw base64 image data without a data: URL prefix.')
  }
  if (trimmed.length % 4 !== 0 || !BASE64_RE.test(trimmed)) {
    throw new SnapToListError('Image dataBase64 must be raw standard base64.')
  }
  const bytes = Buffer.from(trimmed, 'base64')
  if (!bytes.length) throw new SnapToListError('Image dataBase64 decoded to empty bytes.')
  return bytes
}

function encodeImage(bytes: Buffer, declaredMime: SnapImageMime | null, sourceLabel: string): SnapLiveImage {
  const magicMime = mimeFromMagicBytes(bytes)
  if (!magicMime) {
    throw new SnapToListError(`${sourceLabel} is not a JPEG, PNG, or WebP image.`)
  }
  if (declaredMime && declaredMime !== magicMime) {
    throw new SnapToListError(`${sourceLabel} MIME ${declaredMime} does not match the file contents (${magicMime}).`)
  }
  return { mime: magicMime, dataBase64: bytes.toString('base64') }
}

export function loadSnapImage(input: SnapImageInput, index: number): SnapLiveImage {
  if ('path' in input) {
    const filePath = resolve(input.path)
    let stats
    try {
      stats = statSync(filePath)
    } catch {
      throw new SnapToListError(`Could not read image ${index + 1} at the given path.`)
    }
    if (!stats.isFile()) {
      throw new SnapToListError(`Image ${index + 1} path is not a file.`)
    }
    if (stats.size > SNAP_MAX_BODY_BYTES) {
      throw new SnapToListError(
        `Image ${index + 1} is larger than the ${SNAP_MAX_BODY_BYTES} byte Snap-to-List request limit.`,
      )
    }
    const extensionMime = mimeFromExtension(filePath)
    if (extname(filePath) && !extensionMime) {
      throw new SnapToListError(`Image ${index + 1} must be a JPEG, PNG, or WebP file.`)
    }
    let bytes: Buffer
    try {
      bytes = readFileSync(filePath)
    } catch {
      throw new SnapToListError(`Could not read image ${index + 1} at the given path.`)
    }
    return encodeImage(bytes, extensionMime, `Image ${index + 1}`)
  }
  const bytes = decodeBase64(input.dataBase64)
  return encodeImage(bytes, input.mime, `Image ${index + 1}`)
}

export function buildSnapLiveRequest(input: {
  mode: SnapMode
  pricing: SnapPricing
  zipPrefix?: string
  images: SnapLiveImage[]
}): SnapLiveRequest {
  const body: SnapLiveRequest = {
    mode: input.mode,
    pricing: input.pricing,
    images: input.images.map((image) => ({ mime: image.mime, dataBase64: image.dataBase64 })),
  }
  if (input.zipPrefix) body.zipPrefix = input.zipPrefix
  return body
}

export function serializeSnapLiveRequest(body: SnapLiveRequest): string {
  const serialized = JSON.stringify(body)
  const bytes = Buffer.byteLength(serialized, 'utf8')
  if (bytes > SNAP_MAX_BODY_BYTES) {
    throw new SnapToListError(
      `Snap-to-List request body is ${bytes} bytes, which exceeds the ${SNAP_MAX_BODY_BYTES} byte limit. Use smaller photos.`,
    )
  }
  return serialized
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

export function l402AuthorizationHeader(macaroon: string, preimage?: string): string {
  const token = macaroon.trim()
  if (!token) throw new SnapToListError('payment.macaroon is required for a paid Snap-to-List retry.')
  const proof = preimage?.trim()
  if (proof && !HEX_32_RE.test(proof)) {
    throw new SnapToListError('payment.preimage must be a 64-character hex string.')
  }
  return proof ? `L402 ${token}:${proof}` : `L402 ${token}`
}

export function paymentRequiredNextStep(): string {
  return (
    'Pay the Lightning invoice with Amazap, NWC, Amboss Checkout, or any Lightning wallet. ' +
    'Do not auto-spend from an Arkade wallet: the beta-solver 335-sat minimum is above the 200-sat single-item price. ' +
    'Then call snap_to_list again with the exact same inputs plus payment: { macaroon, preimage }, ' +
    'or payment: { macaroon } after Amboss Checkout.'
  )
}

function fulfillmentForListing(value: unknown): PublishReadyDraft['fulfillment'] {
  if (value === 'meetup' || value === 'shipping' || value === 'both' || value === 'digital') return value
  return 'meetup'
}

function httpsImages(value: unknown): string[] {
  if (!Array.isArray(value)) return []
  return value
    .map((item) => asString(item))
    .filter((url) => /^https:\/\//i.test(url))
    .slice(0, 20)
}

function listingPriceSats(record: Record<string, unknown>, pricing: SnapPricing): number {
  const preferred =
    pricing === 'quick'
      ? (asNumber(record.quickSats) ?? asNumber(record.priceSats) ?? asNumber(record.marketSats))
      : (asNumber(record.marketSats) ?? asNumber(record.priceSats) ?? asNumber(record.quickSats))
  return Math.max(MIN_OFFER_SATS, Math.round(preferred ?? MIN_OFFER_SATS))
}

export function mapDraftToPublishListing(draft: unknown, pricing: SnapPricing): PublishReadyDraft | null {
  const record = asRecord(draft)
  if (!record) return null
  const title = asString(record.title)
  if (!title) return null
  const condition = asString(record.condition)
  const description = asString(record.description) || condition || title
  const summary = condition || title
  const expirationHours = asNumber(record.expirationHours)
  const images = httpsImages(record.images)
  const mapped: PublishReadyDraft = {
    title,
    summary,
    description,
    priceSats: listingPriceSats(record, pricing),
    fulfillment: fulfillmentForListing(record.fulfillment),
  }
  if (expirationHours != null && expirationHours > 0) mapped.expirationHours = Math.round(expirationHours)
  if (images.length) mapped.images = images
  return mapped
}

export function parseLiveSnapSuccess(
  body: unknown,
  fallback: { mode: SnapMode; pricing: SnapPricing },
): { mode: SnapMode; pricing: SnapPricing; btcUsdRate: number | null; drafts: unknown[]; publishReadyDrafts: PublishReadyDraft[] } | null {
  const record = asRecord(body)
  if (!record) return null
  const mode: SnapMode = record.mode === 'multi' || record.mode === 'single' ? record.mode : fallback.mode
  const pricing: SnapPricing = record.pricing === 'quick' || record.pricing === 'market' ? record.pricing : fallback.pricing
  const drafts = Array.isArray(record.drafts) ? record.drafts : []
  if (!drafts.length) return null
  const publishReadyDrafts = drafts
    .map((draft) => mapDraftToPublishListing(draft, pricing))
    .filter((item): item is PublishReadyDraft => Boolean(item))
  if (!publishReadyDrafts.length) return null
  return {
    mode,
    pricing,
    btcUsdRate: asNumber(record.btcUsdRate),
    drafts,
    publishReadyDrafts,
  }
}

function publicServiceError(status: number, payload: unknown): string {
  const record = asRecord(payload)
  const raw = asString(record?.message) || asString(record?.error)
  const looksSensitive = /data:image|[A-Za-z0-9+/]{80,}={0,2}|macaroon|preimage|secret/i.test(raw)
  const detail = raw && raw.length <= 240 && !looksSensitive ? raw : ''
  if (status === 409) {
    return (
      detail ||
      'Snap-to-List rejected this payment as already used or expired. Call snap_to_list again without payment to get a new invoice.'
    )
  }
  if (status === 401 || status === 402) {
    return detail || 'Snap-to-List rejected the L402 payment. Pay a fresh invoice and retry with payment.macaroon and payment.preimage.'
  }
  if (status === 413) {
    return detail || 'Snap-to-List rejected the photos as too large. Send smaller JPEG, PNG, or WebP images.'
  }
  if (status >= 500) {
    return detail || `Snap-to-List failed with HTTP ${status}. Retry later.`
  }
  return detail || `Snap-to-List request failed with HTTP ${status}.`
}

async function readJson(response: Response): Promise<unknown> {
  const text = await response.text()
  if (!text) return null
  try {
    return JSON.parse(text) as unknown
  } catch {
    return { message: text.slice(0, 240) }
  }
}

export async function postSnapToList(options: {
  serviceUrl: string
  body: SnapLiveRequest
  authorization?: string
  timeoutMs: number
  fetchImpl?: typeof fetch
}): Promise<
  | { kind: 'challenge'; challenge: L402Challenge }
  | { kind: 'result'; result: NonNullable<ReturnType<typeof parseLiveSnapSuccess>> }
  | { kind: 'error'; status: number; message: string }
> {
  const fetchImpl = options.fetchImpl ?? fetch
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    Accept: 'application/json',
  }
  if (options.authorization) headers.Authorization = options.authorization
  const serialized = serializeSnapLiveRequest(options.body)
  let response: Response
  try {
    response = await fetchImpl(options.serviceUrl, {
      method: 'POST',
      headers,
      body: serialized,
      signal: AbortSignal.timeout(options.timeoutMs),
    })
  } catch (error) {
    const timedOut = error instanceof Error && (error.name === 'TimeoutError' || error.name === 'AbortError')
    return {
      kind: 'error',
      status: 0,
      message: timedOut
        ? `Snap-to-List timed out after ${options.timeoutMs}ms.`
        : 'Could not reach Snap-to-List. Check the service URL and network, then try again.',
    }
  }
  const payload = await readJson(response)
  if (response.status === 402) {
    const challenge = parseL402Challenge(response.status, payload, response.headers)
    if (!challenge) {
      return { kind: 'error', status: 402, message: 'Snap-to-List returned HTTP 402 without a usable L402 invoice and macaroon.' }
    }
    return { kind: 'challenge', challenge }
  }
  if (!response.ok) {
    return { kind: 'error', status: response.status, message: publicServiceError(response.status, payload) }
  }
  const result = parseLiveSnapSuccess(payload, { mode: options.body.mode, pricing: options.body.pricing })
  if (!result) {
    return { kind: 'error', status: response.status, message: 'Snap-to-List did not return listing drafts.' }
  }
  return { kind: 'result', result }
}

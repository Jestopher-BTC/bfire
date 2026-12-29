import { readFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { IMAGE_MAX_BYTES, IMAGE_TIMEOUT_MS } from './config.ts'
import { encodePng } from './png.ts'
import { assertPublicHttpsUrl, type LookupFn } from './ssrf.ts'

const ALLOWED_TYPES = new Set(['image/jpeg', 'image/jpg', 'image/png', 'image/webp', 'image/gif'])
const MAX_REDIRECTS = 3

export interface FetchedImage {
  bytes: Buffer
  contentType: string
}

export interface FetchImageOptions {
  fetchImpl?: typeof fetch
  lookupImpl?: LookupFn
  timeoutMs?: number
  maxBytes?: number
}

function sniffType(bytes: Buffer, headerType: string | null): string | null {
  const declared = (headerType ?? '').split(';')[0].trim().toLowerCase()
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return 'image/jpeg'
  if (bytes.length >= 8 && bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) return 'image/png'
  if (bytes.length >= 6 && bytes.subarray(0, 3).toString('ascii') === 'GIF') return 'image/gif'
  if (
    bytes.length >= 12 &&
    bytes.subarray(0, 4).toString('ascii') === 'RIFF' &&
    bytes.subarray(8, 12).toString('ascii') === 'WEBP'
  ) {
    return 'image/webp'
  }
  if (ALLOWED_TYPES.has(declared)) return declared === 'image/jpg' ? 'image/jpeg' : declared
  return null
}

async function readCapped(response: Response, maxBytes: number): Promise<Buffer> {
  const declared = Number(response.headers.get('content-length'))
  if (Number.isFinite(declared) && declared > maxBytes) throw new Error('Image is too large')
  const reader = response.body?.getReader()
  if (!reader) {
    const buffer = Buffer.from(await response.arrayBuffer())
    if (buffer.byteLength > maxBytes) throw new Error('Image is too large')
    return buffer
  }
  const chunks: Buffer[] = []
  let total = 0
  while (true) {
    const { done, value } = await reader.read()
    if (done) break
    const chunk = Buffer.from(value)
    total += chunk.byteLength
    if (total > maxBytes) {
      await reader.cancel()
      throw new Error('Image is too large')
    }
    chunks.push(chunk)
  }
  return Buffer.concat(chunks, total)
}

export async function fetchPublicImage(rawUrl: string, options: FetchImageOptions = {}): Promise<FetchedImage> {
  const fetchImpl = options.fetchImpl ?? fetch
  const timeoutMs = options.timeoutMs ?? IMAGE_TIMEOUT_MS
  const maxBytes = options.maxBytes ?? IMAGE_MAX_BYTES
  let current = await assertPublicHttpsUrl(rawUrl, options.lookupImpl)
  for (let hop = 0; hop <= MAX_REDIRECTS; hop += 1) {
    const response = await fetchImpl(current, {
      method: 'GET',
      redirect: 'manual',
      headers: { Accept: 'image/jpeg,image/png,image/webp,image/gif;q=0.8,*/*;q=0.1' },
      signal: AbortSignal.timeout(timeoutMs),
    })
    if (response.status >= 300 && response.status < 400) {
      const location = response.headers.get('location')
      if (!location) throw new Error('Redirect is missing a Location header')
      current = await assertPublicHttpsUrl(new URL(location, current), options.lookupImpl)
      continue
    }
    if (!response.ok) throw new Error(`Image request failed (${response.status})`)
    const bytes = await readCapped(response, maxBytes)
    const contentType = sniffType(bytes, response.headers.get('content-type'))
    if (!contentType) throw new Error('Response is not an image')
    return { bytes, contentType }
  }
  throw new Error('Too many redirects')
}

export function imageDataUri(image: FetchedImage): string {
  return `data:${image.contentType};base64,${image.bytes.toString('base64')}`
}

let webpReady: Promise<typeof import('@jsquash/webp/decode.js')> | null = null

async function loadWebpDecoder() {
  if (!webpReady) {
    webpReady = (async () => {
      const decodeMod = await import('@jsquash/webp/decode.js')
      const require = createRequire(import.meta.url)
      const wasmPath = require.resolve('@jsquash/webp/codec/dec/webp_dec.wasm')
      const wasm = await WebAssembly.compile(await readFile(wasmPath))
      await decodeMod.init(wasm)
      return decodeMod
    })()
  }
  return webpReady
}

export async function imageForCard(image: FetchedImage): Promise<FetchedImage> {
  if (image.contentType !== 'image/webp') return image
  const decoder = await loadWebpDecoder()
  const copy = new Uint8Array(image.bytes.byteLength)
  copy.set(image.bytes)
  const decoded = await decoder.default(copy.buffer)
  return { bytes: encodePng(decoded.width, decoded.height, decoded.data), contentType: 'image/png' }
}

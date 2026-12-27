import {
  DELIVERY_PHOTO_MAX_EDGE,
  MAX_DELIVERY_PHOTO_BYTES,
  MAX_DELIVERY_PHOTO_FILE_BYTES,
  MAX_DELIVERY_PHOTOS,
  MAX_DELIVERY_PHOTOS_TOTAL_BYTES,
} from '../protocol/constants'
import { listingPhotoTypeAllowed } from './photo'

const START_QUALITY = 0.72
const MIN_QUALITY = 0.38
const MIN_EDGE = 200
const TARGET_BYTES = 25_000

const SAFE_DELIVERY_PHOTO =
  /^data:image\/(jpeg|png|webp);base64,([A-Za-z0-9+/]+={0,2})$/

export function deliveryPhotoBytes(dataUrl: string): number {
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
  if (kind === 'webp') {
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
  return false
}

export function isSafeDeliveryPhoto(value: unknown): value is string {
  if (typeof value !== 'string') return false
  const match = SAFE_DELIVERY_PHOTO.exec(value)
  if (!match) return false
  const kind = match[1]
  const base64 = match[2]
  if (!kind || !base64 || base64.length % 4 !== 0) return false
  const bytes = decodeBase64(base64)
  if (!bytes || !bytes.length) return false
  if (bytes.length > MAX_DELIVERY_PHOTO_BYTES) return false
  return magicMatches(kind, bytes)
}

export function parseDeliveryPhotos(value: unknown): { photos: string[]; error?: string } {
  if (value === undefined || value === null) return { photos: [] }
  if (!Array.isArray(value)) return { photos: [], error: 'Delivery photos must be a list of private images' }
  if (value.length > MAX_DELIVERY_PHOTOS) {
    return { photos: [], error: `You can attach up to ${MAX_DELIVERY_PHOTOS} delivery photos` }
  }
  const photos: string[] = []
  let total = 0
  for (const item of value) {
    if (!isSafeDeliveryPhoto(item)) {
      return { photos: [], error: 'Delivery photos must be private JPEG, PNG, or WebP images' }
    }
    const bytes = deliveryPhotoBytes(item)
    if (bytes > MAX_DELIVERY_PHOTO_BYTES) {
      return { photos: [], error: 'A delivery photo is too large to send' }
    }
    total += bytes
    photos.push(item)
  }
  if (total > MAX_DELIVERY_PHOTOS_TOTAL_BYTES) {
    return { photos: [], error: 'Delivery photos are too large to send' }
  }
  return { photos }
}

export function safeHandoffPhotos(photos: unknown): string[] {
  const parsed = parseDeliveryPhotos(photos)
  return parsed.error ? [] : parsed.photos
}

export function remainingDeliveryPhotoSlots(currentCount: number): number {
  return Math.max(0, MAX_DELIVERY_PHOTOS - currentCount)
}

export function assertDeliveryPhotoFile(file: File): void {
  if (!listingPhotoTypeAllowed(file.type, file.name)) {
    throw new Error('Use a JPEG, PNG, or WebP photo.')
  }
  if (file.size > MAX_DELIVERY_PHOTO_FILE_BYTES) {
    throw new Error('Each delivery photo must be 10 MB or smaller.')
  }
}

function loadImage(file: File): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file)
    const image = new Image()
    image.onload = () => {
      URL.revokeObjectURL(url)
      resolve(image)
    }
    image.onerror = () => {
      URL.revokeObjectURL(url)
      reject(new Error('Could not read that photo.'))
    }
    image.src = url
  })
}

function drawScaled(
  image: HTMLImageElement,
  canvas: HTMLCanvasElement,
  context: CanvasRenderingContext2D,
  width: number,
  height: number,
): void {
  canvas.width = Math.max(1, Math.round(width))
  canvas.height = Math.max(1, Math.round(height))
  context.drawImage(image, 0, 0, canvas.width, canvas.height)
}

function encodeCanvas(canvas: HTMLCanvasElement, type: string, quality: number): string {
  return canvas.toDataURL(type, quality)
}

function shrinkUntilFits(
  image: HTMLImageElement,
  canvas: HTMLCanvasElement,
  context: CanvasRenderingContext2D,
  type: string,
  targetBytes: number,
): string {
  let quality = START_QUALITY
  let dataUrl = encodeCanvas(canvas, type, quality)
  while (deliveryPhotoBytes(dataUrl) > targetBytes && quality > MIN_QUALITY) {
    quality = Math.max(MIN_QUALITY, quality - 0.08)
    dataUrl = encodeCanvas(canvas, type, quality)
  }
  while (
    deliveryPhotoBytes(dataUrl) > targetBytes &&
    (canvas.width > MIN_EDGE || canvas.height > MIN_EDGE)
  ) {
    drawScaled(image, canvas, context, canvas.width * 0.82, canvas.height * 0.82)
    dataUrl = encodeCanvas(canvas, type, MIN_QUALITY)
  }
  return dataUrl
}

/** Re-encode a picked file through canvas so EXIF/GPS never leave the device, then keep it as a private data URL. */
export async function compressDeliveryPhoto(file: File): Promise<string> {
  assertDeliveryPhotoFile(file)
  const image = await loadImage(file)
  const longest = Math.max(image.width, image.height)
  const scale = longest > DELIVERY_PHOTO_MAX_EDGE ? DELIVERY_PHOTO_MAX_EDGE / longest : 1
  const canvas = document.createElement('canvas')
  const context = canvas.getContext('2d')
  if (!context) throw new Error('Could not prepare that photo.')
  drawScaled(image, canvas, context, image.width * scale, image.height * scale)

  let dataUrl = shrinkUntilFits(image, canvas, context, 'image/jpeg', TARGET_BYTES)
  if (!dataUrl.startsWith('data:image/jpeg') || deliveryPhotoBytes(dataUrl) > MAX_DELIVERY_PHOTO_BYTES) {
    dataUrl = shrinkUntilFits(image, canvas, context, 'image/webp', TARGET_BYTES)
  }
  if (!isSafeDeliveryPhoto(dataUrl) || deliveryPhotoBytes(dataUrl) > MAX_DELIVERY_PHOTO_BYTES) {
    throw new Error('That photo is still too large to send privately. Try a simpler picture.')
  }
  return dataUrl
}

export function deliveryPhotosFit(photos: string[]): boolean {
  const parsed = parseDeliveryPhotos(photos)
  return !parsed.error
}

import {
  LISTING_PHOTO_MAX_EDGE,
  MAX_LISTING_PHOTO_BYTES,
  MAX_LISTING_PHOTO_FILE_BYTES,
  MAX_LISTING_PHOTOS,
} from '../protocol/constants'

const MAX_EDGE = 720
const TARGET_BYTES = MAX_LISTING_PHOTO_BYTES
const START_QUALITY = 0.72
const MIN_QUALITY = 0.38
const MIN_EDGE = 160
const UPLOAD_QUALITY = 0.88

export const ALLOWED_LISTING_IMAGE_TYPES = ['image/jpeg', 'image/png', 'image/webp'] as const

function dataUrlBytes(dataUrl: string): number {
  const comma = dataUrl.indexOf(',')
  const base64 = comma >= 0 ? dataUrl.slice(comma + 1) : dataUrl
  return Math.ceil((base64.length * 3) / 4)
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

export function listingPhotoTypeAllowed(type: string, name = ''): boolean {
  const normalized = type.trim().toLowerCase()
  if (ALLOWED_LISTING_IMAGE_TYPES.includes(normalized as (typeof ALLOWED_LISTING_IMAGE_TYPES)[number])) {
    return true
  }
  if (normalized) return false
  return /\.(jpe?g|png|webp)$/i.test(name)
}

export function assertListingPhotoFile(file: File): void {
  if (!listingPhotoTypeAllowed(file.type, file.name)) {
    throw new Error('Use a JPEG, PNG, or WebP photo.')
  }
  if (file.size > MAX_LISTING_PHOTO_FILE_BYTES) {
    throw new Error('Each photo must be 10 MB or smaller.')
  }
}

export function remainingListingPhotoSlots(currentCount: number): number {
  return Math.max(0, MAX_LISTING_PHOTOS - currentCount)
}

export function isHttpsImageUrl(value: string): boolean {
  try {
    const parsed = new URL(value.trim())
    return parsed.protocol === 'https:'
  } catch {
    return false
  }
}

function canvasToBlob(canvas: HTMLCanvasElement, type: string, quality: number): Promise<Blob> {
  return new Promise((resolve, reject) => {
    canvas.toBlob(
      (blob) => {
        if (!blob) {
          reject(new Error('Could not prepare that photo.'))
          return
        }
        resolve(blob)
      },
      type,
      quality,
    )
  })
}

export async function optimizeListingPhoto(file: File): Promise<Blob> {
  assertListingPhotoFile(file)
  const image = await loadImage(file)
  const longest = Math.max(image.width, image.height)
  const scale = longest > LISTING_PHOTO_MAX_EDGE ? LISTING_PHOTO_MAX_EDGE / longest : 1
  const canvas = document.createElement('canvas')
  const context = canvas.getContext('2d')
  if (!context) throw new Error('Could not prepare that photo.')
  drawScaled(image, canvas, context, image.width * scale, image.height * scale)
  const outputType = file.type === 'image/png' ? 'image/png' : 'image/jpeg'
  return canvasToBlob(canvas, outputType, UPLOAD_QUALITY)
}

export async function compressListingPhoto(file: File): Promise<string> {
  const image = await loadImage(file)
  const scale = Math.min(1, MAX_EDGE / Math.max(image.width, image.height))
  const canvas = document.createElement('canvas')
  const context = canvas.getContext('2d')
  if (!context) throw new Error('Could not prepare that photo.')
  drawScaled(image, canvas, context, image.width * scale, image.height * scale)

  let quality = START_QUALITY
  let dataUrl = canvas.toDataURL('image/jpeg', quality)
  while (dataUrlBytes(dataUrl) > TARGET_BYTES && quality > MIN_QUALITY) {
    quality = Math.max(MIN_QUALITY, quality - 0.08)
    dataUrl = canvas.toDataURL('image/jpeg', quality)
  }

  while (
    dataUrlBytes(dataUrl) > TARGET_BYTES &&
    (canvas.width > MIN_EDGE || canvas.height > MIN_EDGE)
  ) {
    drawScaled(image, canvas, context, canvas.width * 0.82, canvas.height * 0.82)
    dataUrl = canvas.toDataURL('image/jpeg', MIN_QUALITY)
  }

  if (dataUrlBytes(dataUrl) > TARGET_BYTES) {
    throw new Error('That photo is still too large to publish. Try a simpler picture.')
  }

  return dataUrl
}

export function listingImageBytes(image: string): number {
  if (!image.startsWith('data:')) return image.length
  return dataUrlBytes(image)
}

export function listingPhotoFits(image: string): boolean {
  if (!image.startsWith('data:')) return true
  return listingImageBytes(image) <= TARGET_BYTES
}

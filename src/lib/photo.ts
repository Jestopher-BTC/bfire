import { MAX_LISTING_PHOTO_BYTES } from '../protocol/constants'

const MAX_EDGE = 720
const TARGET_BYTES = MAX_LISTING_PHOTO_BYTES
const START_QUALITY = 0.72
const MIN_QUALITY = 0.38
const MIN_EDGE = 160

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

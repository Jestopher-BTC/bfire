const MAX_EDGE = 900
const TARGET_BYTES = 120_000
const START_QUALITY = 0.78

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

export async function compressListingPhoto(file: File): Promise<string> {
  const image = await loadImage(file)
  const scale = Math.min(1, MAX_EDGE / Math.max(image.width, image.height))
  const canvas = document.createElement('canvas')
  canvas.width = Math.max(1, Math.round(image.width * scale))
  canvas.height = Math.max(1, Math.round(image.height * scale))
  const context = canvas.getContext('2d')
  if (!context) throw new Error('Could not prepare that photo.')
  context.drawImage(image, 0, 0, canvas.width, canvas.height)

  let quality = START_QUALITY
  let dataUrl = canvas.toDataURL('image/jpeg', quality)
  while (dataUrlBytes(dataUrl) > TARGET_BYTES && quality > 0.42) {
    quality = Math.max(0.42, quality - 0.08)
    dataUrl = canvas.toDataURL('image/jpeg', quality)
  }

  if (dataUrlBytes(dataUrl) > TARGET_BYTES) {
    const shrink = Math.sqrt(TARGET_BYTES / dataUrlBytes(dataUrl))
    canvas.width = Math.max(1, Math.round(canvas.width * shrink))
    canvas.height = Math.max(1, Math.round(canvas.height * shrink))
    context.drawImage(image, 0, 0, canvas.width, canvas.height)
    dataUrl = canvas.toDataURL('image/jpeg', 0.7)
  }

  return dataUrl
}

export function listingImageBytes(image: string): number {
  if (!image.startsWith('data:')) return image.length
  return dataUrlBytes(image)
}

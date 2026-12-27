export const SNAP_LIVE_MAX_EDGE = 1280
export const SNAP_LIVE_JPEG_QUALITY = 0.82
export const SNAP_LIVE_MIN_QUALITY = 0.52
export const SNAP_LIVE_MAX_PAYLOAD_BYTES = 3_500_000

export type SnapCropBox = [number, number, number, number]

export interface SnapPreparedImage {
  mime: 'image/jpeg' | 'image/webp'
  dataBase64: string
  dataUrl: string
  width: number
  height: number
}

export function snapResizeSize(
  width: number,
  height: number,
  maxEdge = SNAP_LIVE_MAX_EDGE,
): { width: number; height: number } {
  const safeWidth = Math.max(1, Math.round(width) || 1)
  const safeHeight = Math.max(1, Math.round(height) || 1)
  const longest = Math.max(safeWidth, safeHeight)
  if (longest <= maxEdge) return { width: safeWidth, height: safeHeight }
  const scale = maxEdge / longest
  return {
    width: Math.max(1, Math.round(safeWidth * scale)),
    height: Math.max(1, Math.round(safeHeight * scale)),
  }
}

export function clampCropBox(value: unknown): SnapCropBox | null {
  if (!Array.isArray(value) || value.length < 4) return null
  const nums = value.slice(0, 4).map((item) => Number(item))
  if (nums.some((item) => !Number.isFinite(item))) return null
  const round = (value: number) => Math.round(value * 1e6) / 1e6
  let [x, y, w, h] = nums as SnapCropBox
  x = round(Math.min(1, Math.max(0, x)))
  y = round(Math.min(1, Math.max(0, y)))
  w = round(Math.min(1 - x, Math.max(0, w)))
  h = round(Math.min(1 - y, Math.max(0, h)))
  if (w <= 0 || h <= 0) return null
  return [x, y, w, h]
}

export function cropBoxToPixels(
  box: SnapCropBox,
  width: number,
  height: number,
): { sx: number; sy: number; sw: number; sh: number } {
  const clamped = clampCropBox(box) ?? [0, 0, 1, 1]
  const sx = Math.min(width - 1, Math.max(0, Math.round(clamped[0] * width)))
  const sy = Math.min(height - 1, Math.max(0, Math.round(clamped[1] * height)))
  const sw = Math.max(1, Math.min(width - sx, Math.round(clamped[2] * width)))
  const sh = Math.max(1, Math.min(height - sy, Math.round(clamped[3] * height)))
  return { sx, sy, sw, sh }
}

export function dataUrlPayload(dataUrl: string): { mime: string; dataBase64: string } | null {
  const match = /^data:(image\/(?:jpeg|jpg|png|webp));base64,([A-Za-z0-9+/]+={0,2})$/i.exec(dataUrl.trim())
  if (!match?.[1] || !match[2]) return null
  const mime = match[1].toLowerCase() === 'image/jpg' ? 'image/jpeg' : match[1].toLowerCase()
  return { mime, dataBase64: match[2] }
}

export function estimateBase64Bytes(dataBase64: string): number {
  const padding = dataBase64.endsWith('==') ? 2 : dataBase64.endsWith('=') ? 1 : 0
  return Math.max(0, Math.floor((dataBase64.length * 3) / 4) - padding)
}

export function totalPreparedBytes(images: Array<Pick<SnapPreparedImage, 'dataBase64'>>): number {
  return images.reduce((sum, image) => sum + estimateBase64Bytes(image.dataBase64), 0)
}

function canvasToDataUrl(canvas: HTMLCanvasElement, mime: string, quality: number): string {
  return canvas.toDataURL(mime, quality)
}

function makeCanvas(width: number, height: number): { canvas: HTMLCanvasElement; context: CanvasRenderingContext2D } {
  const canvas = document.createElement('canvas')
  canvas.width = Math.max(1, Math.round(width))
  canvas.height = Math.max(1, Math.round(height))
  const context = canvas.getContext('2d')
  if (!context) throw new Error('Could not prepare that photo.')
  return { canvas, context }
}

function loadHtmlImage(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const image = new Image()
    image.onload = () => resolve(image)
    image.onerror = () => reject(new Error('Could not read that photo.'))
    image.src = src
  })
}

async function blobFromSource(source: File | Blob | string): Promise<Blob> {
  if (typeof source !== 'string') return source
  if (source.startsWith('blob:') || source.startsWith('http:') || source.startsWith('https:')) {
    const response = await fetch(source)
    return response.blob()
  }
  const parsed = dataUrlPayload(source)
  if (!parsed) throw new Error('Could not read that photo.')
  const binary = atob(parsed.dataBase64)
  const bytes = new Uint8Array(binary.length)
  for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i)
  return new Blob([bytes], { type: parsed.mime })
}

function drawableFromImage(image: HTMLImageElement, close: () => void) {
  return {
    width: image.naturalWidth || image.width,
    height: image.naturalHeight || image.height,
    draw: (
      context: CanvasRenderingContext2D,
      sx: number,
      sy: number,
      sw: number,
      sh: number,
      dw: number,
      dh: number,
    ) => {
      context.drawImage(image, sx, sy, sw, sh, 0, 0, dw, dh)
    },
    close,
  }
}

async function decodeDrawable(source: File | Blob | string): Promise<{
  width: number
  height: number
  draw: (context: CanvasRenderingContext2D, sx: number, sy: number, sw: number, sh: number, dw: number, dh: number) => void
  close: () => void
}> {
  if (typeof source === 'string' && (source.startsWith('data:') || source.startsWith('blob:') || /^https?:/i.test(source))) {
    const image = await loadHtmlImage(source)
    return drawableFromImage(image, () => {})
  }
  const blob = await blobFromSource(source)
  if (typeof createImageBitmap === 'function') {
    try {
      const bitmap = await createImageBitmap(blob, { imageOrientation: 'from-image' } as ImageBitmapOptions)
      return {
        width: bitmap.width,
        height: bitmap.height,
        draw: (context, sx, sy, sw, sh, dw, dh) => {
          context.drawImage(bitmap, sx, sy, sw, sh, 0, 0, dw, dh)
        },
        close: () => bitmap.close(),
      }
    } catch {
      // Fall through to HTMLImageElement decoding.
    }
  }
  if (typeof URL.createObjectURL === 'function') {
    try {
      const url = URL.createObjectURL(blob)
      try {
        const image = await loadHtmlImage(url)
        return drawableFromImage(image, () => URL.revokeObjectURL(url))
      } catch (error) {
        URL.revokeObjectURL(url)
        throw error
      }
    } catch {
      // Fall through to a FileReader data URL when object URLs are unavailable.
    }
  }
  const dataUrl = await new Promise<string>((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(String(reader.result ?? ''))
    reader.onerror = () => reject(new Error('Could not read that photo.'))
    reader.readAsDataURL(blob)
  })
  const image = await loadHtmlImage(dataUrl)
  return drawableFromImage(image, () => {})
}

function encodeCanvas(
  canvas: HTMLCanvasElement,
  mime: 'image/jpeg' | 'image/webp',
  quality: number,
): SnapPreparedImage {
  const dataUrl = canvasToDataUrl(canvas, mime, quality)
  const parsed = dataUrlPayload(dataUrl)
  if (!parsed) throw new Error('Could not prepare that photo.')
  return {
    mime: parsed.mime === 'image/webp' ? 'image/webp' : 'image/jpeg',
    dataBase64: parsed.dataBase64,
    dataUrl,
    width: canvas.width,
    height: canvas.height,
  }
}

export async function prepareSnapPhoto(
  source: File | Blob | string,
  options: { maxEdge?: number; quality?: number; mime?: 'image/jpeg' | 'image/webp' } = {},
): Promise<SnapPreparedImage> {
  const decoded = await decodeDrawable(source)
  try {
    const size = snapResizeSize(decoded.width, decoded.height, options.maxEdge ?? SNAP_LIVE_MAX_EDGE)
    const { canvas, context } = makeCanvas(size.width, size.height)
    decoded.draw(context, 0, 0, decoded.width, decoded.height, size.width, size.height)
    const mime = options.mime ?? 'image/jpeg'
    return encodeCanvas(canvas, mime, options.quality ?? SNAP_LIVE_JPEG_QUALITY)
  } finally {
    decoded.close()
  }
}

export async function prepareSnapImages(
  sources: Array<File | Blob | string>,
  options: { maxPayloadBytes?: number } = {},
): Promise<SnapPreparedImage[]> {
  const maxPayload = options.maxPayloadBytes ?? SNAP_LIVE_MAX_PAYLOAD_BYTES
  let quality = SNAP_LIVE_JPEG_QUALITY
  let maxEdge = SNAP_LIVE_MAX_EDGE
  let prepared = await Promise.all(sources.map((source) => prepareSnapPhoto(source, { quality, maxEdge })))
  while (totalPreparedBytes(prepared) > maxPayload && (quality > SNAP_LIVE_MIN_QUALITY || maxEdge > 640)) {
    if (quality > SNAP_LIVE_MIN_QUALITY) quality = Math.max(SNAP_LIVE_MIN_QUALITY, quality - 0.1)
    else maxEdge = Math.max(640, Math.round(maxEdge * 0.85))
    prepared = await Promise.all(sources.map((source) => prepareSnapPhoto(source, { quality, maxEdge })))
  }
  if (totalPreparedBytes(prepared) > maxPayload) {
    throw new Error('Those photos are still too large to send. Try fewer or simpler pictures.')
  }
  return prepared
}

export async function cropSnapPhoto(source: string, cropBox: unknown): Promise<string> {
  const box = clampCropBox(cropBox)
  if (!box) return source
  const decoded = await decodeDrawable(source)
  try {
    const pixels = cropBoxToPixels(box, decoded.width, decoded.height)
    const { canvas, context } = makeCanvas(pixels.sw, pixels.sh)
    decoded.draw(context, pixels.sx, pixels.sy, pixels.sw, pixels.sh, pixels.sw, pixels.sh)
    return encodeCanvas(canvas, 'image/jpeg', SNAP_LIVE_JPEG_QUALITY).dataUrl
  } finally {
    decoded.close()
  }
}

export function dataUrlToBlob(dataUrl: string): Blob {
  const parsed = dataUrlPayload(dataUrl)
  if (!parsed) throw new Error('Could not read that photo.')
  const binary = atob(parsed.dataBase64)
  const bytes = new Uint8Array(binary.length)
  for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i)
  return new Blob([bytes], { type: parsed.mime })
}

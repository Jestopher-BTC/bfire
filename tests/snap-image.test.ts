/**
 * @vitest-environment jsdom
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  clampCropBox,
  cropBoxToPixels,
  cropSnapPhoto,
  dataUrlPayload,
  estimateBase64Bytes,
  prepareSnapImages,
  prepareSnapPhoto,
  snapResizeSize,
  totalPreparedBytes,
} from '../src/lib/snapImage'

const TINY_JPEG =
  'data:image/jpeg;base64,/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAP//////////////////////////////////////////////////////////////////////////////////////wgALCAABAAEBAREA/8QAFAABAAAAAAAAAAAAAAAAAAAACf/EABQQAQAAAAAAAAAAAAAAAAAAAAD/2gAIAQEAAD8AVN//2Q=='

function installCanvasMocks(width = 2000, height = 1000) {
  class FakeImage {
    width = width
    height = height
    naturalWidth = width
    naturalHeight = height
    onload: (() => void) | null = null
    onerror: (() => void) | null = null
    set src(_value: string) {
      queueMicrotask(() => this.onload?.())
    }
  }
  vi.stubGlobal('Image', FakeImage)
  vi.stubGlobal('createImageBitmap', undefined)
  HTMLCanvasElement.prototype.getContext = vi.fn(() => ({
    drawImage: vi.fn(),
  })) as unknown as typeof HTMLCanvasElement.prototype.getContext
  HTMLCanvasElement.prototype.toDataURL = vi.fn(function toDataURL(this: HTMLCanvasElement, type?: string) {
    const mime = type === 'image/webp' ? 'image/webp' : 'image/jpeg'
    const payload = mime === 'image/webp' ? 'UklGRg==' : '/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAA=='
    return `data:${mime};base64,${payload}`
  }) as typeof HTMLCanvasElement.prototype.toDataURL
}

beforeEach(() => {
  installCanvasMocks()
})

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('Snap image helpers', () => {
  it('resizes the long edge to 1280px and leaves smaller photos alone', () => {
    expect(snapResizeSize(2000, 1000)).toEqual({ width: 1280, height: 640 })
    expect(snapResizeSize(800, 600)).toEqual({ width: 800, height: 600 })
    expect(snapResizeSize(640, 1920)).toEqual({ width: 427, height: 1280 })
  })

  it('clamps normalized crop boxes and converts them to pixels', () => {
    expect(clampCropBox([0.1, 0.2, 0.3, 0.4])).toEqual([0.1, 0.2, 0.3, 0.4])
    expect(clampCropBox([-0.2, 0.9, 2, 0.5])).toEqual([0, 0.9, 1, 0.1])
    expect(clampCropBox([0.2, 0.2, 0, 0.4])).toBeNull()
    expect(clampCropBox('nope')).toBeNull()
    expect(cropBoxToPixels([0.25, 0.5, 0.5, 0.25], 200, 100)).toEqual({ sx: 50, sy: 50, sw: 100, sh: 25 })
  })

  it('reads jpeg data URLs and estimates decoded payload size', () => {
    const parsed = dataUrlPayload(TINY_JPEG)
    expect(parsed?.mime).toBe('image/jpeg')
    expect(parsed?.dataBase64.startsWith('/9j/')).toBe(true)
    expect(estimateBase64Bytes('abcd')).toBe(3)
    expect(totalPreparedBytes([{ dataBase64: 'abcd' }, { dataBase64: 'abcd' }])).toBe(6)
  })

  it('strips metadata by redrawing onto a canvas and returns a jpeg payload', async () => {
    const prepared = await prepareSnapPhoto(TINY_JPEG)
    expect(prepared.mime).toBe('image/jpeg')
    expect(prepared.dataUrl.startsWith('data:image/jpeg;base64,')).toBe(true)
    expect(prepared.width).toBe(1280)
    expect(prepared.height).toBe(640)
    expect(HTMLCanvasElement.prototype.getContext).toHaveBeenCalled()
  })

  it('prepares a batch of photos and crops a normalized region from the source', async () => {
    const batch = await prepareSnapImages([TINY_JPEG, TINY_JPEG])
    expect(batch).toHaveLength(2)
    const cropped = await cropSnapPhoto(TINY_JPEG, [0.1, 0.1, 0.4, 0.4])
    expect(cropped.startsWith('data:image/jpeg;base64,')).toBe(true)
  })
})

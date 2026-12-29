import { describe, expect, it } from 'vitest'
import { pngSize, renderListingCard } from '../src/render.ts'
import { sampleListing, TINY_PNG } from './helpers.ts'

describe('PNG card rendering', () => {
  it('renders a 1200×630 PNG with a product photo', async () => {
    const png = await renderListingCard({
      listing: sampleListing(),
      photoDataUri: `data:image/png;base64,${TINY_PNG.toString('base64')}`,
      usdPerBtc: 50_000,
    })
    expect(png.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))).toBe(true)
    expect(pngSize(png)).toEqual({ width: 1200, height: 630 })
    expect(png.byteLength).toBeGreaterThan(5_000)
  })

  it('renders a 1200×630 fallback card when the listing has no photo', async () => {
    const png = await renderListingCard({
      listing: sampleListing({ image: '', images: [], title: 'Charcoal wool overcoat, 50' }),
      photoDataUri: null,
      usdPerBtc: null,
    })
    expect(pngSize(png)).toEqual({ width: 1200, height: 630 })
  })
})

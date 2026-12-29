import { describe, expect, it } from 'vitest'
import { wrapTitle } from '../src/card.ts'
import { pngSize, renderListingCard } from '../src/render.ts'
import { sampleListing, TINY_PNG } from './helpers.ts'

describe('PNG card rendering', () => {
  it('keeps a long listing title on three lines and fills the last line', () => {
    expect(wrapTitle("1. Peruvian Rocoto Hot Sauce - Misti-Uchu by Delgado's Fuego.", 22, 3)).toEqual([
      '1. Peruvian Rocoto Hot',
      'Sauce - Misti-Uchu by',
      "Delgado's Fuego.",
    ])
  })

  it('ends an overflow title with an ellipsis and no dangling word', () => {
    const lines = wrapTitle('Vintage Leica M6 TTL camera body sold by a collector in the Mission', 22, 3)
    expect(lines).toHaveLength(3)
    expect(lines[2]?.endsWith('…')).toBe(true)
    expect(lines[2]).not.toMatch(/\bby…$/)
    expect(lines.join(' ')).not.toContain('Mission')
  })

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

import { describe, expect, it } from 'vitest'
import { readFile } from 'node:fs/promises'
import { fetchPublicImage, imageForCard } from '../src/image.ts'
import { pngSize } from '../src/png.ts'
import { assertPublicHttpsUrl, isAllowedImageUrl, isBlockedIp } from '../src/ssrf.ts'
import { TINY_PNG } from './helpers.ts'

describe('SSRF image URL guard', () => {
  it('allows public https image URLs and blocks everything else', () => {
    expect(isAllowedImageUrl('https://blossom.primal.net/photo.jpg')).toBe(true)
    expect(isAllowedImageUrl('http://blossom.primal.net/photo.jpg')).toBe(false)
    expect(isAllowedImageUrl('https://127.0.0.1/photo.jpg')).toBe(false)
    expect(isAllowedImageUrl('https://192.168.0.10/photo.jpg')).toBe(false)
    expect(isAllowedImageUrl('https://localhost/photo.jpg')).toBe(false)
    expect(isAllowedImageUrl('https://user:pass@cdn.example/photo.jpg')).toBe(false)
    expect(isAllowedImageUrl('/listings/camera.svg')).toBe(false)
  })

  it('blocks private, loopback, link-local, and metadata addresses', () => {
    expect(isBlockedIp('127.0.0.1')).toBe(true)
    expect(isBlockedIp('10.0.0.8')).toBe(true)
    expect(isBlockedIp('192.168.1.1')).toBe(true)
    expect(isBlockedIp('169.254.169.254')).toBe(true)
    expect(isBlockedIp('::1')).toBe(true)
    expect(isBlockedIp('8.8.8.8')).toBe(false)
  })

  it('rejects hosts that resolve to a private address', async () => {
    await expect(
      assertPublicHttpsUrl('https://images.example/photo.jpg', async () => [{ address: '10.1.2.3' }]),
    ).rejects.toThrow(/private/)
  })

  it('fetches a public https image and rejects oversized bodies', async () => {
    const image = await fetchPublicImage('https://cdn.example/photo.png', {
      lookupImpl: async () => [{ address: '1.1.1.1' }],
      fetchImpl: async () =>
        new Response(TINY_PNG, { status: 200, headers: { 'content-type': 'image/png', 'content-length': String(TINY_PNG.length) } }),
    })
    expect(image.contentType).toBe('image/png')
    expect(image.bytes.equals(TINY_PNG)).toBe(true)

    await expect(
      fetchPublicImage('https://cdn.example/huge.png', {
        lookupImpl: async () => [{ address: '1.1.1.1' }],
        maxBytes: 8,
        fetchImpl: async () => new Response(TINY_PNG, { status: 200, headers: { 'content-type': 'image/png' } }),
      }),
    ).rejects.toThrow(/too large/)
  })

  it('converts a WebP listing photo to PNG for the sales card', async () => {
    const webp = await readFile(new URL('../../../public/tutorial/item-ox.webp', import.meta.url))
    const converted = await imageForCard({ bytes: webp, contentType: 'image/webp' })
    expect(converted.contentType).toBe('image/png')
    expect(pngSize(converted.bytes)?.width).toBeGreaterThan(0)
  })
})

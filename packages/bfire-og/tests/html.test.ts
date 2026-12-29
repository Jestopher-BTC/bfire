import { describe, expect, it } from 'vitest'
import { escapeHtml, formatListingPrice } from '../src/format.ts'
import { fallbackOgMeta, listingOgMeta, renderOgHtml } from '../src/html.ts'
import { D_TAG, PUBKEY, sampleListing } from './helpers.ts'

describe('HTML meta tags', () => {
  it('escapes markup in titles and descriptions', () => {
    expect(escapeHtml(`<script>alert("x")</script> & 'y'`)).toBe(
      '&lt;script&gt;alert(&quot;x&quot;)&lt;/script&gt; &amp; &#39;y&#39;',
    )
  })

  it('formats USD hero prices with a sats secondary line', () => {
    const price = formatListingPrice(32000, 50_000)
    expect(price.hero).toBe('$16')
    expect(price.secondary).toBe('~32,000 sats')
    expect(price.og).toBe('$16')
  })

  it('renders absolute Open Graph and Twitter tags for a listing', () => {
    const html = renderOgHtml(listingOgMeta(sampleListing({ title: 'Leica <M6> & "chrome"' }), 50_000))
    expect(html).toContain('og:type" content="website"')
    expect(html).toContain(`og:url" content="https://bfire.org/l/${PUBKEY}/${D_TAG}"`)
    expect(html).toContain('og:title" content="Leica &lt;M6&gt; &amp; &quot;chrome&quot; — $16 | ₿Fire"')
    expect(html).toContain('San Francisco · Ships · US only · Local pickup · Meetup in the Mission or insured ship. · 2-of-2 Mutual Escrow on Bitcoin')
    expect(html).toContain(`og:image" content="https://bfire.org/og/l/${PUBKEY}/${D_TAG}.png"`)
    expect(html).toContain('og:image:alt" content="Leica &lt;M6&gt; &amp; &quot;chrome&quot;"')
    expect(html).toContain('og:image:type" content="image/png"')
    expect(html).toContain('og:image:width" content="1200"')
    expect(html).toContain('og:image:height" content="630"')
    expect(html).toContain('twitter:card" content="summary_large_image"')
    expect(html).toContain(`twitter:image" content="https://bfire.org/og/l/${PUBKEY}/${D_TAG}.png"`)
    expect(html).toContain('twitter:image:alt" content="Leica &lt;M6&gt; &amp; &quot;chrome&quot;"')
    expect(html).not.toContain('<M6>')
  })

  it('falls back to the site OG image and clean ₿Fire metadata', () => {
    const html = renderOgHtml(fallbackOgMeta(PUBKEY, D_TAG))
    expect(html).toContain('og:image" content="https://bfire.org/og.jpg"')
    expect(html).toContain('og:image:type" content="image/jpeg"')
    expect(html).toContain('og:type" content="website"')
    expect(html).toContain('og:title" content="₿Fire"')
    expect(html).toContain('og:image:alt" content="₿Fire"')
    expect(html).toContain('twitter:image:alt" content="₿Fire"')
    expect(html).toContain('Buy and sell physical stuff with Bitcoin.')
  })
})

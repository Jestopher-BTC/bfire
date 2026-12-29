import {
  BFIRE_PUBLIC_ORIGIN,
  FALLBACK_DESCRIPTION,
  FALLBACK_OG_IMAGE,
  FALLBACK_TITLE,
} from './config.ts'
import { clampText, escapeHtml, formatListingPrice } from './format.ts'
import { listingShareLine, type OgListing } from './listing.ts'

export interface OgMeta {
  title: string
  description: string
  url: string
  image: string
  imageAlt: string
  imageType: string
  imageWidth: string
  imageHeight: string
}

export function listingPageUrl(pubkey: string, dTag: string): string {
  return `${BFIRE_PUBLIC_ORIGIN}/l/${pubkey}/${encodeURIComponent(dTag)}`
}

export function listingCardUrl(pubkey: string, dTag: string): string {
  return `${BFIRE_PUBLIC_ORIGIN}/og/l/${pubkey}/${encodeURIComponent(dTag)}.png`
}

export function listingOgMeta(listing: OgListing, usdPerBtc: number | null): OgMeta {
  const price = formatListingPrice(listing.priceSats, usdPerBtc)
  const share = listingShareLine(listing)
  const summary = clampText(listing.summary || listing.description, 140)
  const parts = [share, summary, '2-of-2 Mutual Escrow on Bitcoin'].filter(Boolean)
  return {
    title: `${listing.title} — ${price.og} | ₿Fire`,
    description: parts.join(' · '),
    url: listingPageUrl(listing.pubkey, listing.d),
    image: listingCardUrl(listing.pubkey, listing.d),
    imageAlt: listing.title,
    imageType: 'image/png',
    imageWidth: '1200',
    imageHeight: '630',
  }
}

export function fallbackOgMeta(pubkey: string, dTag: string): OgMeta {
  return {
    title: FALLBACK_TITLE,
    description: FALLBACK_DESCRIPTION,
    url: listingPageUrl(pubkey, dTag),
    image: FALLBACK_OG_IMAGE,
    imageAlt: FALLBACK_TITLE,
    imageType: 'image/jpeg',
    imageWidth: '1200',
    imageHeight: '630',
  }
}

export function renderOgHtml(meta: OgMeta): string {
  const title = escapeHtml(meta.title)
  const description = escapeHtml(meta.description)
  const url = escapeHtml(meta.url)
  const image = escapeHtml(meta.image)
  const imageAlt = escapeHtml(meta.imageAlt)
  const imageType = escapeHtml(meta.imageType)
  return `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <title>${title}</title>
    <meta name="description" content="${description}" />
    <link rel="canonical" href="${url}" />
    <meta property="og:type" content="website" />
    <meta property="og:site_name" content="₿Fire" />
    <meta property="og:url" content="${url}" />
    <meta property="og:title" content="${title}" />
    <meta property="og:description" content="${description}" />
    <meta property="og:image" content="${image}" />
    <meta property="og:image:alt" content="${imageAlt}" />
    <meta property="og:image:type" content="${imageType}" />
    <meta property="og:image:width" content="${escapeHtml(meta.imageWidth)}" />
    <meta property="og:image:height" content="${escapeHtml(meta.imageHeight)}" />
    <meta name="twitter:card" content="summary_large_image" />
    <meta name="twitter:title" content="${title}" />
    <meta name="twitter:description" content="${description}" />
    <meta name="twitter:image" content="${image}" />
    <meta name="twitter:image:alt" content="${imageAlt}" />
  </head>
  <body>
    <p><a href="${url}">${title}</a></p>
    <p>${description}</p>
  </body>
</html>
`
}

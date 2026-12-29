import { CARD_HEIGHT, CARD_WIDTH } from './config.ts'
import { clampText, formatListingPrice } from './format.ts'
import { fulfillmentPills, type OgListing } from './listing.ts'
import { imageSize } from './png.ts'

const HEARTH = '#141210'
const PANEL = '#1F1B18'
const INK = '#F5F0E8'
const MUTED = '#C4BBB0'
const EMBER = '#E68A52'
const GOLD = '#E0B15A'
const LINE = '#3E3832'
const GLOW = '#C4622D'

export interface CardInput {
  listing: OgListing | null
  photoDataUri: string | null
  photoBytes?: Buffer | null
  photoType?: string | null
  usdPerBtc: number | null
}

function escapeXml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
}

const DANGLING_TITLE_WORDS = new Set([
  'a',
  'an',
  'and',
  'at',
  'by',
  'for',
  'from',
  'in',
  'of',
  'on',
  'or',
  'the',
  'to',
  'with',
  '-',
  '–',
  '—',
])

function ellipsizeTitleLine(line: string, maxChars: number): string {
  const words = line.split(' ').filter(Boolean)
  while (words.length > 1) {
    const candidate = words.join(' ')
    const last = words[words.length - 1]?.toLowerCase() ?? ''
    if (`${candidate}…`.length <= maxChars && !DANGLING_TITLE_WORDS.has(last)) break
    words.pop()
  }
  let value = words.join(' ')
  if (`${value}…`.length > maxChars) {
    value = value.slice(0, Math.max(1, maxChars - 1)).trimEnd()
    const lastSpace = value.lastIndexOf(' ')
    if (lastSpace > 0) value = value.slice(0, lastSpace)
  }
  return value.endsWith('…') ? value : `${value}…`
}

export function wrapTitle(title: string, maxChars: number, maxLines: number): string[] {
  const words = title.replace(/\s+/g, ' ').trim().split(' ').filter(Boolean)
  if (!words.length) return ['']
  const lines: string[] = []
  let index = 0
  while (index < words.length && lines.length < maxLines) {
    let line = ''
    while (index < words.length) {
      const word = words[index]
      if (!line) {
        if (word.length <= maxChars) {
          line = word
          index += 1
          continue
        }
        line = `${word.slice(0, Math.max(1, maxChars - 1))}…`
        index += 1
        break
      }
      if (`${line} ${word}`.length <= maxChars) {
        line = `${line} ${word}`
        index += 1
        continue
      }
      break
    }
    if (line) lines.push(line)
  }
  if (index < words.length && lines.length) {
    lines[lines.length - 1] = ellipsizeTitleLine(lines[lines.length - 1], maxChars)
  }
  return lines
}

function pillWidth(label: string): number {
  return Math.min(220, 28 + label.length * 9)
}

export function listingCardSvg(input: CardInput): string {
  const listing = input.listing
  const title = listing ? listing.title : 'Physical goods, paid in Bitcoin'
  const titleLines = wrapTitle(title, listing ? 22 : 24, 3)
  const price = listing ? formatListingPrice(listing.priceSats, input.usdPerBtc) : null
  const pills = listing ? fulfillmentPills(listing).slice(0, 3) : ['bfire.org']
  const titleSize = titleLines.some((line) => line.length > 18) ? 36 : 42

  let photo = ''
  if (input.photoDataUri) {
    const size = input.photoBytes && input.photoType ? imageSize(input.photoBytes, input.photoType) : null
    const box = 488
    const boxX = 58
    const boxY = 71
    let drawW = box
    let drawH = box
    if (size && size.width > 0 && size.height > 0) {
      const scale = Math.min(box / size.width, box / size.height)
      drawW = Math.max(1, Math.round(size.width * scale))
      drawH = Math.max(1, Math.round(size.height * scale))
    }
    const drawX = boxX + Math.round((box - drawW) / 2)
    const drawY = boxY + Math.round((box - drawH) / 2)
    photo = `<image href="${escapeXml(input.photoDataUri)}" x="${drawX}" y="${drawY}" width="${drawW}" height="${drawH}" preserveAspectRatio="xMidYMid meet"/>`
  } else {
    photo = `
      <circle cx="302" cy="292" r="84" fill="#1A1410" stroke="${GLOW}" stroke-width="3"/>
      <text x="302" y="312" text-anchor="middle" font-family="Noto Sans" font-size="84" fill="${GOLD}">₿</text>
      <text x="302" y="410" text-anchor="middle" font-family="Archivo" font-size="18" fill="${MUTED}" letter-spacing="1.4">NO PHOTO</text>
    `
  }

  const titleSvg = titleLines
    .map(
      (line, index) =>
        `<text x="620" y="${168 + index * (titleSize + 6)}" font-family="Newsreader" font-size="${titleSize}" font-weight="600" fill="${INK}">${escapeXml(line)}</text>`,
    )
    .join('')

  const priceY = 168 + titleLines.length * (titleSize + 6) + 36
  const priceSvg = price
    ? `<text x="620" y="${priceY}" font-family="Newsreader" font-size="64" font-weight="600" fill="${EMBER}">${escapeXml(price.hero)}</text>
       ${price.secondary ? `<text x="620" y="${priceY + 36}" font-family="Source Code Pro" font-size="22" fill="${GOLD}">${escapeXml(price.secondary)}</text>` : ''}`
    : `<text x="620" y="${priceY}" font-family="Archivo" font-size="22" fill="${MUTED}">2-of-2 Mutual Escrow on Bitcoin</text>`

  const pillsY = priceY + (price?.secondary ? 64 : 40)
  let pillX = 620
  const pillsSvg = pills
    .map((label) => {
      const text = clampText(label, 28)
      const width = pillWidth(text)
      const node = `<g>
        <rect x="${pillX}" y="${pillsY}" width="${width}" height="36" rx="18" fill="#2A231C" stroke="${LINE}"/>
        <text x="${pillX + width / 2}" y="${pillsY + 24}" text-anchor="middle" font-family="Archivo" font-size="16" font-weight="600" fill="${INK}">${escapeXml(text)}</text>
      </g>`
      pillX += width + 10
      return node
    })
    .join('')

  return `<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="http://www.w3.org/2000/svg" width="${CARD_WIDTH}" height="${CARD_HEIGHT}" viewBox="0 0 ${CARD_WIDTH} ${CARD_HEIGHT}">
  <defs>
    <clipPath id="card">
      <rect x="22" y="22" width="1156" height="586" rx="22"/>
    </clipPath>
  </defs>
  <rect width="${CARD_WIDTH}" height="${CARD_HEIGHT}" fill="${HEARTH}"/>
  <g clip-path="url(#card)">
    <rect x="22" y="22" width="1156" height="586" fill="${PANEL}"/>
    <rect x="22" y="22" width="560" height="586" fill="#181410"/>
    <rect x="50" y="63" width="504" height="504" rx="18" fill="#221C17" stroke="${GLOW}" stroke-width="2"/>
    ${photo}
  </g>
  <rect x="22" y="22" width="1156" height="586" rx="22" fill="none" stroke="${GLOW}" stroke-width="2"/>
  <g>
  <text x="620" y="78" font-family="Noto Sans" font-size="28" fill="${EMBER}">₿</text>
  <text x="648" y="78" font-family="Newsreader" font-size="30" font-weight="600" fill="${INK}">Fire</text>
  <text x="1148" y="76" text-anchor="end" font-family="Archivo" font-size="18" font-weight="600" fill="${MUTED}">bfire.org</text>
  ${titleSvg}
  ${priceSvg}
  ${pillsSvg}
  <line x1="620" y1="548" x2="1148" y2="548" stroke="${LINE}"/>
  <text x="620" y="576" font-family="Archivo" font-size="16" font-weight="600" fill="${MUTED}">2-of-2 Mutual Escrow  ·  No middleman  ·  Pay with Bitcoin</text>
  </g>
</svg>`
}

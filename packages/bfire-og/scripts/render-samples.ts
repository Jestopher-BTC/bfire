import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { renderListingCard } from '../src/render.ts'
import type { OgListing } from '../src/listing.ts'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const outDir = resolve(root, 'samples')

const listing: OgListing = {
  pubkey: 'a'.repeat(64),
  d: 'leica-m6',
  title: 'Leica M6 TTL, black chrome',
  summary: 'Meetup in the Mission or insured ship.',
  description: 'Honest 0.72 finder, light brassing on the baseplate.',
  priceSats: 32000,
  location: 'San Francisco',
  image: '',
  images: [],
  fulfillment: 'both',
  shippingRegion: 'us',
  customRegion: '',
  status: 'active',
  createdAt: 1_700_000_000,
}

async function main() {
  await mkdir(outDir, { recursive: true })
  const { imageForCard } = await import('../src/image.ts')
  const webp = await readFile(resolve(root, '../../public/tutorial/item-ox.webp'))
  const photo = await imageForCard({ bytes: webp, contentType: 'image/webp' })
  const photoUri = `data:${photo.contentType};base64,${photo.bytes.toString('base64')}`
  const withPhoto = await renderListingCard({
    listing: { ...listing, title: 'Heritage ox, trained to yoke', location: 'Lancaster', fulfillment: 'meetup', priceSats: 185000 },
    photoDataUri: photoUri,
    usdPerBtc: 50_000,
  })
  const withoutPhoto = await renderListingCard({
    listing: { ...listing, title: 'Charcoal wool overcoat, 50', location: 'Portland', fulfillment: 'meetup', priceSats: 78000 },
    photoDataUri: null,
    usdPerBtc: 50_000,
  })
  await writeFile(resolve(outDir, 'listing-with-photo.png'), withPhoto)
  await writeFile(resolve(outDir, 'listing-without-photo.png'), withoutPhoto)
  console.log(`wrote ${outDir}/listing-with-photo.png`)
  console.log(`wrote ${outDir}/listing-without-photo.png`)
}

await main()

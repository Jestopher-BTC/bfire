import type { Listing } from '../types'
import { listingImages, listingRestockFromEvent } from '../protocol/listing'
import { loadJson, saveJson, STORAGE_KEYS } from './storage'

function slimListingImage(url: string): string {
  return url.startsWith('data:') ? '/listings/camera.svg' : url
}

export function normalizeStoredListing(item: Listing): Listing {
  const images = listingImages(item).map(slimListingImage)
  return {
    ...item,
    images,
    image: images[0] ?? slimListingImage(item.image || ''),
    restock: item.restock === true || listingRestockFromEvent(item.event),
  }
}

export function loadLocalListings(): Listing[] {
  const stored = loadJson<Listing[]>(STORAGE_KEYS.listings, [])
  if (!Array.isArray(stored)) return []
  return stored.filter((item) => item && typeof item.id === 'string' && !item.sample).map(normalizeStoredListing)
}

export function isLocallySavedListing(listing: Pick<Listing, 'id'>): boolean {
  return loadLocalListings().some((item) => item.id === listing.id)
}

export function saveLocalListings(listings: Listing[]): boolean {
  const local = listings.filter((item) => item && !item.sample)
  if (saveJson(STORAGE_KEYS.listings, local)) return true
  const slim = local.map((item) => {
    const images = listingImages(item).map(slimListingImage)
    return {
      ...item,
      images,
      image: images[0] ?? '/listings/camera.svg',
      event: {
        ...item.event,
        tags: item.event.tags.map((tag) => (tag[0] === 'image' && tag[1]?.startsWith('data:') ? ['image', '/listings/camera.svg'] : tag)),
      },
    }
  })
  return saveJson(STORAGE_KEYS.listings, slim)
}

function listingCreatedAt(listing: Listing): number {
  return listing.event?.created_at ?? 0
}

export function preferListingVersion(current: Listing, incoming: Listing): Listing {
  const currentAt = listingCreatedAt(current)
  const incomingAt = listingCreatedAt(incoming)
  if (incomingAt > currentAt) return incoming
  if (currentAt > incomingAt) return current
  return current
}

export function mergeListings(remote: Listing[], local: Listing[], samples: Listing[]): Listing[] {
  const byId = new Map<string, Listing>()
  for (const item of [...local, ...remote]) {
    if (!item?.id) continue
    const previous = byId.get(item.id)
    byId.set(item.id, previous ? preferListingVersion(previous, item) : item)
  }
  const merged = [...byId.values()]
  const seen = new Set(merged.map((item) => item.id))
  for (const item of samples) {
    if (!item?.id || seen.has(item.id)) continue
    seen.add(item.id)
    merged.push(item)
  }
  return merged
}

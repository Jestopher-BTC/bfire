import type { Listing } from '../types'
import { loadJson, saveJson, STORAGE_KEYS } from './storage'

export function loadLocalListings(): Listing[] {
  const stored = loadJson<Listing[]>(STORAGE_KEYS.listings, [])
  if (!Array.isArray(stored)) return []
  return stored.filter((item) => item && typeof item.id === 'string' && !item.sample)
}

export function isLocallySavedListing(listing: Pick<Listing, 'id'>): boolean {
  return loadLocalListings().some((item) => item.id === listing.id)
}

export function saveLocalListings(listings: Listing[]): boolean {
  const local = listings.filter((item) => item && !item.sample)
  if (saveJson(STORAGE_KEYS.listings, local)) return true
  const slim = local.map((item) => ({
    ...item,
    image: item.image.startsWith('data:') ? '/listings/camera.svg' : item.image,
    event: {
      ...item.event,
      tags: item.event.tags.map((tag) => (tag[0] === 'image' && tag[1]?.startsWith('data:') ? ['image', '/listings/camera.svg'] : tag)),
    },
  }))
  return saveJson(STORAGE_KEYS.listings, slim)
}

export function mergeListings(remote: Listing[], local: Listing[], samples: Listing[]): Listing[] {
  const merged: Listing[] = []
  const seen = new Set<string>()
  for (const group of [local, remote, samples]) {
    for (const item of group) {
      if (!item?.id || seen.has(item.id)) continue
      seen.add(item.id)
      merged.push(item)
    }
  }
  return merged
}

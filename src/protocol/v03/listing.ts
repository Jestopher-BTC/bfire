import type { Event as NostrEvent } from 'nostr-tools/pure'
import { isHex32, isObject, type JsonObject } from './canonical'
import { BF_VERSION } from './types'

export const MAX_LISTING_LIFE_SEC = 30 * 24 * 60 * 60

export interface V03Listing {
  tradeKey: string
  relays: string[]
  contracts: { id: string; params: JsonObject }[]
  requiredExt: string[]
  expiration: number
}

/** Read the v0.3 tags. Returns null for a listing that is not v0.3, is not active, or has expired. */
export function readV03Listing(event: Pick<NostrEvent, 'kind' | 'tags'>, now: number): V03Listing | null {
  if (event.kind !== 30402) return null
  const all = (name: string) => event.tags.filter((tag) => tag[0] === name)
  const bf = all('bf')
  if (bf.length !== 1 || bf[0]![1] !== BF_VERSION || !isHex32(bf[0]![2])) return null
  const expirationText = all('expiration')[0]?.[1] ?? ''
  if (!/^[0-9]{1,12}$/.test(expirationText)) return null
  const expiration = Number(expirationText)
  if (expiration <= now) return null
  const status = all('status')[0]?.[1]
  if (status !== undefined && status !== 'active') return null
  const relays = (all('relays')[0]?.slice(1) ?? []).filter((url) => /^wss:\/\/[^\s]+$/.test(url))
  if (relays.length < 1 || relays.length > 3) return null
  const contracts: V03Listing['contracts'] = []
  for (const [, id, text] of all('contract')) {
    try {
      const params: unknown = JSON.parse(text ?? '')
      if (id && isObject(params)) contracts.push({ id, params: params as JsonObject })
    } catch {
      // Another profile can use a format that this app does not know.
    }
  }
  if (contracts.length === 0) return null
  return { tradeKey: bf[0]![2]!, relays, contracts, requiredExt: all('ext').flatMap((tag) => tag.slice(1)), expiration }
}

export function v03ListingTags(listing: V03Listing): string[][] {
  return [
    ['bf', BF_VERSION, listing.tradeKey],
    ['relays', ...listing.relays],
    ...listing.contracts.map(({ id, params }) => ['contract', id, JSON.stringify(params)]),
    ...(listing.requiredExt.length ? [['ext', ...listing.requiredExt]] : []),
  ]
}

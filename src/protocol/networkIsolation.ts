import { arkadeNetwork } from '../ark/config'
import { MUTINYNET_FORFEIT, type ArkadeNetworkName } from './constants'
import type { Listing } from '../types'

export const MAINNET_LISTING_T = 'bfire'
export const MUTINYNET_LISTING_T = 'bfire-mutinynet'
export const TEST_NETWORK_LISTING_MESSAGE = 'This is a test-network listing'
export const OTHER_NETWORK_LISTING_MESSAGE = 'This listing is on a different network'

const MUTINYNET_OPERATOR_HOST = 'mutinynet.arkade.sh'

export interface NetworkListingLike {
  arkServer?: string
  forfeit?: string
  forfeitAddress?: string
  event?: { tags?: string[][] } | null
  tags?: string[][]
}

function tagsOf(input: NetworkListingLike): string[][] {
  if (Array.isArray(input.tags) && input.tags.length && !input.event) return input.tags
  return input.event?.tags ?? input.tags ?? []
}

function tagValues(tags: string[][], name: string): string[] {
  return tags.filter((tag) => tag[0] === name).map((tag) => (tag[1] ?? '').trim()).filter(Boolean)
}

function looksMutinynetValue(value: string | undefined): boolean {
  const text = (value ?? '').trim().toLowerCase()
  if (!text) return false
  if (text.startsWith('tark1')) return true
  if (text.includes(MUTINYNET_OPERATOR_HOST)) return true
  if (text === MUTINYNET_FORFEIT) return true
  return text.includes('mutinynet')
}

function contractNetworkSignals(tags: string[][]): { mutinynet: boolean; bitcoin: boolean } {
  let mutinynet = false
  let bitcoin = false
  for (const tag of tags) {
    if (tag[0] !== 'contract' || !tag[2]) continue
    try {
      const params = JSON.parse(tag[2]) as { network?: unknown; operator?: unknown; fallback?: unknown }
      const network = typeof params.network === 'string' ? params.network : ''
      const operator = typeof params.operator === 'string' ? params.operator : ''
      const fallback = typeof params.fallback === 'string' ? params.fallback : ''
      if (network === 'mutinynet' || looksMutinynetValue(operator) || looksMutinynetValue(fallback)) mutinynet = true
      if (network === 'bitcoin') bitcoin = true
    } catch {
      // Ignore a contract blob this app cannot read.
    }
  }
  return { mutinynet, bitcoin }
}

export function listingNetworkSignals(input: NetworkListingLike): {
  markedMutinynet: boolean
  markedBitcoin: boolean
  inferredMutinynet: boolean
} {
  const tags = tagsOf(input)
  const tTags = tagValues(tags, 't')
  const networkTags = tagValues(tags, 'network').map((value) => value.toLowerCase())
  const arkServer = (input.arkServer || tagValues(tags, 'ark_server')[0] || '').trim()
  const forfeit = (input.forfeitAddress || input.forfeit || tagValues(tags, 'forfeit')[0] || '').trim()
  const contracts = contractNetworkSignals(tags)
  return {
    markedMutinynet: networkTags.includes('mutinynet') || tTags.includes(MUTINYNET_LISTING_T),
    markedBitcoin: networkTags.includes('bitcoin'),
    inferredMutinynet: looksMutinynetValue(arkServer) || looksMutinynetValue(forfeit) || contracts.mutinynet,
  }
}

/**
 * Mainnet keeps unmarked legacy v0.2 listings. Anything marked or inferred Mutinynet is out.
 * Mutinynet keeps marked listings and unmarked test listings that still carry a Mutinynet
 * contract, operator, or tark address. Unmarked mainnet listings stay off Mutinynet.
 */
export function listingAcceptedOnNetwork(
  input: NetworkListingLike | Pick<Listing, 'arkServer' | 'forfeit' | 'forfeitAddress' | 'event'>,
  network: ArkadeNetworkName = arkadeNetwork(),
): boolean {
  const signals = listingNetworkSignals(input)
  if (network === 'bitcoin') {
    return !signals.markedMutinynet && !signals.inferredMutinynet
  }
  if (signals.markedMutinynet || signals.inferredMutinynet) return true
  return false
}

export function listingFeedTags(network: ArkadeNetworkName = arkadeNetwork()): string[] {
  return network === 'mutinynet' ? [MAINNET_LISTING_T, MUTINYNET_LISTING_T] : [MAINNET_LISTING_T]
}

export function listingPublishTTag(network: ArkadeNetworkName = arkadeNetwork()): string {
  return network === 'mutinynet' ? MUTINYNET_LISTING_T : MAINNET_LISTING_T
}

/** Mainnet keeps `t=bfire` and writes no network tag, so old clients and live trades stay unchanged. */
export function stampListingNetworkTags(tags: string[][], network: ArkadeNetworkName): string[][] {
  const topic = listingPublishTTag(network)
  const next = tags
    .filter((tag) => tag[0] !== 'network')
    .map((tag) => {
      if (tag[0] === 't' && (tag[1] === MAINNET_LISTING_T || tag[1] === MUTINYNET_LISTING_T)) return ['t', topic]
      return [...tag]
    })
  if (!next.some((tag) => tag[0] === 't' && tag[1] === topic)) next.push(['t', topic])
  if (network === 'mutinynet') next.push(['network', 'mutinynet'])
  return next
}

export function listingNetworkBlockMessage(
  input: NetworkListingLike,
  network: ArkadeNetworkName = arkadeNetwork(),
): string | null {
  if (listingAcceptedOnNetwork(input, network)) return null
  const signals = listingNetworkSignals(input)
  if (network === 'bitcoin' && (signals.markedMutinynet || signals.inferredMutinynet)) {
    return TEST_NETWORK_LISTING_MESSAGE
  }
  return OTHER_NETWORK_LISTING_MESSAGE
}

export function tradeEnvelopeAcceptedOnNetwork(
  envelope: object,
  listing: NetworkListingLike | null | undefined,
  network: ArkadeNetworkName = arkadeNetwork(),
): boolean {
  const markedRaw = 'network' in envelope ? (envelope as { network?: unknown }).network : undefined
  const marked = typeof markedRaw === 'string' ? markedRaw.trim().toLowerCase() : ''
  if (network === 'bitcoin') {
    if (marked && marked !== 'bitcoin' && marked !== 'mainnet') return false
    if (listing && !listingAcceptedOnNetwork(listing, 'bitcoin')) return false
    return true
  }
  if (marked === 'bitcoin' || marked === 'mainnet') return false
  if (listing) return listingAcceptedOnNetwork(listing, 'mutinynet')
  return true
}

export function v03MessageAcceptedOnNetwork(
  message: {
    network?: unknown
    body?: { params?: { network?: unknown; operator?: unknown } }
  },
  network: ArkadeNetworkName = arkadeNetwork(),
): boolean {
  const marked = typeof message.network === 'string' ? message.network.trim().toLowerCase() : ''
  const params = message.body?.params
  const paramsNetwork = typeof params?.network === 'string' ? params.network.trim().toLowerCase() : ''
  const operator = typeof params?.operator === 'string' ? params.operator : ''
  if (network === 'bitcoin') {
    if (marked && marked !== 'bitcoin' && marked !== 'mainnet') return false
    if (paramsNetwork && paramsNetwork !== 'bitcoin') return false
    if (looksMutinynetValue(operator)) return false
    return true
  }
  if (marked === 'bitcoin' || marked === 'mainnet' || paramsNetwork === 'bitcoin') return false
  if (marked === 'mutinynet' || paramsNetwork === 'mutinynet' || looksMutinynetValue(operator)) return true
  return !marked && !paramsNetwork
}

export function stampTradeEnvelopeNetwork<T extends Record<string, unknown>>(
  envelope: T,
  network: ArkadeNetworkName = arkadeNetwork(),
): T {
  if (network !== 'mutinynet') return envelope
  return { ...envelope, network: 'mutinynet' }
}

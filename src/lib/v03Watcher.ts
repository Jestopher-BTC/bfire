import { parseArkadeNetwork, type ArkadeNetworkName } from '../protocol/constants'

function buildNetwork(): ArkadeNetworkName {
  return parseArkadeNetwork(typeof import.meta !== 'undefined' ? import.meta.env?.VITE_ARKADE_NETWORK : undefined)
}

/**
 * One watcher URL for this build. Empty means this build has no watcher.
 * A Mutinynet build never uses the mainnet watcher.
 */
export function v03WatcherUrl(network: ArkadeNetworkName = buildNetwork()): string | undefined {
  const raw = typeof import.meta !== 'undefined' ? import.meta.env?.VITE_V03_WATCHER_URL : undefined
  if (typeof raw !== 'string' || !raw.trim()) return undefined
  try {
    const url = new URL(raw.trim())
    if (network === 'mutinynet' && /(^|\.)bfire\.org$/i.test(url.hostname) && !/mutiny/i.test(url.href)) {
      return undefined
    }
    return url.href.replace(/\/$/, '')
  } catch {
    return undefined
  }
}

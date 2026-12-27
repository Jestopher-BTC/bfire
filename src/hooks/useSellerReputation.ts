import { useEffect, useState } from 'react'
import { fetchReputationSnapshot } from '../nostr/reputation'
import { reputationCacheEpoch, subscribeReputationInvalidation } from '../nostr/reputationCache'
import { anonymousReputation, type ReputationSnapshot } from '../protocol/reputation'
import { activeRelays } from '../nostr/relayList'

export function useSellerReputation(
  pubkey: string | undefined,
  relays: string[],
  attached = true,
): { reputation: ReputationSnapshot; loading: boolean } {
  const [reputation, setReputation] = useState<ReputationSnapshot>(() => anonymousReputation(pubkey ?? ''))
  const [loading, setLoading] = useState(Boolean(pubkey && attached))
  const [cacheEpoch, setCacheEpoch] = useState(() => reputationCacheEpoch())
  const relayKey = activeRelays(relays).join('|')

  useEffect(() => subscribeReputationInvalidation(() => setCacheEpoch(reputationCacheEpoch())), [])

  useEffect(() => {
    if (!pubkey || !attached) {
      setReputation(anonymousReputation(pubkey ?? ''))
      setLoading(false)
      return
    }
    let cancelled = false
    queueMicrotask(() => {
      if (!cancelled) setLoading(true)
    })
    void fetchReputationSnapshot(pubkey, relayKey.split('|').filter(Boolean))
      .then((snapshot) => {
        if (!cancelled) setReputation(snapshot)
      })
      .catch(() => {
        if (!cancelled) setReputation(anonymousReputation(pubkey))
      })
      .finally(() => {
        if (!cancelled) setLoading(false)
      })
    return () => {
      cancelled = true
    }
  }, [attached, cacheEpoch, pubkey, relayKey])

  return { reputation, loading }
}

import { useEffect, useRef } from 'react'
import { arkadeNetwork } from '../ark/config'
import { escrowCheckFor, escrowNeedsCheck, verifyLiveFunding } from '../ark/verifyLive'
import type { StoredTrade } from '../types'

const RETRY_MS = 10_000

/** Confirm a locked live escrow with the operator and save the result. Retries while the operator catches up. */
export function useEscrowCheck(
  stored: StoredTrade | undefined,
  getStoredTrade: (id: string) => StoredTrade | undefined,
  upsertTrade: (stored: StoredTrade) => void,
): boolean {
  const needed = Boolean(stored && escrowNeedsCheck(stored))
  const id = stored?.id ?? ''
  const save = useRef({ getStoredTrade, upsertTrade })
  useEffect(() => {
    save.current = { getStoredTrade, upsertTrade }
  }, [getStoredTrade, upsertTrade])

  useEffect(() => {
    if (!needed) return
    let cancelled = false
    let timer: ReturnType<typeof setTimeout> | undefined
    async function run() {
      const current = save.current.getStoredTrade(id)
      if (!current || cancelled) return
      const check = escrowCheckFor(current, await verifyLiveFunding({ stored: current, network: arkadeNetwork() }))
      if (cancelled) return
      const latest = save.current.getStoredTrade(id)
      if (!latest) return
      if (latest.escrowCheck?.status !== check.status || latest.escrowCheck.reason !== check.reason) {
        save.current.upsertTrade({ ...latest, escrowCheck: check })
      }
      if (check.status === 'pending') timer = setTimeout(() => void run(), RETRY_MS)
    }
    void run()
    return () => {
      cancelled = true
      if (timer) clearTimeout(timer)
    }
  }, [id, needed])

  return needed
}

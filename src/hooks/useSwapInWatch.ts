import { useEffect, useRef, useState } from 'react'
import type { SwapAdapter } from '../ark/swap'
import { loadPendingSwaps, upsertPendingSwap } from '../ark/recoveryStore'
import { decodeInvoiceExpiry } from '../ark/invoiceExpiry'
import {
  swapInPhaseFromUpdate,
  swapInProgressFromUpdate,
  swapInStatusCopy,
  type SwapInPhase,
  type SwapInProgress,
  type SwapInSurface,
} from '../ark/swapInProgress'
import { useActionFeedback } from '../state/ActionFeedback'

const POLL_MS = 2_000

function persistPhase(swapId: string, progress: SwapInProgress): void {
  const previous = loadPendingSwaps().find((item) => item.id === swapId)
  if (!previous) return
  const status =
    progress.phase === 'credited'
      ? 'claimed'
      : progress.phase === 'expired'
        ? 'lapsed'
        : progress.phase === 'failed'
          ? 'failed'
          : progress.outcome
  if (previous.status === status) return
  upsertPendingSwap({
    ...previous,
    invoice: progress.invoice ?? previous.invoice,
    status,
    updatedAt: Math.floor(Date.now() / 1000),
  })
}

export function useSwapInWatch(input: {
  adapter: SwapAdapter | null
  swapId: string
  invoice: string
  surface: SwapInSurface
  netSats?: number
  onCredited?: () => void
}): {
  progress: SwapInProgress | null
  phase: SwapInPhase
} {
  const { notify } = useActionFeedback()
  const [progress, setProgress] = useState<SwapInProgress | null>(null)
  const lastPhase = useRef<SwapInPhase | ''>('')
  const credited = useRef(false)
  const onCredited = useRef(input.onCredited)

  useEffect(() => {
    onCredited.current = input.onCredited
  }, [input.onCredited])

  useEffect(() => {
    lastPhase.current = ''
    credited.current = false
    if (!input.swapId) {
      setProgress(null)
      return
    }
    setProgress({
      id: input.swapId,
      phase: 'waiting',
      outcome: 'open',
      invoice: input.invoice,
    })
  }, [input.invoice, input.swapId])

  useEffect(() => {
    if (!input.swapId) return
    let cancelled = false

    const apply = (next: SwapInProgress) => {
      if (cancelled) return
      persistPhase(input.swapId, next)
      setProgress(next)
      if (lastPhase.current !== next.phase) {
        lastPhase.current = next.phase
        if (next.phase !== 'waiting') {
          const copy = swapInStatusCopy({
            phase: next.phase,
            surface: input.surface,
            netSats: input.netSats,
            failure: next.failure,
          })
          notify(copy.toast, next.phase === 'failed' || next.phase === 'expired' ? 'error' : 'ok')
        }
      }
      if (next.phase === 'credited' && !credited.current) {
        credited.current = true
        onCredited.current?.()
      }
    }

    const stopWatch = input.adapter?.watchSwapIn?.(input.swapId, apply)

    const poll = async () => {
      if (!input.adapter) return
      try {
        const rows = await input.adapter.listSwaps()
        const found = rows.find((row) => row.id === input.swapId)
        if (found) {
          apply(
            swapInProgressFromUpdate(input.swapId, {
              outcome: found.status,
              status: found.status,
              swap: { id: found.id, artifact: found.invoice ? { bolt11: found.invoice } : undefined },
            }),
          )
        }
      } catch {
        // Keep the last known card state; the next poll or onUpdate can recover.
      }
      if (input.invoice && lastPhase.current === 'waiting') {
        const expiry = await decodeInvoiceExpiry(input.invoice)
        if (expiry && expiry.remainingSec <= 0) {
          apply({
            id: input.swapId,
            phase: 'expired',
            outcome: 'lapsed',
            invoice: input.invoice,
          })
        }
      }
    }

    void poll()
    const timer = window.setInterval(() => {
      void poll()
    }, POLL_MS)

    return () => {
      cancelled = true
      stopWatch?.()
      window.clearInterval(timer)
    }
  }, [input.adapter, input.invoice, input.netSats, input.surface, input.swapId, notify])

  const phase = progress?.phase ?? (input.swapId ? swapInPhaseFromUpdate({ outcome: 'open' }) : 'waiting')
  return { progress, phase }
}

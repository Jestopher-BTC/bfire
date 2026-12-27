import { formatSats } from '../lib/format'

/** UI phases for a Lightning swap-in, mapped from `@arkade-os/swap` Outcome + RFQ detail. */
export type SwapInPhase = 'waiting' | 'paid' | 'claiming' | 'credited' | 'failed' | 'expired'

export type SwapInSurface = 'trade' | 'payout'

export interface SwapInUpdateLike {
  outcome?: string
  status?: string
  detail?: {
    family?: string
    state?: string
    status?: string
  }
  swap?: {
    id?: string
    outcome?: string
    failure?: string
    artifact?: { bolt11?: string }
  }
  failure?: string
}

export interface SwapInProgress {
  id: string
  phase: SwapInPhase
  outcome: string
  protocolState?: string
  invoice?: string
  failure?: string
}

const WAITING_OUTCOMES = new Set(['accepted', 'funding', 'open', 'pending', 'created'])
const PAID_PROTOCOL = new Set(['claimable'])
const CLAIMING_PROTOCOL = new Set(['claimed'])
const CREDITED_OUTCOMES = new Set(['claimed', 'settled'])
const EXPIRED_OUTCOMES = new Set(['lapsed'])
const FAILED_OUTCOMES = new Set(['failed', 'cancelled', 'refunded', 'needs_recovery'])

export function swapInPhaseFromUpdate(update: SwapInUpdateLike): SwapInPhase {
  const outcome = String(update.outcome ?? update.swap?.outcome ?? update.status ?? 'open')
  const protocol = String(update.detail?.state ?? update.detail?.status ?? '')

  if (CREDITED_OUTCOMES.has(outcome) || protocol === 'settled') return 'credited'
  if (EXPIRED_OUTCOMES.has(outcome) || (protocol === 'refunded' && outcome !== 'claimed')) return 'expired'
  if (FAILED_OUTCOMES.has(outcome) || protocol === 'failed') return 'failed'
  if (CLAIMING_PROTOCOL.has(protocol)) return 'claiming'
  if (outcome === 'funded' || PAID_PROTOCOL.has(protocol)) return 'paid'
  if (WAITING_OUTCOMES.has(outcome) || protocol === 'pending' || !outcome) return 'waiting'
  return 'waiting'
}

export function swapInProgressFromUpdate(id: string, update: SwapInUpdateLike): SwapInProgress {
  return {
    id,
    phase: swapInPhaseFromUpdate(update),
    outcome: String(update.outcome ?? update.swap?.outcome ?? update.status ?? 'open'),
    protocolState: update.detail?.state ?? update.detail?.status,
    invoice: update.swap?.artifact?.bolt11,
    failure: update.failure ?? update.swap?.failure,
  }
}

export function swapInStatusCopy(input: {
  phase: SwapInPhase
  surface: SwapInSurface
  netSats?: number
  failure?: string
}): { title: string; body: string; toast: string } {
  const amount = input.netSats != null ? formatSats(input.netSats) : 'Sats'
  if (input.phase === 'waiting') {
    return {
      title: 'Waiting for payment',
      body: 'Scan or copy this invoice. This card updates as soon as the Lightning payment is seen.',
      toast: 'Waiting for Lightning payment',
    }
  }
  if (input.phase === 'paid') {
    return {
      title: 'Payment received!',
      body: 'Lightning payment received — claiming to your BFire wallet…',
      toast: 'Lightning payment received — claiming to your BFire wallet…',
    }
  }
  if (input.phase === 'claiming') {
    return {
      title: 'Payment received!',
      body: 'Lightning payment received — claiming to your BFire wallet…',
      toast: 'Lightning payment received — claiming to your BFire wallet…',
    }
  }
  if (input.phase === 'credited') {
    const body =
      input.surface === 'trade'
        ? `${amount} credited to your BFire wallet — ready to lock`
        : `${amount} added to your BFire wallet`
    return {
      title: 'Credited & ready!',
      body,
      toast: body,
    }
  }
  if (input.phase === 'expired') {
    return {
      title: 'Invoice expired',
      body: 'This Lightning invoice expired before it was paid. Create a new invoice to try again.',
      toast: 'Lightning invoice expired',
    }
  }
  return {
    title: 'Swap failed',
    body: input.failure || 'This Lightning swap failed. Create a new invoice to try again.',
    toast: input.failure || 'Lightning swap failed',
  }
}

export function swapInStepIndex(phase: SwapInPhase): number {
  if (phase === 'waiting') return 0
  if (phase === 'paid') return 1
  if (phase === 'claiming') return 2
  if (phase === 'credited') return 3
  return -1
}

export const SWAP_IN_STEPS = [
  { id: 'waiting', label: 'Waiting for payment' },
  { id: 'paid', label: 'Payment received' },
  { id: 'claiming', label: 'Claiming' },
  { id: 'credited', label: 'Credited' },
] as const

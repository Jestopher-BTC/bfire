import { describe, expect, it } from 'vitest'
import {
  swapInPhaseFromUpdate,
  swapInStatusCopy,
  swapInStepIndex,
} from '../src/ark/swapInProgress'

describe('swap-in live state mapping', () => {
  it('maps Arkade swap outcomes and RFQ detail onto the QR card phases', () => {
    expect(swapInPhaseFromUpdate({ outcome: 'open', detail: { family: 'rfq', state: 'pending' } })).toBe('waiting')
    expect(swapInPhaseFromUpdate({ outcome: 'accepted' })).toBe('waiting')
    expect(swapInPhaseFromUpdate({ outcome: 'funded', detail: { family: 'rfq', state: 'claimable' } })).toBe('paid')
    expect(swapInPhaseFromUpdate({ outcome: 'funded', detail: { family: 'rfq', state: 'claimed' } })).toBe('claiming')
    expect(swapInPhaseFromUpdate({ outcome: 'claimed', detail: { family: 'rfq', state: 'settled' } })).toBe('credited')
    expect(swapInPhaseFromUpdate({ outcome: 'lapsed', detail: { family: 'rfq', state: 'refunded' } })).toBe('expired')
    expect(swapInPhaseFromUpdate({ outcome: 'failed', detail: { family: 'rfq', state: 'failed' } })).toBe('failed')
  })

  it('uses trade and payout credited copy and keeps a retryable failure step', () => {
    expect(swapInStatusCopy({ phase: 'paid', surface: 'trade', netSats: 2000 }).toast).toMatch(
      /Lightning payment received/,
    )
    expect(swapInStatusCopy({ phase: 'credited', surface: 'trade', netSats: 2000 }).body).toBe(
      '2,000 sats credited to your BFire wallet — ready to lock',
    )
    expect(swapInStatusCopy({ phase: 'credited', surface: 'payout', netSats: 2000 }).body).toBe(
      '2,000 sats added to your BFire wallet',
    )
    expect(swapInStepIndex('claiming')).toBe(2)
    expect(swapInStepIndex('failed')).toBe(-1)
  })
})

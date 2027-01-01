// File: tests/v03/pr173-r2-refund-alert.test.ts
/**
 * Round 2 proof for PR #173 at 08b4782 (addendum item b). Fails on that commit.
 * The buyer's app signs a full refund without a tap, so that stage must not raise an alert.
 * An alert can only fire while BFire runs, and then the app already signs the refund by itself.
 */
import { describe, expect, it } from 'vitest'
import { stageOf } from '../../src/components/v03/stage'

describe('PR 173 round 2 addendum (b): no alert for an auto-signed full refund', () => {
  it('has no alert while the buyer app signs a full refund, or after it signed', () => {
    for (const autoRefund of ['waiting', 'approved'] as const) {
      const stage = stageOf('buyer', { state: 'locked', reason: null, placeKind: 'locked', autoRefund, proposals: [] })
      expect(stage.key).toBe('refunded')
      expect(stage.alert).toBeNull()
    }
  })

})

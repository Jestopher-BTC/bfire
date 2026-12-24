import { describe, expect, it } from 'vitest'
import { modeCopy } from '../src/lib/modeCopy'

describe('mode copy', () => {
  it('labels practice mode as simulated with no real sats', () => {
    const copy = modeCopy(true)
    expect(copy.kind).toBe('practice')
    expect(copy.short).toMatch(/no real sats/i)
    expect(copy.detail).toMatch(/simulated Lightning/i)
    expect(copy.detail).toMatch(/wallet stays closed/i)
    expect(copy.detail).not.toMatch(/mainnet wallet/i)
  })

  it('describes live mode as a real Arkade wallet with remaining simulated gaps', () => {
    const copy = modeCopy(false)
    expect(copy.kind).toBe('live')
    expect(copy.short).toMatch(/Arkade wallet/)
    expect(copy.short).toMatch(/simulated/i)
    expect(copy.detail).toMatch(/real Arkade wallet/)
    expect(copy.detail).toMatch(/fund a MAD escrow/)
    expect(copy.detail).toMatch(/Lightning swaps/)
    expect(copy.detail).toMatch(/follow-up work/)
  })
})

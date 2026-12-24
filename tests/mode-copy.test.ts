import { describe, expect, it } from 'vitest'
import { modeCopy } from '../src/lib/modeCopy'

describe('mode copy', () => {
  it('labels practice mode as simulated with no real sats', () => {
    const copy = modeCopy(true)
    expect(copy.kind).toBe('practice')
    expect(copy.short).toMatch(/no real sats/i)
    expect(copy.detail).toMatch(/simulated Lightning/i)
    expect(copy.detail).not.toMatch(/mainnet wallet/i)
  })

  it('does not claim live mode moves mainnet sats while Lightning is simulated', () => {
    const copy = modeCopy(false)
    expect(copy.kind).toBe('live')
    expect(copy.short).toMatch(/Mutinynet/)
    expect(copy.short).toMatch(/simulated/i)
    expect(copy.detail).toMatch(/real Nostr relays/)
    expect(copy.detail).toMatch(/not Bitcoin mainnet/)
    expect(copy.detail).toMatch(/still simulated/)
    expect(copy.detail).not.toMatch(/real sats/i)
  })
})

import { describe, expect, it } from 'vitest'
import { DEFAULT_FORFEIT, defaultForfeitForNetwork } from '../src/protocol/constants'

describe('network-aware forfeit defaults', () => {
  it('returns the Mutinynet faucet return address on mutinynet', () => {
    expect(defaultForfeitForNetwork('mutinynet')).toBe('refund@lnurl.mutinynet.com')
  })

  it('returns the BFire Maintainers destination on bitcoin', () => {
    expect(defaultForfeitForNetwork('bitcoin')).toBe('maintainers@bfire.org')
  })

  it('uses the configured Arkade network for DEFAULT_FORFEIT', () => {
    expect(DEFAULT_FORFEIT).toBe(defaultForfeitForNetwork('mutinynet'))
  })
})

import { describe, expect, it } from 'vitest'
import {
  BFIRE_MAINTAINER_LIGHTNING_ADDRESS,
  BFIRE_MAINTAINERS_FORFEIT,
  DEFAULT_FORFEIT,
  MAINNET_FORFEIT,
  defaultForfeitForNetwork,
} from '../src/protocol/constants'
import {
  defaultVerifiedBeneficiary,
  forfeitLabelFor,
  isVerifiedForfeitAddress,
  verifiedBeneficiariesFor,
} from '../src/lib/forfeitRegistry'
import { EMPTY_SELL_DRAFT } from '../src/lib/sellDraft'
import { sampleListings } from '../src/sandbox/samples'

describe('network-aware forfeit defaults', () => {
  it('returns the Mutinynet faucet return address on mutinynet', () => {
    expect(defaultForfeitForNetwork('mutinynet')).toBe('refund@lnurl.mutinynet.com')
  })

  it('returns the official ₿Fire protocol maintainer Lightning Address on bitcoin', () => {
    expect(BFIRE_MAINTAINER_LIGHTNING_ADDRESS).toBe('bfire@ambosspay.com')
    expect(BFIRE_MAINTAINERS_FORFEIT).toBe('bfire@ambosspay.com')
    expect(defaultForfeitForNetwork('bitcoin')).toBe('bfire@ambosspay.com')
  })

  it('uses the configured Arkade network for DEFAULT_FORFEIT', () => {
    expect(DEFAULT_FORFEIT).toBe(defaultForfeitForNetwork('bitcoin'))
    expect(DEFAULT_FORFEIT).toBe('bfire@ambosspay.com')
  })

  it('keeps OpenSats as a verified mainnet preset beside the maintainer default', () => {
    const mainnet = verifiedBeneficiariesFor('bitcoin')
    expect(defaultVerifiedBeneficiary('bitcoin')).toMatchObject({
      id: 'bfire-maintainers',
      address: 'bfire@ambosspay.com',
      label: '₿Fire Protocol Maintainers',
    })
    expect(mainnet.map((item) => item.address)).toEqual(
      expect.arrayContaining(['bfire@ambosspay.com', MAINNET_FORFEIT]),
    )
    expect(isVerifiedForfeitAddress('opensats@npub.cash', 'bitcoin')).toBe(true)
    expect(forfeitLabelFor('bfire@ambosspay.com')).toBe('₿Fire Protocol Maintainers')
    expect(forfeitLabelFor('opensats@npub.cash')).toBe('OpenSats')
    expect(isVerifiedForfeitAddress('donor@example.com', 'bitcoin')).toBe(false)
  })

  it('seeds sell drafts and practice listings with the maintainer default', () => {
    expect(EMPTY_SELL_DRAFT.forfeitAddress).toBe('bfire@ambosspay.com')
    expect(EMPTY_SELL_DRAFT.forfeitLabel).toBe('₿Fire Protocol Maintainers')
    expect(sampleListings()[0]?.forfeit).toBe('bfire@ambosspay.com')
    expect(sampleListings()[0]?.forfeitLabel).toBe('₿Fire Protocol Maintainers')
  })
})

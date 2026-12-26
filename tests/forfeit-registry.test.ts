import { ArkAddress } from '@arkade-os/sdk'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  beneficiaryLiveStatus,
  findVerifiedBeneficiary,
  isVerifiedForfeitAddress,
  resolveListingForfeit,
  verifiedBeneficiariesFor,
} from '../src/lib/forfeitRegistry'
import { BFIRE_MAINTAINERS_FORFEIT, BFIRE_MAINTAINERS_FORFEIT_ARK } from '../src/protocol/constants'
import { assertLiveForfeitDestination } from '../src/ark/liveEscrow'
import { hexToBytes } from '../src/lib/bytes'

afterEach(() => {
  vi.unstubAllEnvs()
})

function otherMainnetArk(): string {
  const operator = hexToBytes('8202bebddeb1f7442803897a85eaf3ce9254d07df0172fc3725ab5f0d097779c')
  const vtxo = hexToBytes('11'.repeat(32))
  return new ArkAddress(operator, vtxo, 'ark').encode()
}

describe('verified forfeit beneficiary registry', () => {
  it('maps BFire Maintainers, OpenSats, and Brink by Lightning Address', () => {
    expect(BFIRE_MAINTAINERS_FORFEIT).toBe('bfire@ambosspay.com')
    expect(findVerifiedBeneficiary('bfire@ambosspay.com', 'bitcoin')?.label).toBe('₿Fire Protocol Maintainers')
    expect(findVerifiedBeneficiary('opensats@npub.cash', 'bitcoin')?.label).toBe('OpenSats')
    expect(findVerifiedBeneficiary('donate@brink.dev', 'bitcoin')?.label).toBe('Brink')
    expect(isVerifiedForfeitAddress('bfire@ambosspay.com', 'bitcoin')).toBe(true)
  })

  it('pins the official mainnet ark1 for BFire Maintainers and leaves OpenSats and Brink awaiting', () => {
    const list = verifiedBeneficiariesFor('bitcoin')
    const maintainers = list.find((item) => item.id === 'bfire-maintainers')
    const opensats = list.find((item) => item.id === 'opensats')
    const brink = list.find((item) => item.id === 'brink')
    expect(maintainers?.arkAddress).toBe(BFIRE_MAINTAINERS_FORFEIT_ARK)
    expect(beneficiaryLiveStatus(maintainers!, 'bitcoin')).toBe('verified')
    expect(opensats?.arkAddress).toBeUndefined()
    expect(brink?.arkAddress).toBeUndefined()
    expect(beneficiaryLiveStatus(opensats!, 'bitcoin')).toBe('awaiting-ark')
    expect(beneficiaryLiveStatus(brink!, 'bitcoin')).toBe('awaiting-ark')
  })

  it('keeps Practice listings on the Lightning Address and publishes the default Live ark1 for BFire Maintainers', () => {
    expect(resolveListingForfeit({ sandbox: true, chosen: 'bfire@ambosspay.com', network: 'bitcoin' }).forfeit).toBe(
      'bfire@ambosspay.com',
    )
    const live = resolveListingForfeit({ sandbox: false, chosen: 'bfire@ambosspay.com', network: 'bitcoin' })
    expect(live.forfeit).toBe(BFIRE_MAINTAINERS_FORFEIT_ARK)
    expect(live.forfeitLabel).toBe('₿Fire Protocol Maintainers')
    expect(assertLiveForfeitDestination({ forfeit: 'bfire@ambosspay.com', forfeitAddress: 'bfire@ambosspay.com' }, 'bitcoin')).toBe(
      BFIRE_MAINTAINERS_FORFEIT_ARK,
    )
  })

  it('still refuses Live OpenSats and Brink until they pin an ark1', () => {
    expect(() => resolveListingForfeit({ sandbox: false, chosen: 'opensats@npub.cash', network: 'bitcoin' })).toThrow(
      /awaiting a pinned ark1/,
    )
    expect(() =>
      assertLiveForfeitDestination({ forfeit: 'opensats@npub.cash', forfeitAddress: 'opensats@npub.cash' }, 'bitcoin'),
    ).toThrow(/ark1|awaiting/)
    expect(() => resolveListingForfeit({ sandbox: false, chosen: 'donate@brink.dev', network: 'bitcoin' })).toThrow(
      /awaiting a pinned ark1/,
    )
  })

  it('lets VITE_BFIRE_MAINTAINER_FORFEIT_ARK override the default maintainer ark1', () => {
    const ark = otherMainnetArk()
    vi.stubEnv('VITE_BFIRE_MAINTAINER_FORFEIT_ARK', ark)
    const resolved = resolveListingForfeit({ sandbox: false, chosen: 'bfire@ambosspay.com', network: 'bitcoin' })
    expect(resolved.forfeit).toBe(ark)
    expect(resolved.forfeitLabel).toBe('₿Fire Protocol Maintainers')
    expect(resolved.liveArk).toBe(ark)
    expect(resolved.forfeit).not.toBe(BFIRE_MAINTAINERS_FORFEIT_ARK)
  })
})

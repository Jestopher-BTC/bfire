import {
  ARKADE_NETWORK,
  BFIRE_MAINTAINERS_FORFEIT,
  BRINK_FORFEIT,
  MAINNET_FORFEIT,
  MUTINYNET_FORFEIT,
  defaultForfeitForNetwork,
  type ArkadeNetworkName,
} from '../protocol/constants'

export interface VerifiedBeneficiary {
  id: string
  address: string
  label: string
  network: ArkadeNetworkName | 'any'
}

export const VERIFIED_BENEFICIARIES: VerifiedBeneficiary[] = [
  {
    id: 'mutinynet-faucet',
    address: MUTINYNET_FORFEIT,
    label: 'Mutinynet Faucet',
    network: 'mutinynet',
  },
  {
    id: 'bfire-maintainers',
    address: BFIRE_MAINTAINERS_FORFEIT,
    label: '₿Fire Protocol Maintainers',
    network: 'bitcoin',
  },
  {
    id: 'opensats',
    address: MAINNET_FORFEIT,
    label: 'OpenSats',
    network: 'bitcoin',
  },
  {
    id: 'brink',
    address: BRINK_FORFEIT,
    label: 'Brink',
    network: 'bitcoin',
  },
]

export function normalizeForfeitAddress(value: string): string {
  return value.trim().toLowerCase()
}

export function verifiedBeneficiariesFor(
  network: ArkadeNetworkName = ARKADE_NETWORK,
): VerifiedBeneficiary[] {
  return VERIFIED_BENEFICIARIES.filter((item) => item.network === network || item.network === 'any')
}

export function defaultVerifiedBeneficiary(
  network: ArkadeNetworkName = ARKADE_NETWORK,
): VerifiedBeneficiary {
  const list = verifiedBeneficiariesFor(network)
  const preferred = normalizeForfeitAddress(defaultForfeitForNetwork(network))
  return list.find((item) => normalizeForfeitAddress(item.address) === preferred) ?? list[0] ?? VERIFIED_BENEFICIARIES[0]
}

export function findVerifiedBeneficiary(
  address: string,
  network: ArkadeNetworkName = ARKADE_NETWORK,
): VerifiedBeneficiary | undefined {
  const needle = normalizeForfeitAddress(address)
  if (!needle) return undefined
  return verifiedBeneficiariesFor(network).find((item) => normalizeForfeitAddress(item.address) === needle)
}

export function isVerifiedForfeitAddress(
  address: string,
  network: ArkadeNetworkName = ARKADE_NETWORK,
): boolean {
  return Boolean(findVerifiedBeneficiary(address, network))
}

export function forfeitLabelFor(
  address: string,
  fallback = '',
  network: ArkadeNetworkName = ARKADE_NETWORK,
): string {
  const verified = findVerifiedBeneficiary(address, network)
  if (verified) return verified.label
  const custom = fallback.trim()
  return custom || 'Custom forfeit address'
}

export const UNVERIFIED_FORFEIT_WARNING =
  'Unverified forfeit address — if the seller controls this address, they have no penalty for burning escrow.'

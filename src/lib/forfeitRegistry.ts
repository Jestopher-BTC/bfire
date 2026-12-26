import {
  ARKADE_NETWORK,
  BFIRE_MAINTAINERS_FORFEIT,
  BFIRE_MAINTAINERS_FORFEIT_ARK,
  BRINK_FORFEIT,
  MAINNET_FORFEIT,
  MUTINYNET_FORFEIT,
  addressPrefixFor,
  defaultForfeitForNetwork,
  type ArkadeNetworkName,
} from '../protocol/constants'
import { isLightningAddress, normalizeLightningAddress } from './lightning'

export interface VerifiedBeneficiary {
  id: string
  /** Lightning Address shown to users. */
  address: string
  lightningAddress: string
  label: string
  network: ArkadeNetworkName | 'any'
  arkAddress?: string
}

function readEnv(name: string): string {
  try {
    const env = typeof import.meta !== 'undefined' ? (import.meta.env as Record<string, string | undefined>) : undefined
    const value = env?.[name]
    return typeof value === 'string' && value.trim() ? value.trim() : ''
  } catch {
    return ''
  }
}

function pinnedArk(network: ArkadeNetworkName, value: string): string | undefined {
  const trimmed = value.trim()
  if (!trimmed.startsWith(addressPrefixFor(network))) return undefined
  return trimmed
}

function maintainerArk(network: ArkadeNetworkName): string | undefined {
  if (network === 'bitcoin') {
    return pinnedArk('bitcoin', readEnv('VITE_BFIRE_MAINTAINER_FORFEIT_ARK')) ?? BFIRE_MAINTAINERS_FORFEIT_ARK
  }
  return pinnedArk(
    'mutinynet',
    readEnv('VITE_BFIRE_MUTINYNET_FORFEIT_ARK_ADDRESS') || readEnv('VITE_BFIRE_MAINTAINER_FORFEIT_ARK'),
  )
}

export function verifiedBeneficiariesFor(
  network: ArkadeNetworkName = ARKADE_NETWORK,
): VerifiedBeneficiary[] {
  if (network === 'mutinynet') {
    const arkAddress = maintainerArk('mutinynet')
    return [
      {
        id: 'mutinynet-faucet',
        address: MUTINYNET_FORFEIT,
        lightningAddress: MUTINYNET_FORFEIT,
        label: 'Mutinynet Faucet',
        network: 'mutinynet',
        ...(arkAddress ? { arkAddress } : {}),
      },
    ]
  }
  const maintainersArk = maintainerArk('bitcoin')
  const opensatsArk = pinnedArk('bitcoin', readEnv('VITE_OPENSATS_FORFEIT_ARK'))
  const brinkArk = pinnedArk('bitcoin', readEnv('VITE_BRINK_FORFEIT_ARK'))
  return [
    {
      id: 'bfire-maintainers',
      address: BFIRE_MAINTAINERS_FORFEIT,
      lightningAddress: BFIRE_MAINTAINERS_FORFEIT,
      label: '₿Fire Protocol Maintainers',
      network: 'bitcoin',
      ...(maintainersArk ? { arkAddress: maintainersArk } : {}),
    },
    {
      id: 'opensats',
      address: MAINNET_FORFEIT,
      lightningAddress: MAINNET_FORFEIT,
      label: 'OpenSats',
      network: 'bitcoin',
      ...(opensatsArk ? { arkAddress: opensatsArk } : {}),
    },
    {
      id: 'brink',
      address: BRINK_FORFEIT,
      lightningAddress: BRINK_FORFEIT,
      label: 'Brink',
      network: 'bitcoin',
      ...(brinkArk ? { arkAddress: brinkArk } : {}),
    },
  ]
}

export const VERIFIED_BENEFICIARIES: VerifiedBeneficiary[] = [
  ...verifiedBeneficiariesFor('bitcoin'),
  ...verifiedBeneficiariesFor('mutinynet'),
]

export function normalizeForfeitAddress(value: string): string {
  return value.trim().toLowerCase()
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
  return verifiedBeneficiariesFor(network).find((item) => {
    if (normalizeForfeitAddress(item.lightningAddress) === needle) return true
    if (normalizeForfeitAddress(item.address) === needle) return true
    if (item.arkAddress && normalizeForfeitAddress(item.arkAddress) === needle) return true
    return false
  })
}

export function isVerifiedForfeitAddress(
  address: string,
  network: ArkadeNetworkName = ARKADE_NETWORK,
): boolean {
  return Boolean(findVerifiedBeneficiary(address, network))
}

export function pinnedArkForBeneficiary(
  beneficiary: VerifiedBeneficiary,
  network: ArkadeNetworkName = ARKADE_NETWORK,
): string | undefined {
  if (!beneficiary.arkAddress) return undefined
  return beneficiary.arkAddress.startsWith(addressPrefixFor(network)) ? beneficiary.arkAddress : undefined
}

export function liveForfeitArkFor(
  address: string,
  network: ArkadeNetworkName = ARKADE_NETWORK,
): string | undefined {
  const verified = findVerifiedBeneficiary(address, network)
  if (verified) return pinnedArkForBeneficiary(verified, network)
  const trimmed = address.trim()
  return trimmed.startsWith(addressPrefixFor(network)) ? trimmed : undefined
}

export function beneficiaryLiveStatus(
  beneficiary: VerifiedBeneficiary,
  network: ArkadeNetworkName = ARKADE_NETWORK,
): 'verified' | 'awaiting-ark' {
  return pinnedArkForBeneficiary(beneficiary, network) ? 'verified' : 'awaiting-ark'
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

export function displayForfeitAddress(
  address: string,
  network: ArkadeNetworkName = ARKADE_NETWORK,
): string {
  const verified = findVerifiedBeneficiary(address, network)
  if (verified) return verified.lightningAddress
  return address.trim()
}

export function resolveListingForfeit(input: {
  sandbox: boolean
  chosen: string
  network?: ArkadeNetworkName
}): { forfeit: string; forfeitLabel: string; liveArk?: string } {
  const network = input.network ?? ARKADE_NETWORK
  const chosen = input.chosen.trim()
  const verified = findVerifiedBeneficiary(chosen, network)
  const label = forfeitLabelFor(chosen, verified?.label ?? '', network)
  if (input.sandbox) {
    return { forfeit: chosen, forfeitLabel: label }
  }
  const liveArk = liveForfeitArkFor(chosen, network)
  if (!liveArk) {
    throw new Error(
      verified
        ? `${verified.label} is awaiting a pinned ${addressPrefixFor(network)} forfeit address for Live mode.`
        : `Live listings need a valid ${addressPrefixFor(network)} forfeit address.`,
    )
  }
  return { forfeit: liveArk, forfeitLabel: label, liveArk }
}

export function looksLikeLightningForfeit(value: string): boolean {
  return isLightningAddress(normalizeLightningAddress(value))
}

export const UNVERIFIED_FORFEIT_WARNING =
  'Unverified forfeit address — if the seller controls this address, they have no penalty for burning escrow.'

export const AWAITING_ARK_FORFEIT_WARNING =
  'This verified beneficiary is awaiting a pinned Arkade forfeit address for Live mode.'

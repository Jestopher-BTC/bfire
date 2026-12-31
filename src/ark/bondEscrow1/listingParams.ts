import { OPERATOR_URL } from '@arkade-os/sdk'
import { closedSetError, isUint, type JsonObject } from '../../protocol/v03/canonical'
import { OPERATOR_PINS } from './pins'
import { DUST_SATS, type BondNetwork } from './terms'

/** Listing params from bond-escrow-arkade/1 section 2. The offer sets the final terms. */
export const BOND_LISTING_PARAM_FIELDS = [
  'network',
  'operator',
  'buyerDeposit',
  'sellerDeposit',
  'window',
  'fallback',
] as const

export interface BondListingParams {
  network: BondNetwork
  operator: string
  buyerDeposit: number
  sellerDeposit: number
  window: number
  fallback: string
}

const MAX_SATS = 21_000_000 * 100_000_000

function pinForNewListing(network: BondNetwork) {
  const pin = OPERATOR_PINS[network][0]
  if (!pin) throw new Error('This network has no pinned operator')
  if (pin.operator !== OPERATOR_URL[network]) {
    throw new Error('The pinned operator URL does not match the Arkade SDK')
  }
  return pin
}

/** Build the seller's requested listing params from integer deposits and the pinned operator. */
export function bondListingParams(input: {
  network: BondNetwork
  buyerDeposit: number
  sellerDeposit: number
  window: number
}): BondListingParams {
  const pin = pinForNewListing(input.network)
  const params: BondListingParams = {
    network: input.network,
    operator: pin.operator,
    buyerDeposit: input.buyerDeposit,
    sellerDeposit: input.sellerDeposit,
    window: input.window,
    fallback: pin.fallback,
  }
  const error = bondListingParamsError(params)
  if (error) throw new Error(error)
  return params
}

export function bondListingParamsError(value: unknown): string | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return 'The listing params are not an object'
  const shape = closedSetError(value as Record<string, unknown>, BOND_LISTING_PARAM_FIELDS)
  if (shape) return shape
  const params = value as BondListingParams
  if (params.network !== 'bitcoin' && params.network !== 'mutinynet') return 'The network is not valid'
  const pin = OPERATOR_PINS[params.network].find(
    (entry) => entry.operator === params.operator && entry.fallback === params.fallback,
  )
  if (!pin) return 'The operator or the fallback is not one that this contract accepts'
  if (pin.operator !== OPERATOR_URL[params.network]) return 'The operator URL is not the Arkade SDK operator'
  if (![params.buyerDeposit, params.sellerDeposit].every((sats) => isUint(sats) && sats <= MAX_SATS)) {
    return 'An amount is not valid'
  }
  if (params.buyerDeposit < DUST_SATS || params.sellerDeposit < DUST_SATS) {
    return `Each deposit must be at least ${DUST_SATS} sats`
  }
  if (!isUint(params.window) || params.window === 0) return 'The window is not valid'
  return null
}

export function bondListingParamsJson(params: BondListingParams): JsonObject {
  return {
    network: params.network,
    operator: params.operator,
    buyerDeposit: params.buyerDeposit,
    sellerDeposit: params.sellerDeposit,
    window: params.window,
    fallback: params.fallback,
  }
}

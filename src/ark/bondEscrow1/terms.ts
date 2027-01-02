import { ArkAddress, networks } from '@arkade-os/sdk'

import { schnorr } from '@noble/curves/secp256k1.js'
import { bytesToHex, hexToBytes } from '../../lib/bytes'
import { closedSetError, isHex32, isUint, type JsonObject } from '../../protocol/v03/canonical'
import type { ContractProfile, LiveLimits, Terms } from '../../protocol/v03/profile'
import type { Agreement, Allocation } from '../../protocol/v03/types'
import { expiryDeadlineMessage } from './deadlineCap'
import { OPERATOR_PINS } from './pins'

export const BOND_ESCROW_1 = 'bond-escrow-arkade/1'
export const DUST_SATS = 330
/** Shown when an amendment would change `price + buyerDeposit`. The rule is unchanged. */
export const AMEND_LOCKED_FUNDS =
  "The locked funds can't grow or shrink after the lock. To add shipping, raise the price and lower the buyer deposit by the same amount; to lower the price, raise the buyer deposit."
export const DAY_SEC = 24 * 60 * 60
export const EXPIRY_MARGIN_SEC = 2 * DAY_SEC
const MAX_SATS = 21_000_000 * 100_000_000

export type BondNetwork = 'bitcoin' | 'mutinynet'

export interface BondParams {
  network: BondNetwork
  operator: string
  operatorKey: string
  exitDelay: number
  buyerDeposit: number
  sellerDeposit: number
  deadline: number
  advance: number
  fallback: string
}

const PARAM_FIELDS = [
  'network', 'operator', 'operatorKey', 'exitDelay', 'buyerDeposit', 'sellerDeposit', 'deadline', 'advance', 'fallback',
] as const

export const bondParams = (terms: Pick<Terms, 'params'>): BondParams => terms.params as unknown as BondParams
export const partyData = (party: { contract: JsonObject }) => party.contract as unknown as { key: string; payout: string }

export function lockedTotal(terms: Pick<Terms, 'price' | 'params'>): number {
  const { buyerDeposit, sellerDeposit, advance } = bondParams(terms)
  return terms.price + buyerDeposit + sellerDeposit - advance
}

/** Sats that the buyer has in the contract: the price plus the buyer deposit. An early payout does not change this. */
export function buyerLocked(terms: Pick<Terms, 'price' | 'params'>): number {
  return terms.price + bondParams(terms).buyerDeposit
}

/** How many sats a top-up adds. Zero when the amendment moves funds that are already locked. */
export function topUpAmount(current: Pick<Terms, 'price' | 'params'>, next: Pick<Terms, 'price' | 'params'>): number {
  return buyerLocked(next) - buyerLocked(current)
}

function isCurveKey(value: unknown): value is string {
  if (!isHex32(value)) return false
  try {
    schnorr.utils.lift_x(BigInt(`0x${value}`))
    return true
  } catch {
    return false
  }
}

function decodeAddress(value: unknown, network: BondNetwork, operatorKey: string): string | null {
  if (typeof value !== 'string') return null
  try {
    const address = ArkAddress.decode(value)
    if (address.hrp !== networks[network].hrp || bytesToHex(address.serverPubKey) !== operatorKey) return null
    // One spelling only, so the agreement hash and the fallback check cannot be confused by case.
    return address.encode() === value ? bytesToHex(address.vtxoTaprootKey) : null
  } catch {
    return null
  }
}

const pinIndex = ({ network, operator, operatorKey, fallback }: BondParams): number =>
  OPERATOR_PINS[network].findIndex((pin) => pin.operator === operator && pin.operatorKey === operatorKey && pin.fallback === fallback)

function termsError(terms: Terms): string | null {
  const shape = closedSetError(terms.params, PARAM_FIELDS)
  if (shape) return shape
  const params = bondParams(terms)
  const { network, operatorKey, exitDelay, buyerDeposit, sellerDeposit, deadline, advance, fallback } = params
  if (network !== 'bitcoin' && network !== 'mutinynet') return 'The network is not valid'
  if (pinIndex(params) < 0) return 'The operator or the fallback is not one that this contract accepts'
  if (!isUint(exitDelay) || exitDelay === 0) return 'The exit delay is not valid'
  if (![terms.price, buyerDeposit, sellerDeposit, advance].every((sats) => isUint(sats) && sats <= MAX_SATS)) {
    return 'An amount is not valid'
  }
  if (buyerDeposit < DUST_SATS || sellerDeposit < DUST_SATS) return `Each deposit must be at least ${DUST_SATS} sats`
  if (advance > terms.price || advance >= sellerDeposit) return 'The early payout must be less than the seller deposit and at most the price'
  if (!isUint(deadline) || deadline === 0 || deadline > 0xffffffff) return 'The deadline is not valid'
  const fallbackKey = decodeAddress(fallback, network, operatorKey)
  if (!fallbackKey) return 'The fallback is not an Arkade address for this operator'

  const keys: string[] = []
  const payouts: string[] = []
  for (const [name, party] of [['buyer', terms.buyer], ['seller', terms.seller]] as const) {
    if (!party) continue
    const partyShape = closedSetError(party.contract, ['key', 'payout'])
    if (partyShape) return `${name}: ${partyShape}`
    const { key, payout } = partyData(party)
    if (!isCurveKey(key)) return `The ${name} contract key is not valid`
    const payoutKey = decodeAddress(payout, network, operatorKey)
    if (!payoutKey) return `The ${name} payout is not an Arkade address for this operator`
    if (payoutKey === fallbackKey) return `The fallback pays the ${name}. It must be neutral`
    keys.push(key)
    payouts.push(payoutKey)
  }
  if (keys.includes(operatorKey)) return 'A trader cannot use the operator key'
  if (new Set(keys).size !== keys.length) return 'The contract keys must differ'
  if (new Set(payouts).size !== payouts.length) return 'The payout addresses must differ'
  return null
}

const release = (agreement: Agreement): Allocation => {
  const { buyerDeposit, sellerDeposit, advance } = bondParams(agreement)
  return { buyer: buyerDeposit, seller: agreement.price - advance + sellerDeposit }
}

const refund = (agreement: Agreement): Allocation => {
  const { buyerDeposit, sellerDeposit, advance } = bondParams(agreement)
  return { buyer: agreement.price - advance + buyerDeposit, seller: sellerDeposit }
}

const payable = (sats: number) => sats === 0 || sats >= DUST_SATS

export const bondEscrow1: ContractProfile = {
  id: BOND_ESCROW_1,
  amendableParams: ['buyerDeposit', 'deadline', 'advance'],
  termsError,
  offerError(terms) {
    if (bondParams(terms).advance !== 0) return 'An offer cannot include an early payout'
    return pinIndex(bondParams(terms)) === 0 ? null : 'New trades must use the present operator'
  },
  amendError(current, next, topUp) {
    const before = bondParams(current)
    const after = bondParams(next)
    const added = topUpAmount(current, next)
    if (topUp === undefined) {
      if (added !== 0) return AMEND_LOCKED_FUNDS
    } else {
      if (!isUint(topUp) || topUp < DUST_SATS) return `A top-up must be at least ${DUST_SATS} sats`
      if (added !== topUp) return 'The top-up does not match the new terms'
    }
    if (after.deadline < before.deadline) return 'An amendment cannot move the deadline earlier'
    const paidNow = after.advance - before.advance
    return paidNow === 0 || paidNow >= DUST_SATS ? null : `An early payout must be at least ${DUST_SATS} sats`
  },
  liveAmendError(current, next, live) {
    if (live.now >= bondParams(current).deadline) return 'The deadline has passed'
    return expiryError(bondParams(next).deadline, live.fundsExpireAt)
  },
  allocationError(agreement, allocation) {
    if (!isUint(allocation.buyer) || !isUint(allocation.seller)) return 'The amounts are not valid'
    if (allocation.buyer + allocation.seller !== lockedTotal(agreement)) return 'The amounts must add up to the locked total'
    return payable(allocation.buyer) && payable(allocation.seller) ? null : `Each amount must be 0 or at least ${DUST_SATS} sats`
  },
  release,
  refund,
  deadline: (agreement) => bondParams(agreement).deadline,
  lastLockTime: (agreement) => bondParams(agreement).deadline - DAY_SEC,
}

export interface LiveOperator {
  signerPubkey: string
  unilateralExitDelay: bigint | number | string
  dust: bigint | number | string
  network: string
}

/** Facts that only the operator can confirm. The lock and amendment builders call this. */
export function liveOperatorError(agreement: Pick<Agreement, 'params'>, live: LiveOperator): string | null {
  const params = bondParams(agreement)
  if (live.network !== params.network) return 'The operator is on a different network'
  if (live.signerPubkey.slice(-64) !== params.operatorKey) return 'The operator changed its key'
  if (Number(live.unilateralExitDelay) !== params.exitDelay) return 'The operator changed its exit delay'
  return Number(live.dust) <= DUST_SATS ? null : 'The operator raised its minimum amount'
}

/** `expiry` is the earliest expiry of the coins or the contract output, in Unix seconds. */
export function expiryError(deadline: number, expiry: LiveLimits['fundsExpireAt'] | undefined): string | null {
  if (!isUint(expiry)) return 'The operator does not show when these coins expire'
  return expiry >= deadline + EXPIRY_MARGIN_SEC ? null : expiryDeadlineMessage(expiry)
}

export const addressScript = (address: string): Uint8Array => ArkAddress.decode(address).pkScript
export const keyBytes = (key: string): Uint8Array => hexToBytes(key)

/** The change of a top-up must be an Arkade address for this operator, and must not collide with a classified payout. */
export function topUpChangeError(
  change: string,
  current: { agreement: Pick<Agreement, 'params' | 'seller'>; pkScript: Uint8Array },
  next: { pkScript: Uint8Array },
): string | null {
  const params = bondParams(current.agreement)
  let script: Uint8Array
  try {
    const address = ArkAddress.decode(change)
    if (address.hrp !== networks[params.network].hrp || bytesToHex(address.serverPubKey) !== params.operatorKey) {
      return 'The change is not an Arkade address for this operator'
    }
    if (address.encode() !== change) return 'The change address is not valid'
    script = address.pkScript
  } catch {
    return 'The change address is not valid'
  }
  const hex = bytesToHex(script)
  if (hex === bytesToHex(addressScript(partyData(current.agreement.seller).payout))) {
    return 'The top-up change cannot pay the seller'
  }
  if (hex === bytesToHex(addressScript(params.fallback))) return 'The top-up change cannot pay the fallback'
  if (hex === bytesToHex(current.pkScript) || hex === bytesToHex(next.pkScript)) {
    return 'The top-up change cannot pay the contract'
  }
  return null
}

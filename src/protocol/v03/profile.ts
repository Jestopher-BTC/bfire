import type { Agreement, Allocation } from './types'

/** The terms that exist before the seller adds its data. */
export type Terms = Pick<Agreement, 'price' | 'params' | 'buyer'> & { seller?: Agreement['seller'] }

/** Facts from this device's clock and its own query to the contract service. Never from the other trader. */
export interface LiveLimits {
  now: number
  /** When the locked funds can be taken by the service. */
  fundsExpireAt: number
}

/** The core uses a contract only through this interface. Each function returns an error text or null. */
export interface ContractProfile {
  id: string
  amendableParams: readonly string[]
  termsError(terms: Terms): string | null
  /** Extra rules for a first offer, such as no early payout. */
  offerError(terms: Terms): string | null
  amendError(current: Agreement, next: Agreement, topUp?: number): string | null
  /** Rules that need live facts, such as the latest safe deadline. */
  liveAmendError(current: Agreement, next: Agreement, live: LiveLimits): string | null
  allocationError(agreement: Agreement, allocation: Allocation): string | null
  release(agreement: Agreement): Allocation
  refund(agreement: Agreement): Allocation
  deadline(agreement: Agreement): number
  lastLockTime(agreement: Agreement): number
}

export type ProfileRegistry = ReadonlyMap<string, ContractProfile>

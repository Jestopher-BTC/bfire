import type { JsonObject } from './canonical'

export const BF_VERSION = '0.3'
export const TRADE_MESSAGE_KIND = 3402
export const MAX_RUMOR_BYTES = 40_960

export type Role = 'buyer' | 'seller'
export const CORE_TYPES = ['offer', 'accept', 'lock', 'propose', 'approve', 'reject'] as const
export type CoreType = (typeof CORE_TYPES)[number]

export interface Party {
  key: string
  contract: JsonObject
}

export interface OfferBody {
  listing: { id: string; address: string }
  price: number
  contract: string
  params: JsonObject
  buyer: Party
  ext: JsonObject
  expires: number
  relays: string[]
}

export interface Agreement {
  bf: typeof BF_VERSION
  offer: string
  listing: { id: string; address: string }
  price: number
  contract: string
  params: JsonObject
  buyer: Party
  seller: Party
  ext: JsonObject
  /** Hash of the agreement that an amendment replaced. The first agreement omits it. */
  prior?: string
}

export interface Allocation {
  buyer: number
  seller: number
}

export interface Amend {
  price?: number
  params?: JsonObject
  /** Sats that the buyer adds. Allowed only when this amendment raises `price + buyerDeposit` by that amount. */
  topUp?: number
}

/** A decrypted message whose seal, author and id were already checked by the transport. */
export interface TradeMessage {
  id: string
  author: string
  recipient: string
  createdAt: number
  type: string
  trade: string
  re: string | null
  body: Record<string, unknown>
}

/** What the contract itself shows. Messages never set this. */
export type ContractView =
  | { kind: 'none' }
  | { kind: 'locked'; agreementHash: string }
  | { kind: 'settled'; agreementHash: string; allocation: Allocation }
  | { kind: 'expired'; agreementHash: string }

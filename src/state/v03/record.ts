import type { SerializedFundingCoin } from '../../ark/liveEscrow'
import type { ExitCopy } from '../../ark/bondEscrow1/exit'
import type { SignatureData } from '../../ark/bondEscrow1/transactions'
import type { Rumor } from '../../protocol/v03/transport'
import type { Agreement, Allocation, Role, TradeMessage } from '../../protocol/v03/types'

/** A message of this device. The same rumor goes out again until the other person answers. */
export interface Sent {
  rumor: Rumor
  tries: number
  /** Unix seconds. */
  sentAt: number
  nextAt: number
}

/** One try to lock the funds. The two message ids are fixed at first use, so a later message cannot change what this device signed. */
export interface Attempt {
  n: number
  coins: SerializedFundingCoin[]
  theirs?: string
  /** The lock transaction. Known when both coin lists are there. */
  txid?: string
  /** When this device, the buyer, first saw the seller's signature. The time in the message is only a claim. */
  signSeenAt?: number
  /** When this device signed. From then on, the lock is possible until a coin is spent in a different way. */
  signedAt?: number
  /** A coin was spent in a different way, so this lock can never complete. */
  dead?: boolean
}

/** Both signatures for both ways to pay the fallback, for one contract output. One device can use it alone. */
export interface SavedFallback {
  offchain: SignatureData
  onchain: string
  deadline: number
  exitDelay: number
}

export type Place =
  | { kind: 'none' }
  /** `published`: the output is on Bitcoin. `swept`: the operator took it after its expiry. */
  | { kind: 'locked' | 'published' | 'swept'; agreementHash: string; txid: string }
  | { kind: 'settled'; agreementHash: string; txid: string; allocation: Allocation }
  | { kind: 'expired'; agreementHash: string; txid: string }
  /** The funds moved in a way that this device cannot explain. It does not sign. */
  | { kind: 'unknown'; agreementHash: string; txid: string }

/** Everything that this device keeps for one trade. It is plain JSON and holds no secret key. */
export interface TradeRecord {
  v: 1
  id: string
  role: Role
  /** The trade key of the other person, and the relays where that person reads. */
  peer: string
  relays: string[]
  /** The names of this device's keys. The keys come from the wallet seed (see keys.ts). */
  tradeKeyName: string
  contractKeyName: string
  /** The listing event as this device saw it. */
  listing: unknown
  sent: Sent[]
  received: TradeMessage[]
  /** The offer rumor. The seller keeps it so a state copy can restore the offer if the peer message is gone. */
  offerRumor?: Rumor
  /** The user saw the terms and agreed to lock. */
  lockApproved: boolean
  /** The first agreement, fixed at the first lock step. */
  terms?: Agreement
  attempts: Attempt[]
  /** By the id of the transaction that makes the contract output. */
  fallbacks: Record<string, SavedFallback>
  place: Place
  /** The newest exit copy, and the output that the watcher knows. */
  exit?: ExitCopy
  watched?: string
  /** Miner fees that this device paid to defend the trade, by transaction id. */
  fees: Record<string, number>
  /** The one allocation that this device signed for a contract output on Bitcoin. */
  signedPayout?: { output: string; buyer: number; seller: number }
  /** The step that waits for a block, and the fee rate that this device gave it. */
  waiting?: { txid: string; since: number; rate: number }
  /** Bitcoin refused a fee for this transaction, so its next one pays at least `rate`. */
  floor?: { txid: string; rate: number; since: number }
  /** The user asked to publish on Bitcoin. Each step sends the next transaction until the output is confirmed. */
  leaving?: { operatorGone: boolean }
  /** When the operator first failed to answer. A short fault must not publish on Bitcoin. */
  operatorAway?: number
  /** The latest deadline that the user approved in advance. */
  deadlineLimit?: number
  /** The miner-fee cap that the user raised for this trade, in sats. Optional: old records have none. */
  feeCap?: number
  /** The step that stopped because the fee is above the limit, and the sats that step needs. */
  feeAsk?: { step: 'fallback' | 'payout' | 'defense' | 'publish'; sats: number }
  /** From a backup that can be older than the last signature. It never starts a lock. */
  restored?: boolean
  /** The newest state copy that this device wrote or restored. */
  copySeq?: number
  /** For the seller: when the offer arrived, by the clock of this device. */
  offeredAt?: number
  /** The seller opened this offer. A full list does not remove it. */
  opened?: boolean
  /** Relays that already have a copy of this trade. A later change of relays still reads them. */
  copyRelays?: string[]
  /** rumor ids whose copy a relay took. */
  copied?: string[]
  /** Hash of the last state copy that a relay took. */
  copiedState?: string
  /** A copy still has to go out. */
  copyDirty?: boolean
  /** Do not try the copy again before this time. */
  copyAt?: number
  /** Nothing remains to do. */
  closed?: boolean
  /** When the automatic part looks at this trade again, and when it repeats slow work that failed. */
  lookAt: number
  slowAt: number
  /** The output that `slowAt` belongs to. A new output does not wait. */
  slowFor?: string
  /** For the user and for support. The last fault of the automatic part. */
  fault?: string
}

/** A listing of this device's user that can get v0.3 offers. */
export interface ListingRecord {
  /** The `d` tag. */
  d: string
  address: string
  tradeKeyName: string
  tradeKey: string
  event: unknown
}

export const MAX_ATTEMPTS = 10
/** Limits for one trade, so that the other person cannot fill the storage or slow the app. An honest trade needs far less. */
export const MAX_CORE_MESSAGES = 200
export const MAX_EXTENSION_MESSAGES = 1_000
export const MAX_COINS = 30
/** Offers that the seller did not answer, for all listings together. Anyone can send an offer, so a new one replaces the oldest. */
export const MAX_OPEN_OFFERS = 100
/** The same, for one listing, so that a flood on one listing does not empty the others. */
export const MAX_OPEN_OFFERS_PER_LISTING = 20
/** Offers that the seller opened. They stay when the list is full, up to this limit. */
export const MAX_HELD_OFFERS = 20

export const coinKey = ({ txid, vout }: { txid: string; vout: number }) => `${txid}:${vout}`

/** The wallet must not spend these coins. A lock that this device takes part in still needs them. */
export function reservedCoins(records: Iterable<TradeRecord>): Set<string> {
  const keys = new Set<string>()
  for (const { attempts, closed } of records) {
    if (!closed) for (const { dead, coins } of attempts) if (!dead) coins.forEach((coin) => keys.add(coinKey(coin)))
  }
  return keys
}

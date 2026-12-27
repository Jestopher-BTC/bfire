import { ArkAddress } from '@arkade-os/sdk'
import { bytesToHex, hexToBytes } from '../lib/bytes'
import {
  ARKADE_NETWORK,
  addressPrefixFor,
  type ArkadeNetworkName,
} from '../protocol/constants'
import type { Listing, Role, StoredTrade } from '../types'
import { decodeArkPayout, resolveForfeitArkAddress } from './madEscrow'
import { findVerifiedBeneficiary, liveForfeitArkFor } from '../lib/forfeitRegistry'
import type { FundingCoin } from './funding'
import type { SignedOffchainTx } from './offchain'

export const ONE_SIDED_ESCROW_REFUSED =
  'One-sided escrow sends are refused. Both buyer and seller must sign the atomic 2-of-2 funding transaction before any sats lock.'

export interface SerializedFundingCoin {
  txid: string
  vout: number
  value: number
  tapLeafScript: unknown
  tapTreeHex: string
}

export interface LiveFundingShare {
  role: Role
  pubkey: string
  address: string
  amountSats: number
  coins: SerializedFundingCoin[]
  signedArkTxPsbt?: string
  signedCheckpointPsbts?: string[]
  fundingAttemptId?: number
}

function encodeJsonSafe(value: unknown): unknown {
  if (value instanceof Uint8Array) return { __u8: bytesToHex(value) }
  if (Array.isArray(value)) return value.map(encodeJsonSafe)
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value as Record<string, unknown>).map(([key, item]) => [key, encodeJsonSafe(item)]))
  }
  return value
}

function decodeJsonSafe(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(decodeJsonSafe)
  if (value && typeof value === 'object') {
    const record = value as Record<string, unknown>
    if (typeof record.__u8 === 'string' && Object.keys(record).length === 1) {
      return hexToBytes(record.__u8)
    }
    return Object.fromEntries(Object.entries(record).map(([key, item]) => [key, decodeJsonSafe(item)]))
  }
  return value
}

export function listingForfeitCandidate(listing: Pick<Listing, 'forfeit' | 'forfeitAddress'>): string {
  return (listing.forfeitAddress || listing.forfeit || '').trim()
}

export function isArkadeAddressForNetwork(address: string, network: ArkadeNetworkName = ARKADE_NETWORK): boolean {
  const trimmed = address.trim()
  if (!trimmed.startsWith(addressPrefixFor(network))) return false
  try {
    ArkAddress.decode(trimmed)
    return true
  } catch {
    return false
  }
}

function readViteForfeit(): string | undefined {
  try {
    const value = typeof import.meta !== 'undefined' ? import.meta.env?.VITE_BFIRE_MUTINYNET_FORFEIT_ARK_ADDRESS : undefined
    return typeof value === 'string' ? value : undefined
  } catch {
    return undefined
  }
}

/**
 * Live funded escrow requires a valid Arkade forfeit destination for the active network.
 * Lightning addresses cannot be pinned as the covenant forfeit ScriptPubKey.
 */
export function assertLiveForfeitDestination(
  listing: Pick<Listing, 'forfeit' | 'forfeitAddress'>,
  network: ArkadeNetworkName = ARKADE_NETWORK,
): string {
  const candidate = listingForfeitCandidate(listing)
  if (isArkadeAddressForNetwork(candidate, network)) {
    decodeArkPayout(candidate, network, 'forfeitAddress')
    return candidate
  }
  const verifiedArk = liveForfeitArkFor(candidate, network)
  if (verifiedArk && isArkadeAddressForNetwork(verifiedArk, network)) {
    decodeArkPayout(verifiedArk, network, 'forfeitAddress')
    return verifiedArk
  }
  const verified = findVerifiedBeneficiary(candidate, network)
  if (verified) {
    throw new Error(
      `${verified.label} is awaiting a pinned ${addressPrefixFor(network)} forfeit address. Set the matching VITE forfeit Arkade override before locking Live escrow.`,
    )
  }
  if (network === 'mutinynet') {
    try {
      return resolveForfeitArkAddress({
        network,
        forfeitAddress: isArkadeAddressForNetwork(candidate, network) ? candidate : undefined,
        env: { BFIRE_MUTINYNET_FORFEIT_ARK_ADDRESS: readViteForfeit() },
      })
    } catch (error) {
      throw new Error(
        `Live Mutinynet escrow needs a tark1 forfeit address on the listing or VITE_BFIRE_MUTINYNET_FORFEIT_ARK_ADDRESS. ${
          error instanceof Error ? error.message : ''
        }`.trim(),
      )
    }
  }
  throw new Error(
    'Live mainnet escrow needs a valid ark1 forfeit destination. A Lightning Address cannot receive the timeout forfeit output.',
  )
}

export function serializeFundingCoin(coin: FundingCoin): SerializedFundingCoin {
  return {
    txid: coin.txid,
    vout: coin.vout,
    value: coin.value,
    tapLeafScript: encodeJsonSafe(coin.tapLeafScript),
    tapTreeHex: bytesToHex(coin.tapTree),
  }
}

export function deserializeFundingCoin(coin: SerializedFundingCoin): FundingCoin {
  return {
    txid: coin.txid,
    vout: coin.vout,
    value: coin.value,
    tapLeafScript: decodeJsonSafe(coin.tapLeafScript) as FundingCoin['tapLeafScript'],
    tapTree: hexToBytes(coin.tapTreeHex),
  }
}

export function fundingShareFromBody(body: Record<string, unknown>, role: Role): LiveFundingShare | null {
  const coins = Array.isArray(body.coins) ? (body.coins as SerializedFundingCoin[]) : []
  const pubkey = typeof body.pubkey === 'string' ? body.pubkey : ''
  const address = typeof body.address === 'string' ? body.address : ''
  const amountSats = typeof body.sats === 'number' ? body.sats : Number(body.amountSats)
  if (!pubkey || !address || !Number.isInteger(amountSats) || amountSats <= 0) return null
  return {
    role,
    pubkey,
    address,
    amountSats,
    coins,
    signedArkTxPsbt: typeof body.signedArkTxPsbt === 'string' ? body.signedArkTxPsbt : undefined,
    signedCheckpointPsbts: Array.isArray(body.signedCheckpointPsbts)
      ? body.signedCheckpointPsbts.filter((item): item is string => typeof item === 'string')
      : undefined,
    fundingAttemptId:
      typeof body.fundingAttemptId === 'number' && Number.isInteger(body.fundingAttemptId) && body.fundingAttemptId >= 0
        ? body.fundingAttemptId
        : 0,
  }
}

export function fundingAttemptIdOf(share: LiveFundingShare | null | undefined): number {
  return share?.fundingAttemptId ?? 0
}

export function currentFundingAttemptId(stored: StoredTrade): number {
  return Math.max(fundingAttemptIdOf(latestFundingShare(stored, 'buyer')), fundingAttemptIdOf(latestFundingShare(stored, 'seller')))
}

export function nextFundingAttemptId(stored: StoredTrade): number {
  return currentFundingAttemptId(stored) + 1
}

export function latestFundingShare(stored: StoredTrade, role: Role): LiveFundingShare | null {
  const events = stored.events ?? []
  let best: LiveFundingShare | null = null
  for (const event of events) {
    if (event.envelope.type !== 'trade.fund_psbt') continue
    const eventRole = event.envelope.body.role === 'seller' ? 'seller' : event.envelope.body.role === 'buyer' ? 'buyer' : null
    if (eventRole !== role) continue
    const share = fundingShareFromBody(event.envelope.body, role)
    if (!share) continue
    if (!best || fundingAttemptIdOf(share) >= fundingAttemptIdOf(best)) best = share
  }
  return best
}

function fundingSharesBeforeFinalize(stored: StoredTrade, role: Role): LiveFundingShare[] {
  const events = stored.events ?? []
  const finalizeAt = events.findIndex(
    (event) => event.envelope.type === 'trade.fund_finalize' && typeof event.envelope.body.fundingTxid === 'string',
  )
  const slice = finalizeAt >= 0 ? events.slice(0, finalizeAt) : events
  const shares: LiveFundingShare[] = []
  for (const event of slice) {
    if (event.envelope.type !== 'trade.fund_psbt') continue
    const eventRole = event.envelope.body.role === 'seller' ? 'seller' : event.envelope.body.role === 'buyer' ? 'buyer' : null
    if (eventRole !== role) continue
    const share = fundingShareFromBody(event.envelope.body, role)
    if (share) shares.push(share)
  }
  return shares
}

/** After escrow is committed, Release spends the shares that produced `fund_finalize`, not a later forked retry. */
export function committedFundingShare(stored: StoredTrade, role: Role): LiveFundingShare | null {
  if (!liveFundingCommitted(stored)) return latestFundingShare(stored, role)
  const buyerShares = fundingSharesBeforeFinalize(stored, 'buyer')
  const sellerShares = fundingSharesBeforeFinalize(stored, 'seller')
  const roleShares = role === 'buyer' ? buyerShares : sellerShares
  const peerShares = role === 'buyer' ? sellerShares : buyerShares
  for (let index = roleShares.length - 1; index >= 0; index -= 1) {
    const share = roleShares[index]!
    if (!share.coins.length) continue
    if (peerShares.some((peer) => peer.coins.length && fundingAttemptIdOf(peer) === fundingAttemptIdOf(share))) {
      return share
    }
  }
  return roleShares.filter((share) => share.coins.length).at(-1) ?? latestFundingShare(stored, role)
}

export function liveTradeUsesRealEscrow(stored: StoredTrade): boolean {
  if (stored.demo || stored.trade.sandbox) return false
  return Boolean(latestFundingShare(stored, 'buyer')?.coins.length || latestFundingShare(stored, 'seller')?.coins.length)
}

export function liveFundingCommitted(stored: StoredTrade): boolean {
  return (stored.events ?? []).some(
    (event) =>
      event.envelope.type === 'trade.fund_finalize' && typeof event.envelope.body.fundingTxid === 'string',
  )
}

export function canAbortLiveFunding(stored: StoredTrade): boolean {
  if (stored.demo || stored.trade.sandbox) return true
  return !liveFundingCommitted(stored)
}

export function assertAtomicFundingReady(buyer: LiveFundingShare | null, seller: LiveFundingShare | null): void {
  if (!buyer?.coins.length || !seller?.coins.length) {
    throw new Error('Atomic escrow funding needs virtual outputs from both buyer and seller.')
  }
}

export function signedTxFromShare(share: LiveFundingShare): Pick<SignedOffchainTx, 'arkTxPsbt' | 'checkpointPsbts'> | null {
  if (!share.signedArkTxPsbt) return null
  return {
    arkTxPsbt: share.signedArkTxPsbt,
    checkpointPsbts: share.signedCheckpointPsbts ?? [],
  }
}

export function refuseOneSidedEscrowFund(): never {
  throw new Error(ONE_SIDED_ESCROW_REFUSED)
}

export function fundingShareBody(share: LiveFundingShare): Record<string, unknown> {
  return {
    role: share.role,
    sats: share.amountSats,
    pubkey: share.pubkey,
    address: share.address,
    coins: share.coins,
    ...(share.signedArkTxPsbt ? { signedArkTxPsbt: share.signedArkTxPsbt } : {}),
    ...(share.signedCheckpointPsbts ? { signedCheckpointPsbts: share.signedCheckpointPsbts } : {}),
    fundingAttemptId: fundingAttemptIdOf(share),
  }
}

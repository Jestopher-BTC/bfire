import { currentUserStep, isTradeFinished } from './tradeGuide'
import { myLockAmount } from './tradeLedger'
import { boardingExpired, offerExpired } from './timers'
import { roleForStoredTrade } from '../protocol/tradeSync'
import type { Role, StoredTrade, TradeStage } from '../types'

/** Stages after the joint escrow funding transaction is finalized: the sats have left the wallet. */
const ESCROW_LOCKED_STAGES = new Set<TradeStage>(['locked', 'handoff', 'rolled'])

export interface WalletTradeEntry {
  item: StoredTrade
  role: Role
  /** This user's deposit for the trade (buyer lock or seller bond). */
  sats: number
}

export interface WalletBalanceSummary {
  walletSats: number
  /** Pre-lock trades whose deposit is still sitting in the wallet, waiting for escrow to lock. */
  reservedTrades: WalletTradeEntry[]
  reservedSats: number
  /** Trades whose escrow is finalized on Arkade; those sats are no longer in the wallet. */
  lockedTrades: WalletTradeEntry[]
  lockedSats: number
  /** Wallet sats that are free to withdraw: walletSats minus reservedSats, never below 0. */
  readyToWithdrawSats: number
}

type Identity = { pubkey?: string | null; tradePubkey?: string | null } | string | null | undefined

function isLiveTrade(stored: StoredTrade): boolean {
  return !stored.demo && !stored.trade.sandbox
}

function tradeExpired(stored: StoredTrade, now?: number): boolean {
  if ((stored.trade.stage as string) === 'expired') return true
  return offerExpired(stored.trade, now) || boardingExpired(stored.trade, now)
}

/**
 * A live trade is waiting for its escrow to lock while it sits in a pre-lock step
 * (accepted, boarding, boarded, proposed, fund_init). Publishing `trade.fund_psbt`
 * sets buyerBoarded/sellerBoarded, but that only announces a signed share: the
 * funding coin stays spendable in the wallet until `trade.fund_finalize` moves
 * the trade to `locked`.
 */
export function tradeAwaitingEscrowLock(stored: StoredTrade, now?: number): boolean {
  if (!isLiveTrade(stored)) return false
  if (isTradeFinished(stored.trade) || tradeExpired(stored, now)) return false
  if (ESCROW_LOCKED_STAGES.has(stored.trade.stage)) return false
  return currentUserStep(stored.trade) === 2
}

/** A live trade whose escrow is finalized and still holds sats (locked, handoff, rolled). */
export function tradeEscrowLocked(stored: StoredTrade): boolean {
  if (!isLiveTrade(stored)) return false
  if (isTradeFinished(stored.trade)) return false
  return ESCROW_LOCKED_STAGES.has(stored.trade.stage)
}

/**
 * One accounting of the wallet balance shared by the Wallet page, the global
 * settled-balance banner, the Wallet tab badge, and the Lightning withdraw panel,
 * so the same sats are never shown as both "Ready to withdraw" and committed to a trade.
 */
export function summarizeWalletBalances(
  walletSats: number | null | undefined,
  trades: StoredTrade[] | null | undefined,
  session?: Identity,
  now?: number,
): WalletBalanceSummary {
  const wallet = typeof walletSats === 'number' && Number.isFinite(walletSats) ? Math.max(0, walletSats) : 0
  const reservedTrades: WalletTradeEntry[] = []
  const lockedTrades: WalletTradeEntry[] = []
  for (const item of trades ?? []) {
    const role = roleForStoredTrade(item, session ?? null)
    const entry = { item, role, sats: Math.max(0, myLockAmount(item.trade, role)) }
    if (tradeEscrowLocked(item)) lockedTrades.push(entry)
    else if (tradeAwaitingEscrowLock(item, now)) reservedTrades.push(entry)
  }
  const reservedSats = reservedTrades.reduce((sum, entry) => sum + entry.sats, 0)
  const lockedSats = lockedTrades.reduce((sum, entry) => sum + entry.sats, 0)
  return {
    walletSats: wallet,
    reservedTrades,
    reservedSats,
    lockedTrades,
    lockedSats,
    readyToWithdrawSats: Math.max(0, wallet - reservedSats),
  }
}

export function reservedForTradesNote(reservedSats: number, tradeCount: number): string {
  const sats = `${Math.round(reservedSats).toLocaleString('en-US')} sats`
  return tradeCount === 1
    ? `${sats} reserved for an active trade — waiting for escrow to lock.`
    : `${sats} reserved for ${tradeCount} active trades — waiting for escrow to lock.`
}

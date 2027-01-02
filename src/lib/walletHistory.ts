import { agreementHash } from '../protocol/v03/agreement'
import { bondParams, buyerLocked } from '../ark/bondEscrow1/terms'
import { lockAmounts } from '../ark/bondEscrow1/transactions'
import { loadJson, saveJson } from './storage'
import { isPendingSwapOpen, loadPendingSwaps, type PendingSwapRecord } from '../ark/recoveryStore'
import type { ArkadeNetworkName } from '../protocol/constants'
import type { TradeRecord } from '../state/v03/record'
import type { Agreement, Allocation, Role } from '../protocol/v03/types'
import type { StoredTrade } from '../types'
import { myLockAmount } from './tradeLedger'
import { roleForStoredTrade } from '../protocol/tradeSync'
import { tradeEscrowLocked } from './walletBalance'

/** One row from `@arkade-os/sdk` `Wallet.getTransactionHistory()`. Amounts are unsigned sats. */
export interface WalletHistoryTx {
  key: { boardingTxid: string; commitmentTxid: string; arkTxid: string }
  type: 'SENT' | 'RECEIVED'
  amount: number
  settled: boolean
  createdAt: number
  tag?: string
}

export type HistoryStatus = 'Pending' | 'Confirmed' | 'In escrow'

export type HistoryKind =
  | 'receive'
  | 'send'
  | 'withdraw'
  | 'lock'
  | 'payout'
  | 'refund'
  | 'early'
  | 'topup'
  | 'split'
  | 'refresh'
  | 'fee'
  | 'other'

export interface HistorySplit {
  price: number
  deposit: number
}

export interface HistoryRow {
  id: string
  at: number
  kind: HistoryKind
  label: string
  signedSats: number
  status: HistoryStatus
  tradeId?: string
  tradePath?: string
  txid?: string
  outpoint?: string
  explorerUrl?: string
  split?: HistorySplit
  feeSats?: number
  refresh?: boolean
  icon: string
}

export interface HistoryDay {
  day: string
  label: string
  rows: HistoryRow[]
}

export type TradeCardStatus = 'Open' | 'Settled' | 'Refunded' | 'Split'

export interface TradeHistoryCard {
  tradeId: string
  title: string
  roleLabel: 'Bought' | 'Sold' | ''
  status: TradeCardStatus
  at: number
  netSats: number
  path: string
  open: boolean
  rows: HistoryRow[]
}

export interface GroupedHistory {
  trades: TradeHistoryCard[]
  other: HistoryRow[]
}

export interface EscrowShare {
  tradeId: string
  title: string
  role: Role | string
  sats: number
  path: string
}

const CACHE_PREFIX = 'walletHistory:'
const VIEW_KEY = 'walletHistoryView'

export type HistoryView = 'trade' | 'chrono'

export function loadHistoryView(): HistoryView {
  return loadJson<unknown>(VIEW_KEY, 'trade') === 'chrono' ? 'chrono' : 'trade'
}

export function saveHistoryView(view: HistoryView): void {
  saveJson(VIEW_KEY, view === 'chrono' ? 'chrono' : 'trade')
}

function listingTitle(event: unknown): string {
  const tags = (event as { tags?: unknown } | undefined)?.tags
  if (!Array.isArray(tags)) return 'Trade'
  const title = tags.find((tag) => Array.isArray(tag) && tag[0] === 'title')
  return (Array.isArray(title) && typeof title[1] === 'string' && title[1]) || 'Trade'
}

export function walletHistoryCacheKey(user: string): string {
  return `${CACHE_PREFIX}${user || 'anon'}`
}

export function loadCachedWalletHistory(user: string): WalletHistoryTx[] {
  const stored = loadJson<unknown>(walletHistoryCacheKey(user), [])
  return Array.isArray(stored) ? stored.filter(isWalletHistoryTx) : []
}

export function saveCachedWalletHistory(user: string, txs: WalletHistoryTx[]): void {
  saveJson(walletHistoryCacheKey(user), txs)
}

function isWalletHistoryTx(value: unknown): value is WalletHistoryTx {
  if (!value || typeof value !== 'object') return false
  const tx = value as WalletHistoryTx
  return Boolean(tx.key && typeof tx.amount === 'number' && (tx.type === 'SENT' || tx.type === 'RECEIVED') && typeof tx.createdAt === 'number')
}

export function txidsOf(tx: WalletHistoryTx): string[] {
  return [tx.key.arkTxid, tx.key.commitmentTxid, tx.key.boardingTxid].filter((id) => /^[0-9a-f]{64}$/i.test(id))
}

export function primaryTxid(tx: WalletHistoryTx): string | undefined {
  return txidsOf(tx)[0]
}

export function explorerUrlFor(txid: string | undefined, network: ArkadeNetworkName): string | undefined {
  if (!txid || !/^[0-9a-f]{64}$/i.test(txid)) return undefined
  return network === 'mutinynet'
    ? `https://mempool.mutinynet.arkade.sh/tx/${txid}`
    : `https://mempool.space/tx/${txid}`
}

function signedOf(tx: WalletHistoryTx): number {
  const magnitude = Math.abs(tx.amount)
  return tx.type === 'SENT' ? -magnitude : magnitude
}

function asAgreement(value: unknown): Agreement | null {
  if (!value || typeof value !== 'object') return null
  const item = value as Agreement
  return typeof item.price === 'number' && item.params ? item : null
}

/** Current terms of a stored record: the first agreement, or a later amend named by `place.agreementHash`. */
export function currentAgreementOf(record: TradeRecord): Agreement | null {
  const found: Agreement[] = []
  if (record.terms) found.push(record.terms)
  const take = (body: unknown) => {
    if (!body || typeof body !== 'object') return
    const next = asAgreement((body as { agreement?: unknown }).agreement) ?? asAgreement((body as { next?: unknown }).next)
    if (next) found.push(next)
    const action = (body as { action?: { next?: unknown } }).action
    const amend = asAgreement(action?.next)
    if (amend) found.push(amend)
  }
  for (const message of record.received) take(message.body)
  for (const { rumor } of record.sent) {
    try {
      take((JSON.parse(rumor.content) as { body?: unknown }).body)
    } catch {
      // A broken rumor cannot name later terms.
    }
  }
  const hash = record.place.kind === 'none' ? undefined : record.place.agreementHash
  if (hash) {
    const match = [...found].reverse().find((item) => {
      try {
        return agreementHash(item) === hash
      } catch {
        return false
      }
    })
    if (match) return match
  }
  return found.at(-1) ?? record.terms ?? null
}

export function contributionOf(record: TradeRecord): number {
  const terms = currentAgreementOf(record)
  if (!terms) return 0
  try {
    return Math.max(0, lockAmounts(terms)[record.role])
  } catch {
    return 0
  }
}

export function splitOf(record: TradeRecord): HistorySplit | undefined {
  const terms = currentAgreementOf(record)
  if (!terms) return undefined
  try {
    const params = bondParams(terms)
    if (record.role === 'buyer') return { price: terms.price, deposit: params.buyerDeposit }
    return { price: 0, deposit: params.sellerDeposit }
  } catch {
    return undefined
  }
}

function tradeTxids(record: TradeRecord): Set<string> {
  const ids = new Set<string>()
  for (const attempt of record.attempts) {
    if (attempt.txid) ids.add(attempt.txid)
    for (const coin of attempt.coins) ids.add(coin.txid)
  }
  if (record.place.kind !== 'none') ids.add(record.place.txid)
  if (record.signedPayout?.output) ids.add(record.signedPayout.output)
  if (record.exit?.tip.txid) ids.add(record.exit.tip.txid)
  for (const txid of Object.keys(record.fees ?? {})) ids.add(txid)
  return ids
}

function tradeOutpoints(record: TradeRecord): Set<string> {
  const keys = new Set<string>()
  for (const attempt of record.attempts) {
    for (const coin of attempt.coins) keys.add(`${coin.txid}:${coin.vout}`)
  }
  if (record.place.kind !== 'none') keys.add(`${record.place.txid}:0`)
  return keys
}

function matchRecord(tx: WalletHistoryTx, records: TradeRecord[]): TradeRecord | undefined {
  const ids = txidsOf(tx)
  if (ids.length === 0) return undefined
  return records.find((record) => {
    const known = tradeTxids(record)
    if (ids.some((id) => known.has(id))) return true
    const outs = tradeOutpoints(record)
    return ids.some((id) => outs.has(`${id}:0`))
  })
}

function classifySettle(record: TradeRecord, allocation: Allocation): HistoryKind {
  const terms = currentAgreementOf(record)
  if (!terms) return allocation.buyer > 0 && allocation.seller > 0 ? 'split' : allocation.seller === 0 ? 'refund' : 'payout'
  try {
    const params = bondParams(terms)
    const happyBuyer = params.buyerDeposit
    const happySeller = terms.price + params.sellerDeposit - params.advance
    if (allocation.buyer === happyBuyer && allocation.seller === happySeller) return params.advance > 0 ? 'early' : 'payout'
    if (allocation.seller === 0 && allocation.buyer > 0) return 'refund'
    if (allocation.buyer > 0 && allocation.seller > 0) return 'split'
    return 'payout'
  } catch {
    return 'other'
  }
}

function settleLabel(kind: HistoryKind, role: Role, title: string): string {
  if (kind === 'refund') return 'Refund'
  if (kind === 'split') return `Split settlement: ${title}`
  if (kind === 'early') return role === 'seller' ? 'Early payout' : `Early payout: ${title}`
  if (role === 'seller') return 'Paid by buyer'
  return `Paid the seller: ${title}`
}

function iconFor(kind: HistoryKind): string {
  if (kind === 'lock') return '🔒'
  if (kind === 'refund') return '↩'
  if (kind === 'payout' || kind === 'early') return '↙'
  if (kind === 'split') return '⇄'
  if (kind === 'topup') return '＋'
  if (kind === 'withdraw' || kind === 'send') return '↗'
  if (kind === 'fee') return '·'
  if (kind === 'refresh') return '↻'
  if (kind === 'receive') return '↙'
  return '•'
}

function genericLabel(tx: WalletHistoryTx): { kind: HistoryKind; label: string } {
  if (tx.tag === 'boarding') return { kind: 'receive', label: tx.type === 'RECEIVED' ? 'Received onchain' : 'Sent onchain' }
  if (tx.tag === 'batch' && tx.type === 'RECEIVED') return { kind: 'receive', label: 'Received' }
  if (tx.tag === 'exit') return { kind: 'send', label: 'Collaborative exit' }
  if (tx.tag === 'gated' && tx.type === 'SENT') return { kind: 'lock', label: 'Sent to escrow' }
  if (tx.tag === 'gated' && tx.type === 'RECEIVED') return { kind: 'payout', label: 'Received from escrow' }
  if (tx.type === 'RECEIVED') return { kind: 'receive', label: 'Received' }
  return { kind: 'send', label: 'Sent' }
}

function isRefreshCandidate(tx: WalletHistoryTx): boolean {
  return tx.tag === 'batch' || tx.tag === 'exit'
}

function pairRefreshes(txs: WalletHistoryTx[]): { refreshIds: Set<string>; leftover: WalletHistoryTx[] } {
  const refreshIds = new Set<string>()
  const used = new Set<number>()
  const sorted = txs.map((tx, index) => ({ tx, index })).sort((a, b) => a.tx.createdAt - b.tx.createdAt)
  for (let i = 0; i < sorted.length; i++) {
    if (used.has(sorted[i]!.index)) continue
    const left = sorted[i]!
    if (!isRefreshCandidate(left.tx) && left.tx.tag !== 'offchain') continue
    for (let j = i + 1; j < sorted.length; j++) {
      if (used.has(sorted[j]!.index)) continue
      const right = sorted[j]!
      if (right.tx.createdAt - left.tx.createdAt > 10 * 60_000) break
      if (left.tx.type === right.tx.type) continue
      const sent = left.tx.type === 'SENT' ? left.tx : right.tx
      const recv = left.tx.type === 'RECEIVED' ? left.tx : right.tx
      const close = Math.abs(sent.amount - recv.amount) <= Math.max(50, Math.round(Math.max(sent.amount, recv.amount) * 0.02))
      const tagged = isRefreshCandidate(sent) || isRefreshCandidate(recv)
      if (!close || !tagged) continue
      used.add(left.index)
      used.add(right.index)
      refreshIds.add(rowId(left.tx))
      refreshIds.add(rowId(right.tx))
      break
    }
  }
  return { refreshIds, leftover: txs }
}

function rowId(tx: WalletHistoryTx): string {
  return `${tx.key.arkTxid || tx.key.commitmentTxid || tx.key.boardingTxid || 'tx'}:${tx.type}:${tx.createdAt}:${tx.amount}`
}

function statusOf(tx: WalletHistoryTx, inEscrow: boolean): HistoryStatus {
  if (inEscrow) return 'In escrow'
  return tx.settled ? 'Confirmed' : 'Pending'
}

function tradeLabelForTx(
  tx: WalletHistoryTx,
  record: TradeRecord,
  tradeLabels: boolean,
): { kind: HistoryKind; label: string; split?: HistorySplit; inEscrow: boolean } {
  const title = listingTitle(record.listing)
  const split = splitOf(record)
  const ids = txidsOf(tx)
  const lockIds = new Set(record.attempts.map((attempt) => attempt.txid).filter((id): id is string => Boolean(id)))
  const lockedNow = record.place.kind === 'locked' || record.place.kind === 'published'
  if (!tradeLabels) {
    const generic = genericLabel(tx)
    return { ...generic, inEscrow: lockedNow && tx.type === 'SENT' && ids.some((id) => lockIds.has(id) || (record.place.kind !== 'none' && id === record.place.txid)) }
  }
  if (tx.type === 'SENT' && ids.some((id) => lockIds.has(id))) {
    return { kind: 'lock', label: `Locked in trade: ${title}`, split, inEscrow: lockedNow }
  }
  if (record.place.kind === 'settled' && ids.includes(record.place.txid)) {
    const kind = classifySettle(record, record.place.allocation)
    return { kind, label: settleLabel(kind, record.role, title), split, inEscrow: false }
  }
  if (tx.type === 'SENT' && ids.some((id) => tradeTxids(record).has(id)) && !ids.some((id) => lockIds.has(id))) {
    const topUp = currentAgreementOf(record)
    const first = record.terms
    if (topUp && first) {
      try {
        if (record.role === 'buyer' && buyerLocked(topUp) > buyerLocked(first)) {
          return { kind: 'topup', label: `The buyer adds money: ${title}`, split, inEscrow: lockedNow }
        }
        if (record.role === 'seller' && lockAmounts(topUp).seller > lockAmounts(first).seller) {
          return { kind: 'topup', label: `Top-up: ${title}`, split, inEscrow: lockedNow }
        }
      } catch {
        // Keep the generic trade label if the terms cannot be read.
      }
    }
  }
  if (lockedNow && tx.type === 'SENT') {
    return { kind: 'lock', label: `Locked in trade: ${title}`, split, inEscrow: true }
  }
  const generic = genericLabel(tx)
  return { ...generic, label: `${generic.label}: ${title}`, split, inEscrow: false }
}

function tradeOnlyRows(record: TradeRecord, seen: Set<string>, tradeLabels: boolean, network: ArkadeNetworkName): HistoryRow[] {
  if (!tradeLabels) return []
  const rows: HistoryRow[] = []
  const title = listingTitle(record.listing)
  const split = splitOf(record)
  const lockedNow = record.place.kind === 'locked' || record.place.kind === 'published'
  const contribution = contributionOf(record)
  for (const attempt of record.attempts) {
    if (!attempt.txid || attempt.dead || seen.has(attempt.txid)) continue
    seen.add(attempt.txid)
    rows.push({
      id: `trade-lock:${record.id}:${attempt.txid}`,
      at: (attempt.signedAt ?? attempt.signSeenAt ?? 0) * 1000,
      kind: 'lock',
      label: `Locked in trade: ${title}`,
      signedSats: -contribution,
      status: lockedNow ? 'In escrow' : 'Confirmed',
      tradeId: record.id,
      tradePath: `/v03/${record.id}`,
      txid: attempt.txid,
      outpoint: `${attempt.txid}:0`,
      explorerUrl: explorerUrlFor(attempt.txid, network),
      split,
      icon: iconFor('lock'),
    })
  }
  if (record.place.kind === 'settled' && !seen.has(record.place.txid)) {
    seen.add(record.place.txid)
    const kind = classifySettle(record, record.place.allocation)
    const mine = record.place.allocation[record.role]
    rows.push({
      id: `trade-settle:${record.id}:${record.place.txid}`,
      at: 0,
      kind,
      label: settleLabel(kind, record.role, title),
      signedSats: mine,
      status: 'Confirmed',
      tradeId: record.id,
      tradePath: `/v03/${record.id}`,
      txid: record.place.txid,
      outpoint: `${record.place.txid}:0`,
      explorerUrl: explorerUrlFor(record.place.txid, network),
      split,
      icon: iconFor(kind),
    })
  }
  for (const [txid, sats] of Object.entries(record.fees ?? {})) {
    if (!sats || seen.has(`fee:${txid}`)) continue
    seen.add(`fee:${txid}`)
    rows.push({
      id: `trade-fee:${record.id}:${txid}`,
      at: 0,
      kind: 'fee',
      label: `Fee: ${title}`,
      signedSats: -Math.abs(sats),
      status: 'Confirmed',
      tradeId: record.id,
      tradePath: `/v03/${record.id}`,
      txid,
      explorerUrl: explorerUrlFor(txid, network),
      feeSats: sats,
      icon: iconFor('fee'),
    })
  }
  return rows
}

function swapRows(swaps: PendingSwapRecord[], lud16: string | undefined, seenTx: Set<string>): HistoryRow[] {
  const rows: HistoryRow[] = []
  for (const swap of swaps) {
    const pending = isPendingSwapOpen(swap)
    const at = (swap.updatedAt || swap.createdAt || 0) * (swap.createdAt > 1e12 ? 1 : 1000)
    if (swap.direction === 'in') {
      rows.push({
        id: `swap-in:${swap.id}`,
        at,
        kind: 'receive',
        label: 'Received over Lightning',
        signedSats: swap.netSats ?? swap.amountSats,
        status: pending ? 'Pending' : 'Confirmed',
        icon: iconFor('receive'),
        feeSats: swap.netSats != null ? Math.max(0, swap.amountSats - swap.netSats) : undefined,
      })
    } else {
      const dest = lud16?.trim()
      rows.push({
        id: `swap-out:${swap.id}`,
        at,
        kind: 'withdraw',
        label: dest ? `Withdrawal to ${dest}` : 'Withdrawal',
        signedSats: -(swap.amountSats),
        status: pending ? 'Pending' : 'Confirmed',
        icon: iconFor('withdraw'),
      })
    }
    void seenTx
  }
  return rows
}

function v02LockRows(trades: StoredTrade[], session: { pubkey?: string | null } | null, tradeLabels: boolean): HistoryRow[] {
  if (!tradeLabels) return []
  const rows: HistoryRow[] = []
  for (const item of trades) {
    if (!tradeEscrowLocked(item)) continue
    const role = roleForStoredTrade(item, session)
    const sats = Math.max(0, myLockAmount(item.trade, role))
    const title = item.trade.listing.title
    const price = item.trade.listing.priceSats ?? 0
    const deposit = role === 'buyer' ? Math.max(0, sats - price) : sats
    rows.push({
      id: `v02-lock:${item.id}`,
      at: (item.updatedAt ?? item.trade.clock ?? 0) * 1000,
      kind: 'lock',
      label: `Locked in trade: ${title}`,
      signedSats: -sats,
      status: 'In escrow',
      tradeId: item.id,
      tradePath: `/trades/${item.id}`,
      split: { price: role === 'buyer' ? price : 0, deposit },
      icon: iconFor('lock'),
    })
  }
  return rows
}

export function mergeWalletHistory(input: {
  walletTxs: WalletHistoryTx[]
  records: TradeRecord[]
  v02Trades?: StoredTrade[]
  session?: { pubkey?: string | null; lud16?: string | null } | null
  tradeLabels: boolean
  network: ArkadeNetworkName
  swaps?: PendingSwapRecord[]
}): HistoryRow[] {
  const { refreshIds } = pairRefreshes(input.walletTxs)
  const seen = new Set<string>()
  const rows: HistoryRow[] = []

  for (const tx of input.walletTxs) {
    const id = rowId(tx)
    const txid = primaryTxid(tx)
    if (txid) seen.add(txid)
    const refresh = refreshIds.has(id)
    // Attach a wallet row only when a txid or outpoint is already on the trade record.
    const record = refresh ? undefined : matchRecord(tx, input.records)
    const labeled = record
      ? tradeLabelForTx(tx, record, input.tradeLabels)
      : { ...genericLabel(tx), inEscrow: false as boolean, split: undefined as HistorySplit | undefined }
    const kind = refresh ? 'refresh' : labeled.kind
    const signed = refresh ? 0 : signedOf(tx)
    rows.push({
      id,
      at: tx.createdAt,
      kind,
      label: refresh ? 'Arkade refresh' : labeled.label,
      signedSats: signed,
      status: refresh ? (tx.settled ? 'Confirmed' : 'Pending') : statusOf(tx, Boolean(labeled.inEscrow)),
      ...(record && input.tradeLabels ? { tradeId: record.id, tradePath: `/v03/${record.id}` } : {}),
      ...(txid ? { txid, explorerUrl: explorerUrlFor(txid, input.network) } : {}),
      ...(labeled.split && input.tradeLabels ? { split: labeled.split } : {}),
      refresh,
      icon: iconFor(kind),
    })
  }

  for (const record of input.records) {
    rows.push(...tradeOnlyRows(record, seen, input.tradeLabels, input.network))
  }

  const walletTimes = input.walletTxs.map((tx) => tx.createdAt)
  for (const row of v02LockRows(input.v02Trades ?? [], input.session ?? null, input.tradeLabels || (input.v02Trades ?? []).some((item) => tradeEscrowLocked(item)))) {
    const already = rows.some((item) => item.kind === 'lock' && item.tradeId === row.tradeId)
    if (!already) rows.push(row)
  }

  const swaps = input.swaps ?? (typeof localStorage === 'undefined' ? [] : loadPendingSwaps())
  for (const row of swapRows(swaps, input.session?.lud16 ?? undefined, seen)) {
    const duplicate = rows.some((item) => Math.abs(item.signedSats) === Math.abs(row.signedSats) && Math.abs((item.at || 0) - (row.at || 0)) < 15 * 60_000 && (item.kind === 'receive' || item.kind === 'send' || item.kind === 'withdraw'))
    if (row.status === 'Pending' || !duplicate) rows.push(row)
  }
  void walletTimes

  return rows.sort((a, b) => b.at - a.at || a.id.localeCompare(b.id))
}

export function tradeNetSats(rows: HistoryRow[]): number {
  return rows.reduce((sum, row) => sum + row.signedSats, 0)
}

function roleLabelOf(role: string | undefined): TradeHistoryCard['roleLabel'] {
  if (role === 'buyer') return 'Bought'
  if (role === 'seller') return 'Sold'
  return ''
}

function statusFromRows(rows: HistoryRow[]): TradeCardStatus {
  if (rows.some((row) => row.status === 'In escrow')) return 'Open'
  if (rows.some((row) => row.kind === 'split')) return 'Split'
  if (rows.some((row) => row.kind === 'refund')) return 'Refunded'
  return 'Settled'
}

function statusFromRecord(record: TradeRecord): TradeCardStatus {
  if (record.place.kind === 'settled') {
    const kind = classifySettle(record, record.place.allocation)
    if (kind === 'refund') return 'Refunded'
    if (kind === 'split') return 'Split'
    return 'Settled'
  }
  if (record.place.kind === 'locked' || record.place.kind === 'published') return 'Open'
  if (record.closed) return 'Settled'
  return 'Open'
}

function chronological(rows: HistoryRow[]): HistoryRow[] {
  return [...rows].sort((a, b) => {
    const left = a.at || Number.POSITIVE_INFINITY
    const right = b.at || Number.POSITIVE_INFINITY
    return left - right || a.id.localeCompare(b.id)
  })
}

/** Group matched trade rows by trade id. Unmatched rows stay in Other and are never guessed onto a trade. */
export function groupHistoryByTrade(input: {
  rows: HistoryRow[]
  records: TradeRecord[]
  v02Trades?: StoredTrade[]
  session?: { pubkey?: string | null } | null
}): GroupedHistory {
  const records = new Map(input.records.map((record) => [record.id, record]))
  const v02 = new Map((input.v02Trades ?? []).map((item) => [item.id, item]))
  const buckets = new Map<string, HistoryRow[]>()
  const other: HistoryRow[] = []
  const placed = new Set<string>()

  for (const row of input.rows) {
    if (placed.has(row.id)) continue
    placed.add(row.id)
    if (!row.tradeId || row.refresh) {
      other.push(row)
      continue
    }
    const list = buckets.get(row.tradeId) ?? []
    list.push(row)
    buckets.set(row.tradeId, list)
  }

  const trades: TradeHistoryCard[] = []
  for (const [tradeId, list] of buckets) {
    const rows = chronological(list)
    const record = records.get(tradeId)
    const stored = v02.get(tradeId)
    const status = record ? statusFromRecord(record) : statusFromRows(rows)
    const role = record?.role ?? (stored ? roleForStoredTrade(stored, itemSession(input.session)) : undefined)
    const title = record ? listingTitle(record.listing) : stored?.trade.listing.title || rows[0]?.label || 'Trade'
    const path = rows.find((row) => row.tradePath)?.tradePath || (record ? `/v03/${tradeId}` : `/trades/${tradeId}`)
    const dated = rows.map((row) => row.at).filter((at) => at > 0)
    trades.push({
      tradeId,
      title,
      roleLabel: roleLabelOf(role),
      status,
      at: dated.length ? Math.max(...dated) : 0,
      netSats: tradeNetSats(rows),
      path,
      open: status === 'Open',
      rows,
    })
  }

  trades.sort((a, b) => {
    if (a.open !== b.open) return a.open ? -1 : 1
    return b.at - a.at || a.tradeId.localeCompare(b.tradeId)
  })

  return { trades, other: other.sort((a, b) => b.at - a.at || a.id.localeCompare(b.id)) }
}

export function groupHistoryByDay(rows: HistoryRow[], now = Date.now()): HistoryDay[] {
  const groups = new Map<string, HistoryRow[]>()
  for (const row of rows) {
    const date = new Date(row.at || now)
    const day = Number.isNaN(date.getTime()) ? 'unknown' : date.toISOString().slice(0, 10)
    const list = groups.get(day) ?? []
    list.push(row)
    groups.set(day, list)
  }
  return [...groups.entries()]
    .sort((a, b) => b[0].localeCompare(a[0]))
    .map(([day, list]) => ({
      day,
      label: day === 'unknown' ? 'Unknown date' : new Date(`${day}T12:00:00`).toLocaleDateString(undefined, { weekday: 'long', month: 'long', day: 'numeric' }),
      rows: list.sort((a, b) => b.at - a.at),
    }))
}

export function escrowFromRecords(input: {
  records: TradeRecord[]
  v02Trades?: StoredTrade[]
  session?: { pubkey?: string | null } | null
}): { sats: number; trades: EscrowShare[] } {
  const trades: EscrowShare[] = []
  for (const record of input.records) {
    if (record.closed) continue
    if (record.place.kind !== 'locked' && record.place.kind !== 'published') continue
    const sats = contributionOf(record)
    if (sats <= 0) continue
    trades.push({
      tradeId: record.id,
      title: listingTitle(record.listing),
      role: record.role,
      sats,
      path: `/v03/${record.id}`,
    })
  }
  for (const item of input.v02Trades ?? []) {
    if (!tradeEscrowLocked(item)) continue
    const role = roleForStoredTrade(item, itemSession(input.session))
    const sats = Math.max(0, myLockAmount(item.trade, role))
    if (sats <= 0) continue
    trades.push({
      tradeId: item.id,
      title: item.trade.listing.title,
      role,
      sats,
      path: `/trades/${item.id}`,
    })
  }
  return { sats: trades.reduce((sum, item) => sum + item.sats, 0), trades }
}

function itemSession(session: { pubkey?: string | null } | null | undefined) {
  return session ?? null
}

export function historyFromCacheOrLive(user: string, live: WalletHistoryTx[] | null): WalletHistoryTx[] {
  if (live) {
    saveCachedWalletHistory(user, live)
    return live
  }
  return loadCachedWalletHistory(user)
}

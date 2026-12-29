import { isBtcListing, listingPaymentRail, paymentRailLabel } from './btcOffers'
import { formatChatWhen, formatSats, lud16Handle } from './format'
import { formatAmount } from './priceUnit'
import {
  currentUserStep,
  agreedHandoffMode,
  isTradeFinished,
  otherRole,
  roleLabel,
  tradeHasLockedSats,
} from './tradeGuide'
import { flakeWindowPhrase } from '../protocol/constants'
import type { OfferMethod, Role, TradeState } from '../types'

export interface LedgerMilestone {
  id: string
  label: string
  detail: string
  at: number | null
  status: 'done' | 'active' | 'pending' | 'skipped'
}

export interface ChatLedgerEvent {
  id: string
  at: number
  label: string
  seq?: number
}

export function partyDisplayName(trade: TradeState, role: Role): string {
  const name = (role === 'buyer' ? trade.buyerDisplayName : trade.sellerDisplayName) ?? ''
  return name.trim()
}

export function partyHandle(trade: TradeState, role: Role): string {
  const label = roleLabel(role)
  const display = partyDisplayName(trade, role)
  if (display) return `${display} (${label})`
  const lud16 = role === 'buyer' ? trade.buyerLud16 : trade.sellerLud16
  const handle = lud16Handle(lud16)
  if (!handle || handle === 'you') return label
  return `${handle} (${label})`
}

export function partyLud16(trade: TradeState, role: Role): string {
  return (role === 'buyer' ? trade.buyerLud16 : trade.sellerLud16) || ''
}

export function myLockAmount(trade: TradeState, role: Role): number {
  return role === 'buyer' ? trade.payoff.buyerLock : trade.payoff.sellerBond
}

export function myBondAmount(trade: TradeState, role: Role): number {
  return role === 'buyer' ? trade.payoff.buyerBond : trade.payoff.sellerBond
}

export function theirLockAmount(trade: TradeState, role: Role): number {
  return role === 'buyer' ? trade.payoff.sellerBond : trade.payoff.buyerLock
}

export function discountDeltaFromSplit(trade: TradeState): number | null {
  const split = trade.splitRequest
  if (!split) return null
  const delta = split.buyerSats - trade.payoff.happy.buyer
  if (delta < 1) return null
  if (split.sellerSats !== trade.payoff.happy.seller - delta) return null
  if (split.buyerSats + split.sellerSats !== trade.payoff.totalLocked) return null
  return delta
}

export function splitFromDiscount(trade: TradeState, delta: number): { buyerSats: number; sellerSats: number } {
  return {
    buyerSats: trade.payoff.happy.buyer + delta,
    sellerSats: trade.payoff.happy.seller - delta,
  }
}

export function extraToSellerFromSplit(trade: TradeState): number | null {
  const split = trade.splitRequest
  if (!split) return null
  const extra = split.sellerSats - trade.payoff.happy.seller
  if (extra < 1) return null
  if (split.buyerSats !== trade.payoff.happy.buyer - extra) return null
  if (split.buyerSats + split.sellerSats !== trade.payoff.totalLocked) return null
  return extra
}

export function splitFromSellerExtra(trade: TradeState, extraSats: number): { buyerSats: number; sellerSats: number } {
  return {
    buyerSats: trade.payoff.happy.buyer - extraSats,
    sellerSats: trade.payoff.happy.seller + extraSats,
  }
}

export function agreedSplitPayout(trade: TradeState): { buyer: number; seller: number } | null {
  if (trade.stage !== 'partial') return null
  const partial = trade.payoff.partial
  if (
    partial &&
    (partial.buyer !== trade.payoff.happy.buyer || partial.seller !== trade.payoff.happy.seller)
  ) {
    return { buyer: partial.buyer, seller: partial.seller }
  }
  const proposed = [...(trade.handshake ?? [])].reverse().find((event) => event.type === 'trade.split_propose')
  const body =
    proposed?.payload && typeof proposed.payload === 'object'
      ? (proposed.payload as { body?: Record<string, unknown> }).body
      : undefined
  if (typeof body?.buyerSats === 'number' && typeof body?.sellerSats === 'number') {
    return { buyer: body.buyerSats, seller: body.sellerSats }
  }
  if (partial) return { buyer: partial.buyer, seller: partial.seller }
  return null
}

export function payoutAdjustmentCopy(trade: TradeState, buyerSats: number, sellerSats: number): string {
  const extra = sellerSats - trade.payoff.happy.seller
  if (extra > 0) return `+${formatSats(extra)} to seller for shipping/tip`
  const refund = buyerSats - trade.payoff.happy.buyer
  if (refund > 0) return `−${formatSats(refund)} refund to buyer`
  return 'No change from the original payout'
}

export function handoffSummary(trade: TradeState, previewMethod?: OfferMethod | null): string {
  const listing = trade.listing
  if (isBtcListing(listing)) {
    return `${paymentRailLabel(listingPaymentRail(listing))} settlement after both deposits lock`
  }
  const method = previewMethod ?? trade.offerMethod ?? null
  const modeLabel =
    method === 'delivery' || (!method && agreedHandoffMode(trade) === 'ship')
      ? 'Delivery'
      : method === 'pickup'
        ? 'Pickup'
        : 'Meetup'
  const place = listing.location?.trim()
  return place ? `${modeLabel} (${place})` : modeLabel
}

export function ledgerWhatLine(trade: TradeState, previewMethod?: OfferMethod | null): string {
  return handoffSummary(trade, previewMethod)
}

export function ledgerCostCopy(trade: TradeState, role: Role): { primary: string; secondary: string } {
  const bond = myBondAmount(trade, role)
  const lock = myLockAmount(trade, role)
  const theirLock = theirLockAmount(trade, role)
  const locked = tradeHasLockedSats(trade)
  const mineLocked = role === 'buyer' ? trade.buyerBoarded : trade.sellerBoarded
  const theirsLocked = role === 'buyer' ? trade.sellerBoarded : trade.buyerBoarded
  const other = partyHandle(trade, otherRole(role))

  if (role === 'buyer') {
    const verb = mineLocked ? 'locked' : 'to lock'
    return {
      primary: `Item price + refundable bond = ${formatAmount(lock)} ${verb}`,
      secondary: theirsLocked
        ? `${other} also locked ${formatAmount(theirLock)}`
        : locked
          ? `Waiting on ${other} to lock ${formatAmount(theirLock)}`
          : `${other} will lock ${formatAmount(theirLock)}`,
    }
  }

  const payout = trade.payoff.happy.seller
  return {
    primary: mineLocked
      ? `${formatAmount(bond)} refundable deposit locked · ${formatAmount(payout)} paid on release`
      : `${formatAmount(bond)} refundable deposit to lock · ${formatAmount(payout)} paid on release`,
    secondary: theirsLocked
      ? `${other} locked ${formatAmount(theirLock)}`
      : `${other} will lock ${formatAmount(theirLock)} for the item price plus refundable bond`,
  }
}

export function depositBackCopy(
  trade: TradeState,
  role: Role,
  options?: { withdrawSettled?: boolean },
): string {
  const lud16 = partyLud16(trade, role) || 'your Lightning Address'
  const bond = formatAmount(myBondAmount(trade, role))
  const other = roleLabel(otherRole(role)).toLowerCase()
  const withdrawHint =
    options?.withdrawSettled === false ? '' : ` Withdraw now to ${lud16} from Wallet.`

  if (trade.stage === 'closed') {
    return role === 'buyer'
      ? `Settled. Your ${bond} deposit is ready.${withdrawHint}`
      : `Settled. Your ${bond} deposit and the item payment are ready.${withdrawHint}`
  }
  if (trade.stage === 'partial') {
    const split = agreedSplitPayout(trade)
    const mine = role === 'buyer' ? split?.buyer : split?.seller
    return `Settled with a split. ${formatAmount(mine ?? 0)} is ready.${withdrawHint}`
  }
  if (trade.stage === 'canceled' && tradeHasLockedSats(trade)) {
    return `Canceled. Locked sats returned.${withdrawHint}`
  }
  if (isTradeFinished(trade)) {
    return 'This trade ended before deposits locked. Nothing moved.'
  }
  if (trade.splitRequest) {
    const delta = discountDeltaFromSplit(trade)
    if (delta) {
      return `A ${formatAmount(delta)} discount is waiting. Approve it to settle, or decline to keep the original price. After settlement, withdraw now to ${lud16} from Wallet.`
    }
    return `A split is waiting. Approve it to settle, or decline to keep going. After settlement, withdraw now to ${lud16} from Wallet.`
  }
  if (trade.cancelRequest) {
    return trade.cancelRequest.from === role
      ? `You asked to cancel. If the ${other} agrees, every locked sat returns, including your deposit. Withdraw now to ${lud16} from Wallet.`
      : `The ${other} asked to cancel. Agree and every locked sat returns, including your deposit. Withdraw now to ${lud16} from Wallet.`
  }

  const step = currentUserStep(trade)
  if (step === 1) {
    return 'Nothing is locked yet. If this offer expires or either person exits, no sats move.'
  }
  if (step === 2) {
    const mineLocked = role === 'buyer' ? trade.buyerBoarded : trade.sellerBoarded
    if (!mineLocked) {
      return `Lock within ${flakeWindowPhrase()} of accepting, or this trade ends and nothing moves. After lock, your ${bond} deposit returns when the trade settles or both sides cancel. Withdraw now to ${lud16} from Wallet.`
    }
    return `Your deposit is in. If the ${other} does not lock within ${flakeWindowPhrase()}, this trade ends. Locked sats stay recoverable from escrow; they do not automatically hop to ${lud16}.`
  }
  if (role === 'buyer') {
    return `Coordinate delivery or meetup in chat, then release payment once you have the item — ${bond} returns. Withdraw now to ${lud16} from Wallet.`
  }
  return `The buyer can release payment once they have the item. Optional shipping or handoff notes help, and they are not required. Withdraw now to ${lud16} from Wallet.`
}

function handshakeAt(trade: TradeState, type: string): number | null {
  const match = [...(trade.handshake ?? [])].reverse().find((item) => item.type === type)
  return match?.createdAt ?? null
}

function firstHandshakeAt(trade: TradeState, type: string): number | null {
  return (trade.handshake ?? []).find((item) => item.type === type)?.createdAt ?? null
}

function handshakeSeq(trade: TradeState, type: string): number | undefined {
  const match = [...(trade.handshake ?? [])].reverse().find((item) => item.type === type)
  const seq = match?.payload && typeof match.payload === 'object' ? (match.payload as { seq?: unknown }).seq : undefined
  return typeof seq === 'number' ? seq : undefined
}

/** Latest known activity time. Never falls back to trade-start `clock` for terminal milestones. */
export function lastTradeActivityAt(trade: TradeState): number {
  const times = [
    trade.settledAt,
    trade.clockAt,
    trade.acceptedAt,
    ...(trade.handshake ?? []).map((item) => item.createdAt),
    ...(trade.chat ?? []).map((item) => item.createdAt),
    trade.splitRequest?.createdAt,
    trade.cancelRequest?.createdAt,
  ].filter((value): value is number => typeof value === 'number' && Number.isFinite(value) && value > 0)
  return times.length ? Math.max(...times) : 0
}

function terminalMilestoneAt(trade: TradeState, type: string): number {
  return handshakeAt(trade, type) ?? trade.settledAt ?? lastTradeActivityAt(trade)
}

function skipUnfinished(item: LedgerMilestone, finished: boolean): LedgerMilestone {
  if (!finished || item.status === 'done') return item
  return {
    ...item,
    detail: 'Canceled',
    status: 'skipped',
  }
}

export function tradeMilestones(trade: TradeState): LedgerMilestone[] {
  const step = currentUserStep(trade)
  const finished = isTradeFinished(trade)
  const agreedAt = trade.acceptedAt ?? firstHandshakeAt(trade, 'trade.accept')
  const escrowCommitted = tradeEscrowCommitted(trade)
  const lockedAt = escrowCommitted
    ? handshakeAt(trade, 'trade.fund_finalize') ?? trade.timeoutAt
    : null
  const handoffAt = handshakeAt(trade, 'trade.fulfill')
  const splitAt = trade.splitRequest?.createdAt ?? handshakeAt(trade, 'trade.split_propose')
  const closedAt = handshakeAt(trade, 'trade.release') ?? handshakeAt(trade, 'trade.split_accept')
  const mode = agreedHandoffMode(trade)
  const handoffLabel = trade.shipped
    ? mode === 'ship' ? 'Shipped' : 'Handed off'
    : mode === 'ship' ? 'Ship the item' : 'Meet and hand off'
  const delta = discountDeltaFromSplit(trade)
  const showDiscount = Boolean(trade.splitRequest) || trade.stage === 'partial'

  const agreed = Boolean(agreedAt) || step > 1
  const paidOut = trade.stage === 'closed' || trade.stage === 'partial'

  // A label names what happened only after it happened. Until then, it names the task.
  const items: LedgerMilestone[] = [
    {
      id: 'agreed',
      label: agreed ? 'Offer agreed' : trade.stage === 'offered' ? 'Offer sent' : 'Send the offer',
      detail: agreedAt ? formatChatWhen(agreedAt) : finished || step > 1 ? 'Done' : 'Waiting',
      at: agreedAt,
      status: agreedAt || step > 1 || (finished && trade.stage !== 'declined' && trade.stage !== 'withdrawn') ? 'done' : step === 1 ? 'active' : 'pending',
    },
    {
      id: 'locked',
      label: escrowCommitted ? 'Both deposits locked' : 'Lock both deposits',
      detail: escrowCommitted
        ? `${lockedAt ? `${formatChatWhen(lockedAt)} · ` : ''}${formatAmount(trade.payoff.totalLocked)} · done`
        : trade.buyerBoarded && trade.sellerBoarded
          ? 'Combining funding signatures'
          : step === 2
            ? 'In progress'
            : 'Pending',
      at: lockedAt,
      status: escrowCommitted ? 'done' : step === 2 ? 'active' : 'pending',
    },
    {
      id: 'handoff',
      label: handoffLabel,
      detail: trade.shipped
        ? `${handoffAt ? `${formatChatWhen(handoffAt)} · ` : ''}done`
        : step === 3
          ? 'In progress'
          : 'Pending',
      at: handoffAt,
      status: trade.shipped ? 'done' : step === 3 && !showDiscount ? 'active' : 'pending',
    },
  ]

  if (showDiscount) {
    items.push({
      id: 'discount',
      label: trade.stage === 'partial' ? 'Discount settled' : 'Discount proposed',
      detail: delta
        ? `${splitAt ? `${formatChatWhen(splitAt)} · ` : ''}−${formatAmount(delta)}${trade.stage === 'partial' ? ' · done' : ' · active'}`
        : trade.splitRequest
          ? `Buyer ${formatAmount(trade.splitRequest.buyerSats)} · seller ${formatAmount(trade.splitRequest.sellerSats)}`
          : (() => {
              const split = agreedSplitPayout(trade)
              return split
                ? `Buyer ${formatAmount(split.buyer)} · seller ${formatAmount(split.seller)} · done`
                : 'Done'
            })(),
      at: splitAt,
      status: trade.stage === 'partial' ? 'done' : 'active',
    })
  }

  items.push({
    id: 'release',
    label: paidOut ? 'Payment released' : 'Release payment',
    detail:
      paidOut
        ? `${closedAt ? `${formatChatWhen(closedAt)} · ` : ''}done`
        : 'pending',
    at: closedAt,
    status: paidOut ? 'done' : step === 4 && !trade.splitRequest ? 'active' : 'pending',
  })

  if (finished && trade.stage === 'canceled') {
    items.push({
      id: 'canceled',
      label: tradeEscrowCommitted(trade) ? 'Canceled · deposits returned' : 'Trade canceled',
      detail: 'Done',
      at: handshakeAt(trade, 'trade.cancel_approve') ?? trade.settledAt ?? lastTradeActivityAt(trade),
      status: 'done',
    })
  }

  return items.map((item) => skipUnfinished(item, finished && !paidOut))
}

const EVENT_ORDER: Record<string, number> = {
  'evt-agreed': 1,
  'evt-locked': 2,
  'evt-delivery': 3,
  'evt-handoff': 4,
  'evt-discount': 5,
  'evt-cancel': 6,
  'evt-canceled': 7,
  'evt-closed': 7,
  'evt-partial': 7,
}

export function chatLedgerEvents(trade: TradeState): ChatLedgerEvent[] {
  const events: ChatLedgerEvent[] = []
  const agreedAt = trade.acceptedAt ?? firstHandshakeAt(trade, 'trade.accept')
  if (agreedAt) events.push({ id: 'evt-agreed', at: agreedAt, label: 'Offer agreed' })

  if (tradeEscrowCommitted(trade)) {
    const at = handshakeAt(trade, 'trade.fund_finalize') ?? handshakeAt(trade, 'trade.fund_psbt') ?? agreedAt ?? 0
    events.push({
      id: 'evt-locked',
      at,
      label: `Both deposits locked · ${formatAmount(trade.payoff.totalLocked)} in escrow`,
    })
  } else if (trade.buyerBoarded && trade.sellerBoarded) {
    const at = handshakeAt(trade, 'trade.fund_psbt') ?? agreedAt ?? 0
    events.push({
      id: 'evt-locked',
      at,
      label: 'Both deposits submitted · waiting for the escrow to confirm',
    })
  }

  if (trade.deliveryReady && trade.deliveryDetails) {
    const at = handshakeAt(trade, 'trade.delivery_info') ?? agreedAt ?? 0
    events.push({ id: 'evt-delivery', at, label: 'Delivery details shared' })
  }

  if (trade.shipped) {
    const at = handshakeAt(trade, 'trade.fulfill') ?? agreedAt ?? 0
    const mode = trade.handoffMode === 'ship' ? 'Marked shipped' : 'Meetup / handoff confirmed'
    events.push({ id: 'evt-handoff', at, label: mode })
  }

  if (trade.splitRequest) {
    const delta = discountDeltaFromSplit(trade)
    events.push({
      id: 'evt-discount',
      at: trade.splitRequest.createdAt,
      label: delta
        ? `Discount proposed · −${formatAmount(delta)}`
        : `Split proposed · buyer ${formatAmount(trade.splitRequest.buyerSats)} · seller ${formatAmount(trade.splitRequest.sellerSats)}`,
    })
  }

  if (trade.cancelRequest) {
    events.push({
      id: 'evt-cancel',
      at: trade.cancelRequest.createdAt,
      label: 'Mutual cancel requested',
    })
  }

  if (trade.stage === 'closed') {
    events.push({
      id: 'evt-closed',
      at: terminalMilestoneAt(trade, 'trade.release'),
      seq: handshakeSeq(trade, 'trade.release'),
      label: 'Payment released',
    })
  }
  if (trade.stage === 'partial') {
    events.push({
      id: 'evt-partial',
      at: terminalMilestoneAt(trade, 'trade.split_accept'),
      seq: handshakeSeq(trade, 'trade.split_accept'),
      label: 'Split accepted · trade settled',
    })
  }
  if (trade.stage === 'canceled' && tradeEscrowCommitted(trade)) {
    events.push({
      id: 'evt-canceled',
      at: handshakeAt(trade, 'trade.cancel_approve') ?? trade.settledAt ?? lastTradeActivityAt(trade),
      seq: handshakeSeq(trade, 'trade.cancel_approve'),
      label: 'Canceled · locked deposits returned',
    })
  }

  return events.sort((a, b) => a.at - b.at || (EVENT_ORDER[a.id] ?? 50) - (EVENT_ORDER[b.id] ?? 50))
}

export function tradeEscrowCommitted(trade: TradeState): boolean {
  if (trade.stage === 'locked' || trade.stage === 'handoff' || trade.stage === 'rolled') return true
  if (
    (trade.stage === 'closed' || trade.stage === 'partial' || trade.stage === 'forfeit' || trade.stage === 'canceled') &&
    Boolean(trade.timeoutAt)
  ) {
    return true
  }
  return false
}

export function payoutPreview(
  trade: TradeState,
  buyerSats: number,
  sellerSats: number,
): string {
  const buyer = partyLud16(trade, 'buyer') || 'the buyer'
  const seller = partyHandle(trade, 'seller')
  return `${formatAmount(sellerSats)} to ${seller} · ${formatAmount(buyerSats)} back to ${buyer}`
}

export function currentStepCaption(trade: TradeState): string {
  const milestones = tradeMilestones(trade)
  const active = milestones.find((item) => item.status === 'active') ?? milestones.filter((item) => item.status === 'done').at(-1)
  const index = Math.max(1, milestones.findIndex((item) => item.id === active?.id) + 1)
  return `Step ${index} of ${milestones.length} · ${active?.label ?? 'Trade'}`
}

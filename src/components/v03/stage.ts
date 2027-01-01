import { DELIVERY_EXT } from '../../protocol/v03/ext'
import { parseDeliveryExt, readDelivery, type DeliveryView } from '../../protocol/v03/delivery'
import type { Proposal, Trade } from '../../protocol/v03/trade'
import type { Allocation, Role } from '../../protocol/v03/types'
import { messageOf } from '../../state/v03/outbox'
import type { Place, TradeRecord } from '../../state/v03/record'
import { partyKeys } from './partyKeys'

/** How the item changes hands. `none`: the trade does not use the delivery extension. */
export type HandOver = 'ship' | 'meet' | 'digital' | 'none'

/** The facts that the words depend on. Screens pass these. They do not invent strings. */
export interface ViewerState {
  state: string
  reason: string | null
  lockApproved?: boolean
  conflict?: boolean
  restored?: boolean
  /** Restore mode is on. An unmatched spend is then still being explained. */
  restoring?: boolean
  placeKind?: Place['kind']
  leaving?: { operatorGone: boolean }
  signedPayout?: boolean
  /** How the money was paid out, when it is known. */
  paid?: Allocation | null
  proposals?: readonly Pick<Proposal, 'from' | 'approved' | 'rejected' | 'action'>[]
  refund?: Allocation | null
  release?: Allocation | null
  /** The buyer's app signs this refund without a question: waiting for that signature, or for the contract. */
  autoRefund?: 'waiting' | 'approved' | null
  /** The re-offer handshake: the seller's open question, or the price that both agreed. */
  reoffer?: { asked: boolean; agreed: boolean }
  /** A top-up that needs the buyer's last tap. */
  topUpReady?: boolean
  handOver?: HandOver
  hasPlace?: boolean
  sent?: boolean
  arrived?: boolean
}

export type StageKey =
  | 'offer-sent' | 'offer-answer'
  | 'check-again' | 'locking' | 'stopped'
  | 'place' | 'send' | 'on-its-way' | 'check'
  | 'answer' | 'reoffer' | 'start-again' | 'top-up' | 'refunded' | 'finishing' | 'on-bitcoin' | 'unknown'
  | 'paid' | 'canceled' | 'split' | 'expired' | 'ended'

export interface Stage {
  key: StageKey
  step: 1 | 2 | 3 | 4 | null
  /** The words next to the progress bar. */
  label: string
  /** What is true now, or what to do now. The same line shows in the trades list. */
  headline: string
  /** One sentence more, if the headline is not sufficient. */
  lead: string | null
  turn: 'you' | 'them' | 'none'
  /** An alert for this stage, or null when the user caused it. It never names the item, the price or a person. */
  alert: { title: string; body: string } | null
}

export function otherRole(role: Role): Role {
  return role === 'buyer' ? 'seller' : 'buyer'
}

export function sameAllocation(a: Allocation | null | undefined, b: Allocation | null | undefined): boolean {
  return Boolean(a && b && a.buyer === b.buyer && a.seller === b.seller)
}

export function handOverOf(trade: Pick<Trade, 'offer' | 'agreement'>): HandOver {
  const ext = trade.agreement?.ext ?? trade.offer.ext
  if (!(DELIVERY_EXT in ext)) return 'none'
  const parsed = parseDeliveryExt(ext[DELIVERY_EXT])
  if (!parsed.ok) return 'none'
  if (parsed.value.method === 'ship' || parsed.value.method === 'digital') return parsed.value.method
  return 'meet'
}

const NO_DELIVERY: DeliveryView = { details: [], handoff: null, arrived: null }

export function deliveryOf(record: TradeRecord, trade: Trade): DeliveryView {
  if (handOverOf(trade) === 'none') return NO_DELIVERY
  if (trade.state !== 'locked' && trade.state !== 'settled' && trade.state !== 'expired') return NO_DELIVERY
  const keys = partyKeys(record, trade)
  return readDelivery({
    tradeId: record.id,
    messages: [...record.sent.map(messageOf), ...record.received],
    buyer: keys.buyer,
    seller: keys.seller,
    state: trade.state,
  })
}

/** The proposal that this user must answer. The app finishes an approved one alone. */
export function incomingProposal<T extends Pick<Proposal, 'from' | 'approved' | 'rejected' | 'action'>>(
  role: Role, proposals: readonly T[] = [], release?: Allocation | null,
): T | undefined {
  return proposals.find((item) => !item.rejected && !item.approved && item.from !== role && !paysInFull(role, item, release))
}

/** The buyer's full payment. The seller's app signs it without a question. */
function paysInFull(role: Role, item: Pick<Proposal, 'from' | 'action'>, release?: Allocation | null): boolean {
  return role === 'seller' && item.from === 'buyer' && item.action.kind === 'settle' && sameAllocation(item.action.allocation, release)
}

const ends = (title: string, body: string) => ({ title, body })

function lockedStage(role: Role, state: ViewerState): Stage {
  const them = otherRole(role)
  if (state.placeKind === 'unknown') {
    if (state.restored || state.restoring) {
      return {
        key: 'unknown', step: 3, label: 'Looking', turn: 'none',
        headline: 'Finding the rest of this trade…',
        lead: 'This device is still reading the messages of this trade. It does not sign anything until it can explain the payment.',
        alert: null,
      }
    }
    return {
      key: 'unknown', step: 3, label: 'Stopped', turn: 'none',
      headline: 'BFire cannot explain where the money went',
      lead: 'This device does not sign anything more for this trade. Save a copy of the trade and ask for help.',
      alert: ends('Your trade needs you', 'Open BFire to see what happened.'),
    }
  }
  const live = (state.proposals ?? []).filter((item) => !item.rejected)
  if (state.autoRefund) {
    return {
      key: 'refunded', step: 4, label: 'Refund', turn: 'none',
      headline: state.autoRefund === 'approved' ? 'Full refund on its way. No action needed.' : 'The seller refunded you in full. No action needed.',
      lead: 'Keep BFire open. The money comes back to your wallet by itself.',
      alert: null,
    }
  }
  if (role === 'buyer' && state.topUpReady) {
    return {
      key: 'top-up', step: 3, label: 'Your answer is needed', turn: 'you',
      headline: 'The seller agreed. Add the money now', lead: 'Until you do, nothing changes.',
      alert: ends('Your trade needs an answer', 'The other person agreed. Finish the change.'),
    }
  }
  const incoming = incomingProposal(role, live, state.release)
  if (incoming) {
    const adds = incoming.action.kind === 'amend' && Boolean(incoming.action.topUp)
    const refund = incoming.action.kind === 'settle' && sameAllocation(incoming.action.allocation, state.refund)
    return {
      key: 'answer', step: 3, label: 'Your answer is needed', turn: 'you',
      headline: incoming.action.kind === 'amend'
        ? adds ? role === 'buyer' ? 'The seller asks you to add money' : 'The buyer wants to add money' : `The ${them} asks for a change`
        : refund ? `The ${them} asks to cancel` : `The ${them} asks to split the money`,
      lead: 'Until you agree, nothing changes.',
      alert: ends('Your trade needs an answer', 'The other person asked for a change.'),
    }
  }
  const payment = live.find((item) => item.from === 'buyer' && item.action.kind === 'settle' && sameAllocation(item.action.allocation, state.release))
  if (payment) {
    return role === 'buyer'
      ? {
          key: 'finishing', step: 4, label: 'Finishing', turn: 'them',
          headline: 'You paid. Waiting for the seller',
          lead: 'You have nothing more to do. The payment finishes when the seller next opens BFire.',
          alert: null,
        }
      : {
          key: 'finishing', step: 4, label: 'Finishing', turn: 'none',
          headline: 'You are getting paid. Keep BFire open',
          lead: 'BFire finishes the payment by itself.',
          alert: ends('Open BFire to get paid', 'The payment finishes when BFire is open.'),
        }
  }
  if (live.some((item) => item.approved && item.action.kind === 'settle')) {
    return {
      key: 'finishing', step: 4, label: 'Finishing', turn: 'none',
      headline: 'You both agreed. Keep BFire open',
      lead: 'BFire moves the money by itself.',
      alert: ends('Open BFire to finish', 'You both agreed. BFire must be open to move the money.'),
    }
  }
  if (state.leaving || state.placeKind === 'published' || state.placeKind === 'swept') {
    return {
      key: 'on-bitcoin', step: 4, label: 'On Bitcoin', turn: 'none',
      headline: state.signedPayout
        ? 'You signed the payout. Bitcoin is moving the money'
        : state.placeKind === 'published' || state.placeKind === 'swept' ? 'The money is on Bitcoin now' : 'The money is moving to Bitcoin',
      lead: 'This takes hours or days, not minutes.',
      alert: ends('Your trade moved to Bitcoin', 'Open BFire to see what to do.'),
    }
  }
  if (state.reoffer?.agreed && state.state === 'locked') {
    return {
      key: 'start-again', step: 3, label: 'Start again', turn: role === 'seller' ? 'you' : 'them',
      headline: role === 'seller' ? 'The buyer agreed to start again' : 'You agreed to start again',
      lead: role === 'seller' ? 'Tap to refund. Nothing moves until you do.' : 'Waiting for the seller to refund. Nothing has moved yet.',
      alert: role === 'seller' ? ends('The buyer agreed', 'Tap to refund and start again.') : null,
    }
  }
  if (role === 'buyer' && state.reoffer?.asked) {
    return {
      key: 'reoffer', step: 3, label: 'Your answer is needed', turn: 'you',
      headline: 'The seller asks for a higher price', lead: 'You can end this trade, or keep it as it is.',
      alert: ends('Your trade needs an answer', 'The other person asked for a new price.'),
    }
  }

  const method = state.handOver ?? 'none'
  const needsPlace = method === 'ship' || method === 'meet'
  if (method === 'none') {
    // Without the delivery extension there is no "sent" or "arrived" message, so both can act at once.
    return role === 'buyer'
      ? {
          key: 'send', step: 3, label: 'Delivery', turn: 'you',
          headline: 'The money is locked. Get the item and check it', lead: 'Pay only when you have it.',
          alert: ends('Your trade is ready', 'The money is locked.'),
        }
      : {
          key: 'send', step: 3, label: 'Delivery', turn: 'you',
          headline: 'The money is locked. Get the item to the buyer', lead: 'You get paid when they have it.',
          alert: ends('Your trade needs you', 'The money is locked.'),
        }
  }
  if (state.arrived) {
    return role === 'buyer'
      ? {
          key: 'check', step: 4, label: 'Check and pay', turn: 'you',
          headline: 'It is here. Check it before you pay', lead: null, alert: null,
        }
      : {
          key: 'check', step: 4, label: 'Check and pay', turn: 'them',
          headline: 'The buyer has it and is checking it', lead: 'You get paid when they are happy with it.',
          alert: ends('Your item arrived', 'The other person is checking it now.'),
        }
  }
  if (state.sent) {
    return role === 'buyer'
      ? {
          key: 'on-its-way', step: 3, label: 'Delivery', turn: 'you',
          headline: method === 'ship' ? 'Your item is on its way' : 'The seller handed it over',
          lead: method === 'ship' ? 'Tell us when you have it.' : 'Do you have it? Tell us, then check it.',
          alert: ends('Your item is sent', 'Open BFire to see the details.'),
        }
      : {
          key: 'on-its-way', step: 3, label: 'Delivery', turn: 'them',
          headline: 'Sent. Now the buyer checks it', lead: 'You have nothing to do right now.', alert: null,
        }
  }
  if (needsPlace && !state.hasPlace) {
    return role === 'buyer'
      ? {
          key: 'place', step: 3, label: 'Delivery', turn: 'you',
          headline: method === 'ship' ? 'The money is locked. Where should it go?' : 'The money is locked. Where will you meet?',
          lead: null,
          alert: ends('Your trade is ready', method === 'ship' ? 'The money is locked. Send your address.' : 'The money is locked. Agree on a place.'),
        }
      : {
          key: 'place', step: 3, label: 'Delivery', turn: 'them',
          headline: method === 'ship' ? 'The money is locked. Waiting for the address' : 'The money is locked. Waiting for a place to meet',
          lead: 'You can ask in chat.',
          alert: ends('Your trade is ready', 'The money is locked.'),
        }
  }
  return role === 'seller'
    ? {
        key: 'send', step: 3, label: method === 'meet' ? 'Meet up' : 'Delivery', turn: 'you',
        headline: method === 'meet' ? 'The money is locked. Meet and hand it over' : 'The money is locked. Send the item',
        lead: null,
        alert: ends('Your trade needs you', method === 'meet' ? 'You have a place to meet.' : 'The money is locked. Send the item.'),
      }
    : {
        key: 'send', step: 3, label: method === 'meet' ? 'Meet up' : 'Delivery', turn: 'them',
        headline: method === 'meet' ? 'Meet the seller and check the item' : 'The money is locked. Waiting for the seller to send it',
        lead: method === 'meet' ? 'Check it there, before you pay.' : 'We tell you when it is on its way.',
        alert: needsPlace ? null : ends('Your trade is ready', 'The money is locked.'),
      }
}

/** What one person sees now: the step, the words, and who acts next. */
export function stageOf(role: Role, state: ViewerState): Stage {
  const them = otherRole(role)
  if (state.state === 'offered') {
    return role === 'seller'
      ? {
          key: 'offer-answer', step: 1, label: 'Your answer is needed', turn: 'you',
          headline: 'Someone wants to buy this', lead: null,
          alert: ends('You have an offer', 'Open BFire to answer it.'),
        }
      : {
          key: 'offer-sent', step: 1, label: 'Waiting for the seller', turn: 'them',
          headline: 'Your offer is with the seller', lead: 'Nothing has left your wallet.', alert: null,
        }
  }
  if (state.state === 'accepted') {
    if (state.conflict || state.restored) {
      return {
        key: 'stopped', step: 2, label: 'Stopped', turn: 'none',
        headline: 'This trade cannot start. Nothing was taken',
        lead: state.conflict
          ? role === 'seller' ? 'You sent two different answers. Start a new trade.' : 'The seller sent two different answers. Start a new trade.'
          : 'It came from a backup, and the money was not locked. Start a new trade.',
        alert: null,
      }
    }
    if (state.lockApproved === false) {
      return role === 'buyer'
        ? {
            key: 'check-again', step: 2, label: 'Your answer is needed', turn: 'you',
            headline: 'The seller said yes, but late. Do you still want it?',
            lead: 'Your offer had ended. Check it again before your money goes in.',
            alert: ends('Your trade needs an answer', 'The seller said yes after your offer ended.'),
          }
        : {
            key: 'check-again', step: 2, label: 'Waiting for the buyer', turn: 'them',
            headline: 'You said yes. Waiting for the buyer to confirm',
            lead: 'The offer had ended, so the buyer must check it again. Keep the item for now.', alert: null,
          }
    }
    return role === 'seller'
      ? {
          key: 'locking', step: 2, label: 'Put the money in', turn: 'none',
          headline: 'You said yes. Keep the item for now',
          lead: 'Send it only after we tell you that the money is locked. Keep BFire open until then.', alert: null,
        }
      : {
          key: 'locking', step: 2, label: 'Put the money in', turn: 'none',
          headline: 'The seller said yes. Keep BFire open',
          lead: 'You and the seller lock the money at the same time. Stay here until it is done.',
          alert: ends('Open BFire to start your trade', 'You both need BFire open to lock the money.'),
        }
  }
  if (state.state === 'locked') return lockedStage(role, state)
  const done = { step: null, label: 'Finished', turn: 'none' } as const
  if (state.state === 'settled') {
    const allocation = state.paid
    if (allocation && sameAllocation(allocation, state.refund)) {
      return {
        ...done, key: 'canceled', headline: 'Canceled. Your money is back', lead: 'You both agreed to end this trade.',
        alert: ends('Your money is back', 'Your trade was canceled.'),
      }
    }
    if (allocation && !sameAllocation(allocation, state.release)) {
      return {
        ...done, key: 'split', headline: 'This trade is finished', lead: 'You both agreed how to split the money.',
        alert: ends('Your trade is finished', 'The money is in your wallet.'),
      }
    }
    return role === 'seller'
      ? { ...done, key: 'paid', headline: 'You are paid', lead: 'The money is in your wallet.', alert: ends('You are paid', 'The money is in your wallet.') }
      : { ...done, key: 'paid', headline: 'It is yours. Enjoy it', lead: 'The seller is paid, and your deposit is back in your wallet.', alert: ends('Your trade is finished', 'Your deposit is back in your wallet.') }
  }
  if (state.state === 'expired') {
    return {
      ...done, key: 'expired', headline: 'Time ran out on this trade',
      lead: 'Nobody finished it before the last day. The money left the trade and cannot come back.',
      alert: ends('Your trade ended', 'Time ran out.'),
    }
  }
  if (state.state === 'ended' && state.reason === 'lapsed') {
    return {
      ...done, key: 'ended', headline: 'Time ran out before the money locked', lead: 'Nothing was taken from your wallet.',
      alert: ends('Your trade ended', 'Nothing was taken from your wallet.'),
    }
  }
  return {
    ...done, key: 'ended',
    headline: 'This offer ended',
    lead: state.reason === 'rejected'
      ? role === 'seller' ? 'You declined it, or the buyer withdrew it. Nothing was taken.' : `The ${them} said no, or you withdrew it. Nothing was taken.`
      : 'Nothing was taken from your wallet.',
    alert: role === 'buyer' ? ends('Your offer ended', 'Nothing was taken from your wallet.') : null,
  }
}

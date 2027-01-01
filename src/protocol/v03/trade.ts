import { agreementHash, applyAmend, parseAccept, parseAllocation, parseOfferBody } from './agreement'
import type { ContractProfile, ProfileRegistry } from './profile'
import type { Agreement, Allocation, ContractView, OfferBody, Role, TradeMessage } from './types'

export type TradeState = 'offered' | 'accepted' | 'locked' | 'settled' | 'expired' | 'ended'

export type ProposalAction =
  | { kind: 'settle'; allocation: Allocation }
  | { kind: 'amend'; next: Agreement; nextHash: string; topUp?: number }

export interface Proposal {
  id: string
  from: Role
  action: ProposalAction
  /** The other party sent `approve`. */
  approved: boolean
  /** Either party sent `reject`. A top-up signature is then void. Other signatures already sent stay usable. */
  rejected: boolean
  message: TradeMessage
}

export interface Trade {
  id: string
  state: TradeState
  reason: 'rejected' | 'lapsed' | null
  offer: OfferBody
  profile: ContractProfile
  /** The terms that the contract holds now. Before the lock, the accepted terms. */
  agreement: Agreement | null
  hash: string | null
  /** The id that a new proposal names in `re`. */
  baseId: string | null
  /** The seller sent two different agreements for one offer. Do not lock. */
  conflict: boolean
  /** The contract holds terms that this device has no message for. Do not sign. */
  unknownTerms: boolean
  proposals: Proposal[]
  locks: TradeMessage[]
}

const byTime = (a: TradeMessage, b: TradeMessage) => a.createdAt - b.createdAt || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)

/**
 * Calculate a trade from the set of messages, the contract and the clock.
 * The result does not depend on arrival order or on duplicates, so both devices agree.
 */
export function readTrade(input: {
  tradeId: string
  messages: Iterable<TradeMessage>
  sellerTradeKey: string
  profiles: ProfileRegistry
  supportedExt?: ReadonlySet<string>
  view: ContractView
  now: number
}): Trade | null {
  const unique = new Map<string, TradeMessage>()
  for (const message of input.messages) {
    if (message.trade === input.tradeId) unique.set(message.id, message)
  }
  const first = unique.get(input.tradeId)
  if (!first || first.type !== 'offer' || first.re !== null || first.recipient !== input.sellerTradeKey) return null
  const parsed = parseOfferBody(first.body, input.profiles, input.supportedExt)
  if (!parsed.ok) return null
  const { offer, profile } = parsed.value
  if (first.author !== offer.buyer.key || first.author === input.sellerTradeKey) return null

  const roles = new Map<string, Role>([[offer.buyer.key, 'buyer'], [input.sellerTradeKey, 'seller']])
  const peer = (author: string) => (author === offer.buyer.key ? input.sellerTradeKey : offer.buyer.key)
  const messages = [...unique.values()].filter((m) => roles.has(m.author) && m.recipient === peer(m.author)).sort(byTime)
  const rejectedIds = new Set(messages.filter((m) => m.type === 'reject' && m.re).map((m) => m.re as string))

  // Accepted terms
  const accepted = new Map<string, { agreement: Agreement; ids: string[] }>()
  for (const message of messages) {
    if (message.type !== 'accept' || message.re !== input.tradeId || roles.get(message.author) !== 'seller') continue
    const accept = parseAccept({ body: message.body, offerId: input.tradeId, offer, profile, sellerTradeKey: input.sellerTradeKey })
    if (!accept.ok) continue
    const hash = agreementHash(accept.value)
    const known = accepted.get(hash)
    if (known) known.ids.push(message.id)
    else accepted.set(hash, { agreement: accept.value, ids: [message.id] })
  }

  // Every set of terms that an amendment could reach. The contract shows which one is live.
  const terms = new Map(accepted)
  const amendments = new Map<string, { next: Agreement; nextHash: string; topUp?: number }>()
  const queue = [...accepted.keys()]
  for (let hash = queue.shift(); hash !== undefined; hash = queue.shift()) {
    const base = terms.get(hash)!
    for (const message of messages) {
      if (message.type !== 'propose' || !message.re || !base.ids.includes(message.re)) continue
      if (!Object.hasOwn(message.body, 'amend') || Object.hasOwn(message.body, 'allocation')) continue
      const amended = applyAmend(base.agreement, message.body.amend, profile)
      if (!amended.ok) continue
      const nextHash = agreementHash(amended.value)
      const topUp = (message.body.amend as { topUp?: unknown } | undefined)?.topUp
      amendments.set(message.id, {
        next: amended.value,
        nextHash,
        ...(typeof topUp === 'number' ? { topUp } : {}),
      })
      const known = terms.get(nextHash)
      if (known) {
        if (!known.ids.includes(message.id)) known.ids.push(message.id)
      } else {
        terms.set(nextHash, { agreement: amended.value, ids: [message.id] })
        queue.push(nextHash)
      }
    }
  }

  const view = input.view
  const liveHash = view.kind === 'none' ? (accepted.size === 1 ? [...accepted.keys()][0]! : null) : view.agreementHash
  const live = liveHash === null ? undefined : terms.get(liveHash)
  const unknownTerms = view.kind !== 'none' && !live

  const proposals: Proposal[] = []
  if (live && view.kind === 'locked') {
    for (const message of messages) {
      if (message.type !== 'propose' || !message.re || !live.ids.includes(message.re)) continue
      const hasAllocation = Object.hasOwn(message.body, 'allocation')
      if (hasAllocation === Object.hasOwn(message.body, 'amend')) continue
      let action: ProposalAction
      if (hasAllocation) {
        const allocation = parseAllocation(message.body.allocation)
        if (!allocation || profile.allocationError(live.agreement, allocation)) continue
        action = { kind: 'settle', allocation }
      } else {
        const amendment = amendments.get(message.id)
        if (!amendment) continue
        action = { kind: 'amend', ...amendment }
      }
      proposals.push({
        id: message.id,
        from: roles.get(message.author)!,
        action,
        approved: messages.some((m) => m.type === 'approve' && m.re === message.id && m.author !== message.author),
        rejected: rejectedIds.has(message.id),
        message,
      })
    }
  }

  let state: TradeState
  let reason: Trade['reason'] = null
  if (view.kind !== 'none') state = view.kind
  else if (rejectedIds.has(input.tradeId)) [state, reason] = ['ended', 'rejected']
  else if (accepted.size === 0) [state, reason] = input.now >= offer.expires ? ['ended', 'lapsed'] : ['offered', null]
  else {
    const lapsed = [...accepted.values()].every(({ agreement }) => input.now >= profile.lastLockTime(agreement))
    ;[state, reason] = lapsed ? ['ended', 'lapsed'] : ['accepted', null]
  }

  const acceptIds = new Set([...accepted.values()].flatMap(({ ids }) => ids))
  return {
    id: input.tradeId,
    state,
    reason,
    offer,
    profile,
    agreement: live?.agreement ?? null,
    hash: live ? liveHash : null,
    baseId: live?.ids[0] ?? null,
    conflict: view.kind === 'none' && accepted.size > 1,
    unknownTerms,
    proposals,
    locks: messages.filter((m) => m.type === 'lock' && m.re !== null && acceptIds.has(m.re)),
  }
}

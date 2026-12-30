/**
 * After a cancel is withdrawn or a split is declined, rebuild used to ignore the
 * earlier request and then ignore the decline without advancing the Lamport clock.
 * The other side's next request could reuse that decline's Lamport value. Replay
 * orders by Lamport, then time, then event id, so a later-sorting decline wiped
 * the new request on the next message.
 */
import { describe, expect, it } from 'vitest'
import { applyLocalAction, applyVerifiedEvent, reducedFromStored } from '../src/protocol/tradeRuntime'
import { verifyTradeEvent } from '../src/protocol/tradeReducer'
import { lockedLiveTrade } from './helpers/lockedLiveTrade'
import type { Role, StoredTrade } from '../src/types'

const ok = (e: { rumorId: string; authorTradePubkey: string; createdAt: number; envelope: unknown }) =>
  verifyTradeEvent({ rumorId: e.rumorId, authorTradePubkey: e.authorTradePubkey, createdAt: e.createdAt, payload: e.envelope })!

type Step = [Role, string, Record<string, unknown>]
const SCENARIOS: Record<string, { steps: Step[]; field: 'cancelRequest' | 'splitRequest' }> = {
  'seller withdraws cancel, buyer asks to cancel': {
    steps: [
      ['seller', 'trade.cancel_request', { note: 'a' }],
      ['seller', 'trade.cancel_decline', {}],
      ['buyer', 'trade.cancel_request', { note: 'b' }],
    ],
    field: 'cancelRequest',
  },
  'buyer withdraws cancel, seller asks to cancel': {
    steps: [
      ['buyer', 'trade.cancel_request', { note: 'a' }],
      ['buyer', 'trade.cancel_decline', {}],
      ['seller', 'trade.cancel_request', { note: 'b' }],
    ],
    field: 'cancelRequest',
  },
  'seller split declined, buyer proposes split': {
    steps: [
      ['seller', 'trade.split_propose', { buyerSats: 15_000, sellerSats: 15_000 }],
      ['buyer', 'trade.split_decline', {}],
      ['buyer', 'trade.split_propose', { buyerSats: 14_000, sellerSats: 16_000 }],
    ],
    field: 'splitRequest',
  },
  'buyer split declined, seller proposes split': {
    steps: [
      ['buyer', 'trade.split_propose', { buyerSats: 15_000, sellerSats: 15_000 }],
      ['seller', 'trade.split_decline', {}],
      ['seller', 'trade.split_propose', { buyerSats: 14_000, sellerSats: 16_000 }],
    ],
    field: 'splitRequest',
  },
  'buyer split declined by seller, buyer proposes again': {
    steps: [
      ['buyer', 'trade.split_propose', { buyerSats: 15_000, sellerSats: 15_000 }],
      ['seller', 'trade.split_decline', {}],
      ['buyer', 'trade.split_propose', { buyerSats: 14_000, sellerSats: 16_000 }],
    ],
    field: 'splitRequest',
  },
  'seller split declined by buyer, seller proposes again': {
    steps: [
      ['seller', 'trade.split_propose', { buyerSats: 15_000, sellerSats: 15_000 }],
      ['buyer', 'trade.split_decline', {}],
      ['seller', 'trade.split_propose', { buyerSats: 14_000, sellerSats: 16_000 }],
    ],
    field: 'splitRequest',
  },
  'seller withdraws cancel, seller asks again': {
    steps: [
      ['seller', 'trade.cancel_request', { note: 'a' }],
      ['seller', 'trade.cancel_decline', {}],
      ['seller', 'trade.cancel_request', { note: 'b' }],
    ],
    field: 'cancelRequest',
  },
}

const other = (role: Role): Role => (role === 'buyer' ? 'seller' : 'buyer')

async function play(steps: Step[]) {
  const t = await lockedLiveTrade()
  const st: Record<Role, StoredTrade> = { buyer: t.stored('buyer'), seller: t.stored('seller') }
  const ss = { buyer: t.buyer, seller: t.seller }
  for (const [role, type, body] of steps) {
    const res = applyLocalAction(st[role], ss[role], role, type as Parameters<typeof applyLocalAction>[3], body)
    if (!res.applied) throw new Error(role + ' ' + type + ' refused: ' + res.reason)
    st[role] = res.stored
    st[other(role)] = applyVerifiedEvent(st[other(role)], ok(res.event), ss[other(role)]).stored
  }
  return { t, st, ss }
}

function requestOpen(stored: StoredTrade, field: 'cancelRequest' | 'splitRequest') {
  return Boolean(stored.trade[field]) && Boolean((reducedFromStored(stored) as unknown as Record<string, unknown>)[field])
}

describe('a new request after an earlier withdrawal or decline', () => {
  it('keeps a Lamport value above the decline, and survives the next message', async () => {
    const failures: string[] = []
    for (const [name, sc] of Object.entries(SCENARIOS)) {
      const closerType = sc.field === 'cancelRequest' ? 'trade.cancel_decline' : 'trade.split_decline'
      const requestType = sc.field === 'cancelRequest' ? 'trade.cancel_request' : 'trade.split_propose'
      let sawDeclineIdFirst = false
      let sawRequestIdFirst = false
      for (let i = 0; i < 80 && !(sawDeclineIdFirst && sawRequestIdFirst); i++) {
        const { st, ss } = await play(sc.steps)
        const last = sc.steps[sc.steps.length - 1]![0]
        const decline = [...st.buyer.events!].reverse().find((e) => e.envelope.type === closerType)!
        const request = [...st.buyer.events!].reverse().find((e) => e.envelope.type === requestType)!
        if (request.envelope.lamport <= decline.envelope.lamport) {
          failures.push(`${name}: request Lamport ${request.envelope.lamport} did not pass decline ${decline.envelope.lamport}`)
        }
        if (decline.rumorId.localeCompare(request.rumorId) < 0) sawDeclineIdFirst = true
        else sawRequestIdFirst = true
        if (!requestOpen(st.buyer, sc.field) || !requestOpen(st.seller, sc.field)) {
          failures.push(`${name}: request missing before the next message`)
        }
        const chat = applyLocalAction(st[last], ss[last], last, 'trade.chat', { text: 'please answer', msgId: 'n' })
        st[last] = chat.stored
        st[other(last)] = applyVerifiedEvent(st[other(last)], ok(chat.event), ss[other(last)]).stored
        if (!requestOpen(st.buyer, sc.field) || !requestOpen(st.seller, sc.field)) {
          failures.push(`${name}: request dropped after the next message (decline id ${decline.rumorId} request id ${request.rumorId})`)
        }
      }
      if (!sawDeclineIdFirst || !sawRequestIdFirst) {
        failures.push(`${name}: did not observe both rumor-id orders`)
      }
    }
    expect(failures, failures.join('; ')).toEqual([])
  }, 300_000)

  it('still keeps the new request when a stored decline and request share a Lamport value', async () => {
    const failures: string[] = []
    for (const [name, sc] of Object.entries(SCENARIOS)) {
      const closerType = sc.field === 'cancelRequest' ? 'trade.cancel_decline' : 'trade.split_decline'
      const requestType = sc.field === 'cancelRequest' ? 'trade.cancel_request' : 'trade.split_propose'
      const { st } = await play(sc.steps)
      for (const declineLater of [false, true]) {
        for (const role of ['buyer', 'seller'] as const) {
          const stored = JSON.parse(JSON.stringify(st[role])) as StoredTrade
          const events = stored.events!
          const decline = [...events].reverse().find((e) => e.envelope.type === closerType)!
          const request = [...events].reverse().find((e) => e.envelope.type === requestType)!
          request.envelope.lamport = decline.envelope.lamport
          decline.createdAt = declineLater ? request.createdAt + 1 : request.createdAt
          request.createdAt = declineLater ? request.createdAt : decline.createdAt + 1
          const rebuilt = reducedFromStored(stored) as unknown as Record<string, unknown>
          if (!rebuilt[sc.field]) {
            failures.push(`${name} ${role} declineLater=${declineLater}: stored Lamport tie dropped the request`)
          }
        }
      }
    }
    expect(failures, failures.join('; ')).toEqual([])
  }, 120_000)
})

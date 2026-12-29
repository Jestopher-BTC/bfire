import { describe, expect, it } from 'vitest'
import { applyLocalAction, applyVerifiedEvent } from '../src/protocol/tradeRuntime'
import { verifyTradeEvent, type VerifiedTradeEvent } from '../src/protocol/tradeReducer'
import { lockedLiveTrade } from './helpers/lockedLiveTrade'
import type { StoredTrade } from '../src/types'

const ok = (e: { rumorId: string; authorTradePubkey: string; createdAt: number; envelope: VerifiedTradeEvent['envelope'] }) =>
  verifyTradeEvent({ rumorId: e.rumorId, authorTradePubkey: e.authorTradePubkey, createdAt: e.createdAt, payload: e.envelope })!

/** As a build before 2026-12-27 numbered it: control messages used the same numbers as the rest. */
const old = (e: VerifiedTradeEvent, seq: number, control = false): VerifiedTradeEvent => {
  const body = { ...e.envelope.body }
  if (control) {
    delete body.controlOutOfBand
    delete body.controlBeforeState
  }
  return ok({ ...e, rumorId: `${e.rumorId}-old-${seq}`, envelope: { ...e.envelope, seq, body } })
}

const get = (s: StoredTrade, e: VerifiedTradeEvent, session: Parameters<typeof applyVerifiedEvent>[2]) =>
  applyVerifiedEvent(s, e, session)

describe('late cancel or split copies', () => {
  it('does not reopen a split after a later seller event filled the gap and the decline was lost', async () => {
    const t = await lockedLiveTrade()
    let seller = t.stored('seller')
    let buyer = t.stored('buyer')
    const next =
      Math.max(...seller.events!.filter((e) => e.authorTradePubkey === t.seller.tradePubkey).map((e) => e.envelope.seq)) + 1
    const act = (
      session: typeof t.seller,
      role: 'buyer' | 'seller',
      type: Parameters<typeof applyLocalAction>[3],
      body: Record<string, unknown> = {},
    ) => {
      const result = applyLocalAction(seller, session, role, type, body)
      seller = result.stored
      return result.event
    }
    const control = old(act(t.seller, 'seller', 'trade.ack'), next, true)
    const propose = old(act(t.seller, 'seller', 'trade.split_propose', { buyerSats: 15_000, sellerSats: 15_000 }), next + 1)
    const decline = act(t.buyer, 'buyer', 'trade.split_decline')
    const fulfill = old(act(t.seller, 'seller', 'trade.fulfill', { mode: 'ship', details: 'Tracking 1' }), next + 2)
    expect(seller.trade.splitRequest ?? null).toBeNull()
    expect(seller.trade.shipped).toBe(true)
    expect(decline.envelope.type).toBe('trade.split_decline')

    buyer = get(buyer, control, t.buyer).stored
    buyer = get(buyer, fulfill, t.buyer).stored
    buyer = get(buyer, propose, t.buyer).stored
    expect(buyer.trade.splitRequest ?? null).toBeNull()
    const accept = applyLocalAction(buyer, t.buyer, 'buyer', 'trade.split_accept')
    expect(accept.stored.trade.stage).not.toBe('partial')
    expect(accept.stored.trade.splitRequest ?? null).toBeNull()
  })

  it('does not reopen a cancel request after the seller withdrew it and a later event arrived first', async () => {
    const t = await lockedLiveTrade()
    let seller = t.stored('seller')
    let buyer = t.stored('buyer')
    const next =
      Math.max(...seller.events!.filter((e) => e.authorTradePubkey === t.seller.tradePubkey).map((e) => e.envelope.seq)) + 1
    const act = (type: Parameters<typeof applyLocalAction>[3], body: Record<string, unknown> = {}) => {
      const result = applyLocalAction(seller, t.seller, 'seller', type, body)
      seller = result.stored
      return result.event
    }
    const control = old(act('trade.ack'), next, true)
    const request = old(act('trade.cancel_request', { note: 'x' }), next + 1)
    act('trade.cancel_decline')
    const fulfill = old(act('trade.fulfill', { mode: 'ship', details: 'Tracking 1' }), next + 3)

    buyer = get(buyer, control, t.buyer).stored
    buyer = get(buyer, fulfill, t.buyer).stored
    buyer = get(buyer, request, t.buyer).stored
    expect(buyer.trade.cancelRequest ?? null).toBeNull()
    const approve = applyLocalAction(buyer, t.buyer, 'buyer', 'trade.cancel_approve')
    expect(approve.stored.trade.stage).not.toBe('canceled')
  })
})

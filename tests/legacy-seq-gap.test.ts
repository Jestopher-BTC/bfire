import { describe, expect, it } from 'vitest'
import { applyLocalAction, applyVerifiedEvent, eventsForResync, healStoredTrade, offerBodyFor, pendingResend, reducedFromStored, resyncMissingFrom, hashStoredTrade } from '../src/protocol/tradeRuntime'
import { verifyTradeEvent, type VerifiedTradeEvent } from '../src/protocol/tradeReducer'
import { lockedLiveTrade } from './helpers/lockedLiveTrade'
import { createOfferTrade } from '../src/protocol/tradeRuntime'
import type { StoredTrade } from '../src/types'

const ok = (e: { rumorId: string; authorTradePubkey: string; createdAt: number; envelope: VerifiedTradeEvent['envelope'] }) =>
  verifyTradeEvent({ rumorId: e.rumorId, authorTradePubkey: e.authorTradePubkey, createdAt: e.createdAt, payload: e.envelope })!
/** As a build before 2026-12-27 numbered it: control messages used the same numbers as the rest. */
const old = (e: VerifiedTradeEvent, seq: number, control = false): VerifiedTradeEvent => {
  const body = { ...e.envelope.body }
  if (control) { delete body.controlOutOfBand; delete body.controlBeforeState }
  return ok({ ...e, rumorId: `${e.rumorId}-old-${seq}`, envelope: { ...e.envelope, seq, body } })
}
const get = (s: StoredTrade, e: VerifiedTradeEvent, session: Parameters<typeof applyVerifiedEvent>[2]) => applyVerifiedEvent(s, e, session)

async function oldGap() {
  const t = await lockedLiveTrade()
  const make = (role: 'buyer' | 'seller') => createOfferTrade({ listing: t.listing, tradeId: 'trade_old_gap', session: role === 'buyer' ? t.buyer : t.seller, demo: false, userRole: role, actors: t.stored(role).actors, buyerLud16: 'b@w.com', sellerLud16: 's@w.com' })
  let buyer = make('buyer'), seller = make('seller')
  const offer = applyLocalAction(buyer, t.buyer, 'buyer', 'trade.offer', offerBodyFor(buyer, t.buyer)); buyer = offer.stored
  seller = get(seller, ok(offer.event), t.seller).stored
  const accept = applyLocalAction(seller, t.seller, 'seller', 'trade.accept', { sellerArkPk: seller.actors.sellerArkPk })
  // The seller's app is old: 27 control messages used the numbers 1 to 27. They are never sent again.
  const sent = old(accept.event, 28)
  const sellerOld = { ...accept.stored, events: accept.stored.events!.map((e) => (e.rumorId === accept.event.rumorId ? { ...e, rumorId: sent.rumorId, envelope: sent.envelope } : e)) }
  return { t, buyer, seller: sellerOld, sent }
}

describe('a gap that nobody can fill (old numbering)', () => {
  it('is settled after the accept applies: no more resync requests, and the sender sees it as received', async () => {
    const { t, buyer, seller, sent } = await oldGap()
    const got = get(buyer, sent, t.buyer)
    expect(got.stored.trade.stage).toBe('accepted')
    const reply = applyLocalAction(got.stored, t.buyer, 'buyer', 'trade.ack')
    const afterAck = get(seller, ok(reply.event), t.seller).stored
    const facts = { needsResync: got.needsResync, asksFrom: resyncMissingFrom(got.stored, t.seller.tradePubkey!), ackSeq: reply.event.envelope.ackSeq, sellerStillResends: pendingResend(afterAck, t.seller.tradePubkey!).length, replayedOnEachRequest: eventsForResync(seller, t.seller.tradePubkey!, resyncMissingFrom(got.stored, t.seller.tradePubkey!)).length }
    process.stderr.write(`FACTS ${JSON.stringify(facts)}\n`)
    expect(facts).toMatchObject({ needsResync: false, sellerStillResends: 0 })
  })
  it('an open trade that already has such a gap does not start to ask again after the update', async () => {
    const { t, buyer, sent } = await oldGap()
    const saved = JSON.parse(JSON.stringify(get(buyer, sent, t.buyer).stored)) as StoredTrade
    const healed = reducedFromStored(healStoredTrade(saved))
    expect(healed.stage).toBe('accepted')
    expect(healed.needsResync).toBe(false)
  })
})

describe('late messages after a gap', () => {
  async function gap() {
    const t = await lockedLiveTrade()
    const buyer = t.stored('buyer')
    let seller = t.stored('seller')
    const next = Math.max(...seller.events!.filter((e) => e.authorTradePubkey === t.seller.tradePubkey).map((e) => e.envelope.seq)) + 1
    const act = (type: Parameters<typeof applyLocalAction>[3], body: Record<string, unknown> = {}) => { const r = applyLocalAction(seller, t.seller, 'seller', type, body); seller = r.stored; return r.event }
    const control = old(act('trade.ack'), next, true)
    const request = old(act('trade.cancel_request', { note: 'x' }), next + 1)
    const withdraw = old(act('trade.cancel_decline'), next + 2)
    const fulfill = old(act('trade.fulfill', { mode: 'ship', details: 'Tracking 1' }), next + 3)
    expect(seller.trade.cancelRequest ?? null).toBeNull()
    expect(seller.trade.shipped).toBe(true)
    return { t, buyer, seller, control, request, withdraw, fulfill }
  }
  const run = async (order: ('control' | 'request' | 'withdraw' | 'fulfill')[]) => {
    const g = await gap(); let b = g.buyer
    for (const k of order) b = get(b, g[k], g.t.buyer).stored
    return { stage: b.trade.stage, shipped: b.trade.shipped, openCancel: Boolean(b.trade.cancelRequest), t: g.t, b }
  }
  it.each([
    ['in order', ['control', 'request', 'withdraw', 'fulfill']],
    ['both late', ['control', 'fulfill', 'request', 'withdraw']],
    ['both late, swapped', ['control', 'fulfill', 'withdraw', 'request']],
    ['withdrawal lost', ['control', 'fulfill', 'request']],
  ] as const)('never shows a cancel request that the seller withdrew: %s', async (name, order) => {
    const r = await run([...order])
    process.stderr.write(`ORDER ${name}: ${JSON.stringify({ stage: r.stage, shipped: r.shipped, openCancel: r.openCancel })}\n`)
    if (r.openCancel) { const a = applyLocalAction(r.b, r.t.buyer, 'buyer', 'trade.cancel_approve'); process.stderr.write(`  buyer can approve it: stage ${a.stored.trade.stage}, log ${a.stored.trade.log?.at(-1)}\n`) }
    expect(r.openCancel).toBe(false)
  })
})

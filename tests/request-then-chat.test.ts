/** A person asks for a cancel or a split and then writes a normal chat message. The request must stay open. */
import { describe, expect, it } from 'vitest'
import { applyLocalAction, applyVerifiedEvent, healStoredTrade } from '../src/protocol/tradeRuntime'
import { verifyTradeEvent } from '../src/protocol/tradeReducer'
import { lockedLiveTrade } from './helpers/lockedLiveTrade'
import type { StoredTrade } from '../src/types'

const reload = (stored: StoredTrade) => healStoredTrade(JSON.parse(JSON.stringify(stored)) as StoredTrade)
const CASES = [
  ['cancel request', 'trade.cancel_request', { note: 'Wrong size' }, 'cancelRequest'],
  ['split request', 'trade.split_propose', { buyerSats: 15_000, sellerSats: 15_000 }, 'splitRequest'],
] as const

describe.each(CASES)('%s, then chat from the same person', (_, type, body, field) => {
  it('stays open on both devices, and after a reload', async () => {
    const t = await lockedLiveTrade()
    let buyer = t.stored('buyer')
    let seller = t.stored('seller')
    for (const [kind, content] of [[type, body], ['trade.chat', { text: 'Please approve my request.', msgId: 'm1' }], ['trade.chat', { text: 'Thanks.', msgId: 'm2' }]] as const) {
      const sent = applyLocalAction(buyer, t.buyer, 'buyer', kind, content)
      buyer = sent.stored
      const e = sent.event
      seller = applyVerifiedEvent(seller, verifyTradeEvent({ rumorId: e.rumorId, authorTradePubkey: e.authorTradePubkey, createdAt: e.createdAt, payload: e.envelope })!, t.seller).stored
    }
    const open = { buyer: Boolean(buyer.trade[field]), seller: Boolean(seller.trade[field]), buyerAfterReload: Boolean(reload(buyer).trade[field]), sellerAfterReload: Boolean(reload(seller).trade[field]) }
    expect(open).toEqual({ buyer: true, seller: true, buyerAfterReload: true, sellerAfterReload: true })
  })
})

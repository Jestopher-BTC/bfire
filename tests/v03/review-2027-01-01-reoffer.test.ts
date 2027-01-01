/** Review 2027-01-01: stale or reversed re-offer agreement must not refund without a new seller tap. */
import { beforeAll, describe, expect, it, vi } from 'vitest'
import { REOFFER_ASK, REOFFER_EXPIRE_SEC } from '../../src/protocol/v03/reoffer'
import { createTradeRumor, wrapTradeRumor } from '../../src/protocol/v03/transport'
import { sellerAgreedReoffer } from '../../src/components/v03/reofferView'
import { messageOf } from '../../src/state/v03/outbox'
import { Table } from './desks'
import { DEADLINE, NOW, makeWorld, type World } from './world'

vi.setConfig({ testTimeout: 90_000 })
let w: World
beforeAll(async () => { w = await makeWorld() })
const types = async (phone: Table['buyer']) => {
  const records = await phone.store.trades()
  return records.flatMap((record) => [...record.sent.map(messageOf), ...record.received].map((message) => message.type))
}

describe('review: re-offer agreement expiry, decline, and terms', () => {
  it('H1: a buyer agrees days after an unanswered ask, and the trade stays locked', async () => {
    const t = new Table(w)
    const id = await t.lock()
    await t.seller.desk.askReoffer(id, 120_000)
    await t.run(async () => (await types(t.buyer)).includes(REOFFER_ASK))
    t.now += 3 * 86_400
    await t.seller.desk.tick()
    await t.buyer.desk.tick()
    expect((await t.seller.view()).trade.state).toBe('locked')
    await expect(t.buyer.desk.agreeReoffer(id)).rejects.toThrow(/no re-offer request/)
    const buyerRecord = (await t.buyer.store.trade(id))!
    const ask = buyerRecord.received.find((m) => m.type === REOFFER_ASK)!
    const secret = t.buyer.keys.secret(buyerRecord.tradeKeyName)
    const rumor = createTradeRumor({
      secret, recipient: buyerRecord.peer, createdAt: t.now, type: 'reoffer/1/agree',
      trade: id, re: ask.id, body: { price: 120_000 }, network: 'mutinynet',
    })
    await t.seller.desk.receive(wrapTradeRumor({ rumor, secret, recipient: buyerRecord.peer, keepUntil: NOW + 86_400, now: t.now }))
    await t.seller.desk.tick()
    await t.seller.desk.work(id)
    expect(await types(t.seller)).not.toContain('propose')
    expect((await t.seller.view()).trade.state).toBe('locked')
    expect((await t.buyer.view()).trade.state).toBe('locked')
  })

  it('H1: after a timely agree, the seller must tap before the refund is proposed', async () => {
    const t = new Table(w)
    const id = await t.lock()
    await t.seller.desk.askReoffer(id, 120_000)
    await t.run(async () => (await types(t.buyer)).includes(REOFFER_ASK))
    await t.buyer.desk.agreeReoffer(id)
    await t.run(async () => (await types(t.seller)).includes('reoffer/1/agree'))
    await t.seller.desk.tick()
    await t.buyer.desk.tick()
    expect(await types(t.seller)).not.toContain('propose')
    expect((await t.seller.view()).trade.state).toBe('locked')
    await t.seller.desk.sendReofferRefund(id)
    await t.run(t.both('settled'))
    expect(t.balances()).toEqual([160_000, 100_000])
  })

  it('H1: the seller can withdraw an open ask', async () => {
    const t = new Table(w)
    const id = await t.lock()
    await t.seller.desk.askReoffer(id, 120_000)
    await t.run(async () => (await types(t.buyer)).includes(REOFFER_ASK))
    await t.seller.desk.withdrawReoffer(id)
    await t.run(async () => (await types(t.buyer)).includes('reoffer/1/withdraw'))
    await expect(t.buyer.desk.agreeReoffer(id)).rejects.toThrow(/no re-offer request/)
    expect((await t.seller.view()).trade.state).toBe('locked')
  })

  it('H1: an ask is bound to the live terms hash, so a later amendment voids it', async () => {
    const t = new Table(w)
    const id = await t.lock()
    await t.seller.desk.askReoffer(id, 120_000)
    await t.run(async () => (await types(t.buyer)).includes(REOFFER_ASK))
    const view = await t.seller.view()
    const deadline = view.trade.profile.deadline(view.trade.agreement!)
    await t.seller.desk.propose(id, { amend: { params: { deadline: deadline + 86_400 } } })
    await t.run(async () => (await t.buyer.view()).trade.proposals.length > 0)
    const proposal = (await t.buyer.view()).trade.proposals[0]!
    await t.buyer.desk.approve(id, proposal.id)
    await t.run(async () => (await t.seller.view()).trade.agreement?.params.deadline === deadline + 86_400)
    await expect(t.buyer.desk.agreeReoffer(id)).rejects.toThrow(/no re-offer request/)
    expect((await t.seller.view()).trade.state).toBe('locked')
  })

  it('H2: after declining, a back-dated agree to the same ask does not refund', async () => {
    const t = new Table(w)
    const id = await t.lock()
    await t.seller.desk.askReoffer(id, 120_000)
    await t.run(async () => (await types(t.buyer)).includes(REOFFER_ASK))
    await t.buyer.desk.declineReoffer(id)
    await t.run(async () => (await types(t.seller)).includes('reoffer/1/decline'))
    await t.seller.desk.work(id)
    expect((await t.seller.view()).trade.state).toBe('locked')
    const buyerRecord = (await t.buyer.store.trade(id))!
    const ask = buyerRecord.received.find((m) => m.type === REOFFER_ASK)!
    const decline = buyerRecord.sent.map(messageOf).find((m) => m.type === 'reoffer/1/decline')!
    const secret = t.buyer.keys.secret(buyerRecord.tradeKeyName)
    const rumor = createTradeRumor({
      secret, recipient: buyerRecord.peer, createdAt: decline.createdAt - 1, type: 'reoffer/1/agree',
      trade: id, re: ask.id, body: { price: 120_000 }, network: 'mutinynet',
    })
    await t.seller.desk.receive(wrapTradeRumor({ rumor, secret, recipient: buyerRecord.peer, keepUntil: NOW + 86_400, now: t.now }))
    await t.seller.desk.tick()
    await t.seller.desk.work(id)
    expect(await types(t.seller)).not.toContain('propose')
    expect((await t.buyer.view()).trade.proposals).toEqual([])
    expect((await t.seller.view()).trade.state).toBe('locked')
  })

  it('H2: only the latest ask is agreeable; an older ask is void', async () => {
    const t = new Table(w)
    const id = await t.lock()
    await t.seller.desk.askReoffer(id, 120_000)
    await t.run(async () => (await types(t.buyer)).includes(REOFFER_ASK))
    await t.buyer.desk.declineReoffer(id)
    await t.run(async () => (await types(t.seller)).includes('reoffer/1/decline'))
    await t.seller.desk.askReoffer(id, 130_000)
    await t.run(async () => (await t.buyer.store.trade(id))!.received.filter((m) => m.type === REOFFER_ASK).length === 2)
    const buyerRecord = (await t.buyer.store.trade(id))!
    const asks = buyerRecord.received.filter((m) => m.type === REOFFER_ASK)
    const older = asks[0]!
    const secret = t.buyer.keys.secret(buyerRecord.tradeKeyName)
    const rumor = createTradeRumor({
      secret, recipient: buyerRecord.peer, createdAt: t.now, type: 'reoffer/1/agree',
      trade: id, re: older.id, body: { price: 120_000 }, network: 'mutinynet',
    })
    await t.seller.desk.receive(wrapTradeRumor({ rumor, secret, recipient: buyerRecord.peer, keepUntil: NOW + 86_400, now: t.now }))
    await t.seller.desk.tick()
    expect(await types(t.seller)).not.toContain('propose')
    expect((await t.seller.view()).trade.state).toBe('locked')
  })

  it('L3: the agreed re-offer notice checks deposits and deadline', async () => {
    const t = new Table(w)
    const id = await t.lock()
    await t.seller.desk.askReoffer(id, 120_000)
    await t.run(async () => (await types(t.buyer)).includes(REOFFER_ASK))
    await t.buyer.desk.agreeReoffer(id)
    await t.run(async () => (await types(t.seller)).includes('reoffer/1/agree'))
    await t.seller.desk.sendReofferRefund(id)
    await t.run(t.both('settled'))

    t.mint(w.buyer, 20_000, 'b2')
    const same = await t.buyer.desk.offer(t.listing, { ...t.terms(), price: 120_000 }, id)
    await t.run(async () => (await t.seller.desk.get(same))?.trade.state === 'offered')
    expect(sellerAgreedReoffer(await t.seller.desk.list(), (await t.seller.desk.get(same))!, t.now)).toBe(120_000)

    t.mint(w.buyer, 20_000, 'b3')
    const depositOffer = await t.buyer.desk.offer(t.listing, {
      ...t.terms(), price: 120_000, params: { ...t.terms().params, buyerDeposit: 40_000 },
    }, id)
    await t.run(async () => (await t.seller.desk.get(depositOffer))?.trade.state === 'offered')
    expect(sellerAgreedReoffer(await t.seller.desk.list(), (await t.seller.desk.get(depositOffer))!, t.now)).toBeNull()

    t.mint(w.buyer, 20_000, 'b4')
    const deadlineOffer = await t.buyer.desk.offer(t.listing, {
      ...t.terms(), price: 120_000, params: { ...t.terms().params, deadline: DEADLINE + 86_400 },
    }, id)
    await t.run(async () => (await t.seller.desk.get(deadlineOffer))?.trade.state === 'offered')
    expect(sellerAgreedReoffer(await t.seller.desk.list(), (await t.seller.desk.get(deadlineOffer))!, t.now)).toBeNull()
  })

  it('old-peer: an ask without expiry or terms needs the seller tap and does not auto-refund', async () => {
    const t = new Table(w)
    const id = await t.lock()
    await t.seller.desk.send(id, REOFFER_ASK, { price: 120_000 })
    await t.run(async () => (await types(t.buyer)).includes(REOFFER_ASK))
    await t.buyer.desk.agreeReoffer(id)
    await t.run(async () => (await t.seller.store.trade(id))!.received.some((message) => message.type === 'reoffer/1/agree'))
    await t.seller.desk.tick()
    await t.buyer.desk.tick()
    expect(await types(t.seller)).not.toContain('propose')
    expect((await t.seller.view()).trade.state).toBe('locked')
    await t.seller.desk.sendReofferRefund(id)
    await t.run(async () => (await t.buyer.view()).trade.proposals.length > 0)
    const proposal = (await t.buyer.view()).trade.proposals[0]!
    expect(proposal.from).toBe('seller')
    await t.buyer.desk.work(id)
    expect((await t.buyer.view()).trade.proposals[0]?.approved).toBe(false)
    await t.buyer.desk.approve(id, proposal.id)
    await t.run(t.both('settled'))
    expect(t.balances()).toEqual([160_000, 100_000])
    expect(REOFFER_EXPIRE_SEC).toBe(24 * 60 * 60)
  })
})

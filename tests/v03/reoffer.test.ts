/** Refund and re-offer: handshake first, then a normal refund. Old clients ignore the request. */
import { beforeAll, describe, expect, it, vi } from 'vitest'
import { bondEscrow1 } from '../../src/ark/bondEscrow1/terms'
import { maySignWithoutAsking } from '../../src/protocol/v03/consent'
import { REOFFER_ASK, REOFFER_WARNING, isReofferRefund } from '../../src/protocol/v03/reoffer'
import { createTradeRumor, wrapTradeRumor } from '../../src/protocol/v03/transport'
import { buyerReofferPrefill, sellerAgreedReoffer } from '../../src/components/v03/reofferView'
import { messageOf } from '../../src/state/v03/outbox'
import { Table } from './desks'
import { NOW, makeWorld, type World } from './world'

// Real desks are slow on a busy test machine.
vi.setConfig({ testTimeout: 60_000 })

let w: World
beforeAll(async () => { w = await makeWorld() })

const types = async (phone: Table['buyer']) => {
  const records = await phone.store.trades()
  return records.flatMap((record) => [...record.sent.map(messageOf), ...record.received].map((message) => message.type))
}

const lockedId = async (t: Table) => {
  const id = await t.lock()
  expect(await t.buyer.state()).toBe('locked')
  return id
}

describe('refund and re-offer handshake', () => {
  it('does not propose a refund until the buyer agrees', async () => {
    const t = new Table(w)
    const id = await lockedId(t)
    await t.seller.desk.askReoffer(id, 120_000)
    await t.run(async () => (await types(t.buyer)).includes(REOFFER_ASK))
    expect(await types(t.seller)).not.toContain('propose')
    expect(await types(t.buyer)).not.toContain('propose')
    expect((await t.buyer.view()).trade.state).toBe('locked')
    expect((await t.buyer.view()).trade.proposals).toEqual([])
  })

  it('keeps the trade locked when the buyer declines', async () => {
    const t = new Table(w)
    const id = await lockedId(t)
    await t.seller.desk.askReoffer(id, 120_000)
    await t.run(async () => (await types(t.buyer)).includes(REOFFER_ASK))
    await t.buyer.desk.declineReoffer(id)
    await t.run(async () => (await types(t.seller)).includes('reoffer/1/decline'))
    await t.seller.desk.work(id)
    expect((await t.buyer.view()).trade.state).toBe('locked')
    expect((await t.seller.view()).trade.state).toBe('locked')
    expect((await t.buyer.view()).trade.proposals).toEqual([])
    expect(await types(t.seller)).not.toContain('propose')
  })

  it('does not auto-sign a tagged re-offer refund without the buyer\'s recorded agreement', async () => {
    const t = new Table(w)
    const id = await lockedId(t)
    const view0 = await t.buyer.view()
    const refund = bondEscrow1.refund(view0.trade.agreement!)
    const sellerRecord = (await t.seller.store.trade(id))!
    const rumor = createTradeRumor({
      secret: t.seller.keys.secret(sellerRecord.tradeKeyName),
      recipient: view0.trade.offer.buyer.key,
      createdAt: t.now + 1,
      type: 'propose',
      trade: id,
      re: view0.trade.baseId!,
      body: { allocation: refund, reoffer: { price: 120_000 } },
      network: 'mutinynet',
    })
    await t.buyer.desk.receive(wrapTradeRumor({
      rumor, secret: t.seller.keys.secret(sellerRecord.tradeKeyName), recipient: view0.trade.offer.buyer.key, keepUntil: NOW + 86_400, now: t.now,
    }))
    const view = await t.buyer.view()
    const proposal = view.trade.proposals[0]!
    expect(isReofferRefund(proposal)).toBe(true)
    expect(maySignWithoutAsking({
      trade: view.trade, proposal, role: 'buyer', live: { now: NOW, fundsExpireAt: NOW + 1_000_000 },
    })).toBe(true)
    await t.buyer.desk.work(id)
    expect((await t.buyer.view()).trade.proposals[0]?.approved).toBe(false)
    expect(await types(t.buyer)).not.toContain('approve')
    expect((await t.buyer.view()).trade.state).toBe('locked')
  })

  it('lets an old client ignore the request so nothing moves', async () => {
    const t = new Table(w)
    const id = await lockedId(t)
    await t.seller.desk.askReoffer(id, 120_000)
    await t.run(async () => (await t.buyer.store.trade(id))!.received.some((message) => message.type === REOFFER_ASK))
    // An old buyer stores unknown extension messages and never answers them.
    t.now += 11 * 60
    await t.buyer.desk.tick()
    await t.seller.desk.tick()
    expect(await types(t.buyer)).not.toContain('reoffer/1/agree')
    expect(await types(t.seller)).not.toContain('propose')
    expect((await t.buyer.view()).trade.state).toBe('locked')
    expect((await t.seller.view()).record.place.kind).toBe('locked')
  })

  it('refunds after agreement, pre-fills the new offer, and matches only that offer', async () => {
    const t = new Table(w)
    const id = await lockedId(t)
    await t.seller.desk.askReoffer(id, 120_000)
    await t.run(async () => (await types(t.buyer)).includes(REOFFER_ASK))
    await t.buyer.desk.agreeReoffer(id)
    await t.run(async () => (await types(t.seller)).includes('reoffer/1/agree'))
    expect(await types(t.seller)).not.toContain('propose')
    expect((await t.seller.view()).trade.state).toBe('locked')
    await t.seller.desk.sendReofferRefund(id)
    await t.run(t.both('settled'))
    expect(t.balances()).toEqual([160_000, 100_000])
    const buyerTrades = await t.buyer.desk.list()
    const prefill = buyerReofferPrefill(buyerTrades, { pubkey: t.listing.pubkey, d: 'bitaxe' })
    expect(prefill).toEqual({ price: 120_000, fromTrade: id })

    t.mint(w.buyer, 20_000, 'b2')
    const next = await t.buyer.desk.offer(t.listing, { ...t.terms(), price: 120_000 }, prefill!.fromTrade)
    await t.run(async () => (await t.seller.desk.get(next))?.trade.state === 'offered')
    const sellerTrades = await t.seller.desk.list()
    const incoming = (await t.seller.desk.get(next))!
    expect(sellerAgreedReoffer(sellerTrades, incoming, t.now)).toBe(120_000)

    const other = await t.buyer.desk.offer(t.listing, { ...t.terms(), price: 120_000 })
    await t.run(async () => (await t.seller.desk.get(other))?.trade.state === 'offered')
    expect(sellerAgreedReoffer(await t.seller.desk.list(), (await t.seller.desk.get(other))!, t.now)).toBeNull()
  })

  it('still auto co-signs a normal full refund', async () => {
    const t = new Table(w)
    const id = await lockedId(t)
    const refund = bondEscrow1.refund((await t.buyer.view()).trade.agreement!)
    await t.seller.desk.propose(id, { allocation: refund })
    await t.run(t.both('settled'))
    expect(t.balances()).toEqual([160_000, 100_000])
    expect(REOFFER_WARNING).toMatch(/do not ship anything yet/)
  })
})

/** Desk wiring for a buyer top-up: capability, signing order, and the old escrow if a top-up stops. */
import { beforeAll, describe, expect, it } from 'vitest'
import { TOP_UP_UPDATE_REQUIRED } from '../../src/protocol/v03/caps'
import { TOP_UP_WINDOW_SEC } from '../../src/ark/bondEscrow1/transactions'
import { bondParams } from '../../src/ark/bondEscrow1/terms'
import { Table, type Phone } from './desks'
import { makeWorld, type World } from './world'

let w: World
beforeAll(async () => { w = await makeWorld() })

const proposals = async (phone: Phone) => (await phone.view()).trade.proposals
const price = async (phone: Phone) => (await phone.view()).trade.agreement?.price
const supported = async (phone: Phone) => (await phone.view()).topUpSupported === true

async function lockedWithFunds(t: Table) {
  t.mint(w.buyer, 40_000, 'b2')
  const id = await t.lock()
  await t.run(async () => (await supported(t.buyer)) && (await supported(t.seller)))
  return id
}

describe('buyer top-up on the desk', () => {
  it('advertises topUp after the lock, then tops up and releases', async () => {
    const t = new Table(w)
    const id = await lockedWithFunds(t)
    expect((await t.buyer.view()).topUpSupported).toBe(true)
    await t.buyer.desk.propose(id, { amend: { price: 120_000, topUp: 20_000 } })
    await t.run(async () => (await proposals(t.seller)).some((item) => item.action.kind === 'amend' && item.action.topUp === 20_000))
    const proposal = (await proposals(t.seller)).find((item) => item.action.kind === 'amend' && item.action.topUp)!
    await t.seller.desk.approve(id, proposal.id)
    await t.run(async () => (await proposals(t.buyer))[0]?.approved === true)
    expect(await price(t.buyer)).toBe(100_000)
    expect(await t.buyer.state()).toBe('locked')
    await t.buyer.desk.completeTopUp(id, proposal.id)
    await t.run(async () => (await price(t.buyer)) === 120_000 && (await price(t.seller)) === 120_000)
    await t.buyer.desk.release(id)
    await t.run(t.both('settled'))
    expect(t.balances()).toEqual([80_000, 220_000])
  }, 60_000)

  it('lets the seller propose a top-up, then the buyer completes it', async () => {
    const t = new Table(w)
    const id = await lockedWithFunds(t)
    await t.seller.desk.propose(id, { amend: { price: 110_000, topUp: 10_000 } })
    await t.run(async () => (await proposals(t.buyer)).some((item) => item.action.kind === 'amend' && item.action.topUp === 10_000))
    const proposal = (await proposals(t.buyer)).find((item) => item.action.kind === 'amend' && item.action.topUp)!
    await t.buyer.desk.approve(id, proposal.id)
    await t.run(async () => (await t.buyer.view()).record.received.some((message) => (
      message.type === 'lock' && (message.body.contract as { step?: string; tx?: string }).step === 'topup-sign' && Boolean((message.body.contract as { tx?: string }).tx)
    )))
    expect(await price(t.buyer)).toBe(100_000)
    await t.buyer.desk.completeTopUp(id, proposal.id)
    await t.run(async () => (await price(t.buyer)) === 110_000 && (await price(t.seller)) === 110_000)
  }, 60_000)

  it('does not complete a top-up until the buyer taps, and a cancel leaves the old escrow locked', async () => {
    const t = new Table(w)
    const id = await lockedWithFunds(t)
    await t.buyer.desk.propose(id, { amend: { price: 120_000, topUp: 20_000 } })
    await t.run(async () => (await proposals(t.seller)).length > 0)
    const proposal = (await proposals(t.seller))[0]!
    await t.seller.desk.approve(id, proposal.id)
    await t.run(async () => (await proposals(t.buyer))[0]?.approved === true)
    await t.run(async () => (await price(t.buyer)) === 100_000, { rounds: 8 })
    expect(await t.buyer.state()).toBe('locked')
    await t.buyer.desk.withdrawTopUp(id, proposal.id)
    await t.run(async () => (await t.buyer.state()) === 'locked' && (await price(t.buyer)) === 100_000, { rounds: 10 })
    expect(await price(t.seller)).toBe(100_000)
  }, 60_000)

  it('refuses a top-up when the other app has not advertised support', async () => {
    const t = new Table(w)
    t.mint(w.buyer, 40_000, 'b2')
    const id = await t.lock()
    const view = await t.buyer.view()
    view.record.received = view.record.received.filter((message) => {
      const caps = (message.body.contract as { caps?: string[] } | undefined)?.caps
      return !caps?.includes('topUp')
    })
    await t.buyer.store.saveTrade(view.record)
    expect((await t.buyer.desk.get(id))?.topUpSupported).toBe(false)
    await expect(t.buyer.desk.propose(id, { amend: { price: 120_000, topUp: 20_000 } })).rejects.toThrow(TOP_UP_UPDATE_REQUIRED)
    expect(await price(t.buyer)).toBe(100_000)
  }, 60_000)

  it('still amends, releases and refunds a trade that never tops up', async () => {
    const t = new Table(w)
    const id = await t.lock()
    await t.seller.desk.propose(id, { amend: { price: 105_000, params: { buyerDeposit: 45_000 } } })
    await t.run(async () => (await proposals(t.buyer)).length > 0)
    await t.buyer.desk.approve(id, (await proposals(t.buyer))[0]!.id)
    await t.run(async () => (await price(t.buyer)) === 105_000 && (await price(t.seller)) === 105_000)
    await t.buyer.desk.propose(id, { allocation: { buyer: 150_000, seller: 100_000 } })
    await t.run(async () => (await proposals(t.seller)).some((item) => item.action.kind === 'settle'))
    await t.seller.desk.approve(id, (await proposals(t.seller)).find((item) => item.action.kind === 'settle')!.id)
    await t.run(t.both('settled'))
    expect(t.balances()).toEqual([160_000, 100_000])
  }, 60_000)

  it('refuses to complete a top-up after the seller rejects it', async () => {
    const t = new Table(w)
    const id = await lockedWithFunds(t)
    await t.buyer.desk.propose(id, { amend: { price: 120_000, topUp: 20_000 } })
    await t.run(async () => (await proposals(t.seller)).length > 0)
    const proposal = (await proposals(t.seller))[0]!
    await t.seller.desk.approve(id, proposal.id)
    await t.run(async () => (await proposals(t.buyer))[0]?.approved === true)
    await t.seller.desk.reject(id, proposal.id)
    await t.run(async () => (await proposals(t.buyer))[0]?.rejected === true)
    await expect(t.buyer.desk.completeTopUp(id, proposal.id)).rejects.toThrow('This proposal is not open')
    expect(await price(t.buyer)).toBe(100_000)
    expect(await t.buyer.state()).toBe('locked')
  }, 60_000)

  it('writes a 24-hour expiry on the seller top-up signature', async () => {
    const t = new Table(w)
    const id = await lockedWithFunds(t)
    await t.buyer.desk.propose(id, { amend: { price: 120_000, topUp: 20_000 } })
    await t.run(async () => (await proposals(t.seller)).length > 0)
    const proposal = (await proposals(t.seller))[0]!
    const signedAt = t.now
    await t.seller.desk.approve(id, proposal.id)
    await t.run(async () => (await proposals(t.buyer))[0]?.approved === true)
    const view = await t.buyer.view()
    const signed = view.record.received.find((message) => message.type === 'approve' && message.re === proposal.id)
    const expires = (signed?.body.contract as { expires?: number } | undefined)?.expires
    const deadline = bondParams(view.trade.agreement!).deadline
    expect(expires).toBe(Math.min(signedAt + TOP_UP_WINDOW_SEC, deadline))
  }, 60_000)

  it('lets the buyer finish a top-up more than 10 minutes after the seller signs', async () => {
    const t = new Table(w)
    const id = await lockedWithFunds(t)
    await t.buyer.desk.propose(id, { amend: { price: 120_000, topUp: 20_000 } })
    await t.run(async () => (await proposals(t.seller)).length > 0)
    const proposal = (await proposals(t.seller))[0]!
    await t.seller.desk.approve(id, proposal.id)
    await t.run(async () => (await proposals(t.buyer))[0]?.approved === true)
    t.now += 10 * 60 + 1
    await t.buyer.desk.completeTopUp(id, proposal.id)
    await t.run(async () => (await price(t.buyer)) === 120_000 && (await price(t.seller)) === 120_000)
  }, 60_000)

  it('refuses to complete a top-up after the 24-hour approval window', async () => {
    const t = new Table(w)
    const id = await lockedWithFunds(t)
    await t.buyer.desk.propose(id, { amend: { price: 120_000, topUp: 20_000 } })
    await t.run(async () => (await proposals(t.seller)).length > 0)
    const proposal = (await proposals(t.seller))[0]!
    await t.seller.desk.approve(id, proposal.id)
    await t.run(async () => (await proposals(t.buyer))[0]?.approved === true)
    t.now += TOP_UP_WINDOW_SEC
    await expect(t.buyer.desk.completeTopUp(id, proposal.id)).rejects.toThrow('The time to add money is over')
    expect(await price(t.buyer)).toBe(100_000)
  }, 60_000)

  it('lets a buyer finish a top-up signed by a peer that omits the expiry field', async () => {
    const t = new Table(w)
    const id = await lockedWithFunds(t)
    await t.buyer.desk.propose(id, { amend: { price: 120_000, topUp: 20_000 } })
    await t.run(async () => (await proposals(t.seller)).length > 0)
    const proposal = (await proposals(t.seller))[0]!
    await t.seller.desk.approve(id, proposal.id)
    await t.run(async () => (await proposals(t.buyer))[0]?.approved === true)
    const view = await t.buyer.view()
    for (const message of view.record.received) {
      const contract = message.body.contract as { expires?: number } | undefined
      if (contract && 'expires' in contract) delete contract.expires
    }
    await t.buyer.store.saveTrade(view.record)
    await t.buyer.desk.completeTopUp(id, proposal.id)
    await t.run(async () => (await price(t.buyer)) === 120_000 && (await price(t.seller)) === 120_000)
  }, 60_000)
})

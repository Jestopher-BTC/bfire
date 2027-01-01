/** Mutinynet regressions: amend re-lock status, reserved top-up coins, and re-offer retries after settle. */
import { beforeAll, describe, expect, it } from 'vitest'
import { viewerCopy, viewerStateOf } from '../../src/components/v03/words'
import { listingDifferences, readListingBond } from '../../src/components/v03/offerTerms'
import { due, messageOf } from '../../src/state/v03/outbox'
import { BOND_ESCROW_1 } from '../../src/ark/bondEscrow1/terms'
import { Table, type Phone } from './desks'
import { makeWorld, type World } from './world'

let w: World
beforeAll(async () => { w = await makeWorld() })

const proposals = async (phone: Phone) => (await phone.view()).trade.proposals
const price = async (phone: Phone) => (await phone.view()).trade.agreement?.price
const supported = async (phone: Phone) => (await phone.view()).topUpSupported === true
const statusOf = async (phone: Phone) => {
  const view = await phone.view()
  return viewerCopy(view.record.role, viewerStateOf(view)).status
}

async function lockedWithFunds(t: Table) {
  t.mint(w.buyer, 40_000, 'b2')
  const id = await t.lock()
  await t.run(async () => (await supported(t.buyer)) && (await supported(t.seller)))
  return id
}

describe('amend then re-lock', () => {
  it('returns to the normal locked status after a plain price amend', async () => {
    const t = new Table(w)
    const id = await t.lock()
    expect(await statusOf(t.buyer)).toBe('The money is locked. Get the item and check it')
    await t.seller.desk.propose(id, { amend: { price: 105_000, params: { buyerDeposit: 45_000 } } })
    await t.run(async () => (await proposals(t.buyer)).length > 0)
    expect(await statusOf(t.buyer)).toBe('The seller asks for a change')
    await t.buyer.desk.approve(id, (await proposals(t.buyer))[0]!.id)
    await t.run(async () => (await price(t.buyer)) === 105_000 && (await price(t.seller)) === 105_000)
    expect((await t.buyer.view()).trade.proposals).toEqual([])
    expect((await t.seller.view()).trade.proposals).toEqual([])
    expect(await statusOf(t.buyer)).toBe('The money is locked. Get the item and check it')
    expect(await statusOf(t.seller)).toBe('The money is locked. Get the item to the buyer')
  }, 60_000)
})

describe('pending top-up funds', () => {
  it('refuses a second top-up and names reserved coins when free funds are short', async () => {
    const t = new Table(w)
    const id = await lockedWithFunds(t)
    await t.buyer.desk.propose(id, { amend: { price: 150_000, topUp: 50_000 } })
    await t.run(async () => (await proposals(t.seller)).some((item) => item.action.kind === 'amend' && item.action.topUp === 50_000))
    await expect(t.buyer.desk.previewTopUp(id, 2_000)).rejects.toThrow('Finish or cancel the pending top-up first')
    await expect(t.buyer.desk.propose(id, { amend: { price: 102_000, topUp: 2_000 } })).rejects.toThrow('Finish or cancel the pending top-up first')
    await t.buyer.desk.reject(id, (await proposals(t.buyer))[0]!.id)
    await t.run(async () => (await proposals(t.buyer)).every((item) => item.rejected))
    await expect(t.buyer.desk.previewTopUp(id, 2_000)).rejects.toThrow(/reserved/)
  }, 60_000)
})

describe('re-offer retries after settle', () => {
  it('stops sending agree after the refund settles, including later ticks', async () => {
    const t = new Table(w)
    const id = await t.lock()
    await t.seller.desk.askReoffer(id, 120_000)
    await t.run(async () => (await t.buyer.store.trade(id))!.received.some((message) => message.type === 'reoffer/1/ask'))
    await t.buyer.desk.agreeReoffer(id)
    await t.run(async () => (await t.seller.store.trade(id))!.received.some((message) => message.type === 'reoffer/1/agree'))
    await t.seller.desk.sendReofferRefund(id)
    await t.run(t.both('settled'))
    const record = (await t.buyer.store.trade(id))!
    const agree = record.sent.find((sent) => messageOf(sent).type === 'reoffer/1/agree')
    expect(agree).toBeTruthy()
    const tries = agree!.tries
    const published = t.published.length
    const trade = (await t.buyer.view()).trade
    expect(due(record, trade, t.now + 86_400).waiting.map(messageOf).map((message) => message.type)).not.toContain('reoffer/1/agree')
    t.now += 12 * 60 * 60
    await t.buyer.desk.tick()
    await t.seller.desk.tick()
    t.buyer.restart()
    await t.buyer.desk.tick()
    const after = (await t.buyer.store.trade(id))!
    expect(after.sent.find((sent) => messageOf(sent).type === 'reoffer/1/agree')!.tries).toBe(tries)
    expect(t.published.length).toBe(published)
  }, 60_000)
})

describe('listing price notice', () => {
  it('compares the current agreed price and is unused once the caller hides a locked trade', () => {
    const listing = readListingBond({
      network: 'mutinynet',
      operator: w.params.operator,
      buyerDeposit: 50_000,
      sellerDeposit: 100_000,
      window: 1_000_000,
      fallback: w.params.fallback,
    })!
    expect(listingDifferences(listing, { price: 41_000, params: { buyerDeposit: 50_000, sellerDeposit: 100_000 } }, 40_694)).toEqual([
      'The offer price is 41000 sats. The listing asks 40694 sats.',
    ])
    expect(listingDifferences(listing, { price: 60_000, params: { buyerDeposit: 21_694, sellerDeposit: 100_000 } }, 40_694)[0]).toBe(
      'The offer price is 60000 sats. The listing asks 40694 sats.',
    )
    expect(BOND_ESCROW_1).toBeTruthy()
  })
})

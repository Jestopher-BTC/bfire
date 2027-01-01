/**
 * A restored device must explain a payout from its own copies.
 * Bug: a seller restored from seed + copies walks the contract before the buyer's messages arrive from relays.
 * When the BUYER proposed the top-up, no amendment candidate exists (desk.ts follow → amendments), so
 * classifySpend returns 'unknown' and the trade shows "BFire cannot explain where the money went" at the old price.
 * Seen live on test.bfire.org, trade e1fe758a, 1 Jan 2027 01:04–01:15 PT (restored device 9135bf).
 */
import { beforeAll, describe, expect, it } from 'vitest'
import { Table, type Phone } from './desks'
import { makeWorld, type World } from './world'

let w: World
beforeAll(async () => { w = await makeWorld() })
const proposals = async (phone: Phone) => (await phone.view()).trade.proposals
const price = async (phone: Phone) => (await phone.view()).trade.agreement?.price
const supported = async (phone: Phone) => (await phone.view()).topUpSupported === true

/** Lock 100,000, top up 20,000 (asked by `by`), then the buyer releases. Both devices end settled at 120,000. */
async function toppedUpAndReleased(by: 'buyer' | 'seller') {
  const t = new Table(w)
  t.mint(w.buyer, 40_000, 'b2')
  const id = await t.lock()
  await t.run(async () => (await supported(t.buyer)) && (await supported(t.seller)))
  const asker = by === 'buyer' ? t.buyer : t.seller
  const answerer = by === 'buyer' ? t.seller : t.buyer
  await asker.desk.propose(id, { amend: { price: 120_000, topUp: 20_000 } })
  await t.run(async () => (await proposals(answerer)).some((item) => item.action.kind === 'amend' && item.action.topUp === 20_000))
  const proposal = (await proposals(answerer)).find((item) => item.action.kind === 'amend' && item.action.topUp)!
  await answerer.desk.approve(id, proposal.id)
  if (by === 'buyer') await t.run(async () => (await proposals(t.buyer))[0]?.approved === true)
  else await t.run(async () => (await t.buyer.view()).record.received.some((m) => m.type === 'lock' && (m.body.contract as { step?: string; tx?: string }).step === 'topup-sign' && Boolean((m.body.contract as { tx?: string }).tx)))
  await t.buyer.desk.completeTopUp(id, proposal.id)
  await t.run(async () => (await price(t.buyer)) === 120_000 && (await price(t.seller)) === 120_000)
  await t.buyer.desk.release(id)
  await t.run(t.both('settled'))
  return { t, id }
}

/** Restore the seller from the seed with no backup file, and read ONLY its own copies (no peer wraps yet). */
async function restoreSellerFromCopiesOnly(t: Table, id: string) {
  const phone = t.seller
  phone.store.text.clear()
  phone.restart()
  await phone.desk.restore([], [])
  const copyInbox = new Set((await phone.desk.inboxes()).map(({ key }) => key)) // only the copy key while nothing is restored
  for (const wrap of t.published) if (copyInbox.has(wrap.tags[0]![1]!)) await phone.desk.receive(wrap)
  await phone.desk.tick().catch(() => {})
  return (await phone.desk.get(id))!
}

describe('restore after a top-up proposed by the other trader', () => {
  it('control: seller-asked top-up, the restored seller explains the payout from its copies', async () => {
    const { t, id } = await toppedUpAndReleased('seller')
    const view = await restoreSellerFromCopiesOnly(t, id)
    expect(view.record.received.some((m) => m.type === 'offer')).toBe(true)
    expect(view.record.place.kind).toBe('settled')
    expect(view.trade.agreement?.price).toBe(120_000)
  }, 120_000)

  it('BUG: buyer-started top-up, the restored seller must not call the payout unknown', async () => {
    const { t, id } = await toppedUpAndReleased('buyer')
    const view = await restoreSellerFromCopiesOnly(t, id)
    // Copies now carry the buyer's propose, so the restored seller can explain the top-up with no peer wrap.
    expect(view.record.received.some((m) => m.type === 'propose')).toBe(true)
    // On main: place is 'unknown' and agreement is null (the list falls back to the pre-top-up price).
    expect(view.record.place.kind).not.toBe('unknown')
    expect(view.record.place.kind).toBe('settled')
    expect(view.trade.agreement?.price).toBe(120_000)
  }, 120_000)
})

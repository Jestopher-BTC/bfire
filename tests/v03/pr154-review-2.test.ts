/**
 * Grok's second review of bfire#154 (trade store, package 4) at 83a38e8.
 * Test 1 still checks the seller offer rules. The decoy tests cover a synthetic coin and a real second payment.
 * Run: npx vitest run tests/v03/pr154-review-2.test.ts
 */
import { beforeAll, describe, expect, it } from 'vitest'
import { buildBondContract } from '../../src/ark/bondEscrow1/contract'
import { combineSignatures, signFor } from '../../src/ark/bondEscrow1/transactions'
import { buildUnsignedOffchainTx, serverUnrollFromInfo } from '../../src/ark/offchain'
import { bytesToHex } from '../../src/lib/bytes'
import { createTradeRumor, wrapTradeRumor } from '../../src/protocol/v03/transport'
import { exportBackup, openBackup } from '../../src/state/v03/backup'
import { Table, type Phone } from './desks'
import { DEADLINE, NOW, makeWorld, type World } from './world'

let w: World
beforeAll(async () => { w = await makeWorld() })

/** An offer that a stranger builds by hand, without the buyer app and its checks. */
function rawOffer(t: Table, expires: number, now: number) {
  const recipient = t.seller.desk.listingKey('bitaxe')
  const body = {
    listing: { id: t.listing.id, address: `30402:${t.listing.pubkey}:bitaxe` }, price: 100_000, contract: 'bond-escrow-arkade/1',
    params: { ...w.params, deadline: DEADLINE }, buyer: { key: w.stranger.tradeKey, contract: { key: w.stranger.contractKey, payout: w.stranger.payout } },
    ext: {}, expires, relays: ['wss://buyer.example.com'],
  }
  const rumor = createTradeRumor({ secret: w.stranger.tradeSecret, recipient, createdAt: now, type: 'offer', body })
  return wrapTradeRumor({ rumor, secret: w.stranger.tradeSecret, recipient, keepUntil: expires, now })
}

async function restore(phone: Phone, file: { trades: Parameters<Phone['desk']['restore']>[0]; listings: Parameters<Phone['desk']['restore']>[1] }, published: Table['published']) {
  phone.store.text.clear()
  phone.restart()
  await phone.desk.restore(file.trades, file.listings)
  const copy = phone.keys.publicKey('copy')
  for (const wrap of published) if (wrap.tags[0]![1] === copy) await phone.desk.receive(wrap)
  for (const wrap of published) if (wrap.tags[0]![1] !== copy) await phone.desk.receive(wrap)
}

describe('G2 at the seller, with a hand-made offer', () => {
  it('drops an offer that expires after the listing, and an offer for a listing that is over', async () => {
    const t = new Table(w)
    await t.seller.desk.addListing(t.listing)
    expect(await t.seller.desk.receive(rawOffer(t, NOW + 365 * 86_400, NOW))).toBeNull()
    expect(await t.seller.desk.receive(rawOffer(t, NOW + 86_400, NOW)), 'control: a valid hand-made offer arrives').not.toBeNull()
    t.now = NOW + 11 * 86_400
    expect(await t.seller.desk.receive(rawOffer(t, t.now + 3_600, t.now))).toBeNull()
  })
})

describe('Restore: a second output of the full amount at the contract script', () => {
  it.each(['buyer', 'seller'] as const)('the restored %s can still release when a trader adds a synthetic decoy output', async (role) => {
    const t = new Table(w)
    const id = await t.start()
    await t.run(async () => (await t.seller.state()) === 'offered')
    await t.seller.desk.accept(id)
    for (const wrap of t.take(t.buyer)) await t.buyer.desk.receive(wrap)
    const phone = t[role]
    const file = await openBackup(await exportBackup(phone.store, phone.keys), phone.keys)
    await t.run(t.both('locked'))
    const { record } = await t.seller.view()
    const contract = buildBondContract(record.terms!)
    const decoy = { value: contract.total, script: bytesToHex(contract.pkScript) }
    t.operator.ledger.coins.set(`${'dd'.repeat(32)}:0`, decoy)
    t.operator.seen.set(`${'dd'.repeat(32)}:0`, decoy)
    await restore(phone, file, t.published)
    for (let i = 0; i < 20; i++) { for (const item of [t.buyer, t.seller]) await item.round(); t.now += 20 }
    const real = (await t.seller.view()).record.place
    const restored = (await phone.view()).record.place
    expect.soft(restored, 'the restored device follows the real lock, not the decoy').toEqual(real)
    await t.buyer.desk.release(id)
    for (let i = 0; i < 20; i++) { for (const item of [t.buyer, t.seller]) await item.round(); t.now += 20 }
    t.now = DEADLINE + 60
    for (let i = 0; i < 10; i++) { for (const item of [t.buyer, t.seller]) await item.round(); t.now += 20 }
    expect(t.operator.ledger.balance(w.fallback), 'the real lock does not go to the fallback').toBe(0)
  }, 60_000)

  it.each(['buyer', 'seller'] as const)('the restored %s follows the lock when a trader pays the contract again', async (role) => {
    const t = new Table(w)
    t.mint(w.seller, 250_000, 'd1')
    const id = await t.start()
    await t.run(async () => (await t.seller.state()) === 'offered')
    await t.seller.desk.accept(id)
    for (const wrap of t.take(t.buyer)) await t.buyer.desk.receive(wrap)
    const phone = t[role]
    const file = await openBackup(await exportBackup(phone.store, phone.keys), phone.keys)
    await t.run(t.both('locked'))
    const { record } = await t.seller.view()
    const contract = buildBondContract(record.terms!)
    const coin = w.coin(w.seller, 250_000, 'd1')
    const unsigned = buildUnsignedOffchainTx(
      [{ txid: coin.txid, vout: coin.vout, value: coin.value, tapLeafScript: coin.tapLeafScript, tapTree: coin.tapTree }],
      [{ script: contract.pkScript, amount: BigInt(contract.total) }],
      serverUnrollFromInfo(w.info, 'mutinynet'),
    )
    await t.operator.service().submit(combineSignatures(unsigned, [await signFor(unsigned, w.seller.identity, [0])]))
    await restore(phone, file, t.published)
    for (let i = 0; i < 20; i++) { for (const item of [t.buyer, t.seller]) await item.round(); t.now += 20 }
    expect((await phone.view()).record.place).toEqual((await t.seller.view()).record.place)
    await t.buyer.desk.release(id)
    await t.run(t.both('settled'))
    expect(t.operator.ledger.balance(w.fallback)).toBe(0)
  }, 60_000)
})

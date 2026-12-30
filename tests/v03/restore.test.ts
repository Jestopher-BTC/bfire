/** Complete restore from copies (package 4b, part 1). */
import { beforeAll, describe, expect, it } from 'vitest'
import { finalizeEvent, generateSecretKey } from 'nostr-tools/pure'
import { exportBackup, openBackup } from '../../src/state/v03/backup'
import { joinCopyFragments, openCopyWrap, wrapCopy } from '../../src/state/v03/copies'
import { contractKeyNameForOffer } from '../../src/state/v03/keys'
import { MAX_HELD_OFFERS, MAX_OPEN_OFFERS_PER_LISTING } from '../../src/state/v03/record'
import { Crash, Table, type Phone } from './desks'
import { NOW, makeWorld, type World } from './world'
import { v03ListingTags } from '../../src/protocol/v03/listing'

let w: World
beforeAll(async () => { w = await makeWorld() })
const AMEND = { price: 105_000, params: { buyerDeposit: 45_000, advance: 5_000 } }

async function backup(phone: Phone) {
  return openBackup(await exportBackup(phone.store, phone.keys), phone.keys)
}

async function restore(t: Table, phone: Phone, file: Awaited<ReturnType<typeof backup>> | null) {
  phone.store.text.clear()
  phone.restart()
  if (file) await phone.desk.restore(file.trades, file.listings)
  for (const wrap of t.published) await phone.desk.receive(wrap)
}

async function finish(t: Table, id: string) {
  if ((await t.seller.state()) === 'offered') await t.seller.desk.accept(id)
  if ((await t.buyer.desk.get(id))?.trade.state === 'accepted' && (await t.buyer.store.trade(id))?.restored) await t.buyer.desk.approveLock(id)
  if ((await t.seller.desk.get(id))?.trade.state === 'accepted' && (await t.seller.store.trade(id))?.restored) await t.seller.desk.approveLock(id)
  await t.run(async () => ['locked', 'settled'].includes((await t.buyer.state()) ?? '') && ['locked', 'settled'].includes((await t.seller.state()) ?? ''))
  if ((await t.buyer.state()) === 'locked' && (await t.buyer.view()).trade.agreement?.price !== 105_000) {
    if ((await t.seller.view()).trade.proposals.length === 0) await t.seller.desk.propose(id, { amend: AMEND })
    await t.run(async () => (await t.buyer.view()).trade.proposals.length > 0)
    if (!(await t.buyer.view()).trade.proposals[0]!.approved) await t.buyer.desk.approve(id, (await t.buyer.view()).trade.proposals[0]!.id)
    await t.run(async () => (await t.buyer.view()).trade.agreement?.price === 105_000 && (await t.seller.view()).trade.agreement?.price === 105_000)
  }
  if ((await t.buyer.state()) === 'locked') await t.buyer.desk.release(id)
  await t.run(t.both('settled'))
}

describe('copies', () => {
  it('bring back the original rumor with the same id, and a seal by another key is refused', async () => {
    const t = new Table(w)
    const id = await t.start()
    await t.buyer.desk.tick()
    const copies = t.published.filter((wrap) => wrap.tags[0]![1] === t.buyer.keys.publicKey('copy'))
    expect(copies.length).toBeGreaterThan(0)
    const opened = openCopyWrap(copies[0]!, t.buyer.keys.secret('copy'), t.buyer.keys.publicKey('copy'))
    expect(opened?.payload?.rumor?.id).toBe(id)
    expect(openCopyWrap(copies[0]!, t.seller.keys.secret('copy'), t.seller.keys.publicKey('copy'))).toBeNull()
    const stranger = generateSecretKey()
    const fake = wrapCopy({
      payload: opened!.payload as never, secret: stranger, self: t.buyer.keys.publicKey('copy'), keepUntil: NOW, now: NOW,
    })
    expect(await t.buyer.desk.receive(fake[0]!)).toBeNull()
  }, 60_000)

  it('does not drop a large message: it splits the copy and joins it again', () => {
    const rumor = { id: 'aa'.repeat(32), pubkey: w.buyer.tradeKey, created_at: NOW, kind: 3402, tags: [['p', w.seller.tradeKey]], content: 'x'.repeat(100) }
    const payload = {
      v: 1 as const, trade: 'bb'.repeat(32),
      state: {
        role: 'buyer' as const, peer: w.seller.tradeKey, relays: ['wss://buyer.example.com'], tradeKeyName: 'trade/x', contractKeyName: 'contract/x',
        listing: {}, lockApproved: true, attempts: [], fallbacks: {}, sent: [{ ...rumor, content: 'y'.repeat(70_000) }], received: [],
      },
    }
    const wraps = wrapCopy({ payload: payload as never, secret: w.buyer.tradeSecret, self: w.buyer.tradeKey, keepUntil: NOW, now: NOW })
    expect(wraps.length).toBeGreaterThan(1)
    const fragments = wraps.map((wrap) => openCopyWrap(wrap, w.buyer.tradeSecret, w.buyer.tradeKey)!.fragment!)
    expect(joinCopyFragments(fragments)?.state.sent[0]?.content).toHaveLength(70_000)
  })
})

describe('restore from a backup at the start', () => {
  it.each(['buyer', 'seller'] as const)('the %s restores after each stop of a full trade', async (role) => {
    const t = new Table(w)
    const id = await t.start()
    await t.run(async () => (await t.seller.state()) === 'offered')
    const file = await backup(t[role])
    await t.seller.desk.accept(id)
    await t.run(t.both('locked'))
    await t.seller.desk.propose(id, { amend: AMEND })
    await t.run(async () => (await t.buyer.view()).trade.proposals.length > 0)
    await t.buyer.desk.approve(id, (await t.buyer.view()).trade.proposals[0]!.id)
    await t.run(async () => (await t.buyer.view()).trade.agreement?.price === 105_000)
    await t.buyer.desk.release(id)
    await t.run(t.both('settled'))
    await restore(t, t[role], file)
    expect((await t[role].view()).record.restored).toBe(true)
    await t.run(t.both('settled'))
    expect((await t[role].view()).record.attempts.length).toBeGreaterThan(0)
  }, 120_000)

  it('finds the funds after this device proposed new terms, the peer completed them, and the phone was lost', async () => {
    const t = new Table(w)
    const id = await t.lock()
    const file = await backup(t.buyer)
    await t.buyer.desk.propose(id, { amend: AMEND })
    await t.run(async () => (await t.seller.view()).trade.proposals.length > 0)
    await t.seller.desk.approve(id, (await t.seller.view()).trade.proposals[0]!.id)
    await t.run(async () => (await t.seller.view()).trade.agreement?.price === 105_000 && (await t.buyer.view()).trade.agreement?.price === 105_000)
    await restore(t, t.buyer, file)
    await t.run(async () => (await t.buyer.state()) === 'locked' && (await t.buyer.view()).trade.agreement?.price === 105_000)
    await t.buyer.desk.release(id)
    await t.run(t.both('settled'))
    expect(t.balances()).toEqual([55_000, 205_000])
  }, 120_000)
})

describe('restore with no backup', () => {
  it.each(['buyer', 'seller'] as const)('the seed and the copies restore a locked %s trade, and the trade can be released', async (role) => {
    const t = new Table(w)
    const id = await t.lock()
    await restore(t, t[role], null)
    expect((await t[role].store.trades())[0]?.restored).toBe(true)
    await t.run(t.both('locked'))
    expect((await t[role].view()).record.attempts).toHaveLength(1)
    expect((await t[role].view()).record.restored).toBe(true)
    await t.buyer.desk.release(id)
    await t.run(t.both('settled'))
  }, 120_000)
})

describe('copies that must not change the trade', () => {
  it('lost, late, duplicate, reordered, foreign and other-trade copies never make a restored device lock', async () => {
    const t = new Table(w)
    const id = await t.start()
    await t.run(async () => (await t.seller.state()) === 'offered')
    await t.seller.desk.accept(id)
    for (const wrap of t.take(t.buyer)) await t.buyer.desk.receive(wrap)
    const file = await backup(t.buyer)
    const copies = t.published.filter((wrap) => wrap.tags[0]![1] === t.buyer.keys.publicKey('copy'))
    await restore(t, t.buyer, file)
    expect((await t.buyer.view()).record.restored).toBe(true)
    for (const wrap of [...copies].reverse()) await t.buyer.desk.receive(wrap)
    for (const wrap of copies) await t.buyer.desk.receive(wrap)
    const sellerCopy = t.published.find((wrap) => wrap.tags[0]![1] === t.seller.keys.publicKey('copy'))
    if (sellerCopy) expect(await t.buyer.desk.receive(sellerCopy)).toBeNull()
    await t.buyer.round()
    expect(t.operator.ledger.balance(w.buyer.payout)).toBe(160_000)
    expect((await t.buyer.view()).record.attempts).toEqual([])
    await t.run(async () => (await t.seller.state()) === 'accepted' || (await t.seller.state()) === 'locked')
    expect(await t.buyer.state()).toBe('accepted')
    expect((await t.buyer.store.trade(id))!.restored).toBe(true)
  }, 120_000)

  it('a restored buyer with copies of the lock still waits for the user before it signs', async () => {
    const t = new Table(w)
    const id = await t.lock()
    const file = await backup(t.buyer)
    await restore(t, t.buyer, file)
    await t.run(t.both('locked'))
    expect((await t.buyer.view()).record.restored).toBe(true)
    const before = (await t.buyer.view()).record.sent.length
    await t.buyer.round()
    expect((await t.buyer.view()).record.sent.length).toBe(before)
    await t.buyer.desk.release(id)
    await t.run(t.both('settled'))
  }, 120_000)
})

describe('the two follow-ups', () => {
  it('names the seller contract key from the offer id, and an old random name still works', async () => {
    const t = new Table(w)
    const id = await t.start()
    await t.run(async () => (await t.seller.state()) === 'offered')
    expect((await t.seller.view()).record.contractKeyName).toBe(contractKeyNameForOffer(id))
    const record = (await t.seller.view()).record
    await t.seller.store.saveTrade({ ...record, contractKeyName: 'contract/oldrandomname0001' })
    t.seller.restart()
    await t.seller.desk.accept(id)
    await t.run(t.both('locked'))
  }, 60_000)

  it('keeps an offer that the seller opened, and a flood on one listing does not empty the other', async () => {
    const t = new Table(w)
    await t.seller.desk.addListing(t.listing)
    const opened = await t.buyer.desk.offer(t.listing, t.terms())
    await t.seller.receive()
    await t.seller.desk.open(opened)
    for (let i = 0; i < MAX_OPEN_OFFERS_PER_LISTING + 3; i++) {
      await t.buyer.desk.offer(t.listing, { ...t.terms(), price: 100_000 + i, expires: NOW + 1_000 })
    }
    await t.seller.receive()
    expect(await t.seller.store.trade(opened)).not.toBeNull()
    const other = finalizeEvent({
      kind: 30402, created_at: NOW - 10, content: 'Other',
      tags: [['d', 'other'], ['title', 'Other'], ['expiration', String(NOW + 10 * 86_400)], ...v03ListingTags({
        tradeKey: t.seller.desk.listingKey('other'), relays: ['wss://seller.example.com'], requiredExt: [], expiration: NOW + 10 * 86_400,
        contracts: [{ id: 'bond-escrow-arkade/1', params: { network: w.params.network, operator: w.params.operator, buyerDeposit: w.params.buyerDeposit, sellerDeposit: w.params.sellerDeposit, window: 1_000_000, fallback: w.params.fallback } }],
      })],
    }, generateSecretKey())
    await t.seller.desk.addListing(other)
    const kept = await t.buyer.desk.offer(other, t.terms())
    await t.seller.receive()
    for (let i = 0; i < MAX_OPEN_OFFERS_PER_LISTING + 3; i++) {
      await t.buyer.desk.offer(t.listing, { ...t.terms(), price: 110_000 + i, expires: NOW + 1_000 })
    }
    await t.seller.receive()
    expect(await t.seller.store.trade(kept)).not.toBeNull()
    expect(await t.seller.store.trade(opened)).not.toBeNull()
    expect(MAX_HELD_OFFERS).toBeGreaterThan(0)
  }, 120_000)
})

describe('crash restore', () => {
  it.each(['buyer', 'seller'] as const)('stops the %s at each save, send and submit, then restores from the start backup', async (role) => {
    const plain = new Table(w)
    await plain.lock()
    await plain.seller.desk.propose(await plain.buyer.id(), { amend: AMEND })
    await plain.run(async () => (await plain.buyer.view()).trade.proposals.length > 0)
    await plain.buyer.desk.approve(await plain.buyer.id(), (await plain.buyer.view()).trade.proposals[0]!.id)
    await plain.run(async () => (await plain.buyer.view()).trade.agreement?.price === 105_000)
    await plain.buyer.desk.release(await plain.buyer.id())
    await plain.run(plain.both('settled'))
    const steps = plain[role].steps
    expect(steps).toBeGreaterThan(10)
    for (let stop = 1; stop <= steps; stop++) {
      const t = new Table(w)
      const id = await t.start()
      await t.run(async () => (await t.seller.state()) === 'offered')
      const file = await backup(t[role])
      const base = t[role].steps
      t[role].stopAt = base + stop
      try {
        await t.seller.desk.accept(id)
        await t.run(t.both('locked'))
        await t.seller.desk.propose(id, { amend: AMEND })
        await t.run(async () => (await t.buyer.view()).trade.proposals.length > 0)
        await t.buyer.desk.approve(id, (await t.buyer.view()).trade.proposals[0]!.id)
        await t.run(async () => (await t.buyer.view()).trade.agreement?.price === 105_000)
        await t.buyer.desk.release(id)
        await t.run(t.both('settled'))
      } catch (error) {
        if (!(error instanceof Crash) && !(error instanceof Error && String(error).includes('Not finished'))) throw error
      }
      t[role].stopAt = Infinity
      t[role].restart()
      await restore(t, t[role], file)
      await t[role].round()
      try {
        await finish(t, id)
      } catch (error) {
        const view = await t[role].desk.get(id)
        throw new Error(`stop ${stop}: buyer ${await t.buyer.state()} seller ${await t.seller.state()} trade ${view?.trade.state} ${String(error)}`)
      }
    }
  }, 1_800_000)
})

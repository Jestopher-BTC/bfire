/** Complete restore from copies (package 4b, part 1). */
import { beforeAll, describe, expect, it } from 'vitest'
import { finalizeEvent, generateSecretKey, getEventHash } from 'nostr-tools/pure'
import { buildBondContract } from '../../src/ark/bondEscrow1/contract'
import { combineSignatures, signFor } from '../../src/ark/bondEscrow1/transactions'
import { buildUnsignedOffchainTx, serverUnrollFromInfo } from '../../src/ark/offchain'
import { exportBackup, openBackup } from '../../src/state/v03/backup'
import { joinCopyFragments, openCopyWrap, wrapCopy } from '../../src/state/v03/copies'
import { contractKeyNameForOffer } from '../../src/state/v03/keys'
import { MAX_HELD_OFFERS, MAX_OPEN_OFFERS_PER_LISTING } from '../../src/state/v03/record'
import { Table, type Phone } from './desks'
import { NOW, makeWorld, rng, type World } from './world'
import { v03ListingTags } from '../../src/protocol/v03/listing'

let w: World
beforeAll(async () => { w = await makeWorld() })
const AMEND = { price: 105_000, params: { buyerDeposit: 45_000, advance: 5_000 } }

async function backup(phone: Phone) {
  return openBackup(await exportBackup(phone.store, phone.keys), phone.keys)
}

/** Only the wraps for keys that this desk asks for, each one time, as runDesk does it. */
async function fromRelay(t: Table, phone: Phone, wraps: typeof t.published, seen: Set<string>) {
  for (let round = 0; round < 6; round++) {
    const keys = new Set((await phone.desk.inboxes()).filter(({ relays }) => relays.length > 0).map(({ key }) => key))
    for (const wrap of wraps) {
      if (seen.has(wrap.id) || !keys.has(wrap.tags[0]![1]!)) continue
      seen.add(wrap.id)
      await phone.desk.receive(wrap)
    }
    await phone.desk.tick().catch(() => {})
  }
}

async function restore(t: Table, phone: Phone, file: Awaited<ReturnType<typeof backup>> | null) {
  phone.store.text.clear()
  phone.restart()
  await phone.desk.restore(file?.trades ?? [], file?.listings ?? [])
  await fromRelay(t, phone, rng(157).shuffle(t.published), new Set())
}

async function finish(t: Table, id: string) {
  if ((await t.seller.state()) === 'offered') await t.seller.desk.accept(id)
  // A lock that is already signed or already on the operator does not need the question again.
  await t.buyer.round()
  await t.seller.round()
  await t.run(async () => ['locked', 'settled'].includes((await t.buyer.state()) ?? '') && ['locked', 'settled'].includes((await t.seller.state()) ?? ''))
  if ((await t.buyer.state()) === 'settled' && (await t.seller.state()) === 'settled') return
  const amended = async () => (await t.buyer.view()).trade.agreement?.price === 105_000 && (await t.seller.view()).trade.agreement?.price === 105_000
  if ((await t.buyer.state()) === 'locked' && !(await amended())) {
    const open = (await t.seller.view()).trade.proposals.some((proposal) => !proposal.rejected)
    if (!open && (await t.seller.view()).trade.agreement?.price !== 105_000) await t.seller.desk.propose(id, { amend: AMEND })
    await t.run(async () => (await t.buyer.view()).trade.proposals.length > 0 || (await t.buyer.state()) === 'settled')
    const proposal = (await t.buyer.view()).trade.proposals[0]
    if (proposal && !proposal.approved && (await t.buyer.state()) === 'locked') await t.buyer.desk.approve(id, proposal.id)
    await t.run(async () => ((await t.buyer.view()).trade.agreement?.price === 105_000 && (await t.seller.view()).trade.agreement?.price === 105_000) || ((await t.buyer.state()) === 'settled' && (await t.seller.state()) === 'settled'))
  }
  await t.buyer.round()
  await t.seller.round()
  const released = (await t.buyer.view()).trade.proposals.some((proposal) => proposal.action.kind === 'settle' && !proposal.rejected)
  if ((await t.buyer.state()) === 'locked' && !released) await t.buyer.desk.release(id)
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
    expect(copies.some((wrap) => openCopyWrap(wrap, t.buyer.keys.secret('copy'), t.buyer.keys.publicKey('copy'))?.payload?.rumor?.id === id)).toBe(true)
    expect(openCopyWrap(copies[0]!, t.seller.keys.secret('copy'), t.seller.keys.publicKey('copy'))).toBeNull()
    const stranger = generateSecretKey()
    const fake = wrapCopy({
      payload: { v: 1, ...opened!.payload } as never, secret: stranger, self: t.buyer.keys.publicKey('copy'), keepUntil: NOW, now: NOW,
    })
    expect(openCopyWrap(fake[0]!, t.buyer.keys.secret('copy'), t.buyer.keys.publicKey('copy'))).toBeNull()
    await t.buyer.desk.restore()
    expect(await t.buyer.desk.receive(fake[0]!)).toBeNull()
  }, 60_000)

  it('does not drop a large message: it splits the copy and joins it again', () => {
    const rumor = { pubkey: w.buyer.tradeKey, created_at: NOW, kind: 3402, tags: [['p', w.seller.tradeKey]], content: 'y'.repeat(70_000) }
    const payload = { v: 1 as const, trade: 'bb'.repeat(32), rumor: { ...rumor, id: getEventHash(rumor as never) } }
    const wraps = wrapCopy({ payload: payload as never, secret: w.buyer.tradeSecret, self: w.buyer.tradeKey, keepUntil: NOW, now: NOW })
    expect(wraps.length).toBeGreaterThan(1)
    const fragments = wraps.map((wrap) => openCopyWrap(wrap, w.buyer.tradeSecret, w.buyer.tradeKey)!.fragment!)
    expect(joinCopyFragments(fragments)?.rumor?.content).toHaveLength(70_000)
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

  it('without copies, follows the lock that spent both traders when another payment sits at the contract', async () => {
    const t = new Table(w)
    t.mint(w.seller, 250_000, 'd1')
    const id = await t.start()
    await t.run(async () => (await t.seller.state()) === 'offered')
    const file = await backup(t.buyer)
    await t.seller.desk.accept(id)
    await t.run(t.both('locked'))
    const real = (await t.seller.view()).record.place
    const contract = buildBondContract((await t.seller.view()).record.terms!)
    const coin = w.coin(w.seller, 250_000, 'd1')
    const unsigned = buildUnsignedOffchainTx(
      [{ txid: coin.txid, vout: coin.vout, value: coin.value, tapLeafScript: coin.tapLeafScript, tapTree: coin.tapTree }],
      [{ script: contract.pkScript, amount: BigInt(contract.total) }],
      serverUnrollFromInfo(w.info, 'mutinynet'),
    )
    await t.operator.service().submit(combineSignatures(unsigned, [await signFor(unsigned, w.seller.identity, [0])]))
    t.buyer.store.text.clear()
    t.buyer.restart()
    await t.buyer.desk.restore(file.trades, file.listings)
    for (const wrap of t.published) if (wrap.tags[0]![1] !== t.buyer.keys.publicKey('copy')) await t.buyer.desk.receive(wrap)
    await t.run(async () => (await t.buyer.state()) === 'locked')
    expect((await t.buyer.view()).record.place).toEqual(real)
    await t.buyer.desk.release(id)
    await t.run(t.both('settled'))
  }, 60_000)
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
    const listingOf = (record: { listing?: unknown }) => (record.listing as { tags?: string[][] } | undefined)?.tags?.find((tag) => tag[0] === 'd')?.[1]
    const bitaxe = t.listing.tags.find((tag) => tag[0] === 'd')![1]!
    expect((await t.seller.store.trades()).filter((record) => listingOf(record) === bitaxe).length).toBeLessThanOrEqual(MAX_OPEN_OFFERS_PER_LISTING + 1)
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
    expect((await t.seller.store.trades()).filter((record) => listingOf(record) === bitaxe).length).toBeLessThanOrEqual(MAX_OPEN_OFFERS_PER_LISTING + 1)
    const held: string[] = []
    for (let i = 0; i < MAX_HELD_OFFERS + 1; i++) {
      const id = await t.buyer.desk.offer(other, { ...t.terms(), price: 120_000 + i })
      await t.seller.receive()
      await t.seller.desk.open(id)
      held.push(id)
    }
    expect((await t.seller.store.trades()).filter((record) => record.opened).length).toBe(MAX_HELD_OFFERS)
    expect((await t.seller.store.trade(held[0]!))?.opened).toBeFalsy()
  }, 120_000)
})

describe('crash restore', () => {
  it.each(['buyer', 'seller'] as const)('restores the %s from the start backup at each save, send and submit, then finishes the trade', async (role) => {
    const recorded = new Table(w)
    const id = await recorded.start()
    await recorded.run(async () => (await recorded.seller.state()) === 'offered')
    const file = await backup(recorded[role])
    const snaps: ReturnType<Table['snapshot']>[] = []
    recorded[role].trace = () => snaps.push(recorded.snapshot())
    await recorded.seller.desk.accept(id)
    await recorded.run(recorded.both('locked'))
    await recorded.seller.desk.propose(id, { amend: AMEND })
    await recorded.run(async () => (await recorded.buyer.view()).trade.proposals.length > 0)
    await recorded.buyer.desk.approve(id, (await recorded.buyer.view()).trade.proposals[0]!.id)
    await recorded.run(async () => (await recorded.buyer.view()).trade.agreement?.price === 105_000)
    await recorded.buyer.desk.release(id)
    await recorded.run(recorded.both('settled'))
    recorded[role].trace = undefined
    expect(snaps.length).toBeGreaterThan(10)
    const chosen = snaps.map((snap, index) => ({ snap, index }))
    for (const { snap, index } of chosen) {
      const t = new Table(w)
      t.load(snap)
      await restore(t, t[role], file)
      expect((await t[role].store.trade(id))?.restored, `stop ${index + 1}`).toBe(true)
      try {
        const locked = ['locked', 'settled'].includes((await t.buyer.state()) ?? '') || ['locked', 'settled'].includes((await t.seller.state()) ?? '')
        if (!locked) {
          const before = (await t[role].store.trade(id))?.attempts.length ?? 0
          await t[role].round()
          expect((await t[role].store.trade(id))?.attempts.length ?? 0, `stop ${index + 1}`).toBe(before)
          if (!['locked', 'settled'].includes((await t[role].state()) ?? '')) continue
        }
        await finish(t, id)
      } catch (error) {
        throw new Error(`stop ${index + 1}: buyer ${await t.buyer.state()} seller ${await t.seller.state()} ${String(error)}`)
      }
    }
  }, 120_000)
})

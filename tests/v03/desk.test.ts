/** The trade store and its automatic part (package 4). Each device keeps only what its store has. */
import { beforeAll, describe, expect, it } from 'vitest'
import { finalizeEvent, generateSecretKey } from 'nostr-tools/pure'
import { BondService } from '../../src/ark/bondEscrow1/service'
import { createTradeRumor, wrapTradeRumor } from '../../src/protocol/v03/transport'
import { exportBackup, openBackup } from '../../src/state/v03/backup'
import { Desk } from '../../src/state/v03/desk'
import { KeyRing } from '../../src/state/v03/keys'
import { MAX_CORE_MESSAGES, MAX_OPEN_OFFERS_PER_LISTING } from '../../src/state/v03/record'
import { Crash, Table, type Phone } from './desks'
import { DEADLINE, NOW, makeWorld, type World } from './world'

let w: World
beforeAll(async () => { w = await makeWorld() })
const AMEND = { price: 105_000, params: { buyerDeposit: 45_000, advance: 5_000 } }
const proposals = async (phone: Phone) => (await phone.view()).trade.proposals
const price = async (phone: Phone) => (await phone.view()).trade.agreement?.price

/** The user taps again until the step shows, as after a crash. */
async function tap(t: Table, phone: Phone, act: () => Promise<unknown>, shows: () => Promise<boolean>) {
  for (let i = 0; i < 5 && !(await shows()); i++) {
    await act().catch((error: unknown) => { if (!(error instanceof Crash)) throw error; phone.restart() })
  }
  expect(await shows(), `${phone.role} step`).toBe(true)
  void t
}
/** Offer, lock, amend and release, with crashes allowed at any place. */
async function fullTrade(t: Table) {
  const has = (phone: Phone, type: string) => async () => (await phone.store.trades()).some(({ sent }) => sent.some(({ rumor }) => (JSON.parse(rumor.content) as { type: string }).type === type))
  await t.seller.desk.addListing(t.listing)
  await tap(t, t.buyer, () => t.buyer.desk.offer(t.listing, t.terms()), has(t.buyer, 'offer'))
  const id = await t.buyer.id()
  await t.run(async () => (await t.seller.state()) === 'offered')
  await tap(t, t.seller, () => t.seller.desk.accept(id), has(t.seller, 'accept'))
  await t.run(t.both('locked'))
  await tap(t, t.seller, () => t.seller.desk.propose(id, { amend: AMEND }), has(t.seller, 'propose'))
  await t.run(async () => (await proposals(t.buyer)).length > 0)
  await tap(t, t.buyer, async () => t.buyer.desk.approve(id, (await proposals(t.buyer))[0]!.id), has(t.buyer, 'approve'))
  await t.run(async () => (await price(t.buyer)) === 105_000 && (await price(t.seller)) === 105_000)
  // The app looks at a quiet trade each few minutes. The watcher must get the output before it moves again.
  await t.run(async () => t.seller.watched.length >= 2)
  await tap(t, t.buyer, () => t.buyer.desk.release(id), has(t.buyer, 'propose'))
  await t.run(t.both('settled'))
  expect(t.balances()).toEqual([55_000, 205_000])
  return id
}

describe('a full trade', () => {
  it('locks, changes the terms and releases, and then rests', async () => {
    const t = new Table(w)
    await fullTrade(t)
    const { record } = await t.seller.view()
    expect(record).toMatchObject({ closed: true, place: { kind: 'settled', allocation: { buyer: 45_000, seller: 200_000 } } })
    // The watcher got the lock, the amendment and the settlement. The settlement has the terms of the output that it spent.
    const [first, second, third] = t.seller.watched.map(({ terms }) => terms)
    expect(t.seller.watched).toHaveLength(3)
    expect(second).not.toBe(first)
    expect(third).toBe(second)
    t.queue.length = 0
    await t.run(async () => t.now > NOW + 10 * 86_400, { seconds: 7_200, rounds: 200 })
    expect(t.queue).toEqual([])
  }, 60_000)

  it.each(Array.from({ length: 12 }, (_, i) => i + 1))('on a relay that loses many messages and mixes the order (seed %i)', async (seed) => {
    await fullTrade(new Table(w, seed, 0.4))
  }, 120_000)

  it('stops the app at each save, message and submission, for both traders', async () => {
    const plain = new Table(w)
    await fullTrade(plain)
    const steps = { buyer: plain.buyer.steps, seller: plain.seller.steps }
    expect(Math.min(steps.buyer, steps.seller)).toBeGreaterThan(25)
    for (const role of ['buyer', 'seller'] as const) {
      for (let stop = 1; stop <= steps[role]; stop++) {
        const t = new Table(w)
        t[role].stopAt = stop
        await fullTrade(t).catch((error: unknown) => { throw new Error(`${role} stopped at ${stop}: ${String(error)}`) })
      }
    }
  }, 600_000)

  it('carries extension messages before, during and after the trade, and rests again', async () => {
    const t = new Table(w)
    const id = await t.lock()
    const texts = async (phone: Phone) => (await phone.view()).record.received.filter(({ type }) => type === 'chat/1/text').map(({ body }) => body.text)
    await t.buyer.desk.send(id, 'chat/1/text', { text: 'Hello' })
    await expect(t.buyer.desk.send(id, 'approve', {})).rejects.toThrow('not an extension message')
    await t.run(async () => (await texts(t.seller)).length === 1)
    await t.buyer.desk.release(id)
    await t.run(t.both('settled'))
    await t.run(async () => Boolean((await t.seller.view()).record.closed && (await t.buyer.view()).record.closed), { seconds: 600 })
    // The first one is lost. The operator is away, and chat does not need it.
    t.operator.online = false
    t.loss = 1
    await t.seller.desk.send(id, 'chat/1/text', { text: 'Thanks' })
    t.loss = 0
    await t.run(async () => (await texts(t.buyer)).includes('Thanks'))
    t.operator.online = true
    await t.run(async () => Boolean((await t.seller.view()).record.closed), { seconds: 2_000 })
  }, 60_000)

  it('accepts terms only of the extensions that the app supports', async () => {
    const t = new Table(w)
    await t.seller.desk.addListing(t.listing)
    const offer = { ...t.terms(), ext: { 'delivery/1': { method: 'ship' } } }
    await expect(t.buyer.desk.offer(t.listing, offer)).rejects.toThrow('does not support the extension')
    t.buyer.extra = { extensions: new Set(['delivery/1']) }
    t.buyer.restart()
    await t.buyer.desk.offer(t.listing, offer)
    const [wrap] = t.take(t.seller)
    expect(await t.seller.desk.receive(wrap!)).toBeNull()
    t.seller.extra = { extensions: new Set(['delivery/1']) }
    t.seller.restart()
    const id = await t.seller.desk.receive(wrap!)
    await t.seller.desk.accept(id!)
    await t.run(t.both('locked'))
  }, 60_000)

  it('works with two tabs of the same app', async () => {
    const t = new Table(w, 3)
    const tab = new Desk(t.buyer.parts())
    const other = new Desk(t.seller.parts())
    const tabs = async () => { await Promise.all([t.buyer.desk.tick(), tab.tick(), t.seller.desk.tick(), other.tick()]) }
    const id = await t.start()
    for (let i = 0; i < 60 && !(await t.both('locked')()); i++) {
      for (const phone of [t.buyer, t.seller]) for (const wrap of t.take(phone)) await Promise.all([phone.desk.receive(wrap), (phone === t.buyer ? tab : other).receive(wrap)])
      if ((await t.seller.state()) === 'offered') await Promise.allSettled([t.seller.desk.accept(id), other.accept(id)])
      await tabs()
      t.now += 20
    }
    expect(await t.both('locked')()).toBe(true)
    for (const phone of [t.buyer, t.seller]) {
      const { record } = await phone.view()
      expect(record.attempts).toHaveLength(1)
      const types = record.sent.map(({ rumor }) => { const c = JSON.parse(rumor.content) as { type: string; body: { contract?: { step?: string } } }; return `${c.type}/${typeof c.body.contract === 'object' ? c.body.contract.step ?? '' : ''}` })
      expect(new Set(types).size, types.join()).toBe(types.length)
    }
  }, 60_000)

  it('finishes when the operator does the work but its answers are lost', async () => {
    const t = new Table(w)
    t.operator.loseAnswer = true
    await fullTrade(t)
  }, 60_000)

  it('keeps the last known state while the operator is away, and never calls it unlocked', async () => {
    const t = new Table(w)
    const id = await t.lock()
    t.operator.online = false
    await t.run(async () => t.now > NOW + 5_000, { seconds: 100 })
    const { trade, record } = await t.buyer.view()
    expect(trade.state).toBe('locked')
    expect(record.fault).toContain('fetch failed')
    await expect(t.buyer.desk.release(id)).rejects.toThrow('fetch failed')
    expect((await t.buyer.view()).record.sent.some(({ rumor }) => rumor.content.includes('"propose"'))).toBe(false)
    t.operator.online = true
    await t.buyer.desk.release(id)
    await t.run(t.both('settled'))
  }, 60_000)
})

describe('the exit copy and the watcher', () => {
  it('a fault there never stops the trade, but the trade stays open until both are done', async () => {
    const t = new Table(w)
    let up = false
    const calls: string[] = []
    t.seller.extra = { watch: async ({ txid }) => { calls.push(txid); if (!up) throw new Error('watcher down') } }
    t.seller.restart()
    const id = await t.lock()
    await t.buyer.desk.release(id)
    await t.run(t.both('settled'))
    await t.run(async () => t.now > NOW + 5_000, { seconds: 60 })
    expect((await t.seller.view()).record).toMatchObject({ fault: expect.stringContaining('watcher down') as string })
    expect((await t.seller.view()).record.closed).toBeUndefined()
    // Not more often than each 10 minutes for one output.
    expect(calls.length).toBeLessThan(14)
    up = true
    await t.run(async () => Boolean((await t.seller.view()).record.closed), { seconds: 60 })
  }, 60_000)

  it('one trade that cannot be saved does not stop the others', async () => {
    const t = new Table(w)
    t.mint(w.buyer, 150_000, 'e1')
    await t.seller.desk.addListing(t.listing)
    const bad = await t.buyer.desk.offer(t.listing, t.terms())
    const good = await t.buyer.desk.offer(t.listing, { ...t.terms(), price: 90_000 })
    await t.run(async () => (await t.seller.store.trades()).length === 2)
    await Promise.all([bad, good].map((id) => t.seller.desk.accept(id)))
    for (const wrap of t.take(t.buyer)) await t.buyer.desk.receive(wrap)
    const parts = t.buyer.parts()
    const { saveTrade } = parts.store
    parts.store.saveTrade = async (record) => { if (record.id === bad) throw new Error('The storage is full'); return saveTrade(record) }
    const desk = new Desk(parts)
    await expect(desk.tick()).rejects.toThrow('storage is full')
    expect((await t.buyer.store.trade(good))!.attempts).toHaveLength(1)
    expect((await t.buyer.store.trade(bad))!.attempts).toHaveLength(0)
  }, 60_000)
})

describe('locks that fail', () => {
  const signed = (t: Table) => async () => Boolean((await t.seller.view()).record.attempts[0]?.signedAt)
  async function toSignature(t: Table) {
    const id = await t.start()
    await t.run(async () => (await t.seller.state()) === 'offered')
    await t.seller.desk.accept(id)
    await t.run(async () => (await t.seller.store.trades())[0]!.attempts.some(({ signedAt }) => signedAt))
    return id
  }

  it('the seller takes a coin back when the buyer goes away, and the next attempt locks', async () => {
    const t = new Table(w)
    await toSignature(t)
    expect(await signed(t)()).toBe(true)
    if (await t.both('locked')()) throw new Error('The buyer was too fast for this test')
    const old = (await t.seller.view()).record.attempts[0]!.txid
    await t.run(async () => Boolean((await t.seller.view()).record.attempts[0]!.dead), { only: t.seller, seconds: 60 })
    expect(t.now).toBeGreaterThanOrEqual(NOW + 600)
    expect(t.balances()).toEqual([160_000, 100_000])
    await t.run(t.both('locked'), { seconds: 10 })
    const { record } = await t.buyer.view()
    expect(record.attempts.map(({ dead }) => Boolean(dead))).toEqual([true, false])
    expect(record.attempts[1]!.txid).not.toBe(old)
    expect(t.balances()).toEqual([10_000, 0])
  }, 60_000)

  it('a late buyer never completes an old lock', async () => {
    const t = new Table(w)
    await toSignature(t)
    t.now += 600
    // The seller is away too, so its coins are still free.
    await t.run(async () => (await t.buyer.view()).record.attempts.length === 2, { only: t.buyer, rounds: 10 })
    expect(t.balances()).toEqual([160_000, 100_000])
    await t.run(t.both('locked'))
  }, 60_000)

  it.each(['buyer', 'seller'] as const)('starts again when the %s spent a coin before the signature', async (role) => {
    const t = new Table(w)
    const id = await t.start()
    await t.run(async () => (await t.seller.state()) === 'offered')
    await t.seller.desk.accept(id)
    await t.run(async () => (await t[role].view()).record.attempts.length === 1)
    // The user pays with that coin in a different app, and gets a new one.
    const person = role === 'buyer' ? w.buyer : w.seller
    for (const { txid, vout } of (await t[role].view()).record.attempts[0]!.coins) {
      const key = `${txid}:${vout}`
      const coin = t.operator.ledger.coins.get(key)!
      t.operator.seen.set(key, coin)
      t.operator.ledger.coins.delete(key)
      t.operator.ledger.spends.set(key, { txid: 'ab'.repeat(32), outputs: [] })
      t.mint(person, coin.value, vout + key.slice(0, 1) === '0b' ? 'd1' : key.slice(1, 2) === '1' ? 'd2' : 'd3')
    }
    await t.run(t.both('locked'))
    expect((await t[role].view()).record.attempts).toHaveLength(2)
  }, 60_000)

  it('after a refusal, a signed lock is made impossible before the trade closes', async () => {
    const t = new Table(w)
    const id = await toSignature(t)
    await t.seller.desk.reject(id)
    await t.run(async () => Boolean((await t.seller.view()).record.closed), { only: t.seller, seconds: 3_000 })
    const { record, trade } = await t.seller.view()
    expect(trade).toMatchObject({ state: 'ended', reason: 'rejected' })
    expect(record.attempts[0]!.dead).toBe(true)
    expect(t.operator.ledger.coins.has('c1'.repeat(32) + ':0') && t.operator.ledger.coins.has('c2'.repeat(32) + ':0')).toBe(false)
    await t.run(async () => Boolean((await t.buyer.view()).record.closed), { seconds: 100 })
    expect(t.balances()).toEqual([160_000, 100_000])
    expect((await t.seller.desk.reserved()).size).toBe(0)
  }, 60_000)

  it('repeats a refusal that was lost, and closes only after that', async () => {
    const t = new Table(w)
    const id = await t.start()
    await t.run(async () => (await t.seller.state()) === 'offered')
    t.loss = 1
    await t.seller.desk.reject(id, undefined, 'Sold')
    await t.seller.round()
    expect((await t.seller.view()).record.closed).toBeUndefined()
    t.loss = 0
    await t.run(async () => (await t.buyer.state()) === 'ended')
    await t.run(async () => Boolean((await t.seller.view()).record.closed), { seconds: 1_000 })
  }, 60_000)

  it('ends and frees the coins when the last lock time passes', async () => {
    const t = new Table(w)
    await toSignature(t)
    t.now = DEADLINE - 86_400
    await t.run(async () => Boolean((await t.seller.view()).record.closed && (await t.buyer.view()).record.closed))
    expect((await t.seller.view()).trade).toMatchObject({ state: 'ended', reason: 'lapsed' })
    expect(t.balances()).toEqual([160_000, 100_000])
  }, 60_000)

  it('waits for a lock that the operator accepted but does not show yet', async () => {
    const t = new Table(w)
    const id = await toSignature(t)
    const { txid } = (await t.seller.view()).record.attempts[0]!
    t.operator.hidden.add(txid!)
    await t.run(async () => t.now > NOW + 2_000, { seconds: 60 })
    expect(t.operator.ledger.has((await import('../../src/ark/bondEscrow1/contract')).buildBondContract((await t.seller.view()).record.terms!), txid!)).toBe(true)
    for (const phone of [t.buyer, t.seller]) expect((await phone.view()).record.attempts).toMatchObject([{ n: 1, txid }])
    expect((await t.seller.view()).record.attempts[0]!.dead).toBeUndefined()
    t.operator.hidden.clear()
    await t.run(t.both('locked'))
    void id
  }, 60_000)

  it('two trades never use the same coin', async () => {
    const t = new Table(w)
    t.mint(w.buyer, 150_000, 'e1')
    await t.seller.desk.addListing(t.listing)
    const first = await t.buyer.desk.offer(t.listing, t.terms())
    const second = await t.buyer.desk.offer(t.listing, { ...t.terms(), price: 90_000 })
    await t.run(async () => (await t.seller.store.trades()).length === 2)
    await Promise.all([first, second].map((id) => t.seller.desk.accept(id)))
    await t.run(async () => (await t.buyer.store.trades()).every(({ attempts }) => attempts.length === 1))
    const coins = (await t.buyer.store.trades()).flatMap(({ attempts }) => attempts[0]!.coins.map(({ txid }) => txid))
    expect(new Set(coins).size).toBe(coins.length)
    expect((await t.buyer.desk.reserved()).size).toBe(coins.length)
  }, 60_000)
})

describe('the deadline', () => {
  it.each(['buyer', 'seller'] as const)('the %s alone pays the fallback, also after a change and a restart', async (role) => {
    const t = new Table(w)
    const id = await t.lock()
    await t.seller.desk.propose(id, { amend: { price: 105_000, params: { buyerDeposit: 45_000, deadline: DEADLINE + 1_000 } } })
    await t.run(async () => (await proposals(t.buyer)).length === 1)
    await t.buyer.desk.approve(id, (await proposals(t.buyer))[0]!.id)
    await t.run(async () => (await price(t.buyer)) === 105_000 && (await price(t.seller)) === 105_000)
    t[role].restart()
    t.now = DEADLINE + 900
    await t.run(async () => t.now > DEADLINE + 990, { only: t[role], seconds: 30 })
    expect(t.operator.ledger.balance(w.fallback)).toBe(0)
    await t.run(async () => (await t[role].state()) === 'expired', { only: t[role] })
    expect(t.operator.ledger.balance(w.fallback)).toBe(250_000)
    await t.run(t.both('expired'))
  }, 60_000)

  it('extends without a new question up to the time that the user allowed, and not later', async () => {
    const t = new Table(w)
    const id = await t.lock()
    await t.buyer.desk.allowDeadline(id, DEADLINE + 1_000)
    await t.seller.desk.propose(id, { amend: { params: { deadline: DEADLINE + 1_001 } } })
    await t.run(async () => t.now > NOW + 2_000)
    expect((await proposals(t.seller))[0]!.approved).toBe(false)
    await t.seller.desk.propose(id, { amend: { params: { deadline: DEADLINE + 1_000 } } })
    await t.run(async () => (await t.seller.view()).trade.agreement?.params.deadline === DEADLINE + 1_000 && (await t.buyer.view()).trade.agreement?.params.deadline === DEADLINE + 1_000)
  }, 60_000)
})

describe('a hostile trader', () => {
  const send = async (t: Table, from: Phone, type: string, re: string | null, body: Record<string, unknown>, createdAt = t.now) => {
    const { record } = await from.view()
    const secret = from.keys.secret(record.tradeKeyName)
    const rumor = createTradeRumor({ secret, recipient: record.peer, createdAt, type, ...(re ? { re, trade: record.id } : {}), body })
    t.publish(wrapTradeRumor({ rumor, secret, recipient: record.peer, keepUntil: t.now, now: t.now }))
    return rumor.id
  }

  it('cannot fill the storage of the other person', async () => {
    const t = new Table(w)
    const id = await t.lock()
    for (let i = 0; i < MAX_CORE_MESSAGES + 50; i++) await send(t, t.buyer, 'propose', id, { note: String(i) })
    await t.seller.receive()
    expect((await t.seller.view()).record.received).toHaveLength(MAX_CORE_MESSAGES)
    const start = performance.now()
    await t.seller.desk.work(id)
    expect(performance.now() - start).toBeLessThan(5_000)
  }, 60_000)

  it('cannot make the other device answer without a limit', async () => {
    const t = new Table(w)
    const id = await t.start()
    await t.run(async () => (await t.seller.state()) === 'offered')
    await t.seller.desk.accept(id)
    t.queue.length = 0
    const { record } = await t.buyer.view()
    const secret = t.buyer.keys.secret(record.tradeKeyName)
    let answers = 0
    for (let i = 0; i < 30; i++) {
      await t.seller.desk.receive(wrapTradeRumor({ rumor: record.sent[0]!.rumor, secret, recipient: record.peer, keepUntil: t.now, now: t.now }))
      await t.seller.desk.tick()
      answers += t.queue.filter((wrap) => wrap.tags[0]![1] !== t.seller.desk.listingKey('bitaxe') && wrap.tags[0]![1] !== t.seller.keys.publicKey('copy')).length
      t.queue.length = 0
      t.now += 1
    }
    // The normal repeats, and one answer each 30 seconds. The seller also starts its lock here.
    expect(answers).toBeLessThan(10)
  }, 60_000)

  it('cannot fill the storage with offers, and old offers make room', async () => {
    const t = new Table(w)
    await t.seller.desk.addListing(t.listing)
    for (let i = 0; i < MAX_OPEN_OFFERS_PER_LISTING + 5; i++) await t.buyer.desk.offer(t.listing, { ...t.terms(), price: 100_000 + i, expires: t.now + 1_000 })
    await t.seller.receive()
    expect(await t.seller.store.trades()).toHaveLength(MAX_OPEN_OFFERS_PER_LISTING)
    t.now += 1_000
    await t.seller.desk.tick()
    await t.buyer.desk.offer(t.listing, t.terms())
    await t.seller.receive()
    expect((await t.seller.store.trades()).filter(({ closed }) => !closed)).toHaveLength(1)
  }, 120_000)

  it('gets nothing from a second accept after the lock started', async () => {
    const t = new Table(w)
    const id = await t.start()
    await t.run(async () => (await t.seller.state()) === 'offered')
    await t.seller.desk.accept(id)
    await t.run(async () => (await t.buyer.view()).record.attempts.length === 1)
    const { trade } = await t.buyer.view()
    const seller = { ...trade.agreement!.seller, contract: { ...trade.agreement!.seller.contract, payout: w.stranger.payout } }
    await send(t, t.seller, 'accept', id, { agreement: { ...trade.agreement!, seller } })
    await t.run(async () => (await t.buyer.view()).trade.conflict)
    await t.run(async () => t.now > NOW + 3_000, { seconds: 60 })
    expect(await t.buyer.state()).toBe('accepted')
    expect(t.balances()).toEqual([160_000, 100_000])
  }, 60_000)

  it('cannot change its coins after the other device signed', async () => {
    const t = new Table(w)
    const id = await t.start()
    await t.run(async () => (await t.seller.state()) === 'offered')
    await t.seller.desk.accept(id)
    await t.run(async () => Boolean((await t.seller.view()).record.attempts[0]?.theirs))
    const accept = (await t.buyer.view()).trade.baseId!
    // Older than the first list, so it sorts before it.
    await send(t, t.buyer, 'lock', accept, { contract: { step: 'coins', attempt: 1, coins: [], change: w.buyer.payout } }, NOW - 1_000)
    await t.seller.receive()
    await t.seller.desk.work(id)
    expect((await t.seller.view()).record.fault).toContain('changed its coins')
  }, 60_000)

  it('ignores offers for a different listing and messages of a stranger', async () => {
    const t = new Table(w)
    const id = await t.lock()
    const { record } = await t.seller.view()
    const rumor = createTradeRumor({ secret: w.stranger.tradeSecret, recipient: t.seller.desk.listingKey('bitaxe'), createdAt: t.now, type: 'reject', re: id, trade: id, body: {} })
    const wrap = wrapTradeRumor({ rumor, secret: w.stranger.tradeSecret, recipient: t.seller.desk.listingKey('bitaxe'), keepUntil: t.now, now: t.now })
    expect(await t.seller.desk.receive(wrap)).toBeNull()
    expect((await t.seller.view()).record.received).toEqual(record.received)
    const other = createTradeRumor({ secret: w.buyer.tradeSecret, recipient: t.seller.desk.listingKey('bitaxe'), createdAt: t.now, type: 'offer', body: w.offerBody() as never })
    expect(await t.seller.desk.receive(wrapTradeRumor({ rumor: other, secret: w.buyer.tradeSecret, recipient: t.seller.desk.listingKey('bitaxe'), keepUntil: t.now, now: t.now }))).toBeNull()
  }, 60_000)

  it('asks the buyer again if the accept comes after the offer expired', async () => {
    const t = new Table(w)
    const id = await t.start()
    await t.run(async () => (await t.seller.state()) === 'offered')
    await t.seller.desk.accept(id)
    t.now = NOW + 86_400
    await t.run(async () => (await t.buyer.state()) === 'accepted')
    await t.run(async () => t.now > NOW + 87_400)
    expect((await t.buyer.view()).record).toMatchObject({ lockApproved: false, attempts: [] })
    await t.buyer.desk.approveLock(id)
    await t.run(t.both('locked'))
  }, 60_000)
})

describe('backup', () => {
  it('shows no key, opens only with the same seed, and finishes a locked trade on a new phone', async () => {
    const t = new Table(w)
    const id = await t.lock()
    const plain = [...t.buyer.store.text.values()].join()
    const { record } = await t.buyer.view()
    for (const name of [record.tradeKeyName, record.contractKeyName, 'backup']) expect(plain).not.toContain(t.buyer.keys.secretHex(name))
    const file = await exportBackup(t.buyer.store, t.buyer.keys)
    expect(file).not.toContain(id)
    await expect(openBackup(file, new KeyRing('a3'.repeat(32)))).rejects.toThrow('different wallet')
    await expect(openBackup('{}', t.buyer.keys)).rejects.toThrow('not a BFire backup')
    t.buyer.store.text.clear()
    t.buyer.restart()
    const { trades, listings } = await openBackup(file, t.buyer.keys)
    await t.buyer.desk.restore(trades, listings)
    await t.run(t.both('locked'))
    await t.buyer.desk.release(id)
    await t.run(t.both('settled'))
    expect(t.balances()).toEqual([60_000, 200_000])
  }, 60_000)

  it('makes unknown signatures useless, and starts no lock from an old backup', async () => {
    const t = new Table(w)
    const id = await t.start()
    await t.run(async () => (await t.seller.state()) === 'offered')
    const file = await exportBackup(t.seller.store, t.seller.keys)
    await t.seller.desk.accept(id)
    await t.run(async () => (await t.seller.store.trades())[0]!.attempts.some(({ signedAt }) => signedAt))
    expect(await t.buyer.state()).toBe('accepted')
    // The seller signed after the backup, and the phone is lost.
    t.seller.store.text.clear()
    t.seller.restart()
    const { trades, listings } = await openBackup(file, t.seller.keys)
    await t.seller.desk.restore(trades, listings)
    await t.seller.round()
    expect(t.operator.ledger.balance(w.seller.payout)).toBe(100_000)
    for (const tag of ['c1', 'c2']) expect(t.operator.ledger.coins.has(`${tag.repeat(32)}:0`)).toBe(false)
    await t.run(async () => t.now > NOW + 5_000, { seconds: 60 })
    expect(await t.buyer.state()).toBe('accepted')
    expect(t.balances()).toEqual([160_000, 100_000])
  }, 60_000)

  it('a restored trade starts no lock, and a new trade waits until the coins moved', async () => {
    const t = new Table(w)
    t.mint(w.seller, 100_000, 'f1')
    const id = await t.start()
    await t.run(async () => (await t.seller.state()) === 'offered')
    await t.seller.desk.accept(id)
    for (const wrap of t.take(t.buyer)) await t.buyer.desk.receive(wrap)
    const file = await openBackup(await exportBackup(t.buyer.store, t.buyer.keys), t.buyer.keys)
    t.buyer.store.text.clear()
    const { wallet } = t.buyer.parts()
    let moves = false
    t.buyer.extra = { wallet: { ...wallet, coins: async (until) => { if (!until && !moves) throw new Error('offline'); return wallet.coins(until) } } }
    t.buyer.restart()
    await t.buyer.desk.restore(file.trades, file.listings)
    const next = await t.buyer.desk.offer(t.listing, { ...t.terms(), price: 90_000 })
    await t.run(async () => Boolean(await t.seller.store.trade(next)))
    await t.seller.desk.accept(next)
    await t.run(async () => t.now > NOW + 2_000, { seconds: 30 })
    for (const trade of [id, next]) expect((await t.buyer.store.trade(trade))!.attempts).toEqual([])
    expect((await t.buyer.store.trade(next))!.fault).toContain('must move first')
    moves = true
    await t.run(async () => (await t.buyer.desk.get(next))?.trade.state === 'locked', { seconds: 30 })
    expect((await t.buyer.store.trade(id))!.attempts).toEqual([])
  }, 60_000)

  it('never replaces a trade that is already there', async () => {
    const t = new Table(w)
    const id = await t.start()
    const { trades } = await openBackup(await exportBackup(t.buyer.store, t.buyer.keys), t.buyer.keys)
    await t.run(async () => (await t.seller.state()) === 'offered')
    await t.seller.desk.accept(id)
    await t.run(t.both('locked'))
    await t.buyer.desk.restore(trades, [])
    expect(await t.buyer.state()).toBe('locked')
    expect((await t.buyer.view()).record.restored).toBeUndefined()
  }, 60_000)

  it('a seller finds the funds with a backup from before its own accept, and the buyer can release', async () => {
    const t = new Table(w)
    const id = await t.start()
    await t.run(async () => (await t.seller.state()) === 'offered')
    const file = await openBackup(await exportBackup(t.seller.store, t.seller.keys), t.seller.keys)
    await t.seller.desk.accept(id)
    await t.run(t.both('locked'))
    t.seller.store.text.clear()
    t.seller.restart()
    await t.seller.desk.restore(file.trades, file.listings)
    await t.run(t.both('locked'))
    // The buyer gets the accept again, because both devices must name the same message.
    await t.run(async () => (await t.buyer.view()).record.received.filter(({ type }) => type === 'accept').length === 2)
    await t.buyer.desk.release(id)
    await t.run(t.both('settled'))
    expect(t.balances()).toEqual([60_000, 200_000])
  }, 60_000)

  it('a restored seller that never accepted finds nothing, and keeps the offer until the deadline', async () => {
    const t = new Table(w)
    const id = await t.start()
    await t.run(async () => (await t.seller.state()) === 'offered')
    const file = await openBackup(await exportBackup(t.seller.store, t.seller.keys), t.seller.keys)
    t.seller.store.text.clear()
    t.seller.restart()
    await t.seller.desk.restore(file.trades, file.listings)
    await t.seller.round()
    expect(await t.seller.state()).toBe('offered')
    expect((await t.seller.view()).record.sent).toEqual([])
    t.now = NOW + 2 * 86_400
    await t.seller.round()
    expect((await t.seller.view()).record).toMatchObject({ id, restored: true })
    expect((await t.seller.view()).record.closed).toBeUndefined()
    t.now = DEADLINE + 60
    await t.seller.round()
    expect((await t.seller.view()).record.closed).toBe(true)
  }, 60_000)

  it('a restored buyer waits for the accept until the deadline, also after its offer expired', async () => {
    const t = new Table(w)
    const id = await t.start()
    const file = await openBackup(await exportBackup(t.buyer.store, t.buyer.keys), t.buyer.keys)
    await t.run(async () => (await t.seller.state()) === 'offered')
    await t.seller.desk.accept(id)
    const accept = [...t.queue]
    await t.run(t.both('locked'))
    t.buyer.store.text.clear()
    t.buyer.restart()
    await t.buyer.desk.restore(file.trades, file.listings)
    t.now = NOW + 2 * 86_400
    await t.buyer.round()
    expect(await t.buyer.state()).toBe('ended')
    const tradeKey = t.buyer.keys.publicKey((await t.buyer.view()).record.tradeKeyName)
    expect((await t.buyer.desk.inboxes()).some(({ key }) => key === tradeKey)).toBe(true)
    // The relay still has the message.
    for (const wrap of accept) await t.buyer.desk.receive(wrap)
    await t.run(t.both('locked'))
    await t.buyer.desk.release(id)
    await t.run(t.both('settled'))
  }, 60_000)
})

describe('after the review of package 4', () => {
  const offerOf = (t: Table, change: Record<string, unknown> = {}) => t.buyer.desk.offer(t.listing, { ...t.terms(), ...change })

  it('takes no offer that lives longer than its listing', async () => {
    const t = new Table(w)
    await t.seller.desk.addListing(t.listing)
    await expect(offerOf(t, { expires: NOW + 10 * 86_400 + 1 })).rejects.toThrow('after the listing')
    // An app that breaks the rule: the same listing with a later expiry on its side only.
    const longer = { ...t.listing, tags: t.listing.tags.map((tag) => (tag[0] === 'expiration' ? ['expiration', String(NOW + 90 * 86_400)] : tag)) }
    const event = finalizeEvent({ kind: longer.kind, created_at: longer.created_at, content: longer.content, tags: longer.tags }, generateSecretKey())
    const [record] = await t.seller.store.listings()
    await t.buyer.desk.offer(event, { ...t.terms(), expires: NOW + 60 * 86_400 })
    await t.seller.store.saveListing({ ...record!, address: `30402:${event.pubkey}:bitaxe` })
    await t.seller.receive()
    expect(await t.seller.store.trades()).toEqual([])
    await t.buyer.desk.offer(event, { ...t.terms(), expires: NOW + 86_400 })
    await t.seller.receive()
    expect(await t.seller.store.trades()).toHaveLength(1)
  }, 60_000)

  it('a full list never removes an answered or a restored offer, and removes withdrawn offers first', async () => {
    const t = new Table(w)
    await t.seller.desk.addListing(t.listing)
    const answered = await offerOf(t)
    await t.seller.receive()
    await t.seller.desk.accept(answered)
    const template = (await t.seller.store.trade(await (async () => { const id = await offerOf(t, { price: 99_000 }); await t.seller.receive(); return id })()))!
    const add = (id: string, extra: object) => t.seller.store.saveTrade({ ...template, id, ...extra })
    await t.seller.store.deleteTrade(template.id)
    await add('restored', { restored: true, offeredAt: 0 })
    await add('withdrawn', { closed: true, offeredAt: NOW + 5 })
    for (let i = 0; i < MAX_OPEN_OFFERS_PER_LISTING - 1; i++) await add(`open${i}`, { offeredAt: NOW - 200 + i })
    const ids = async () => (await t.seller.store.trades()).map(({ id }) => id)
    const first = await offerOf(t, { price: 98_000 })
    await t.seller.receive()
    expect(await ids()).toEqual(expect.arrayContaining([answered, 'restored', 'open0', first]))
    expect(await ids()).not.toContain('withdrawn')
    const second = await offerOf(t, { price: 97_000 })
    await t.seller.receive()
    expect(await ids()).toEqual(expect.arrayContaining([answered, 'restored', 'open1', first, second]))
    expect(await ids()).not.toContain('open0')
  }, 60_000)

  it('removes an offer that lapsed without an answer', async () => {
    const t = new Table(w)
    await t.seller.desk.addListing(t.listing)
    await offerOf(t, { expires: NOW + 60 })
    await t.seller.receive()
    t.now += 60
    await t.seller.desk.tick()
    expect(await t.seller.store.trades()).toEqual([])
  }, 60_000)

  it('finds the funds after a restore, also if somebody sent a small amount to the contract', async () => {
    const t = new Table(w)
    const id = await t.start()
    await t.run(async () => (await t.seller.state()) === 'offered')
    await t.seller.desk.accept(id)
    for (const wrap of t.take(t.buyer)) await t.buyer.desk.receive(wrap)
    const file = await openBackup(await exportBackup(t.buyer.store, t.buyer.keys), t.buyer.keys)
    await t.run(t.both('locked'))
    const [, lock] = [...t.operator.ledger.coins].find(([, { value }]) => value === 250_000)!
    // Later in the list than the lock, so it would be the newest.
    t.operator.seen.set(`${'dd'.repeat(32)}:0`, { ...lock, value: 330 })
    t.buyer.store.text.clear()
    t.buyer.restart()
    await t.buyer.desk.restore(file.trades, file.listings)
    await t.run(t.both('locked'), { rounds: 5 })
  }, 60_000)

  it('completes a signed release after the deadline, and does not pay the fallback', async () => {
    const t = new Table(w)
    const id = await t.lock()
    await t.buyer.desk.release(id)
    t.now = DEADLINE + 60
    await t.run(async () => (await t.seller.state()) === 'settled', { only: t.seller })
    expect(t.balances()).toEqual([60_000, 200_000])
  }, 60_000)

  it('counts the time of a lock signature from its arrival, if its message claims a later time', async () => {
    const t = new Table(w)
    const id = await t.start()
    await t.run(async () => (await t.seller.state()) === 'offered')
    await t.seller.desk.accept(id)
    // The operator does not take the lock, so the buyer signs and must give up later.
    const real = t.buyer.parts().service
    t.buyer.extra = { service: (operator) => Object.assign(Object.create(real(operator)) as object, { submit: async () => { throw new TypeError('fetch failed') } }) as never }
    t.buyer.restart()
    await t.run(async () => Boolean((await t.buyer.view()).record.attempts[0]?.signedAt))
    const { record } = await t.buyer.view()
    const sign = record.received.find((m) => (m.body.contract as { step?: string } | undefined)?.step === 'sign')!
    sign.createdAt += 5 * 86_400
    await t.buyer.store.saveTrade(record)
    expect(record.attempts[0]!.signSeenAt).toBeGreaterThan(NOW)
    t.buyer.extra = {}
    t.buyer.restart()
    t.operator.ledger.now += 700
    await t.run(async () => Boolean((await t.buyer.view()).record.attempts[0]?.dead), { only: t.buyer })
  }, 60_000)

  it('does not call a lock dead when the operator shows only a checkpoint', async () => {
    const answer = (extra: object) => new BondService({} as never, { getVtxos: async () => ({ vtxos: [{ txid: 'aa'.repeat(32), vout: 0, value: 1, script: '', status: { confirmed: true }, createdAt: new Date(), isSpent: true, isUnrolled: false, isSwept: false, ...extra }] }) } as never)
    const coin = { txid: 'aa'.repeat(32), vout: 0 }
    expect(await answer({ spentBy: 'cd'.repeat(32) }).spender(coin)).toBe('unknown')
    expect(await answer({ spentBy: 'cd'.repeat(32), arkTxId: 'ef'.repeat(32) }).spender(coin)).toBe('ef'.repeat(32))
    expect(await answer({ settledBy: 'ab'.repeat(32) }).spender(coin)).toBe('ab'.repeat(32))
  })
})

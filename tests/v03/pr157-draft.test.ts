import { beforeAll, describe, expect, it } from 'vitest'
import { generateSecretKey, getPublicKey } from 'nostr-tools/pure'
import { openCopyWrap, wrapCopy, type CopyState } from '../../src/state/v03/copies'
import { MAX_OPEN_OFFERS_PER_LISTING } from '../../src/state/v03/record'
import { Table } from './desks'
import { NOW, makeWorld, type World } from './world'

let w: World
beforeAll(async () => { w = await makeWorld() })
const copyKey = (phone: { keys: { publicKey(name: string): string } }) => phone.keys.publicKey('copy')
const bytes = (wraps: unknown[]) => wraps.reduce((sum: number, wrap) => sum + JSON.stringify(wrap).length, 0)

describe('draft of #157', () => {
  it('D1: an offer that nobody answered stays removed when the device reads its own copies', async () => {
    const t = new Table(w)
    await t.seller.desk.addListing(t.listing)
    for (let i = 0; i < MAX_OPEN_OFFERS_PER_LISTING + 10; i++) await t.buyer.desk.offer(t.listing, { ...t.terms(), price: 100_000 + i, expires: NOW + 600 })
    const offers = t.queue.filter((wrap) => wrap.tags[0]![1] === t.seller.desk.listingKey('bitaxe'))
    t.queue.length = 0
    for (const wrap of offers) await t.seller.desk.receive(wrap)
    for (let i = 0; i < 3; i++) { await t.seller.desk.tick(); t.now += 15 }
    const copies = t.queue.filter((wrap) => wrap.tags[0]![1] === copyKey(t.seller))
    expect(copies).toEqual([])
    const kept = (await t.seller.store.trades())[0]!
    t.now = NOW + 1_000
    await t.seller.desk.tick()
    expect(await t.seller.store.trades()).toHaveLength(0)
    const { wrapCopy } = await import('../../src/state/v03/copies')
    const made = wrapCopy({
      payload: { v: 1, trade: kept.id, state: { n: 1, role: 'seller', peer: kept.peer, relays: kept.relays, tradeKeyName: kept.tradeKeyName, contractKeyName: kept.contractKeyName, listing: kept.listing, lockApproved: false, attempts: [], fallbacks: {}, offer: kept.offerRumor } },
      secret: t.seller.keys.secret('copy'), self: t.seller.keys.publicKey('copy'), keepUntil: NOW, now: NOW,
    })
    for (const wrap of made) await t.seller.desk.receive(wrap)
    await t.seller.desk.tick()
    expect((await t.seller.store.trades()).length).toBe(0)
  }, 120_000)

  it('D2: a trade that comes only from copies also moves the wallet coins one time', async () => {
    const t = new Table(w)
    const id = await t.start()
    await t.run(async () => (await t.seller.state()) === 'offered')
    const all = t.published.filter((wrap) => wrap.tags[0]![1] === copyKey(t.buyer))
    t.buyer.store.text.clear()
    t.buyer.restart()
    // Copies are read only after the restore starts.
    await t.buyer.desk.restore()
    for (const wrap of all) await t.buyer.desk.receive(wrap)
    const record = await t.buyer.store.trade(id)
    expect(record?.restored).toBe(true)
    expect(await t.buyer.store.flag('refresh')).toBe(true)
  }, 60_000)

  it('D3: chat of the peer does not make this device publish much more than it got', async () => {
    const t = new Table(w)
    const id = await t.lock()
    t.queue.length = 0
    let sent = 0
    let copied = 0
    for (let i = 0; i < 30; i++) {
      await t.buyer.desk.send(id, 'chat/1/text', { text: `${i} ${'x'.repeat(20_000)}` })
      const mine = t.queue.filter((wrap) => wrap.tags[0]![1] === t.seller.desk.listingKey('bitaxe'))
      sent += bytes(mine)
      t.queue.length = 0
      for (const wrap of mine) await t.seller.desk.receive(wrap)
      await t.seller.desk.tick()
      copied += bytes(t.queue.filter((wrap) => wrap.tags[0]![1] === copyKey(t.seller)))
      t.queue.length = 0
      t.now += 20
    }
    expect(copied).toBeLessThan(sent * 3)
  }, 120_000)

  it('D5: an old copy does not undo a newer choice of the user on a device that was never restored', async () => {
    const t = new Table(w)
    const id = await t.lock()
    const { deadline } = (await t.buyer.view()).trade.agreement!.params as { deadline: number }
    await t.buyer.desk.allowDeadline(id, deadline + 100_000)
    await t.buyer.desk.allowDeadline(id, deadline)
    expect((await t.buyer.store.trade(id))!.deadlineLimit).toBe(deadline)
    for (const wrap of t.published.filter((item) => item.tags[0]![1] === copyKey(t.buyer))) await t.buyer.desk.receive(wrap)
    expect((await t.buyer.store.trade(id))!.restored).toBeUndefined()
    expect((await t.buyer.store.trade(id))!.deadlineLimit).toBe(deadline)
  }, 60_000)

  it('D4: each wrap stays below the 65,535 byte limit of older NIP-44 libraries', () => {
    const secret = generateSecretKey(); const self = getPublicKey(secret)
    const state = { n: 1, role: 'buyer', peer: 'aa', relays: [], tradeKeyName: 'a', contractKeyName: 'b', listing: { content: 'é"'.repeat(25_000) }, lockApproved: false, attempts: [], fallbacks: {} } as CopyState
    const wraps = wrapCopy({ payload: { v: 1, trade: 'aa'.repeat(32), state }, secret, self, keepUntil: NOW, now: NOW })
    expect(wraps.every((wrap) => openCopyWrap(wrap, secret, self))).toBe(true)
    // A seal over 65,535 bytes needs the long form of NIP-44. Its wrap has more than 87,472 base64 characters.
    expect(Math.max(...wraps.map((wrap) => wrap.content.length))).toBeLessThanOrEqual(87_472)
  })

  it('D5: during a restore, copies that arrive out of order keep the newest choice', async () => {
    const t = new Table(w)
    const id = await t.lock()
    const { deadline } = (await t.buyer.view()).trade.agreement!.params as { deadline: number }
    await t.buyer.desk.allowDeadline(id, deadline + 100_000)
    await t.buyer.desk.tick()
    await t.buyer.desk.allowDeadline(id, deadline)
    await t.buyer.desk.tick()
    const copies = t.published.filter((wrap) => wrap.tags[0]![1] === copyKey(t.buyer))
    t.buyer.store.text.clear()
    t.buyer.restart()
    await t.buyer.desk.restore()
    for (const wrap of [...copies].reverse()) await t.buyer.desk.receive(wrap)
    expect((await t.buyer.store.trade(id))!.deadlineLimit).toBe(deadline)
  }, 60_000)

  it('a restore from copies alone sets refresh before the first record', async () => {
    const t = new Table(w)
    await t.start()
    await t.run(async () => (await t.seller.state()) === 'offered')
    const copies = t.published.filter((wrap) => wrap.tags[0]![1] === copyKey(t.buyer))
    t.buyer.store.text.clear()
    t.buyer.restart()
    await t.buyer.desk.restore()
    expect(await t.buyer.store.trades()).toEqual([])
    expect(await t.buyer.store.flag('refresh')).toBe(true)
    for (const wrap of copies) await t.buyer.desk.receive(wrap)
    expect((await t.buyer.store.trades()).length).toBeGreaterThan(0)
    expect(await t.buyer.store.flag('refresh')).toBe(true)
  }, 60_000)
})

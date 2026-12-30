/** Proof tests for the review of #157 at 3bd5622. A relay gives each wrap one time, in any order. */
import { beforeAll, describe, expect, it, vi } from 'vitest'
import { exportBackup, openBackup } from '../../src/state/v03/backup'
import { openCopyWrap } from '../../src/state/v03/copies'
import { Table, type Phone } from './desks'
import { NOW, makeWorld, type World } from './world'

const subscribeEvents = vi.fn(() => ({ close: () => {} }))
vi.mock('../../src/nostr/relays', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../src/nostr/relays')>()
  return { ...actual, subscribeEvents: (...args: unknown[]) => subscribeEvents(...args) }
})

let w: World
beforeAll(async () => { w = await makeWorld() })
const isCopy = (phone: Phone) => (wrap: { tags: string[][] }) => wrap.tags[0][1] === phone.keys.publicKey('copy')
const lose = async (phone: Phone, file?: Awaited<ReturnType<typeof openBackup>>) => {
  phone.store.text.clear()
  phone.restart()
  await phone.desk.restore(file?.trades ?? [], file?.listings ?? [])
}
const backup = async (phone: Phone) => openBackup(await exportBackup(phone.store, phone.keys), phone.keys)
/** Only the wraps for keys that this desk asks for, each one time, as runDesk does it. */
const fromRelay = async (t: Table, phone: Phone, wraps: typeof t.published, seen: Set<string>) => {
  for (let round = 0; round < 6; round++) {
    const keys = new Set((await phone.desk.inboxes()).filter(({ relays }) => relays.length > 0).map(({ key }) => key))
    for (const wrap of wraps) {
      if (seen.has(wrap.id) || !keys.has(wrap.tags[0][1]!)) continue
      seen.add(wrap.id)
      await phone.desk.receive(wrap)
    }
    await phone.desk.tick().catch(() => {})
  }
}

describe('review of #157', () => {
  it('R1: a state copy that arrives without the offer copy does not stop the whole desk', async () => {
    const t = new Table(w)
    await t.lock()
    const copies = t.published.filter(isCopy(t.buyer))
    const state = copies.filter((wrap) => openCopyWrap(wrap, t.buyer.keys.secret('copy'), t.buyer.keys.publicKey('copy'))?.payload?.state)
    await lose(t.buyer)
    await t.buyer.desk.receive(state[0]!)
    // runDesk calls inboxes() in each turn, before tick(). If it throws, no trade of this user continues.
    await expect(t.buyer.desk.inboxes()).resolves.toBeDefined()
    await expect(t.buyer.desk.list()).resolves.toHaveLength(1)
  }, 60_000)

  it('R2: a restore from the seed alone knows a relay to read the copies from', async () => {
    const t = new Table(w)
    await t.lock()
    await lose(t.buyer)
    const inbox = (await t.buyer.desk.inboxes()).find(({ key }) => key === t.buyer.keys.publicKey('copy'))
    expect(inbox?.relays.length).toBeGreaterThan(0)
  }, 60_000)

  it('R3: the seller finds a locked trade if the messages of the buyer arrive before the copies', async () => {
    const t = new Table(w)
    await t.seller.desk.addListing(t.listing)
    const file = await backup(t.seller) // The listing is there, the trade is not.
    await t.lock()
    // The phone is lost, and the restore is after the offer expired.
    t.now = NOW + 2 * 86_400
    await lose(t.seller, file)
    const own = isCopy(t.seller)
    const wraps = [...t.published.filter((wrap) => !own(wrap)), ...t.published.filter(own)]
    await fromRelay(t, t.seller, wraps, new Set())
    expect(await t.seller.state()).toBe('locked')
    expect((await t.seller.view()).record.received.some((message) => message.type === 'lock')).toBe(true)
  }, 60_000)

  it('R4: opening an offer does not overwrite an answer that is in progress on another offer', async () => {
    const t = new Table(w)
    await t.seller.desk.addListing(t.listing)
    const ids: string[] = []
    for (let i = 0; i < 21; i++) {
      ids.push(await t.buyer.desk.offer(t.listing, { ...t.terms(), price: 100_000 + i }))
      await t.seller.receive()
      if (i < 20) await t.seller.desk.open(ids[i]!)
      t.now += 1
    }
    // The store is slow for one read, as IndexedDB can be, and the seller accepts the oldest offer at that moment.
    const { store } = t.seller
    const trades = store.trades
    let once = true
    store.trades = async () => {
      const all = await trades()
      if (once) { once = false; await t.seller.desk.accept(ids[0]!) }
      return all
    }
    t.seller.restart()
    await t.seller.desk.open(ids[20]!)
    store.trades = trades
    expect((await store.trade(ids[0]!))!.sent.map(({ rumor }) => JSON.parse(rumor.content).type ?? 'accept')).toHaveLength(1)
  }, 60_000)

  it('R5: an offer that the seller opened also leaves the store after it lapsed', async () => {
    const t = new Table(w)
    await t.seller.desk.addListing(t.listing)
    const id = await t.buyer.desk.offer(t.listing, { ...t.terms(), expires: NOW + 60 })
    await t.seller.receive()
    await t.seller.desk.open(id)
    t.now += 61
    await t.seller.desk.tick()
    expect(await t.seller.store.trades()).toEqual([])
  }, 60_000)

  it('control: with the copies first, the same seller finds the trade', async () => {
    const t = new Table(w)
    await t.seller.desk.addListing(t.listing)
    const file = await backup(t.seller)
    await t.lock()
    t.now = NOW + 2 * 86_400
    await lose(t.seller, file)
    const own = isCopy(t.seller)
    await fromRelay(t, t.seller, [...t.published.filter(own), ...t.published.filter((wrap) => !own(wrap))], new Set())
    expect(await t.seller.state()).toBe('locked')
  }, 60_000)

  it('R6: while restoring, the desk asks the relays without a start time', async () => {
    const { runDesk } = await import('../../src/state/v03/browser')
    const t = new Table(w)
    await t.lock()
    await lose(t.buyer)
    subscribeEvents.mockClear()
    const stop = runDesk(t.buyer.desk)
    await vi.waitFor(() => expect(subscribeEvents.mock.calls.length).toBeGreaterThan(0))
    expect(subscribeEvents.mock.calls.every((call) => !('since' in (call[0] as object)))).toBe(true)
    stop()
    for (const wrap of t.published) await t.buyer.desk.receive(wrap)
    await t.buyer.desk.endRestore()
    subscribeEvents.mockClear()
    const again = runDesk(t.buyer.desk)
    await vi.waitFor(() => expect(subscribeEvents.mock.calls.length).toBeGreaterThan(0))
    expect(subscribeEvents.mock.calls.every((call) => typeof (call[0] as { since?: number }).since === 'number')).toBe(true)
    again()
  }, 60_000)

  it('an incomplete record does not stop inboxes, list or tick', async () => {
    const t = new Table(w)
    const id = await t.lock()
    const record = (await t.buyer.store.trade(id))!
    await t.buyer.store.saveTrade({ ...record, sent: [], received: [], offerRumor: undefined })
    t.buyer.restart()
    await expect(t.buyer.desk.inboxes()).resolves.toBeDefined()
    await expect(t.buyer.desk.list()).resolves.toEqual([])
    await expect(t.buyer.desk.tick()).resolves.toBeUndefined()
  }, 60_000)
})

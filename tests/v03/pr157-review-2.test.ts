/** Proof tests for the second review of #157, at 7e09968. */
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { exportBackup, openBackup } from '../../src/state/v03/backup'
import { Table, type Phone } from './desks'
import { NOW, makeWorld, rng, type World } from './world'

const calls = vi.hoisted(() => ({ opened: [] as { filter: { since?: number; '#p'?: string[] } }[], closed: 0 }))
vi.mock('../../src/nostr/relays', () => ({
  publishEvent: vi.fn(),
  subscribeEvents: (filter: { since?: number }) => { calls.opened.push({ filter }); return { close: () => { calls.closed++ } } },
  queryEvents: async () => [],
  onRelayReconnect: () => () => undefined,
}))

let w: World
beforeAll(async () => { w = await makeWorld() })
beforeEach(() => { calls.opened.length = 0; calls.closed = 0 })
afterEach(() => vi.useRealTimers())
const isCopy = (phone: Phone) => (wrap: { tags: string[][] }) => wrap.tags[0]![1] === phone.keys.publicKey('copy')

describe('second review of #157', () => {
  it('S1: a normal device keeps its subscriptions open', async () => {
    const { runDesk } = await import('../../src/state/v03/browser')
    vi.useFakeTimers({ now: NOW * 1_000 })
    const desk = { inboxes: async () => [{ key: 'aa', relays: ['wss://a.example'] }], restoring: async () => false, tick: async () => {}, receive: async () => null }
    const stop = runDesk(desk as never)
    await vi.advanceTimersByTimeAsync(60_000)
    const { opened, closed } = calls
    stop()
    expect(closed).toBe(0)
    expect(opened).toHaveLength(1)
  })

  /** runDesk does not wait for one message before it gives the next one to the desk. */
  const together = async (t: Table, phone: Phone, wraps: typeof t.published) => {
    const seen = new Set<string>()
    for (let round = 0; round < 6; round++) {
      const keys = new Set((await phone.desk.inboxes()).filter(({ relays }) => relays.length > 0).map(({ key }) => key))
      const next = wraps.filter((wrap) => !seen.has(wrap.id) && keys.has(wrap.tags[0]![1]!))
      next.forEach(({ id }) => seen.add(id))
      await Promise.all(next.map((wrap) => phone.desk.receive(wrap)))
      await phone.desk.tick().catch(() => {})
    }
  }
  it('S2: messages that arrive at the same time during a restore are not lost', async () => {
    const t = new Table(w)
    await t.seller.desk.addListing(t.listing)
    const file = await openBackup(await exportBackup(t.seller.store, t.seller.keys), t.seller.keys)
    const id = await t.lock()
    await t.buyer.desk.propose(id, { amend: { price: 101_000, params: { buyerDeposit: 49_000 } } })
    await t.run(async () => (await t.seller.view()).trade.proposals.length > 0)
    const want = (await t.seller.store.trade(id))!
    const wanted = [want.sent.map(({ rumor }) => rumor.id).sort(), want.received.map((m) => m.id).sort()]
    t.now = NOW + 2 * 86_400
    const lost: string[] = []
    for (let seed = 1; seed <= 20; seed++) {
      t.seller.store.text.clear()
      t.seller.restart()
      await t.seller.desk.restore(file.trades, file.listings)
      const own = isCopy(t.seller)
      const mixed = rng(seed).shuffle([...t.published])
      const wraps = seed % 2 ? mixed : [...mixed.filter((x) => !own(x)), ...mixed.filter(own)]
      await together(t, t.seller, wraps)
      const record = await t.seller.store.trade(id)
      const sent = wanted[0]!.filter((x) => !record?.sent.some(({ rumor }) => rumor.id === x)).length
      const received = wanted[1]!.filter((x) => !record?.received.some((m) => m.id === x)).length
      if (!record || sent || received) lost.push(`seed ${seed}: ${record ? '' : 'no record '}sent -${sent} received -${received}`)
    }
    expect(lost).toEqual([])
  }, 200_000)
})

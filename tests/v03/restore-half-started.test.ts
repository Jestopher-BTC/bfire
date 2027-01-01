import { beforeAll, describe, expect, it } from 'vitest'
import { Table } from './desks'
import { makeWorld, type World } from './world'

let w: World
beforeAll(async () => { w = await makeWorld() })

describe('half-started v0.3 restore', () => {
  it('clears restore mode when the flag is set and no restore payload was saved', async () => {
    const t = new Table(w)
    await t.seller.store.setFlag('restoring', true)
    await t.seller.store.setFlag('refresh', true)
    expect(await t.seller.desk.restoring()).toBe(true)
    await t.seller.desk.clearHalfStartedRestore()
    expect(await t.seller.desk.restoring()).toBe(false)
    expect(await t.seller.store.flag('refresh')).toBe(false)
  })

  it('keeps a restore that actually started', async () => {
    const t = new Table(w)
    await t.seller.desk.restore()
    await t.seller.desk.clearHalfStartedRestore()
    expect(await t.seller.desk.restoring()).toBe(true)
    await t.seller.desk.endRestore()
    expect(await t.seller.desk.restoring()).toBe(false)
  })

  it('still publishes the seller accept while restore mode is on', async () => {
    const t = new Table(w)
    const id = await t.start()
    await t.run(async () => (await t.seller.state()) === 'offered')
    await t.seller.desk.restore()
    expect(await t.seller.desk.restoring()).toBe(true)
    expect((await t.seller.view()).record.restored).not.toBe(true)
    const before = t.published.length
    await t.seller.desk.accept(id)
    expect((await t.seller.state()) === 'accepted').toBe(true)
    expect(t.published.length).toBeGreaterThan(before)
    await t.buyer.desk.restore()
    await t.run(async () => (await t.buyer.state()) === 'accepted')
    expect(await t.buyer.state()).toBe('accepted')
  }, 60_000)
})

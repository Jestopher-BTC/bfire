import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { exportDiagnosticLog, resetDiagLogForTests, setDiagEnabled } from '../../src/lib/diagLog'
import { resetTradeFaultLogForTests } from '../../src/lib/tradeFaultLog'
import { Table } from './desks'
import { NOW, makeWorld, type World } from './world'

let w: World
beforeAll(async () => { w = await makeWorld() })

beforeEach(() => {
  resetDiagLogForTests()
  resetTradeFaultLogForTests()
  setDiagEnabled(true)
})

afterEach(() => {
  resetDiagLogForTests()
  resetTradeFaultLogForTests()
})

describe('trade fault logging', () => {
  it('logs the operator failure from look() with the call name, then logs when it clears', async () => {
    const t = new Table(w)
    await t.lock()
    t.operator.online = false
    await t.run(async () => t.now > NOW + 5_000, { seconds: 100 })
    const fault = (await t.buyer.view()).record.fault
    expect(fault).toContain('fetch failed')
    const warned = exportDiagnosticLog().entries.filter((entry) => entry.event === 'v03-fault')
    expect(warned.length).toBeGreaterThan(0)
    expect(warned[0]?.category).toBe('trade')
    expect(warned[0]?.level).toBe('warn')
    expect(warned[0]?.data?.tradeId).toBe((await t.buyer.view()).record.id)
    expect(warned[0]?.data?.fault).toBe(fault)
    expect(warned[0]?.data?.call).toBe('follow')
    expect(String(warned[0]?.data?.error ?? '')).toMatch(/fetch failed/)
    const same = warned.filter((entry) => entry.data?.fault === fault)
    expect(same.length).toBe(1)

    t.operator.online = true
    await t.buyer.desk.work((await t.buyer.view()).record.id)
    const cleared = exportDiagnosticLog().entries.filter((entry) => entry.event === 'v03-fault-cleared' || entry.event === 'v03-operator-back')
    expect(cleared.length).toBeGreaterThan(0)
    expect((await t.buyer.view()).record.fault).toBeUndefined()
    expect((await t.buyer.view()).record.operatorAway).toBeUndefined()
  }, 60_000)

  it('logs a copy that was not sent, without changing the fault text', async () => {
    const t = new Table(w)
    const id = await t.start()
    t.buyer.extra = {
      publish: async (wrap, _relays, type) => {
        if (type === 'copy') throw new Error('relay.primal.net rejected: invalid: gift wrap larger than 32768 bytes')
        t.publish(wrap)
      },
    }
    t.buyer.restart()
    const stored = (await t.buyer.store.trade(id))!
    stored.copiedState = 'stale'
    stored.lookAt = 0
    delete stored.copyAt
    if (stored.sent[0]) stored.sent[0].nextAt = 0
    await t.buyer.store.saveTrade(stored)
    await t.buyer.desk.tick()
    const record = (await t.buyer.view()).record
    expect(record.fault).toMatch(/^A copy was not sent:/)
    const entry = exportDiagnosticLog().entries.find((item) => item.event === 'v03-fault' && String(item.data?.fault).startsWith('A copy was not sent:'))
    expect(entry?.data?.call).toBe('copy')
    expect(String(entry?.data?.error ?? entry?.data?.fault)).toMatch(/32768|copy was not sent/)
  }, 60_000)
})

import { beforeAll, describe, expect, it } from 'vitest'
import { exportDiagnosticLog, resetDiagLogForTests, setDiagEnabled } from '../../src/lib/diagLog'
import { rememberV03Trades, resetV03ProtocolLogsForTests, v03ProtocolLogs } from '../../src/lib/v03ProtocolLogs'
import { Table } from './desks'
import { makeWorld, type World } from './world'

let w: World
beforeAll(async () => { w = await makeWorld() })

describe('v0.3 send order and logs', () => {
  it('still sends the peer message when the backup copy fails', async () => {
    const t = new Table(w)
    await t.seller.desk.addListing(t.listing)
    const copy = t.buyer.keys.publicKey('copy')
    t.buyer.extra = {
      publish: async (wrap) => {
        if (wrap.tags[0]?.[1] === copy) throw new Error('copy relay failed')
        t.publish(wrap)
      },
    }
    t.buyer.restart()
    await t.buyer.desk.offer(t.listing, t.terms())
    const listingKey = t.seller.desk.listingKey('bitaxe')
    expect(t.published.some((wrap) => wrap.tags[0]?.[1] === listingKey)).toBe(true)
  })

  it('logs whether a wrap was applied or dropped, with the trade state', async () => {
    const store = new Map<string, string>()
    Object.defineProperty(globalThis, 'localStorage', {
      configurable: true,
      value: {
        getItem: (key: string) => (store.has(key) ? store.get(key)! : null),
        setItem: (key: string, value: string) => void store.set(key, String(value)),
        removeItem: (key: string) => void store.delete(key),
        clear: () => store.clear(),
      },
    })
    resetDiagLogForTests()
    setDiagEnabled(true)
    const t = new Table(w)
    await t.seller.desk.addListing(t.listing)
    await t.buyer.desk.offer(t.listing, t.terms())
    const listingKey = t.seller.desk.listingKey('bitaxe')
    const wrap = t.published.find((item) => item.tags[0]?.[1] === listingKey)!
    expect(await t.seller.desk.receive(wrap)).toBeTruthy()
    const junk = { ...wrap, content: 'not-a-wrap' }
    expect(await t.seller.desk.receive(junk)).toBeNull()
    const lines = exportDiagnosticLog().entries.filter((entry) => entry.event === 'v03-receive')
    expect(lines.some((entry) => entry.data?.applied === true && entry.data?.type === 'offer' && entry.data?.state === 'offered')).toBe(true)
    expect(lines.some((entry) => entry.data?.applied === false && typeof entry.data?.reason === 'string')).toBe(true)
    expect(JSON.stringify(lines)).not.toMatch(/nsec|secret/i)
  })

  it('keeps a redacted v0.3 snapshot for protocol log uploads', async () => {
    resetV03ProtocolLogsForTests()
    const t = new Table(w)
    await t.seller.desk.addListing(t.listing)
    await t.buyer.desk.offer(t.listing, t.terms())
    rememberV03Trades(await t.buyer.store.trades())
    const logs = v03ProtocolLogs()
    expect(logs[0]).toMatchObject({ protocol: 'v0.3', role: 'buyer', sent: ['offer'] })
    expect(JSON.stringify(logs)).not.toMatch(/secret|nsec|rumor/i)
  })
})

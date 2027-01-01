import { afterEach, describe, expect, it, vi } from 'vitest'
import { finalizeEvent, generateSecretKey } from 'nostr-tools/pure'
import { connectionLight, FAILED_SEND_MS, lastSendResult, LOST_GRACE_MS, resetLastSendForTests } from '../src/lib/connectionLight'
import { publishEvent, publishV03Event, type RelayClient } from '../src/nostr/relays'

const base = { online: true, connected: 5, total: 5, lostForMs: 0, send: null, now: 1_000_000 }
const light = (over: Partial<Parameters<typeof connectionLight>[0]>) => connectionLight({ ...base, ...over }).light

afterEach(resetLastSendForTests)

describe('connection light', () => {
  it('is green while messages can go out, also when some relays are closed', () => {
    expect(light({})).toBe('good')
    expect(light({ connected: 2 })).toBe('good')
    expect(light({ connected: 1, total: 1 })).toBe('good')
    expect(light({ send: { ok: 2, at: base.now } })).toBe('good')
  })

  it('is yellow while it connects, or when only one relay of several is open', () => {
    expect(light({ connected: 0, lostForMs: LOST_GRACE_MS - 1 })).toBe('wait')
    expect(light({ connected: 1 })).toBe('wait')
  })

  it('is red when nothing can go out, or when the last message did not', () => {
    expect(light({ online: false })).toBe('bad')
    expect(light({ connected: 0, lostForMs: LOST_GRACE_MS })).toBe('bad')
    expect(light({ send: { ok: 0, at: base.now - 1_000 } })).toBe('bad')
    expect(light({ send: { ok: 0, at: base.now - FAILED_SEND_MS } })).toBe('good')
  })

  it('turns green when the last message reaches a relay late', async () => {
    const event = finalizeEvent({ kind: 1, created_at: 1, tags: [], content: '' }, generateSecretKey())
    let calls = 0
    const late: RelayClient = { publish: (urls) => urls.map(async () => { if (calls++ === 0) throw new Error('blocked'); return 'ok' }), querySync: async () => [] }
    await publishV03Event(event, ['wss://a.example'], late, 500)
    expect(lastSendResult()?.ok).toBe(0)
    await vi.waitFor(() => expect(lastSendResult()?.ok).toBe(1))
  })

  it('learns the result of a send from both publish paths', async () => {
    const event = finalizeEvent({ kind: 1, created_at: 1, tags: [], content: '' }, generateSecretKey())
    const relays = ['wss://a.example', 'wss://b.example']
    const takes: RelayClient = { publish: (urls) => urls.map(async () => 'ok'), querySync: async () => [] }
    const blocks: RelayClient = { publish: (urls) => urls.map(async () => { throw new Error('blocked') }), querySync: async () => [] }
    await publishEvent(event, relays, blocks, 500)
    expect(lastSendResult()?.ok).toBe(0)
    await publishEvent(event, relays, takes, 500)
    expect(lastSendResult()?.ok).toBeGreaterThan(0)
    await publishV03Event(event, relays, blocks, 500)
    expect(lastSendResult()?.ok).toBe(0)
    await publishV03Event(event, relays, takes, 500)
    expect(lastSendResult()?.ok).toBeGreaterThan(0)
  })
})

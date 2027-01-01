import { afterEach, describe, expect, it, vi } from 'vitest'
import { finalizeEvent, generateSecretKey } from 'nostr-tools/pure'
import { connectionLight, lastSendResult, resetLastSendForTests } from '../src/lib/connectionLight'
import { publishEvent, publishV03Event, type RelayClient } from '../src/nostr/relays'

afterEach(() => {
  resetLastSendForTests()
  vi.useRealTimers()
})

function delayed<T>(value: T, ms: number): Promise<T> {
  return new Promise((resolve) => {
    setTimeout(() => resolve(value), ms)
  })
}

describe('v0.3 background success must not hide a later failed send', () => {
  it('keeps lastSend.ok at 0 after a failed listing publish even if an older v0.3 relay later succeeds', async () => {
    vi.useFakeTimers()
    const event = finalizeEvent({ kind: 1, created_at: 1, tags: [], content: '' }, generateSecretKey())
    const relays = ['wss://a.example', 'wss://b.example', 'wss://c.example']
    const slowThenOk: RelayClient = {
      publish: (urls) =>
        urls.map((url) => (url.includes('c.example') ? delayed('ok', 400) : delayed('ok', 10))),
      querySync: async () => [],
    }
    const pending = publishV03Event(event, relays, slowThenOk, 2000)
    await vi.advanceTimersByTimeAsync(10)
    const v03 = await pending
    expect(v03.ok).toHaveLength(2)

    const blocks: RelayClient = {
      publish: (urls) => urls.map(async () => {
        throw new Error('blocked')
      }),
      querySync: async () => [],
    }
    await publishEvent(event, relays, blocks, 200)
    expect(lastSendResult()?.ok).toBe(0)

    await vi.advanceTimersByTimeAsync(500)
    expect(lastSendResult()?.ok).toBe(0)
    expect(
      connectionLight({
        online: true,
        connected: 5,
        total: 5,
        lostForMs: 0,
        send: lastSendResult(),
        now: Date.now(),
      }).light,
    ).toBe('bad')
  })
})

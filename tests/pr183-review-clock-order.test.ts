// File: tests/pr183-review-clock-order.test.ts
import { afterEach, describe, expect, it, vi } from 'vitest'
import { finalizeEvent, generateSecretKey } from 'nostr-tools/pure'
import { lastSendResult, resetLastSendForTests } from '../src/lib/connectionLight'
import { publishEvent, type RelayClient } from '../src/nostr/relays'

afterEach(() => {
  resetLastSendForTests()
  vi.useRealTimers()
})

// Sends are ordered by wall-clock start time. If the clock steps back (NTP fix, manual change,
// laptop wake), every newer send looks older than the last one and is ignored until the clock catches up.
describe('send ordering survives a wall-clock step back', () => {
  it('still shows a failed send that started after a successful one', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    const relays = ['wss://a.example', 'wss://b.example']
    const works: RelayClient = { publish: (urls) => urls.map(async () => 'ok'), querySync: async () => [] }
    const blocks: RelayClient = {
      publish: (urls) => urls.map(async () => { throw new Error('blocked') }),
      querySync: async () => [],
    }
    vi.setSystemTime(2_000_000_000_000)
    await publishEvent(finalizeEvent({ kind: 1, created_at: 1, tags: [], content: 'a' }, generateSecretKey()), relays, works, 200)
    expect(lastSendResult()?.ok).toBe(2)

    vi.setSystemTime(2_000_000_000_000 - 60_000)
    await publishEvent(finalizeEvent({ kind: 1, created_at: 2, tags: [], content: 'b' }, generateSecretKey()), relays, blocks, 200)
    expect(lastSendResult()?.ok).toBe(0)
  })
})

/**
 * @vitest-environment jsdom
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, render, screen, act } from '@testing-library/react'

vi.mock('../src/state/AppState', () => ({
  useAppState: () => ({ customRelays: [], sandbox: false }),
}))

vi.mock('../src/lib/protocolSyncLog', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/lib/protocolSyncLog')>()
  return {
    ...actual,
    relayConnectionSnapshot: () => [
      { url: 'wss://relay.primal.net', connected: false, lastError: 'disconnected' },
      { url: 'wss://nos.lol', connected: false, lastError: 'disconnected' },
      { url: 'wss://relay.ditto.pub', connected: false, lastError: 'disconnected' },
      { url: 'wss://nostr.bitcoiner.social', connected: false, lastError: 'disconnected' },
      { url: 'wss://offchain.pub', connected: false, lastError: 'disconnected' },
    ],
  }
})

afterEach(() => {
  cleanup()
  vi.useRealTimers()
})

describe('8s lost-relay grace uses a consistent clock', () => {
  it('turns red at 8000ms after the last relay drops', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(1_000_000_500)
    const { ConnectionLight } = await import('../src/components/ConnectionLight')
    render(<ConnectionLight />)
    expect(screen.getByRole('button').getAttribute('data-connection-light')).toBe('wait')
    await act(async () => {
      await vi.advanceTimersByTimeAsync(8000)
    })
    expect(screen.getByRole('button').getAttribute('data-connection-light')).toBe('bad')
  })
})

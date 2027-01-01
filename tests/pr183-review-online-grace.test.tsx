// File: tests/pr183-review-online-grace.test.tsx
/**
 * @vitest-environment jsdom
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, render, screen } from '@testing-library/react'

const sockets = vi.hoisted(() => ({ open: true }))

vi.mock('../src/state/AppState', () => ({
  useAppState: () => ({ customRelays: [], sandbox: false }),
}))

vi.mock('../src/lib/protocolSyncLog', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/lib/protocolSyncLog')>()
  return {
    ...actual,
    relayConnectionSnapshot: () =>
      ['wss://relay.primal.net', 'wss://nos.lol', 'wss://relay.ditto.pub'].map((url) => ({
        url,
        connected: sockets.open,
        lastError: sockets.open ? '' : 'disconnected',
      })),
  }
})

afterEach(() => {
  cleanup()
  vi.useRealTimers()
  Object.defineProperty(navigator, 'onLine', { configurable: true, get: () => true })
})

// Offline now forces 0 connected relays, which also starts the 8s lost-relay clock.
// When the network comes back after more than 8s, the sockets need a moment to reopen, and the
// light jumps straight to red "BFire cannot connect" instead of the "Connecting" grace.
describe('coming back online', () => {
  it('shows Connecting, not red, while relays reopen after a long offline spell', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(1_000_000_000_000)
    const { ConnectionLight } = await import('../src/components/ConnectionLight')
    render(<ConnectionLight />)
    expect(screen.getByRole('button').getAttribute('data-connection-light')).toBe('good')

    vi.setSystemTime(Date.now() + 1)
    Object.defineProperty(navigator, 'onLine', { configurable: true, get: () => false })
    await act(async () => {
      window.dispatchEvent(new Event('offline'))
    })
    expect(screen.getByRole('button').getAttribute('data-connection-light')).toBe('bad')
    await act(async () => {
      await vi.advanceTimersByTimeAsync(30_000)
    })

    sockets.open = false
    vi.setSystemTime(Date.now() + 1)
    Object.defineProperty(navigator, 'onLine', { configurable: true, get: () => true })
    await act(async () => {
      window.dispatchEvent(new Event('online'))
    })
    expect(screen.getByRole('button').getAttribute('data-connection-light')).toBe('wait')
  })
})

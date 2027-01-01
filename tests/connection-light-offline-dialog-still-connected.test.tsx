/**
 * @vitest-environment jsdom
 */
import { afterEach, expect, it, vi } from 'vitest'
import { cleanup, render, screen, act } from '@testing-library/react'
import userEvent from '@testing-library/user-event'

vi.mock('../src/state/AppState', () => ({
  useAppState: () => ({ customRelays: [], sandbox: false }),
}))

vi.mock('../src/lib/protocolSyncLog', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/lib/protocolSyncLog')>()
  return {
    ...actual,
    relayConnectionSnapshot: () => [
      { url: 'wss://relay.primal.net', connected: true, lastError: '' },
      { url: 'wss://nos.lol', connected: true, lastError: '' },
      { url: 'wss://relay.ditto.pub', connected: true, lastError: '' },
      { url: 'wss://nostr.bitcoiner.social', connected: true, lastError: '' },
      { url: 'wss://offchain.pub', connected: true, lastError: '' },
    ],
  }
})

afterEach(() => {
  cleanup()
  Object.defineProperty(navigator, 'onLine', { configurable: true, get: () => true })
})

it('does not claim relays are connected while the browser is offline', async () => {
  const { ConnectionLight } = await import('../src/components/ConnectionLight')
  const user = userEvent.setup()
  render(<ConnectionLight />)
  Object.defineProperty(navigator, 'onLine', { configurable: true, get: () => false })
  await act(async () => {
    window.dispatchEvent(new Event('offline'))
  })
  await user.click(screen.getByRole('button'))
  expect(screen.getByRole('dialog').textContent).not.toMatch(/5 of 5 message servers are connected/)
})

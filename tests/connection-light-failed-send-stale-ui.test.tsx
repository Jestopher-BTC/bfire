/**
 * @vitest-environment jsdom
 */
import { afterEach, expect, it, vi } from 'vitest'
import { cleanup, render, screen, act } from '@testing-library/react'
import { noteSend, resetLastSendForTests } from '../src/lib/connectionLight'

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
  resetLastSendForTests()
})

it('turns red as soon as a send fails, without waiting for the 1s clock', async () => {
  const { ConnectionLight } = await import('../src/components/ConnectionLight')
  render(<ConnectionLight />)
  expect(screen.getByRole('button').getAttribute('data-connection-light')).toBe('good')
  await act(async () => {
    noteSend(0, 5)
  })
  expect(screen.getByRole('button').getAttribute('data-connection-light')).toBe('bad')
})

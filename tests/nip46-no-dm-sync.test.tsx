/**
 * @vitest-environment jsdom
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, render, waitFor } from '@testing-library/react'
import { generateSecretKey, getPublicKey } from 'nostr-tools/pure'
import { npubFromPubkey } from '../src/nostr/keys'
import { PROTOCOL_VERSION } from '../src/protocol/constants'
import type { Session } from '../src/types'

const fetchTradeWraps = vi.fn(async () => [])
const subscribeTradeWraps = vi.fn(() => ({ close: vi.fn() }))
const nip44DecryptWithSession = vi.fn(async () => 'plain')
const fetchListings = vi.fn(async () => [])

vi.mock('../src/nostr/tradeSync', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/nostr/tradeSync')>()
  return {
    ...actual,
    fetchTradeWraps: (...args: unknown[]) => fetchTradeWraps(...args),
    subscribeTradeWraps: (...args: unknown[]) => subscribeTradeWraps(...args),
  }
})

vi.mock('../src/nostr/auth', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/nostr/auth')>()
  return {
    ...actual,
    nip44DecryptWithSession: (...args: unknown[]) => nip44DecryptWithSession(...args),
  }
})

vi.mock('../src/nostr/relays', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/nostr/relays')>()
  return {
    ...actual,
    fetchListings: (...args: unknown[]) => fetchListings(...args),
  }
})

const secret = generateSecretKey()
const pubkey = getPublicKey(secret)

function nip46Session(): Session {
  return {
    method: 'nip46',
    pubkey,
    npub: npubFromPubkey(pubkey),
    lud16: '',
    arkSecretHex: '',
    arkPubkey: '',
    bunkerUri: 'bunker://test?relay=wss://relay.primal.net',
    nip46ClientSecretHex: '11'.repeat(32),
  }
}

function seedLiveStorage(session: Session | null) {
  localStorage.setItem('bfire:schemaVersion', JSON.stringify(PROTOCOL_VERSION))
  localStorage.setItem('bfire:sandbox', JSON.stringify(false))
  if (session) localStorage.setItem('bfire:session', JSON.stringify(session))
  else localStorage.removeItem('bfire:session')
}

beforeEach(() => {
  localStorage.clear()
  fetchTradeWraps.mockClear()
  subscribeTradeWraps.mockClear()
  nip44DecryptWithSession.mockClear()
  fetchListings.mockClear()
})

afterEach(() => {
  cleanup()
})

describe('NIP-46 connect does not sync kind 1059 DMs', () => {
  it('does not query, subscribe, or decrypt gift wraps when a live NIP-46 session is present', async () => {
    seedLiveStorage(nip46Session())
    const { AppStateProvider, useAppState } = await import('../src/state/AppState')

    function Probe() {
      const { session, sandbox, refreshTradeSync } = useAppState()
      return (
        <button type="button" onClick={() => void refreshTradeSync()}>
          {session?.method ?? 'none'}:{sandbox ? 'practice' : 'live'}
        </button>
      )
    }

    const view = render(
      <AppStateProvider>
        <Probe />
      </AppStateProvider>,
    )

    await waitFor(() => expect(view.getByRole('button').textContent).toBe('nip46:live'))
    view.getByRole('button').click()
    await waitFor(() => expect(fetchListings).toHaveBeenCalled())

    expect(fetchTradeWraps).not.toHaveBeenCalled()
    expect(subscribeTradeWraps).not.toHaveBeenCalled()
    expect(nip44DecryptWithSession).not.toHaveBeenCalled()
  })

  it('does not start wrap sync when a NIP-46 session connects during onboarding', async () => {
    seedLiveStorage(null)
    const { AppStateProvider, useAppState } = await import('../src/state/AppState')
    const session = nip46Session()

    function Connector() {
      const { session: current, setSession, setSandbox, refreshTradeSync } = useAppState()
      return (
        <button
          type="button"
          onClick={() => {
            setSandbox(false)
            setSession(session)
            void refreshTradeSync()
          }}
        >
          {current?.pubkey ? 'connected' : 'connect'}
        </button>
      )
    }

    const view = render(
      <AppStateProvider>
        <Connector />
      </AppStateProvider>,
    )

    view.getByRole('button').click()
    await waitFor(() => expect(view.getByRole('button').textContent).toBe('connected'))

    expect(fetchTradeWraps).not.toHaveBeenCalled()
    expect(subscribeTradeWraps).not.toHaveBeenCalled()
    expect(nip44DecryptWithSession).not.toHaveBeenCalled()
  })
})

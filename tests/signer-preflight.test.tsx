/**
 * @vitest-environment jsdom
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter } from 'react-router-dom'
import { generateSecretKey, getPublicKey } from 'nostr-tools/pure'
import { SignerPreflightCard, type SignerRuntime } from '../src/components/SignerPreflightCard'
import { npubFromPubkey } from '../src/nostr/keys'
import type { Session } from '../src/types'

const fetchBfireIdentity = vi.fn(async () => null)
const nip44EncryptWithSession = vi.fn(async () => 'cipher')
const nip44DecryptWithSession = vi.fn(async () => 'plain')
const signEventWithSession = vi.fn(async () => ({ id: 'evt' }))

vi.mock('../src/nostr/identity', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/nostr/identity')>()
  return {
    ...actual,
    fetchBfireIdentity: (...args: unknown[]) => fetchBfireIdentity(...args),
    publishBfireIdentity: vi.fn(async () => ({ ok: [], failed: [], reasons: {} })),
  }
})

vi.mock('../src/nostr/auth', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/nostr/auth')>()
  return {
    ...actual,
    nip44EncryptWithSession: (...args: unknown[]) => nip44EncryptWithSession(...args),
    nip44DecryptWithSession: (...args: unknown[]) => nip44DecryptWithSession(...args),
    signEventWithSession: (...args: unknown[]) => signEventWithSession(...args),
    readSignerPubkey: vi.fn(async (session: Session) => session.pubkey),
  }
})

vi.mock('../src/state/AppState', () => ({
  useAppState: () => mockAppState,
}))

const secret = generateSecretKey()
const pubkey = getPublicKey(secret)

function sessionFor(overrides: Partial<Session> = {}): Session {
  return {
    method: 'nip07',
    pubkey,
    npub: npubFromPubkey(pubkey),
    lud16: '',
    arkSecretHex: '',
    arkPubkey: '',
    ...overrides,
  }
}

let mockAppState: Record<string, unknown> = {}

function runtime(overrides: Partial<SignerRuntime> = {}): SignerRuntime {
  return {
    getPublicKey: vi.fn(async () => pubkey),
    encrypt: vi.fn(async () => 'cipher'),
    decrypt: vi.fn(async () => 'plain'),
    sign: vi.fn(async () => ({
      id: 'id',
      pubkey,
      sig: 'sig',
      kind: 30078,
      created_at: 1,
      tags: [],
      content: '',
    })),
    ...overrides,
  }
}

afterEach(() => {
  cleanup()
  fetchBfireIdentity.mockClear()
  nip44EncryptWithSession.mockClear()
  nip44DecryptWithSession.mockClear()
  signEventWithSession.mockClear()
})

describe('SignerPreflightCard', () => {
  it('does not call the signer on mount and waits for Send to Signer', async () => {
    const signer = runtime()
    const user = userEvent.setup()
    render(
      <SignerPreflightCard
        session={sessionFor()}
        runtime={signer}
        request={{
          action: 'encrypt',
          preview: 'Encrypt your BFire vault',
          why: 'Only you can read this vault.',
          recipientPubkey: pubkey,
          plaintext: '{"v":2}',
        }}
        onApproved={() => undefined}
      />,
    )

    expect(screen.getByRole('button', { name: 'Send to Signer' })).toBeTruthy()
    expect(screen.getByText(/Encrypt your BFire vault/)).toBeTruthy()
    expect(signer.getPublicKey).not.toHaveBeenCalled()
    expect(signer.encrypt).not.toHaveBeenCalled()

    await user.click(screen.getByRole('button', { name: 'Send to Signer' }))
    await waitFor(() => expect(signer.encrypt).toHaveBeenCalledTimes(1))
    expect(screen.getByText('Approved')).toBeTruthy()
  })

  it('renders waiting, timeout, denied, and wrong-account states', async () => {
    const user = userEvent.setup()
    let rejectEncrypt: ((error: Error) => void) | undefined
    const hanging = runtime({
      encrypt: vi.fn(
        () =>
          new Promise<string>((_, reject) => {
            rejectEncrypt = reject
          }),
      ),
    })

    const { rerender } = render(
      <SignerPreflightCard
        session={sessionFor()}
        runtime={hanging}
        timeoutMs={40}
        waitHintMs={5}
        request={{
          action: 'encrypt',
          preview: 'Encrypt your BFire vault',
          why: 'Only you can read this vault.',
          recipientPubkey: pubkey,
          plaintext: 'vault',
        }}
        onApproved={() => undefined}
      />,
    )

    await user.click(screen.getByRole('button', { name: 'Send to Signer' }))
    expect(await screen.findByText(/Waiting for your approval/)).toBeTruthy()
    expect(await screen.findByRole('button', { name: 'Open signer app' })).toBeTruthy()
    expect(await screen.findByText(/didn't answer in time. Nothing changed/)).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Send again' })).toBeTruthy()

    const denied = runtime({
      encrypt: vi.fn(async () => {
        throw new Error('user rejected')
      }),
    })
    rerender(
      <SignerPreflightCard
        session={sessionFor()}
        runtime={denied}
        request={{
          action: 'encrypt',
          preview: 'Encrypt your BFire vault',
          why: 'Only you can read this vault.',
          recipientPubkey: pubkey,
          plaintext: 'vault',
        }}
        onApproved={() => undefined}
        onSwitchAccount={() => undefined}
      />,
    )
    await user.click(screen.getByRole('button', { name: 'Send again' }))
    expect(await screen.findByText('You declined. Nothing was changed.')).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Try again' })).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Use a different signer' })).toBeTruthy()

    const other = getPublicKey(generateSecretKey())
    rerender(
      <SignerPreflightCard
        session={sessionFor()}
        vaultOwnerPubkey={other}
        runtime={runtime()}
        request={{
          action: 'decrypt',
          preview: 'Decrypt vault',
          why: 'Unlock this device.',
          senderPubkey: pubkey,
          ciphertext: 'cipher',
        }}
        onApproved={() => undefined}
        onSwitchAccount={() => undefined}
      />,
    )
    expect(screen.getByText(/Your signer is signed in as/)).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Switch account' })).toBeTruthy()
    rejectEncrypt?.(new Error('cleanup'))
  })
})

describe('Welcome', () => {
  it('does not fire signer RPCs on mount', async () => {
    mockAppState = {
      session: null,
      signInEphemeral: vi.fn(),
      signInLocal: vi.fn(),
      signInWithNsec: vi.fn(),
      signInNip07: vi.fn(),
      signInNip46: vi.fn(),
      beginSignerPairing: vi.fn(),
      finishSignerPairing: vi.fn(),
      signOut: vi.fn(),
      setSession: vi.fn(),
      customRelays: [],
      trades: [],
      completeOnboarding: vi.fn(),
      onboardingNeeded: true,
    }
    const { WelcomePage } = await import('../src/pages/Welcome')
    render(
      <MemoryRouter>
        <WelcomePage />
      </MemoryRouter>,
    )
    expect(screen.getByRole('heading', { name: 'Create your account' })).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Create account' })).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Already have a Nostr account?' })).toHaveProperty('ariaExpanded', 'false')
    expect(screen.queryByRole('button', { name: 'Connect browser extension' })).toBeNull()
    expect(nip44EncryptWithSession).not.toHaveBeenCalled()
    expect(nip44DecryptWithSession).not.toHaveBeenCalled()
    expect(signEventWithSession).not.toHaveBeenCalled()
    expect(fetchBfireIdentity).not.toHaveBeenCalled()
  })

  it('uses a short npub in the signer preview headline', async () => {
    const session = sessionFor({ method: 'nip46' })
    mockAppState = {
      session,
      signInEphemeral: vi.fn(),
      signInLocal: vi.fn(),
      signInWithNsec: vi.fn(),
      signInNip07: vi.fn(),
      signInNip46: vi.fn(),
      beginSignerPairing: vi.fn(),
      finishSignerPairing: vi.fn(),
      signOut: vi.fn(),
      setSession: vi.fn(),
      customRelays: [],
      trades: [],
      completeOnboarding: vi.fn(),
      onboardingNeeded: true,
    }
    const { WelcomePage } = await import('../src/pages/Welcome')
    render(
      <MemoryRouter>
        <WelcomePage />
      </MemoryRouter>,
    )
    expect(await screen.findByText(/Encrypt your BFire vault for npub1/)).toBeTruthy()
    const heading = screen.getByRole('heading', { level: 2, name: /Encrypt your BFire vault for/ })
    expect(heading.textContent).toContain('…')
    expect(heading.textContent).not.toContain(session.npub)
    expect(screen.getAllByText(session.npub).length).toBeGreaterThan(0)
  })
})

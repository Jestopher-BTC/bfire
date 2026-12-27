/**
 * @vitest-environment jsdom
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter } from 'react-router-dom'
import { useState } from 'react'
import { nsecEncode } from 'nostr-tools/nip19'
import { generateSecretKey } from 'nostr-tools/pure'
import { createLocalSession, restoreLocalSession } from '../src/nostr/auth'
import { nsecFromSecret } from '../src/nostr/keys'
import type { Session } from '../src/types'

const fetchBfireIdentity = vi.fn(async () => null)
const publishBfireIdentity = vi.fn(async () => ({ ok: [], failed: [], reasons: {} }))

vi.mock('../src/nostr/identity', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/nostr/identity')>()
  return {
    ...actual,
    fetchBfireIdentity: (...args: unknown[]) => fetchBfireIdentity(...args),
    publishBfireIdentity: (...args: unknown[]) => publishBfireIdentity(...args),
  }
})

vi.mock('../src/state/AppState', () => ({
  useAppState: () => mockAppState,
}))

let mockAppState: Record<string, unknown> = {}
let currentSession: Session | null = null
let setHarnessSession: ((session: Session | null) => void) | null = null

function WelcomeHarness() {
  const [session, setSession] = useState<Session | null>(currentSession)
  const [onboardingNeeded, setOnboardingNeeded] = useState(true)
  setHarnessSession = setSession
  currentSession = session
  mockAppState = {
    ...mockAppState,
    session,
    onboardingNeeded,
    completeOnboarding: () => setOnboardingNeeded(false),
    setSession: (next: Session | null) => {
      currentSession = next
      setSession(next)
    },
  }
  return <WelcomePage />
}

function SettingsHarness({ session }: { session: Session }) {
  mockAppState = {
    session,
    setSession: vi.fn(),
    advanced: false,
    setAdvanced: vi.fn(),
    inspectorOpen: false,
    setInspectorOpen: vi.fn(),
    sandbox: true,
    setSandbox: vi.fn(),
    customRelays: [],
    setCustomRelays: vi.fn(),
    signInNip07: vi.fn(),
    signInNip46: vi.fn(),
    beginSignerPairing: vi.fn(),
    finishSignerPairing: vi.fn(),
    signOut: vi.fn(),
    displayName: '',
    setDisplayName: vi.fn(),
    lud16Draft: '',
    setLud16Draft: vi.fn(),
    saveLightningAddress: vi.fn(),
    trade: null,
    theme: 'light',
    setTheme: vi.fn(),
  }
  return <SettingsPage />
}

let WelcomePage: typeof import('../src/pages/Welcome').WelcomePage
let SettingsPage: typeof import('../src/pages/Settings').SettingsPage

beforeEach(async () => {
  currentSession = null
  fetchBfireIdentity.mockReset()
  fetchBfireIdentity.mockResolvedValue(null)
  publishBfireIdentity.mockClear()
  mockAppState = {
    session: null,
    signInEphemeral: vi.fn(),
    signInLocal: vi.fn(async () => {
      const next = await createLocalSession('')
      currentSession = next
      setHarnessSession?.(next)
      return next
    }),
    signInWithNsec: vi.fn(async (nsec: string) => {
      const next = await restoreLocalSession(nsec, '')
      currentSession = next
      setHarnessSession?.(next)
      return next
    }),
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
  WelcomePage = (await import('../src/pages/Welcome')).WelcomePage
  SettingsPage = (await import('../src/pages/Settings')).SettingsPage
})

afterEach(() => {
  cleanup()
})

describe('local account onboarding', () => {
  it('creates a new local account, seals the vault without signer prompts, and shows the recovery key step', async () => {
    const user = userEvent.setup()
    render(
      <MemoryRouter>
        <WelcomeHarness />
      </MemoryRouter>,
    )

    expect(screen.getByRole('heading', { name: 'Create your account' })).toBeTruthy()
    expect(screen.queryByText('Step 1 of 3')).toBeNull()
    expect(screen.getByRole('button', { name: 'Create account' })).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Practice on this device' })).toBeTruthy()
    expect(
      screen.getByLabelText('Share sanitized beta debug logs to help fix issues (turn off anytime in You → Logs)'),
    ).toHaveProperty('checked', true)
    expect(screen.queryByPlaceholderText('nsec1…')).toBeNull()
    expect(screen.getByRole('button', { name: 'Already have a Nostr account?' })).toHaveProperty('ariaExpanded', 'false')
    expect(screen.queryByRole('button', { name: 'Connect browser extension' })).toBeNull()

    await user.click(screen.getByRole('button', { name: 'Create account' }))
    expect(await screen.findByRole('heading', { level: 1, name: 'Save your recovery key' })).toBeTruthy()
    expect(screen.getByText('Step 2 of 2')).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Send to Signer' })).toBeNull()
    expect(screen.getByText(/This key is how you get back into your account later/)).toBeTruthy()
    expect(screen.getByText(/before you fund live sats/)).toBeTruthy()
    expect(screen.getByText(/1Password, Bitwarden, or Apple Passwords/)).toBeTruthy()
    expect(screen.getByText(/Signal \(Note to Self\)/)).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Continue to Market' })).toBeTruthy()
    expect(screen.getByText(/nsec1•+/)).toBeTruthy()
    expect(publishBfireIdentity).toHaveBeenCalled()
    expect(currentSession?.method).toBe('local')
    expect(currentSession?.vaultUnlocked).toBe(true)
    expect(currentSession?.tradeSecretHex).toHaveLength(64)
    expect(currentSession?.arkSecretHex).toHaveLength(64)

    await user.click(screen.getByRole('button', { name: 'Reveal' }))
    const nsec = nsecFromSecret(currentSession!.secretHex!)
    expect(screen.getByText(nsec)).toBeTruthy()
    await user.click(screen.getByRole('button', { name: 'Copy' }))
    await expect(navigator.clipboard.readText()).resolves.toBe(nsec)
  })

  it('restores from a valid nsec1 key and rejects an invalid one', async () => {
    const user = userEvent.setup()
    render(
      <MemoryRouter>
        <WelcomeHarness />
      </MemoryRouter>,
    )

    await user.click(screen.getByRole('button', { name: 'Already have a Nostr account?' }))
    await user.click(screen.getByRole('button', { name: 'Have a recovery key (nsec)?' }))
    await user.type(screen.getByPlaceholderText('nsec1…'), ['ns', 'ec1', 'notavalidkey'].join(''))
    await user.click(screen.getByRole('button', { name: 'Restore with recovery key' }))
    const restoreError = await screen.findByText('That recovery key is not valid. Paste a key that starts with nsec1.')
    expect(restoreError.closest('.restore-box')).toBeTruthy()
    expect(currentSession).toBeNull()

    const secret = generateSecretKey()
    const nsec = nsecEncode(secret)
    await user.clear(screen.getByPlaceholderText('nsec1…'))
    await user.type(screen.getByPlaceholderText('nsec1…'), nsec)
    await user.click(screen.getByRole('button', { name: 'Restore with recovery key' }))
    await waitFor(() => expect(currentSession?.method).toBe('local'))
    expect(await screen.findByRole('heading', { name: 'Could not find your vault on relays' })).toBeTruthy()
    expect(currentSession?.vaultUnlocked).not.toBe(true)
    expect(currentSession?.arkSecretHex).toBe('')
    expect(publishBfireIdentity).not.toHaveBeenCalled()
    expect(screen.getByRole('button', { name: 'Retry' })).toBeTruthy()
    expect(screen.getByRole('link', { name: 'Check relays' })).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Explicitly create fresh wallet (warning)' })).toBeTruthy()
  })

  it('keeps Nostr sign-in collapsed until asked, then still connects a browser extension', async () => {
    const user = userEvent.setup()
    const signInNip07 = vi.fn(async () => {})
    const signInNip46 = vi.fn(async () => {})
    mockAppState = { ...mockAppState, signInNip07, signInNip46 }
    render(
      <MemoryRouter>
        <WelcomeHarness />
      </MemoryRouter>,
    )

    expect(screen.getByRole('heading', { name: 'Create your account' })).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Connect Primal or Amber' })).toBeNull()
    expect(screen.queryByRole('button', { name: 'Connect browser extension' })).toBeNull()
    expect(screen.queryByPlaceholderText('bunker://…')).toBeNull()
    expect(screen.queryByRole('button', { name: 'Have a recovery key (nsec)?' })).toBeNull()

    await user.click(screen.getByRole('button', { name: 'Already have a Nostr account?' }))
    expect(screen.getByRole('button', { name: 'Already have a Nostr account?' })).toHaveProperty('ariaExpanded', 'true')
    expect(screen.getByRole('button', { name: 'Connect Primal or Amber' })).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Connect pasted signer' })).toBeTruthy()
    expect(screen.getByPlaceholderText('bunker://…')).toBeTruthy()

    await user.click(screen.getByRole('button', { name: 'Connect browser extension' }))
    expect(signInNip07).toHaveBeenCalledTimes(1)

    await user.type(screen.getByPlaceholderText('bunker://…'), 'bunker://example')
    await user.click(screen.getByRole('button', { name: 'Connect pasted signer' }))
    expect(signInNip46).toHaveBeenCalledWith('bunker://example')
  })
})

describe('settings recovery key', () => {
  it('reveals and copies the nsec for a local keypair session', async () => {
    const user = userEvent.setup()
    const session = await createLocalSession('')
    const unlocked: Session = {
      ...session,
      tradeSecretHex: '11'.repeat(32),
      tradePubkey: '22'.repeat(32),
      vaultUnlocked: true,
      vaultLock: 'none',
    }
    const nsec = nsecFromSecret(session.secretHex!)
    render(
      <MemoryRouter>
        <SettingsHarness session={unlocked} />
      </MemoryRouter>,
    )

    expect(screen.getByText('Recovery key')).toBeTruthy()
    expect(screen.getByText(/Save it in a password manager or Signal Note to Self/)).toBeTruthy()
    await user.click(screen.getByText('Recovery key'))
    expect(screen.getByText(/1Password, Bitwarden, or Apple Passwords/)).toBeTruthy()
    expect(screen.getByText(/Signal \(Note to Self\)/)).toBeTruthy()
    expect(screen.queryByText(nsec)).toBeNull()
    await user.click(screen.getByRole('button', { name: 'Reveal recovery key' }))
    expect(screen.getByText(nsec)).toBeTruthy()
    await user.click(screen.getByRole('button', { name: 'Copy' }))
    await expect(navigator.clipboard.readText()).resolves.toBe(nsec)
  })
})

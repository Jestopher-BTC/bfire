import { useEffect, useMemo, useRef, useState } from 'react'
import { Link, Navigate, useNavigate } from 'react-router-dom'
import type { Event as NostrEvent } from 'nostr-tools'
import { SignerPreflightCard } from '../components/SignerPreflightCard'
import { launchSignerApp } from '../nostr/auth'
import {
  applyVaultToSession,
  buildBfireIdentityUnsignedEvent,
  createVaultSecrets,
  fetchBfireIdentity,
  parseEncryptedVaultPlaintext,
  tradePubkeyFromSecrets,
  type BfireIdentityRecord,
} from '../nostr/identity'
import {
  decryptLocalVaultPlaintext,
  publishVault,
  recoveryKeyFromSession,
  rememberVaultPassphrase,
  sealVaultWithLocalKey,
  VAULT_NOT_BACKED_UP_MESSAGE,
} from '../nostr/localAccount'
import { lockVaultSecrets, unlockVaultSecrets, vaultEnvelopeJson, WrongPassphraseError, type VaultEnvelopeV2, type VaultSecrets } from '../lib/vaultCrypto'
import { qrDataUrl } from '../lib/qr'
import { shortNpub } from '../lib/format'
import { useAppState } from '../state/AppState'
import { activeRelays } from '../nostr/relayList'
import { useActionFeedback } from '../state/ActionFeedback'
import { peekOnboardingReturn } from '../lib/liveOfferGate'
import { applyAccountCreationDiagPreference, DIAG_ACCOUNT_REMOTE_LABEL } from '../lib/diagLog'
import { getPwaInstallState } from '../lib/pwaInstall'
import { markRecoverySaved } from '../lib/accountSaved'
import { RECOVERY_KEY_BACKUP_TIP } from '../lib/recoveryCopy'

type Journey = 'A' | 'B'
type Step = 'connect' | 'create' | 'extras' | 'unlock' | 'backup' | 'vault-miss'
type LocalIntent = 'create' | 'restore' | null

function isLocalAccount(session: { method?: string; secretHex?: string } | null): boolean {
  return session?.method === 'local' && Boolean(session.secretHex)
}

export function WelcomePage() {
  const {
    session,
    setSandbox,
    signInLocal,
    signInWithNsec,
    signInNip07,
    signInNip46,
    beginSignerPairing,
    finishSignerPairing,
    signOut,
    setSession,
    customRelays,
    trades,
    completeOnboarding,
    onboardingNeeded,
  } = useAppState()
  const { notify } = useActionFeedback()
  const navigate = useNavigate()
  const relays = useMemo(() => activeRelays(customRelays), [customRelays])
  const [status, setStatus] = useState('')
  const [vaultBackedUp, setVaultBackedUp] = useState(true)
  const [bunker, setBunker] = useState('')
  const [pairingUri, setPairingUri] = useState('')
  const [pairingQr, setPairingQr] = useState('')
  const [busy, setBusy] = useState(false)
  const [journey, setJourney] = useState<Journey | null>(null)
  const [step, setStep] = useState<Step>('connect')
  const [identity, setIdentity] = useState<BfireIdentityRecord | null>(null)
  const [secrets, setSecrets] = useState<VaultSecrets | null>(null)
  const [envelope, setEnvelope] = useState<VaultEnvelopeV2 | null>(null)
  const [cipher, setCipher] = useState('')
  const [encryptDone, setEncryptDone] = useState(false)
  const [signDone, setSignDone] = useState(false)
  const [passphrase, setPassphrase] = useState('')
  const [passphraseConfirm, setPassphraseConfirm] = useState('')
  const [wantPassphrase, setWantPassphrase] = useState(false)
  const [unlockPlain, setUnlockPlain] = useState('')
  const [tradeReady, setTradeReady] = useState(false)
  const [walletReady, setWalletReady] = useState(false)
  const [skipInstall, setSkipInstall] = useState(false)
  const [showNostrSignIn, setShowNostrSignIn] = useState(false)
  const [recoveryInput, setRecoveryInput] = useState('')
  const [shareDebugLogs, setShareDebugLogs] = useState(true)
  const [revealNsec, setRevealNsec] = useState(false)
  const [copiedNsec, setCopiedNsec] = useState(false)
  const localIntent = useRef<LocalIntent>(null)
  const localSetupPubkey = useRef<string | null>(null)
  const vaultPublished = useRef(false)
  const statusRef = useRef<HTMLParagraphElement | null>(null)

  const recoveryKey = recoveryKeyFromSession(session)
  const onboardingReturn = peekOnboardingReturn()

  useEffect(() => {
    if (!status) return
    statusRef.current?.scrollIntoView?.({ block: 'nearest', behavior: 'smooth' })
  }, [status])

  function applyCreateAccountDiagChoice() {
    applyAccountCreationDiagPreference(shareDebugLogs)
  }

  function landAfterOnboarding(fallback: string) {
    const next = peekOnboardingReturn() ?? fallback
    completeOnboarding()
    navigate(next)
  }

  function landAfterUnlock() {
    const openTrades = trades.some((item) => !item.demo && item.trade.stage !== 'closed' && item.trade.stage !== 'canceled')
    landAfterOnboarding(openTrades ? '/trades' : '/listings')
  }

  async function finishLocalUnlock(nextSession: typeof session, plaintext: string) {
    if (!nextSession) return
    try {
      const parsed = parseEncryptedVaultPlaintext(plaintext)
      if (parsed.lock === 'passphrase' && !passphrase) {
        setUnlockPlain(plaintext)
        setJourney('B')
        setStep('unlock')
        setStatus('Enter your vault passphrase to finish unlocking.')
        return
      }
      const opened = await unlockVaultSecrets(parsed, passphrase)
      rememberVaultPassphrase(parsed.lock === 'passphrase' ? passphrase : undefined)
      setTradeReady(true)
      setWalletReady(true)
      setSession(applyVaultToSession(nextSession, opened, parsed.lock))
      landAfterUnlock()
    } catch (error) {
      if (error instanceof WrongPassphraseError) {
        setStatus(error.message)
        return
      }
      setStatus(error instanceof Error ? error.message : 'Could not unlock this vault.')
    }
  }

  async function setupLocalAccount(nextSession: NonNullable<typeof session>, found: BfireIdentityRecord | null) {
    if (found) {
      setIdentity(found)
      setJourney('B')
      setStatus('Unlocking your BFire vault…')
      const plaintext = await decryptLocalVaultPlaintext(nextSession, found)
      await finishLocalUnlock(nextSession, plaintext)
      return
    }
    if (localIntent.current === 'restore') {
      setJourney('B')
      setStep('vault-miss')
      setStatus('Could not find your vault on relays')
      return
    }
    const nextSecrets = createVaultSecrets()
    setSecrets(nextSecrets)
    setJourney('A')
    setStatus('Creating your BFire vault…')
    const sealed = await sealVaultWithLocalKey(nextSession, nextSecrets, relays)
    vaultPublished.current = sealed.published
    setVaultBackedUp(sealed.published)
    setSession(sealed.session)
    setEnvelope(sealed.envelope)
    if (!sealed.published) setStep('backup')
    setStatus('')
  }

  useEffect(() => {
    if (!session?.pubkey) {
      setJourney(null)
      setStep('connect')
      localSetupPubkey.current = null
      return
    }
    if (isLocalAccount(session) && session.vaultUnlocked && onboardingNeeded && localIntent.current !== 'restore') {
      if (localIntent.current === 'create' && vaultPublished.current) {
        // The recovery key is saved from the next pages, where the person has a reason to keep it.
        applyCreateAccountDiagChoice()
        landAfterOnboarding('/listings')
        return
      }
      setJourney('A')
      setStep('backup')
      setStatus('')
      return
    }
    let cancelled = false
    setStatus('Checking relays for an existing BFire account…')
    void fetchBfireIdentity(session.pubkey, relays)
      .then(async (found) => {
        if (cancelled) return
        if (isLocalAccount(session)) {
          if (localSetupPubkey.current === session.pubkey) return
          localSetupPubkey.current = session.pubkey
          await setupLocalAccount(session, found)
          return
        }
        if (found) {
          setIdentity(found)
          setJourney('B')
          setStep('unlock')
          setStatus('')
          return
        }
        const nextSecrets = createVaultSecrets()
        setSecrets(nextSecrets)
        setJourney('A')
        setStep('create')
        setStatus('')
      })
      .catch((error: unknown) => {
        if (cancelled) return
        if (isLocalAccount(session)) {
          if (localSetupPubkey.current === session.pubkey) return
          localSetupPubkey.current = session.pubkey
          if (localIntent.current === 'restore') {
            setJourney('B')
            setStep('vault-miss')
            setStatus('Could not find your vault on relays')
            return
          }
          void setupLocalAccount(session, null).catch((setupError: unknown) => {
            localSetupPubkey.current = null
            setStatus(setupError instanceof Error ? setupError.message : 'Could not set up this account.')
          })
          return
        }
        const nextSecrets = createVaultSecrets()
        setSecrets(nextSecrets)
        setJourney('A')
        setStep('create')
        setStatus(error instanceof Error ? error.message : 'Could not check relays. You can still create a new trade key.')
      })
    return () => {
      cancelled = true
    }
    // setupLocalAccount closes over current passphrase/session helpers; pubkey is the identity trigger.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [session?.pubkey, session?.method, session?.vaultUnlocked, relays, onboardingNeeded])

  async function createAccount() {
    setBusy(true)
    setStatus('')
    localIntent.current = 'create'
    try {
      // An account is for real items. Practice needs none.
      setSandbox(false)
      await signInLocal()
    } catch (error) {
      setStatus(error instanceof Error ? error.message : 'Could not create a new account.')
    } finally {
      setBusy(false)
    }
  }

  async function restoreAccount() {
    setBusy(true)
    setStatus('')
    localIntent.current = 'restore'
    try {
      await signInWithNsec(recoveryInput)
    } catch (error) {
      localIntent.current = null
      setStatus(error instanceof Error ? error.message : 'Could not restore that recovery key.')
    } finally {
      setBusy(false)
    }
  }

  async function connectExtension() {
    setBusy(true)
    setStatus('')
    localIntent.current = null
    try {
      await signInNip07()
    } catch (error) {
      setStatus(error instanceof Error ? error.message : 'Could not reach a browser signer.')
    } finally {
      setBusy(false)
    }
  }

  async function connectBunker() {
    setBusy(true)
    setStatus('')
    localIntent.current = null
    try {
      await signInNip46(bunker)
    } catch (error) {
      setStatus(error instanceof Error ? error.message : 'Could not connect that signer.')
    } finally {
      setBusy(false)
    }
  }

  async function openSignerApp() {
    setBusy(true)
    setStatus('Waiting for your signer app to approve…')
    localIntent.current = null
    try {
      const uri = beginSignerPairing()
      setPairingUri(uri)
      setPairingQr(await qrDataUrl(uri))
      const waiting = finishSignerPairing(uri)
      launchSignerApp(uri)
      await waiting
      setPairingUri('')
      setPairingQr('')
      setStatus('')
    } catch (error) {
      setStatus(error instanceof Error ? error.message : 'Could not connect that signer app.')
    } finally {
      setBusy(false)
    }
  }

  async function finishCreate(signed: NostrEvent, nextEnvelope: VaultEnvelopeV2, nextSecrets: VaultSecrets) {
    if (!session) return
    setVaultBackedUp(await publishVault(signed, relays))
    setSession(applyVaultToSession(session, nextSecrets, nextEnvelope.lock))
    setEnvelope(nextEnvelope)
    setStep('extras')
  }

  async function finishUnlock(plaintext: string) {
    if (!session || !identity) return
    try {
      const parsed = parseEncryptedVaultPlaintext(plaintext)
      if (parsed.lock === 'passphrase' && !passphrase) {
        setUnlockPlain(plaintext)
        setStatus('Enter your vault passphrase to finish unlocking.')
        return
      }
      const opened = await unlockVaultSecrets(parsed, passphrase)
      rememberVaultPassphrase(parsed.lock === 'passphrase' ? passphrase : undefined)
      setTradeReady(true)
      setWalletReady(true)
      setSession(applyVaultToSession(session, opened, parsed.lock))
      landAfterUnlock()
    } catch (error) {
      if (error instanceof WrongPassphraseError) {
        setStatus(error.message)
        return
      }
      setStatus(error instanceof Error ? error.message : 'Could not unlock this vault.')
    }
  }

  async function applyPassphrase() {
    if (!session || !secrets) return
    if (passphrase.trim().length < 8) {
      setStatus('Use a passphrase of at least 8 characters.')
      return
    }
    if (passphrase !== passphraseConfirm) {
      setStatus('Those passphrases do not match.')
      return
    }
    const locked = await lockVaultSecrets(secrets, { passphrase })
    setEnvelope(locked)
    setCipher('')
    setEncryptDone(false)
    setSignDone(false)
    setStatus('Approve sealing the vault with your passphrase.')
  }

  async function continueFromBackup() {
    if (!session || !isLocalAccount(session)) return
    setBusy(true)
    setStatus('')
    try {
      if (wantPassphrase) {
        if (passphrase.trim().length < 8) {
          setStatus('Use a passphrase of at least 8 characters.')
          return
        }
        if (passphrase !== passphraseConfirm) {
          setStatus('Those passphrases do not match.')
          return
        }
        const currentSecrets =
          secrets ??
          (session.tradeSecretHex && session.arkSecretHex
            ? {
                tradeSecretHex: session.tradeSecretHex,
                arkSeedHex: session.arkSecretHex,
                createdAt: Math.floor(Date.now() / 1000),
              }
            : null)
        if (!currentSecrets) {
          setStatus('Unlock the vault before adding a passphrase.')
          return
        }
        const sealed = await sealVaultWithLocalKey(session, currentSecrets, relays, passphrase)
        setVaultBackedUp(sealed.published)
        setSession(sealed.session)
        setEnvelope(sealed.envelope)
        setSecrets(currentSecrets)
      }
      applyCreateAccountDiagChoice()
      landAfterOnboarding('/listings')
    } catch (error) {
      setStatus(error instanceof Error ? error.message : 'Could not save the vault passphrase.')
    } finally {
      setBusy(false)
    }
  }

  function landOnMarket() {
    applyCreateAccountDiagChoice()
    landAfterOnboarding('/listings')
  }

  async function copyRecoveryKey() {
    if (!recoveryKey) return
    try {
      await navigator.clipboard.writeText(recoveryKey)
      setCopiedNsec(true)
      setStatus('Copied ✓')
      if (session) markRecoverySaved(session.pubkey)
      notify('Copied ✓')
    } catch {
      setCopiedNsec(false)
      setStatus('Could not copy the recovery key. Reveal it and copy it yourself.')
    }
  }

  if (!onboardingNeeded && session?.vaultUnlocked) {
    return <Navigate to={onboardingReturn ?? '/listings'} replace />
  }

  const localBackup = step === 'backup'
  // Safari can erase its storage and never shares it with the Home Screen app, so install comes before the account.
  const install = getPwaInstallState()
  const askInstall = step === 'connect' && !session && !skipInstall && install.platform === 'ios' && !install.standalone
  const stepLabel = localBackup
    ? 'Step 2 of 2'
    : journey === 'B'
      ? step === 'unlock'
        ? 'Step 2 of 2'
        : 'Step 1 of 2'
      : step === 'extras'
        ? 'Step 3 of 3'
        : step === 'create'
          ? 'Step 2 of 3'
          : 'Step 1 of 3'

  return (
    <section className="stack narrow welcome-page">
      <h1>
        {localBackup
          ? 'Save your recovery key'
          : journey === 'B'
            ? 'Unlock BFire on this device'
            : step === 'connect'
              ? askInstall
                ? 'Put BFire on your Home Screen'
                : 'Create your account'
              : 'Set up BFire'}
      </h1>
      {step === 'connect' ? null : <p className="muted">{stepLabel}</p>}
      {vaultBackedUp ? null : <p className="error" role="alert">{VAULT_NOT_BACKED_UP_MESSAGE}</p>}

      {askInstall ? (
        <article className="panel stack" data-ios-install="true">
          <p>Your iPhone can erase an account that lives in the browser. The Home Screen app keeps it.</p>
          <ol className="how-list">
            <li>Tap the Share button.</li>
            <li>Tap Add to Home Screen.</li>
            <li>Open BFire from your Home Screen.</li>
          </ol>
          <button type="button" className="quiet-link tap" onClick={() => setSkipInstall(true)}>
            Continue in the browser
          </button>
        </article>
      ) : null}

      {step === 'connect' && !askInstall ? (
        <article className="panel stack">
          <p>It takes one tap. You do not need an email or a password.</p>
          <button type="button" className="primary tap" onClick={() => void createAccount()} disabled={busy}>
            {busy && !showNostrSignIn ? 'One moment…' : 'Create account'}
          </button>
          <label className="check quiet-check">
            <input
              type="checkbox"
              checked={shareDebugLogs}
              onChange={(event) => setShareDebugLogs(event.target.checked)}
            />
            {DIAG_ACCOUNT_REMOTE_LABEL}
          </label>
          <button
            type="button"
            className="quiet-link tap nostr-signin-toggle"
            aria-expanded={showNostrSignIn}
            onClick={() => setShowNostrSignIn((value) => !value)}
          >
            I already have an account
          </button>
          {showNostrSignIn ? (
            <div className="stack nostr-signin">
              <label>
                Recovery key
                <input
                  type="password"
                  autoComplete="current-password"
                  value={recoveryInput}
                  onChange={(event) => setRecoveryInput(event.target.value)}
                  placeholder="nsec1…"
                  autoCapitalize="none"
                  autoCorrect="off"
                  spellCheck={false}
                />
              </label>
              {status ? <p ref={statusRef}>{status}</p> : null}
              <button type="button" className="ghost tap" onClick={() => void restoreAccount()} disabled={busy || !recoveryInput.trim()}>
                Sign in with recovery key
              </button>
              <details className="plain-details" open={Boolean(pairingUri) || undefined}>
                <summary>Sign in with a Nostr app</summary>
                <div className="stack">
              <button type="button" className="ghost tap" onClick={() => void openSignerApp()} disabled={busy}>
                {busy ? 'Waiting for your signer app…' : 'Connect Primal or Amber'}
              </button>
              {pairingUri ? (
                <div className="stack pairing-box">
                  {pairingQr ? <img className="pairing-qr" src={pairingQr} alt="Signer pairing code" /> : null}
                  <button
                    type="button"
                    className="ghost tap"
                    onClick={() => {
                      void navigator.clipboard.writeText(pairingUri)
                      setStatus('Pairing link copied.')
                    }}
                  >
                    Copy pairing link
                  </button>
                </div>
              ) : null}
              <button type="button" className="ghost tap" onClick={() => void connectExtension()} disabled={busy}>
                Connect browser extension
              </button>
              <label>
                Or paste a signer link
                <input value={bunker} onChange={(event) => setBunker(event.target.value)} placeholder="bunker://…" />
              </label>
              <button type="button" className="ghost tap" onClick={() => void connectBunker()} disabled={busy || !bunker.trim()}>
                Connect pasted signer
              </button>
                </div>
              </details>
            </div>
          ) : null}
        </article>
      ) : null}

      {journey === 'A' && step === 'create' && session && secrets && !isLocalAccount(session) ? (
        <article className="stack">
          <div className="panel stack">
            <h2>Create your trade key</h2>
            <p>
              BFire will ask your signer for two approvals, both for your own account <span className="mono">{session.npub}</span>:
              first to encrypt the vault, then to publish the identity record.
            </p>
            <p className="muted">What happens next: optional extras, then the Market.</p>
            <label className="check">
              <input
                type="checkbox"
                checked={shareDebugLogs}
                onChange={(event) => setShareDebugLogs(event.target.checked)}
              />
              {DIAG_ACCOUNT_REMOTE_LABEL}
            </label>
            <ol className="how-list">
              <li>{encryptDone ? 'Encrypt vault ✓' : 'Encrypt the vault for your own npub'}</li>
              <li>{signDone ? 'Publish identity ✓' : 'Sign the BFire identity record'}</li>
            </ol>
          </div>
          {!encryptDone ? (
            <SignerPreflightCard
              session={session}
              request={{
                action: 'encrypt',
                preview: `Encrypt your BFire vault for ${shortNpub(session.npub)}`,
                why: 'This keeps the trade key readable only by you, including on another device.',
                recipientPubkey: session.pubkey,
                plaintext: vaultEnvelopeJson(
                  envelope ?? {
                    v: 2,
                    lock: 'none',
                    secrets,
                  },
                ),
              }}
              onApproved={(result) => {
                if (typeof result !== 'string') return
                setCipher(result)
                setEncryptDone(true)
              }}
              onSwitchAccount={signOut}
            />
          ) : null}
          {encryptDone && !signDone ? (
            <SignerPreflightCard
              session={session}
              request={{
                action: 'sign',
                preview: `Sign your BFire identity record as ${shortNpub(session.npub)}`,
                why: 'This publishes the trade-key binding so another device can find the same vault.',
                unsignedEvent: buildBfireIdentityUnsignedEvent({
                  tradePubkey: tradePubkeyFromSecrets(secrets),
                  lock: envelope?.lock ?? 'none',
                  relays,
                  encryptedVault: cipher,
                }),
              }}
              onApproved={(result) => {
                if (typeof result === 'string') return
                setSignDone(true)
                void finishCreate(result, envelope ?? { v: 2, lock: 'none', secrets }, secrets)
              }}
              onSwitchAccount={signOut}
            />
          ) : null}
        </article>
      ) : null}

      {journey === 'A' && step === 'extras' && session && !isLocalAccount(session) ? (
        <article className="panel stack">
          <h2>Optional extras</h2>
          <p>You can add a vault passphrase now, or skip and go to the Market.</p>
          <p className="muted">What happens next: Market.</p>
          <p className="muted">Recovery tip: To open this account on another device later, connect the same Nostr signer (and enter your vault password if you set one).</p>
          <label className="check">
            <input
              type="checkbox"
              checked={shareDebugLogs}
              onChange={(event) => setShareDebugLogs(event.target.checked)}
            />
            {DIAG_ACCOUNT_REMOTE_LABEL}
          </label>
          <label className="check">
            <input type="checkbox" checked={wantPassphrase} onChange={(event) => setWantPassphrase(event.target.checked)} />
            Add a vault passphrase
          </label>
          {wantPassphrase ? (
            <>
              <label>
                Passphrase
                <input type="password" value={passphrase} onChange={(event) => setPassphrase(event.target.value)} />
              </label>
              <label>
                Confirm passphrase
                <input type="password" value={passphraseConfirm} onChange={(event) => setPassphraseConfirm(event.target.value)} />
              </label>
              {!envelope || envelope.lock !== 'passphrase' ? (
                <button type="button" className="ghost tap" onClick={() => void applyPassphrase()}>
                  Seal with passphrase
                </button>
              ) : null}
              {envelope?.lock === 'passphrase' && !encryptDone ? (
                <SignerPreflightCard
                  session={session}
                  request={{
                    action: 'encrypt',
                    preview: `Re-encrypt your BFire vault for ${shortNpub(session.npub)}`,
                    why: 'The passphrase wraps the trade key before it is stored in your signer-encrypted vault.',
                    recipientPubkey: session.pubkey,
                    plaintext: vaultEnvelopeJson(envelope),
                  }}
                  onApproved={(result) => {
                    if (typeof result !== 'string') return
                    setCipher(result)
                    setEncryptDone(true)
                  }}
                  onSwitchAccount={signOut}
                />
              ) : null}
              {envelope?.lock === 'passphrase' && encryptDone && !signDone ? (
                <SignerPreflightCard
                  session={session}
                  request={{
                    action: 'sign',
                    preview: `Sign the updated BFire identity record as ${shortNpub(session.npub)}`,
                    why: 'The public lock tag tells a new device to ask for the passphrase.',
                    unsignedEvent: buildBfireIdentityUnsignedEvent({
                      tradePubkey: tradePubkeyFromSecrets(secrets ?? createVaultSecrets()),
                      lock: 'passphrase',
                      relays,
                      encryptedVault: cipher,
                    }),
                  }}
                  onApproved={(result) => {
                    if (typeof result === 'string' || !secrets || !envelope) return
                    setSignDone(true)
                    void finishCreate(result, envelope, secrets)
                    setSession(applyVaultToSession(session, secrets, 'passphrase'))
                  }}
                  onSwitchAccount={signOut}
                />
              ) : null}
            </>
          ) : null}
          <button type="button" className="primary tap" onClick={landOnMarket}>
            Go to Market
          </button>
          <button type="button" className="ghost tap" onClick={landOnMarket}>
            Skip
          </button>
        </article>
      ) : null}

      {localBackup && session && recoveryKey ? (
        <article className="panel stack recovery-backup">
          <h2>Back up this key now</h2>
          <p>This key is how you get back into your account later.</p>
          <p className="muted">{RECOVERY_KEY_BACKUP_TIP} Never give it to anyone.</p>
          <p className="mono recovery-key">{revealNsec ? recoveryKey : 'nsec1••••••••••••••••••••••••••••••••••••••••••••••••••••'}</p>
          <div className="role-switch">
            <button type="button" className="ghost tap" onClick={() => setRevealNsec((value) => !value)}>
              {revealNsec ? 'Hide recovery key' : 'Reveal'}
            </button>
            <button type="button" className="ghost tap" onClick={() => void copyRecoveryKey()}>
              {copiedNsec ? 'Copied ✓' : 'Copy'}
            </button>
          </div>
          <label className="check">
            <input type="checkbox" checked={wantPassphrase} onChange={(event) => setWantPassphrase(event.target.checked)} />
            Add a vault passphrase
          </label>
          {wantPassphrase ? (
            <>
              <label>
                Passphrase
                <input type="password" value={passphrase} onChange={(event) => setPassphrase(event.target.value)} />
              </label>
              <label>
                Confirm passphrase
                <input type="password" value={passphraseConfirm} onChange={(event) => setPassphraseConfirm(event.target.value)} />
              </label>
            </>
          ) : null}
          <button type="button" className="primary tap" onClick={() => void continueFromBackup()} disabled={busy}>
            Continue to Market
          </button>
        </article>
      ) : null}

      {step === 'vault-miss' && session ? (
        <article className="panel stack">
          <h2>Could not find your vault on relays</h2>
          <p>
            Restoring this recovery key did not return your BFire vault. Retry, check relays, or explicitly create a
            fresh wallet. Creating a fresh wallet makes a new Arkade seed and cannot recover sats from the missing vault.
          </p>
          <button
            type="button"
            className="primary tap"
            onClick={() => {
              localSetupPubkey.current = null
              setStatus('Checking relays for an existing BFire account…')
              void fetchBfireIdentity(session.pubkey, relays)
                .then((found) => setupLocalAccount(session, found))
                .catch(() => {
                  setStep('vault-miss')
                  setStatus('Could not find your vault on relays')
                })
            }}
          >
            Retry
          </button>
          <Link className="ghost tap" to="/settings">
            Check relays
          </Link>
          <button
            type="button"
            className="ghost tap"
            onClick={() => {
              const confirmed = window.confirm(
                'Create a fresh wallet? This mints a new Arkade seed. Sats in the missing vault will not be recovered.',
              )
              if (!confirmed) return
              localIntent.current = 'create'
              localSetupPubkey.current = session.pubkey
              void setupLocalAccount(session, null)
            }}
          >
            Explicitly create fresh wallet (warning)
          </button>
        </article>
      ) : null}

      {journey === 'B' && step === 'unlock' && session && identity ? (
        <article className="stack">
          <div className="panel stack">
            <h2>Welcome back. We found your BFire account from another device.</h2>
            <p>
              {isLocalAccount(session)
                ? 'Unlock your BFire vault on this device.'
                : 'Unlock your BFire vault with one signer approval for your own npub.'}
            </p>
            <p className="muted">What happens next: BFire opens My Trades if a trade is waiting, otherwise the Market.</p>
            {identity.lock === 'passphrase' ? (
              <label>
                Vault passphrase
                <input type="password" value={passphrase} onChange={(event) => setPassphrase(event.target.value)} />
              </label>
            ) : null}
            <p>
              {tradeReady ? 'Trade key ✓' : 'Trade key'}
              {' · '}
              {walletReady ? 'Wallet ✓' : 'Wallet'}
            </p>
          </div>
          {isLocalAccount(session) ? (
            identity.lock === 'passphrase' ? (
              <button
                type="button"
                className="primary tap"
                onClick={() => {
                  if (unlockPlain) void finishLocalUnlock(session, unlockPlain)
                  else void decryptLocalVaultPlaintext(session, identity).then((plain) => finishLocalUnlock(session, plain))
                }}
              >
                Unlock vault
              </button>
            ) : null
          ) : !unlockPlain ? (
            <SignerPreflightCard
              session={session}
              vaultOwnerPubkey={identity.pubkey}
              request={{
                action: 'decrypt',
                preview: `Decrypt your BFire vault for ${shortNpub(session.npub)}`,
                why: 'This device needs the trade key and wallet seed stored in your encrypted identity record.',
                senderPubkey: session.pubkey,
                ciphertext: identity.content,
              }}
              onApproved={(result) => {
                if (typeof result !== 'string') return
                setUnlockPlain(result)
                void finishUnlock(result)
              }}
              onSwitchAccount={signOut}
            />
          ) : identity.lock === 'passphrase' ? (
            <button type="button" className="primary tap" onClick={() => void finishUnlock(unlockPlain)}>
              Unlock vault
            </button>
          ) : null}
        </article>
      ) : null}

      {status && !(step === 'connect' && showNostrSignIn) ? <p ref={statusRef}>{status}</p> : null}
    </section>
  )
}

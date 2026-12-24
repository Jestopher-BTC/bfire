import { useEffect, useMemo, useState } from 'react'
import { Navigate, useNavigate } from 'react-router-dom'
import type { Event as NostrEvent } from 'nostr-tools'
import { SignerPreflightCard } from '../components/SignerPreflightCard'
import { launchSignerApp } from '../nostr/auth'
import {
  applyVaultToSession,
  buildBfireIdentityUnsignedEvent,
  createVaultSecrets,
  fetchBfireIdentity,
  parseEncryptedVaultPlaintext,
  publishBfireIdentity,
  tradePubkeyFromSecrets,
  type BfireIdentityRecord,
} from '../nostr/identity'
import { lockVaultSecrets, unlockVaultSecrets, vaultEnvelopeJson, WrongPassphraseError, type VaultEnvelopeV2, type VaultSecrets } from '../lib/vaultCrypto'
import { qrDataUrl } from '../lib/qr'
import { shortNpub } from '../lib/format'
import { useAppState } from '../state/AppState'
import { activeRelays } from '../nostr/relayList'

type Journey = 'A' | 'B'
type Step = 'connect' | 'create' | 'extras' | 'unlock'

export function WelcomePage() {
  const {
    session,
    signInEphemeral,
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
  const navigate = useNavigate()
  const relays = useMemo(() => activeRelays(customRelays), [customRelays])
  const [status, setStatus] = useState('')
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

  useEffect(() => {
    if (!session?.pubkey) {
      setJourney(null)
      setStep('connect')
      return
    }
    let cancelled = false
    setStatus('Checking relays for an existing BFire account…')
    void fetchBfireIdentity(session.pubkey, relays)
      .then((found) => {
        if (cancelled) return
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
        const nextSecrets = createVaultSecrets()
        setSecrets(nextSecrets)
        setJourney('A')
        setStep('create')
        setStatus(error instanceof Error ? error.message : 'Could not check relays. You can still create a new trade key.')
      })
    return () => {
      cancelled = true
    }
  }, [session?.pubkey, relays])

  async function connectPractice() {
    setBusy(true)
    setStatus('')
    try {
      await signInEphemeral()
    } catch (error) {
      setStatus(error instanceof Error ? error.message : 'Could not start a practice account.')
    } finally {
      setBusy(false)
    }
  }

  async function connectExtension() {
    setBusy(true)
    setStatus('')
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
    try {
      await publishBfireIdentity(signed, relays)
    } catch {
      // Local unlock still proceeds if relays are unreachable during first setup.
    }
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
      setTradeReady(true)
      setWalletReady(true)
      setSession(applyVaultToSession(session, opened, parsed.lock))
      completeOnboarding()
      const openTrades = trades.some((item) => !item.demo && item.trade.stage !== 'closed' && item.trade.stage !== 'canceled')
      navigate(openTrades ? '/trades' : '/')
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

  function landOnMarket() {
    completeOnboarding()
    navigate('/')
  }

  if (!onboardingNeeded && session?.vaultUnlocked) {
    return <Navigate to="/" replace />
  }

  const stepLabel =
    journey === 'B'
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
      <p className="kicker">Welcome</p>
      <h1>{journey === 'B' ? 'Unlock BFire on this device' : 'Set up BFire'}</h1>
      <p className="muted">{stepLabel}</p>

      {step === 'connect' ? (
        <article className="panel stack">
          <h2>Connect your Nostr identity</h2>
          <p>
            BFire uses the Nostr account you already have. After you connect, this device looks for a BFire trade key
            from another phone or laptop.
          </p>
          <p className="muted">What happens next: you will create or unlock a BFire-only trade key. Nothing is sent to a signer until you tap Send to Signer.</p>
          <button type="button" className="primary tap" onClick={() => void openSignerApp()} disabled={busy}>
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
          <button type="button" className="ghost tap" onClick={() => void connectPractice()} disabled={busy}>
            Practice on this device
          </button>
        </article>
      ) : null}

      {journey === 'A' && step === 'create' && session && secrets ? (
        <article className="stack">
          <div className="panel stack">
            <h2>Create your trade key</h2>
            <p>
              BFire will ask your signer for two approvals, both for your own account <span className="mono">{session.npub}</span>:
              first to encrypt the vault, then to publish the identity record.
            </p>
            <p className="muted">What happens next: optional extras, then the Market.</p>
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

      {journey === 'A' && step === 'extras' && session ? (
        <article className="panel stack">
          <h2>Optional extras</h2>
          <p>You can add a vault passphrase now, or skip and go to the Market.</p>
          <p className="muted">What happens next: Market.</p>
          <p className="muted">Recovery tip: To open this account on another device later, connect the same Nostr signer (and enter your vault password if you set one).</p>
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

      {journey === 'B' && step === 'unlock' && session && identity ? (
        <article className="stack">
          <div className="panel stack">
            <h2>Welcome back. We found your BFire account from another device.</h2>
            <p>Unlock your BFire vault with one signer approval for your own npub.</p>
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
          {!unlockPlain ? (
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

      {status ? <p>{status}</p> : null}
    </section>
  )
}

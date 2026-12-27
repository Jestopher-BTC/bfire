import { useEffect, useState } from 'react'
import { Link, useLocation } from 'react-router-dom'
import type { Event as NostrEvent } from 'nostr-tools'
import { useAppState } from '../state/AppState'
import { openEphemeralArkWallet, probeOperator, type ArkWalletStatus } from '../ark/wallet'
import { launchSignerApp, sessionUsesLocalKey } from '../nostr/auth'
import { publishVault, recoveryKeyFromSession, rememberVaultPassphrase, sealVaultWithLocalKey, VAULT_NOT_BACKED_UP_MESSAGE } from '../nostr/localAccount'
import { qrDataUrl } from '../lib/qr'
import { modeCopy } from '../lib/modeCopy'
import { shortNpub } from '../lib/format'
import { isLightningAddress } from '../lib/lightning'
import { SignerPreflightCard } from '../components/SignerPreflightCard'
import {
  applyVaultToSession,
  buildBfireIdentityUnsignedEvent,
  rotateTradeKey,
  tradePubkeyFromSecrets,
} from '../nostr/identity'
import { lockVaultSecrets, vaultEnvelopeJson, type VaultEnvelopeV2, type VaultSecrets } from '../lib/vaultCrypto'
import { activeRelays } from '../nostr/relayList'
import {
  clearDiagnosticLog,
  exportDiagnosticLog,
  getDiagSettings,
  getDiagnosticLogCount,
  setDiagEnabled,
  setDiagRemoteEnabled,
  subscribeDiagLog,
} from '../lib/diagLog'
import { DEFAULT_BLOSSOM_SERVERS } from '../protocol/constants'
import { loadBlossomServer, saveBlossomServer } from '../nostr/blossom'
import { LocationSettingsCard } from '../components/LocationSettingsCard'
import { InlineConfirm } from '../components/InlineConfirm'
import { useActionFeedback } from '../state/ActionFeedback'

function DiagnosticLoggingCard({ onStatus }: { onStatus: (message: string) => void }) {
  const [settings, setSettings] = useState(() => getDiagSettings())
  const [count, setCount] = useState(() => getDiagnosticLogCount())
  const [cardStatus, setCardStatus] = useState('')

  useEffect(() => {
    return subscribeDiagLog(() => {
      setSettings(getDiagSettings())
      setCount(getDiagnosticLogCount())
    })
  }, [])

  function note(message: string) {
    setCardStatus(message)
    onStatus(message)
  }

  async function copyJson() {
    const json = JSON.stringify(exportDiagnosticLog(), null, 2)
    await navigator.clipboard.writeText(json)
    note('Diagnostic log copied.')
  }

  function downloadJson() {
    const json = JSON.stringify(exportDiagnosticLog(), null, 2)
    const blob = new Blob([json], { type: 'application/json' })
    const url = URL.createObjectURL(blob)
    const link = document.createElement('a')
    link.href = url
    link.download = `bfire-diag-${settings.deviceId}.json`
    link.click()
    URL.revokeObjectURL(url)
    note('Diagnostic log downloaded.')
  }

  return (
    <article className="stack diag-card">
      <h3>Diagnostic logging</h3>
      <label className="check">
        <input
          type="checkbox"
          checked={settings.enabled}
          onChange={(event) => {
            setCardStatus('')
            setSettings(setDiagEnabled(event.target.checked))
          }}
        />
        Enable local diagnostic logging
      </label>
      <label className="check">
        <input
          type="checkbox"
          checked={settings.remoteEnabled}
          disabled={!settings.enabled}
          onChange={(event) => setSettings(setDiagRemoteEnabled(event.target.checked))}
        />
        Stream logs to bfire.org collector (/api/debug-log)
      </label>
      <p className="muted">
        Device ID <span className="mono">{settings.deviceId}</span>
        {' · '}
        {count} stored event{count === 1 ? '' : 's'}
      </p>
      <div className="role-switch">
        <button type="button" className="ghost tap" onClick={() => void copyJson()}>
          Copy JSON
        </button>
        <button type="button" className="ghost tap" onClick={downloadJson}>
          Download JSON
        </button>
        <button
          type="button"
          className="ghost tap"
          onClick={() => {
            clearDiagnosticLog()
            note('Diagnostic log cleared.')
          }}
        >
          Clear log
        </button>
      </div>
      <p className="muted">Off by default. Captures relay, trade-sync, and Arkade flow events without private keys or secrets.</p>
      {cardStatus ? <p>{cardStatus}</p> : null}
    </article>
  )
}

export function SettingsPage() {
  const {
    session,
    setSession,
    advanced,
    setAdvanced,
    inspectorOpen,
    setInspectorOpen,
    sandbox,
    setSandbox,
    customRelays,
    setCustomRelays,
    signInNip07,
    signInNip46,
    beginSignerPairing,
    finishSignerPairing,
    signOut,
    displayName,
    setDisplayName,
    lud16Draft,
    setLud16Draft,
    saveLightningAddress,
    trade,
    theme,
    setTheme,
  } = useAppState()
  const location = useLocation()
  const copy = modeCopy(sandbox)
  const relays = activeRelays(customRelays)
  const { notify } = useActionFeedback()
  const [status, setStatus] = useState('')
  const [payoutPhase, setPayoutPhase] = useState<'idle' | 'working' | 'saved' | 'error'>('idle')
  const [payoutNote, setPayoutNote] = useState('')
  const [bunker, setBunker] = useState('')
  const [pairingUri, setPairingUri] = useState('')
  const [pairingQr, setPairingQr] = useState('')
  const [pairingBusy, setPairingBusy] = useState(false)
  const [relayText, setRelayText] = useState(customRelays.join('\n'))
  const [blossomServer, setBlossomServer] = useState(() => loadBlossomServer())
  const [ark, setArk] = useState<ArkWalletStatus | null>(null)
  const [passphrase, setPassphrase] = useState('')
  const [passphraseConfirm, setPassphraseConfirm] = useState('')
  const [pendingEnvelope, setPendingEnvelope] = useState<VaultEnvelopeV2 | null>(null)
  const [pendingSecrets, setPendingSecrets] = useState<VaultSecrets | null>(null)
  const [pendingCipher, setPendingCipher] = useState('')
  const [pendingLock, setPendingLock] = useState<'none' | 'passphrase' | null>(null)
  const [resealEncryptDone, setResealEncryptDone] = useState(false)
  const [showTradeKey, setShowTradeKey] = useState(false)
  const [showRecoveryKey, setShowRecoveryKey] = useState(false)
  const [copiedRecoveryKey, setCopiedRecoveryKey] = useState(false)
  const recoveryKey = recoveryKeyFromSession(session)

  useEffect(() => {
    const id = location.hash.replace('#', '')
    if (!id) return
    const target = document.getElementById(id)
    if (target instanceof HTMLDetailsElement) target.open = true
    target?.scrollIntoView({ block: 'start' })
  }, [location.hash])

  function note(message: string, tone: 'ok' | 'error' | 'working' = 'ok') {
    setStatus(message)
    notify(message, tone)
  }

  async function run(label: string, fn: () => Promise<void>) {
    try {
      setStatus(`${label}…`)
      notify(`${label}…`, 'working')
      await fn()
      note(`${label} complete.`)
    } catch (error) {
      note(error instanceof Error ? error.message : 'Failed', 'error')
    }
  }

  async function savePayoutAddress() {
    setPayoutPhase('working')
    setPayoutNote('')
    notify('Saving Lightning Address…', 'working')
    try {
      await saveLightningAddress(lud16Draft)
      setPayoutPhase('saved')
      setPayoutNote('Saved ✓')
      note('Lightning Address saved ✓')
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Could not save that address.'
      setPayoutPhase('error')
      setPayoutNote(message)
      note(message, 'error')
    }
  }

  async function openSignerApp() {
    setPairingBusy(true)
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
      note('Signer app connected.')
    } catch (error) {
      setStatus(error instanceof Error ? error.message : 'Could not connect that signer app.')
    } finally {
      setPairingBusy(false)
    }
  }

  function currentSecrets(): VaultSecrets | null {
    if (!session?.tradeSecretHex || !session.arkSecretHex) return null
    return {
      tradeSecretHex: session.tradeSecretHex,
      arkSeedHex: session.arkSecretHex,
      createdAt: Math.floor(Date.now() / 1000),
    }
  }

  async function beginReseal(nextLock: 'none' | 'passphrase', nextSecrets: VaultSecrets) {
    if (session && sessionUsesLocalKey(session)) {
      try {
        setStatus('Saving the updated vault…')
        const sealed = await sealVaultWithLocalKey(
          session,
          nextSecrets,
          relays,
          nextLock === 'passphrase' ? passphrase : undefined,
        )
        rememberVaultPassphrase(nextLock === 'passphrase' ? passphrase : undefined)
        setSession(sealed.session)
        setPassphrase('')
        setPassphraseConfirm('')
        if (sealed.published) note('Updated ✓')
        else setStatus(VAULT_NOT_BACKED_UP_MESSAGE)
      } catch (error) {
        setStatus(error instanceof Error ? error.message : 'Could not update the vault.')
      }
      return
    }
    const envelope =
      nextLock === 'passphrase'
        ? await lockVaultSecrets(nextSecrets, { passphrase })
        : await lockVaultSecrets(nextSecrets)
    setPendingSecrets(nextSecrets)
    setPendingEnvelope(envelope)
    setPendingLock(nextLock)
    setPendingCipher('')
    setResealEncryptDone(false)
    setStatus('Approve the signer to save the updated vault.')
  }

  async function finishReseal(signed: NostrEvent) {
    if (!session || !pendingSecrets || !pendingLock) return
    const published = await publishVault(signed, relays)
    setSession(applyVaultToSession(session, pendingSecrets, pendingLock))
    setPendingEnvelope(null)
    setPendingSecrets(null)
    setPendingCipher('')
    setPendingLock(null)
    setResealEncryptDone(false)
    setPassphrase('')
    setPassphraseConfirm('')
    if (published) note('Updated ✓')
    else setStatus(VAULT_NOT_BACKED_UP_MESSAGE)
  }

  return (
    <section className="stack settings-page">
      <p className="kicker">Settings</p>
      <h1>Account and vault</h1>
      <p>Payout address, relays, signer pairing, and appearance. Protocol details stay under Advanced.</p>

      <article className="panel stack" id="profile">
        <h2>Display name</h2>
        <label>
          Name shown on this device
          <input value={displayName} onChange={(event) => setDisplayName(event.target.value)} placeholder="Jesse" />
        </label>
      </article>

      <LocationSettingsCard />

      <article className="panel stack" id="appearance">
        <h2>Appearance</h2>
        <p className="muted">
          Daylight Post is the light default. Night Watch is the dark ledger. Switch anytime; the rest of BFire stays the
          same.
        </p>
        <button type="button" className="ghost tap" onClick={() => setTheme(theme === 'dark' ? 'light' : 'dark')}>
          Switch to {theme === 'dark' ? 'Daylight Post' : 'Night Watch'}
        </button>
      </article>

      <article className="panel stack" id="payout">
        <h2>Lightning payout address</h2>
        <label>
          Lightning Address
          <input
            value={lud16Draft}
            onChange={(event) => setLud16Draft(event.target.value)}
            placeholder="you@strike.me"
            autoCapitalize="none"
            autoCorrect="off"
          />
        </label>
        <div className="save-row">
          <button
            type="button"
            className="primary tap"
            disabled={!isLightningAddress(lud16Draft) || payoutPhase === 'working'}
            onClick={() => void savePayoutAddress()}
          >
            {payoutPhase === 'working' ? 'Saving…' : payoutPhase === 'saved' ? 'Saved ✓' : 'Save Lightning Address'}
          </button>
          <InlineConfirm
            message={payoutNote}
            tone={payoutPhase === 'error' ? 'error' : payoutPhase === 'working' ? 'working' : 'ok'}
          />
        </div>
      </article>

      {session?.secretHex ? (
        <article className="panel stack recovery-backup" id="recovery">
          <h2>Recovery key (nsec)</h2>
          <p className="muted">This key is how you recover your account or move it to Primal or Amber later.</p>
          {showRecoveryKey && recoveryKey ? (
            <p className="mono recovery-key">{recoveryKey}</p>
          ) : (
            <p className="muted">Hidden until you reveal it.</p>
          )}
          <div className="role-switch">
            <button type="button" className="ghost tap" onClick={() => setShowRecoveryKey((value) => !value)}>
              {showRecoveryKey ? 'Hide recovery key' : 'Reveal recovery key'}
            </button>
            <button
              type="button"
              className="ghost tap"
              onClick={() => {
                if (!recoveryKey) return
                void navigator.clipboard.writeText(recoveryKey).then(
                  () => {
                    setCopiedRecoveryKey(true)
                    note('Copied ✓')
                  },
                  () => {
                    setCopiedRecoveryKey(false)
                    note('Could not copy the recovery key. Reveal it and copy it yourself.', 'error')
                  },
                )
              }}
            >
              {copiedRecoveryKey ? 'Copied ✓' : 'Copy'}
            </button>
          </div>
        </article>
      ) : null}

      <article className="panel stack" id="vault">
        <h2>Vault passphrase</h2>
        <p className="muted">
          {session?.vaultLock === 'passphrase'
            ? session.secretHex
              ? 'This vault asks for a passphrase after it is decrypted on this device.'
              : 'This vault asks for a passphrase after the signer decrypts it.'
            : session?.secretHex
              ? 'Off by default. The encrypted vault on this device is enough for most people.'
              : 'Off by default. The signer-encrypted vault is enough for most people.'}
        </p>
        {session?.vaultUnlocked ? (
          <>
            <label>
              New passphrase
              <input type="password" value={passphrase} onChange={(event) => setPassphrase(event.target.value)} />
            </label>
            <label>
              Confirm passphrase
              <input type="password" value={passphraseConfirm} onChange={(event) => setPassphraseConfirm(event.target.value)} />
            </label>
            <button
              type="button"
              className="ghost tap"
              onClick={() => {
                const secrets = currentSecrets()
                if (!secrets) {
                  setStatus('Unlock the vault before changing the passphrase.')
                  return
                }
                if (passphrase.trim().length < 8 || passphrase !== passphraseConfirm) {
                  setStatus('Use a matching passphrase of at least 8 characters.')
                  return
                }
                void beginReseal('passphrase', secrets)
              }}
            >
              Turn passphrase on
            </button>
            {session.vaultLock === 'passphrase' ? (
              <button
                type="button"
                className="ghost tap"
                onClick={() => {
                  const secrets = currentSecrets()
                  if (!secrets) return
                  void beginReseal('none', secrets)
                }}
              >
                Turn passphrase off
              </button>
            ) : null}
          </>
        ) : (
          <p className="muted">Connect and unlock BFire before changing the vault lock.</p>
        )}
      </article>

      <article className="panel stack" id="devices">
        <h2>Devices</h2>
        <p className="muted">Every device that unlocks this Nostr account shares the same trade key and Arkade address.</p>
        {session?.tradePubkey ? (
          <>
            <button type="button" className="ghost tap" onClick={() => setShowTradeKey((value) => !value)}>
              {showTradeKey ? 'Hide trade key' : 'View trade key'}
            </button>
            {showTradeKey ? <p className="mono">{session.tradePubkey}</p> : null}
            <button
              type="button"
              className="ghost tap"
              onClick={() => {
                const secrets = currentSecrets()
                if (!secrets) {
                  setStatus('Unlock the vault before rotating the trade key.')
                  return
                }
                if (session.vaultLock === 'passphrase' && passphrase.trim().length < 8) {
                  setStatus('Enter the vault passphrase before rotating the trade key.')
                  return
                }
                const rotated = rotateTradeKey(secrets)
                void beginReseal(session.vaultLock === 'passphrase' ? 'passphrase' : 'none', rotated.secrets)
              }}
            >
              Rotate trade key
            </button>
          </>
        ) : (
          <p className="muted">No trade key on this device yet.</p>
        )}
      </article>

      {session && pendingEnvelope && pendingSecrets && pendingLock ? (
        <>
          {!resealEncryptDone ? (
            <SignerPreflightCard
              session={session}
              request={{
                action: 'encrypt',
                preview: `Encrypt the updated BFire vault for ${shortNpub(session.npub)}`,
                why: 'The new trade key or passphrase wrap stays readable only by your own account.',
                recipientPubkey: session.pubkey,
                plaintext: vaultEnvelopeJson(pendingEnvelope),
              }}
              onApproved={(result) => {
                if (typeof result !== 'string') return
                setPendingCipher(result)
                setResealEncryptDone(true)
              }}
              onSwitchAccount={signOut}
            />
          ) : (
            <SignerPreflightCard
              session={session}
              request={{
                action: 'sign',
                preview: `Sign the updated BFire identity record as ${shortNpub(session.npub)}`,
                why: 'Other devices need the new trade-key binding and lock setting.',
                unsignedEvent: buildBfireIdentityUnsignedEvent({
                  tradePubkey: tradePubkeyFromSecrets(pendingSecrets),
                  lock: pendingLock,
                  relays,
                  encryptedVault: pendingCipher,
                }),
              }}
              onApproved={(result) => {
                if (typeof result === 'string') return
                void finishReseal(result)
              }}
              onSwitchAccount={signOut}
            />
          )}
        </>
      ) : null}

      <article className="panel stack" id="signer">
        <h2>External signer</h2>
        <p className="muted">Pair Primal, Amber, or another signer app. One approval stays on this device for the session.</p>
        <button type="button" className="primary tap" onClick={() => void openSignerApp()} disabled={pairingBusy}>
          {pairingBusy ? 'Waiting for your signer app…' : 'Open Signer App (Primal / Amber)'}
        </button>
        {pairingUri ? (
          <div className="stack pairing-box">
            {pairingQr ? <img className="pairing-qr" src={pairingQr} alt="Signer pairing code" /> : null}
            <button
              type="button"
              className="ghost tap"
              onClick={() => {
                void navigator.clipboard.writeText(pairingUri)
                note('Copied ✓')
              }}
            >
              Copy pairing link
            </button>
          </div>
        ) : null}
        <button type="button" className="ghost tap" onClick={() => void run('Browser signer', signInNip07)}>
          Connect browser extension
        </button>
        <label>
          Or paste a signer link
          <input value={bunker} onChange={(e) => setBunker(e.target.value)} placeholder="bunker://…" />
        </label>
        <button type="button" className="ghost tap" onClick={() => void run('Remote signer', () => signInNip46(bunker))}>
          Connect pasted signer
        </button>
      </article>

      <article className="panel stack" id="relays">
        <h2>Nostr relays</h2>
        <label>
          One relay URL per line
          <textarea rows={4} value={relayText} onChange={(e) => setRelayText(e.target.value)} />
        </label>
        <button
          type="button"
          className="ghost tap"
          onClick={() => {
            setCustomRelays(relayText.split('\n'))
            note('Saved ✓')
          }}
        >
          Save relays
        </button>
      </article>

      <details className="panel advanced-box" id="advanced">
        <summary>Advanced</summary>
        <p className="muted">Relays, Arkade internals, Practice or Live mode, signer reconnect, and diagnostic logs.</p>

        <article className="stack" id="mode">
          <h3>Mode</h3>
          <p>{copy.detail}</p>
          <div className="role-switch" role="group" aria-label="Payment mode">
            <button type="button" className={sandbox ? 'chip on tap' : 'chip tap'} onClick={() => setSandbox(true)}>
              Practice
            </button>
            <button type="button" className={!sandbox ? 'chip on tap' : 'chip tap'} onClick={() => setSandbox(false)}>
              Live
            </button>
          </div>
        </article>

        <p className="muted">Signer pairing now lives above, next to relays.</p>

        <article className="stack" id="blossom">
          <h3>Blossom photo server</h3>
          <p className="muted">
            Listing photos upload to this https:// server. Default is {DEFAULT_BLOSSOM_SERVERS[0]}, with fallback{' '}
            {DEFAULT_BLOSSOM_SERVERS[1]}.
          </p>
          <div className="role-switch" role="group" aria-label="Suggested Blossom servers">
            {DEFAULT_BLOSSOM_SERVERS.map((server) => (
              <button
                key={server}
                type="button"
                className={blossomServer === server ? 'chip on tap' : 'chip tap'}
                onClick={() => {
                  try {
                    setBlossomServer(saveBlossomServer(server))
                    note('Saved ✓')
                  } catch (error) {
                    setStatus(error instanceof Error ? error.message : 'Enter an https:// Blossom server URL.')
                  }
                }}
              >
                {server.replace(/^https:\/\//, '')}
              </button>
            ))}
          </div>
          <label>
            Blossom server URL
            <input
              value={blossomServer}
              onChange={(event) => setBlossomServer(event.target.value)}
              placeholder={DEFAULT_BLOSSOM_SERVERS[0]}
              inputMode="url"
              autoCapitalize="none"
              autoCorrect="off"
            />
          </label>
          <button
            type="button"
            className="ghost tap"
            onClick={() => {
              try {
                setBlossomServer(saveBlossomServer(blossomServer))
                note('Saved ✓')
              } catch (error) {
                setStatus(error instanceof Error ? error.message : 'Enter an https:// Blossom server URL.')
              }
            }}
          >
            Save Blossom server
          </button>
        </article>

        <p className="muted">Relay URLs are edited in Nostr relays above.</p>

        <article className="stack" id="arkade">
          <h3>Arkade wallet</h3>
          <button
            type="button"
            className="ghost tap"
            onClick={() =>
              void run('Wallet check', async () => {
                if (!session?.arkSecretHex) throw new Error('Unlock the vault first.')
                setArk(await openEphemeralArkWallet(session.arkSecretHex))
              })
            }
          >
            Check settlement wallet
          </button>
          <button type="button" className="ghost tap" onClick={() => void probeOperator().then(setArk)}>
            Check settlement network
          </button>
          {ark ? (
            <p className="muted">
              {ark.connected ? `Operator reachable (${ark.network}).` : ark.error} {ark.address ? `Address ${ark.address}` : ''}
            </p>
          ) : null}
        </article>

        <article className="stack" id="diagnostics">
          <h3>Diagnostics</h3>
          <p className="muted">Raw inspector, handshake log, and local diagnostic tools. These stay off the trade screen.</p>
          <DiagnosticLoggingCard onStatus={(message) => note(message)} />
          <label className="check">
            <input type="checkbox" checked={advanced} onChange={(e) => setAdvanced(e.target.checked)} />
            Show advanced tools
          </label>
          {advanced ? (
            <div className="stack">
              <button type="button" className="ghost tap" onClick={() => setInspectorOpen(!inspectorOpen)}>
                {inspectorOpen ? 'Hide inspector' : 'Open inspector'}
              </button>
              {trade ? (
                <div className="stack">
                  <h4>Handshake log</h4>
                  {trade.handshake.length ? (
                    trade.handshake.map((item) => (
                      <pre key={item.id}>{JSON.stringify({ type: item.type, from: item.from, payload: item.payload }, null, 2)}</pre>
                    ))
                  ) : (
                    <p className="muted">No trade messages on this device yet.</p>
                  )}
                  {trade.log.length ? (
                    <>
                      <h4>Trade log</h4>
                      <pre>{trade.log.join('\n')}</pre>
                    </>
                  ) : null}
                </div>
              ) : (
                <p className="muted">Open a trade to see its handshake log here.</p>
              )}
            </div>
          ) : null}
        </article>
      </details>

      <p>
        <Link className="text-link tap" to="/payout">
          Lightning Address and payout
        </Link>
      </p>
      {status ? <InlineConfirm message={status} /> : null}
    </section>
  )
}

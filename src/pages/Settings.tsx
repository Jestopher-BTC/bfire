import { useEffect, useState } from 'react'
import { Link, useLocation, useNavigate } from 'react-router-dom'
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
import { DEFAULT_BLOSSOM_SERVERS } from '../protocol/constants'
import { loadBlossomServer, saveBlossomServer } from '../nostr/blossom'
import { LocationSettingsCard } from '../components/LocationSettingsCard'
import { InlineConfirm } from '../components/InlineConfirm'
import { SettingsSaveBar } from '../components/SettingsSaveBar'
import { UnsavedChangesModal } from '../components/UnsavedChangesModal'
import { settingsDraftDirty } from '../lib/settingsDraft'
import { useActionFeedback } from '../state/ActionFeedback'
import { AdvancedSettings, SettingGroup, SettingRow, openSettingRow } from '../components/SettingRow'
import { ThemeSwitcher } from '../components/ThemeSwitcher'
import { TimerAlertToggle } from '../components/TimerAlertToggle'
import { setPriceUnit, usePriceUnit } from '../lib/priceUnit'
import { isRecoverySaved } from '../lib/accountSaved'
import { RECOVERY_KEY_BACKUP_TIP } from '../lib/recoveryCopy'
import {
  SNAP_DEFAULT_L402_ENDPOINT,
  isPlausibleEndpointUrl,
  isPreviewMode,
  loadSnapEndpointUrl,
  loadSnapToListEnabled,
  resetSnapEndpointUrl,
  saveSnapEndpointUrl,
  saveSnapToListEnabled,
} from '../lib/snapToList'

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
    theme,
  } = useAppState()
  const location = useLocation()
  const navigate = useNavigate()
  const copy = modeCopy(sandbox)
  const relays = activeRelays(customRelays)
  const { notify } = useActionFeedback()
  const unit = usePriceUnit()
  const [status, setStatus] = useState('')
  const [payoutPhase, setPayoutPhase] = useState<'idle' | 'working' | 'saved' | 'error'>('idle')
  const [payoutNote, setPayoutNote] = useState('')
  const [bunker, setBunker] = useState('')
  const [pairingUri, setPairingUri] = useState('')
  const [pairingQr, setPairingQr] = useState('')
  const [pairingBusy, setPairingBusy] = useState(false)
  const [displayNameDraft, setDisplayNameDraft] = useState(displayName)
  const [savedDisplayName, setSavedDisplayName] = useState(displayName)
  const [savedLud16, setSavedLud16] = useState(session?.lud16 ?? '')
  const [relayText, setRelayText] = useState(customRelays.join('\n'))
  const [savedRelays, setSavedRelays] = useState(customRelays.join('\n'))
  const [blossomServer, setBlossomServer] = useState(() => loadBlossomServer())
  const [savedBlossom, setSavedBlossom] = useState(() => loadBlossomServer())
  const [saveBusy, setSaveBusy] = useState(false)
  const [pendingLeaveTo, setPendingLeaveTo] = useState<string | null>(null)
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
  const [snapEndpoint, setSnapEndpoint] = useState(() => loadSnapEndpointUrl())
  const [snapEndpointNote, setSnapEndpointNote] = useState('')
  const [snapToListEnabled, setSnapToListEnabled] = useState(() => loadSnapToListEnabled())
  const recoveryKey = recoveryKeyFromSession(session)

  const dirty = settingsDraftDirty({
    displayName: displayNameDraft,
    savedDisplayName,
    lud16: lud16Draft,
    savedLud16,
    relays: relayText,
    savedRelays,
    blossom: blossomServer,
    savedBlossom,
  })
  useEffect(() => {
    const id = location.hash.replace('#', '')
    if (!id) return
    const target = document.getElementById(id)
    openSettingRow(id)
    target?.scrollIntoView({ block: 'start' })
  }, [location.hash])

  useEffect(() => {
    if (!dirty) return
    function onBeforeUnload(event: BeforeUnloadEvent) {
      event.preventDefault()
      event.returnValue = ''
    }
    window.addEventListener('beforeunload', onBeforeUnload)
    return () => window.removeEventListener('beforeunload', onBeforeUnload)
  }, [dirty])

  useEffect(() => {
    if (!dirty) return

    function leaveTargetFromAnchor(anchor: HTMLAnchorElement): string | null {
      if (anchor.target && anchor.target !== '_self') return null
      if (anchor.hasAttribute('download')) return null
      const url = new URL(anchor.href, window.location.href)
      if (url.origin !== window.location.origin) return null
      const next = `${url.pathname}${url.search}${url.hash}`
      const current = `${location.pathname}${location.search}${location.hash}`
      if (next === current) return null
      if (url.pathname === location.pathname && url.search === location.search) return null
      return next
    }

    function onClick(event: MouseEvent) {
      if (!dirty) return
      if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) {
        return
      }
      const target = event.target
      if (!(target instanceof Element)) return
      const anchor = target.closest('a[href]')
      if (!(anchor instanceof HTMLAnchorElement)) return
      const next = leaveTargetFromAnchor(anchor)
      if (!next) return
      event.preventDefault()
      event.stopPropagation()
      setPendingLeaveTo(next)
    }

    function onPopState() {
      if (!dirty) return
      window.history.pushState({ bfireSettingsGuard: true }, '', `${location.pathname}${location.search}${location.hash}`)
      setPendingLeaveTo('__history_back__')
    }

    window.history.pushState({ bfireSettingsGuard: true }, '', `${location.pathname}${location.search}${location.hash}`)
    document.addEventListener('click', onClick, true)
    window.addEventListener('popstate', onPopState)
    return () => {
      document.removeEventListener('click', onClick, true)
      window.removeEventListener('popstate', onPopState)
    }
  }, [dirty, location.hash, location.pathname, location.search])

  function note(message: string, tone: 'ok' | 'error' | 'working' = 'ok') {
    setStatus(message)
    notify(message, tone)
  }

  function discardChanges() {
    setDisplayNameDraft(savedDisplayName)
    setLud16Draft(savedLud16)
    setRelayText(savedRelays)
    setBlossomServer(savedBlossom)
    setPayoutPhase('idle')
    setPayoutNote('')
  }

  async function saveChanges(): Promise<boolean> {
    setSaveBusy(true)
    try {
      setDisplayName(displayNameDraft)
      setSavedDisplayName(displayNameDraft)

      if (lud16Draft.trim() !== savedLud16.trim()) {
        if (lud16Draft.trim()) {
          const next = await saveLightningAddress(lud16Draft)
          setSavedLud16(next.lud16 ?? lud16Draft.trim())
          setPayoutPhase('saved')
          setPayoutNote('Saved ✓')
        } else {
          setSavedLud16('')
        }
      }

      const nextRelays = relayText.split('\n')
      setCustomRelays(nextRelays)
      setSavedRelays(nextRelays.join('\n'))

      if (blossomServer.trim() !== savedBlossom.trim()) {
        const saved = saveBlossomServer(blossomServer)
        setBlossomServer(saved)
        setSavedBlossom(saved)
      }

      note('Settings saved ✓')
      return true
    } catch (error) {
      note(error instanceof Error ? error.message : 'Could not save Settings.', 'error')
      return false
    } finally {
      setSaveBusy(false)
    }
  }

  async function stayAndSave() {
    const saved = await saveChanges()
    if (!saved) return
    setPendingLeaveTo(null)
  }

  function discardAndLeave() {
    discardChanges()
    const next = pendingLeaveTo
    setPendingLeaveTo(null)
    if (next && next !== '__history_back__') navigate(next)
    else if (next === '__history_back__') navigate(-1)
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
      const next = await saveLightningAddress(lud16Draft)
      setSavedLud16(next.lud16 ?? lud16Draft.trim())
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
    <section className={dirty ? 'stack settings-page has-unsaved-changes' : 'stack settings-page'}>
      <h1>You</h1>
      {dirty ? (
        <SettingsSaveBar busy={saveBusy} onDiscard={discardChanges} onSave={() => void saveChanges()} />
      ) : null}

      {session?.secretHex && !isRecoverySaved(session.pubkey) ? (
        <a className="backup-callout" href="#recovery" onClick={() => openSettingRow('recovery')}>
          <strong>Keep a copy of your recovery key</strong>
          <span>Without it, a lost phone is a lost account.</span>
        </a>
      ) : null}

      <SettingGroup title="Account">
        <SettingRow id="profile" title="Display name" value={savedDisplayName || 'Not set'}>
        <label>
          Name shown on this device
          <input value={displayNameDraft} onChange={(event) => setDisplayNameDraft(event.target.value)} placeholder="Jesse" />
        </label>
        </SettingRow>
        <SettingRow id="payout" title="Payout address" value={savedLud16 || 'Not set'} warn={!savedLud16}>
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
        </SettingRow>
        <SettingRow id="locations" title="Locations">
          <LocationSettingsCard />
        </SettingRow>
      </SettingGroup>

      <SettingGroup title="App">
        <SettingRow id="appearance" title="Appearance" value={theme === 'dark' ? 'Dark' : 'Light'}>
          <ThemeSwitcher />
        </SettingRow>
        <SettingRow id="alerts" title="Notifications">
          <TimerAlertToggle />
        </SettingRow>
      </SettingGroup>

      <SettingGroup title="Experimental features">
        <SettingRow
          id="snap-to-list"
          title="Snap to List (Preview)"
          value={snapToListEnabled ? 'On' : 'Off'}
        >
          <p className="muted">
            Photo-to-listing drafts with L402 payment and research. Off by default. Uploaded photos use the default live
            endpoint unless you clear it for local preview. The Sell screen stays unchanged until you turn this on.
          </p>
          <div className="role-switch" role="group" aria-label="Snap to List preview">
            <button
              type="button"
              className={!snapToListEnabled ? 'chip on tap' : 'chip tap'}
              aria-pressed={!snapToListEnabled}
              onClick={() => {
                setSnapToListEnabled(saveSnapToListEnabled(false))
                note('Snap to List is off.')
              }}
            >
              Off
            </button>
            <button
              type="button"
              className={snapToListEnabled ? 'chip on tap' : 'chip tap'}
              aria-pressed={snapToListEnabled}
              onClick={() => {
                setSnapToListEnabled(saveSnapToListEnabled(true))
                note('Snap to List preview is on.')
              }}
            >
              On
            </button>
          </div>
          {snapToListEnabled ? (
            <div className="stack" id="snap-l402">
              <p className="muted">
                Snap-to-List L402 Endpoint URL. Uploaded photos use this live service. Clear the field and save to use
                local preview mode. Demo scenarios stay in preview.
              </p>
              <label>
                Endpoint URL
                <input
                  value={snapEndpoint}
                  onChange={(event) => setSnapEndpoint(event.target.value)}
                  placeholder={SNAP_DEFAULT_L402_ENDPOINT}
                  autoCapitalize="none"
                  autoCorrect="off"
                />
              </label>
              <p className="muted">
                Default: {SNAP_DEFAULT_L402_ENDPOINT}. Clear the URL and save to stay in local preview.
              </p>
              <button
                type="button"
                className="ghost tap"
                onClick={() => {
                  if (!isPlausibleEndpointUrl(snapEndpoint)) {
                    setSnapEndpointNote('Enter an http(s) URL, or leave it blank for preview mode.')
                    return
                  }
                  const saved = saveSnapEndpointUrl(snapEndpoint)
                  setSnapEndpoint(saved)
                  setSnapEndpointNote(saved ? 'Endpoint saved.' : 'Preview mode. No live L402 endpoint is set.')
                  note(saved ? 'Snap-to-List endpoint saved ✓' : 'Snap to List stays in preview mode.')
                }}
              >
                Save endpoint
              </button>
              <button
                type="button"
                className="ghost tap"
                onClick={() => {
                  const saved = resetSnapEndpointUrl()
                  setSnapEndpoint(saved)
                  setSnapEndpointNote('Reset to the default live endpoint.')
                  note('Snap-to-List endpoint reset to default ✓')
                }}
              >
                Reset to default
              </button>
              {snapEndpointNote ? <p className="muted">{snapEndpointNote}</p> : null}
              {isPreviewMode(loadSnapEndpointUrl()) ? (
                snapEndpointNote ? null : <p className="muted">Preview mode. No live L402 endpoint is set.</p>
              ) : (
                <p className="muted">Using endpoint: {loadSnapEndpointUrl()}</p>
              )}
            </div>
          ) : null}
        </SettingRow>
      </SettingGroup>

      <SettingGroup title="Security">
        {session?.secretHex ? (
          <SettingRow id="recovery" title="Recovery key">
          <p className="muted">This key is how you get back into your account later.</p>
          <p className="muted">{RECOVERY_KEY_BACKUP_TIP}</p>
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
          </SettingRow>
        ) : null}
      </SettingGroup>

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

      <SettingGroup title="Help">
        <Link className="setting-link" to="/tutorial">
          Learn how to trade
        </Link>
        <Link className="setting-link" to="/docs">
          Docs
        </Link>
        <Link className="setting-link" to="/about">
          About BFire
        </Link>
      </SettingGroup>

      <AdvancedSettings>
      <SettingGroup title="For experts">
        <SettingRow id="mode" title="Mode" value={sandbox ? 'Practice' : 'Live'}>
          <p>{copy.detail}</p>
          <div className="role-switch" role="group" aria-label="Payment mode">
            <button type="button" className={sandbox ? 'chip on tap' : 'chip tap'} onClick={() => setSandbox(true)}>
              Practice
            </button>
            <button type="button" className={!sandbox ? 'chip on tap' : 'chip tap'} onClick={() => setSandbox(false)}>
              Live
            </button>
          </div>
        </SettingRow>
        <SettingRow id="prices" title="Show prices in" value={unit === 'usd' ? 'Dollars' : 'Sats'}>
          <div className="role-switch" role="group" aria-label="Show prices in">
            {(['usd', 'sats'] as const).map((item) => (
              <button
                key={item}
                type="button"
                className={unit === item ? 'chip on tap' : 'chip tap'}
                aria-pressed={unit === item}
                onClick={() => setPriceUnit(item)}
              >
                {item === 'usd' ? 'Dollars' : 'Sats'}
              </button>
            ))}
          </div>
          <p className="muted">Trades settle in sats. Before you lock or pay, you always see the exact sats too.</p>
        </SettingRow>
        <SettingRow id="vault" title="Vault passphrase" value={session?.vaultLock === 'passphrase' ? 'On' : 'Off'}>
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
        </SettingRow>
        <SettingRow id="devices" title="Devices">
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
        </SettingRow>
        <SettingRow id="signer" title="External signer">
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
        </SettingRow>
        <SettingRow id="relays" title="Nostr relays">
        <label>
          One relay URL per line
          <textarea rows={4} value={relayText} onChange={(e) => setRelayText(e.target.value)} />
        </label>
        <button
          type="button"
          className="ghost tap"
          onClick={() => {
            const nextRelays = relayText.split('\n')
            setCustomRelays(nextRelays)
            setSavedRelays(nextRelays.join('\n'))
            note('Saved ✓')
          }}
        >
          Save relays
        </button>
        </SettingRow>
        <SettingRow id="blossom" title="Photo server">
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
                  setBlossomServer(server)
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
                const saved = saveBlossomServer(blossomServer)
                setBlossomServer(saved)
                setSavedBlossom(saved)
                note('Saved ✓')
              } catch (error) {
                setStatus(error instanceof Error ? error.message : 'Enter an https:// Blossom server URL.')
              }
            }}
          >
            Save Blossom server
          </button>
        </SettingRow>
        <SettingRow id="arkade" title="Arkade wallet check">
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
        </SettingRow>
        <SettingRow id="diagnostics" title="Logs and diagnostics">
          <p className="muted">
            Protocol, handshake, and diagnostic logs live on their own page so Settings stays short. Local debug logging is on by default; remote sharing starts at account creation and can be turned off anytime.
          </p>
          <Link className="text-link tap" to="/settings/logs">
            Protocol & sync logs
          </Link>
          <label className="check">
            <input type="checkbox" checked={advanced} onChange={(e) => setAdvanced(e.target.checked)} />
            Show advanced tools
          </label>
          {advanced ? (
            <button type="button" className="ghost tap" onClick={() => setInspectorOpen(!inspectorOpen)}>
              {inspectorOpen ? 'Hide inspector' : 'Open inspector'}
            </button>
          ) : null}
        </SettingRow>
      </SettingGroup>
      </AdvancedSettings>
      {status ? <InlineConfirm message={status} /> : null}
      {pendingLeaveTo ? (
        <UnsavedChangesModal
          busy={saveBusy}
          onCancel={() => setPendingLeaveTo(null)}
          onStayAndSave={() => void stayAndSave()}
          onDiscardAndLeave={discardAndLeave}
        />
      ) : null}
    </section>
  )
}

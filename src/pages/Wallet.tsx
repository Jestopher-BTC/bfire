import { useState } from 'react'
import { Link } from 'react-router-dom'
import { useAppState } from '../state/AppState'
import { createBackupEvent, restoreBackupEvent } from '../nostr/backup'
import { openEphemeralArkWallet, probeOperator, type ArkWalletStatus } from '../ark/wallet'
import { createEphemeralSession, launchSignerApp } from '../nostr/auth'
import { isLightningAddress } from '../lib/lightning'
import { qrDataUrl } from '../lib/qr'
import { TimerAlertToggle } from '../components/TimerAlertToggle'

export function WalletPage() {
  const {
    theme,
    setTheme,
    session,
    lud16Draft,
    setLud16Draft,
    saveLightningAddress,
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
    setSession,
  } = useAppState()
  const [status, setStatus] = useState('')
  const [bunker, setBunker] = useState('')
  const [pairingUri, setPairingUri] = useState('')
  const [pairingQr, setPairingQr] = useState('')
  const [pairingBusy, setPairingBusy] = useState(false)
  const [relayText, setRelayText] = useState(customRelays.join('\n'))
  const [backup, setBackup] = useState('')
  const [restoreSecret, setRestoreSecret] = useState('')
  const [ark, setArk] = useState<ArkWalletStatus | null>(null)

  async function savePayout() {
    try {
      await saveLightningAddress(lud16Draft)
      setStatus('Saved. Refunds and payments will use this Lightning Address.')
    } catch (error) {
      setStatus(error instanceof Error ? error.message : 'Could not save that address.')
    }
  }

  async function run(label: string, fn: () => Promise<void>) {
    try {
      setStatus(`${label}…`)
      await fn()
      setStatus(`${label} complete.`)
    } catch (error) {
      setStatus(error instanceof Error ? error.message : 'Failed')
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
      setStatus('Signer app connected.')
    } catch (error) {
      setStatus(error instanceof Error ? error.message : 'Could not connect that signer app.')
    } finally {
      setPairingBusy(false)
    }
  }

  return (
    <section className="stack narrow">
      <p className="kicker">Payout</p>
      <h1>Your Lightning Address</h1>
      <p>This is where BFire sends your Bitcoin, like <strong>you@strike.me</strong>.</p>
      <label>
        Lightning Address
        <input
          value={lud16Draft}
          onChange={(e) => setLud16Draft(e.target.value)}
          placeholder="you@strike.me"
          autoCapitalize="none"
          autoCorrect="off"
        />
      </label>
      <p className="muted">
        Find yours in Strike, Primal, Wallet of Satoshi, Phoenix, Zeus, or another Lightning wallet. It looks like an
        email address.
      </p>
      <button type="button" className="primary tap" onClick={() => void savePayout()} disabled={!isLightningAddress(lud16Draft)}>
        Save Lightning Address
      </button>
      {session?.lud16 ? <p className="muted">Currently saving payouts to {session.lud16}.</p> : null}

      <article className="panel stack">
        <h2>Low-timer alerts</h2>
        <p>Get a warning on this phone when a deposit window or trade deadline is running low.</p>
        <TimerAlertToggle />
      </article>

      <article className="panel stack">
        <h2>Appearance</h2>
        <button type="button" className="ghost tap" onClick={() => setTheme(theme === 'dark' ? 'light' : 'dark')}>
          Switch to {theme === 'dark' ? 'light' : 'dark'} mode
        </button>
        <Link className="text-link tap" to="/about">
          How BFire works
        </Link>
      </article>

      <details className="panel advanced-box">
        <summary>Advanced / Developer</summary>
        <p className="muted">Most people can ignore this. Extra tools live here if you already know you need them.</p>
        <label className="check">
          <input type="checkbox" checked={advanced} onChange={(e) => setAdvanced(e.target.checked)} />
          Show advanced tools
        </label>

        {advanced ? (
          <div className="stack">
            <label className="check">
              <input type="checkbox" checked={!sandbox} onChange={(e) => setSandbox(!e.target.checked)} />
              Use live payments when a real counterparty is online
            </label>
            <p className="muted">Leave this off to keep practicing with pretend payments.</p>

            <h3>Signer app</h3>
            <p className="muted">Open Primal or Amber on this phone, or copy the pairing link to another device.</p>
            <button type="button" className="primary tap" onClick={() => void openSignerApp()} disabled={pairingBusy}>
              {pairingBusy ? 'Waiting for your signer app…' : 'Open Signer App (Primal / Amber)'}
            </button>
            {pairingUri ? (
              <div className="stack pairing-box">
                <p className="muted">If the app did not open, scan this code or copy the link from the other device.</p>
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
                <label>
                  Pairing link
                  <textarea readOnly rows={4} value={pairingUri} />
                </label>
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

            <h3>Custom Relays</h3>
            <label>
              One relay URL per line
              <textarea rows={4} value={relayText} onChange={(e) => setRelayText(e.target.value)} />
            </label>
            <button
              type="button"
              className="ghost tap"
              onClick={() => {
                setCustomRelays(relayText.split('\n'))
                setStatus('Custom relays saved.')
              }}
            >
              Save relays
            </button>

            <h3>Key Backup</h3>
            <button
              type="button"
              className="ghost tap"
              onClick={() =>
                void run('Backup', async () => {
                  if (!session) throw new Error('No local session yet.')
                  const event = createBackupEvent(session)
                  setBackup(JSON.stringify(event, null, 2))
                })
              }
            >
              Create backup
            </button>
            {backup ? (
              <label>
                Backup file
                <textarea readOnly rows={8} value={backup} />
              </label>
            ) : null}
            <label>
              Restore backup JSON
              <textarea rows={5} value={backup} onChange={(e) => setBackup(e.target.value)} />
            </label>
            <label>
              Secret hex for restore
              <input value={restoreSecret} onChange={(e) => setRestoreSecret(e.target.value)} />
            </label>
            <button
              type="button"
              className="ghost tap"
              onClick={() =>
                void run('Restore', async () => {
                  const event = JSON.parse(backup)
                  const plain = restoreBackupEvent(event, restoreSecret)
                  const next = await createEphemeralSession(plain.lud16)
                  setSession({
                    ...next,
                    secretHex: plain.nostrSecretHex ?? restoreSecret,
                    arkSecretHex: plain.arkSecretHex,
                    lud16: plain.lud16,
                  })
                })
              }
            >
              Restore backup
            </button>

            <h3>Protocol Inspector</h3>
            <button type="button" className="ghost tap" onClick={() => setInspectorOpen(!inspectorOpen)}>
              {inspectorOpen ? 'Hide inspector' : 'Open inspector'}
            </button>
            <button
              type="button"
              className="ghost tap"
              onClick={() =>
                void run('Wallet check', async () => {
                  if (!session) throw new Error('No local session yet.')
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
                {ark.connected ? 'Settlement network reachable.' : ark.error} {ark.address ? `Address ${ark.address}` : ''}
              </p>
            ) : null}
          </div>
        ) : null}
      </details>

      {status ? <p>{status}</p> : null}
    </section>
  )
}

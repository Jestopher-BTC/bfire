import { useEffect, useState } from 'react'
import { Link, useLocation } from 'react-router-dom'
import { useAppState } from '../state/AppState'
import { createBackupEvent, restoreBackupEvent } from '../nostr/backup'
import { openEphemeralArkWallet, probeOperator, type ArkWalletStatus } from '../ark/wallet'
import { createEphemeralSession, launchSignerApp } from '../nostr/auth'
import { qrDataUrl } from '../lib/qr'
import { modeCopy } from '../lib/modeCopy'
import {
  clearDiagnosticLog,
  exportDiagnosticLog,
  getDiagSettings,
  getDiagnosticLogCount,
  setDiagEnabled,
  setDiagRemoteEnabled,
  subscribeDiagLog,
} from '../lib/diagLog'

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
  const location = useLocation()
  const copy = modeCopy(sandbox)
  const [status, setStatus] = useState('')
  const [bunker, setBunker] = useState('')
  const [pairingUri, setPairingUri] = useState('')
  const [pairingQr, setPairingQr] = useState('')
  const [pairingBusy, setPairingBusy] = useState(false)
  const [relayText, setRelayText] = useState(customRelays.join('\n'))
  const [backup, setBackup] = useState('')
  const [restoreSecret, setRestoreSecret] = useState('')
  const [ark, setArk] = useState<ArkWalletStatus | null>(null)

  useEffect(() => {
    const id = location.hash.replace('#', '')
    if (!id) return
    document.getElementById(id)?.scrollIntoView({ block: 'start' })
  }, [location.hash])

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
    <section className="stack settings-page">
      <p className="kicker">Settings</p>
      <h1>Mode, signer, and relays</h1>
      <p>Switch practice or live mode, connect a signer, and edit relays without opening a hidden Advanced panel.</p>

      <nav className="settings-jump" aria-label="Settings sections">
        <a href="#mode">Mode</a>
        <a href="#signer">Signer</a>
        <a href="#relays">Relays</a>
        <a href="#backup">Backup</a>
      </nav>

      <article className="panel stack" id="mode">
        <h2>Mode</h2>
        <p>{copy.detail}</p>
        <div className="role-switch" role="group" aria-label="Payment mode">
          <button type="button" className={sandbox ? 'chip on tap' : 'chip tap'} onClick={() => setSandbox(true)}>
            Practice
          </button>
          <button type="button" className={!sandbox ? 'chip on tap' : 'chip tap'} onClick={() => setSandbox(false)}>
            Live
          </button>
        </div>
        <p className="muted">
          Practice is the default. Live mode opens a real Arkade wallet for receive, send, and MAD escrow funding.
          Lightning payments in this build are still simulated. Two-device escrow settlement is follow-up work.
        </p>
      </article>

      <article className="panel stack" id="signer">
        <h2>Signer</h2>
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
        {session ? (
          <p className="muted">
            Signed in with {session.method === 'nip46' ? 'a remote signer' : session.method === 'nip07' ? 'a browser extension' : 'this phone'}.
          </p>
        ) : null}
      </article>

      <article className="panel stack" id="relays">
        <h2>Relays</h2>
        <p className="muted">Leave this blank to use the default Damus, nos.lol, nostr.band, and Primal relays.</p>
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
      </article>

      <article className="panel stack" id="backup">
        <h2>Backup and restore</h2>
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
      </article>

      <details className="panel advanced-box" id="developer">
        <summary>Advanced</summary>
        <p className="muted">Protocol inspector, Arkade operator checks, and optional diagnostic logging. Everyday buying and selling does not need these.</p>
        <DiagnosticLoggingCard onStatus={setStatus} />
        <label className="check">
          <input type="checkbox" checked={advanced} onChange={(e) => setAdvanced(e.target.checked)} />
          Show advanced tools
        </label>
        {advanced ? (
          <div className="stack">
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
                {ark.connected ? `Operator reachable (${ark.network}).` : ark.error}{' '}
                {ark.address ? `Address ${ark.address}` : ''}
              </p>
            ) : null}
          </div>
        ) : null}
      </details>

      <p>
        <Link className="text-link tap" to="/payout">
          Lightning Address and payout
        </Link>
      </p>
      {status ? <p>{status}</p> : null}
    </section>
  )
}

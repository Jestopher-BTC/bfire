import { useEffect, useState } from 'react'
import { useAppState } from '../state/AppState'
import { createBackupEvent, restoreBackupEvent } from '../nostr/backup'
import { openEphemeralArkWallet, probeOperator, type ArkWalletStatus } from '../ark/wallet'
import { shortKey } from '../lib/format'
import { createEphemeralSession } from '../nostr/auth'

export function WalletPage() {
  const {
    session,
    lud16Draft,
    setLud16Draft,
    signInEphemeral,
    signInNip07,
    signInNip46,
    signOut,
    setSession,
  } = useAppState()
  const [bunker, setBunker] = useState('')
  const [status, setStatus] = useState('')
  const [ark, setArk] = useState<ArkWalletStatus | null>(null)
  const [backup, setBackup] = useState('')
  const [restoreSecret, setRestoreSecret] = useState('')

  useEffect(() => {
    void probeOperator().then(setArk)
  }, [])

  async function run(label: string, fn: () => Promise<void>) {
    try {
      setStatus(`${label}…`)
      await fn()
      setStatus(`${label} complete.`)
    } catch (error) {
      setStatus(error instanceof Error ? error.message : 'Failed')
    }
  }

  return (
    <section className="stack narrow">
      <p className="eyebrow">Nostr + invisible Ark wallet</p>
      <h1>Identity and Lightning Address</h1>
      <label>
        lud16 Lightning Address
        <input value={lud16Draft} onChange={(e) => setLud16Draft(e.target.value)} placeholder="you@wallet.example" />
      </label>

      <div className="hero-actions">
        <button type="button" className="primary" onClick={() => void run('Ephemeral sign-in', async () => { await signInEphemeral() })}>
          One-tap ephemeral key
        </button>
        <button type="button" className="ghost" onClick={() => void run('NIP-07', signInNip07)}>
          NIP-07 extension
        </button>
      </div>

      <label>
        NIP-46 bunker URI
        <input value={bunker} onChange={(e) => setBunker(e.target.value)} placeholder="bunker://…" />
      </label>
      <button type="button" className="ghost" onClick={() => void run('NIP-46', () => signInNip46(bunker))}>
        Connect bunker
      </button>

      {session ? (
        <article className="panel">
          <p>
            Signed in with {session.method} as {shortKey(session.npub, 12)}
          </p>
          <p>lud16 {session.lud16}</p>
          <p>Ark pubkey {shortKey(session.arkPubkey, 12)}</p>
          <div className="hero-actions">
            <button
              type="button"
              className="ghost"
              onClick={() =>
                void run('Ark wallet', async () => {
                  setArk(await openEphemeralArkWallet(session.arkSecretHex))
                })
              }
            >
              Open Mutinynet Ark wallet
            </button>
            <button
              type="button"
              className="ghost"
              onClick={() =>
                void run('Backup', async () => {
                  const event = createBackupEvent(session)
                  setBackup(JSON.stringify(event, null, 2))
                })
              }
            >
              Create NIP-44 backup
            </button>
            <button type="button" className="ghost" onClick={signOut}>
              Sign out
            </button>
          </div>
        </article>
      ) : (
        <p className="muted">No seed phrase is shown. The Ark key stays in this browser and can be backed up as a NIP-44 self-encrypted event.</p>
      )}

      {ark ? (
        <article className="panel">
          <h2>Arkade operator</h2>
          <p>
            {ark.network} · {ark.operator}
          </p>
          <p>{ark.connected ? 'Reachable' : ark.error}</p>
          {ark.address ? <p className="break">Address {ark.address}</p> : null}
          {typeof ark.balanceSats === 'number' ? <p>Available {ark.balanceSats} sats</p> : null}
        </article>
      ) : null}

      {backup ? (
        <label>
          Backup event
          <textarea readOnly rows={10} value={backup} />
        </label>
      ) : null}

      <label>
        Restore backup JSON
        <textarea rows={6} value={backup && !restoreSecret ? backup : undefined} onChange={(e) => setBackup(e.target.value)} />
      </label>
      <label>
        Nostr secret hex for restore
        <input value={restoreSecret} onChange={(e) => setRestoreSecret(e.target.value)} />
      </label>
      <button
        type="button"
        className="ghost"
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
        Restore wallet backup
      </button>
      {status ? <p>{status}</p> : null}
    </section>
  )
}

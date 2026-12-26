import { useState } from 'react'
import { Link } from 'react-router-dom'
import { useAppState } from '../state/AppState'
import { isLightningAddress } from '../lib/lightning'
import { TimerAlertToggle } from '../components/TimerAlertToggle'
import { ArkadeWalletPanel } from '../components/ArkadeWalletPanel'
import { modeCopy } from '../lib/modeCopy'

export function WalletPage() {
  const { theme, setTheme, session, lud16Draft, setLud16Draft, saveLightningAddress, sandbox } = useAppState()
  const [status, setStatus] = useState('')
  const copy = modeCopy(sandbox)

  async function savePayout() {
    try {
      await saveLightningAddress(lud16Draft)
      setStatus('Saved. Withdrawals from your embedded BFire wallet will use this Lightning Address.')
    } catch (error) {
      setStatus(error instanceof Error ? error.message : 'Could not save that address.')
    }
  }

  return (
    <section className="stack narrow">
      <p className="kicker">Payout</p>
      <h1>Your Lightning Address</h1>
      <p>This is where you withdraw Bitcoin from your embedded BFire wallet, like <strong>you@strike.me</strong>.</p>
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

      <ArkadeWalletPanel />

      <article className="panel stack">
        <h2>Low-timer alerts</h2>
        <p>Get a warning on this phone when a deposit window or trade deadline is running low.</p>
        <TimerAlertToggle />
      </article>

      <article className="panel stack">
        <h2>Appearance</h2>
        <p className="muted">
          {theme === 'dark' ? 'Night Watch is on.' : 'Daylight Post is on.'} Appearance also lives in Settings.
        </p>
        <button type="button" className="ghost tap" onClick={() => setTheme(theme === 'dark' ? 'light' : 'dark')}>
          Switch to {theme === 'dark' ? 'Daylight Post' : 'Night Watch'}
        </button>
        <Link className="text-link tap" to="/about">
          How BFire works
        </Link>
      </article>

      <article className="panel stack">
        <h2>Settings</h2>
        <p>
          {copy.label}: {copy.detail}
        </p>
        <Link className="primary tap" to="/settings">
          Open Settings
        </Link>
        <p className="muted">Mode, signer app, relays, and backup live on the Settings page.</p>
      </article>

      {status ? <p>{status}</p> : null}
    </section>
  )
}

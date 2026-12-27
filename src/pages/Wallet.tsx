import { useState } from 'react'
import { Link } from 'react-router-dom'
import { useAppState } from '../state/AppState'
import { isLightningAddress } from '../lib/lightning'
import { TimerAlertToggle } from '../components/TimerAlertToggle'
import { ArkadeWalletPanel } from '../components/ArkadeWalletPanel'
import { InlineConfirm } from '../components/InlineConfirm'
import { modeCopy } from '../lib/modeCopy'
import { WithdrawNowPrompt } from '../components/WithdrawNowPrompt'
import { useActionFeedback } from '../state/ActionFeedback'

export function WalletPage() {
  const { theme, setTheme, session, lud16Draft, setLud16Draft, saveLightningAddress, sandbox } = useAppState()
  const { notify } = useActionFeedback()
  const [status, setStatus] = useState('')
  const [phase, setPhase] = useState<'idle' | 'working' | 'saved' | 'error'>('idle')
  const copy = modeCopy(sandbox)

  async function savePayout() {
    setPhase('working')
    setStatus('')
    notify('Saving Lightning Address…', 'working')
    try {
      await saveLightningAddress(lud16Draft)
      setPhase('saved')
      setStatus('Saved ✓ Withdrawals from your embedded BFire wallet will use this Lightning Address.')
      notify('Lightning Address saved ✓')
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Could not save that address.'
      setPhase('error')
      setStatus(message)
      notify(message, 'error')
    }
  }

  return (
    <section className="stack narrow">
      <p className="kicker">Payout</p>
      <h1>Your Lightning Address</h1>
      <WithdrawNowPrompt
        onAction={() =>
          document.querySelector('[data-lightning-payout="true"]')?.scrollIntoView({ behavior: 'smooth', block: 'start' })
        }
      />
      <p>
        Withdraw settled Bitcoin to your Lightning Address now, like <strong>you@strike.me</strong>.
      </p>
      <label>
        Lightning Address
        <input
          value={lud16Draft}
          onChange={(e) => {
            setLud16Draft(e.target.value)
            if (phase !== 'idle') {
              setPhase('idle')
              setStatus('')
            }
          }}
          placeholder="you@strike.me"
          autoCapitalize="none"
          autoCorrect="off"
        />
      </label>
      <p className="muted">
        Find yours in Strike, Primal, Wallet of Satoshi, Phoenix, Zeus, or another Lightning wallet. It looks like an
        email address.
      </p>
      <div className="save-row">
        <button
          type="button"
          className="primary tap"
          onClick={() => void savePayout()}
          disabled={!isLightningAddress(lud16Draft) || phase === 'working'}
        >
          {phase === 'working' ? 'Saving…' : phase === 'saved' ? 'Saved ✓' : 'Save Lightning Address'}
        </button>
        <InlineConfirm
          message={status}
          tone={phase === 'error' ? 'error' : phase === 'working' ? 'working' : 'ok'}
        />
      </div>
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
    </section>
  )
}

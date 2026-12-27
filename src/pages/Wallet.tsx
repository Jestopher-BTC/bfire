import { useState } from 'react'
import { Link } from 'react-router-dom'
import { useAppState } from '../state/AppState'
import { isLightningAddress } from '../lib/lightning'
import { formatSats } from '../lib/format'
import { TimerAlertToggle } from '../components/TimerAlertToggle'
import { ArkadeWalletPanel } from '../components/ArkadeWalletPanel'
import { InlineConfirm } from '../components/InlineConfirm'
import { modeCopy } from '../lib/modeCopy'
import { WithdrawNowPrompt } from '../components/WithdrawNowPrompt'
import { useActionFeedback } from '../state/ActionFeedback'
import { hasWithdrawableWalletBalance } from '../lib/withdrawNow'

export function WalletPage() {
  const {
    theme,
    setTheme,
    session,
    lud16Draft,
    setLud16Draft,
    saveLightningAddress,
    sandbox,
    arkStatus,
    arkOpening,
  } = useAppState()
  const { notify } = useActionFeedback()
  const [status, setStatus] = useState('')
  const [phase, setPhase] = useState<'idle' | 'working' | 'saved' | 'error'>('idle')
  const copy = modeCopy(sandbox)
  const walletSyncing = Boolean(!sandbox && (arkOpening || arkStatus?.balanceSats == null))
  const balanceSats = arkStatus?.balanceSats
  const emptyBalance = !sandbox && balanceSats === 0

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
      <p className="kicker">Wallet</p>
      <h1>Your BFire wallet</h1>
      {sandbox ? (
        <p>Practice mode keeps wallet payments simulated. Switch to Live mode to see a real Arkade balance.</p>
      ) : (
        <article className="panel stack" data-wallet-balance="true">
          <p className="kicker">Live balance</p>
          <h2>
            {walletSyncing ? 'Syncing wallet balance…' : formatSats(balanceSats ?? 0)}
          </h2>
          {emptyBalance ? (
            <p className="muted">0 sats. Nothing settled is waiting in this wallet.</p>
          ) : hasWithdrawableWalletBalance(balanceSats) ? (
            <p className="muted">Settled sats are ready to withdraw to your Lightning Address or a BOLT11 invoice.</p>
          ) : (
            <p className="muted">The live Arkade balance appears here once the wallet finishes opening.</p>
          )}
        </article>
      )}
      <WithdrawNowPrompt
        onAction={() =>
          document.querySelector('[data-lightning-payout="true"]')?.scrollIntoView({ behavior: 'smooth', block: 'start' })
        }
      />

      <article className="panel stack">
        <h2>Lightning Address</h2>
        <p>
          Withdraw settled Bitcoin to your Lightning Address, like <strong>you@strike.me</strong>.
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
      </article>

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

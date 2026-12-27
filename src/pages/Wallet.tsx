import { useState } from 'react'
import { Link } from 'react-router-dom'
import { useAppState } from '../state/AppState'
import { isLightningAddress } from '../lib/lightning'
import { TimerAlertToggle } from '../components/TimerAlertToggle'
import { ArkadeWalletPanel } from '../components/ArkadeWalletPanel'
import { InlineConfirm } from '../components/InlineConfirm'
import { PriceAmount } from '../components/PriceAmount'
import { SettingGroup, SettingRow } from '../components/SettingRow'
import { isTradeFinished, tradeHasLockedSats } from '../lib/tradeGuide'
import { myLockAmount } from '../lib/tradeLedger'
import { roleForStoredTrade } from '../protocol/tradeSync'
import { useActionFeedback } from '../state/ActionFeedback'
import { hasWithdrawableWalletBalance, WITHDRAW_NOW_BODY } from '../lib/withdrawNow'

export function WalletPage() {
  const {
    session,
    lud16Draft,
    setLud16Draft,
    saveLightningAddress,
    sandbox,
    arkStatus,
    arkOpening,
    trades,
  } = useAppState()
  const { notify } = useActionFeedback()
  const [status, setStatus] = useState('')
  const [phase, setPhase] = useState<'idle' | 'working' | 'saved' | 'error'>('idle')
  const locked = trades
    .filter((item) => tradeHasLockedSats(item.trade) && !isTradeFinished(item.trade))
    .map((item) => ({ item, role: roleForStoredTrade(item, session) }))
  const walletSyncing = Boolean(!sandbox && (arkOpening || arkStatus?.balanceSats == null))
  const balanceSats = arkStatus?.balanceSats
  const emptyBalance = !sandbox && balanceSats === 0

  function openWithdraw() {
    const row = document.getElementById('withdraw')
    if (row instanceof HTMLDetailsElement) row.open = true
    row?.scrollIntoView({ behavior: 'smooth', block: 'start' })
  }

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
    <section className="stack wallet-page">
      <h1>Wallet</h1>
      {sandbox ? (
        <article className="balance-card">
          <p>Practice</p>
          <strong>No real sats here</strong>
          <p>Practice mode keeps wallet payments simulated. Switch to Live mode to see a real Arkade balance.</p>
          <Link className="glow-button" to="/settings#mode">
            Change mode
          </Link>
        </article>
      ) : (
        <article className="balance-card" data-wallet-balance="true">
          <p>{hasWithdrawableWalletBalance(balanceSats) ? 'Ready to withdraw' : 'Balance'}</p>
          <strong>{walletSyncing ? 'Syncing wallet balance…' : <PriceAmount sats={balanceSats ?? 0} both />}</strong>
          {emptyBalance ? (
            <p>0 sats. Nothing settled is waiting in this wallet.</p>
          ) : hasWithdrawableWalletBalance(balanceSats) ? (
            <>
              <button type="button" className="glow-button" onClick={openWithdraw}>
                Withdraw now
              </button>
              <p>{WITHDRAW_NOW_BODY}</p>
            </>
          ) : (
            <p>The live Arkade balance appears here once the wallet finishes opening.</p>
          )}
        </article>
      )}

      {locked.length ? (
        <SettingGroup title="Locked in trades">
          {locked.map(({ item, role }) => (
            <Link key={item.id} className="setting-link" to={`/trades/${item.id}`}>
              <span>
                {item.trade.listing.title}
                <small>
                  <PriceAmount sats={role === 'buyer' ? item.trade.payoff.happy.buyer : item.trade.payoff.happy.seller} /> comes
                  to you when it finishes
                </small>
              </span>
              <span className="setting-value">
                <PriceAmount sats={myLockAmount(item.trade, role)} />
              </span>
            </Link>
          ))}
        </SettingGroup>
      ) : null}

      <ArkadeWalletPanel />

      <SettingGroup title="Your details">
        <SettingRow id="payout" title="Payout address" value={session?.lud16 || 'Not set'} warn={!session?.lud16}>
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
        </SettingRow>
        <SettingRow title="Deadline alerts">
          <TimerAlertToggle />
        </SettingRow>
      </SettingGroup>
    </section>
  )
}

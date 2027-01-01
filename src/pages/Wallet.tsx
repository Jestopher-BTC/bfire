import { useState } from 'react'
import { Link } from 'react-router-dom'
import { useAppState } from '../state/AppState'
import { isLightningAddress } from '../lib/lightning'
import { NotifySwitch } from '../components/NotifySwitch'
import { ArkadeWalletPanel } from '../components/ArkadeWalletPanel'
import { InlineConfirm } from '../components/InlineConfirm'
import { PriceAmount } from '../components/PriceAmount'
import { SaveAccountCard } from '../components/SaveAccountCard'
import { SettingGroup, SettingRow } from '../components/SettingRow'
import { useActionFeedback } from '../state/ActionFeedback'
import { hasWithdrawableWalletBalance, WITHDRAW_NOW_BODY } from '../lib/withdrawNow'
import { reservedForTradesNote, summarizeWalletBalances } from '../lib/walletBalance'
import { WalletBalanceSkeleton } from '../components/ListingSkeletons'
import { WalletHistory } from '../components/WalletHistory'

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
  const walletSyncing = Boolean(!sandbox && (arkOpening || arkStatus?.balanceSats == null))
  const balanceSats = arkStatus?.balanceSats
  const summary = summarizeWalletBalances(balanceSats, trades, session)
  const readySats = summary.readyToWithdrawSats
  const reservedSats = summary.reservedSats
  const canWithdraw = !walletSyncing && hasWithdrawableWalletBalance(readySats)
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
      <SaveAccountCard />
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
          <p>{canWithdraw ? 'Ready to withdraw' : 'Balance'}</p>
          <strong>
            {walletSyncing ? (
              <WalletBalanceSkeleton />
            ) : (
              <PriceAmount sats={reservedSats > 0 ? readySats : (balanceSats ?? 0)} both />
            )}
          </strong>
          {!walletSyncing && reservedSats > 0 ? (
            <p data-wallet-reserved-note="true">{reservedForTradesNote(reservedSats, summary.reservedTrades.length)}</p>
          ) : null}
          {emptyBalance ? (
            <p>0 sats. Nothing settled is waiting in this wallet.</p>
          ) : canWithdraw ? (
            <>
              <button type="button" className="glow-button" onClick={openWithdraw}>
                Withdraw now
              </button>
              <p>{WITHDRAW_NOW_BODY}</p>
            </>
          ) : (
            <p>
              {reservedSats > 0 && !walletSyncing
                ? 'Nothing is free to withdraw until the escrow locks or the trade ends.'
                : 'The live Arkade balance appears here once the wallet finishes opening.'}
            </p>
          )}
        </article>
      )}

      {summary.reservedTrades.length ? (
        <SettingGroup title="Reserved for trades">
          {summary.reservedTrades.map(({ item, role, sats }) => (
            <Link key={item.id} className="setting-link" to={`/trades/${item.id}`}>
              <span>
                {item.trade.listing.title}
                <small>Waiting to lock — still in your wallet until the escrow locks</small>
              </span>
              <span className="setting-value">
                <PriceAmount sats={sats} />
                <small>{role === 'buyer' ? 'Your deposit' : 'Your bond'}</small>
              </span>
            </Link>
          ))}
        </SettingGroup>
      ) : null}

      {summary.lockedTrades.length ? (
        <SettingGroup title="Locked in trades">
          {summary.lockedTrades.map(({ item, role, sats }) => (
            <Link key={item.id} className="setting-link" to={`/trades/${item.id}`}>
              <span>
                {item.trade.listing.title}
                <small>
                  <PriceAmount sats={role === 'buyer' ? item.trade.payoff.happy.buyer : item.trade.payoff.happy.seller} /> comes
                  to you when it finishes
                </small>
              </span>
              <span className="setting-value">
                <PriceAmount sats={sats} />
              </span>
            </Link>
          ))}
        </SettingGroup>
      ) : null}

      <WalletHistory />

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
        <SettingRow title="Notifications">
          <NotifySwitch />
        </SettingRow>
      </SettingGroup>
    </section>
  )
}

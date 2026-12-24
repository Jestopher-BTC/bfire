import { useEffect, useMemo, useState } from 'react'
import { useSearchParams } from 'react-router-dom'
import { useAppState } from '../state/AppState'
import {
  advanceClock,
  closeTrade,
  createActors,
  createTrade,
  flakeSweep,
  fulfill,
  fundInit,
  partialRefund,
  payBoard,
  proposeTrade,
  rollover,
  startBoarding,
  timeoutForfeit,
  type SandboxActors,
} from '../sandbox/engine'
import { formatSats } from '../lib/format'
import type { Role, TradeState } from '../types'

export function SandboxPage() {
  const { listings, trade, setTrade, session } = useAppState()
  const [params] = useSearchParams()
  const [actors, setActors] = useState<SandboxActors | null>(null)
  const [role, setRole] = useState<Role>('buyer')
  const [error, setError] = useState('')
  const listing = useMemo(() => {
    const naddr = params.get('listing')
    return listings.find((item) => item.naddr === naddr) ?? listings[0]
  }, [listings, params])

  useEffect(() => {
    if (!listing) return
    if (trade && trade.listing.id === listing.id) return
    const nextActors = createActors(listing)
    setActors(nextActors)
    setTrade(
      createTrade(
        listing,
        nextActors,
        session?.lud16 ?? 'buyer@bfire.local',
        'seller@bfire.local',
      ),
    )
  }, [listing, session?.lud16, setTrade, trade])

  async function run(fn: (state: TradeState, actors: SandboxActors) => Promise<TradeState> | TradeState) {
    if (!trade || !actors) return
    try {
      setError('')
      setTrade(await fn(trade, actors))
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Step failed')
    }
  }

  if (!listing || !trade) return <p>Loading sandbox…</p>

  const flakeLeft = trade.flakeDeadline ? Math.max(0, trade.flakeDeadline - trade.clock) : 0
  const timeoutLeft = trade.timeoutAt ? trade.timeoutAt - trade.clock : null

  return (
    <section className="stack">
      <div className="hero-panel compact">
        <p className="eyebrow">Interactive sandbox · both roles</p>
        <h1>{listing.title}</h1>
        <p>
          Stage <strong>{trade.stage}</strong>. Play buyer and seller in one browser. No testnet sats required.
        </p>
      </div>

      <div className="role-switch">
        <button type="button" className={role === 'buyer' ? 'chip on' : 'chip'} onClick={() => setRole('buyer')}>
          Buyer view
        </button>
        <button type="button" className={role === 'seller' ? 'chip on' : 'chip'} onClick={() => setRole('seller')}>
          Seller view
        </button>
      </div>

      <div className="sandbox-grid">
        <article className="panel">
          <h2>{role === 'buyer' ? 'Buyer' : 'Seller'}</h2>
          <p className="muted">
            {role === 'buyer' ? trade.buyerLud16 : trade.sellerLud16} · locks{' '}
            {formatSats(role === 'buyer' ? trade.payoff.buyerLock : trade.payoff.sellerBond)}
          </p>
          <ol className="steps">
            <li className={trade.stage !== 'idle' ? 'done' : ''}>Issue Lightning boarding invoices</li>
            <li className={trade.buyerBoarded && trade.sellerBoarded ? 'done' : ''}>Pay BOLT11 and wait out flakes</li>
            <li className={['proposed', 'fund_init', 'locked', 'handoff', 'closed', 'partial', 'rolled', 'forfeit'].includes(trade.stage) ? 'done' : ''}>
              Propose, then atomic 3P lock
            </li>
            <li className={['handoff', 'closed', 'partial', 'rolled', 'forfeit'].includes(trade.stage) ? 'done' : ''}>NIP-17 handoff</li>
            <li className={['closed', 'partial', 'rolled', 'forfeit'].includes(trade.stage) ? 'done' : ''}>Close, partial, rollover, or forfeit</li>
          </ol>

          <div className="action-col">
            {trade.stage === 'idle' ? (
              <button type="button" className="primary" onClick={() => void run((s) => startBoarding(s))}>
                Create BOLT11 boarding invoices
              </button>
            ) : null}

            {trade.stage === 'boarding' || trade.stage === 'boarded' ? (
              <>
                {role === 'buyer' && !trade.buyerBoarded ? (
                  <button type="button" className="primary" onClick={() => void run((s) => payBoard(s, 'buyer'))}>
                    Pay buyer invoice {trade.invoices.buyer}
                  </button>
                ) : null}
                {role === 'seller' && !trade.sellerBoarded ? (
                  <button type="button" className="primary" onClick={() => void run((s) => payBoard(s, 'seller'))}>
                    Pay seller invoice {trade.invoices.seller}
                  </button>
                ) : null}
                <p className="muted">Flake window {flakeLeft}s. If the other side never funds, boarded sats sweep back to lud16.</p>
                <button type="button" className="ghost" onClick={() => void run((s) => advanceClock(s, 600))}>
                  Advance clock 10 minutes
                </button>
                {trade.flakeDeadline && trade.clock >= trade.flakeDeadline && !(trade.buyerBoarded && trade.sellerBoarded) ? (
                  <button type="button" className="ghost" onClick={() => void run((s) => flakeSweep(s))}>
                    Run flake auto-sweep
                  </button>
                ) : null}
              </>
            ) : null}

            {trade.stage === 'boarded' && role === 'buyer' ? (
              <button type="button" className="primary" onClick={() => void run((s, a) => proposeTrade(s, a))}>
                Send trade.propose
              </button>
            ) : null}

            {trade.stage === 'proposed' && role === 'seller' ? (
              <button type="button" className="primary" onClick={() => void run((s, a) => fundInit(s, a))}>
                Lock 3P MadEscrowVtxo
              </button>
            ) : null}

            {trade.stage === 'locked' && role === 'seller' ? (
              <button
                type="button"
                className="primary"
                onClick={() => void run((s, a) => fulfill(s, a, 'meetup', trade.handoffDetails))}
              >
                Send handoff details
              </button>
            ) : null}

            {trade.stage === 'handoff' || trade.stage === 'rolled' ? (
              <>
                {role === 'buyer' ? (
                  <button type="button" className="primary" onClick={() => void run((s, a) => closeTrade(s, a))}>
                    Confirm receipt and close
                  </button>
                ) : null}
                <label>
                  Partial refund Δ sats
                  <input
                    type="number"
                    value={trade.partialDelta}
                    onChange={(e) => setTrade({ ...trade, partialDelta: Number(e.target.value) })}
                  />
                </label>
                <button type="button" className="ghost" onClick={() => void run((s, a) => partialRefund(s, a, trade.partialDelta))}>
                  Co-sign partial refund
                </button>
                <button type="button" className="ghost" onClick={() => void run((s, a) => rollover(s, a))}>
                  Rollover timeout to T'
                </button>
                <button type="button" className="ghost" onClick={() => void run((s) => advanceClock(s, listing.timeoutSec + 1))}>
                  Advance clock past T
                </button>
                {timeoutLeft !== null && timeoutLeft <= 0 ? (
                  <button type="button" className="ghost" onClick={() => void run((s) => timeoutForfeit(s))}>
                    Forfeit 3P to {listing.forfeit}
                  </button>
                ) : null}
              </>
            ) : null}
          </div>
          {error ? <p className="error">{error}</p> : null}
        </article>

        <article className="panel">
          <h2>Payoff math</h2>
          <dl className="spec-grid">
            <div>
              <dt>Price P</dt>
              <dd>{formatSats(trade.payoff.priceSats)}</dd>
            </div>
            <div>
              <dt>Total lock 3P</dt>
              <dd>{formatSats(trade.payoff.totalLocked)}</dd>
            </div>
            <div>
              <dt>Happy seller</dt>
              <dd>{formatSats(trade.payoff.happy.seller)}</dd>
            </div>
            <div>
              <dt>Happy buyer</dt>
              <dd>{formatSats(trade.payoff.happy.buyer)}</dd>
            </div>
          </dl>
          {trade.escrow ? <p className="mono break">{trade.escrow.address}</p> : <p className="muted">Escrow address appears after lock.</p>}
          <h3>Ledger</h3>
          <ul className="log">
            {trade.log.map((line) => (
              <li key={line}>{line}</li>
            ))}
          </ul>
          {trade.payouts.donation ? <p>Donation payout → {trade.payouts.donation}</p> : null}
          {trade.payouts.buyer ? <p>Buyer sweep → {trade.payouts.buyer}</p> : null}
          {trade.payouts.seller ? <p>Seller sweep → {trade.payouts.seller}</p> : null}
        </article>
      </div>
    </section>
  )
}

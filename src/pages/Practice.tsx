import { useState } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import { GavinSpeech } from '../components/GavinCoach'
import { TutorialAddFunds, TutorialRelayConfirm } from '../components/TutorialV03Scenes'
import { gavinListing } from '../sandbox/samples'
import { useAppState } from '../state/AppState'
import { useV03Trades } from '../lib/v03Trades'
import type { Role } from '../types'

/** Gavin introduces himself here. The practice itself runs on the real trade page. */
export function PracticePage() {
  const { startTrade } = useAppState()
  const navigate = useNavigate()
  const v03 = useV03Trades()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [fundsAdded, setFundsAdded] = useState(false)

  async function begin(userRole: Role) {
    setBusy(true)
    setError('')
    try {
      const stored = await startTrade(gavinListing(), { demo: true, userRole })
      navigate(`/trades/${stored.id}`)
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'Could not start. Try again.')
      setBusy(false)
    }
  }

  return (
    <section className="stack narrow">
      <h1>Practice with Gavin</h1>
      <GavinSpeech
        face={2}
        line={
          v03
            ? 'Welcome back to the fire. With v0.3 trades on, the woodcut tutorial shows Review my offer, the connection light, Save a copy, and the buyer adding money. This practice trade still uses the practice lockbox, so no real sats move.'
            : 'Welcome back to the fire. I will walk you through one trade, on the same screens you use for a real one.'
        }
        note="No account, and no real money. It takes about a minute."
      />
      {v03 ? (
        <div className="stack" data-practice-v03="true">
          <p>
            Walk the v0.3 screens in the <Link to="/tutorial">woodcut tutorial</Link>: Review my offer, Accept the offer,
            lock together, Save a copy, I need something changed, The buyer adds money, then It is good, pay the seller.
          </p>
          <TutorialRelayConfirm onDone={() => undefined} />
          <TutorialAddFunds added={fundsAdded} onAdd={() => setFundsAdded(true)} />
        </div>
      ) : null}
      <button type="button" className="primary tap" disabled={busy} onClick={() => void begin('seller')}>
        I want to sell
      </button>
      <button type="button" className="ghost tap" disabled={busy} onClick={() => void begin('buyer')}>
        I want to buy
      </button>
      {error ? <p className="error">{error}</p> : null}
    </section>
  )
}

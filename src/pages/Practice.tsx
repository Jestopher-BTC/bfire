import { useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { GavinSpeech } from '../components/GavinCoach'
import { gavinListing } from '../sandbox/samples'
import { useAppState } from '../state/AppState'
import type { Role } from '../types'

/** Gavin introduces himself here. The practice itself runs on the real trade page. */
export function PracticePage() {
  const { startTrade } = useAppState()
  const navigate = useNavigate()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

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
        line="Welcome back to the fire. I will walk you through one trade, on the same screens you use for a real one."
        note="No account, and no real money. It takes about a minute."
      />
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

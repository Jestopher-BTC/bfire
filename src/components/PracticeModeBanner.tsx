import { useLocation, useNavigate } from 'react-router-dom'
import { liveOfferAccountReady, rememberOnboardingReturn } from '../lib/liveOfferGate'
import { useAppState } from '../state/AppState'

export function PracticeModeBanner() {
  const { sandbox, session, setSandbox } = useAppState()
  const navigate = useNavigate()
  const location = useLocation()

  if (!sandbox) return null

  function switchToLive() {
    const returnTo = `${location.pathname}${location.search}`
    // Browsing needs no account, so a visitor goes straight back to the real market.
    if (session && !liveOfferAccountReady(session)) {
      rememberOnboardingReturn(returnTo)
      setSandbox(false)
      navigate('/welcome')
      return
    }
    setSandbox(false)
  }

  return (
    <div className="practice-mode-banner" role="status" aria-label="Practice mode">
      <p>
        <strong>Practice</strong>
        <span>Nothing here is real.</span>
      </p>
      <button type="button" className="ghost tap" onClick={switchToLive}>
        Leave practice
      </button>
    </div>
  )
}

import { useLocation, useNavigate } from 'react-router-dom'
import { liveOfferAccountReady, rememberOnboardingReturn } from '../lib/liveOfferGate'
import { modeCopy } from '../lib/modeCopy'
import { useAppState } from '../state/AppState'

export function PracticeModeBanner() {
  const { sandbox, session, setSandbox } = useAppState()
  const navigate = useNavigate()
  const location = useLocation()
  const copy = modeCopy(true)

  if (!sandbox) return null

  function switchToLive() {
    const returnTo = `${location.pathname}${location.search}`
    if (!liveOfferAccountReady(session)) {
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
        <strong>Practice mode</strong>
        <span>Simulated sats · not real Bitcoin</span>
      </p>
      <button type="button" className="primary tap" onClick={switchToLive}>
        {copy.switchLabel}
      </button>
    </div>
  )
}

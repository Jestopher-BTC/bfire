import { useNavigate } from 'react-router-dom'
import { useAppState } from '../state/AppState'

/** The one way into Practice for someone with no account. */
export function PracticeButton() {
  const { setSandbox } = useAppState()
  const navigate = useNavigate()
  return (
    <button
      type="button"
      className="ghost tap"
      onClick={() => {
        setSandbox(true)
        navigate('/listings')
      }}
    >
      Try a practice trade
    </button>
  )
}

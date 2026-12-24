import { Link } from 'react-router-dom'
import { modeCopy } from '../lib/modeCopy'
import { networkLabelFor } from '../protocol/constants'
import { useAppState } from '../state/AppState'

export function ModeBanner() {
  const { sandbox, setSandbox } = useAppState()
  const copy = modeCopy(sandbox)

  return (
    <div className={`mode-banner ${copy.kind}`} role="status" aria-live="polite">
      <p className="mode-banner-copy" title={copy.detail}>
        <strong>{copy.label}</strong>
        <span className="mode-banner-detail mode-banner-detail-full">
          {copy.kind === 'practice'
            ? 'simulated payments · no real sats'
            : `${networkLabelFor()} Arkade · Lightning still simulated`}
        </span>
        <span className="mode-banner-detail mode-banner-detail-short">
          {copy.kind === 'practice' ? 'no real sats' : networkLabelFor()}
        </span>
      </p>
      <div className="mode-banner-actions">
        <button
          type="button"
          className="mode-banner-switch"
          onClick={() => setSandbox(!sandbox)}
          aria-label={copy.switchLabel}
        >
          Switch
        </button>
        <Link className="mode-banner-settings" to="/settings">
          Settings
        </Link>
      </div>
    </div>
  )
}

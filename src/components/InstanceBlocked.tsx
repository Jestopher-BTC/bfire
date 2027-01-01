import { BrandMark } from './BrandMark'
import { Wordmark } from './Wordmark'

export function InstanceBlocked({
  onUseHere,
  busy = false,
}: {
  onUseHere: () => void
  busy?: boolean
}) {
  return (
    <main className="instance-blocked" data-instance-blocked="true">
      <div className="instance-blocked-card panel stack">
        <div className="brand-link">
          <BrandMark />
          <Wordmark />
        </div>
        <h1>BFire is open in another window</h1>
        <p>
          This browser already has BFire running in another tab or in the installed app. Only one
          window runs the wallet, trades, and log upload, so two copies cannot catch up at once.
        </p>
        <p className="muted">Close the other window, or use BFire here instead.</p>
        <button type="button" className="primary tap" onClick={onUseHere} disabled={busy}>
          {busy ? 'Switching…' : 'Use here instead'}
        </button>
      </div>
    </main>
  )
}

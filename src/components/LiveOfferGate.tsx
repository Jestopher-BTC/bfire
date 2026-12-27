import { liveOfferCtaLabel } from '../lib/liveOfferGate'
import type { Session } from '../types'

export function LiveOfferGate({
  sandbox,
  session,
  accountReady,
  busy,
  onSwitchToLive,
  onFinishAccount,
}: {
  sandbox: boolean
  session: Session | null
  accountReady: boolean
  busy: boolean
  onSwitchToLive: () => void
  onFinishAccount: () => void
}) {
  const needsAccountSetup = !sandbox && !accountReady
  const cta = needsAccountSetup
    ? session?.pubkey
      ? 'Finish live account setup'
      : 'Create live account & make offer'
    : liveOfferCtaLabel({ sandbox, session, accountReady })

  return (
    <section className="panel live-offer-gate" data-live-offer-gate="true">
      <p className="kicker">Real live listing</p>
      <h2>This offer has to go out in Live mode</h2>
      {sandbox ? (
        <p>
          This is a real live listing, and you are currently in Practice mode
          {session?.pubkey ? '' : ' without a live account'}. A practice offer stays on this device, so the seller
          would never receive it.
        </p>
      ) : (
        <p>
          This is a real live listing. Create or unlock a live BFire account before you send an offer the seller can
          receive.
        </p>
      )}
      <div className="hero-actions item-actions">
        <button
          type="button"
          className="primary tap"
          disabled={busy}
          onClick={needsAccountSetup ? onFinishAccount : onSwitchToLive}
        >
          {busy ? 'Switching…' : cta}
        </button>
      </div>
      <p className="muted">
        {needsAccountSetup
          ? 'Finish account setup, then you will come back to this listing ready to send a real offer.'
          : 'You will stay on this listing, ready to send a real offer after Live mode is on.'}
      </p>
    </section>
  )
}

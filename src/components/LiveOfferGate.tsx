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
      ? 'Finish your account'
      : 'Create an account to make an offer'
    : liveOfferCtaLabel({ sandbox, session, accountReady })

  if (needsAccountSetup) {
    return (
      <section className="panel live-offer-gate" data-live-offer-gate="true">
        <h2>Want to buy it?</h2>
        <p>Create an account first. It takes one tap, and you come right back here.</p>
        <button type="button" className="primary tap" disabled={busy} onClick={onFinishAccount}>
          {cta}
        </button>
      </section>
    )
  }

  return (
    <section className="panel live-offer-gate" data-live-offer-gate="true">
      <h2>This item is real</h2>
      <p>You are in Practice, so the seller would never get your offer. Leave Practice to buy it.</p>
      <button type="button" className="primary tap" disabled={busy} onClick={onSwitchToLive}>
        {busy ? 'One moment…' : cta}
      </button>
    </section>
  )
}

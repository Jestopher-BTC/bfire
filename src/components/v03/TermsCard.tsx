import { Amount } from './Amount'
import { deadlineWords, lastSafeLockWords, termsLabels } from './words'
import { termsView } from './offerTerms'
import type { Agreement } from '../../protocol/v03/types'

export function TermsCard({
  terms,
  role,
  now,
  title = 'Terms',
}: {
  terms: Pick<Agreement, 'price' | 'params'>
  role: 'buyer' | 'seller'
  now: number
  title?: string
}) {
  const view = termsView(terms)
  const mine = role === 'buyer' ? view.buyerLocks : view.sellerLocks
  const labels = termsLabels(role)
  const completeMine = role === 'buyer' ? view.release.buyer : view.release.seller
  const completeTheirs = role === 'buyer' ? view.release.seller : view.release.buyer
  const cancelMine = role === 'buyer' ? view.refund.buyer : view.refund.seller
  const cancelTheirs = role === 'buyer' ? view.refund.seller : view.refund.buyer
  return (
    <article className="panel v03-terms" data-v03-terms="true">
      <h2 className="section-heading">{title}</h2>
      <dl className="money-lines">
        <div className="total">
          <dt>{labels.youLock}</dt>
          <dd><Amount sats={mine} /></dd>
        </div>
        <div>
          <dt>{labels.price}</dt>
          <dd><Amount sats={view.price} /></dd>
        </div>
        <div>
          <dt>{labels.buyerDeposit}</dt>
          <dd><Amount sats={view.params.buyerDeposit} /></dd>
        </div>
        <div>
          <dt>{labels.sellerDeposit}</dt>
          <dd><Amount sats={view.params.sellerDeposit} /></dd>
        </div>
        <div>
          <dt>{labels.completeYou}</dt>
          <dd><Amount sats={completeMine} /></dd>
        </div>
        <div>
          <dt>{labels.completeThem}</dt>
          <dd><Amount sats={completeTheirs} /></dd>
        </div>
        <div>
          <dt>{labels.cancelYou}</dt>
          <dd><Amount sats={cancelMine} /></dd>
        </div>
        <div>
          <dt>{labels.cancelThem}</dt>
          <dd><Amount sats={cancelTheirs} /></dd>
        </div>
        {view.params.advance > 0 ? (
          <div>
            <dt>{labels.advance}</dt>
            <dd><Amount sats={view.params.advance} /></dd>
          </div>
        ) : null}
      </dl>
      <p className="deadline-note" data-v03-last-safe="true">{lastSafeLockWords(view.lastLockTime, now)}</p>
      <p className="deadline-note" data-v03-deadline="true">{deadlineWords(view.deadline, now)}</p>
      <p className="muted">
        This contract depends on the operator {view.params.operator}. At the deadline, all locked funds go to the fallback, not to either trader.
      </p>
    </article>
  )
}

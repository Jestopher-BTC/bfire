import { PriceAmount } from '../PriceAmount'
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
      <h2>{title}</h2>
      <dl className="money-lines">
        <div className="total">
          <dt>{labels.youLock}</dt>
          <dd><PriceAmount sats={mine} both /></dd>
        </div>
        <div>
          <dt>{labels.price}</dt>
          <dd><PriceAmount sats={view.price} both /></dd>
        </div>
        <div>
          <dt>{labels.buyerDeposit}</dt>
          <dd><PriceAmount sats={view.params.buyerDeposit} both /></dd>
        </div>
        <div>
          <dt>{labels.sellerDeposit}</dt>
          <dd><PriceAmount sats={view.params.sellerDeposit} both /></dd>
        </div>
        <div>
          <dt>{labels.completeYou}</dt>
          <dd><PriceAmount sats={completeMine} both /></dd>
        </div>
        <div>
          <dt>{labels.completeThem}</dt>
          <dd><PriceAmount sats={completeTheirs} both /></dd>
        </div>
        <div>
          <dt>{labels.cancelYou}</dt>
          <dd><PriceAmount sats={cancelMine} both /></dd>
        </div>
        <div>
          <dt>{labels.cancelThem}</dt>
          <dd><PriceAmount sats={cancelTheirs} both /></dd>
        </div>
        {view.params.advance > 0 ? (
          <div>
            <dt>{labels.advance}</dt>
            <dd><PriceAmount sats={view.params.advance} both /></dd>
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

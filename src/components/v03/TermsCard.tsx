import { PriceAmount } from '../PriceAmount'
import { deadlineWords, lastSafeLockWords } from './words'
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
  return (
    <article className="panel v03-terms" data-v03-terms="true">
      <h2>{title}</h2>
      <dl className="money-lines">
        <div className="total">
          <dt>You lock</dt>
          <dd><PriceAmount sats={mine} both /></dd>
        </div>
        <div>
          <dt>Price</dt>
          <dd><PriceAmount sats={view.price} both /></dd>
        </div>
        <div>
          <dt>Buyer deposit</dt>
          <dd><PriceAmount sats={view.params.buyerDeposit} /></dd>
        </div>
        <div>
          <dt>Seller deposit</dt>
          <dd><PriceAmount sats={view.params.sellerDeposit} /></dd>
        </div>
        <div>
          <dt>If the trade completes, buyer gets</dt>
          <dd><PriceAmount sats={view.release.buyer} both /></dd>
        </div>
        <div>
          <dt>If the trade completes, seller gets</dt>
          <dd><PriceAmount sats={view.release.seller} both /></dd>
        </div>
        <div>
          <dt>If the trade is canceled, buyer gets</dt>
          <dd><PriceAmount sats={view.refund.buyer} both /></dd>
        </div>
        <div>
          <dt>If the trade is canceled, seller gets</dt>
          <dd><PriceAmount sats={view.refund.seller} both /></dd>
        </div>
        {view.params.advance > 0 ? (
          <div>
            <dt>Already paid to the seller</dt>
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

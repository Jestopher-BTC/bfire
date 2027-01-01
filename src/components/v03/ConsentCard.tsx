import { PriceAmount } from '../PriceAmount'
import type { Agreement, Role } from '../../protocol/v03/types'
import { Fact, MoneyRow } from './parts'
import { termsView } from './offerTerms'
import { otherRole } from './stage'
import { TermsCard } from './TermsCard'
import { whenWords } from './words'

/**
 * Everything that a person must know before the first signature (protocol section 7): what goes in, what comes back in each case,
 * the last day and its result, who the contract depends on, and that the lock asks nothing more.
 */
export function ConsentCard({ terms, role, now, asksAgain = false }: { terms: Pick<Agreement, 'price' | 'params'>; role: Role; now: number; asksAgain?: boolean }) {
  const view = termsView(terms)
  const mine = role === 'buyer' ? view.buyerLocks : view.sellerLocks
  const deposit = role === 'buyer' ? view.params.buyerDeposit : view.params.sellerDeposit
  return (
    <div className="stack v03-consent" data-v03-consent="true">
      <dl className="panel money-lines">
        <MoneyRow label="You put in" sats={mine} total both />
        {role === 'buyer' ? (
          <>
            <MoneyRow label="Price" note="Goes to the seller when you have it" sats={view.price} />
            <MoneyRow label="Your deposit" note="Comes back to you" sats={deposit} />
          </>
        ) : (
          <>
            <MoneyRow label="Price" note="Yours when they have it" sats={view.price} both />
            <MoneyRow label="You get when they have it" note="The price, and your deposit back" sats={view.release.seller} both />
          </>
        )}
      </dl>
      <div className="panel v03-facts">
        <Fact icon="check" tone="good">
          <strong>If it goes well</strong>, you get <PriceAmount sats={view.release[role]} />. The {otherRole(role)} gets <PriceAmount sats={view.release[otherRole(role)]} />.
        </Fact>
        <Fact icon="return">
          <strong>If you both cancel</strong>, you get <PriceAmount sats={view.refund[role]} />. The {otherRole(role)} gets <PriceAmount sats={view.refund[otherRole(role)]} />.
        </Fact>
        <Fact icon="clock" tone="warn">
          <strong>If it is still open on {whenWords(view.deadline)}</strong>, you both lose what you put in. It goes to the BFire maintainers.
        </Fact>
      </div>
      <div className="v03-facts">
        <Fact icon="lock">
          {asksAgain
            ? <>If you say yes, BFire puts in your <PriceAmount sats={mine} /> without asking again.</>
            : role === 'buyer'
              ? <>If the seller says yes, BFire puts in your <PriceAmount sats={mine} /> without asking again.</>
              : <>When you accept, BFire puts in your <PriceAmount sats={mine} /> without asking again.</>}
        </Fact>
        <Fact icon="shield">Arkade, a Bitcoin payment network, holds the money. No one can move it alone.</Fact>
      </div>
      <details className="v03-more">
        <summary>All the terms</summary>
        <TermsCard terms={terms} role={role} now={now} />
      </details>
    </div>
  )
}

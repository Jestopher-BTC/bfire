import type { ReactNode } from 'react'
import { bondParams } from '../../ark/bondEscrow1/terms'
import type { Agreement, Allocation, Role } from '../../protocol/v03/types'
import type { Proposal, Trade } from '../../protocol/v03/trade'
import { Amount } from './Amount'
import { AMEND_DEPOSIT_PRICE_SHARE } from './amendPrice'
import { Fact, MoneyRow } from './parts'
import { termsView } from './offerTerms'
import { otherRole } from './stage'
import { topUpOf } from './topUpView'
import { whenWords } from './words'

export function PayoutRows({ role, allocation, done = false }: { role: Role; allocation: Allocation; done?: boolean }) {
  return (
    <dl className="panel money-lines" data-v03-payout="true">
      <MoneyRow label={done ? 'You got' : 'You get'} sats={allocation[role]} total />
      <MoneyRow label={`The ${otherRole(role)} ${done ? 'got' : 'gets'}`} sats={allocation[otherRole(role)]} />
    </dl>
  )
}

function Row({ label, from, to }: { label: string; from: ReactNode; to: ReactNode }) {
  return <div><dt>{label}</dt><dd><span className="visually-hidden">From </span><s className="muted v03-from">{from}</s><span className="visually-hidden"> to </span>{to}</dd></div>
}

/** Old and new, only for what changes. */
export function ChangeRows({ role, from, to, topUp = 0 }: { role: Role; from: Agreement; to: Agreement; topUp?: number }) {
  const before = termsView(from)
  const after = termsView(to)
  const paidNow = bondParams(to).advance - bondParams(from).advance
  const sats = (label: string, a: number, b: number) => (a === b ? null : <Row label={label} from={<Amount sats={a} />} to={<Amount sats={b} />} />)
  return (
    <dl className="panel money-lines" data-v03-change-rows="true">
      {sats('Price', from.price, to.price)}
      {topUp ? <MoneyRow label={role === 'buyer' ? 'You add' : 'The buyer adds'} sats={topUp} /> : null}
      {paidNow ? <MoneyRow label={role === 'seller' ? 'Paid to you now' : 'Paid to the seller now'} sats={paidNow} /> : null}
      {sats('You get when it goes well', before.release[role], after.release[role])}
      {sats('You get if you both cancel', before.refund[role], after.refund[role])}
      {before.deadline === after.deadline ? null : <Row label="Last day" from={whenWords(before.deadline)} to={whenWords(after.deadline)} />}
    </dl>
  )
}

/** What a proposal does to the viewer, in amounts. */
export function ProposalBody({ proposal, trade, role, last = false }: { proposal: Proposal; trade: Trade; role: Role; last?: boolean }) {
  const note = typeof proposal.message.body.note === 'string' ? proposal.message.body.note : ''
  const paidNow = proposal.action.kind === 'amend' && trade.agreement
    ? bondParams(proposal.action.next).advance - bondParams(trade.agreement).advance
    : 0
  const adds = topUpOf(proposal)
  const nextDeposit = proposal.action.kind === 'amend' ? bondParams(proposal.action.next).buyerDeposit : 0
  const lowDeposit = proposal.action.kind === 'amend' && nextDeposit < AMEND_DEPOSIT_PRICE_SHARE * proposal.action.next.price
  return (
    <div className="stack" data-v03-proposal={proposal.id}>
      {note ? <blockquote className="panel v03-note">{note}</blockquote> : null}
      {proposal.action.kind === 'settle'
        ? <PayoutRows role={role} allocation={proposal.action.allocation} />
        : trade.agreement ? <ChangeRows role={role} from={trade.agreement} to={proposal.action.next} topUp={adds} /> : null}
      {proposal.action.kind === 'amend' ? (
        <dl className="panel money-lines" data-v03-remaining-deposit="true">
          <MoneyRow label={role === 'buyer' ? 'Your deposit after' : 'Buyer deposit after'} sats={nextDeposit} />
        </dl>
      ) : null}
      <div className="v03-facts">
        {lowDeposit ? (
          <Fact icon="clock" tone="warn">{role === 'buyer' ? 'Your deposit will be under 25% of the price.' : 'The buyer deposit will be under 25% of the price.'}</Fact>
        ) : null}
        {proposal.action.kind === 'settle' ? (
          <Fact icon="clock" tone="warn">If you both agree, this ends the trade. You cannot undo it.</Fact>
        ) : adds ? (
          <Fact icon="lock">{role === 'buyer'
            ? last ? <>Your money moves when you tap the button. The trade continues at the new price.</> : <>Your money moves only after you both agree, and after one more tap from you.</>
            : <>The buyer adds the money after you both agree. The trade continues.</>}</Fact>
        ) : (
          <Fact icon="check" tone="good">The trade continues. Nobody adds money.</Fact>
        )}
        {paidNow > 0 && role === 'buyer' ? (
          <Fact icon="clock" tone="warn">The seller gets <Amount sats={paidNow} /> now. It does not come back, even if you cancel later.</Fact>
        ) : null}
      </div>
    </div>
  )
}

/** What both people must know before this trade ends for a new offer (extension reoffer/1, section 2). */
export function StartAgainFacts({ role }: { role: Role }) {
  return (
    <div className="v03-facts" data-v03-start-again-facts="true">
      <Fact icon="return" tone="good">{role === 'buyer' ? 'This trade ends, and you get all your money back.' : 'This trade ends. The buyer gets all their money back, and you get your deposit back.'}</Fact>
      <Fact icon="person">{role === 'buyer' ? 'You can send a new offer at the new price after that, if you want to.' : 'After that, the buyer can send you a new offer at the new price. They do not have to.'}</Fact>
      <Fact icon="clock" tone="warn">{role === 'buyer' ? 'Until a new offer locks, nothing is held, and the seller sends nothing. Either of you can stop.' : 'Until a new offer locks, nothing is held. Either of you can stop, so keep the item.'}</Fact>
    </div>
  )
}

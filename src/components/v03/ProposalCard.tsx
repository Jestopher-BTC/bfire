import type { ReactNode } from 'react'
import { bondParams } from '../../ark/bondEscrow1/terms'
import type { Agreement, Allocation, Role } from '../../protocol/v03/types'
import type { Proposal, Trade } from '../../protocol/v03/trade'
import { PriceAmount } from '../PriceAmount'
import { Fact, MoneyRow } from './parts'
import { termsView } from './offerTerms'
import { otherRole } from './stage'
import { whenWords } from './words'

export function PayoutRows({ role, allocation, done = false }: { role: Role; allocation: Allocation; done?: boolean }) {
  return (
    <dl className="panel money-lines" data-v03-payout="true">
      <MoneyRow label={done ? 'You got' : 'You get'} sats={allocation[role]} total both />
      <MoneyRow label={`The ${otherRole(role)} ${done ? 'got' : 'gets'}`} sats={allocation[otherRole(role)]} both />
    </dl>
  )
}

function Row({ label, from, to }: { label: string; from: ReactNode; to: ReactNode }) {
  return <div><dt>{label}</dt><dd><span className="muted">{from}</span> <span className="muted">to</span> {to}</dd></div>
}

/** Old and new, only for what changes. */
export function ChangeRows({ role, from, to }: { role: Role; from: Agreement; to: Agreement }) {
  const before = termsView(from)
  const after = termsView(to)
  const paidNow = bondParams(to).advance - bondParams(from).advance
  const sats = (label: string, a: number, b: number) => (a === b ? null : <Row label={label} from={<PriceAmount sats={a} />} to={<PriceAmount sats={b} both />} />)
  return (
    <dl className="panel money-lines" data-v03-change-rows="true">
      {sats('Price', from.price, to.price)}
      {paidNow ? <MoneyRow label={role === 'seller' ? 'Paid to you now' : 'Paid to the seller now'} sats={paidNow} both /> : null}
      {sats('You get when it goes well', before.release[role], after.release[role])}
      {sats('You get if you both cancel', before.refund[role], after.refund[role])}
      {before.deadline === after.deadline ? null : <Row label="Last day" from={whenWords(before.deadline)} to={whenWords(after.deadline)} />}
    </dl>
  )
}

/** What a proposal does to the viewer, in amounts. */
export function ProposalBody({ proposal, trade, role }: { proposal: Proposal; trade: Trade; role: Role }) {
  const note = typeof proposal.message.body.note === 'string' ? proposal.message.body.note : ''
  const paidNow = proposal.action.kind === 'amend' && trade.agreement
    ? bondParams(proposal.action.next).advance - bondParams(trade.agreement).advance
    : 0
  return (
    <div className="stack" data-v03-proposal={proposal.id}>
      {note ? <blockquote className="panel v03-note">{note}</blockquote> : null}
      {proposal.action.kind === 'settle'
        ? <PayoutRows role={role} allocation={proposal.action.allocation} />
        : trade.agreement ? <ChangeRows role={role} from={trade.agreement} to={proposal.action.next} /> : null}
      <div className="v03-facts">
        {proposal.action.kind === 'settle' ? (
          <Fact icon="clock" tone="warn">If you both agree, this ends the trade. You cannot undo it.</Fact>
        ) : (
          <Fact icon="check" tone="good">The trade continues. Nobody adds money.</Fact>
        )}
        {paidNow > 0 && role === 'buyer' ? (
          <Fact icon="clock" tone="warn">The seller gets <PriceAmount sats={paidNow} /> now. It does not come back, even if you cancel later.</Fact>
        ) : null}
      </div>
    </div>
  )
}

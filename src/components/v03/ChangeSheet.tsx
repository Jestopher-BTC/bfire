import { useState } from 'react'
import { applyAmend } from '../../protocol/v03/agreement'
import type { Agreement, Allocation, Amend } from '../../protocol/v03/types'
import { bondEscrow1, bondParams, DUST_SATS, lockedTotal } from '../../ark/bondEscrow1/terms'
import type { TradeSummary } from '../../state/v03/desk'
import { LineIcon, type LineIconName } from '../LineIcon'
import { PriceAmount } from '../PriceAmount'
import { PriceField } from '../PriceField'
import { ChangeRows, PayoutRows } from './ProposalCard'
import { Fact } from './parts'
import { otherRole } from './stage'
import { whenWords } from './words'

const DAY = 86_400

type Want = 'time' | 'price' | 'cancel' | 'split'
export type ChangeAction = { allocation: Allocation } | { amend: Amend }

/** Every way to change or end a locked trade. The user picks a goal, sees the result, and only then asks. */
export function ChangeSheet({ summary, busy, offline, onAsk }: {
  summary: TradeSummary
  busy: boolean
  offline: boolean
  onAsk: (action: ChangeAction, note: string) => void
}) {
  const { record, trade } = summary
  const agreement = trade.agreement!
  const params = bondParams(agreement)
  const them = otherRole(record.role)
  const onBitcoin = record.place.kind !== 'locked'
  const [want, setWant] = useState<Want | null>(null)
  const [days, setDays] = useState(3)
  const [price, setPrice] = useState(agreement.price)
  const [now, setNow] = useState(0)
  const [buyerGets, setBuyerGets] = useState(0)
  const [note, setNote] = useState('')

  if (!want) {
    const goal = (key: Want, icon: LineIconName, title: string, words: string) => (
      <button key={key} type="button" className="v03-goal tap" data-v03-want={key} onClick={() => setWant(key)}>
        <LineIcon name={icon} />
        <span><strong>{title}</strong><span className="muted">{words}</span></span>
        <LineIcon name="chevron" />
      </button>
    )
    return (
      <div className="stack" data-v03-change="true">
        <h1>What do you need?</h1>
        <p>The {them} must agree. Until then, nothing changes.</p>
        {onBitcoin ? null : goal('time', 'clock', 'More time', 'Move the last day later')}
        {onBitcoin ? null : goal('price', 'check', 'A different price', record.role === 'seller' ? 'You can get part of it now, for shipping' : 'The seller can get part of it now, for shipping')}
        {goal('cancel', 'return', 'Cancel and refund', 'Each side gets its own money back')}
        {goal('split', 'person', 'End it and split the money', 'Choose what each side gets')}
        <Fact icon="clock" tone="warn">
          <strong>Agree before {whenWords(params.deadline)}.</strong> BFire cannot decide who is right, and cannot move the money.
        </Fact>
      </div>
    )
  }

  let action: ChangeAction | null = null
  let next: Agreement | null = null
  let problem = ''
  if (want === 'cancel') action = { allocation: bondEscrow1.refund(agreement) }
  else if (want === 'split') {
    const allocation = { buyer: buyerGets, seller: lockedTotal(agreement) - buyerGets }
    problem = allocation.seller < 0 ? 'That is more than the money in this trade.' : bondEscrow1.allocationError(agreement, allocation) ?? ''
    if (!problem) action = { allocation }
  } else {
    const amend: Amend = want === 'time'
      ? { params: { deadline: params.deadline + days * DAY } }
      : {
          price,
          // No one adds money to a locked trade. A higher price comes out of the buyer's deposit, and a lower price goes back to it.
          params: { buyerDeposit: agreement.price + params.buyerDeposit - price, ...(now ? { advance: params.advance + now } : {}) },
        }
    const made = applyAmend(agreement, amend, trade.profile)
    if (made.ok) {
      next = made.value
      action = { amend }
    } else if (want === 'price' && agreement.price + params.buyerDeposit - price < DUST_SATS) {
      problem = 'The new price is too high. It can only use the money that is already in this trade.'
    } else problem = made.error
    if (want === 'price' && price === agreement.price && !now) {
      action = null
      problem = ''
    }
  }

  return (
    <div className="stack" data-v03-change={want}>
      <h1>{want === 'time' ? 'Ask for more time' : want === 'price' ? 'Ask for a different price' : want === 'cancel' ? 'Ask to cancel' : 'Split the money'}</h1>
      {want === 'time' ? (
        <fieldset className="v03-choices">
          <legend>How much more?</legend>
          {[1, 3, 7].map((count) => (
            <button key={count} type="button" className={days === count ? 'chip on' : 'chip'} aria-pressed={days === count} onClick={() => setDays(count)}>
              {count === 1 ? '1 day' : `${count} days`}
            </button>
          ))}
        </fieldset>
      ) : null}
      {want === 'price' ? (
        <>
          <PriceField sats={price} onChange={setPrice} />
          <fieldset className="v03-choices">
            <legend>{record.role === 'seller' ? 'Paid to you now' : 'Paid to the seller now'}</legend>
            <button type="button" className={now ? 'chip' : 'chip on'} aria-pressed={!now} onClick={() => setNow(0)}>Nothing now</button>
            {price > agreement.price ? (
              <button type="button" className={now === price - agreement.price ? 'chip on' : 'chip'} aria-pressed={now > 0} onClick={() => setNow(price - agreement.price)}>
                The extra <PriceAmount sats={price - agreement.price} />
              </button>
            ) : null}
          </fieldset>
        </>
      ) : null}
      {want === 'split' ? (
        <>
          <p>There is <PriceAmount sats={lockedTotal(agreement)} both /> in this trade. {record.role === 'buyer' ? 'How much do you get?' : 'How much does the buyer get?'} The rest goes to {record.role === 'buyer' ? 'the seller' : 'you'}.</p>
          <PriceField sats={buyerGets} onChange={setBuyerGets} />
        </>
      ) : null}

      {action && 'allocation' in action ? <PayoutRows role={record.role} allocation={action.allocation} /> : null}
      {next ? <ChangeRows role={record.role} from={agreement} to={next} /> : null}
      {problem ? <p className="error" data-v03-change-problem="true">{problem}</p> : null}
      <label>
        Tell them why
        <textarea rows={2} maxLength={500} value={note} onChange={(event) => setNote(event.target.value)} />
      </label>
      {'cancel' === want || 'split' === want
        ? <Fact icon="clock" tone="warn">This ends the trade if the {them} agrees. You cannot undo it.</Fact>
        : <Fact icon="check" tone="good">The trade continues. Nobody adds money.</Fact>}
      <div className="v03-actions">
        <button type="button" className="primary tap" data-v03-ask="true" disabled={!action || busy || offline} onClick={() => action && onAsk(action, note.trim())}>
          {offline ? 'Ask the other person. Needs internet' : busy ? 'Asking…' : `Ask the ${them}`}
        </button>
        <button type="button" className="quiet-link tap" onClick={() => setWant(null)}>Choose something else</button>
      </div>
    </div>
  )
}

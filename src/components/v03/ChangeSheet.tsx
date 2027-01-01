import { useState, type ReactNode } from 'react'
import { applyAmend } from '../../protocol/v03/agreement'
import type { Agreement, Allocation, Amend } from '../../protocol/v03/types'
import { bondEscrow1, bondParams, DUST_SATS, lockedTotal } from '../../ark/bondEscrow1/terms'
import {
  clampDeadline, deadlineWhenWords, expiryDeadlineMessage, extensionHeadroomWords, fromDatetimeLocal,
  latestDeadlineSec, toDatetimeLocal,
} from '../../ark/bondEscrow1/deadlineCap'
import type { TradeSummary } from '../../state/v03/desk'
import { LineIcon, type LineIconName } from '../LineIcon'
import { Amount, AmountField } from './Amount'
import { matchedBuyerDeposit, maxPriceIncreaseSats, originalBuyerDepositOf } from './amendPrice'
import { ChangeRows, PayoutRows, StartAgainFacts } from './ProposalCard'
import { Fact } from './parts'
import { otherRole } from './stage'
import { topUpOf } from './topUpView'
import { whenWords } from './words'

const DAY = 86_400

type Want = 'time' | 'price' | 'cancel' | 'split'
export type ChangeAction = { allocation: Allocation } | { amend: Amend }

/** Every way to change or end a locked trade. The user picks a goal, sees the result, and only then asks. */
export function ChangeSheet({ summary, sent = false, busy, offline, onAsk, onStartAgain }: {
  summary: TradeSummary
  /** The seller already sent the item. */
  sent?: boolean
  busy: boolean
  offline: boolean
  onAsk: (action: ChangeAction, note: string) => void
  /** The seller asks for a refund and a new offer, for a price that the locked money cannot cover. */
  onStartAgain?: (price: number) => void
}) {
  const { record, trade } = summary
  const agreement = trade.agreement!
  const params = bondParams(agreement)
  const role = record.role
  const them = otherRole(role)
  const onBitcoin = record.place.kind !== 'locked'
  const [want, setWant] = useState<Want | null>(null)
  const [days, setDays] = useState(3)
  const expiry = record.fundsExpireAt
  const latest = expiry && Number.isSafeInteger(expiry) && expiry > 0 ? latestDeadlineSec(expiry) : null
  const canExtend = latest == null || latest > params.deadline
  const [until, setUntil] = useState(() => clampDeadline(params.deadline + 3 * DAY, params.deadline, latest))
  const [price, setPrice] = useState(agreement.price)
  const [extraNow, setExtraNow] = useState(false)
  const [newMoney, setNewMoney] = useState(false)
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
        <p>{role === 'seller' ? 'The buyer must agree, except to a full refund.' : 'The seller must agree.'} Until then, nothing changes.</p>
        {onBitcoin ? null : canExtend
          ? goal('time', 'clock', 'More time', 'Move the last day later')
          : (
            <p className="notice" data-v03-extend-blocked="true">
              {expiry ? expiryDeadlineMessage(expiry) : 'The operator does not show when these coins expire.'}
            </p>
          )}
        {onBitcoin ? null : goal('price', 'check', 'A different price', 'For example, to add shipping')}
        {goal('cancel', 'return', 'Cancel and refund', 'Each side gets its own money back')}
        {goal('split', 'person', 'End it and split the money', 'Choose what each side gets')}
        <Fact icon="clock" tone="warn">
          <strong>Agree before {whenWords(params.deadline)}.</strong> BFire cannot decide who is right, and cannot move the money.
        </Fact>
      </div>
    )
  }

  // A higher price comes out of the buyer's deposit first. Above the limit, only new money can pay for it.
  const increase = want === 'price' ? price - agreement.price : 0
  const mostFromDeposit = maxPriceIncreaseSats({ originalBuyerDeposit: originalBuyerDepositOf(summary), buyerDeposit: params.buyerDeposit, price: agreement.price })
  const overLimit = increase > mostFromDeposit
  const waitingTopUp = trade.proposals.some((item) => !item.rejected && topUpOf(item) > 0)
  const canAdd = summary.topUpSupported === true && increase >= DUST_SATS && !waitingTopUp
  const adds = canAdd && (overLimit || newMoney)
  const stuck = overLimit && !adds
  // These follow from the price each time, so an old choice cannot stay after the price goes back.
  const paidNow = extraNow && !adds && increase >= DUST_SATS && !overLimit ? increase : 0

  let action: ChangeAction | null = null
  let next: Agreement | null = null
  let problem = ''
  if (want === 'cancel') action = { allocation: bondEscrow1.refund(agreement) }
  else if (want === 'split') {
    const allocation = { buyer: buyerGets, seller: lockedTotal(agreement) - buyerGets }
    problem = allocation.seller < 0 ? 'That is more than the money in this trade.' : bondEscrow1.allocationError(agreement, allocation) ?? ''
    if (!problem) action = { allocation }
  } else if (!stuck && (want === 'time' || increase !== 0)) {
    const amend: Amend = want === 'time'
      ? { params: { deadline: clampDeadline(until, params.deadline, latest) } }
      : adds
        ? { price, topUp: increase }
        : { price, params: { buyerDeposit: matchedBuyerDeposit(agreement.price, params.buyerDeposit, price), ...(paidNow ? { advance: params.advance + paidNow } : {}) } }
    const made = applyAmend(agreement, amend, trade.profile)
    if (made.ok) {
      next = made.value
      action = { amend }
    } else problem = made.error
  }

  const choice = (label: ReactNode, on: boolean, pick: () => void) => (
    <button type="button" className={on ? 'chip on' : 'chip'} aria-pressed={on} onClick={pick}>{label}</button>
  )

  return (
    <div className="stack" data-v03-change={want}>
      <h1>{want === 'time' ? 'Ask for more time' : want === 'price' ? 'Ask for a different price' : want === 'cancel' ? role === 'seller' ? 'Cancel and refund' : 'Ask to cancel' : 'Split the money'}</h1>
      {want === 'time' ? (
        <>
          <fieldset className="v03-choices">
            <legend>How much more?</legend>
            {[1, 3, 7].map((count) => {
              const next = params.deadline + count * DAY
              const allowed = latest == null || next <= latest
              return (
                <span key={count}>
                  <button
                    type="button"
                    className={days === count && allowed ? 'chip on' : 'chip'}
                    aria-pressed={days === count && allowed}
                    disabled={!allowed}
                    onClick={() => {
                      if (!allowed) return
                      setDays(count)
                      setUntil(next)
                    }}
                  >
                    {count === 1 ? '1 day' : `${count} days`}
                  </button>
                </span>
              )
            })}
          </fieldset>
          <label>
            New deadline
            <input
              type="datetime-local"
              data-v03-deadline-picker="true"
              value={toDatetimeLocal(clampDeadline(until, params.deadline, latest))}
              min={toDatetimeLocal(params.deadline + 60)}
              {...(latest != null ? { max: toDatetimeLocal(latest) } : {})}
              onChange={(event) => {
                const chosen = fromDatetimeLocal(event.target.value)
                if (chosen == null) return
                const next = clampDeadline(chosen, params.deadline, latest)
                setUntil(next)
                setDays(Math.max(1, Math.round((next - params.deadline) / DAY)))
              }}
            />
          </label>
          {latest != null && expiry ? (
            <p className="muted" data-v03-deadline-cap="true">
              Latest possible deadline: {deadlineWhenWords(latest)}, because the locked coins expire {deadlineWhenWords(expiry)} (we keep 2 days to get your money out safely).
              {' '}{extensionHeadroomWords(latest, params.deadline)}
            </p>
          ) : (
            <p className="muted">The operator does not show when these coins expire.</p>
          )}
          {!canExtend && expiry ? <p className="error" data-v03-extend-blocked="true">{expiryDeadlineMessage(expiry)}</p> : null}
        </>
      ) : null}
      {want === 'price' ? (
        <>
          <AmountField sats={price} onChange={setPrice} />
          {canAdd && !overLimit ? (
            <fieldset className="v03-choices">
              <legend>Where does the extra come from?</legend>
              {choice(role === 'buyer' ? 'My deposit' : 'The buyer’s deposit', !newMoney, () => setNewMoney(false))}
              {choice(role === 'buyer' ? 'I add money' : 'The buyer adds money', newMoney, () => setNewMoney(true))}
            </fieldset>
          ) : null}
          {increase >= DUST_SATS && !adds && !overLimit ? (
            <fieldset className="v03-choices">
              <legend>{role === 'seller' ? 'Paid to you now' : 'Paid to the seller now'}</legend>
              {choice('Nothing now', !extraNow, () => setExtraNow(false))}
              {choice(<>The extra <Amount sats={increase} /></>, extraNow, () => setExtraNow(true))}
            </fieldset>
          ) : null}
        </>
      ) : null}
      {want === 'split' ? (
        <>
          <p>There is <Amount sats={lockedTotal(agreement)} /> in this trade. {role === 'buyer' ? 'How much do you get?' : 'How much does the buyer get?'} The rest goes to {role === 'buyer' ? 'the seller' : 'you'}.</p>
          <AmountField sats={buyerGets} onChange={setBuyerGets} />
        </>
      ) : null}

      {stuck ? (
        <div className="notice stack" data-v03-over-limit="true">
          <p>The money in this trade can raise the price by <Amount sats={mostFromDeposit} /> at most.</p>
          {waitingTopUp ? <p>There is already a question about adding money. Answer it or take it back first.</p> : role === 'seller' ? (
            <p>For a higher price, you can start again:</p>
          ) : <p>To add more money, the seller needs a newer version of BFire. The seller can also start again at a new price.</p>}
        </div>
      ) : null}
      {stuck && role === 'seller' && !waitingTopUp ? <StartAgainFacts role={role} /> : null}
      {action && 'allocation' in action ? <PayoutRows role={role} allocation={action.allocation} /> : null}
      {next ? <ChangeRows role={role} from={agreement} to={next} topUp={adds ? increase : 0} /> : null}
      {problem ? <p className="error" data-v03-change-problem="true">{problem}</p> : null}
      {stuck ? null : (
        <label>
          Tell them why
          <textarea rows={2} maxLength={500} value={note} onChange={(event) => setNote(event.target.value)} />
        </label>
      )}
      {want === 'cancel' || want === 'split'
        ? (
          <div className="v03-facts">
            {role === 'seller' && sent ? <Fact icon="clock" tone="warn"><strong>You already sent the item.</strong> Get it back first.</Fact> : null}
            {role === 'seller' && want === 'cancel'
              ? <Fact icon="clock" tone="warn">The buyer does not have to agree to a full refund. It ends the trade when they next open BFire, and you cannot undo it.</Fact>
              : <Fact icon="clock" tone="warn">This ends the trade if the {them} agrees. You cannot undo it.</Fact>}
          </div>
        )
        : stuck ? null
          : adds
            ? <Fact icon="lock">{role === 'buyer' ? 'You add' : 'The buyer adds'} <Amount sats={increase} /> after you both agree. {role === 'buyer' ? 'We ask you one more time before your money moves.' : ''}</Fact>
            : <Fact icon="check" tone="good">The trade continues. Nobody adds money.</Fact>}
      <div className="v03-actions">
        {stuck && role === 'seller' && !waitingTopUp && onStartAgain ? (
          <button type="button" className="primary tap" data-v03-start-again="true" disabled={busy || offline} onClick={() => onStartAgain(price)}>
            {offline ? 'Needs internet' : 'Ask to start again'}
          </button>
        ) : (
          <button type="button" className="primary tap" data-v03-ask="true" disabled={!action || busy || offline || (want === 'time' && !canExtend)} onClick={() => action && onAsk(action, note.trim())}>
            {offline ? 'Ask the other person. Needs internet' : busy ? 'Asking…' : role === 'seller' && want === 'cancel' ? 'Refund the buyer' : `Ask the ${them}`}
          </button>
        )}
        <button type="button" className="quiet-link tap" onClick={() => setWant(null)}>Choose something else</button>
      </div>
    </div>
  )
}

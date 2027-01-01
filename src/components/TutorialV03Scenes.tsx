import { useEffect, useRef, useState } from 'react'

function prefersReducedMotion(): boolean {
  return typeof window !== 'undefined' && Boolean(window.matchMedia?.('(prefers-reduced-motion: reduce)').matches)
}

/** Relay confirmation: dots fill, then a tick. Static when motion is reduced. */
export function TutorialRelayConfirm({ onDone }: { onDone: () => void }) {
  const reduced = prefersReducedMotion()
  const [ok, setOk] = useState(reduced ? 3 : 0)
  const [tick, setTick] = useState(reduced)
  const [settled, setSettled] = useState(reduced)
  const doneRef = useRef(onDone)

  useEffect(() => {
    doneRef.current = onDone
  }, [onDone])

  useEffect(() => {
    if (reduced) {
      doneRef.current()
      return
    }
    const timers = [
      window.setTimeout(() => setOk(1), 280),
      window.setTimeout(() => setOk(2), 560),
      window.setTimeout(() => setOk(3), 840),
      window.setTimeout(() => setTick(true), 1120),
      window.setTimeout(() => {
        setSettled(true)
        doneRef.current()
      }, 1480),
    ]
    return () => {
      for (const timer of timers) window.clearTimeout(timer)
    }
  }, [reduced])

  return (
    <figure className={reduced ? 'tutorial-relay still' : 'tutorial-relay'} data-tutorial-relay="true">
      <svg className="tutorial-relay-ring" viewBox="0 0 72 72" width="72" height="72" aria-hidden="true">
        {[0, 1, 2, 3, 4].map((index) => (
          <circle
            key={index}
            className={index < Math.max(ok, 1) ? 'section on' : 'section'}
            cx="36"
            cy="36"
            r="28"
            pathLength={5}
            strokeDasharray="0.76 4.24"
            transform={`rotate(${-90 + index * 72} 36 36)`}
          />
        ))}
        <circle className={ok >= 2 ? 'dot on' : 'dot'} cx="36" cy="36" r="10" />
      </svg>
      <figcaption>
        <p className="kicker">connection light</p>
        <p data-tutorial-relay-copy="true">
          {tick ? 'Offer sent to 3 of 5 relays.' : `Sending offer… ${ok} of 5 relays confirmed`}
        </p>
        <span className="relay-confirm-dots" aria-hidden="true" data-relay-dots={String(ok)}>
          {[0, 1, 2, 3, 4].map((index) => (
            <span key={index} className={index < ok ? 'relay-confirm-dot on' : 'relay-confirm-dot'} />
          ))}
        </span>
        <p className="trade-event-ticks muted" data-trade-tick={tick ? 'seen' : 'sent'}>
          {tick ? '✓✓ seen by the other side' : '✓ sent to relays'}
        </p>
        {!tick ? <p className="waiting-on-phone">Still waiting for the other person</p> : null}
        {settled ? (
          <p className="tutorial-relay-reply" data-tutorial-relay-reply="true">
            The other side has the offer. They can Accept or Decline.
          </p>
        ) : (
          <div className="tutorial-skeleton" aria-hidden="true" data-tutorial-relay-pending="true">
            <span className="skeleton-block" />
            <span className="skeleton-block skeleton-short" />
          </div>
        )}
      </figcaption>
    </figure>
  )
}

/** Buyer adds money into the lockbox. Static when motion is reduced. */
export function TutorialAddFunds({ added, onAdd }: { added: boolean; onAdd: () => void }) {
  const reduced = prefersReducedMotion()
  return (
    <figure className={reduced ? 'tutorial-add-funds still' : added ? 'tutorial-add-funds added' : 'tutorial-add-funds'} data-tutorial-add-funds="true">
      <svg viewBox="0 0 320 120" width="320" height="120" role="img" aria-label="Woodcut of the buyer adding money to the shared lockbox">
        <rect x="8" y="28" width="70" height="64" rx="6" fill="#E6DCCA" stroke="#6B4F2A" />
        <text x="43" y="64" textAnchor="middle" fontSize="11" fill="#3B2A16">Buyer</text>
        <rect x="242" y="22" width="70" height="76" rx="4" fill="#C9B48A" stroke="#6B4F2A" />
        <text x="277" y="64" textAnchor="middle" fontSize="11" fill="#3B2A16">Lockbox</text>
        <circle className="tutorial-add-coin" cx={added || reduced ? 250 : 90} cy="60" r="10" fill="#D4A017" stroke="#6B4F2A" />
      </svg>
      <figcaption>
        <p>The buyer adds money. The price rises by that amount. The trade continues.</p>
        {!added ? (
          <button type="button" className="primary tap" onClick={onAdd}>
            Add
          </button>
        ) : (
          <p className="muted">Added. Save a copy after the change.</p>
        )}
      </figcaption>
    </figure>
  )
}

import { useState } from 'react'
import { sessionUsesLocalKey, signerDisplayName } from '../nostr/auth'
import { publishReceipt, publishReview } from '../nostr/reputation'
import { REVIEW_MAX_CHARS, trimReviewContent, type ReceiptOutcome, type ReviewRating, type TradeRole } from '../protocol/reputation'
import type { Session } from '../types'

export function TradeReceiptPrompt({
  session,
  tradeId,
  termsHash,
  counterpartyPubkey,
  role,
  outcome,
  relays,
}: {
  session: Session | null
  tradeId: string
  termsHash: string
  counterpartyPubkey: string
  role: TradeRole
  outcome: ReceiptOutcome
  relays: string[]
}) {
  const [status, setStatus] = useState('')
  const [busy, setBusy] = useState(false)
  const [receiptPublished, setReceiptPublished] = useState(false)
  const [reviewPublished, setReviewPublished] = useState(false)
  const [rating, setRating] = useState<ReviewRating | null>(null)
  const [note, setNote] = useState('')

  if (!session) {
    return (
      <article className="panel trade-receipt-card" data-trade-receipt="true">
        <p className="kicker">Reputation</p>
        <h2>Save a trade receipt</h2>
        <p className="muted">Sign in with a Nostr identity to publish a receipt and leave a review.</p>
      </article>
    )
  }

  const local = sessionUsesLocalKey(session)
  const signer = signerDisplayName(session)

  async function publishSignedReceipt() {
    if (!session) return
    setBusy(true)
    setStatus(local ? 'Publishing your trade receipt…' : `Approve the receipt in ${signer}.`)
    try {
      await publishReceipt({
        session,
        tradeId,
        termsHash,
        counterpartyPubkey,
        role,
        outcome,
        relays,
        onStatus: setStatus,
      })
      setReceiptPublished(true)
      setStatus('Trade receipt published. The other person needs to publish theirs too before it counts.')
    } catch (error) {
      setStatus(error instanceof Error ? error.message : 'Could not publish that receipt.')
    } finally {
      setBusy(false)
    }
  }

  async function publishSignedReview() {
    if (!session || !rating) return
    setBusy(true)
    setStatus(local ? 'Publishing your review…' : `Approve the review in ${signer}.`)
    try {
      await publishReview({
        session,
        tradeId,
        termsHash,
        targetPubkey: counterpartyPubkey,
        rating,
        content: trimReviewContent(note),
        relays,
        onStatus: setStatus,
      })
      setReviewPublished(true)
      setStatus('Review published.')
    } catch (error) {
      setStatus(error instanceof Error ? error.message : 'Could not publish that review.')
    } finally {
      setBusy(false)
    }
  }

  return (
    <article className="panel trade-receipt-card stack" data-trade-receipt="true">
      <p className="kicker">Reputation</p>
      <h2>Publish a trade receipt</h2>
      <p className="muted">
        Optional. A receipt only counts after both people sign matching records for this trade. Reviews stay gated to
        that verified trade.
      </p>
      {receiptPublished ? (
        <p className="sold-note">Your trade receipt is published.</p>
      ) : (
        <button type="button" className="primary tap" disabled={busy} onClick={() => void publishSignedReceipt()}>
          {busy && !receiptPublished ? (local ? 'Publishing receipt…' : `Approve in ${signer}`) : 'Publish trade receipt'}
        </button>
      )}
      {receiptPublished && !reviewPublished ? (
        <div className="stack">
          <p>Leave a short review of the other person?</p>
          <div className="hero-actions">
            <button
              type="button"
              className={rating === 'positive' ? 'chip on tap' : 'chip tap'}
              onClick={() => setRating('positive')}
            >
              Positive
            </button>
            <button
              type="button"
              className={rating === 'negative' ? 'chip on tap' : 'chip tap'}
              onClick={() => setRating('negative')}
            >
              Negative
            </button>
          </div>
          <label>
            Short note
            <textarea
              value={note}
              maxLength={REVIEW_MAX_CHARS}
              rows={3}
              onChange={(event) => setNote(event.target.value)}
              placeholder="Optional, up to 280 characters."
            />
          </label>
          <p className="muted">{trimReviewContent(note).length} / {REVIEW_MAX_CHARS}</p>
          <button
            type="button"
            className="primary tap"
            disabled={busy || !rating}
            onClick={() => void publishSignedReview()}
          >
            {busy ? (local ? 'Publishing review…' : `Approve in ${signer}`) : 'Publish review'}
          </button>
        </div>
      ) : null}
      {reviewPublished ? <p className="sold-note">Your review is published.</p> : null}
      {status ? <p className="muted">{status}</p> : null}
    </article>
  )
}

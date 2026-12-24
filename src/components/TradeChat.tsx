import { useState } from 'react'
import { formatWhen } from '../lib/format'
import { isTradeFinished, roleLabel, tradeChatStarted } from '../lib/tradeGuide'
import type { Role, TradeState } from '../types'

export function TradeChat({
  trade,
  role,
  busy = false,
  onSend,
}: {
  trade: TradeState
  role: Role
  busy?: boolean
  onSend?: (text: string) => void
}) {
  const [draft, setDraft] = useState('')
  if (!tradeChatStarted(trade)) return null

  const messages = trade.chat ?? []
  const finished = isTradeFinished(trade)
  const trimmed = draft.trim()

  return (
    <article className="panel trade-chat" aria-label="Private trade chat">
      <p className="kicker">Private chat</p>
      <h2>Message the other person</h2>
      <p className="muted">Only you two can read this. Use it to agree on meetup or shipping details.</p>
      {messages.length ? (
        <ol className="chat">
          {messages.map((message) => {
            const mine = message.from === role
            return (
              <li key={message.msgId || message.id} className={mine ? 'mine' : ''}>
                <p className="chat-meta">
                  <strong>{mine ? 'You' : 'Other party'}</strong>
                  <span className="muted">
                    {roleLabel(message.from)} · {formatWhen(message.createdAt)}
                  </span>
                </p>
                <p>{message.text}</p>
              </li>
            )
          })}
        </ol>
      ) : (
        <p className="muted">No messages yet.</p>
      )}
      {!finished ? (
        <form
          className="chat-compose"
          onSubmit={(event) => {
            event.preventDefault()
            if (!trimmed || busy) return
            onSend?.(trimmed)
            setDraft('')
          }}
        >
          <label className="chat-compose-field">
            Message
            <input
              value={draft}
              maxLength={2000}
              onChange={(event) => setDraft(event.target.value)}
              placeholder="Write a private message"
              autoComplete="off"
            />
          </label>
          <button type="submit" className="ghost tap" disabled={busy || !trimmed}>
            Send
          </button>
        </form>
      ) : null}
    </article>
  )
}

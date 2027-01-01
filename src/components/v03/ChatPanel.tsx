import { useState } from 'react'
import { CHAT_TEXT_TYPE, chatTextError, readChat } from '../../protocol/v03/chat'
import { CHAT_EXT } from '../../protocol/v03/ext'
import { messageOf } from '../../state/v03/outbox'
import type { TradeRecord } from '../../state/v03/record'
import type { Trade } from '../../protocol/v03/trade'
import { formatChatWhen } from '../../lib/format'
import { v03ChatTick } from '../../lib/v03RelayAction'
import { partyKeys } from './partyKeys'
import { otherRole } from './stage'
import { useV03 } from './runtime'
import { errorWords } from './words'

export function hasChat(trade: Trade): boolean {
  return CHAT_EXT in trade.offer.ext
}

export function chatLines(record: TradeRecord, trade: Trade) {
  const keys = partyKeys(record, trade)
  return readChat({ tradeId: record.id, messages: [...record.sent.map(messageOf), ...record.received], buyer: keys.buyer, seller: keys.seller })
}

const TICK_WORDS = { sent: 'Sent', seen: 'Seen' } as const

export function ChatPanel({ record, trade, onSent }: { record: TradeRecord; trade: Trade; onSent: () => Promise<void> }) {
  const runtime = useV03()
  const [draft, setDraft] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  if (!hasChat(trade)) return null
  const lines = chatLines(record, trade)
  const them = otherRole(record.role)

  async function send() {
    const body = { text: draft }
    const problem = chatTextError(body)
    if (problem) {
      setError(problem)
      return
    }
    if (!runtime.desk) return
    setError('')
    setBusy(true)
    try {
      await runtime.desk.send(record.id, CHAT_TEXT_TYPE, body)
      setDraft('')
      await onSent()
    } catch (caught) {
      setError(errorWords(caught instanceof Error ? caught.message : 'The message was not sent'))
    } finally {
      setBusy(false)
    }
  }

  return (
    <section className="stack" data-v03-chat="true">
      <h1>Chat with the {them}</h1>
      {lines.length === 0 ? <p className="muted">No messages yet. Only you and the {them} can read this chat.</p> : null}
      <div className="v03-chat" aria-live="polite">
        {lines.map((line) => {
          const mine = line.from === record.role
          const tick = v03ChatTick(record, line.id, mine)
          return (
            <div key={line.id} className={mine ? 'mine' : 'theirs'}>
              <p><span className="visually-hidden">{mine ? 'You' : them}: </span>{line.text}</p>
              {mine && !tick
                ? <small className="due warn" data-v03-unsent="true">Not sent yet. Trying again</small>
                : <small className="muted">{mine ? `${TICK_WORDS[tick!]}, ` : ''}{formatChatWhen(line.createdAt)}</small>}
            </div>
          )
        })}
      </div>
      <div className="v03-actions">
        <label>
          Message
          <textarea value={draft} onChange={(event) => setDraft(event.target.value)} rows={2} />
        </label>
        {error ? <p className="error">{error}</p> : null}
        <button type="button" className="primary tap" disabled={busy || !draft.trim()} onClick={() => void send()}>{busy ? 'Sending…' : 'Send'}</button>
      </div>
    </section>
  )
}

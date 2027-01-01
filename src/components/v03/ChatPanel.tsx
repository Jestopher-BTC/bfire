import { useState } from 'react'
import { CHAT_TEXT_TYPE, chatTextError, readChat } from '../../protocol/v03/chat'
import { CHAT_EXT } from '../../protocol/v03/ext'
import { messageOf } from '../../state/v03/outbox'
import type { TradeRecord } from '../../state/v03/record'
import type { Trade } from '../../protocol/v03/trade'
import { partyKeys } from './partyKeys'
import { useV03 } from './runtime'
import { TradeEventTicks } from '../TradeActionProgress'
import { v03ChatTick } from '../../lib/v03RelayAction'

export function ChatPanel({ record, trade }: { record: TradeRecord; trade: Trade }) {
  const runtime = useV03()
  const [draft, setDraft] = useState('')
  const [error, setError] = useState('')
  if (!(CHAT_EXT in trade.offer.ext)) return null
  const keys = partyKeys(record, trade)
  const messages = [...record.sent.map(messageOf), ...record.received]
  const lines = readChat({ tradeId: record.id, messages, buyer: keys.buyer, seller: keys.seller })

  async function send() {
    const body = { text: draft }
    const problem = chatTextError(body)
    if (problem) {
      setError(problem)
      return
    }
    if (!runtime.desk) return
    setError('')
    try {
      await runtime.desk.send(record.id, CHAT_TEXT_TYPE, body)
      setDraft('')
      await runtime.refresh()
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'The message was not sent')
    }
  }

  return (
    <section className="panel stack" data-v03-chat="true">
      <h2>Chat</h2>
      {lines.length === 0 ? <p className="muted">No messages yet.</p> : null}
      {lines.map((line) => (
        <p key={line.id}>
          <strong>{line.from === record.role ? 'You' : 'Them'}:</strong> {line.text}
          <TradeEventTicks tick={v03ChatTick(record, line.id, line.from === record.role)} />
        </p>
      ))}
      <label>
        Message
        <textarea value={draft} onChange={(event) => setDraft(event.target.value)} rows={3} />
      </label>
      <button type="button" className="ghost tap" onClick={() => void send()}>Send</button>
      {error ? <p className="error">{error}</p> : null}
    </section>
  )
}

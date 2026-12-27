import { useEffect, useMemo, useRef, useState } from 'react'
import { formatChatWhen } from '../lib/format'
import { chatLedgerEvents, partyHandle } from '../lib/tradeLedger'
import { isTradeFinished, tradeChatStarted } from '../lib/tradeGuide'
import type { Role, TradeState } from '../types'

type StreamItem =
  | { kind: 'event'; id: string; at: number; label: string; seq?: number }
  | { kind: 'message'; id: string; at: number; from: Role; text: string; seq?: number }

function streamRank(item: StreamItem): number {
  if (item.kind === 'event' && (item.id === 'evt-closed' || item.id === 'evt-partial' || item.id === 'evt-canceled')) {
    return 2
  }
  if (item.kind === 'message') return 1
  return 0
}

function withLocalDisplayName(trade: TradeState, role: Role, localDisplayName?: string): TradeState {
  const name = localDisplayName?.trim()
  if (!name) return trade
  if (role === 'buyer' && !trade.buyerDisplayName?.trim()) return { ...trade, buyerDisplayName: name }
  if (role === 'seller' && !trade.sellerDisplayName?.trim()) return { ...trade, sellerDisplayName: name }
  return trade
}

export function TradeChat({
  trade,
  role,
  busy = false,
  localDisplayName,
  onSend,
}: {
  trade: TradeState
  role: Role
  busy?: boolean
  localDisplayName?: string
  onSend?: (text: string) => void
}) {
  const [draft, setDraft] = useState('')
  const streamRef = useRef<HTMLDivElement>(null)
  const labeled = withLocalDisplayName(trade, role, localDisplayName)
  const other = partyHandle(labeled, role === 'buyer' ? 'seller' : 'buyer')
  const stream = useMemo<StreamItem[]>(() => {
    const events = chatLedgerEvents(trade).map((item) => ({ kind: 'event' as const, ...item }))
    const messages = (trade.chat ?? []).map((message) => ({
      kind: 'message' as const,
      id: message.msgId || message.id,
      at: message.createdAt,
      from: message.from,
      text: message.text,
      seq: message.seq,
    }))
    return [...events, ...messages].sort((a, b) => {
      if (a.at !== b.at) return a.at - b.at
      const rank = streamRank(a) - streamRank(b)
      if (rank !== 0) return rank
      return (a.seq ?? 0) - (b.seq ?? 0)
    })
  }, [trade])

  useEffect(() => {
    const node = streamRef.current
    if (!node) return
    node.scrollTop = node.scrollHeight
  }, [stream.length, trade.chat?.length, trade.splitRequest?.createdAt, trade.shipped])

  if (!tradeChatStarted(trade)) return null

  const finished = isTradeFinished(trade)
  const trimmed = draft.trim()

  return (
    <article className="panel trade-chat" aria-label="Private trade chat">
      <header className="trade-chat-head">
        <p className="kicker">Encrypted trade chat · {partyHandle(labeled, 'buyer')} & {partyHandle(labeled, 'seller')}</p>
        <span className="muted" title="Encrypted with NIP-44">Private</span>
      </header>
      <div className="chat-stream" ref={streamRef}>
        {stream.length ? (
          <ol className="chat">
            {stream.map((item) => {
              if (item.kind === 'event') {
                return (
                  <li key={item.id} className="chat-event">
                    — {item.label} —
                  </li>
                )
              }
              const mine = item.from === role
              return (
                <li key={item.id} className={mine ? 'mine' : 'theirs'}>
                  <p className="chat-meta">
                    <strong>{mine ? 'You' : partyHandle(labeled, item.from)}</strong>
                    <span className="muted">{formatChatWhen(item.at)}</span>
                  </p>
                  <p>{item.text}</p>
                </li>
              )
            })}
          </ol>
        ) : (
          <p className="muted">No messages yet. Use this chat to agree on meetup or shipping details.</p>
        )}
      </div>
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
              placeholder={`Message ${other}…`}
              autoComplete="off"
            />
          </label>
          <button type="submit" className="primary tap" disabled={busy || !trimmed}>
            Send
          </button>
        </form>
      ) : null}
    </article>
  )
}

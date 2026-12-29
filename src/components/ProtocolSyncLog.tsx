import { useEffect, useState } from 'react'
import { useAppState } from '../state/AppState'
import { buildProtocolSyncLog, exportProtocolSyncLog } from '../lib/protocolSyncLog'
import type { StoredTrade } from '../types'

export function ProtocolSyncLog({ stored }: { stored: StoredTrade }) {
  const { customRelays, session, reconnectRelays, retryTradeDelivery, outboxEpoch } = useAppState()
  const [copied, setCopied] = useState(false)
  const [tick, setTick] = useState(0)
  useEffect(() => {
    const timer = window.setInterval(() => setTick((value) => value + 1), 2000)
    return () => window.clearInterval(timer)
  }, [])
  void outboxEpoch
  void tick
  const log = buildProtocolSyncLog({
    stored,
    customRelays,
    localTradePubkey: session?.tradePubkey,
  })
  const stuck = log.deliveries.some((record) => record.status === 'failed')

  return (
    <details className="panel advanced-box trade-more" data-disclosure="protocol-sync-log">
      <summary>Protocol & Sync Log ▾</summary>
      <p className="muted">Power-user relay, sequence, Arkade, and Lightning swap status. Secrets stay off this panel.</p>
      <section>
        <h3>Nostr relays</h3>
        <button type="button" className="ghost tap" onClick={() => reconnectRelays()}>
          Reconnect
        </button>
        {log.relays.map((relay) => (
          <p key={relay.url} className="muted">
            {relay.url.replace(/^wss:\/\//, '')}: {relay.connected ? 'connected' : relay.lastError || 'idle / disconnected'}
          </p>
        ))}
      </section>
      <section>
        <h3>Outbox delivery</h3>
        {log.deliveries.length ? (
          log.deliveries.map((record) => (
            <p key={record.rumorId} className="muted" data-delivery-detail="true">
              seq {record.seq} · {record.type}: {record.label}
              {record.status === 'sending'
                ? ''
                : ` · ${record.okCount} of ${record.relayCount} relays`}
            </p>
          ))
        ) : (
          <p className="muted">No outbound trade messages recorded on this device.</p>
        )}
        {stuck ? (
          <button type="button" className="ghost tap" onClick={() => void retryTradeDelivery(stored.id)}>
            Retry delivery
          </button>
        ) : null}
      </section>
      <section>
        <h3>Sequence & resync</h3>
        <p className="muted">
          Buyer seq {log.sequences.buyerSeq} · seller seq {log.sequences.sellerSeq} · local {log.sequences.localSeq} · peer{' '}
          {log.sequences.peerSeq}
        </p>
        <p className="muted">
          Resync {log.sequences.needsResync ? 'needed' : 'caught up'}
          {log.sequences.buffered ? ` · ${log.sequences.buffered} buffered` : ''}
        </p>
        <p className="muted" data-peer-ack-detail="true">
          Peer acked seq {log.sequences.peerAckSeq}
          {log.sequences.pendingSeqs.length ? ` · pending ${log.sequences.pendingSeqs.join(', ')}` : ' · nothing pending'}
          {` · republish attempts ${log.sequences.republishAttempts}`}
        </p>
      </section>
      <section>
        <h3>Arkade transactions</h3>
        <p className="muted">Funding: {log.arkade.fundingTxid ?? '—'}</p>
        <p className="muted">Settlement: {log.arkade.settlementTxid ?? '—'}</p>
        <p className="muted">Forfeit: {log.arkade.forfeitTxid ?? '—'}</p>
      </section>
      <section>
        <h3>Lightning swaps</h3>
        {log.lightning.length ? (
          log.lightning.map((swap) => (
            <p key={swap.id} className="muted">
              {swap.id}: {swap.status} · {swap.amountSats} sats
              {typeof swap.feeSats === 'number' ? ` · fee ${swap.feeSats}` : ''}
            </p>
          ))
        ) : (
          <p className="muted">No Lightning swaps recorded on this device.</p>
        )}
        {log.payoutChunks.map((chunk) => (
          <p key={chunk.id} className="muted">
            Payout {chunk.id}: {chunk.receiveSats} sats · {chunk.status}
            {chunk.swapId ? ` · ${chunk.swapId}` : ''}
          </p>
        ))}
      </section>
      <button
        type="button"
        className="ghost tap"
        onClick={() => {
          const text = exportProtocolSyncLog({
            stored,
            customRelays,
            localTradePubkey: session?.tradePubkey,
          })
          void navigator.clipboard?.writeText(text).then(
            () => {
              setCopied(true)
              window.setTimeout(() => setCopied(false), 1500)
            },
            () => setCopied(false),
          )
        }}
      >
        {copied ? 'Copied debug log ✓' : 'Copy debug log'}
      </button>
    </details>
  )
}
